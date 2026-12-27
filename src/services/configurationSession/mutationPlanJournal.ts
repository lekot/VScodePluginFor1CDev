import * as fs from 'fs';
import * as path from 'path';
import { hashContent } from './atomicFileStorage';
import type { MutationPlan } from './mutationPlan';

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

export function addSnapshotTarget(
  targets: Array<{ targetPath: string; contentsBackedUp: boolean }>,
  targetPath: string,
  contentsBackedUp: boolean,
  targetIndex: Map<string, number>,
): void {
  const resolved = path.resolve(targetPath);
  const key = process.platform === 'win32' ? resolved.toLocaleLowerCase() : resolved;
  const idx = targetIndex.get(key);
  if (idx !== undefined) {
    targets[idx]!.contentsBackedUp ||= contentsBackedUp;
    return;
  }
  targetIndex.set(key, targets.length);
  targets.push({ targetPath, contentsBackedUp });
}
