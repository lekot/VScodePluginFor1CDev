import * as fs from 'fs/promises';
import { pathToFileURL } from 'url';

import type { BslRoutineInfo, BslTextRange } from '../../bsl/bslRoutineTypes';
import type { ExecutableCandidateFactory } from '../adapters/mergeAdapter';
import type { CompareMessage } from '../domain/compareContracts';
import { captureBslRoutineSpan, createBslRoutineSpanIndex, type BslRoutineSpanIndex } from '../linkedDesignerRoutineSpan';
import { indexBslModuleSource, type BslModuleIndexEntry } from './bslModuleIndexer';
import type { BslRoutineDiffItem, BslRoutineDiffResult } from './bslRoutineDiff';
import { applyLogicalInsertBlocks } from './bslRoutineLogicalApply';
import { createBslRoutineLogicalMergePlan } from './bslRoutineLogicalMerge';
import {
  detectEol as detectScannerEol,
  hashText,
  splitSourceLines,
} from './bslRoutineLogicalScanner';
import type { BslRoutineLogicalMergePlan, BslRoutineLogicalSnapshot } from './bslRoutineMergePlanTypes';

const RIGHT_SOURCE_ID = 'right-source';

export function registerExecutableRoutineCandidates(input: {
  left: BslModuleIndexEntry;
  right: BslModuleIndexEntry;
  diff: BslRoutineDiffResult;
  leftSource: string | undefined;
  rightSource: string | undefined;
  rightSnapshotId: string;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
}): Map<string, string> {
  const blockedRoutineReasons = new Map<string, string>();
  const diff = input.diff;
  const blockingDiagnostics = [
    ...input.left.diagnostics,
    ...input.right.diagnostics,
    ...diff.diagnostics,
  ].filter((diagnostic) => diagnostic.blocking);

  if (blockingDiagnostics.length > 0 || input.leftSource === undefined || input.rightSource === undefined) {
    return blockedRoutineReasons;
  }

  let leftLines: ReturnType<typeof splitSourceLines> | undefined;
  let leftEol: string | undefined;
  let rightLines: ReturnType<typeof splitSourceLines> | undefined;
  let rightEol: string | undefined;
  let rightSpanIndex: BslRoutineSpanIndex | undefined;

  for (const routine of diff.routines) {
    const nodeId = `bsl:routine:${diff.moduleId}:${routine.normalizedName}`;
    if (routine.mergeBlockReason) {
      blockedRoutineReasons.set(nodeId, routine.mergeBlockReason);
      continue;
    }
    if (routine.status === 'added' && routine.right) {
      rightSpanIndex ??= createBslRoutineSpanIndex(input.rightSource);
      registerAddedRoutineCandidate({
        left: input.left,
        rightSource: input.rightSource,
        rightSpanIndex,
        rightSnapshotId: input.rightSnapshotId,
        candidateFactories: input.candidateFactories,
        nodeId,
        routine: routine.right,
      });
      continue;
    }
    if (routine.status === 'deleted' && routine.left) {
      registerDeletedRoutineCandidate({
        left: input.left,
        rightSnapshotId: input.rightSnapshotId,
        candidateFactories: input.candidateFactories,
        nodeId,
        routine: routine.left,
      });
      continue;
    }
    if (!isExecutableRoutineDiff(routine)) {
      if (routine.status === 'changed') {
        blockedRoutineReasons.set(
          nodeId,
          'Не удалось подтвердить соответствие процедуры между версиями; проверьте её идентичность и объедините изменения вручную.'
        );
      }
      continue;
    }

    leftLines ??= splitSourceLines(input.leftSource);
    leftEol ??= detectScannerEol(input.leftSource);
    rightLines ??= splitSourceLines(input.rightSource);
    rightEol ??= detectScannerEol(input.rightSource);
    const baseForScan: BslRoutineLogicalSnapshot = {
      source: input.leftSource,
      routine: routine.left,
      sourceLines: leftLines,
      eol: leftEol,
    };
    const incomingForScan: BslRoutineLogicalSnapshot = {
      source: input.rightSource,
      routine: routine.right,
      sourceLines: rightLines,
      eol: rightEol,
    };
    const plan = createBslRoutineLogicalMergePlan({
      moduleId: diff.moduleId,
      base: baseForScan,
      current: baseForScan,
      incoming: incomingForScan,
    });
    if (plan.status !== 'auto') {
      blockedRoutineReasons.set(nodeId, describeManualBslRoutineMergeReason(plan));
      continue;
    }
    const base: BslRoutineLogicalSnapshot = { source: input.leftSource, routine: routine.left };
    const incoming: BslRoutineLogicalSnapshot = { source: input.rightSource, routine: routine.right };
    const leftIdentity = input.left.identity;
    const { rightSnapshotId } = input;
    input.candidateFactories.set(nodeId, async () => {
      const currentTargetSource = await fs.readFile(leftIdentity.filePath, 'utf-8');
      const current = currentSnapshotFor({
        moduleId: diff.moduleId,
        identity: leftIdentity,
        source: currentTargetSource,
        routine,
      });
      if (!current) {
        return {
          ok: false,
          diagnostics: [
            previewDiagnostic(
              'MERGE_LOGICAL_GUARD_BLOCKED',
              RIGHT_SOURCE_ID,
              nodeId,
              leftIdentity.filePath,
              'Текущую версию целевой процедуры не удалось разобрать перед preview.'
            ),
          ],
        };
      }
      const currentGuard = createBslRoutineLogicalMergePlan({
        moduleId: diff.moduleId,
        base,
        current,
        incoming,
      });
      if (currentGuard.status !== 'auto') {
        return {
          ok: false,
          diagnostics: currentGuard.diagnostics.map((item) =>
            previewDiagnostic(
              'MERGE_LOGICAL_GUARD_BLOCKED',
              RIGHT_SOURCE_ID,
              nodeId,
              leftIdentity.filePath,
              item.message
            )
          ),
        };
      }
      const plannedNextSource = applyLogicalInsertBlocks(current, plan);
      if (!plannedNextSource) {
        return {
          ok: false,
          diagnostics: [
            previewDiagnostic(
              'MERGE_LOGICAL_GUARD_BLOCKED',
              RIGHT_SOURCE_ID,
              nodeId,
              leftIdentity.filePath,
              'Logical insert anchor cannot be resolved for preview.'
            ),
          ],
        };
      }
      return {
        ok: true,
        candidate: {
          kind: 'bslLogicalRoutineMerge',
          sourceId: RIGHT_SOURCE_ID,
          snapshotId: rightSnapshotId,
          nodeId,
          targetUri: pathToFileURL(leftIdentity.filePath).toString(),
          expectedOldHash: hashText(currentTargetSource),
          newHash: hashText(plannedNextSource),
          logicalRoutine: {
            moduleId: diff.moduleId,
            current,
            plan,
          },
        },
      };
    });
  }

  return blockedRoutineReasons;
}

function describeManualBslRoutineMergeReason(plan: BslRoutineLogicalMergePlan): string {
  const reasons = new Set(plan.diagnostics.map((diagnostic) => diagnostic.reason));
  if (reasons.has('routine-identity-changed')) {
    return 'Сигнатура или идентичность процедуры различается между версиями; сопоставьте объявление и объедините изменения вручную.';
  }
  if (reasons.has('scanner-diagnostic')) {
    return 'Не удалось безопасно разобрать процедуру для автоматического слияния; проверьте её структуру и объедините изменения вручную.';
  }
  if (reasons.has('changed-existing-node')) {
    return 'Изменена существующая логика процедуры; автоматическое слияние поддерживает только безопасные вставки. Объедините изменения вручную.';
  }
  if (reasons.has('unsupported-inserted-node') || reasons.has('statement-group-anchor')) {
    return 'В процедуре есть конструкции, которые автоматический перенос не поддерживает; объедините её изменения вручную.';
  }
  if (reasons.has('no-logical-insertion')) {
    return 'Изменение процедуры требует замены или удаления логики, которые не сливаются автоматически. Объедините изменения вручную.';
  }
  if (
    reasons.has('ambiguous-anchor') ||
    reasons.has('anchor-changed') ||
    reasons.has('interval-material-changed') ||
    reasons.has('missing-anchor') ||
    reasons.has('anchor-order-changed')
  ) {
    return 'Не удалось подтвердить безопасные границы изменения процедуры; проверьте изменения и объедините их вручную.';
  }
  return 'Изменения процедуры не удалось безопасно объединить автоматически; сопоставьте версии и выполните слияние вручную.';
}

function registerAddedRoutineCandidate(input: {
  left: BslModuleIndexEntry;
  rightSource: string;
  rightSpanIndex?: BslRoutineSpanIndex;
  rightSnapshotId: string;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
  nodeId: string;
  routine: BslRoutineInfo;
}): void {
  const sourceSpan = captureBslRoutineSpan(input.rightSource, input.routine, input.rightSpanIndex);
  if (!sourceSpan) {
    return;
  }
  const sourceText = sourceSpan.sourceText;
  const leftIdentity = input.left.identity;
  const { rightSnapshotId, nodeId, routine: addedRoutine } = input;

  input.candidateFactories.set(nodeId, async () => {
    const currentTargetSource = await fs.readFile(leftIdentity.filePath, 'utf-8');
    const current = indexBslModuleSource({
      identity: leftIdentity,
      source: currentTargetSource,
    });
    if (current.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return routineGuardDiagnostic(
        nodeId,
        leftIdentity.filePath,
        'Current target BSL module cannot be parsed before preview.'
      );
    }
    if (current.routines.some((routine) => sameRoutineIdentity(routine, addedRoutine))) {
      return routineGuardDiagnostic(
        nodeId,
        leftIdentity.filePath,
        'Current target BSL module already contains this routine.'
      );
    }

    const targetUri = pathToFileURL(leftIdentity.filePath).toString();
    const expectedOldHash = hashText(currentTargetSource);
    const plannedNextSource = applyRoutineInsertPreview(currentTargetSource, sourceText);
    const newHash = hashText(plannedNextSource);
    return {
      ok: true,
      candidate: {
        kind: 'bslRoutineInsert',
        sourceId: RIGHT_SOURCE_ID,
        snapshotId: rightSnapshotId,
        nodeId,
        targetUri,
        expectedOldHash,
        newHash,
        bslRoutine: {
          kind: 'insertRoutine',
          targetPath: targetUri,
          expectedOldHash,
          newHash,
          routine: routineIdentity(addedRoutine),
          sourceText,
          sourceRange: addedRoutine.range,
          sourceTextRange: sourceSpan.sourceTextRange,
        },
      },
    };
  });
}

function registerDeletedRoutineCandidate(input: {
  left: BslModuleIndexEntry;
  rightSnapshotId: string;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
  nodeId: string;
  routine: BslRoutineInfo;
}): void {
  const leftIdentity = input.left.identity;
  const { rightSnapshotId, nodeId, routine: deletedRoutine } = input;
  input.candidateFactories.set(nodeId, async () => {
    const currentTargetSource = await fs.readFile(leftIdentity.filePath, 'utf-8');
    const current = indexBslModuleSource({
      identity: leftIdentity,
      source: currentTargetSource,
    });
    if (current.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return routineGuardDiagnostic(
        nodeId,
        leftIdentity.filePath,
        'Current target BSL module cannot be parsed before preview.'
      );
    }

    const currentRoutine = current.routines.find((routine) =>
      sameRoutineIdentity(routine, deletedRoutine)
    );
    const sourceSpan = currentRoutine ? captureBslRoutineSpan(currentTargetSource, currentRoutine) : undefined;
    const sourceText = sourceSpan?.sourceText;
    const plannedNextSource = currentRoutine
      ? applyRoutineDeletePreview(currentTargetSource, sourceSpan?.sourceTextRange ?? currentRoutine.range)
      : undefined;
    if (!currentRoutine || !sourceText || plannedNextSource === undefined) {
      return routineGuardDiagnostic(
        nodeId,
        leftIdentity.filePath,
        'Current target BSL routine cannot be resolved before preview.'
      );
    }

    const targetUri = pathToFileURL(leftIdentity.filePath).toString();
    const expectedOldHash = hashText(currentTargetSource);
    const newHash = hashText(plannedNextSource);
    return {
      ok: true,
      candidate: {
        kind: 'bslRoutineDelete',
        sourceId: RIGHT_SOURCE_ID,
        snapshotId: rightSnapshotId,
        nodeId,
        targetUri,
        expectedOldHash,
        newHash,
        bslRoutine: {
          kind: 'deleteRoutine',
          targetPath: targetUri,
          expectedOldHash,
          newHash,
          routine: routineIdentity(currentRoutine),
          sourceText,
          targetRange: currentRoutine.range,
          targetTextRange: sourceSpan!.sourceTextRange,
        },
      },
    };
  });
}

function routineGuardDiagnostic(
  nodeId: string,
  filePath: string,
  suggestedAction: string
): ReturnType<ExecutableCandidateFactory> {
  return Promise.resolve({
    ok: false,
    diagnostics: [
      previewDiagnostic(
        'MERGE_BSL_ROUTINE_GUARD_BLOCKED',
        RIGHT_SOURCE_ID,
        nodeId,
        filePath,
        suggestedAction
      ),
    ],
  });
}

function currentSnapshotFor(input: {
  moduleId: string;
  identity: BslModuleIndexEntry['identity'];
  source: string;
  routine: BslRoutineDiffItem;
}): BslRoutineLogicalSnapshot | undefined {
  const indexed = indexBslModuleSource({
    identity: input.identity,
    source: input.source,
  });
  if (indexed.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    return undefined;
  }

  const routine = indexed.routines.find(
    (candidate) =>
      candidate.normalizedName === input.routine.normalizedName &&
      candidate.kind === input.routine.left?.kind &&
      candidate.exported === input.routine.left?.exported
  );
  return routine
    ? {
        source: input.source,
        routine,
      }
    : undefined;
}

function normalizeEol(text: string, eol: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, eol);
}

function applyRoutineInsertPreview(source: string, routineSourceText: string): string {
  const eol = detectEol(source) ?? detectEol(routineSourceText) ?? '\n';
  const currentText = trimTrailingLineBreaks(source);
  const routineText = normalizeEol(trimTrailingLineBreaks(routineSourceText), eol);
  return currentText.length === 0 ? routineText : `${currentText}${eol}${routineText}`;
}

function applyRoutineDeletePreview(source: string, range: BslTextRange): string | undefined {
  const offsetRange = offsetRangeFor(source, range);
  if (!offsetRange) {
    return undefined;
  }

  const adjustedStart =
    offsetRange.end === source.length
      ? removePrecedingEolStart(source, offsetRange.start)
      : offsetRange.start;
  return source.slice(0, adjustedStart) + source.slice(offsetRange.end);
}

function routineIdentity(routine: BslRoutineInfo): {
  name: string;
  normalizedName: string;
  kind: BslRoutineInfo['kind'];
  exported: boolean;
} {
  return {
    name: routine.name,
    normalizedName: routine.normalizedName,
    kind: routine.kind,
    exported: routine.exported,
  };
}

function sameRoutineIdentity(left: BslRoutineInfo, right: BslRoutineInfo): boolean {
  return (
    left.normalizedName === right.normalizedName &&
    left.kind === right.kind &&
    left.exported === right.exported
  );
}

function offsetRangeFor(
  source: string,
  range: BslTextRange
): { start: number; end: number } | undefined {
  const start = offsetForPosition(source, range.startLine, range.startColumn);
  const end = offsetForPosition(source, range.endLine, range.endColumn);
  return start === undefined || end === undefined || end < start ? undefined : { start, end };
}

function offsetForPosition(
  source: string,
  lineNumber: number,
  columnNumber: number
): number | undefined {
  if (lineNumber < 1 || columnNumber < 1) {
    return undefined;
  }

  const lines = splitSourceLines(source);
  const line = lines[lineNumber - 1];
  if (!line || columnNumber > line.text.length + 1) {
    return undefined;
  }

  let lineStart = 0;
  for (let i = 0; i < lineNumber - 1; i += 1) {
    lineStart += lines[i]!.text.length + lines[i]!.eol.length;
  }
  return lineStart + columnNumber - 1;
}

function removePrecedingEolStart(source: string, start: number): number {
  if (start >= 2 && source.slice(start - 2, start) === '\r\n') {
    return start - 2;
  }
  if (start >= 1 && (source[start - 1] === '\n' || source[start - 1] === '\r')) {
    return start - 1;
  }

  return start;
}

function detectEol(source: string): string | undefined {
  const crlf = source.indexOf('\r\n');
  if (crlf >= 0) {
    return '\r\n';
  }
  const lf = source.indexOf('\n');
  if (lf >= 0) {
    return '\n';
  }
  const cr = source.indexOf('\r');
  return cr >= 0 ? '\r' : undefined;
}

function trimTrailingLineBreaks(source: string): string {
  let end = source.length;
  while (end > 0) {
    const char = source.charCodeAt(end - 1);
    if (char !== 10 && char !== 13) {
      break;
    }
    end -= 1;
  }

  return end === source.length ? source : source.slice(0, end);
}

function isExecutableRoutineDiff(
  routine: BslRoutineDiffItem
): routine is BslRoutineDiffItem & Required<Pick<BslRoutineDiffItem, 'left' | 'right'>> {
  return routine.status === 'changed' && Boolean(routine.left && routine.right);
}

function previewDiagnostic(
  code: string,
  sourceId: string,
  nodeId: string,
  diagnosticPath: string,
  suggestedAction: string
): CompareMessage {
  return {
    severity: 'error',
    code,
    phase: 'preview',
    sourceId,
    nodeId,
    path: diagnosticPath,
    blocking: true,
    suggestedAction,
  };
}
