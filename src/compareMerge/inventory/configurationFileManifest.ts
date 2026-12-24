import * as fs from 'fs/promises';
import * as path from 'path';

import type { MetadataIdentity } from '../domain/compareContracts';
import { metadataDescriptorPathKey } from '../metadataObjectLookup';
import { throwIfCompareCancelled, type CompareCancellationToken } from '../compareCancellation';
import {
  indexMetadataFolder,
  normalizeDirectoryCacheKey,
  type PrefetchedDirectoryEntry,
} from '../metadata/metadataIndexer';
import { appendCanonicalDirectoryEntryPath } from './canonicalPathAppend';
import { createLazyManifestMembershipIndexes } from './lazyManifestMembershipIndexes';
import { createManifestRelativePathProjector } from './manifestRelativePath';
import { buildSubtreePathCountViews } from './subtreePathCountViews';

export type ConfigurationArtifactKindHint =
  | 'metadataXml'
  | 'formXml'
  | 'predefinedXml'
  | 'bslModule'
  | 'rootProbeRequired'
  | 'binaryOrOpaqueFile';

export interface ConfigurationFileManifestEntry {
  readonly filePath: string;
  readonly relativePath: string;
  readonly ownerObjectId: string;
  readonly isDescriptor: boolean;
  readonly artifactKindHint: ConfigurationArtifactKindHint;
}

export interface ConfigurationFileManifestDirectory {
  readonly filePath: string;
  readonly relativePath: string;
  readonly ownerObjectId: string;
}

export interface ConfigurationFileManifestObject {
  readonly objectId: string;
  readonly qualifiedName: string;
  readonly metadataType: string;
  readonly uuid?: string;
  readonly descriptorPath: string;
  readonly containerPath: string;
}

export interface ConfigurationFileManifest {
  readonly rootPath: string;
  readonly objects: readonly ConfigurationFileManifestObject[];
  readonly entries: readonly ConfigurationFileManifestEntry[];
  readonly directoriesByOwnerObjectId: ReadonlyMap<string, readonly ConfigurationFileManifestDirectory[]>;
  readonly objectsByDescriptorPath: ReadonlyMap<string, ConfigurationFileManifestObject>;
  readonly entriesByOwnerObjectId: ReadonlyMap<string, readonly ConfigurationFileManifestEntry[]>;
  readonly entriesByRelativePath: ReadonlyMap<string, readonly ConfigurationFileManifestEntry[]>;
  readonly directoryPathsByRelativePath: ReadonlySet<string>;
  readonly subtreeFileCountsByDirectory: ReadonlyMap<string, number>;
  readonly subtreeDirectoryCountsByDirectory: ReadonlyMap<string, number>;
}

interface ManifestObject extends ConfigurationFileManifestObject {
  readonly descriptorDirectory: string;
}

interface OwnerIndex {
  readonly exactDescriptorByPath: ReadonlyMap<string, ManifestObject>;
  readonly containerByPath: ReadonlyMap<string, ManifestObject>;
  readonly directSidecarDirByPath: ReadonlyMap<string, ManifestObject>;
  readonly rootPath: string;
  readonly rootKey: string;
  readonly rootKeyWithSep: string;
}

const DIRECTORY_READ_CONCURRENCY = 8;

/** Enumerates metadata-owned paths without reading file contents. */
export async function buildConfigurationFileManifest(
  rootPath: string,
  options: {
    readonly identities?: readonly MetadataIdentity[];
    readonly cancellation?: CompareCancellationToken;
    readonly prefetchedDirectoryEntries?: ReadonlyMap<string, readonly PrefetchedDirectoryEntry[]>;
  } = {},
): Promise<ConfigurationFileManifest> {
  throwIfCompareCancelled(options.cancellation);
  const normalizedRootPath = path.normalize(rootPath);
  const internalDiscoveredDirectoryEntries = !options.identities && !options.prefetchedDirectoryEntries
    ? new Map<string, readonly PrefetchedDirectoryEntry[]>()
    : undefined;
  const identities = options.identities ?? await indexMetadataFolder({
    sourceId: 'configuration-file-manifest',
    side: 'left',
    folderPath: normalizedRootPath,
    cancellation: options.cancellation,
    discoveredDirectoryEntries: internalDiscoveredDirectoryEntries,
  });
  const prefetchedDirectoryEntries = options.prefetchedDirectoryEntries ?? internalDiscoveredDirectoryEntries;
  const objects = createManifestObjects(identities);

  const ownerIndex = buildOwnerIndex(normalizedRootPath, objects);
  const relativePathFromRoot = createManifestRelativePathProjector(normalizedRootPath);
  const candidatePaths = new Set(objects.map((object) => object.descriptorPath));
  const candidateDirectories = new Set<string>();
  try {
    await collectMetadataOwnedPaths(
      objects.map((object) => object.containerPath),
      candidatePaths,
      candidateDirectories,
      options.cancellation,
      prefetchedDirectoryEntries,
    );
  } finally {
    internalDiscoveredDirectoryEntries?.clear();
  }
  const objectsByDescriptorPath = indexManifestObjects(objects);
  const ownedEntries = collectOwnedFileEntries(candidatePaths, relativePathFromRoot, ownerIndex, options.cancellation);
  const directoriesByOwnerObjectId = collectOwnedDirectoryEntries(
    candidateDirectories,
    relativePathFromRoot,
    ownerIndex,
    options.cancellation
  );
  const treeIndexes = buildManifestTreeIndexes(ownedEntries.entries, directoriesByOwnerObjectId);
  const lazyMembershipIndexes = createLazyManifestMembershipIndexes(
    ownedEntries.entries,
    directoriesByOwnerObjectId
  );
  throwIfCompareCancelled(options.cancellation);

  return {
    rootPath: normalizedRootPath,
    objects: objects.map(stripInternalObjectFields),
    entries: ownedEntries.entries,
    directoriesByOwnerObjectId,
    objectsByDescriptorPath,
    entriesByOwnerObjectId: ownedEntries.entriesByOwnerObjectId,
    get entriesByRelativePath() {
      return lazyMembershipIndexes.entriesByRelativePath;
    },
    get directoryPathsByRelativePath() {
      return lazyMembershipIndexes.directoryPathsByRelativePath;
    },
    subtreeFileCountsByDirectory: treeIndexes.subtreeFileCountsByDirectory,
    subtreeDirectoryCountsByDirectory: treeIndexes.subtreeDirectoryCountsByDirectory,
  };
}

interface OwnedFileEntries {
  readonly entries: ConfigurationFileManifestEntry[];
  readonly entriesByOwnerObjectId: Map<string, ConfigurationFileManifestEntry[]>;
}

interface ManifestTreeIndexes {
  readonly subtreeFileCountsByDirectory: ReadonlyMap<string, number>;
  readonly subtreeDirectoryCountsByDirectory: ReadonlyMap<string, number>;
}

function createManifestObjects(identities: readonly MetadataIdentity[]): ManifestObject[] {
  return identities.map((identity) => {
    const descriptorPath = path.normalize(identity.filePath);
    const descriptorDirectory = path.dirname(descriptorPath);
    return {
      objectId: metadataObjectId(identity),
      qualifiedName: identity.qualifiedName,
      metadataType: identity.metadataType,
      uuid: identity.uuid,
      descriptorPath,
      containerPath: resolveObjectContainerPath(descriptorPath),
      descriptorDirectory,
    };
  }).sort((left, right) => left.qualifiedName.localeCompare(right.qualifiedName));
}

function indexManifestObjects(objects: readonly ManifestObject[]): Map<string, ConfigurationFileManifestObject> {
  const objectsByDescriptorPath = new Map<string, ConfigurationFileManifestObject>();
  for (const object of objects) {
    objectsByDescriptorPath.set(metadataDescriptorPathKey(object.descriptorPath), stripInternalObjectFields(object));
  }
  return objectsByDescriptorPath;
}

function collectOwnedFileEntries(
  candidatePaths: ReadonlySet<string>,
  relativePathFromRoot: (normalizedTargetPath: string) => string,
  ownerIndex: OwnerIndex,
  cancellation?: CompareCancellationToken
): OwnedFileEntries {
  const entriesByOwnerObjectId = new Map<string, ConfigurationFileManifestEntry[]>();
  const entries: ConfigurationFileManifestEntry[] = [];
  for (const filePath of [...candidatePaths].sort((left, right) => left.localeCompare(right))) {
    throwIfCompareCancelled(cancellation);
    const owner = findOwner(filePath, ownerIndex);
    if (!owner) {continue;}
    const isDescriptor = samePath(filePath, owner.descriptorPath);
    const entry: ConfigurationFileManifestEntry = {
      filePath,
      relativePath: relativePathFromRoot(filePath),
      ownerObjectId: owner.objectId,
      isDescriptor,
      artifactKindHint: artifactKindHint(filePath, isDescriptor),
    };
    entries.push(entry);
    const ownedEntries = entriesByOwnerObjectId.get(owner.objectId) ?? [];
    ownedEntries.push(entry);
    entriesByOwnerObjectId.set(owner.objectId, ownedEntries);
  }
  for (const ownedEntries of entriesByOwnerObjectId.values()) {
    ownedEntries.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  }
  return { entries, entriesByOwnerObjectId };
}

function collectOwnedDirectoryEntries(
  candidateDirectories: ReadonlySet<string>,
  relativePathFromRoot: (normalizedTargetPath: string) => string,
  ownerIndex: OwnerIndex,
  cancellation?: CompareCancellationToken
): Map<string, ConfigurationFileManifestDirectory[]> {
  const directoriesByOwnerObjectId = new Map<string, ConfigurationFileManifestDirectory[]>();
  for (const filePath of [...candidateDirectories].sort((left, right) => left.localeCompare(right))) {
    throwIfCompareCancelled(cancellation);
    const owner = findDirectoryOwner(filePath, ownerIndex);
    if (!owner) {continue;}
    const directory: ConfigurationFileManifestDirectory = {
      filePath,
      relativePath: relativePathFromRoot(filePath),
      ownerObjectId: owner.objectId,
    };
    const ownedDirectories = directoriesByOwnerObjectId.get(owner.objectId) ?? [];
    ownedDirectories.push(directory);
    directoriesByOwnerObjectId.set(owner.objectId, ownedDirectories);
  }
  for (const ownedDirectories of directoriesByOwnerObjectId.values()) {
    ownedDirectories.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  }
  return directoriesByOwnerObjectId;
}

function buildManifestTreeIndexes(
  entries: readonly ConfigurationFileManifestEntry[],
  directoriesByOwnerObjectId: ReadonlyMap<string, readonly ConfigurationFileManifestDirectory[]>
): ManifestTreeIndexes {
  const allDirectories = [...directoriesByOwnerObjectId.values()].flat();
  const subtreePathCountViews = buildSubtreePathCountViews(entries, allDirectories);
  return {
    subtreeFileCountsByDirectory: subtreePathCountViews.subtreeFileCountsByDirectory,
    subtreeDirectoryCountsByDirectory: subtreePathCountViews.subtreeDirectoryCountsByDirectory,
  };
}

export function metadataObjectId(identity: Pick<MetadataIdentity, 'uuid' | 'qualifiedName'>): string {
  return identity.uuid ? `uuid:${identity.uuid}` : `name:${identity.qualifiedName}`;
}

function stripInternalObjectFields(object: ManifestObject): ConfigurationFileManifestObject {
  return {
    objectId: object.objectId,
    qualifiedName: object.qualifiedName,
    metadataType: object.metadataType,
    ...(object.uuid ? { uuid: object.uuid } : {}),
    descriptorPath: object.descriptorPath,
    containerPath: object.containerPath,
  };
}

async function collectMetadataOwnedPaths(
  initialDirectories: readonly string[],
  files: Set<string>,
  directories: Set<string>,
  cancellation?: CompareCancellationToken,
  prefetchedDirectoryEntries?: ReadonlyMap<string, readonly PrefetchedDirectoryEntry[]>,
): Promise<void> {
  const queue: string[] = [];
  const visitedDirectories = new Set<string>();
  const initialDirectoryKeys = new Set(initialDirectories.map((directoryPath) => normalizeDirectoryCacheKey(directoryPath)));
  const parentEntryNamesByDirKey = new Map<string, Set<string>>();
  const waitingWorkers = new Set<() => void>();
  let nextDirectory = 0;
  let outstandingDirectories = 0;
  let failed = false;
  let failure: unknown;

  const signalWorkers = (): void => {
    for (const wake of waitingWorkers) {wake();}
    waitingWorkers.clear();
  };
  const enqueueDirectory = (canonicalDirectoryPath: string): void => {
    const key = normalizeDirectoryCacheKey(canonicalDirectoryPath);
    if (visitedDirectories.has(key)) {return;}
    visitedDirectories.add(key);
    queue.push(canonicalDirectoryPath);
    outstandingDirectories += 1;
    signalWorkers();
  };
  const setFailure = (error: unknown): void => {
    if (!failed) {
      failure = error;
      failed = true;
    }
    signalWorkers();
  };

  for (const directoryPath of initialDirectories) {enqueueDirectory(directoryPath);}

  const worker = async (): Promise<void> => {
    while (!failed) {
      try {
        throwIfCompareCancelled(cancellation);
      } catch (error) {
        setFailure(error);
        return;
      }

      const directoryPath = queue[nextDirectory];
      if (!directoryPath) {
        if (outstandingDirectories === 0) {return;}
        await new Promise<void>((resolve) => waitingWorkers.add(resolve));
        continue;
      }
      nextDirectory += 1;
      try {
        const directoryKey = normalizeDirectoryCacheKey(directoryPath);
        const prefetchedEntries = prefetchedDirectoryEntries?.get(directoryKey);
        if (prefetchedEntries) {
          throwIfCompareCancelled(cancellation);
          if (failed) {continue;}
          directories.add(directoryPath);
          for (const entry of prefetchedEntries) {
            throwIfCompareCancelled(cancellation);
            const entryPath = appendCanonicalDirectoryEntryPath(directoryPath, entry.name);
            if (entry.isDirectory) {
              enqueueDirectory(entryPath);
            } else if (entry.isFile) {
              files.add(entryPath);
            }
          }
          continue;
        }
        if (
          prefetchedDirectoryEntries
          && initialDirectoryKeys.has(directoryKey)
          && isKnownMissingFromPrefetchedParent(directoryPath, prefetchedDirectoryEntries, parentEntryNamesByDirKey)
        ) {
          continue;
        }
        const entries = await fs.readdir(directoryPath, { withFileTypes: true });
        throwIfCompareCancelled(cancellation);
        if (failed) {continue;}
        directories.add(directoryPath);
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
          throwIfCompareCancelled(cancellation);
          const entryPath = appendCanonicalDirectoryEntryPath(directoryPath, entry.name);
          if (entry.isDirectory()) {
            enqueueDirectory(entryPath);
          } else if (entry.isFile()) {
            files.add(entryPath);
          }
        }
      } catch (error) {
        try {
          throwIfCompareCancelled(cancellation);
        } catch (cancelled) {
          setFailure(cancelled);
        }
        const missingInitialContainer = isNotFoundError(error)
          && initialDirectoryKeys.has(normalizeDirectoryCacheKey(directoryPath));
        if (!failed && !missingInitialContainer) {setFailure(error);}
      } finally {
        outstandingDirectories -= 1;
        signalWorkers();
      }
    }
  };

  await Promise.all(Array.from({ length: initialDirectories.length > 0 ? DIRECTORY_READ_CONCURRENCY : 0 }, () => worker()));
  if (failed) {throw failure;}
  throwIfCompareCancelled(cancellation);
}

function normalizeEntryName(name: string): string {
  return process.platform === 'win32' ? name.toLowerCase() : name;
}

function isKnownMissingFromPrefetchedParent(
  directoryPath: string,
  prefetchedDirectoryEntries: ReadonlyMap<string, readonly PrefetchedDirectoryEntry[]>,
  parentEntryNamesByDirKey: Map<string, Set<string>>,
): boolean {
  const parentPath = path.dirname(directoryPath);
  if (parentPath === directoryPath) {return false;}
  const parentKey = normalizeDirectoryCacheKey(parentPath);
  const parentEntries = prefetchedDirectoryEntries.get(parentKey);
  if (!parentEntries) {return false;}
  let entryNames = parentEntryNamesByDirKey.get(parentKey);
  if (!entryNames) {
    entryNames = new Set(parentEntries.map((entry) => normalizeEntryName(entry.name)));
    parentEntryNamesByDirKey.set(parentKey, entryNames);
  }
  return !entryNames.has(normalizeEntryName(path.basename(directoryPath)));
}

function buildOwnerIndex(rootPath: string, objects: readonly ManifestObject[]): OwnerIndex {
  const exactDescriptorByPath = new Map<string, ManifestObject>();
  const containerByPath = new Map<string, ManifestObject>();
  const directSidecarDirByPath = new Map<string, ManifestObject>();
  for (const object of objects) {
    exactDescriptorByPath.set(normalizeKey(object.descriptorPath), object);
    containerByPath.set(normalizeKey(object.containerPath), object);
    if (samePath(object.containerPath, object.descriptorDirectory)) {
      directSidecarDirByPath.set(normalizeKey(object.descriptorDirectory), object);
    }
  }
  const normalizedRoot = path.normalize(rootPath);
  const rootKey = normalizeKey(normalizedRoot);
  const rootKeyWithSep = rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep;
  return { exactDescriptorByPath, containerByPath, directSidecarDirByPath, rootPath: normalizedRoot, rootKey, rootKeyWithSep };
}

function parentKeyOf(key: string): string | undefined {
  const sep = key.lastIndexOf(path.sep);
  if (sep < 0) {return undefined;}
  if (sep === 0) {return path.sep;}
  if (process.platform === 'win32' && sep === 2 && key.charCodeAt(1) === 58) {
    return key.slice(0, 3);
  }
  return key.slice(0, sep);
}

function findOwner(filePath: string, index: OwnerIndex): ManifestObject | undefined {
  const fileKey = normalizeKey(filePath);
  const exact = index.exactDescriptorByPath.get(fileKey);
  if (exact) {return exact;}
  let cursorKey = parentKeyOf(fileKey);
  if (!cursorKey) {return undefined;}
  const sidecar = index.directSidecarDirByPath.get(cursorKey);
  if (sidecar) {return sidecar;}
  while (cursorKey === index.rootKey || cursorKey.startsWith(index.rootKeyWithSep)) {
    const owner = index.containerByPath.get(cursorKey);
    if (owner) {return owner;}
    const parent = parentKeyOf(cursorKey);
    if (!parent || parent === cursorKey) {break;}
    cursorKey = parent;
  }
  return undefined;
}

function findDirectoryOwner(directoryPath: string, index: OwnerIndex): ManifestObject | undefined {
  const dirKey = normalizeKey(directoryPath);
  const exactContainer = index.containerByPath.get(dirKey);
  if (exactContainer) {return exactContainer;}
  const sidecar = index.directSidecarDirByPath.get(dirKey);
  if (sidecar) {return sidecar;}
  let cursorKey = parentKeyOf(dirKey);
  while (cursorKey && (cursorKey === index.rootKey || cursorKey.startsWith(index.rootKeyWithSep))) {
    const owner = index.containerByPath.get(cursorKey);
    if (owner) {return owner;}
    const parent = parentKeyOf(cursorKey);
    if (!parent || parent === cursorKey) {break;}
    cursorKey = parent;
  }
  return undefined;
}

function resolveObjectContainerPath(descriptorPath: string): string {
  const descriptorDirectory = path.dirname(descriptorPath);
  const descriptorBaseName = path.basename(descriptorPath, path.extname(descriptorPath));
  if (path.basename(descriptorDirectory).toLowerCase() === descriptorBaseName.toLowerCase()) {
    return path.normalize(descriptorDirectory);
  }
  return path.normalize(path.join(descriptorDirectory, descriptorBaseName));
}

function artifactKindHint(filePath: string, isDescriptor: boolean): ConfigurationArtifactKindHint {
  if (isDescriptor) {return 'metadataXml';}
  if (path.extname(filePath).toLowerCase() === '.bsl') {return 'bslModule';}
  const basename = path.basename(filePath).toLowerCase();
  if (basename === 'form.xml') {return 'formXml';}
  if (basename === 'predefined.xml') {return 'predefinedXml';}
  if (basename === 'rights.xml' || basename === 'template.xml' || basename === 'package.bin' || basename === 'package.xdto') {return 'rootProbeRequired';}
  return 'binaryOrOpaqueFile';
}

function samePath(left: string, right: string): boolean {
  return normalizeKey(left) === normalizeKey(right);
}

function normalizeKey(filePath: string): string {
  return path.normalize(filePath).toLowerCase();
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}
