import * as path from 'path';

import { parseBslRoutines } from '../../bsl/routineRangeProvider';
import { ensureCfeModulePropertyState } from '../../extensionSupport/cfeProject/interceptorService';
import type { CompareMessage } from '../domain/compareContracts';
import { trimTrailingBslLineBreaks } from '../bsl/bslLineEndings';
import { applyLogicalInsertBlocks } from '../bsl/bslRoutineLogicalApply';
import { validateBslRoutineLogicalMergePlan } from '../bsl/bslRoutineMergeExecutorGuard';
import { hashText } from '../bsl/bslRoutineLogicalScanner';
import { composeBslCandidates } from '../linkedDesignerBslMaterializer';
import { captureMergePath } from '../merge/mergeSnapshot';
import type { MergeCandidate, MergeFileWitness } from '../merge/mergePreview';
import { createCapturedExtensionWriteCandidate } from './extensionCapturedWriteBuilder';
import { makeExtensionLinkedBslContext, type ExtensionLinkedRoutineSelection } from './extensionLinkedDesignerBsl';
import type { ExtensionBslModuleSnapshot, ExtensionBslWholeModuleSelection } from './extensionBslModuleTypes';
import type { ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionMaterializerInput, ExtensionTransferRow } from './extensionTransfer';

const RIGHT_SOURCE_ID = 'right-source';

export type ExtensionBslSelectionResolution =
  | { readonly kind: 'routine'; readonly source: 'linked' | 'standard'; readonly rowId: string; readonly selection: ExtensionLinkedRoutineSelection }
  | { readonly kind: 'module'; readonly rowId: string; readonly selection: ExtensionBslWholeModuleSelection }
  | { readonly kind: 'invalid'; readonly message: string };

export function resolveExtensionBslSelection(input: {
  readonly nodeId: string;
  readonly rows: ReadonlyMap<string, ExtensionTransferRow | undefined>;
  readonly compare: ExtensionMaterializerInput;
}): ExtensionBslSelectionResolution | undefined {
  const linkedRoutine = input.compare.linkedRoutineSelections?.get(input.nodeId);
  if (linkedRoutine) {
    const row = input.rows.get(linkedRoutine.rowId);
    return !row || linkedRoutine.nodeId !== input.nodeId
      ? { kind: 'invalid', message: 'Выбранная процедура формы отсутствует в текущем linked compare snapshot.' }
      : { kind: 'routine', source: 'linked', rowId: row.id, selection: linkedRoutine };
  }
  const standardRoutine = input.compare.extensionBslRoutineSelections?.get(input.nodeId);
  if (standardRoutine) {
    const row = input.rows.get(standardRoutine.rowId);
    return !row || standardRoutine.nodeId !== input.nodeId
      ? { kind: 'invalid', message: 'Выбранная стандартная BSL-процедура отсутствует в текущем compare snapshot.' }
      : { kind: 'routine', source: 'standard', rowId: row.id, selection: standardRoutine };
  }
  const module = input.compare.extensionBslModuleSelections?.get(input.nodeId);
  if (module) {
    const row = input.rows.get(module.rowId);
    return !row || module.nodeId !== input.nodeId
      ? { kind: 'invalid', message: 'Выбранный стандартный BSL-модуль отсутствует в текущем compare snapshot.' }
      : { kind: 'module', rowId: row.id, selection: module };
  }
  return undefined;
}

export async function materializeExtensionBslCandidates(input: {
  readonly compare: ExtensionMaterializerInput;
  readonly linkedRoutineSelections: readonly ExtensionLinkedRoutineSelection[];
  readonly extensionRoutineSelections: readonly ExtensionLinkedRoutineSelection[];
  readonly moduleSelections: readonly ExtensionBslWholeModuleSelection[];
  readonly moduleSnapshots: readonly ExtensionBslModuleSnapshot[];
  readonly rows: ReadonlyMap<string, ExtensionTransferRow | undefined>;
  readonly roots: ReadonlyMap<string, ExtensionMetadataIndex>;
  readonly allowLinkedComposition: boolean;
}): Promise<{ readonly candidates: MergeCandidate[]; readonly diagnostics: CompareMessage[] }> {
  const candidates: MergeCandidate[] = [];
  const diagnostics: CompareMessage[] = [];
  if (input.linkedRoutineSelections.length > 0) {
    const compare = input.compare;
    const linkedContext = makeExtensionLinkedBslContext({
      targetRootPath: compare.target.canonicalRootPath ?? compare.target.rootPath,
      sourceRootPath: compare.incoming.canonicalRootPath ?? compare.incoming.rootPath,
      targetSourceId: compare.target.sourceId,
      sourceId: compare.incoming.sourceId,
      rightSnapshotId: compare.rightSnapshotId,
      session: compare.session,
    }, compare.linkedFormModules ?? []);
    const routineCandidates: MergeCandidate[] = [];
    for (const selection of input.linkedRoutineSelections) {
      const result = await selection.candidateFactory();
      if (!result.ok) {diagnostics.push(...result.diagnostics);}
      else {routineCandidates.push(result.candidate);}
    }
    if (input.allowLinkedComposition && diagnostics.length === 0) {
      const composed = await composeBslCandidates(linkedContext, routineCandidates);
      if ('diagnostics' in composed) {diagnostics.push(...composed.diagnostics);}
      else {candidates.push(...composed.candidates);}
    }
  }
  if (input.extensionRoutineSelections.length > 0) {
    const composed = await materializeExtensionBslRoutineWrites({
      compare: input.compare,
      selections: input.extensionRoutineSelections,
      snapshots: input.moduleSnapshots,
      rows: input.rows,
      roots: input.roots,
    });
    diagnostics.push(...composed.diagnostics);
    candidates.push(...composed.candidates);
  }
  if (input.moduleSelections.length > 0) {
    const descriptorUpdates = new Map<string, { row: ExtensionTransferRow; content: Buffer; nodeId: string; witnesses: MergeFileWitness[] }>();
    const orderedModuleSelections = [...input.moduleSelections].sort((left, right) =>
      stableTextOrder(left.rowId, right.rowId) || stableTextOrder(left.moduleKind, right.moduleKind),
    );
    for (const selection of orderedModuleSelections) {
      const row = input.rows.get(selection.rowId);
      if (!row?.incoming || !row.target) {
        diagnostics.push(compareDiagnostic('Owner row выбранного BSL-модуля устарел.', RIGHT_SOURCE_ID, selection.nodeId));
        continue;
      }
      const candidate = await createCapturedExtensionWriteCandidate(input.compare, row, {
        relativePath: selection.targetRelativePath,
        content: selection.content,
        sourceWitnesses: selection.sourceWitnesses,
      }, input.roots);
      if ('diagnostic' in candidate) {
        diagnostics.push(candidate.diagnostic);
      } else {
        candidates.push({ ...candidate, nodeId: selection.nodeId });
      }
      if (row.target.identity?.ownership !== 'adopted' || !input.compare.target.formatVersion) {continue;}
      if (!row.target.descriptorContent || !row.target.descriptorRelativePath) {
        diagnostics.push(compareDiagnostic('Не удалось захватить target owner descriptor для обновления PropertyState.', input.compare.target.sourceId, selection.nodeId));
        continue;
      }
      const existing = descriptorUpdates.get(row.id);
      try {
        const current = existing?.content.toString('utf8') ?? row.target.descriptorContent.toString('utf8');
        const updated = ensureCfeModulePropertyState(current, row.target.metadataType, selection.moduleKind, input.compare.target.formatVersion);
        if (updated.changed) {
          descriptorUpdates.set(row.id, {
            row,
            content: Buffer.from(updated.content, 'utf8'),
            nodeId: existing?.nodeId ?? selection.nodeId,
            witnesses: [...(existing?.witnesses ?? []), ...selection.sourceWitnesses],
          });
        } else if (existing) {
          descriptorUpdates.set(row.id, { ...existing, witnesses: [...existing.witnesses, ...selection.sourceWitnesses] });
        }
      } catch (error) {
        diagnostics.push(compareDiagnostic(
          `Не удалось безопасно обновить PropertyState target owner: ${error instanceof Error ? error.message : String(error)}`,
          input.compare.target.sourceId,
          selection.nodeId,
        ));
      }
    }
    for (const update of [...descriptorUpdates.entries()].sort(([left], [right]) => stableTextOrder(left, right)).map(([, value]) => value)) {
      const relativePath = update.row.target?.descriptorRelativePath;
      if (!relativePath) {
        diagnostics.push(compareDiagnostic('Target owner descriptor path отсутствует.', input.compare.target.sourceId, update.nodeId));
        continue;
      }
      const candidate = await createCapturedExtensionWriteCandidate(input.compare, update.row, {
        relativePath,
        content: update.content,
        sourceWitnesses: update.witnesses,
      }, input.roots);
      if ('diagnostic' in candidate) {diagnostics.push(candidate.diagnostic);}
      else {candidates.push({ ...candidate, nodeId: update.nodeId });}
    }
  }
  return { candidates, diagnostics };
}

async function materializeExtensionBslRoutineWrites(input: {
  readonly compare: ExtensionMaterializerInput;
  readonly selections: readonly ExtensionLinkedRoutineSelection[];
  readonly snapshots: readonly ExtensionBslModuleSnapshot[];
  readonly rows: ReadonlyMap<string, ExtensionTransferRow | undefined>;
  readonly roots: ReadonlyMap<string, ExtensionMetadataIndex>;
}): Promise<{ readonly candidates: MergeCandidate[]; readonly diagnostics: CompareMessage[] }> {
  const diagnostics: CompareMessage[] = [];
  const groups = new Map<string, MergeCandidate[]>();
  for (const selection of input.selections) {
    const result = await selection.candidateFactory();
    if (!result.ok) {diagnostics.push(...result.diagnostics); continue;}
    groups.set(selection.moduleId, [...(groups.get(selection.moduleId) ?? []), result.candidate]);
  }
  if (diagnostics.length > 0) {return { diagnostics, candidates: [] };}

  const candidates: MergeCandidate[] = [];
  const snapshots = new Map(input.snapshots.map((snapshot) => [snapshot.moduleId, snapshot]));
  for (const [moduleId, group] of [...groups.entries()].sort(([left], [right]) => stableTextOrder(left, right))) {
    const orderedGroup = [...group].sort((left, right) => routineCandidatePosition(left) - routineCandidatePosition(right)
      || stableTextOrder(left.nodeId, right.nodeId));
    const module = snapshots.get(moduleId);
    const row = module ? input.rows.get(module.rowId) : undefined;
    if (!module || !row?.target || !row.incoming || !module.targetHash || !module.sourceHash || !module.sourceRelativePath) {
      diagnostics.push(compareDiagnostic('Compare snapshot не сохранил paired standard BSL module context.', RIGHT_SOURCE_ID, orderedGroup[0]?.nodeId));
      continue;
    }
    const targetPath = path.join(input.compare.target.canonicalRootPath ?? input.compare.target.rootPath, module.targetRelativePath);
    const targetSnapshot = await captureMergePath(targetPath, { retainContent: true }).catch(() => undefined);
    if (!targetSnapshot || targetSnapshot.state !== 'file' || targetSnapshot.hash !== module.targetHash || targetSnapshot.contentBase64 === undefined) {
      diagnostics.push(compareDiagnostic(`Целевой BSL-модуль изменился после compare: ${module.targetRelativePath}`, input.compare.target.sourceId, orderedGroup[0]?.nodeId));
      continue;
    }
    let content = Buffer.from(targetSnapshot.contentBase64, 'base64').toString('utf8');
    const targetSemanticHash = hashText(content);
    if (orderedGroup.some((candidate) => candidate.expectedOldHash !== targetSemanticHash)) {
      diagnostics.push(compareDiagnostic('Кандидат BSL-процедуры ссылается на другой target snapshot.', input.compare.target.sourceId, orderedGroup[0]?.nodeId));
      continue;
    }
    const initialParse = parseBslRoutines(content);
    if (initialParse.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      diagnostics.push(compareDiagnostic('Целевой BSL-модуль не прошёл разбор перед сборкой выбранных процедур.', input.compare.target.sourceId, orderedGroup[0]?.nodeId));
      continue;
    }
    let moduleFailed = false;
    for (const candidate of orderedGroup.filter((item) => item.logicalRoutine)) {
      const logical = candidate.logicalRoutine!;
      if (logical.moduleId !== moduleId) {
        diagnostics.push(compareDiagnostic('Logical BSL-кандидат связан с другим модулем.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const parsed = parseBslRoutines(content);
      const routineMatches = parsed.routines.filter((routine) => routine.normalizedName === logical.plan.routine.normalizedName
        && routine.kind === logical.plan.routine.kind && routine.exported === logical.plan.routine.exported);
      if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error') || routineMatches.length !== 1) {
        diagnostics.push(compareDiagnostic('Текущую target-процедуру нельзя однозначно подтвердить перед сборкой.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const current = { source: content, routine: routineMatches[0]! };
      const guard = validateBslRoutineLogicalMergePlan(logical.plan, { moduleId, current });
      if (!guard.ok) {
        diagnostics.push(compareDiagnostic(guard.diagnostics[0]?.message ?? 'Логический BSL guard заблокировал candidate.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const next = applyLogicalInsertBlocks(current, logical.plan);
      if (next === undefined) {
        diagnostics.push(compareDiagnostic('Не удалось разрешить якоря безопасной логической вставки.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      content = next;
    }
    for (const candidate of orderedGroup.filter((item) => item.cfeChangeAndValidate)) {
      const replacement = candidate.cfeChangeAndValidate!;
      if (module.targetHash !== replacement.expectedTargetModuleHash) {
        diagnostics.push(compareDiagnostic('C&V target snapshot не совпадает с compare snapshot.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const firstIndex = content.indexOf(replacement.targetEnvelope);
      const lastIndex = content.lastIndexOf(replacement.targetEnvelope);
      if (firstIndex < 0 || firstIndex !== lastIndex) {
        diagnostics.push(compareDiagnostic('C&V target envelope отсутствует или неоднозначен после compare.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const eol = /\r\n|\r|\n/u.exec(content)?.[0] ?? '\n';
      const sourceEnvelope = replacement.sourceEnvelope.replace(/\r\n|\r|\n/gu, eol);
      content = `${content.slice(0, firstIndex)}${sourceEnvelope}${content.slice(firstIndex + replacement.targetEnvelope.length)}`;
    }
    for (const candidate of orderedGroup.filter((item) => item.bslRoutine && !item.cfeChangeAndValidate)) {
      const payload = candidate.bslRoutine!;
      const incoming = parseBslRoutines(payload.sourceText);
      if (payload.kind !== 'insertRoutine' || incoming.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
        || incoming.routines.length !== 1 || !sameExtensionRoutineIdentity(incoming.routines[0]!, payload.routine)) {
        diagnostics.push(compareDiagnostic('Входящая процедура не соответствует сохранённому атомарному routine candidate.', RIGHT_SOURCE_ID, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      if (payload.sourceTextRange && (!payload.sourceRange
        || !sameExtensionRoutineRange(incoming.routines[0]!.range, shiftExtensionRangeToEnvelope(payload.sourceTextRange, payload.sourceRange)))) {
        diagnostics.push(compareDiagnostic('Атомарный BSL envelope процедуры повреждён.', RIGHT_SOURCE_ID, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      const current = parseBslRoutines(content);
      if (current.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
        || current.routines.some((routine) => sameExtensionRoutineIdentity(routine, payload.routine))) {
        diagnostics.push(compareDiagnostic('В target уже есть выбранная процедура; повторная вставка заблокирована.', input.compare.target.sourceId, candidate.nodeId));
        moduleFailed = true;
        continue;
      }
      content = appendExtensionBslRoutine(content, payload.sourceText);
    }
    if (moduleFailed) {continue;}
    const finalParse = parseBslRoutines(content);
    if (finalParse.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      diagnostics.push(compareDiagnostic('Собранный BSL-модуль не прошёл структурную проверку процедур.', input.compare.target.sourceId, orderedGroup[0]?.nodeId));
      continue;
    }
    const sourceWitnesses = dedupeWitnesses([
      ...module.sourceWitnesses,
      ...orderedGroup.flatMap((candidate) => candidate.sourceWitnesses ?? []),
    ]).sort((left, right) => stableTextOrder(`${left.sourceId}\0${left.relativePath}\0${left.kind ?? 'file'}`, `${right.sourceId}\0${right.relativePath}\0${right.kind ?? 'file'}`));
    const write = await createCapturedExtensionWriteCandidate(input.compare, row, {
      relativePath: module.targetRelativePath,
      content: Buffer.from(content, 'utf8'),
      sourceWitnesses,
    }, input.roots);
    if ('diagnostic' in write) {diagnostics.push(write.diagnostic);}
    else {candidates.push({ ...write, nodeId: orderedGroup[0]!.nodeId });}
  }
  return { candidates, diagnostics };
}

function routineCandidatePosition(candidate: MergeCandidate): number {
  return candidate.bslRoutine?.sourceTextRange?.startLine
    ?? candidate.bslRoutine?.sourceRange?.startLine
    ?? candidate.logicalRoutine?.current.routine.range.startLine
    ?? Number.MAX_SAFE_INTEGER;
}

function stableTextOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sameExtensionRoutineIdentity(
  routine: { readonly normalizedName: string; readonly kind: string; readonly exported: boolean },
  expected: NonNullable<MergeCandidate['bslRoutine']>['routine'],
): boolean {
  return routine.normalizedName === expected.normalizedName && routine.kind === expected.kind && routine.exported === expected.exported;
}

function sameExtensionRoutineRange(
  left: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
  right: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
): boolean {
  return left.startLine === right.startLine && left.startColumn === right.startColumn
    && left.endLine === right.endLine && left.endColumn === right.endColumn;
}

function shiftExtensionRangeToEnvelope(
  envelope: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
  routine: { readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number },
) {
  return {
    startLine: routine.startLine - envelope.startLine + 1,
    startColumn: routine.startLine === envelope.startLine ? routine.startColumn - envelope.startColumn + 1 : routine.startColumn,
    endLine: routine.endLine - envelope.startLine + 1,
    endColumn: routine.endColumn,
  };
}

function appendExtensionBslRoutine(source: string, routineSource: string): string {
  const eol = /\r\n|\r|\n/u.exec(source)?.[0] ?? /\r\n|\r|\n/u.exec(routineSource)?.[0] ?? '\n';
  const current = trimTrailingBslLineBreaks(source);
  const routine = trimTrailingBslLineBreaks(routineSource).replace(/\r\n|\r|\n/gu, eol);
  return current.length === 0 ? routine : `${current}${eol}${routine}`;
}

function dedupeWitnesses(witnesses: readonly MergeFileWitness[]): MergeFileWitness[] {
  const byKey = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {
    byKey.set(`${witness.sourceId}\0${witness.relativePath}\0${witness.kind ?? 'file'}`, { ...witness });
  }
  return [...byKey.values()];
}

function compareDiagnostic(message: string, sourceId: string, nodeId?: string): CompareMessage {
  return {
    severity: 'error',
    code: 'EXTENSION_TRANSFER_BLOCKED',
    phase: 'compare',
    sourceId,
    nodeId,
    blocking: true,
    suggestedAction: message,
  };
}
