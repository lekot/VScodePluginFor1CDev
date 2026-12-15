import type { ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';

export type ExtensionBslBaseOwnerLookupResult =
  | { readonly state: 'found'; readonly owner: ExtensionIndexedObject }
  | { readonly state: 'ambiguous' }
  | { readonly state: 'missing' };

export interface ExtensionBslBaseOwnerLookupContext {
  lookup(root: ExtensionMetadataIndex | undefined, type: string, uuid: string | undefined): ExtensionBslBaseOwnerLookupResult;
}

const AMBIGUOUS = Symbol('ambiguous-base-owner');
type IndexedBaseOwner = ExtensionIndexedObject | typeof AMBIGUOUS;

/** Holds lazy owner indexes for one semantic compare only. */
export function createExtensionBslBaseOwnerLookupContext(): ExtensionBslBaseOwnerLookupContext {
  const indexes = new WeakMap<ExtensionMetadataIndex, ReadonlyMap<string, IndexedBaseOwner>>();
  return {
    lookup(root, type, uuid) {
      if (!root || root.rootKind !== 'cf' || !uuid) {return { state: 'missing' };}
      let index = indexes.get(root);
      if (!index) {
        const built = new Map<string, IndexedBaseOwner>();
        for (const object of root.objects) {
          const identity = object.identity;
          if (!object.valid || !identity || identity.ownership !== 'own'
            || identity.type !== object.metadataType) {continue;}
          const key = baseOwnerKey(identity.type, identity.uuid);
          const existing = built.get(key);
          built.set(key, existing === undefined ? object : AMBIGUOUS);
        }
        index = built;
        indexes.set(root, index);
      }
      const match = index.get(baseOwnerKey(type, uuid));
      if (!match) {return { state: 'missing' };}
      return match === AMBIGUOUS ? { state: 'ambiguous' } : { state: 'found', owner: match };
    },
  };
}

function baseOwnerKey(type: string, uuid: string): string {
  return `${type}\0${uuid.toLowerCase()}`;
}
