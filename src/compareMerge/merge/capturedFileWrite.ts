import * as path from 'path';
import * as fs from 'fs/promises';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';

import type { CompareSession } from '../domain/compareSession';
import type { CompareMessage } from '../domain/compareContracts';
import { mapLimit } from '../compareBuildPipeline';
import type { CapturedFileWritePayload, MergeCandidate, MergeFileWitness, MergeOperation } from './mergePreview';
import type { BackupPlan, BackupPlanItem } from './mergePlanner';
import {
  assertJournalNamespace,
  assertNoSymlinkSegments,
  assertPathWithinRoot,
  canonicalizePathWithMissingSuffix,
  isPathInside,
  isSamePath,
  PathBoundaryError,
  revalidateTargetUnderCanonicalRoot,
} from '../../services/configurationSession/pathBoundary';
import type { MutationStep } from '../../services/configurationSession/mutationPlan';
import { captureMergePath, mergeSnapshotHash, mutationFingerprint, type MergePathSnapshot } from './mergeSnapshot';
import { compareMessage, MISSING_TARGET_HASH } from './mergePreview';

export interface MergePathBoundaryContext {
  readonly canonicalRoot: string;
  readonly canonicalJournalRoot: string;
  readonly verifiedNoSymlinkDirs: Set<string>;
}

export async function createMergePathBoundaryContext(rootPath: string): Promise<MergePathBoundaryContext> {
  const { canonicalRoot, canonicalJournalRoot } = await assertJournalNamespace(rootPath);
  return { canonicalRoot, canonicalJournalRoot, verifiedNoSymlinkDirs: new Set<string>() };
}

export interface MergeBoundaryOptions {
  readonly targetAlreadyVerified?: boolean;
  readonly sourceBoundaryContext?: MergePathBoundaryContext;
  readonly targetBoundaryContext?: MergePathBoundaryContext;
}

export interface CapturedFileWriteResolution {
  readonly targetPath: string;
  readonly backupPath: string;
  readonly before: MergePathSnapshot;
  readonly contentBase64: string;
}

export interface CapturedFileCopyResolution {
  readonly sourcePath: string;
  readonly sourceRootUri: string;
  readonly targetPath: string;
  readonly backupPath: string;
  readonly expectedOldHash: string;
  readonly sourceHash: string;
  readonly sourceContentBase64: string;
  readonly before: MergePathSnapshot;
}

export interface FileWriteResolutionFailure {
  readonly code: string;
  readonly message: string;
}

export type FileWriteResolution<T> =
  | { readonly resolved: T }
  | { readonly failure: FileWriteResolutionFailure };

export interface MergeFileWitnessFailure extends FileWriteResolutionFailure {
  readonly operation: MergeOperation;
}

export interface MergeFileWitnessCheckResult {
  readonly failures: readonly MergeFileWitnessFailure[];
  readonly targetAssertions: readonly MergeWitnessAssertion[];
  readonly verifiedFileWriteHashes?: ReadonlyMap<string, string>;
}

type MergeWitnessAssertion = Extract<MutationStep, { readonly type: 'assertFile' | 'assertDirectory' }>;

const BASE64_CHAR_TABLE = new Uint8Array(128);
for (let c = 65; c <= 90; c += 1) {BASE64_CHAR_TABLE[c] = 1;} // A-Z
for (let c = 97; c <= 122; c += 1) {BASE64_CHAR_TABLE[c] = 1;} // a-z
for (let c = 48; c <= 57; c += 1) {BASE64_CHAR_TABLE[c] = 1;} // 0-9
BASE64_CHAR_TABLE[43] = 1; // +
BASE64_CHAR_TABLE[47] = 1; // /
const BASE64_PAD2_CHARS = 'AQgw';
const BASE64_PAD1_CHARS = 'AEIMQUYcgkosw048';
const WITNESS_CHECK_CONCURRENCY = 16;

function isCanonicalBase64(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const len = value.length;
  if (len === 0) {
    return true;
  }
  if ((len & 3) !== 0) {
    return false;
  }
  let dataEnd = len;
  if (value.charCodeAt(len - 1) === 61 /* '=' */) {
    dataEnd -= 1;
    if (value.charCodeAt(len - 2) === 61 /* '=' */) {
      dataEnd -= 1;
      if (!BASE64_PAD2_CHARS.includes(value[len - 3]!)) {
        return false;
      }
    } else if (!BASE64_PAD1_CHARS.includes(value[len - 2]!)) {
      return false;
    }
  }
  for (let i = 0; i < dataEnd; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 128 || BASE64_CHAR_TABLE[code] !== 1) {
      return false;
    }
  }
  return true;
}

/** Returns a SHA-256 digest for canonical captured base64, or undefined for invalid input. */
export function capturedFileWriteHash(contentBase64: string): string | undefined {
  if (!isCanonicalBase64(contentBase64)) {
    return undefined;
  }
  const bytes = Buffer.from(contentBase64, 'base64');
  return createHash('sha256').update(bytes).digest('hex');
}

/** Checks the shape and path constraints before captured bytes enter a preview. */
export function validateCapturedFileWritePayload(
  payload: unknown,
  sourceIds?: ReadonlySet<string>,
): string[] {
  if (!isRecord(payload) || typeof payload.contentBase64 !== 'string' || !Array.isArray(payload.witnesses)) {
    return ['Captured file-write payload is missing captured bytes or witnesses.'];
  }
  if (capturedFileWriteHash(payload.contentBase64) === undefined) {
    return ['Captured file-write content is not canonical base64.'];
  }

  return validateMergeFileWitnesses(payload.witnesses, sourceIds);
}

/** Checks witness shape, source membership, hashes, and canonical source-relative paths. */
export function validateMergeFileWitnesses(
  witnesses: unknown,
  sourceIds?: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(witnesses)) {
    return ['File witnesses are missing or malformed.'];
  }

  const failures: string[] = [];
  const capturedByPath = new Map<string, MergeFileWitness>();
  for (const value of witnesses) {
    if (!isRecord(value)) {
      failures.push('Captured file-write witness is malformed.');
      continue;
    }
    const witness = value as unknown as MergeFileWitness;
    if (
      typeof witness.sourceId !== 'string' || witness.sourceId.length === 0 ||
      typeof witness.relativePath !== 'string' ||
      typeof witness.expectedHash !== 'string' ||
      (witness.kind !== undefined && witness.kind !== 'file' && witness.kind !== 'directory')
    ) {
      failures.push('Captured file-write witness is malformed.');
      continue;
    }
    if (sourceIds && !sourceIds.has(witness.sourceId)) {
      failures.push('Captured file-write witness references a source outside the current compare session.');
    }
    if (!isCanonicalWitnessRelativePath(witness.relativePath, witness.kind ?? 'file')) {
      failures.push('Captured file-write witness path is not a canonical source-relative path.');
    }
    if (witness.expectedHash !== MISSING_TARGET_HASH && !isSha256(witness.expectedHash)) {
      failures.push('Captured file-write witness hash is malformed.');
    }
    const normalizedPath = path.normalize(witness.relativePath).replace(/\\/g, '/');
    const key = `${witness.sourceId}\0${process.platform === 'win32' ? normalizedPath.toLocaleLowerCase() : normalizedPath}`;
    const previous = capturedByPath.get(key);
    if (previous && (previous.expectedHash !== witness.expectedHash || (previous.kind ?? 'file') !== (witness.kind ?? 'file'))) {
      failures.push('Captured witnesses contain contradictory hashes or kinds for the same source path.');
    } else if (!previous) {
      capturedByPath.set(key, witness);
    }
  }
  return failures;
}

/** Validates the captured bytes, guards, target path, and declared file effect for preview admission. */
export function validateCapturedFileWriteContract(
  candidate: Pick<MergeCandidate, 'fileWrite' | 'targetUri' | 'expectedOldHash' | 'newHash' | 'previewPath' | 'previewEffect'>,
  sourceIds?: ReadonlySet<string>,
): string[] {
  const failures: string[] = [];
  if (
    typeof candidate.targetUri !== 'string' || candidate.targetUri.length === 0 ||
    typeof candidate.expectedOldHash !== 'string' || candidate.expectedOldHash.length === 0 ||
    typeof candidate.newHash !== 'string' || candidate.newHash.length === 0
  ) {
    failures.push('File-write operation must include target uri, expected old hash, and new hash.');
  }
  if (
    typeof candidate.expectedOldHash === 'string' &&
    candidate.expectedOldHash !== MISSING_TARGET_HASH &&
    !/^[a-f0-9]{64}$/.test(candidate.expectedOldHash)
  ) {
    failures.push('File-write expected old hash is malformed.');
  }
  const payload = candidate.fileWrite as CapturedFileWritePayload | undefined;
  let payloadHash: string | undefined;
  if (!isRecord(payload) || typeof payload.contentBase64 !== 'string' || !Array.isArray(payload.witnesses)) {
    failures.push('Captured file-write payload is missing captured bytes or witnesses.');
  } else {
    payloadHash = capturedFileWriteHash(payload.contentBase64);
    if (payloadHash === undefined) {
      failures.push('Captured file-write content is not canonical base64.');
    }
    failures.push(...validateMergeFileWitnesses(payload.witnesses, sourceIds));
  }
  if (!payloadHash || payloadHash !== candidate.newHash) {
    failures.push('File-write new hash must match the SHA-256 hash of captured bytes.');
  }
  if (
    candidate.previewPath !== undefined &&
    (typeof candidate.previewPath !== 'string' || !isCanonicalWitnessRelativePath(candidate.previewPath, 'file'))
  ) {
    failures.push('File-write preview path must be a canonical relative target path.');
  }
  if (
    candidate.previewEffect !== undefined &&
    candidate.previewEffect !== 'create' && candidate.previewEffect !== 'replace' && candidate.previewEffect !== 'delete'
  ) {
    failures.push('Merge preview effect is invalid.');
  }
  if (candidate.previewEffect === 'delete') {
    failures.push('Captured file-write operations cannot delete target files.');
  }
  if (candidate.previewEffect === 'create' && candidate.expectedOldHash !== MISSING_TARGET_HASH) {
    failures.push('A create effect requires a missing target guard.');
  }
  if (candidate.previewEffect === 'replace' && candidate.expectedOldHash === MISSING_TARGET_HASH) {
    failures.push('A replace effect requires an existing target guard.');
  }
  return failures;
}

/** Converts file-write contract failures into the same redacted diagnostics used by preview validation. */
export function validateCapturedFileWriteOperation(
  candidate: Pick<MergeCandidate, 'fileWrite' | 'targetUri' | 'expectedOldHash' | 'newHash' | 'previewPath' | 'previewEffect' | 'sourceId' | 'nodeId'>,
  session?: CompareSession,
): CompareMessage[] {
  const sourceIds = session
    ? session.getSourceIds()
    : undefined;
  return validateCapturedFileWriteContract(candidate, sourceIds).map((message) => compareMessage({
    severity: 'error',
    code: 'MERGE_FILE_WRITE_PAYLOAD_INVALID',
    sourceId: candidate.sourceId,
    nodeId: candidate.nodeId,
    path: candidate.targetUri,
    suggestedAction: message,
  }));
}

/** Rechecks all file-write source witnesses and builds journaled target CAS steps. */
export async function verifyCapturedFileWriteWitnesses(
  operations: readonly MergeOperation[],
  session: CompareSession,
  targetSourceId: string,
  cachedFileWriteHashes?: ReadonlyMap<string, string>,
): Promise<MergeFileWitnessCheckResult> {
  const sourceIds = session.getSourceIds();
  const sourceById = new Map(session.getSources().map((item) => [item.sourceId, item]));
  const rootJournalCache = new Map<string, Promise<MergePathBoundaryContext>>();
  const failures: MergeFileWitnessFailure[] = [];
  const targetAssertions = new Map<string, MergeWitnessAssertion>();
  const verifiedFileWriteHashes = new Map<string, string>();
  const uniqueEntries = new Map<string, { witness: MergeFileWitness; operations: MergeOperation[] }>();
  const conflictOps = new Set<MergeOperation>();

  for (const operation of operations) {
    const witnesses: MergeFileWitness[] = [];
    if (operation.sourceWitnesses !== undefined) {
      const failuresForOperation = validateMergeFileWitnesses(operation.sourceWitnesses, sourceIds);
      if (failuresForOperation.length > 0) {
        failures.push({ operation, code: 'MERGE_SOURCE_WITNESS_INVALID', message: failuresForOperation[0]! });
        continue;
      }
      witnesses.push(...operation.sourceWitnesses);
    }
    let hasSecondaryWitnesses = false;
    if (operation.kind === 'fileWrite') {
      const payload = operation.fileWrite;
      const cachedHash = cachedFileWriteHashes?.get(operation.operationId);
      const skipHash = Boolean(cachedHash && payload && cachedHash === operation.newHash);
      if (!isRecord(payload) || typeof payload.contentBase64 !== 'string' || !Array.isArray(payload.witnesses)) {
        failures.push({ operation, code: 'MERGE_FILE_WRITE_PAYLOAD_INVALID', message: 'Captured file-write payload is missing captured bytes or witnesses.' });
        continue;
      }
      if (!skipHash) {
        const computed = capturedFileWriteHash(payload.contentBase64);
        if (computed === undefined) {
          failures.push({ operation, code: 'MERGE_FILE_WRITE_PAYLOAD_INVALID', message: 'Captured file-write content is not canonical base64.' });
          continue;
        }
        verifiedFileWriteHashes.set(operation.operationId, computed);
      } else {
        verifiedFileWriteHashes.set(operation.operationId, cachedHash!);
      }
      const witnessFailures = validateMergeFileWitnesses(payload.witnesses, sourceIds);
      if (witnessFailures.length > 0) {
        failures.push({ operation, code: 'MERGE_FILE_WRITE_PAYLOAD_INVALID', message: witnessFailures[0]! });
        continue;
      }
      hasSecondaryWitnesses = payload.witnesses.length > 0;
      witnesses.push(...payload.witnesses);
    } else if (isXmlOperation(operation.kind) && operation.xmlPatch?.sourceWitnesses) {
      const witnessFailures = validateMergeFileWitnesses(operation.xmlPatch.sourceWitnesses, sourceIds);
      if (witnessFailures.length > 0) {
        failures.push({ operation, code: 'MERGE_XML_SOURCE_WITNESS_INVALID', message: witnessFailures[0]! });
        continue;
      }
      hasSecondaryWitnesses = operation.xmlPatch.sourceWitnesses.length > 0;
      witnesses.push(...operation.xmlPatch.sourceWitnesses);
    }
    if (witnesses.length === 0) {
      continue;
    }

    if (operation.sourceWitnesses !== undefined && hasSecondaryWitnesses) {
      const combinedFailures = validateMergeFileWitnesses(witnesses, sourceIds);
      if (combinedFailures.length > 0) {
        failures.push({ operation, code: 'MERGE_SOURCE_WITNESS_INVALID', message: combinedFailures[0]! });
        continue;
      }
    }

    const opSeen = new Set<string>();
    for (const witness of witnesses) {
      const normalizedPath = path.normalize(witness.relativePath).replace(/\\/g, '/');
      const key = `${witness.sourceId}\0${process.platform === 'win32' ? normalizedPath.toLocaleLowerCase() : normalizedPath}`;
      if (opSeen.has(key)) {
        continue;
      }
      opSeen.add(key);
      const existing = uniqueEntries.get(key);
      if (existing) {
        if (
          existing.witness.expectedHash !== witness.expectedHash ||
          (existing.witness.kind ?? 'file') !== (witness.kind ?? 'file')
        ) {
          if (!conflictOps.has(operation)) {
            conflictOps.add(operation);
            failures.push({
              operation,
              code: 'MERGE_WITNESS_CONFLICT',
              message: 'Approved file writes contain conflicting guards for the same source path.',
            });
          }
          continue;
        }
        existing.operations.push(operation);
      } else {
        uniqueEntries.set(key, { witness, operations: [operation] });
      }
    }
  }

  const entries = [...uniqueEntries.values()];
  const checkedResults = await mapLimit(
    entries,
    WITNESS_CHECK_CONCURRENCY,
    async (entry) => checkWitness(sourceById, rootJournalCache, entry.witness),
  );

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const checked = checkedResults[index]!;
    if ('failure' in checked) {
      for (const operation of entry.operations) {
        failures.push({ operation, ...checked.failure });
      }
      continue;
    }
    if (entry.witness.sourceId !== targetSourceId) {
      continue;
    }
    const assertion = assertionForWitness(entry.witness, checked.targetPath, checked.snapshot);
    const resolvedTargetPath = path.resolve(checked.targetPath);
    const key = process.platform === 'win32' ? resolvedTargetPath.toLocaleLowerCase() : resolvedTargetPath;
    const existing = targetAssertions.get(key);
    if (existing && !sameAssertion(existing, assertion)) {
      for (const operation of entry.operations) {
        failures.push({
          operation,
          code: 'MERGE_WITNESS_CONFLICT',
          message: 'Approved file writes contain conflicting guards for the same target path.',
        });
      }
      continue;
    }
    targetAssertions.set(key, assertion);
  }

  return { failures, targetAssertions: [...targetAssertions.values()], verifiedFileWriteHashes };
}

function isXmlOperation(kind: MergeOperation['kind']): boolean {
  return kind === 'xmlNodeReplace' || kind === 'xmlNodeInsert' || kind === 'xmlNodeDelete' || kind === 'xmlNodeMove';
}

export async function resolveCapturedFileWriteOperation(
  operation: MergeOperation,
  backupPlan: BackupPlan,
  rootUri: string,
  targetPath: string | undefined,
  backupItemsByOperationId?: ReadonlyMap<string, BackupPlanItem>,
  verifiedFileWriteHashes?: ReadonlyMap<string, string>,
  boundaryOptions?: MergeBoundaryOptions,
): Promise<FileWriteResolution<CapturedFileWriteResolution>> {
  const payload = operation.fileWrite;
  if (!payload || !operation.targetUri || !operation.expectedOldHash || !operation.newHash || !targetPath) {
    return { failure: { code: 'MERGE_TARGET_GUARD_MISSING', message: 'Captured file-write operation is incomplete.' } };
  }
  const cachedHash = verifiedFileWriteHashes?.get(operation.operationId);
  const contentHash = cachedHash === operation.newHash
    ? cachedHash
    : capturedFileWriteHash(payload.contentBase64);
  if (contentHash === undefined || contentHash !== operation.newHash) {
    return { failure: { code: 'MERGE_FILE_WRITE_HASH_MISMATCH', message: 'Captured bytes do not match the approved file-write hash.' } };
  }
  const backupPath = backupPathFor(operation, backupPlan, backupItemsByOperationId);
  if (!backupPath) {
    return { failure: { code: 'MERGE_BACKUP_PLAN_INCOMPLETE', message: 'Backup plan is missing for captured file write.' } };
  }
  if (!boundaryOptions?.targetAlreadyVerified) {
    const boundaryFailure = await ensureTargetInsideRootAllowMissing(rootUri, targetPath, boundaryOptions?.targetBoundaryContext);
    if (boundaryFailure) {
      return { failure: boundaryFailure };
    }
  }

  let before: MergePathSnapshot;
  try {
    before = await captureMergePath(targetPath);
  } catch (error) {
    return { failure: { code: 'MERGE_TARGET_READ_FAILED', message: `Failed to capture file-write target: ${errorMessage(error)}` } };
  }
  const currentHash = before.state === 'missing'
    ? MISSING_TARGET_HASH
    : before.type === 'file' ? before.hash : undefined;
  if (currentHash !== operation.expectedOldHash) {
    return { failure: { code: 'MERGE_STALE_TARGET_HASH', message: 'Captured file-write target changed before execution.' } };
  }
  return { resolved: { targetPath, backupPath, before, contentBase64: payload.contentBase64 } };
}

export async function resolveCapturedFileCopyOperation(
  operation: MergeOperation,
  backupPlan: BackupPlan,
  rootUri: string,
  sourceRootUri: string | undefined,
  canonicalTargetPath: string | undefined,
  backupItemsByOperationId?: ReadonlyMap<string, BackupPlanItem>,
  boundaryOptions?: MergeBoundaryOptions,
): Promise<FileWriteResolution<CapturedFileCopyResolution>> {
  const payload = operation.fileOperation;
  if (
    !payload?.sourcePath || !payload.sourceHash || !operation.targetUri ||
    !operation.expectedOldHash || !operation.newHash
  ) {
    return { failure: { code: 'MERGE_TARGET_GUARD_MISSING', message: 'File copy operation is incomplete.' } };
  }
  const backupPath = backupPathFor(operation, backupPlan, backupItemsByOperationId);
  if (!backupPath) {
    return { failure: { code: 'MERGE_BACKUP_PLAN_INCOMPLETE', message: 'Backup plan is missing for operation.' } };
  }

  const sourcePath = uriToPath(payload.sourcePath) ?? payload.sourcePath;
  const targetPath = canonicalTargetPath ?? uriToPath(operation.targetUri);
  if (!targetPath) {
    return { failure: { code: 'MERGE_TARGET_GUARD_MISSING', message: 'Target uri is not a file uri.' } };
  }
  if (!boundaryOptions?.targetAlreadyVerified) {
    const boundaryFailure = await ensureTargetInsideRootAllowMissing(rootUri, targetPath, boundaryOptions?.targetBoundaryContext);
    if (boundaryFailure) {
      return { failure: boundaryFailure };
    }
  }
  const sourceBoundaryFailure = await ensureSourceInsideRoot(sourceRootUri, sourcePath, rootUri, boundaryOptions?.sourceBoundaryContext, boundaryOptions?.targetBoundaryContext);
  if (sourceBoundaryFailure) {
    return { failure: sourceBoundaryFailure };
  }

  let sourceSnapshot: MergePathSnapshot;
  try {
    sourceSnapshot = await captureMergePath(sourcePath);
  } catch (error) {
    return { failure: { code: 'MERGE_TARGET_READ_FAILED', message: `Failed to read source file: ${errorMessage(error)}` } };
  }
  if (sourceSnapshot.state === 'missing' || sourceSnapshot.type !== 'file' || sourceSnapshot.contentBase64 === undefined) {
    return { failure: { code: 'MERGE_SOURCE_HASH_MISMATCH', message: 'Source file snapshot is unavailable.' } };
  }
  const sourceHash = mergeSnapshotHash(sourceSnapshot);
  if (sourceHash !== payload.sourceHash || sourceHash !== operation.newHash) {
    return { failure: { code: 'MERGE_SOURCE_HASH_MISMATCH', message: 'Source file hash does not match merge preview.' } };
  }

  let before: MergePathSnapshot;
  try {
    before = await captureMergePath(targetPath);
  } catch (error) {
    return { failure: { code: 'MERGE_TARGET_READ_FAILED', message: `Failed to read target file: ${errorMessage(error)}` } };
  }
  const currentHash = before.state === 'missing' ? MISSING_TARGET_HASH : before.type === 'file' ? before.hash : undefined;
  if (currentHash !== operation.expectedOldHash) {
    return { failure: { code: 'MERGE_STALE_TARGET_HASH', message: 'Target file hash changed before execution.' } };
  }

  return {
    resolved: {
      sourcePath,
      sourceRootUri: sourceRootUri!,
      targetPath,
      backupPath,
      expectedOldHash: operation.expectedOldHash,
      sourceHash,
      sourceContentBase64: sourceSnapshot.contentBase64,
      before,
    },
  };
}

async function checkWitness(
  sourceById: ReadonlyMap<string, ReturnType<CompareSession['getSources']>[number]>,
  rootJournalCache: Map<string, Promise<MergePathBoundaryContext>>,
  witness: MergeFileWitness,
): Promise<{ targetPath: string; snapshot: MergePathSnapshot } | { failure: FileWriteResolutionFailure }> {
  const source = sourceById.get(witness.sourceId);
  if (!source) {
    return { failure: { code: 'MERGE_WITNESS_SOURCE_MISSING', message: 'A file-write witness source is not part of the current compare session.' } };
  }
  const rootPath = uriToPath(source.rootUri);
  if (!rootPath) {
    return { failure: { code: 'MERGE_WITNESS_SOURCE_ROOT_MISSING', message: 'A file-write witness source root is unavailable.' } };
  }

  try {
    let ctxPromise = rootJournalCache.get(witness.sourceId);
    if (!ctxPromise) {
      ctxPromise = createMergePathBoundaryContext(rootPath);
      rootJournalCache.set(witness.sourceId, ctxPromise);
    }
    const ctx = await ctxPromise;
    const absoluteWitnessPath = path.resolve(rootPath, ...witness.relativePath.split(/[\\/]/));
    await assertNoRawSymlinkSegments(absoluteWitnessPath, ctx.verifiedNoSymlinkDirs);
    const { canonicalTarget, targetStat } = await revalidateTargetUnderCanonicalRoot(rootPath, ctx.canonicalRoot, absoluteWitnessPath);
    if (
      isPathInside(ctx.canonicalJournalRoot, canonicalTarget) ||
      isPathInside(canonicalTarget, ctx.canonicalJournalRoot)
    ) {
      return { failure: { code: 'MERGE_WITNESS_JOURNAL_FORBIDDEN', message: 'File-write witness overlaps the mutation journal namespace.' } };
    }
    if (targetStat?.isSymbolicLink()) {
      return { failure: { code: 'MERGE_WITNESS_READ_FAILED', message: 'A captured source or target witness could not be safely read.' } };
    }
    const snapshot = await captureMergePath(canonicalTarget, { retainContent: false });
    const actualHash = snapshot.state === 'missing' ? MISSING_TARGET_HASH : mergeSnapshotHash(snapshot);
    if (actualHash !== witness.expectedHash) {
      return { failure: { code: 'MERGE_WITNESS_MISMATCH', message: 'A captured source or target witness changed after preview creation.' } };
    }
    if (
      snapshot.state !== 'missing' &&
      ((witness.kind ?? 'file') === 'file' ? snapshot.type !== 'file' : snapshot.type !== 'directory')
    ) {
      return { failure: { code: 'MERGE_WITNESS_KIND_MISMATCH', message: 'A captured source or target witness has an unexpected filesystem type.' } };
    }
    return { targetPath: canonicalTarget, snapshot };
  } catch {
    return { failure: { code: 'MERGE_WITNESS_READ_FAILED', message: 'A captured source or target witness could not be safely read.' } };
  }
}

function assertionForWitness(
  witness: MergeFileWitness,
  targetPath: string,
  snapshot: MergePathSnapshot,
): MergeWitnessAssertion {
  if (witness.expectedHash === MISSING_TARGET_HASH) {
    return { type: 'assertDirectory', targetPath, expected: { state: 'missing' } };
  }
  if ((witness.kind ?? 'file') === 'file') {
    return { type: 'assertFile', targetPath, expected: { state: 'file', hash: witness.expectedHash } };
  }
  return {
    type: 'assertDirectory',
    targetPath,
    expected: { state: 'directory', fingerprint: mutationFingerprint(snapshot) },
  };
}

function sameAssertion(left: MergeWitnessAssertion, right: MergeWitnessAssertion): boolean {
  if (left.type !== right.type || !('targetPath' in left) || !('targetPath' in right) || !isSamePath(left.targetPath, right.targetPath)) {
    return false;
  }
  if (left.type === 'assertFile' && right.type === 'assertFile') {
    return left.expected.hash === right.expected.hash;
  }
  if (left.type === 'assertDirectory' && right.type === 'assertDirectory') {
    if (left.expected.state !== right.expected.state) {
      return false;
    }
    return left.expected.state === 'missing' || (
      right.expected.state === 'directory' && left.expected.fingerprint === right.expected.fingerprint
    );
  }
  return false;
}

export function isCanonicalWitnessRelativePath(relativePath: string, _kind: 'file' | 'directory'): boolean {
  if (relativePath === '') {
    return false;
  }
  if (
    relativePath.trim() !== relativePath || relativePath.includes('\0') || relativePath.includes(':') ||
    path.isAbsolute(relativePath) || path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    return false;
  }
  const hasPosixSeparators = relativePath.includes('/');
  const hasWindowsSeparators = relativePath.includes('\\');
  if (hasPosixSeparators && hasWindowsSeparators) {
    return false;
  }
  const segments = relativePath.split(hasWindowsSeparators ? '\\' : '/');
  return segments.every((segment) =>
    segment.length > 0 && segment !== '.' && segment !== '..' && segment.toLocaleLowerCase() !== '.cdt-journal'
  );
}

function backupPathFor(
  operation: MergeOperation,
  backupPlan: BackupPlan,
  backupItemsByOperationId?: ReadonlyMap<string, BackupPlanItem>,
): string | undefined {
  const backup = backupItemsByOperationId?.get(operation.operationId)
    ?? backupPlan.items.find((item) => item.operationId === operation.operationId);
  const backupPath = backup ? uriToPath(backup.backupUri) : undefined;
  if (
    !backup || !backupPath || backup.targetUri !== operation.targetUri ||
    backup.expectedOldHash !== operation.expectedOldHash
  ) {
    return undefined;
  }
  return backupPath;
}

export async function ensureSourceInsideRoot(
  sourceRootUri: string | undefined,
  sourcePath: string,
  targetRootUri?: string,
  sourceBoundaryContext?: MergePathBoundaryContext,
  targetBoundaryContext?: MergePathBoundaryContext,
): Promise<FileWriteResolutionFailure | undefined> {
  const candidates: Array<{ rootUri: string; context?: MergePathBoundaryContext }> = [];
  if (sourceRootUri !== undefined) { candidates.push({ rootUri: sourceRootUri, context: sourceBoundaryContext }); }
  if (targetRootUri !== undefined) { candidates.push({ rootUri: targetRootUri, context: targetBoundaryContext }); }
  if (candidates.length === 0) {
    return { code: 'MERGE_SOURCE_ROOT_MISSING', message: 'Source root uri is not available for copy operation.' };
  }
  let lastMessage = 'Merge source path is outside all captured roots.';
  for (const { rootUri, context } of candidates) {
    const rootPath = uriToPath(rootUri);
    if (!rootPath) {
      continue;
    }
    const boundaryFailure = await validatePathBoundary(rootPath, sourcePath, true, context);
    if (!boundaryFailure) {
      return undefined;
    }
    lastMessage = boundaryFailure.message;
  }
  return { code: 'MERGE_SOURCE_OUTSIDE_ROOT', message: lastMessage };
}

export async function ensureTargetInsideRootAllowMissing(
  rootUri: string,
  targetPath: string,
  context?: MergePathBoundaryContext,
): Promise<FileWriteResolutionFailure | undefined> {
  const rootPath = uriToPath(rootUri);
  if (!rootPath) {
    return { code: 'MERGE_TARGET_ROOT_MISSING', message: 'Left configuration root uri is not a file uri.' };
  }
  return validatePathBoundary(rootPath, targetPath, false, context);
}

async function validatePathBoundary(
  rootPath: string,
  targetPath: string,
  allowRootTarget: boolean,
  context?: MergePathBoundaryContext,
): Promise<FileWriteResolutionFailure | undefined> {
  const resolved = await resolvePathBoundary(rootPath, targetPath, allowRootTarget, context);
  return 'failure' in resolved ? resolved.failure : undefined;
}

export async function resolveMergePathBoundary(
  rootPath: string,
  targetPath: string,
  allowRootTarget: boolean,
  context?: MergePathBoundaryContext,
): Promise<
  | { canonicalRoot: string; canonicalTarget: string }
  | { failure: FileWriteResolutionFailure }
> {
  try {
    if (context) {
      await assertNoRawSymlinkSegments(targetPath, context.verifiedNoSymlinkDirs);
      let validated: { canonicalTarget: string; targetStat?: import('fs').Stats };
      try {
        validated = await revalidateTargetUnderCanonicalRoot(rootPath, context.canonicalRoot, targetPath);
      } catch (err) {
        if (!(err instanceof PathBoundaryError) || err.code !== 'PATH_OUTSIDE_ROOT') { throw err; }
        const resolved = await canonicalizePathWithMissingSuffix(targetPath);
        validated = await revalidateTargetUnderCanonicalRoot(context.canonicalRoot, context.canonicalRoot, resolved);
      }
      const { canonicalTarget, targetStat } = validated;
      if (!allowRootTarget && isSamePath(context.canonicalRoot, canonicalTarget)) {
        return { failure: { code: 'MERGE_TARGET_ROOT_FORBIDDEN', message: 'Merge target cannot be the configuration root.' } };
      }
      if (
        isPathInside(context.canonicalJournalRoot, canonicalTarget) ||
        isPathInside(canonicalTarget, context.canonicalJournalRoot)
      ) {
        return { failure: { code: 'MERGE_JOURNAL_NAMESPACE_FORBIDDEN', message: 'Merge path overlaps the configuration journal namespace.' } };
      }
      if (targetStat?.isSymbolicLink()) {
        return { failure: { code: 'MERGE_LINK_UNSUPPORTED', message: 'Merge does not accept symbolic link targets or sources.' } };
      }
      return { canonicalRoot: context.canonicalRoot, canonicalTarget };
    }
    const canonicalRoot = await fs.realpath(rootPath);
    await assertNoRawSymlinkSegments(targetPath);
    const candidatePath = await canonicalizePathWithMissingSuffix(targetPath);
    const { canonicalRoot: assertedRoot, canonicalTarget } = await assertPathWithinRoot(canonicalRoot, candidatePath);
    if (!isSamePath(canonicalRoot, assertedRoot)) {
      throw new Error('Configuration root changed while resolving merge target.');
    }
    if (!allowRootTarget && isSamePath(canonicalRoot, canonicalTarget)) {
      return { failure: { code: 'MERGE_TARGET_ROOT_FORBIDDEN', message: 'Merge target cannot be the configuration root.' } };
    }
    const journal = await assertJournalNamespace(canonicalRoot);
    if (
      isPathInside(journal.canonicalJournalRoot, canonicalTarget) ||
      isPathInside(canonicalTarget, journal.canonicalJournalRoot)
    ) {
      return { failure: { code: 'MERGE_JOURNAL_NAMESPACE_FORBIDDEN', message: 'Merge path overlaps the configuration journal namespace.' } };
    }
    await assertNoSymlinkSegments(canonicalRoot, canonicalTarget);
    try {
      const targetStat = await fs.lstat(canonicalTarget);
      if (targetStat.isSymbolicLink()) {
        return { failure: { code: 'MERGE_LINK_UNSUPPORTED', message: 'Merge does not accept symbolic link targets or sources.' } };
      }
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
    return { canonicalRoot, canonicalTarget };
  } catch (error) {
    if (error instanceof PathBoundaryError && error.code === 'PATH_OUTSIDE_ROOT') {
      return { failure: { code: 'MERGE_TARGET_OUTSIDE_ROOT', message: error.message } };
    }
    return { failure: { code: 'MERGE_PATH_BOUNDARY_FAILED', message: `Merge path boundary check failed: ${errorMessage(error)}` } };
  }
}

async function resolvePathBoundary(
  rootPath: string,
  targetPath: string,
  allowRootTarget: boolean,
  context?: MergePathBoundaryContext,
): Promise<
  | { canonicalRoot: string; canonicalTarget: string }
  | { failure: FileWriteResolutionFailure }
> {
  return resolveMergePathBoundary(rootPath, targetPath, allowRootTarget, context);
}

export async function assertNoRawSymlinkSegments(
  targetPath: string,
  verifiedDirs?: Set<string>,
): Promise<void> {
  const absolutePath = path.resolve(targetPath);
  const parsed = path.parse(absolutePath);
  const segments = path.relative(parsed.root, absolutePath).split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  for (let index = 0; index < segments.length; index += 1) {
    cursor = path.join(cursor, segments[index]!);
    const isParentSegment = index < segments.length - 1;
    const cacheKey = isParentSegment
      ? (process.platform === 'win32' ? cursor.toLowerCase() : cursor)
      : undefined;
    if (cacheKey && verifiedDirs?.has(cacheKey)) {
      continue;
    }
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Merge path contains a symbolic link: ${cursor}`);
      }
      if (isParentSegment && !stat.isDirectory()) {
        throw new Error(`Merge path contains a non-directory parent: ${cursor}`);
      }
      if (cacheKey && stat.isDirectory()) {
        verifiedDirs?.add(cacheKey);
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }
      throw error;
    }
  }
}

function uriToPath(uri: string | undefined): string | undefined {
  if (!uri) {
    return undefined;
  }
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
