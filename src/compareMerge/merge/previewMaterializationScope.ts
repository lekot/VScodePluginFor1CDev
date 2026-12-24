import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';
import * as path from 'path';

import type { BslModuleIndexEntry } from '../bsl/bslModuleIndexer';
import type { splitSourceLines } from '../bsl/bslRoutineLogicalScanner';
import type { BslRoutineSpanIndex } from '../linkedDesignerRoutineSpan';
import type { XmlPatchPayload } from '../xml/xmlPatch';

export interface CachedXmlSnapshot {
  readonly text: string;
  readonly hash: string;
}

export interface CachedBslTargetSnapshot {
  readonly source: string;
  readonly hash: string;
  readonly indexed: BslModuleIndexEntry;
  readonly lines: ReturnType<typeof splitSourceLines>;
  readonly eol: string;
  spanIndex?: BslRoutineSpanIndex;
}

export interface PreviewMaterializationCache {
  readonly xmlSnapshots: Map<string, Promise<CachedXmlSnapshot>>;
  readonly bslTargets: Map<string, Promise<CachedBslTargetSnapshot>>;
}

const previewMaterializationStorage = new AsyncLocalStorage<PreviewMaterializationCache>();

export function normalizeScopePathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function runWithPreviewMaterializationCache<T>(fn: () => Promise<T>): Promise<T> {
  const cache: PreviewMaterializationCache = {
    xmlSnapshots: new Map(),
    bslTargets: new Map(),
  };
  return previewMaterializationStorage.run(cache, fn);
}

export function getPreviewMaterializationCache(): PreviewMaterializationCache | undefined {
  return previewMaterializationStorage.getStore();
}

export function hashXmlPatchDescriptor(patch: XmlPatchPayload): string {
  return createHash('sha256')
    .update(JSON.stringify([
      patch.expectedOldHash,
      patch.kind,
      patch.target.filePath,
      patch.target.pointer,
      patch.replacementXml ?? null,
      patch.destinationParent?.filePath ?? null,
      patch.destinationParent?.pointer ?? null,
      patch.insertBefore?.filePath ?? null,
      patch.insertBefore?.pointer ?? null,
      patch.insertPosition ?? null,
      patch.insertOrder ?? null,
      patch.orderScope ?? null,
      patch.createDestinationChildItems ?? null,
      patch.createDestinationChildObjects ?? null,
      patch.createDestinationEvents ?? null,
      patch.semanticKind ?? null,
    ]))
    .digest('hex');
}
