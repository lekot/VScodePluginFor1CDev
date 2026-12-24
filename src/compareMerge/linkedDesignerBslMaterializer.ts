import * as path from 'path';
import { fileURLToPath } from 'url';

import { parseBslRoutines } from '../bsl/routineRangeProvider';
import { trimTrailingBslLineBreaks } from './bsl/bslLineEndings';
import type { BslRoutineInfo, BslTextRange } from '../bsl/bslRoutineTypes';
import { applyLogicalInsertBlocks, findLogicalRoutineSnapshot } from './bsl/bslRoutineLogicalApply';
import { validateBslRoutineLogicalMergePlan } from './bsl/bslRoutineMergeExecutorGuard';
import { detectEol as detectScannerEol, hashText, splitSourceLines } from './bsl/bslRoutineLogicalScanner';
import { offsetRangeFor } from './bsl/bslRoutineTextEdit';
import { captureMergePath } from './merge/mergeSnapshot';
import type { CompareMessage } from './domain/compareContracts';
import { MISSING_TARGET_HASH, type MergeCandidate } from './merge/mergePreview';
import { createCapturedOutputCandidate } from './linkedDesignerPackageWrites';
import { blocked, normalizeAbsolutePath } from './linkedDesignerUtils';
import type { LinkedDesignerMaterializerContext } from './linkedDesignerTypes';

export async function composeBslCandidates(
  input: LinkedDesignerMaterializerContext,
  candidates: readonly MergeCandidate[],
): Promise<{ candidates: MergeCandidate[]; outputs: ReadonlyMap<string, string> } | { diagnostics: CompareMessage[] }> {
  const bslCandidates = candidates.filter((candidate) => candidate.bslRoutine || candidate.logicalRoutine);
  const groups = new Map<string, MergeCandidate[]>();
  for (const candidate of bslCandidates) {
    const targetUri = candidate.bslRoutine?.targetPath ?? candidate.targetUri;
    if (!targetUri) {return { diagnostics: [blocked('BSL-кандидат не содержит целевой путь.', input.targetSourceId, candidate.nodeId)] };}
    let filePath: string;
    try {filePath = fileURLToPath(targetUri);} catch {filePath = targetUri;}
    const key = normalizeAbsolutePath(filePath);
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  const outputs = new Map<string, string>();
  const writes: MergeCandidate[] = [];
  const passthrough: MergeCandidate[] = [];
  for (const [targetPath, group] of groups) {
    const module = input.modulesByTargetPath?.get(targetPath) ?? input.formModules?.find((item) => normalizeAbsolutePath(path.join(input.targetRootPath, item.targetRelativePath)) === targetPath);
    if (!module || !module.sourceRelativePath || !module.sourceHash) {
      return { diagnostics: [blocked('Compare snapshot не сохранил BSL module context для выбранного изменения.', input.targetSourceId, group[0]!.nodeId)] };
    }
    const logicalCandidates = group.filter((candidate) => candidate.logicalRoutine);
    if (logicalCandidates.length > 0 && group.length === 1 && !group[0]!.bslRoutine) {
      // Logical routine factories validate their own routine anchors and intentionally permit
      // rebasing over unrelated target text. Do not impose the structural whole-file hash here.
      passthrough.push(group[0]!);
      continue;
    }
    if (logicalCandidates.length > 0) {
      const reason = logicalRoutineCompositionBlockReason(group, module.moduleId, input.sourceId, input.rightSnapshotId, targetPath);
      if (reason) {
        return { diagnostics: [blocked(reason, input.sourceId, group[0]!.nodeId)] };
      }
    }
    if (!module.targetHash || (module.targetContent === undefined && !module.hasTargetSnapshot && !module.targetMissing)) {
      return { diagnostics: [blocked('Compare snapshot не сохранил BSL module context для выбранного изменения.', input.targetSourceId, group[0]!.nodeId)] };
    }
    const current = await captureMergePath(path.join(input.targetRootPath, module.targetRelativePath), { retainContent: true }).catch(() => ({ state: 'missing' as const }));
    const missingTarget = module.targetMissing === true || module.targetHash === MISSING_TARGET_HASH;
    if (missingTarget) {
      if (current.state !== 'missing') {
        return { diagnostics: [blocked(`BSL module изменился после compare: ${module.targetRelativePath}`, input.targetSourceId, group[0]!.nodeId)] };
      }
    } else if (current.state !== 'file' || current.hash !== module.targetHash || current.contentBase64 === undefined) {
      return { diagnostics: [blocked(`BSL module изменился после compare: ${module.targetRelativePath}`, input.targetSourceId, group[0]!.nodeId)] };
    }
    const captured = missingTarget ? Buffer.alloc(0) : Buffer.from(current.state === 'file' ? current.contentBase64! : '', 'base64');
    let content = captured.toString('utf8');
    if (logicalCandidates.length > 0) {
      const expectedOldHash = group[0]!.expectedOldHash;
      if (!expectedOldHash || hashText(content) !== expectedOldHash) {
        return { diagnostics: [blocked('Целевой BSL-модуль изменился после сравнения; составное слияние процедур не выполнено.', input.targetSourceId, group[0]!.nodeId)] };
      }
      const baselineParse = parseBslRoutines(content);
      if (baselineParse.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        return { diagnostics: [blocked('Не удалось проверить план логического слияния на сохранённой версии целевого модуля.', input.targetSourceId, group[0]!.nodeId)] };
      }
      const baselineLines = splitSourceLines(content);
      const baselineEol = detectScannerEol(content);
      const baselineRoutinesByKey = new Map<string, BslRoutineInfo>();
      for (const routine of baselineParse.routines) {
        const key = routineIdentityKey(routine);
        if (!baselineRoutinesByKey.has(key)) {
          baselineRoutinesByKey.set(key, routine);
        }
      }
      for (const candidate of logicalCandidates) {
        const logical = candidate.logicalRoutine!;
        if (logical.current.source !== content && hashText(logical.current.source) !== expectedOldHash) {
          return { diagnostics: [blocked('План логического слияния и вставка процедуры рассчитаны по разным версиям целевого файла.', input.targetSourceId, candidate.nodeId)] };
        }
        const baselineRoutine = baselineRoutinesByKey.get(routineIdentityKey(logical.plan.routine));
        const baseline = baselineRoutine
          ? { source: content, routine: baselineRoutine, sourceLines: baselineLines, eol: baselineEol }
          : undefined;
        if (!baseline || !validateBslRoutineLogicalMergePlan(logical.plan, { moduleId: logical.moduleId, current: baseline }).ok) {
          return { diagnostics: [blocked('Не удалось проверить план логического слияния на сохранённой версии целевого модуля.', input.targetSourceId, candidate.nodeId)] };
        }
      }
      for (const candidate of logicalCandidates) {
        const logical = candidate.logicalRoutine!;
        const currentSnapshot = findLogicalRoutineSnapshot(content, logical.plan.routine);
        const nextContent = currentSnapshot ? applyLogicalInsertBlocks(currentSnapshot, logical.plan) : undefined;
        if (nextContent === undefined) {
          return { diagnostics: [blocked('Не удалось разрешить опорные строки логической вставки при объединении модуля.', input.targetSourceId, candidate.nodeId)] };
        }
        content = nextContent;
      }
    }
    const payloads = group.map((candidate) => candidate.bslRoutine).filter((payload): payload is NonNullable<MergeCandidate['bslRoutine']> => Boolean(payload));
    if (missingTarget && payloads.some((payload) => payload.kind !== 'insertRoutine')) {
      return { diagnostics: [blocked('В отсутствующий BSL module можно добавить только явно выбранные процедуры.', input.targetSourceId, group[0]!.nodeId)] };
    }
    const parse = parseBslRoutines(content);
    if (parse.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return { diagnostics: [blocked('Целевой BSL module не прошёл разбор перед сборкой linked writes.', input.targetSourceId, group[0]!.nodeId)] };
    }
    const removals = payloads.filter((payload) => payload.kind === 'deleteRoutine')
      .map((payload) => {
        const routine = parse.routines.find((item) => sameRoutineIdentity(item, payload.routine));
        if (!routine) {return undefined;}
        const envelope = payload.targetTextRange ?? routine.range;
        const offsets = offsetRangeFor(content, envelope);
        const exactEnvelope = offsets ? content.slice(offsets.start, offsets.end) : undefined;
        return { payload, routine, offsets, exactEnvelope };
      });
    if (removals.some((item) => !item || !item.offsets || !item.payload.targetRange
      || !sameRoutineRange(item.routine.range, item.payload.targetRange)
      || (item.payload.targetTextRange !== undefined && item.exactEnvelope !== item.payload.sourceText))) {
      return { diagnostics: [blocked('Выбранную удаляемую BSL-процедуру нельзя однозначно сопоставить с compare snapshot.', input.targetSourceId, group[0]!.nodeId)] };
    }
    for (const removal of [...removals].sort((a, b) => b!.offsets!.start - a!.offsets!.start)) {
      const item = removal!;
      const start = item.offsets!.end === content.length ? removePrecedingLineBreak(content, item.offsets!.start) : item.offsets!.start;
      content = content.slice(0, start) + content.slice(item.offsets!.end);
    }
    const insertPayloads = payloads.filter((item) => item.kind === 'insertRoutine');
    if (insertPayloads.length > 0) {
      const afterDelete = removals.length > 0 ? parseBslRoutines(content) : parse;
      if (afterDelete.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        return { diagnostics: [blocked('В целевом BSL module уже есть выбранный обработчик или процедура.', input.targetSourceId, group.find((candidate) => candidate.bslRoutine === insertPayloads[0])?.nodeId)] };
      }
      const existingRoutineKeys = new Set(afterDelete.routines.map(routineIdentityKey));
      let moduleEol = detectLineEnding(content);
      content = trimTrailingBslLineBreaks(content);
      for (const payload of insertPayloads) {
        const incoming = parseBslRoutines(payload.sourceText);
        if (incoming.diagnostics.some((diagnostic) => diagnostic.severity === 'error') || incoming.routines.length !== 1 || !sameRoutineIdentity(incoming.routines[0]!, payload.routine)) {
          return { diagnostics: [blocked('Входящая BSL-процедура не соответствует сохранённому routine candidate.', input.sourceId, group.find((candidate) => candidate.bslRoutine === payload)?.nodeId)] };
        }
        const sourceRange = payload.sourceRange;
        if (payload.sourceTextRange) {
          if (!sourceRange || !sameRoutineRange(incoming.routines[0]!.range, shiftRangeToEnvelope(payload.sourceTextRange, sourceRange))) {
            return { diagnostics: [blocked('Входящая BSL-процедура имеет повреждённый envelope capture.', input.sourceId, group.find((candidate) => candidate.bslRoutine === payload)?.nodeId)] };
          }
        }
        const key = routineIdentityKey(payload.routine);
        if (existingRoutineKeys.has(key)) {
          return { diagnostics: [blocked('В целевом BSL module уже есть выбранный обработчик или процедура.', input.targetSourceId, group.find((candidate) => candidate.bslRoutine === payload)?.nodeId)] };
        }
        const eol = moduleEol ?? detectLineEnding(payload.sourceText) ?? '\n';
        moduleEol ??= eol;
        const body = trimTrailingBslLineBreaks(payload.sourceText).replace(/\r\n|\r|\n/gu, eol);
        content = content.length === 0 ? body : `${content}${eol}${body}`;
        existingRoutineKeys.add(key);
      }
    }
    const finalParse = parseBslRoutines(content);
    if (finalParse.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return { diagnostics: [blocked('Собранный BSL module не прошёл проверку структуры процедур.', input.targetSourceId, group[0]!.nodeId)] };
    }
    const targetRelativePath = module.targetRelativePath;
    const candidate = await createCapturedOutputCandidate(input, {
      nodeId: group[0]!.nodeId,
      targetRelativePath,
      expectedTargetHash: missingTarget ? MISSING_TARGET_HASH : module.targetHash,
      content: Buffer.from(content, 'utf8'),
      witnesses: [
        { sourceId: input.sourceId, relativePath: module.sourceRelativePath, expectedHash: module.sourceHash, kind: 'file' },
        ...group.flatMap((candidate) => candidate.sourceWitnesses ?? []),
      ],
    });
    if (group.length === 1 && group[0]!.bslRoutine && !missingTarget) {
      writes.push(group[0]!);
    } else {
      writes.push(candidate);
    }
    outputs.set(targetPath, content);
  }
  return { candidates: [...writes, ...passthrough], outputs };
}

export function logicalRoutineCompositionBlockReason(
  group: readonly MergeCandidate[],
  moduleId: string,
  sourceId: string,
  snapshotId: string,
  targetPath: string,
): string | undefined {
  const expectedOldHash = group[0]?.expectedOldHash;
  if (!expectedOldHash) {return 'Для составного BSL-слияния не сохранён hash целевого файла.';}
  const routineNames = new Set<string>();
  const expectedTargetPath = normalizeAbsolutePath(targetPath);
  const moduleNodePrefix = `bsl:routine:${moduleId}:`;

  for (const candidate of group) {
    if (candidate.sourceId !== sourceId || candidate.snapshotId !== snapshotId) {
      return 'Выбранные BSL-изменения относятся к разным снимкам источника.';
    }
    if (candidate.expectedOldHash !== expectedOldHash) {
      return 'Выбранные BSL-изменения сравнивались с разными версиями целевого файла.';
    }
    if (!candidate.nodeId.startsWith(moduleNodePrefix)) {
      return 'BSL-кандидат не относится к сохранённому модулю.';
    }
    const candidateUri = candidate.bslRoutine?.targetPath ?? candidate.targetUri;
    if (!candidateUri) {return 'У BSL-кандидата не сохранён целевой путь.';}
    let candidatePath: string;
    try {candidatePath = fileURLToPath(candidateUri);} catch {candidatePath = candidateUri;}
    if (normalizeAbsolutePath(candidatePath) !== expectedTargetPath) {
      return 'Составные BSL-кандидаты указывают на разные физические пути.';
    }

    if (candidate.logicalRoutine && candidate.bslRoutine) {
      return 'Один BSL-кандидат не может одновременно содержать логический и процедурный payload.';
    }
    if (candidate.logicalRoutine) {
      const logical = candidate.logicalRoutine;
      if (candidate.kind !== 'bslLogicalRoutineMerge'
        || logical.moduleId !== moduleId
        || logical.plan.moduleId !== moduleId
        || logical.plan.status !== 'auto'
        || logical.plan.operations.length === 0
        || logical.plan.operations.some((operation) => operation.kind !== 'insertBlock')
        || hashText(logical.current.source) !== expectedOldHash) {
        return 'В составное BSL-слияние можно включать только проверенные планы вставки логических блоков из одного снимка целевого файла.';
      }
      if (addRoutineName(routineNames, logical.plan.routine.normalizedName)) {
        return 'Несколько выбранных BSL-изменений затрагивают одну и ту же процедуру.';
      }
      continue;
    }

    const routine = candidate.bslRoutine;
    if (!routine || candidate.kind !== 'bslRoutineInsert' || routine.kind !== 'insertRoutine'
      || routine.expectedOldHash !== expectedOldHash) {
      return 'С логическими вставками можно объединять только независимые вставки процедур.';
    }
    if (addRoutineName(routineNames, routine.routine.normalizedName)) {
      return 'Несколько выбранных BSL-изменений затрагивают одну и ту же процедуру.';
    }
  }

  return undefined;
}

function addRoutineName(routineNames: Set<string>, normalizedName: string): boolean {
  if (!normalizedName || routineNames.has(normalizedName)) {return true;}
  routineNames.add(normalizedName);
  return false;
}

function shiftRangeToEnvelope(
  envelope: BslTextRange,
  routine: BslTextRange,
): BslTextRange {
  return {
    startLine: routine.startLine - envelope.startLine + 1,
    startColumn: routine.startLine === envelope.startLine ? routine.startColumn - envelope.startColumn + 1 : routine.startColumn,
    endLine: routine.endLine - envelope.startLine + 1,
    endColumn: routine.endColumn,
  };
}

function routineIdentityKey(
  routine: { readonly normalizedName: string; readonly kind: string; readonly exported: boolean },
): string {
  return `${routine.normalizedName}\0${routine.kind}\0${routine.exported ? '1' : '0'}`;
}

function sameRoutineIdentity(
  routine: { readonly normalizedName: string; readonly kind: string; readonly exported: boolean },
  expected: NonNullable<MergeCandidate['bslRoutine']>['routine'],
): boolean {
  return routine.normalizedName === expected.normalizedName && routine.kind === expected.kind && routine.exported === expected.exported;
}

function sameRoutineRange(
  left: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
  right: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
): boolean {
  return left.startLine === right.startLine && left.startColumn === right.startColumn && left.endLine === right.endLine && left.endColumn === right.endColumn;
}

function removePrecedingLineBreak(source: string, start: number): number {
  if (source.slice(start - 2, start) === '\r\n') {return start - 2;}
  if (source[start - 1] === '\n' || source[start - 1] === '\r') {return start - 1;}
  return start;
}

function detectLineEnding(source: string): string | undefined {
  const match = /\r\n|\r|\n/u.exec(source);
  return match?.[0];
}
