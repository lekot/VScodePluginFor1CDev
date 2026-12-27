import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';

import type { BackupPlan } from './mergePreview';
import type { MergePathSnapshot, MergeSnapshotDirectory, MergeSnapshotEntry } from './mergeSnapshot';
import { mapBounded } from '../../services/configurationSession/mutationPlanValidationIndex';
import { canonicalizePathWithMissingSuffix, isPathInside, isSamePath } from '../../services/configurationSession/pathBoundary';

export interface MergeBackupArtifact {
  readonly operationId: string;
  readonly backupPath: string;
}

export class MergeBackupArtifactExportError extends Error {
  constructor(
    message: string,
    readonly createdArtifacts: readonly MergeBackupArtifact[],
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'MergeBackupArtifactExportError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Exports only unique, exclusively-created snapshots outside both configuration trees. */
export async function exportMergeBackupArtifacts(input: {
  readonly backupPlan: BackupPlan;
  readonly leftRootPath: string;
  readonly rightRootPath: string;
  readonly snapshotsByOperationId: ReadonlyMap<string, MergePathSnapshot>;
}): Promise<readonly MergeBackupArtifact[]> {
  const leftRoot = await fs.realpath(input.leftRootPath);
  const rightRoot = await fs.realpath(input.rightRootPath);
  const validatedUriCache = new Map<string, string>();
  const verifiedNoSymlinkDirs = new Set<string>();
  const uniqueBackupUris: string[] = [];
  const seenUris = new Set<string>();
  for (const item of input.backupPlan.items) {
    if (!seenUris.has(item.backupUri)) {
      seenUris.add(item.backupUri);
      uniqueBackupUris.push(item.backupUri);
    }
  }
  const validatedDestinations = await mapBounded(uniqueBackupUris, 16, async (backupUri) => {
    const backupPath = filePathFromUri(backupUri);
    return validateBackupDestination(backupPath, [leftRoot, rightRoot], verifiedNoSymlinkDirs);
  });
  for (let i = 0; i < uniqueBackupUris.length; i += 1) {
    validatedUriCache.set(uniqueBackupUris[i]!, validatedDestinations[i]!);
  }
  const uniqueDestinations = new Map<string, {
    targetUri: string;
    expectedOldHash: string;
    backupPath: string;
    snapshot?: MergePathSnapshot;
    operationIds: string[];
  }>();

  for (const item of input.backupPlan.items) {
    const backupPath = filePathFromUri(item.backupUri);
    const canonicalDestination = validatedUriCache.get(item.backupUri)!;
    const destinationKey = normalizeBackupComparePath(canonicalDestination);
    const existing = uniqueDestinations.get(destinationKey);
    if (existing) {
      if (existing.targetUri !== item.targetUri || existing.expectedOldHash !== item.expectedOldHash) {
        throw new Error(`Backup artifact destinations must be unique: ${backupPath}`);
      }
      existing.operationIds.push(item.operationId);
      if (!existing.snapshot) {
        existing.snapshot = input.snapshotsByOperationId.get(item.operationId);
      }
      continue;
    }
    uniqueDestinations.set(destinationKey, {
      targetUri: item.targetUri,
      expectedOldHash: item.expectedOldHash,
      backupPath: canonicalDestination,
      snapshot: input.snapshotsByOperationId.get(item.operationId),
      operationIds: [item.operationId],
    });
  }

  const sortedDestinations = [...uniqueDestinations.values()]
    .map((entry) => ({ entry, sortKey: normalizeBackupSortKey(entry.backupPath) }))
    .sort((left, right) => (left.sortKey < right.sortKey ? -1 : left.sortKey > right.sortKey ? 1 : 0));
  const ancestorStack: string[] = [];
  for (const { entry } of sortedDestinations) {
    while (ancestorStack.length > 0 && !isPathInside(ancestorStack[ancestorStack.length - 1]!, entry.backupPath)) {
      ancestorStack.pop();
    }
    if (ancestorStack.length > 0) {
      throw new Error(`Backup artifact destinations must be unique: ${entry.backupPath}`);
    }
    ancestorStack.push(entry.backupPath);
  }

  const createdArtifacts: MergeBackupArtifact[] = [];
  const ensuredParents = new Set<string>();
  const verifiedParentSegments = new Set<string>();
  const exportTargets = [...uniqueDestinations.values()].filter(
    (destination) => destination.snapshot && destination.snapshot.state !== 'missing',
  );
  for (const destination of exportTargets) {
    const parentKey = normalizeBackupComparePath(path.dirname(destination.backupPath));
    if (!ensuredParents.has(parentKey)) {
      await createSafeParentDirectories(destination.backupPath, [leftRoot, rightRoot], verifiedParentSegments);
      ensuredParents.add(parentKey);
    }
  }
  const exportLimit = Math.max(1, Math.min(16, exportTargets.length));
  let nextExport = 0;
  let firstError: unknown;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  const worker = async (): Promise<void> => {
    while (nextExport < exportTargets.length && nextExport < firstErrorIndex) {
      const idx = nextExport;
      nextExport += 1;
      const destination = exportTargets[idx]!;
      try {
        await exportSnapshot(destination.snapshot!, destination.backupPath, [leftRoot, rightRoot], verifiedParentSegments);
        for (const operationId of destination.operationIds) {
          createdArtifacts.push({ operationId, backupPath: destination.backupPath });
        }
      } catch (error) {
        if (idx < firstErrorIndex) {
          firstErrorIndex = idx;
          firstError = error;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: exportLimit }, worker));
  if (firstErrorIndex < Number.POSITIVE_INFINITY) {
    throw new MergeBackupArtifactExportError(
      firstError instanceof Error ? firstError.message : String(firstError),
      createdArtifacts,
      firstError,
    );
  }

  return createdArtifacts;
}

function normalizeBackupComparePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeBackupSortKey(targetPath: string): string {
  return normalizeBackupComparePath(targetPath).split(path.sep).join('\0');
}

async function validateBackupDestination(
  destinationPath: string,
  roots: readonly string[],
  verifiedNoSymlinkDirs?: Set<string>,
): Promise<string> {
  const absolute = path.resolve(destinationPath);
  return assertSafeBackupPath(absolute, roots, true, true, verifiedNoSymlinkDirs);
}

async function assertNoSymlinkSegments(
  absolutePath: string,
  verifiedDirs?: Set<string>,
): Promise<void> {
  const parsed = path.parse(absolutePath);
  const relative = path.relative(parsed.root, absolutePath);
  let cursor = parsed.root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const cacheKey = normalizeBackupComparePath(cursor);
    if (verifiedDirs?.has(cacheKey)) {
      continue;
    }
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Backup artifact path contains a symbolic link: ${cursor}`);
      }
      if (!stat.isDirectory() && !isSamePath(cursor, absolutePath)) {
        throw new Error(`Backup artifact parent is not a directory: ${cursor}`);
      }
      if (stat.isDirectory()) {
        verifiedDirs?.add(cacheKey);
      }
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      break;
    }
  }
}

async function assertSafeBackupPath(
  candidatePath: string,
  roots: readonly string[],
  expectMissingLeaf: boolean,
  rejectRootAncestors = true,
  verifiedNoSymlinkDirs?: Set<string>,
): Promise<string> {
  const absolute = path.resolve(candidatePath);
  await assertNoSymlinkSegments(absolute, verifiedNoSymlinkDirs);
  const canonical = await canonicalizePathWithMissingSuffix(absolute);
  for (const root of roots) {
    if (isPathInside(root, canonical) || (rejectRootAncestors && isPathInside(canonical, root))) {
      throw new Error(`Backup artifact must be outside both configuration roots: ${candidatePath}`);
    }
    const journalRoot = path.join(root, '.cdt-journal');
    if (isPathInside(journalRoot, canonical) || (rejectRootAncestors && isPathInside(canonical, journalRoot))) {
      throw new Error(`Backup artifact overlaps a configuration journal namespace: ${candidatePath}`);
    }
  }
  try {
    const stat = await fs.lstat(absolute);
    if (expectMissingLeaf) {
      throw new Error(`Backup artifact destination already exists: ${candidatePath}`);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Backup artifact directory changed to a link or non-directory: ${candidatePath}`);
    }
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
  return canonical;
}

async function createSafeParentDirectories(
  destinationPath: string,
  excludedRoots: readonly string[],
  verifiedParentSegments?: Set<string>,
): Promise<void> {
  const parentPath = path.dirname(destinationPath);
  const parsed = path.parse(parentPath);
  const relative = path.relative(parsed.root, parentPath);
  let cursor = parsed.root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const cacheKey = normalizeBackupComparePath(cursor);
    if (verifiedParentSegments?.has(cacheKey)) {
      continue;
    }
    await assertSafeBackupPath(cursor, excludedRoots, false, false, verifiedParentSegments);
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Backup artifact parent changed to a link or non-directory: ${cursor}`);
      }
      verifiedParentSegments?.add(cacheKey);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      try {
        await assertSafeBackupPath(cursor, excludedRoots, true, false, verifiedParentSegments);
        await fs.mkdir(cursor);
        verifiedParentSegments?.add(cacheKey);
      } catch (mkdirError) {
        if (!isAlreadyExists(mkdirError)) {
          throw mkdirError;
        }
        const stat = await fs.lstat(cursor);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new Error(`Backup artifact parent changed to a link or non-directory: ${cursor}`);
        }
        verifiedParentSegments?.add(cacheKey);
      }
    }
  }
}

async function exportSnapshot(
  snapshot: MergePathSnapshot,
  destinationPath: string,
  excludedRoots: readonly string[],
  verifiedNoSymlinkDirs?: Set<string>,
): Promise<void> {
  if (snapshot.state === 'missing') {
    return;
  }
  if (snapshot.type === 'file') {
    if (snapshot.contentBase64 === undefined) {
      throw new Error(`Captured backup bytes are unavailable for ${destinationPath}`);
    }
    await assertSafeBackupPath(destinationPath, excludedRoots, true, true, verifiedNoSymlinkDirs);
    await fs.writeFile(destinationPath, Buffer.from(snapshot.contentBase64, 'base64'), { flag: 'wx' });
    return;
  }

  await assertSafeBackupPath(destinationPath, excludedRoots, true, true, verifiedNoSymlinkDirs);
  await fs.mkdir(destinationPath);
  await exportDirectory(snapshot, destinationPath, excludedRoots, verifiedNoSymlinkDirs);
}

async function exportDirectory(
  directory: MergeSnapshotDirectory,
  destinationPath: string,
  excludedRoots: readonly string[],
  verifiedNoSymlinkDirs?: Set<string>,
): Promise<void> {
  for (const entry of directory.children) {
    assertSafeRelativeEntry(entry);
    const childPath = path.join(destinationPath, basename(entry.relativePath));
    if (entry.type === 'directory') {
      await assertSafeBackupPath(childPath, excludedRoots, true, true, verifiedNoSymlinkDirs);
      await fs.mkdir(childPath);
      await exportDirectory(entry, childPath, excludedRoots, verifiedNoSymlinkDirs);
    } else {
      if (entry.contentBase64 === undefined) {
        throw new Error(`Captured backup bytes are unavailable for ${childPath}`);
      }
      await assertSafeBackupPath(childPath, excludedRoots, true, true, verifiedNoSymlinkDirs);
      await fs.writeFile(childPath, Buffer.from(entry.contentBase64, 'base64'), { flag: 'wx' });
    }
  }
}

function assertSafeRelativeEntry(entry: MergeSnapshotEntry): void {
  const relativePath = entry.relativePath;
  const segments = relativePath.split(path.sep);
  if (
    !relativePath
    || path.isAbsolute(relativePath)
    || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'))
  ) {
    throw new Error(`Backup manifest contains an unsafe relative entry: ${entry.relativePath}`);
  }
}

function basename(relativePath: string): string {
  return path.basename(relativePath);
}

function filePathFromUri(uri: string): string {
  try {
    return path.resolve(fileURLToPath(uri));
  } catch {
    throw new Error(`Backup artifact URI is not a local file URI: ${uri}`);
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'EEXIST';
}
