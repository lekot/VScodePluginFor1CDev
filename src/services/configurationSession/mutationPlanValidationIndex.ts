import * as path from 'path';

import type { MutationExpectation, MutationStep } from './mutationPlan';

export interface SnapshotLookupEntry {
  readonly targetPath: string;
  readonly state: MutationExpectation['state'];
  readonly hash?: string;
  readonly fingerprint?: string;
}

export type PreStateProjection =
  | {
      readonly hit: true;
      readonly projected: MutationExpectation | undefined;
      readonly hasPriorEffect: boolean;
    }
  | { readonly hit: false };

export function normalizePlanPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function buildSnapshotLookup(
  snapshots: readonly SnapshotLookupEntry[],
): ReadonlyMap<string, SnapshotLookupEntry> {
  const map = new Map<string, SnapshotLookupEntry>();
  for (const snapshot of snapshots) {
    const key = normalizePlanPath(snapshot.targetPath);
    if (!map.has(key)) {
      map.set(key, snapshot);
    }
  }
  return map;
}

function ancestorPathKeys(normalizedKey: string): string[] {
  const ancestors: string[] = [];
  let cursor = path.dirname(normalizedKey);
  while (cursor !== normalizedKey) {
    ancestors.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    normalizedKey = cursor;
    cursor = parent;
  }
  return ancestors;
}

/**
 * Incremental O(N) tracker for MutationPlan pre-state validation.
 * Falls back to full exact projection only for delete/ensure-subtree/move interactions.
 */
export class MutationPlanValidationIndex {
  private readonly snapshotByKey: ReadonlyMap<string, SnapshotLookupEntry>;
  private seenMovePath = false;
  private readonly lastWriteByKey = new Map<
    string,
    { readonly step: Extract<MutationStep, { readonly type: 'writeFile' }>; hash?: string }
  >();
  private readonly lastDeleteByKey = new Map<string, number>();
  private readonly lastEnsureByKey = new Map<string, number>();
  private readonly freshEnsureByKey = new Map<string, number>();
  private readonly descendantEnsureByKey = new Set<string>();
  private readonly descendantMutationByKey = new Set<string>();

  constructor(snapshots: readonly SnapshotLookupEntry[]) {
    this.snapshotByKey = buildSnapshotLookup(snapshots);
  }

  tryProjectPreState(
    targetPath: string,
    hashBufferFn: (buffer: Buffer) => string,
  ): PreStateProjection {
    if (this.seenMovePath) {
      return { hit: false };
    }
    const key = normalizePlanPath(targetPath);
    const ancestors = ancestorPathKeys(key);
    if (
      this.lastDeleteByKey.has(key) ||
      ancestors.some((ancestor) => this.lastDeleteByKey.has(ancestor)) ||
      this.lastEnsureByKey.has(key) ||
      this.descendantEnsureByKey.has(key) ||
      this.descendantMutationByKey.has(key)
    ) {
      return { hit: false };
    }
    const priorWrite = this.lastWriteByKey.get(key);
    if (priorWrite) {
      priorWrite.hash ??=
        priorWrite.step.contentHash ??
        hashBufferFn(Buffer.from(priorWrite.step.content, priorWrite.step.encoding));
      return {
        hit: true,
        projected: { state: 'file', hash: priorWrite.hash },
        hasPriorEffect: true,
      };
    }
    if (ancestors.some((ancestor) => this.freshEnsureByKey.has(ancestor))) {
      return { hit: true, projected: { state: 'missing' }, hasPriorEffect: true };
    }
    const snapshot = this.snapshotByKey.get(key);
    if (!snapshot) {
      return { hit: true, projected: undefined, hasPriorEffect: false };
    }
    if (snapshot.state === 'file') {
      return { hit: true, projected: { state: 'file', hash: snapshot.hash! }, hasPriorEffect: false };
    }
    if (snapshot.state === 'directory') {
      return {
        hit: true,
        projected: { state: 'directory', fingerprint: snapshot.fingerprint },
        hasPriorEffect: false,
      };
    }
    return { hit: true, projected: { state: snapshot.state }, hasPriorEffect: false };
  }

  recordStep(
    step: MutationStep,
    index: number,
    hashBufferFn: (buffer: Buffer) => string,
    fallbackExpectedPostState: (targetPath: string, appliedSteps: number) => MutationExpectation | undefined,
  ): void {
    if (step.type === 'assertFile' || step.type === 'assertDirectory') {
      return;
    }
    if (step.type === 'movePath') {
      this.seenMovePath = true;
      return;
    }
    const key = normalizePlanPath(step.targetPath);
    const ancestors = ancestorPathKeys(key);
    if (step.type === 'writeFile') {
      this.lastWriteByKey.set(key, { step, hash: step.contentHash });
      for (const ancestor of ancestors) {
        this.descendantMutationByKey.add(ancestor);
      }
      return;
    }
    if (step.type === 'deletePath') {
      this.lastDeleteByKey.set(key, index);
      for (const ancestor of ancestors) {
        this.descendantMutationByKey.add(ancestor);
      }
      return;
    }
    const fast = this.tryProjectPreState(step.targetPath, hashBufferFn);
    const state = fast.hit
      ? fast.projected?.state
      : fallbackExpectedPostState(step.targetPath, index)?.state;
    if (state === 'missing') {
      this.freshEnsureByKey.set(key, index);
    }
    this.lastEnsureByKey.set(key, index);
    const isExistingDirectory = this.snapshotByKey.get(key)?.state === 'directory';
    for (const ancestor of ancestors) {
      this.descendantEnsureByKey.add(ancestor);
      if (!isExistingDirectory) {
        this.descendantMutationByKey.add(ancestor);
      }
    }
  }
}

/** Maps items through an async callback with bounded concurrency, preserving order and lowest-index error. */
export async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  let firstError: unknown;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length && nextIndex < firstErrorIndex) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        if (index < firstErrorIndex) {
          firstErrorIndex = index;
          firstError = error;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  if (firstErrorIndex < Number.POSITIVE_INFINITY) {
    throw firstError;
  }
  return results;
}

/** Runs read-only async checks with bounded concurrency and rethrows the lowest-index failure. */
export async function runBoundedChecks(
  checks: readonly (() => Promise<void>)[],
  concurrency: number,
): Promise<void> {
  await mapBounded(checks, concurrency, (check) => check());
}

export interface PlanValidationCallbacks {
  readonly hashBuffer: (buffer: Buffer) => string;
  readonly expectedPostState: (targetPath: string, appliedSteps: number) => MutationExpectation | undefined;
  readonly hasPriorPathEffect: (targetPath: string, appliedSteps: number) => boolean;
  readonly matchesExpectation: (actual: MutationExpectation, expected: MutationExpectation) => boolean;
  readonly assertExpectation: (targetPath: string, expected: MutationExpectation) => Promise<void>;
  readonly conflictError: (targetPath: string, expected: MutationExpectation, projected: MutationExpectation | undefined) => Error;
}

export async function validatePlanWithIndex(
  steps: readonly MutationStep[],
  snapshots: readonly SnapshotLookupEntry[],
  callbacks: PlanValidationCallbacks,
): Promise<void> {
  const validationIndex = new MutationPlanValidationIndex(snapshots);
  const diskChecks: Array<{ stepIndex: number; run: () => Promise<void> }> = [];
  let firstSyncError: { stepIndex: number; error: unknown } | undefined;
  const queuePreState = (targetPath: string, expected: MutationExpectation, stepIndex: number): void => {
    const fast = validationIndex.tryProjectPreState(targetPath, callbacks.hashBuffer);
    const projected = fast.hit ? fast.projected : callbacks.expectedPostState(targetPath, stepIndex);
    if (!projected || !callbacks.matchesExpectation(projected, expected)) {
      throw callbacks.conflictError(targetPath, expected, projected);
    }
    const hasPrior = fast.hit ? fast.hasPriorEffect : callbacks.hasPriorPathEffect(targetPath, stepIndex);
    if (!hasPrior) {
      diskChecks.push({ stepIndex, run: () => callbacks.assertExpectation(targetPath, expected) });
    }
  };
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index]!;
    if (step.type === 'assertFile' || step.type === 'assertDirectory') {
      diskChecks.push({ stepIndex: index, run: () => callbacks.assertExpectation(step.targetPath, step.expected) });
      continue;
    }
    try {
      if (step.type === 'writeFile' || step.type === 'deletePath') {
        queuePreState(step.targetPath, step.expected, index);
      } else if (step.type === 'movePath') {
        queuePreState(step.sourcePath, step.sourceExpected, index);
        queuePreState(step.targetPath, step.targetExpected, index);
      }
    } catch (error) {
      firstSyncError = { stepIndex: index, error };
      break;
    }
    validationIndex.recordStep(step, index, callbacks.hashBuffer, callbacks.expectedPostState);
  }
  const cutoff = firstSyncError?.stepIndex ?? Number.POSITIVE_INFINITY;
  const checksToRun = diskChecks.filter((entry) => entry.stepIndex < cutoff).map((entry) => entry.run);
  await runBoundedChecks(checksToRun, 16);
  if (firstSyncError) {
    throw firstSyncError.error;
  }
}
