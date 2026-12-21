import * as path from 'path';

import type { CustomMetadataPair, MetadataIdentity, MatchResult } from './domain/compareContracts';
import { awaitAllSettled } from './compareBuildPipeline';
import { throwIfCompareCancelled, type CompareCancellationToken } from './compareCancellation';
import { indexMetadataFolder, type PrefetchedDirectoryEntry } from './metadata/metadataIndexer';
import { matchMetadataIdentities } from './metadata/metadataMatcher';

/** Builds the complete two-sided metadata manifest used by configuration comparison. */
export async function discoverConfigurationCompareManifest(input: {
  left: { sourceId: string; rootPath: string; allowMissingRoot?: boolean };
  right: { sourceId: string; rootPath: string; allowMissingRoot?: boolean };
  metadataReadConcurrency: number;
  directoryReadConcurrency: number;
  cancellation?: CompareCancellationToken;
  leftDescriptorRawHashes?: Map<string, string>;
  rightDescriptorRawHashes?: Map<string, string>;
  leftDiscoveredDirectoryEntries?: Map<string, readonly PrefetchedDirectoryEntry[]>;
  rightDiscoveredDirectoryEntries?: Map<string, readonly PrefetchedDirectoryEntry[]>;
  customPairs?: readonly CustomMetadataPair[];
}): Promise<{
  leftMetadata: MetadataIdentity[];
  rightMetadata: MetadataIdentity[];
  metadata: MatchResult;
  cfeMarkerSeen: boolean;
}> {
  throwIfCompareCancelled(input.cancellation);
  let cfeMarkerSeen = false;
  const onCfeMarkerDetected = (): void => {
    cfeMarkerSeen = true;
  };
  const [leftMetadata, rightMetadata] = await awaitAllSettled([
    indexManifestSide({
      sourceId: input.left.sourceId,
      side: 'left',
      folderPath: input.left.rootPath,
      allowMissingRoot: input.left.allowMissingRoot,
      cancellation: input.cancellation,
      concurrency: input.metadataReadConcurrency,
      directoryConcurrency: input.directoryReadConcurrency,
      descriptorRawHashes: input.leftDescriptorRawHashes,
      discoveredDirectoryEntries: input.leftDiscoveredDirectoryEntries,
      onCfeMarkerDetected,
    }),
    indexManifestSide({
      sourceId: input.right.sourceId,
      side: 'right',
      folderPath: input.right.rootPath,
      allowMissingRoot: input.right.allowMissingRoot,
      cancellation: input.cancellation,
      concurrency: input.metadataReadConcurrency,
      directoryConcurrency: input.directoryReadConcurrency,
      descriptorRawHashes: input.rightDescriptorRawHashes,
      discoveredDirectoryEntries: input.rightDiscoveredDirectoryEntries,
      onCfeMarkerDetected,
    }),
  ]);
  throwIfCompareCancelled(input.cancellation);
  const metadata = matchMetadataIdentities({ left: leftMetadata, right: rightMetadata, customPairs: input.customPairs });
  throwIfCompareCancelled(input.cancellation);
  return { leftMetadata, rightMetadata, metadata, cfeMarkerSeen };
}

async function indexManifestSide(input: {
  sourceId: string;
  side: 'left' | 'right';
  folderPath: string;
  allowMissingRoot?: boolean;
  cancellation?: CompareCancellationToken;
  concurrency: number;
  directoryConcurrency: number;
  descriptorRawHashes?: Map<string, string>;
  discoveredDirectoryEntries?: Map<string, readonly PrefetchedDirectoryEntry[]>;
  onCfeMarkerDetected?: () => void;
}): Promise<MetadataIdentity[]> {
  try {
    return await indexMetadataFolder({
      sourceId: input.sourceId,
      side: input.side,
      folderPath: input.folderPath,
      cancellation: input.cancellation,
      concurrency: input.concurrency,
      directoryConcurrency: input.directoryConcurrency,
      descriptorRawHashes: input.descriptorRawHashes,
      discoveredDirectoryEntries: input.discoveredDirectoryEntries,
      onCfeMarkerDetected: input.onCfeMarkerDetected,
    });
  } catch (error) {
    const fileError = error as NodeJS.ErrnoException | undefined;
    if (input.allowMissingRoot
      && fileError?.code === 'ENOENT'
      && typeof fileError.path === 'string'
      && path.resolve(fileError.path) === path.resolve(input.folderPath)) {
      throwIfCompareCancelled(input.cancellation);
      return [];
    }
    throw error;
  }
}
