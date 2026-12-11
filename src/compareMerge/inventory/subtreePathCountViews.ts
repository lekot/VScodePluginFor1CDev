import { metadataManifestRelativePathKey } from '../metadataObjectLookup';

interface RelativePathSource {
  readonly relativePath: string;
}

interface DirectoryPathStore {
  readonly directoryIdByParentAndSegment: Map<string, number>;
  readonly edgeKeyByDirectoryId: string[];
  readonly parentDirectoryIdById: number[];
}

export interface SubtreePathCountViews {
  readonly subtreeFileCountsByDirectory: ReadonlyMap<string, number>;
  readonly subtreeDirectoryCountsByDirectory: ReadonlyMap<string, number>;
}

/** Builds both subtree count maps over one shared parent and segment index. */
export function buildSubtreePathCountViews(
  entries: readonly RelativePathSource[],
  directories: readonly RelativePathSource[],
): SubtreePathCountViews {
  const store: DirectoryPathStore = {
    directoryIdByParentAndSegment: new Map<string, number>(),
    edgeKeyByDirectoryId: [''],
    parentDirectoryIdById: [-1],
  };
  const fileCountsByDirectoryId = [0];
  const directoryCountsByDirectoryId = [0];
  const fileDirectoryOrder: number[] = [];
  const directoryOrder: number[] = [];
  const segmentCodeUnits: number[] = [];

  for (const entry of entries) {
    let directoryId = internDirectoryPath(entry.relativePath, false);
    while (directoryId > 0) {
      if (fileCountsByDirectoryId[directoryId] === 0) {
        fileDirectoryOrder.push(directoryId);
      }
      fileCountsByDirectoryId[directoryId] = fileCountsByDirectoryId[directoryId]! + 1;
      directoryId = store.parentDirectoryIdById[directoryId]!;
    }
  }

  for (const directory of directories) {
    let directoryId = internDirectoryPath(directory.relativePath, true);
    while (directoryId > 0) {
      if (directoryCountsByDirectoryId[directoryId] === 0) {
        directoryOrder.push(directoryId);
      }
      directoryCountsByDirectoryId[directoryId] = directoryCountsByDirectoryId[directoryId]! + 1;
      directoryId = store.parentDirectoryIdById[directoryId]!;
    }
  }

  function internDirectoryPath(relativePath: string, includeLastSegment: boolean): number {
    const normalized = metadataManifestRelativePathKey(relativePath);
    let lastSegmentStart = -1;
    for (let offset = 0; offset < normalized.length;) {
      while (offset < normalized.length && normalized.charCodeAt(offset) === 47) {
        offset += 1;
      }
      if (offset >= normalized.length) {break;}
      lastSegmentStart = offset;
      while (offset < normalized.length && normalized.charCodeAt(offset) !== 47) {
        offset += 1;
      }
    }

    const endExclusive = includeLastSegment || lastSegmentStart < 0
      ? normalized.length
      : lastSegmentStart;
    let parentDirectoryId = 0;
    for (let offset = 0; offset < endExclusive;) {
      while (offset < endExclusive && normalized.charCodeAt(offset) === 47) {
        offset += 1;
      }
      if (offset >= endExclusive) {break;}

      const segmentStart = offset;
      while (offset < endExclusive && normalized.charCodeAt(offset) !== 47) {
        offset += 1;
      }
      const edgeKey = createEdgeKey(parentDirectoryId, normalized.slice(segmentStart, offset));
      let directoryId = store.directoryIdByParentAndSegment.get(edgeKey);
      if (directoryId === undefined) {
        directoryId = store.edgeKeyByDirectoryId.length;
        const storedEdgeKey = createEdgeKey(parentDirectoryId, copySegment(normalized, segmentStart, offset));
        store.edgeKeyByDirectoryId.push(storedEdgeKey);
        store.parentDirectoryIdById.push(parentDirectoryId);
        fileCountsByDirectoryId.push(0);
        directoryCountsByDirectoryId.push(0);
        store.directoryIdByParentAndSegment.set(storedEdgeKey, directoryId);
      }
      parentDirectoryId = directoryId;
    }
    return parentDirectoryId;
  }

  function copySegment(value: string, start: number, end: number): string {
    let copy = '';
    const chunkSize = 2048;
    for (let offset = start; offset < end; offset += chunkSize) {
      const length = Math.min(chunkSize, end - offset);
      segmentCodeUnits.length = length;
      for (let index = 0; index < length; index += 1) {
        segmentCodeUnits[index] = value.charCodeAt(offset + index);
      }
      copy += String.fromCharCode(...segmentCodeUnits);
    }
    return copy;
  }

  return {
    subtreeFileCountsByDirectory: new SubtreePathCountMapView(
      store,
      fileCountsByDirectoryId,
      fileDirectoryOrder,
    ),
    subtreeDirectoryCountsByDirectory: new SubtreePathCountMapView(
      store,
      directoryCountsByDirectoryId,
      directoryOrder,
    ),
  };
}

class SubtreePathCountMapView implements ReadonlyMap<string, number> {
  readonly #store: DirectoryPathStore;
  readonly #countsByDirectoryId: readonly number[];
  readonly #iterationOrder: readonly number[];

  constructor(
    store: DirectoryPathStore,
    countsByDirectoryId: readonly number[],
    iterationOrder: readonly number[],
  ) {
    this.#store = store;
    this.#countsByDirectoryId = countsByDirectoryId;
    this.#iterationOrder = iterationOrder;
  }

  get size(): number {
    return this.#iterationOrder.length;
  }

  get(key: string): number | undefined {
    const directoryId = this.#resolveDirectoryId(key);
    if (directoryId === undefined) {return undefined;}
    const count = this.#countsByDirectoryId[directoryId];
    return count === 0 ? undefined : count;
  }

  has(key: string): boolean {
    const directoryId = this.#resolveDirectoryId(key);
    return directoryId !== undefined && this.#countsByDirectoryId[directoryId]! > 0;
  }

  *entries(): IterableIterator<[string, number]> {
    for (const directoryId of this.#iterationOrder) {
      yield [this.#keyForDirectoryId(directoryId), this.#countsByDirectoryId[directoryId]!];
    }
  }

  *keys(): IterableIterator<string> {
    for (const directoryId of this.#iterationOrder) {
      yield this.#keyForDirectoryId(directoryId);
    }
  }

  *values(): IterableIterator<number> {
    for (const directoryId of this.#iterationOrder) {
      yield this.#countsByDirectoryId[directoryId]!;
    }
  }

  forEach(
    callbackfn: (value: number, key: string, map: ReadonlyMap<string, number>) => void,
    thisArg?: unknown,
  ): void {
    for (const directoryId of this.#iterationOrder) {
      callbackfn.call(thisArg, this.#countsByDirectoryId[directoryId]!, this.#keyForDirectoryId(directoryId), this);
    }
  }

  [Symbol.iterator](): IterableIterator<[string, number]> {
    return this.entries();
  }

  get [Symbol.toStringTag](): string {
    return 'Map';
  }

  #resolveDirectoryId(key: string): number | undefined {
    if (typeof key !== 'string' || key.length === 0) {return undefined;}

    let parentDirectoryId = 0;
    let segmentStart = 0;
    for (let offset = 0; offset <= key.length; offset += 1) {
      if (offset < key.length && key.charCodeAt(offset) !== 47) {continue;}
      if (offset === segmentStart) {return undefined;}

      const edgeKey = createEdgeKey(parentDirectoryId, key.slice(segmentStart, offset));
      const directoryId = this.#store.directoryIdByParentAndSegment.get(edgeKey);
      if (directoryId === undefined) {return undefined;}
      parentDirectoryId = directoryId;
      segmentStart = offset + 1;
    }
    return parentDirectoryId;
  }

  #keyForDirectoryId(directoryId: number): string {
    const segments: string[] = [];
    while (directoryId > 0) {
      const edgeKey = this.#store.edgeKeyByDirectoryId[directoryId]!;
      const separator = edgeKey.indexOf('\0');
      segments.push(edgeKey.slice(separator + 1));
      directoryId = this.#store.parentDirectoryIdById[directoryId]!;
    }
    segments.reverse();
    return segments.join('/');
  }
}

function createEdgeKey(parentDirectoryId: number, segment: string): string {
  return `${parentDirectoryId}\0${segment}`;
}
