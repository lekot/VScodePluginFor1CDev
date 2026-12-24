import { randomUUID } from 'crypto';
import * as path from 'path';
import { pathToFileURL } from 'url';

import type { CompareTreeNode } from './compareTreeTypes';
import type { CompareSession } from './domain/compareSession';
import type { CompareSide } from './domain/compareContracts';
import {
  MISSING_TARGET_HASH,
  type BackupPlan,
  type MergeCandidate,
  type MergePreview,
  type RollbackPlan,
} from './merge/mergePlanner';
import { isCanonicalWitnessRelativePath } from './merge/capturedFileWrite';

export function currentSnapshotIds(session: CompareSession): Readonly<Partial<Record<CompareSide, string>>> {
  const snapshotIds: Partial<Record<CompareSide, string>> = {};
  for (const source of session.state.sources) {
    if (source.role !== 'base' && source.snapshotId) {
      snapshotIds[source.side] = source.snapshotId;
    }
  }

  return snapshotIds;
}

export function currentTargetHashes(
  operations: readonly Pick<MergeCandidate, 'targetUri' | 'expectedOldHash'>[]
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    operations
      .filter((operation) => operation.targetUri && operation.expectedOldHash)
      .map((operation) => [operation.targetUri!, operation.expectedOldHash!])
  );
}

export function previewHasDestructiveOperations(preview: MergePreview): boolean {
  return preview.operations.some((operation) => previewOperationIsDestructive(operation));
}

export function previewOperationIsDestructive(
  operation: MergePreview['operations'][number],
  legacyNodeDestructive = false
): boolean {
  if (operation.kind === 'fileWrite') {
    return (
      operation.previewEffect === 'replace' ||
      operation.previewEffect === 'delete' ||
      Boolean(operation.expectedOldHash && operation.expectedOldHash !== MISSING_TARGET_HASH)
    );
  }
  if (operation.kind === 'fileDelete') {
    return true;
  }
  if (operation.previewEffect === 'replace' || operation.previewEffect === 'delete') {
    return true;
  }
  return (
    operation.fileOperation?.destructive === true ||
    legacyNodeDestructive ||
    operation.kind === 'xmlNodeDelete' ||
    operation.kind === 'folderDelete' ||
    operation.kind === 'bslRoutineDelete'
  );
}

export function safeRelativePreviewPath(value: string | undefined): string | undefined {
  if (!value || !isCanonicalWitnessRelativePath(value, 'file')) {
    return undefined;
  }
  return value.replace(/\\/g, '/');
}

export function findNode(node: CompareTreeNode, id: string): CompareTreeNode | undefined {
  if (node.id === id) {
    return node;
  }
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) {
      return found;
    }
  }

  return undefined;
}

export function buildNodeIndex(root: CompareTreeNode): Map<string, CompareTreeNode> {
  const index = new Map<string, CompareTreeNode>();
  const stack: CompareTreeNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!index.has(node.id)) {
      index.set(node.id, node);
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]!);
    }
  }
  return index;
}

export function normalizeTargetBackupKey(targetUri: string, expectedOldHash: string): string {
  const normalizedUri = process.platform === 'win32' ? targetUri.toLowerCase() : targetUri;
  return `${normalizedUri}\0${expectedOldHash}`;
}

export function buildBackupAndRollbackPlans(
  preview: MergePreview,
  backupRootPath: string
): { backupPlan: BackupPlan; rollbackPlan: RollbackPlan } {
  const backupUriByTargetKey = new Map<string, string>();
  const backupItems = preview.operations
    .filter((operation) => operation.targetUri && operation.expectedOldHash)
    .map((operation) => {
      const targetKey = normalizeTargetBackupKey(operation.targetUri!, operation.expectedOldHash!);
      let backupUri = backupUriByTargetKey.get(targetKey);
      if (!backupUri) {
        backupUri = pathToFileURL(
          path.join(backupRootPath, preview.previewId, randomBackupBasename())
        ).toString();
        backupUriByTargetKey.set(targetKey, backupUri);
      }
      return {
        operationId: operation.operationId,
        targetUri: operation.targetUri!,
        backupUri,
        expectedOldHash: operation.expectedOldHash!,
      };
    });
  return {
    backupPlan: { previewId: preview.previewId, strategy: 'copyBeforeWrite', items: backupItems },
    rollbackPlan: {
      previewId: preview.previewId,
      strategy: 'restoreBackups',
      items: backupItems.map((item) => ({
        operationId: item.operationId,
        targetUri: item.targetUri,
        backupUri: item.backupUri,
        restoreHash: item.expectedOldHash,
      })),
    },
  };
}

export function randomBackupBasename(): string {
  return `${randomUUID()}.bak`;
}

export function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
