import { createHash } from 'crypto';
import * as path from 'path';
import { fileURLToPath } from 'url';

import type { AdapterCompareInput, ArtifactUnit, ConfigurationInventory, MetadataObjectUnit, XmlPatchPayload } from '../mergeAdapter';
import type { SemanticXmlKind } from './semanticXmlValidator';
import { normalizeXmlNameFast } from '../../xml/xmlFastNormalize';

const registeredKeysCache = new WeakMap<readonly string[], { length: number; keys: ReadonlySet<string> }>();
const inventoryObjectsByKeyCache = new WeakMap<ConfigurationInventory, { length: number; map: ReadonlyMap<string, readonly MetadataObjectUnit[]> }>();

export function getNormalizedMetadataReferenceSet(availableMetadataReferences: readonly string[]): ReadonlySet<string> {
  const cached = registeredKeysCache.get(availableMetadataReferences);
  if (cached && cached.length === availableMetadataReferences.length) {
    return cached.keys;
  }
  const keys = new Set<string>();
  for (const name of availableMetadataReferences) {
    keys.add(normalizeRefKey(name));
  }
  registeredKeysCache.set(availableMetadataReferences, { length: availableMetadataReferences.length, keys });
  return keys;
}

function getInventoryObjectsByKey(inventory: ConfigurationInventory): ReadonlyMap<string, readonly MetadataObjectUnit[]> {
  const cached = inventoryObjectsByKeyCache.get(inventory);
  if (cached && cached.length === inventory.objects.length) {
    return cached.map;
  }
  const map = new Map<string, MetadataObjectUnit[]>();
  for (const object of inventory.objects) {
    const key = normalizeRefKey(object.qualifiedName);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(object);
  }
  inventoryObjectsByKeyCache.set(inventory, { length: inventory.objects.length, map });
  return map;
}

function normalizeRefKey(value: string): string {
  return normalizeXmlNameFast(value);
}

export function buildXmlSourceWitnesses(
  input: AdapterCompareInput,
  paths: { left?: string; right?: string },
  kind: SemanticXmlKind,
  referencedMetadataNames: readonly string[] = []
): {
  sourceWitnesses: NonNullable<XmlPatchPayload['sourceWitnesses']>;
  semanticContext: XmlPatchPayload['semanticContext'];
} {
  const witnesses = new Map<string, NonNullable<XmlPatchPayload['sourceWitnesses']>[number]>();
  const add = (witness: NonNullable<XmlPatchPayload['sourceWitnesses']>[number] | undefined) => {
    if (witness) {
      witnesses.set(witness.sourceId + '\u0000' + witness.relativePath, witness);
    }
  };
  add(snapshotWitness(input, 'right', paths.right, input.snapshots.right));
  add(snapshotWitness(input, 'left', paths.left, input.snapshots.left));
  for (const witness of input.semanticContextWitnesses ?? []) {
    add(witness);
  }

  const referenced = new Set(referencedMetadataNames.map(normalizeRefKey));
  for (const dependency of input.semanticMetadataReferenceWitnesses ?? []) {
    const key = normalizeRefKey(dependency.qualifiedName);
    if (referenced.has(key)) {
      add(dependency.witness);
    }
  }
  if (referenced.size > 0 && (kind === 'metadataXml' || kind === 'formXml' || kind === 'roleRightsXml')) {
    const availableMetadataReferences = input.semanticValidationContext?.availableMetadataReferences;
    if (availableMetadataReferences && availableMetadataReferences.length > 0) {
      const registered = getNormalizedMetadataReferenceSet(availableMetadataReferences);
      const objectsByKey = getInventoryObjectsByKey(input.leftInventory);
      for (const referenceKey of referenced) {
        if (!registered.has(referenceKey)) {
          continue;
        }
        const objects = objectsByKey.get(referenceKey);
        if (!objects) {
          continue;
        }
        for (const object of objects) {
          const artifact = (input.leftInventory.artifactsByObjectId.get(object.objectId) ?? [])
            .find((candidate) => candidate.kind === 'metadataXml' && samePath(candidate.filePath, object.descriptorPath));
          const witness = artifact ? artifactWitness(input, artifact) : undefined;
          add(witness);
        }
      }
    }
  }

  return {
    sourceWitnesses: [...witnesses.values()],
    semanticContext: input.semanticValidationContext,
  };
}

function snapshotWitness(
  input: AdapterCompareInput,
  side: 'left' | 'right',
  filePath: string | undefined,
  content: string
): NonNullable<XmlPatchPayload['sourceWitnesses']>[number] | undefined {
  if (!filePath) {
    return undefined;
  }
  const inventory = side === 'left' ? input.leftInventory : input.rightInventory;
  const relativePath = canonicalRelativePath(inventory.rootPath, filePath);
  return relativePath ? {
    sourceId: sourceId(input, side),
    relativePath,
    expectedHash: rawTextHash(content),
    kind: 'file',
  } : undefined;
}

function artifactWitness(
  input: AdapterCompareInput,
  artifact: ArtifactUnit
): NonNullable<XmlPatchPayload['sourceWitnesses']>[number] | undefined {
  const relativePath = canonicalRelativePath(input.leftInventory.rootPath, artifact.filePath);
  if (!relativePath) {
    return undefined;
  }
  const expectedHash = artifact.contentHash.startsWith('sha256:')
    ? artifact.contentHash.slice('sha256:'.length)
    : artifact.contentHash;
  return /^[\da-f]{64}$/u.test(expectedHash)
    ? { sourceId: sourceId(input, 'left'), relativePath, expectedHash, kind: 'file' }
    : undefined;
}

function canonicalRelativePath(rootPath: string, filePath: string): string | undefined {
  const relativePath = path.relative(localFilePath(rootPath), localFilePath(filePath)).replace(/\\/g, '/');
  return !relativePath || relativePath === '.' || relativePath === '..' ||
    relativePath.startsWith('../') || path.isAbsolute(relativePath)
    ? undefined
    : relativePath;
}

function sourceId(input: AdapterCompareInput, side: 'left' | 'right'): string {
  return input.session.state.sources.find((source) => source.side === side)?.sourceId ??
    (side === 'left' ? 'left-source' : 'right-source');
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => path.resolve(localFilePath(value)).replace(/\\/g, '/');
  const normalizedLeft = normalize(left);
  const normalizedRight = normalize(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLocaleLowerCase('en-US') === normalizedRight.toLocaleLowerCase('en-US')
    : normalizedLeft === normalizedRight;
}

function localFilePath(value: string): string {
  return value.startsWith('file:') ? fileURLToPath(value) : value;
}

function rawTextHash(value: string): string {
  return createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
}
