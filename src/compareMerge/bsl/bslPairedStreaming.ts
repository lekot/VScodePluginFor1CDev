import * as path from 'path';
import { compareCodeUnits } from '../../utils/compareCodeUnits';
import { throwIfCompareCancelled, type CompareCancellationToken } from '../compareCancellation';
import type { ExecutableCandidateFactory } from '../adapters/mergeAdapter';
import type { CompareSession } from '../domain/compareSession';
import { createCompactLinkedModuleSnapshot } from '../linkedDesignerContext';
import type { LinkedFormModuleSnapshot } from '../linkedDesignerTypes';
import { normalizeAbsolutePath, stripHash } from '../linkedDesignerUtils';
import type { BslRoutineDiffProjectionInput } from '../projection/compareTreeProjection';
import type { CustomBslModulePair } from './bslCustomPairing';
import { hashTextUtf8, type BslModuleComparisonReference } from './bslModuleComparison';
import { indexBslModuleSource, type BslModuleIndexEntry } from './bslModuleIndexer';
import { diffBslModules, type BslRoutineDiffResult } from './bslRoutineDiff';
import type { ResolvedBslInventoryFile } from './bslSourceRetention';

const BSL_PAIR_BATCH_SIZE = 64;

export interface StreamPairedBslModulesInput {
  readonly leftFiles: readonly ResolvedBslInventoryFile[];
  readonly rightFiles: readonly ResolvedBslInventoryFile[];
  readonly excludedModuleIds: ReadonlySet<string>;
  readonly changedFormModuleIds?: ReadonlySet<string>;
  readonly customPairs?: readonly CustomBslModulePair[];
  readonly leftSuppressedUnmatchedPaths: ReadonlySet<string>;
  readonly rightSuppressedUnmatchedPaths: ReadonlySet<string>;
  readonly leftRawHashes?: ReadonlyMap<string, string>;
  readonly rightRawHashes?: ReadonlyMap<string, string>;
  readonly leftTextHashes?: ReadonlyMap<string, string>;
  readonly rightTextHashes?: ReadonlyMap<string, string>;
  readonly leftHashIndex: ReadonlyMap<string, string>;
  readonly rightHashIndex: ReadonlyMap<string, string>;
  readonly leftRootPath: string;
  readonly rightRootPath: string;
  readonly readTextFile: (filePath: string) => Promise<string>;
  readonly concurrency: number;
  readonly cancellation?: CompareCancellationToken;
  readonly session: CompareSession;
  readonly rightSnapshotId: string;
  readonly registerCandidates: (input: {
    left: BslModuleIndexEntry;
    right: BslModuleIndexEntry;
    diff: BslRoutineDiffResult;
    leftSource: string | undefined;
    rightSource: string | undefined;
    rightSnapshotId: string;
    candidateFactories: Map<string, ExecutableCandidateFactory>;
  }) => Map<string, string>;
  readonly onUnmatchedModule: (
    session: CompareSession,
    moduleId: string,
    leftMatches: readonly BslModuleIndexEntry[],
    rightMatches: readonly BslModuleIndexEntry[],
  ) => void;
}

export interface StreamPairedBslModulesResult {
  readonly items: BslRoutineDiffProjectionInput[];
  readonly candidateFactories: Map<string, ExecutableCandidateFactory>;
  readonly linkedModules: LinkedFormModuleSnapshot[];
  readonly bslModuleComparisons: Map<string, BslModuleComparisonReference>;
}

/** Streams paired BSL modules in bounded batches to avoid retaining full source maps in memory. */
export async function streamPairedBslModules(
  input: StreamPairedBslModulesInput,
): Promise<StreamPairedBslModulesResult> {
  const leftByModuleId = groupResolvedFilesById(input.leftFiles);
  const rightByModuleId = groupResolvedFilesById(input.rightFiles);
  const moduleIds = new Set([...leftByModuleId.keys(), ...rightByModuleId.keys()]);
  const paired: Array<{
    moduleId: string;
    isCustomPair?: boolean;
    leftFile: ResolvedBslInventoryFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> };
    rightFile: ResolvedBslInventoryFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> };
  }> = [];

  const customLeftIds = new Set((input.customPairs ?? []).map((pair) => pair.leftFile.identity.moduleId));
  const customRightIds = new Set((input.customPairs ?? []).map((pair) => pair.rightFile.identity.moduleId));
  for (const pair of input.customPairs ?? []) {
    if (!input.excludedModuleIds.has(pair.moduleId)) {
      paired.push({
        moduleId: pair.moduleId,
        isCustomPair: true,
        leftFile: pair.leftFile,
        rightFile: pair.rightFile,
      });
    }
  }

  for (const moduleId of [...moduleIds].sort(compareCodeUnits)) {
    if (input.excludedModuleIds.has(moduleId)) {
      continue;
    }
    const leftMatches = leftByModuleId.get(moduleId) ?? [];
    const rightMatches = rightByModuleId.get(moduleId) ?? [];
    if (leftMatches.length === 1 && rightMatches.length === 1) {
      const leftFile = leftMatches[0]!;
      const rightFile = rightMatches[0]!;
      if (leftFile.identity && rightFile.identity) {
        if (!customLeftIds.has(leftFile.identity.moduleId) && !customRightIds.has(rightFile.identity.moduleId)) {
          paired.push({
            moduleId,
            leftFile: leftFile as typeof leftFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> },
            rightFile: rightFile as typeof rightFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> },
          });
        }
        continue;
      }
    }
    if (leftMatches.length === 1 && rightMatches.length === 0 && customLeftIds.has(leftMatches[0]!.identity?.moduleId ?? '')) {
      continue;
    }
    if (rightMatches.length === 1 && leftMatches.length === 0 && customRightIds.has(rightMatches[0]!.identity?.moduleId ?? '')) {
      continue;
    }
    if (leftMatches.length === 1 && rightMatches.length === 0
      && input.leftSuppressedUnmatchedPaths.has(normalizeAbsolutePath(leftMatches[0]!.filePath))) {
      continue;
    }
    if (rightMatches.length === 1 && leftMatches.length === 0
      && input.rightSuppressedUnmatchedPaths.has(normalizeAbsolutePath(rightMatches[0]!.filePath))) {
      continue;
    }
    const leftStubs = leftMatches
      .filter((file): file is ResolvedBslInventoryFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> } => Boolean(file.identity))
      .map((file) => ({ identity: file.identity, routines: [], diagnostics: [] }));
    const rightStubs = rightMatches
      .filter((file): file is ResolvedBslInventoryFile & { identity: NonNullable<ResolvedBslInventoryFile['identity']> } => Boolean(file.identity))
      .map((file) => ({ identity: file.identity, routines: [], diagnostics: [] }));
    input.onUnmatchedModule(input.session, moduleId, leftStubs, rightStubs);
  }

  const items: BslRoutineDiffProjectionInput[] = [];
  const candidateFactories = new Map<string, ExecutableCandidateFactory>();
  const linkedModules: LinkedFormModuleSnapshot[] = [];
  const bslModuleComparisons = new Map<string, BslModuleComparisonReference>();
  const readLimit = Math.max(1, Math.floor(input.concurrency) || 1);

  for (let offset = 0; offset < paired.length; offset += BSL_PAIR_BATCH_SIZE) {
    throwIfCompareCancelled(input.cancellation);
    const batch = paired.slice(offset, offset + BSL_PAIR_BATCH_SIZE);
    const readTasks: Array<{ pairIndex: number; side: 'left' | 'right'; filePath: string }> = [];
    const sameRawFlags = new Array<boolean>(batch.length);
    for (let i = 0; i < batch.length; i += 1) {
      const { moduleId, leftFile, rightFile } = batch[i]!;
      const leftRawHash = input.leftRawHashes?.get(leftFile.filePath);
      const rightRawHash = input.rightRawHashes?.get(rightFile.filePath);
      const sameRawFile = Boolean(leftRawHash && rightRawHash && leftRawHash === rightRawHash);
      sameRawFlags[i] = sameRawFile;
      if (sameRawFile) {
        if (input.changedFormModuleIds?.has(moduleId)) {
          readTasks.push({ pairIndex: i, side: 'left', filePath: leftFile.filePath });
        }
      } else {
        readTasks.push({ pairIndex: i, side: 'left', filePath: leftFile.filePath });
        readTasks.push({ pairIndex: i, side: 'right', filePath: rightFile.filePath });
      }
    }

    const leftTexts = new Array<string | undefined>(batch.length);
    const rightTexts = new Array<string | undefined>(batch.length);
    let nextTaskIndex = 0;
    let failed = false;
    let failure: unknown;
    const workerCount = Math.min(readLimit, readTasks.length || 1);
    const runReader = async (): Promise<void> => {
      while (!failed) {
        let taskIndex: number;
        try {
          throwIfCompareCancelled(input.cancellation);
          if (nextTaskIndex >= readTasks.length) {
            return;
          }
          taskIndex = nextTaskIndex;
          nextTaskIndex += 1;
        } catch (error) {
          failed = true;
          failure ??= error;
          return;
        }
        const task = readTasks[taskIndex]!;
        try {
          const text = await input.readTextFile(task.filePath);
          if (task.side === 'left') {
            leftTexts[task.pairIndex] = text;
          } else {
            rightTexts[task.pairIndex] = text;
          }
        } catch (error) {
          failed = true;
          failure ??= error;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, runReader));
    if (failed) {
      throw failure;
    }

    for (let i = 0; i < batch.length; i += 1) {
      throwIfCompareCancelled(input.cancellation);
      const { moduleId, leftFile, rightFile } = batch[i]!;
      const sameRawFile = sameRawFlags[i]!;
      const leftSource = leftTexts[i];
      const rightSource = rightTexts[i];
      const leftRawHash = input.leftRawHashes?.get(leftFile.filePath);
      const rightRawHash = input.rightRawHashes?.get(rightFile.filePath);
      const leftTextHash = input.leftTextHashes?.get(leftFile.filePath)
        ?? (leftSource !== undefined ? hashTextUtf8(leftSource) : leftRawHash ? stripHash(leftRawHash) : '');
      const rightTextHash = input.rightTextHashes?.get(rightFile.filePath)
        ?? (rightSource !== undefined ? hashTextUtf8(rightSource) : leftTextHash);

      if (sameRawFile && leftSource === undefined) {
        const diff = buildEmptyEqualBslDiff(leftFile.identity, rightFile.identity);
        items.push({
          diff,
          targetFilePath: leftFile.identity.filePath,
          mergeableRoutineIds: [],
          blockedRoutineReasons: new Map(),
        });
        const targetHash = input.leftHashIndex.get(pathKey(leftFile.identity.filePath))
          ?? (leftRawHash ? stripHash(leftRawHash) : undefined);
        const sourceHash = input.rightHashIndex.get(pathKey(rightFile.identity.filePath))
          ?? (rightRawHash ? stripHash(rightRawHash) : targetHash);
        linkedModules.push({
          moduleId,
          targetRelativePath: path.relative(input.leftRootPath, leftFile.identity.filePath).split(path.sep).join('/'),
          sourceRelativePath: path.relative(input.rightRootPath, rightFile.identity.filePath).split(path.sep).join('/'),
          ...(targetHash !== undefined ? { targetHash } : {}),
          ...(sourceHash !== undefined ? { sourceHash } : {}),
          hasTargetSnapshot: true,
          routineCandidateIds: new Map(),
        });
      } else if (sameRawFile && leftSource !== undefined) {
        const leftEntry = indexBslModuleSource({ identity: leftFile.identity, source: leftSource });
        const diff = buildEmptyEqualBslDiff(leftFile.identity, rightFile.identity);
        items.push({
          diff,
          targetFilePath: leftFile.identity.filePath,
          mergeableRoutineIds: [],
          blockedRoutineReasons: new Map(),
        });
        linkedModules.push(createCompactLinkedModuleSnapshot({
          left: leftEntry,
          right: { ...leftEntry, identity: rightFile.identity },
          leftRootPath: input.leftRootPath,
          rightRootPath: input.rightRootPath,
          leftHashIndex: input.leftHashIndex,
          rightHashIndex: input.rightHashIndex,
          leftSource,
          rightSource: leftSource,
          routineCandidateIds: new Map(),
        }));
      } else {
        const effectiveLeftSource = leftSource!;
        const effectiveRightSource = rightSource ?? effectiveLeftSource;
        const leftEntry = indexBslModuleSource({ identity: leftFile.identity, source: effectiveLeftSource });
        const rightEntry = indexBslModuleSource({ identity: rightFile.identity, source: effectiveRightSource });
        const diff = diffBslModules({ left: leftEntry, right: rightEntry, allowCustomPair: batch[i]!.isCustomPair });
        const candidateFactoriesForModule = new Map<string, ExecutableCandidateFactory>();
        const blockedRoutineReasons = input.registerCandidates({
          left: leftEntry,
          right: rightEntry,
          diff,
          leftSource: effectiveLeftSource,
          rightSource: effectiveRightSource,
          rightSnapshotId: input.rightSnapshotId,
          candidateFactories: candidateFactoriesForModule,
        });
        const routineCandidateIds = new Map<string, string>();
        const routinePrefix = `bsl:routine:${moduleId}:`;
        candidateFactoriesForModule.forEach((factory, nodeId) => {
          candidateFactories.set(nodeId, factory);
          if (nodeId.startsWith(routinePrefix)) {
            routineCandidateIds.set(nodeId.slice(routinePrefix.length).toLocaleLowerCase('en-US'), nodeId);
          }
        });
        items.push({
          diff,
          targetFilePath: leftEntry.identity.filePath,
          mergeableRoutineIds: [...candidateFactoriesForModule.keys()],
          blockedRoutineReasons,
        });
        linkedModules.push(createCompactLinkedModuleSnapshot({
          left: leftEntry,
          right: rightEntry,
          leftRootPath: input.leftRootPath,
          rightRootPath: input.rightRootPath,
          leftHashIndex: input.leftHashIndex,
          rightHashIndex: input.rightHashIndex,
          leftSource: effectiveLeftSource,
          rightSource: effectiveRightSource,
          routineCandidateIds,
        }));
      }

      const comparisonNodeId = `bsl:module:${moduleId}`;
      bslModuleComparisons.set(comparisonNodeId, {
        nodeId: comparisonNodeId,
        moduleLabel: rightFile.identity.displayName || leftFile.identity.displayName || moduleId,
        leftFilePath: leftFile.identity.filePath,
        rightFilePath: rightFile.identity.filePath,
        leftTextHash,
        rightTextHash,
      });
    }

    leftTexts.fill(undefined);
    rightTexts.fill(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  return { items, candidateFactories, linkedModules, bslModuleComparisons };
}

function buildEmptyEqualBslDiff(
  leftIdentity: BslModuleIndexEntry['identity'],
  rightIdentity: BslModuleIndexEntry['identity'],
): BslRoutineDiffResult {
  return {
    moduleId: leftIdentity.moduleId,
    leftIdentity,
    rightIdentity,
    routines: [],
    diagnostics: [],
    canAutoMatch: true,
    summary: {
      added: 0,
      changed: 0,
      deleted: 0,
      reordered: 0,
      unchanged: 0,
    },
  };
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved;
}

function groupResolvedFilesById(
  files: readonly ResolvedBslInventoryFile[],
): Map<string, ResolvedBslInventoryFile[]> {
  const grouped = new Map<string, ResolvedBslInventoryFile[]>();
  for (const file of files) {
    if (!file.identity) {
      continue;
    }
    const items = grouped.get(file.identity.moduleId);
    if (items) {
      items.push(file);
    } else {
      grouped.set(file.identity.moduleId, [file]);
    }
  }
  return grouped;
}
