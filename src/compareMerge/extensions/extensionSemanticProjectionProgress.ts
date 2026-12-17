import { performance } from 'perf_hooks';

import { createCompareProgressThrottle } from '../compareBuildPipeline';
import type { CompareTreeNode } from '../compareTreeTypes';

const MAX_PROGRESS_SILENCE_MS = 1_000;

export interface ExtensionSemanticProjectionProgress {
  readonly nodes: readonly CompareTreeNode[];
  readonly completedRows: number;
  readonly totalRows: number;
}

/** Creates bounded row snapshots only when a compare observer is attached. */
export function createExtensionSemanticProjectionProgressReporter(
  totalRows: number,
  observer?: (progress: ExtensionSemanticProjectionProgress) => void,
): ((nodes: readonly CompareTreeNode[], completedRows: number) => void) | undefined {
  if (!observer || totalRows === 0) {return undefined;}

  const throttle = createCompareProgressThrottle();
  let nextCountCheckpoint = 1;
  let lastPublishedAt: number | undefined;

  return (nodes, completedRows) => {
    const now = performance.now();
    let countCheckpointReached = false;
    while (completedRows >= nextCountCheckpoint) {
      countCheckpointReached = true;
      nextCountCheckpoint *= 2;
    }
    const timeCheckpointReached = lastPublishedAt === undefined
      || now - lastPublishedAt >= MAX_PROGRESS_SILENCE_MS;
    if (!countCheckpointReached && !timeCheckpointReached && completedRows !== totalRows) {return;}
    if (!throttle(completedRows, totalRows)) {return;}

    const startedAt = performance.now();
    try {
      observer({ nodes: [...nodes], completedRows, totalRows });
    } catch {
      // Progress observers must not fail the authoritative compare.
    } finally {
      throttle.publicationFinished(startedAt);
      lastPublishedAt = performance.now();
    }
  };
}
