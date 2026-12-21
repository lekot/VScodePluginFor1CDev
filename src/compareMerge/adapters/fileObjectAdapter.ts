import * as fs from 'fs/promises';
import * as path from 'path';
import { pathToFileURL } from 'url';

import { compareCodeUnits } from '../../utils/compareCodeUnits';
import type { CompareTreeNode } from '../compareTreeTypes';
import { MISSING_TARGET_HASH, type MergeCandidate } from '../merge/mergePreview';
import { captureMergePath, mergeSnapshotHash } from '../merge/mergeSnapshot';
import type {
  AdapterCompareInput,
  AdapterCompareResult,
  ArtifactUnit,
  ExecutableCandidateFactory,
  FileOperationPayload,
  MergeAdapter,
  MetadataObjectUnit,
} from './mergeAdapter';

interface PlannedFileMergeCandidate extends MergeCandidate {
  fileOperation: FileOperationPayload;
}

export const fileObjectAdapter: MergeAdapter = {
  kind: 'fileObject',
  async compare(input: AdapterCompareInput): Promise<AdapterCompareResult> {
    const candidateFactories = new Map<string, ExecutableCandidateFactory>();
    const objectPresence = await compareObjectPresence(input, candidateFactories);
    const nodes = [objectPresence, ...compareFileArtifacts(input, candidateFactories)].filter(
      (node): node is CompareTreeNode => Boolean(node)
    );
    return {
      nodes,
      candidateFactories,
      diagnostics: [],
    };
  },
};

async function compareObjectPresence(
  input: AdapterCompareInput,
  candidateFactories: Map<string, ExecutableCandidateFactory>
): Promise<CompareTreeNode | undefined> {
  if (input.match.right && !input.match.left && shouldShowStatus('rightOnly', input.strategy)) {
    const sourcePath = await objectCopySourcePath(input.match.right);
    const operation: FileOperationPayload = {
      kind: sourcePath === input.match.right.containerPath ? 'folderCopy' : 'fileCopy',
      sourcePath,
      targetPath: targetObjectPath(input, sourcePath),
      expectedOldHash: MISSING_TARGET_HASH,
      destructive: false,
    };
    return objectOperationNode({
      input,
      object: input.match.right,
      status: 'rightOnly',
      destructive: false,
      operation,
      candidateFactories,
    });
  }

  if (input.match.left && !input.match.right && shouldShowStatus('leftOnly', input.strategy)) {
    const targetPath = await objectCopySourcePath(input.match.left);
    const operation: FileOperationPayload = {
      kind: targetPath === input.match.left.containerPath ? 'folderDelete' : 'fileDelete',
      targetPath,
      destructive: true,
    };
    return objectOperationNode({
      input,
      object: input.match.left,
      status: 'leftOnly',
      destructive: true,
      operation,
      candidateFactories,
    });
  }

  return undefined;
}

function compareFileArtifacts(
  input: AdapterCompareInput,
  candidateFactories: Map<string, ExecutableCandidateFactory>
): CompareTreeNode[] {
  if (!input.match.left || !input.match.right) {
    return [];
  }

  const isManualRename = input.match.identity?.matchKind === 'manual' &&
    input.match.left.qualifiedName !== input.match.right.qualifiedName;
  const leftArtifacts = isManualRename
    ? fileArtifactsByOwnerRelative(input.leftInventory, input.match.left)
    : fileArtifactsFor(input.leftInventory, input.match.left);
  const rightArtifacts = isManualRename
    ? fileArtifactsByOwnerRelative(input.rightInventory, input.match.right)
    : fileArtifactsFor(input.rightInventory, input.match.right);
  const relativePaths = [...new Set([...leftArtifacts.keys(), ...rightArtifacts.keys()])].sort(compareCodeUnits);
  const nodes: CompareTreeNode[] = [];

  for (const relativePath of relativePaths) {
    const left = leftArtifacts.get(relativePath);
    const right = rightArtifacts.get(relativePath);
    if (left?.kind === 'metadataXml' || right?.kind === 'metadataXml') {
      continue;
    }
    if (left && right && !isFileOperationArtifact(left, right)) {
      continue;
    }

    const status = !left
      ? 'rightOnly'
      : !right
        ? 'leftOnly'
        : left.contentHash === right.contentHash
          ? 'equal'
          : 'changed';
    if (status === 'equal' || !shouldShowStatus(status, input.strategy)) {
      continue;
    }

    const targetPath = left?.filePath ?? (
      isManualRename
        ? path.join(input.match.left.containerPath, relativePath)
        : targetArtifactPath(input, relativePath)
    );
    const displayRelativePath = isManualRename
      ? path.relative(input.leftInventory.rootPath, targetPath).replace(/\\/g, '/')
      : relativePath;
    const operation: FileOperationPayload =
      status === 'leftOnly'
        ? {
            kind: 'fileDelete',
            targetPath,
            expectedOldHash: left ? mergeHash(left.contentHash) : undefined,
            destructive: true,
          }
        : {
            kind: 'fileCopy',
            sourcePath: right?.filePath,
            targetPath,
            expectedOldHash: left ? mergeHash(left.contentHash) : MISSING_TARGET_HASH,
            sourceHash: right ? mergeHash(right.contentHash) : undefined,
            destructive: false,
          };

    nodes.push(
      fileArtifactNode({
        input,
        relativePath: displayRelativePath,
        status,
        leftValue: left?.contentHash ?? '',
        rightValue: right?.contentHash ?? '',
        operation,
        candidateFactories,
      })
    );
  }

  return nodes;
}

function objectOperationNode(input: {
  input: AdapterCompareInput;
  object: MetadataObjectUnit;
  status: 'leftOnly' | 'rightOnly';
  destructive: boolean;
  operation: FileOperationPayload;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
}): CompareTreeNode {
  const nodeId = `fileObject:${input.status}:${encodeURIComponent(input.object.qualifiedName)}`;
  input.candidateFactories.set(
    nodeId,
    objectOperationCandidateFactory(input.input, nodeId, input.operation)
  );

  return {
    id: nodeId,
    label: input.object.qualifiedName,
    kind: 'metadataObject',
    status: input.status,
    leftValue: input.status === 'leftOnly' ? input.object.containerPath : '',
    rightValue: input.status === 'rightOnly' ? input.object.containerPath : '',
    mergeable: true,
    destructive: input.destructive,
    payloadRef: `fileOperation:${input.object.objectId}`,
    mergeState: {
      state: 'ready',
      targetFilePath: input.operation.targetPath,
    },
    children: [],
  };
}

function objectOperationCandidateFactory(
  input: AdapterCompareInput,
  nodeId: string,
  operation: FileOperationPayload
): ExecutableCandidateFactory {
  return async () => {
    const completedOperation = await completeObjectOperation(operation);
    const operationTargetUri = targetUri(completedOperation.targetPath);
    const candidate: PlannedFileMergeCandidate = {
      kind: completedOperation.kind,
      sourceId: rightSourceId(input),
      snapshotId: rightSnapshotId(input),
      nodeId,
      targetUri: operationTargetUri,
      expectedOldHash: completedOperation.expectedOldHash,
      newHash: completedOperation.sourceHash,
      fileOperation: {
        ...completedOperation,
        targetPath: operationTargetUri,
      },
    };
    return { ok: true, candidate };
  };
}

async function completeObjectOperation(
  operation: FileOperationPayload
): Promise<FileOperationPayload> {
  if (operation.kind === 'fileCopy' || operation.kind === 'folderCopy') {
    const sourcePath = operation.sourcePath;
    const sourceHash = sourcePath ? await hashOperationPath(operation.kind, sourcePath) : undefined;
    return {
      ...operation,
      expectedOldHash: operation.expectedOldHash ?? MISSING_TARGET_HASH,
      sourceHash,
    };
  }

  return {
    ...operation,
    expectedOldHash:
      operation.expectedOldHash ?? (await hashOperationPath(operation.kind, operation.targetPath)),
  };
}

function fileArtifactNode(input: {
  input: AdapterCompareInput;
  relativePath: string;
  status: 'changed' | 'leftOnly' | 'rightOnly';
  leftValue: string;
  rightValue: string;
  operation: FileOperationPayload;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
}): CompareTreeNode {
  const nodeId = `fileArtifact:${input.status}:${encodeURIComponent(input.relativePath)}`;
  input.candidateFactories.set(nodeId, fileCandidateFactory(input.input, nodeId, input.operation));

  return {
    id: nodeId,
    label: path.basename(input.relativePath),
    kind: 'fileArtifact',
    status: input.status,
    leftValue: input.leftValue,
    rightValue: input.rightValue,
    mergeable: true,
    destructive: input.operation.destructive,
    payloadRef: `fileOperation:${input.relativePath}`,
    mergeState: {
      state: 'ready',
      targetFilePath: input.operation.targetPath,
    },
    children: [],
  };
}

function fileCandidateFactory(
  input: AdapterCompareInput,
  nodeId: string,
  operation: FileOperationPayload
): ExecutableCandidateFactory {
  return async () => {
    const operationTargetUri = targetUri(operation.targetPath);
    const candidate: PlannedFileMergeCandidate = {
      kind: operation.kind,
      sourceId: rightSourceId(input),
      snapshotId: rightSnapshotId(input),
      nodeId,
      targetUri: operationTargetUri,
      expectedOldHash: operation.expectedOldHash,
      newHash: operation.sourceHash,
      fileOperation: {
        ...operation,
        targetPath: operationTargetUri,
      },
    };
    return { ok: true, candidate };
  };
}

function fileArtifactsFor(
  inventory: AdapterCompareInput['leftInventory'],
  object: MetadataObjectUnit
): Map<string, ArtifactUnit> {
  const artifacts = inventory.artifactsByObjectId.get(object.objectId) ?? [];
  return new Map(artifacts.map((artifact) => [artifact.relativePath, artifact]));
}

function fileArtifactsByOwnerRelative(
  inventory: AdapterCompareInput['leftInventory'],
  object: MetadataObjectUnit
): Map<string, ArtifactUnit> {
  const result = new Map<string, ArtifactUnit>();
  const artifacts = inventory.artifactsByObjectId.get(object.objectId) ?? [];
  for (const artifact of artifacts) {
    const rel = path.relative(object.containerPath, artifact.filePath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      continue;
    }
    result.set(rel, artifact);
  }
  return result;
}

function isFileOperationArtifact(left: ArtifactUnit, right: ArtifactUnit): boolean {
  return left.mergeMode === 'fileOperation' || right.mergeMode === 'fileOperation';
}

function targetArtifactPath(input: AdapterCompareInput, relativePath: string): string {
  return path.join(input.leftInventory.rootPath, relativePath);
}

function shouldShowStatus(
  status: 'changed' | 'leftOnly' | 'rightOnly',
  strategy: AdapterCompareInput['strategy']
): boolean {
  if (status === 'changed' || strategy === 'full') {
    return true;
  }
  return strategy === 'left' ? status === 'leftOnly' : status === 'rightOnly';
}

function targetObjectPath(input: AdapterCompareInput, sourcePath: string): string {
  const relativePath = path.relative(input.rightInventory.rootPath, sourcePath);
  return path.join(input.leftInventory.rootPath, relativePath);
}

function rightSourceId(input: AdapterCompareInput): string {
  return (
    input.session.state.sources.find((source) => source.side === 'right')?.sourceId ??
    'right-source'
  );
}

function rightSnapshotId(input: AdapterCompareInput): string {
  const rightSource = input.session.state.sources.find((source) => source.side === 'right');
  return rightSource?.snapshotId ?? 'snapshot-right';
}

function targetUri(filePath: string): string {
  return path.isAbsolute(filePath) ? pathToFileURL(filePath).toString() : filePath;
}

function mergeHash(contentHash: string): string {
  return contentHash.startsWith('sha256:') ? contentHash.slice('sha256:'.length) : contentHash;
}

async function objectCopySourcePath(object: MetadataObjectUnit): Promise<string> {
  if (samePath(path.dirname(object.descriptorPath), object.containerPath)) {
    return object.containerPath;
  }

  return (await directoryExists(object.containerPath))
    ? object.containerPath
    : object.descriptorPath;
}

function samePath(left: string, right: string): boolean {
  return path.normalize(left).toLowerCase() === path.normalize(right).toLowerCase();
}

async function hashOperationPath(
  kind: FileOperationPayload['kind'],
  targetPath: string
): Promise<string> {
  const snapshot = await captureMergePath(targetPath, { retainContent: false });
  if (snapshot.state === 'missing') {
    throw new Error(`Merge source path does not exist: ${targetPath}`);
  }
  const isFolderOperation = kind === 'folderCopy' || kind === 'folderDelete';
  if (isFolderOperation !== (snapshot.type === 'directory')) {
    throw new Error(`Merge operation kind does not match path type: ${targetPath}`);
  }
  return mergeSnapshotHash(snapshot);
}

async function directoryExists(folderPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(folderPath);
    return stat.isDirectory();
  } catch (error) {
    if ((error as { code?: unknown })?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
