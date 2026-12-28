import * as fs from 'fs';
import * as path from 'path';
import { hashContent } from './atomicFileStorage';
import { isPathInside, PathBoundaryError, revalidateTargetUnderCanonicalRoot } from './pathBoundary';
import { MutationPlanError } from './rootLease';
import { mapBounded, runBoundedChecks } from './mutationPlanValidationIndex';
import type { MutationExpectation, MutationPlan, MutationStep, PathSnapshot } from './mutationPlan';

export const PROGRESS_LOG_FILE = 'progress.log';

export interface ProgressLogWriter {
  record(appliedSteps: number): Promise<void>;
  close(): Promise<void>;
}

/**
 * Produces a lightweight serializable copy of a mutation plan for journal.json
 * by replacing writeFile payloads with their SHA-256 contentHash.
 */
export function stripPlanPayloadsForJournal<T>(plan: MutationPlan<T>): MutationPlan<T> {
  return {
    ...plan,
    steps: plan.steps.map((step) => {
      if (step.type !== 'writeFile') {
        return step;
      }
      const contentHash = step.contentHash ?? hashContent(Buffer.from(step.content, step.encoding));
      return {
        type: 'writeFile',
        targetPath: step.targetPath,
        content: '',
        encoding: step.encoding,
        contentHash,
        expected: step.expected,
      };
    }),
  };
}

/** Opens an append-only progress log used during applying to avoid rewriting journal.json per step. */
export async function openProgressLog(operationPath: string): Promise<ProgressLogWriter> {
  const logPath = path.join(operationPath, PROGRESS_LOG_FILE);
  const handle = await fs.promises.open(logPath, 'a');
  let closed = false;
  return {
    async record(appliedSteps: number): Promise<void> {
      await handle.write(`${appliedSteps}\n`, undefined, 'utf8');
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      await handle.close();
    },
  };
}

/**
 * Reads the highest durably completed step count from progress.log.
 * An incomplete trailing line without a terminating newline is ignored as an interrupted write.
 */
export async function readProgressAppliedSteps(
  operationPath: string,
  maxSteps: number,
  fallbackAppliedSteps: number,
): Promise<number> {
  const logPath = path.join(operationPath, PROGRESS_LOG_FILE);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(logPath);
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') {
      return fallbackAppliedSteps;
    }
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Invalid progress.log entry.');
  }
  const raw = await fs.promises.readFile(logPath, 'utf8');

  let appliedSteps = fallbackAppliedSteps;
  const lastNewline = raw.lastIndexOf('\n');
  if (lastNewline < 0) {
    return appliedSteps;
  }
  const completeSection = raw.slice(0, lastNewline);
  for (const line of completeSection.split('\n')) {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (trimmed === '') {
      continue;
    }
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(`Corrupt progress.log entry: "${trimmed}".`);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxSteps) {
      throw new Error(`progress.log step count out of bounds: ${parsed} (max ${maxSteps}).`);
    }
    if (parsed > appliedSteps) {
      appliedSteps = parsed;
    }
  }
  return appliedSteps;
}

export function normalizeSnapshotPathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLocaleLowerCase() : resolved;
}

/** Collects normalized path keys whose directory snapshots require a full recursive fingerprint. */
export function collectFingerprintRequiredPaths(steps: readonly MutationStep[]): ReadonlySet<string> {
  const required = new Set<string>();
  for (const step of steps) {
    if (step.type === 'assertDirectory' && step.expected.state === 'directory' && step.expected.fingerprint !== undefined) {
      required.add(normalizeSnapshotPathKey(step.targetPath));
    }
  }
  return required;
}

/** Collects unique step target paths in order of first appearance. */
export function collectUniqueStepPaths(steps: readonly MutationStep[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const step of steps) {
    const paths = step.type === 'movePath' ? [step.sourcePath, step.targetPath] : [step.targetPath];
    for (const targetPath of paths) {
      const key = normalizeSnapshotPathKey(targetPath);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(targetPath);
      }
    }
  }
  return unique;
}

/** Validates all unique plan paths against the root boundary and journal namespace, returning canonicalRoot. */
export async function validatePlanTargetPaths(
  rootPath: string,
  journalRoot: string,
  plan: MutationPlan<unknown>,
): Promise<string> {
  if (!plan.kind.trim() || plan.steps.length === 0) {
    throw new MutationPlanError('PLAN_CONFLICT', 'Mutation plan must have a kind and at least one step.');
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.promises.realpath(path.resolve(rootPath));
  } catch (error) {
    throw new PathBoundaryError('PATH_UNAVAILABLE', `Не удалось канонизировать корень конфигурации: ${error instanceof Error ? error.message : String(error)}`, rootPath);
  }
  const canonicalJournalRoot = isPathInside(rootPath, journalRoot)
    ? path.join(canonicalRoot, path.relative(path.resolve(rootPath), path.resolve(journalRoot)))
    : journalRoot;
  await runBoundedChecks(collectUniqueStepPaths(plan.steps).map((targetPath) => async () => {
    const { canonicalTarget } = await revalidateTargetUnderCanonicalRoot(rootPath, canonicalRoot, targetPath);
    if (isPathInside(canonicalJournalRoot, canonicalTarget)) {
      throw new MutationPlanError('PLAN_CONFLICT', 'Mutation plan cannot modify its own journal.');
    }
  }), 16);
  return canonicalRoot;
}

export function addSnapshotTarget(
  targets: Array<{ targetPath: string; contentsBackedUp: boolean }>,
  targetPath: string,
  contentsBackedUp: boolean,
  targetIndex: Map<string, number>,
): void {
  const key = normalizeSnapshotPathKey(targetPath);
  const idx = targetIndex.get(key);
  if (idx !== undefined) {
    targets[idx]!.contentsBackedUp ||= contentsBackedUp;
    return;
  }
  targetIndex.set(key, targets.length);
  targets.push({ targetPath, contentsBackedUp });
}

/** Copies a file or directory recursively into the journal backup directory, rejecting symlinks. */
export async function copyPath(sourcePath: string, targetPath: string, parentAlreadyExists = false): Promise<void> {
  const stat = await fs.promises.lstat(sourcePath);
  if (stat.isSymbolicLink()) {
    throw new MutationPlanError('PLAN_CONFLICT', `Refusing to journal a symbolic link: ${sourcePath}`);
  }
  if (stat.isDirectory()) {
    await fs.promises.mkdir(targetPath, { recursive: true });
    for (const entry of await fs.promises.readdir(sourcePath, { withFileTypes: true })) {
      await copyPath(path.join(sourcePath, entry.name), path.join(targetPath, entry.name), true);
    }
    return;
  }
  if (!parentAlreadyExists) {
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  }
  await fs.promises.copyFile(sourcePath, targetPath);
}

/** Captures bounded-concurrency pre-state snapshots and backs up mutable targets deterministically. */
export async function captureSnapshotEntries(
  plan: MutationPlan<unknown>,
  operationPath: string,
  inspectFn: (targetPath: string, options?: { includeDirectoryFingerprint?: boolean }) => Promise<MutationExpectation>,
  isReadOnly: (step: MutationStep) => boolean,
): Promise<PathSnapshot[]> {
  const targets: Array<{ targetPath: string; contentsBackedUp: boolean }> = [];
  const targetIndex = new Map<string, number>();
  for (const step of plan.steps) {
    if (step.type === 'movePath') {
      addSnapshotTarget(targets, step.sourcePath, true, targetIndex);
      addSnapshotTarget(targets, step.targetPath, true, targetIndex);
    } else if (!isReadOnly(step)) {
      addSnapshotTarget(targets, step.targetPath, step.type !== 'ensureDirectory', targetIndex);
    }
  }
  const fingerprintRequired = collectFingerprintRequiredPaths(plan.steps);
  const inspected = await mapBounded(targets, 16, ({ targetPath, contentsBackedUp }) =>
    inspectFn(targetPath, { includeDirectoryFingerprint: contentsBackedUp || fingerprintRequired.has(normalizeSnapshotPathKey(targetPath)) }),
  );
  const snapshots: PathSnapshot[] = [];
  const copyTasks: Array<() => Promise<void>> = [];
  const backupsDir = path.join(operationPath, 'backups');
  let index = 0;
  for (let i = 0; i < targets.length; i++) {
    const { targetPath, contentsBackedUp } = targets[i]!;
    const snapshot = inspected[i]!;
    const backupName = snapshot.state === 'missing' || !contentsBackedUp ? undefined : String(index++);
    if (backupName) {
      const dest = path.join(backupsDir, backupName);
      copyTasks.push(() => copyPath(targetPath, dest, true));
    }
    snapshots.push({
      targetPath,
      state: snapshot.state,
      hash: snapshot.state === 'file' ? snapshot.hash : undefined,
      fingerprint: snapshot.state === 'directory' ? snapshot.fingerprint : undefined,
      backupName,
      contentsBackedUp,
    });
  }
  await runBoundedChecks(copyTasks, 16);
  return snapshots;
}
