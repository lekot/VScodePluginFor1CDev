import { metadataManifestRelativePathKey } from '../metadataObjectLookup';

interface RelativePathSource {
  readonly relativePath: string;
}

export interface LazyManifestMembershipIndexes<Entry extends RelativePathSource> {
  readonly entriesByRelativePath: ReadonlyMap<string, readonly Entry[]>;
  readonly directoryPathsByRelativePath: ReadonlySet<string>;
}

/** Creates independent native membership indexes on first access to each property. */
export function createLazyManifestMembershipIndexes<
  Entry extends RelativePathSource,
  Directory extends RelativePathSource,
>(
  entries: readonly Entry[],
  directoriesByOwnerObjectId: ReadonlyMap<string, readonly Directory[]>,
): LazyManifestMembershipIndexes<Entry> {
  let entriesByRelativePath: Map<string, Entry[]> | undefined;
  let directoryPathsByRelativePath: Set<string> | undefined;

  return {
    get entriesByRelativePath(): ReadonlyMap<string, readonly Entry[]> {
      if (!entriesByRelativePath) {
        const index = new Map<string, Entry[]>();
        for (const entry of entries) {
          const key = metadataManifestRelativePathKey(entry.relativePath);
          const matches = index.get(key) ?? [];
          matches.push(entry);
          index.set(key, matches);
        }
        entriesByRelativePath = index;
      }
      return entriesByRelativePath;
    },
    get directoryPathsByRelativePath(): ReadonlySet<string> {
      if (!directoryPathsByRelativePath) {
        const index = new Set<string>();
        for (const directories of directoriesByOwnerObjectId.values()) {
          for (const directory of directories) {
            index.add(metadataManifestRelativePathKey(directory.relativePath));
          }
        }
        directoryPathsByRelativePath = index;
      }
      return directoryPathsByRelativePath;
    },
  };
}
