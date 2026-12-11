import { createExtensionAdoptedUuidSnapshot } from './adoptedDesignerUuidContext';
import type { ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionAdoptedUuidSnapshot } from './adoptedDesignerUuidContext';

export type ExtensionAdoptedUuidSnapshotProvider = () => Promise<ExtensionAdoptedUuidSnapshot>;

export function createExtensionAdoptedUuidSnapshotProvider(input: {
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
}): ExtensionAdoptedUuidSnapshotProvider {
  let snapshotPromise: Promise<ExtensionAdoptedUuidSnapshot> | undefined;
  return () => {
    if (!snapshotPromise) {
      snapshotPromise = createExtensionAdoptedUuidSnapshot(input);
    }
    return snapshotPromise;
  };
}
