import * as path from 'path';

import { assertNoSymlinkSegments, assertPathWithinRoot } from '../services/configurationSession/pathBoundary';
import { normalizeReferenceValue, namespaceUriForName } from './adapters/semanticXml/semanticXmlIdentity';
import type { ConfigurationInventory } from './adapters/mergeAdapter';
import { captureMergePath } from './merge/mergeSnapshot';
import type {
  ConfigurationRootMetadataSelectionAction,
  ConfigurationRootReferenceCatalog,
  ConfigurationRootReferenceDescriptor,
  ConfigurationRootPropertiesSideSnapshot,
} from './configurationRootPropertiesTypes';
import type { ExtensionMetadataIndex } from './extensions/extensionMetadataIndex';
import { configurationRootPropertyNamespaces } from './configurationRootPropertiesPolicy';
import { elementChildren, parseXmlDocument, textContent } from './xml/xmlDom';

const MD_CLASSES = configurationRootPropertyNamespaces.mdClasses;
const READABLE = configurationRootPropertyNamespaces.readable;
const XSI = configurationRootPropertyNamespaces.xsi;

export interface ConfigurationRootReferenceBuildResult {
  readonly catalog: ConfigurationRootReferenceCatalog;
  readonly metadataActionsByNodeId: ReadonlyMap<string, ConfigurationRootMetadataSelectionAction>;
}

export interface ConfigurationRootMetadataActionInput {
  readonly nodeId: string;
  readonly operation: 'add' | 'remove';
  readonly qualifiedName: string;
  readonly metadataType: 'Language' | 'Role';
  readonly sourceId: string;
  readonly relativePath: string;
  readonly expectedHash?: string;
}

export async function buildCfConfigurationRootReferenceCatalog(input: {
  readonly target: { readonly inventory: ConfigurationInventory; readonly rootProperties: ConfigurationRootPropertiesSideSnapshot; readonly registrations: ReadonlySet<string> };
  readonly incoming: { readonly inventory: ConfigurationInventory; readonly rootProperties: ConfigurationRootPropertiesSideSnapshot; readonly registrations: ReadonlySet<string> };
  readonly metadataActions: readonly ConfigurationRootMetadataActionInput[];
}): Promise<ConfigurationRootReferenceBuildResult> {
  const referenceNames = collectSnapshotReferences(input.target.rootProperties, input.incoming.rootProperties);
  const targetSource = await buildCfSource(input.target.inventory, input.target.rootProperties.sourceId, input.target.registrations, referenceNames);
  const incomingSource = await buildCfSource(input.incoming.inventory, input.incoming.rootProperties.sourceId, input.incoming.registrations, referenceNames);
  const target = await materializeCatalogEntries(targetSource, referenceNames);
  const incoming = await materializeCatalogEntries(incomingSource, referenceNames);
  return {
    catalog: { target, provenBase: new Map(), incoming },
    metadataActionsByNodeId: bindMetadataActions(input.metadataActions, incoming, target),
  };
}

export async function buildExtensionConfigurationRootReferenceCatalog(input: {
  readonly target: ExtensionMetadataIndex;
  readonly incoming: ExtensionMetadataIndex;
  /** Only the proven target base contributes to the resulting target state. */
  readonly targetBase?: ExtensionMetadataIndex;
  readonly metadataActions: readonly ConfigurationRootMetadataActionInput[];
}): Promise<ConfigurationRootReferenceBuildResult> {
  const targetRoot = input.target.rootProperties;
  const incomingRoot = input.incoming.rootProperties;
  const referenceNames = collectSnapshotReferences(targetRoot, incomingRoot);
  const targetSource = extensionSource(input.target, referenceNames);
  const incomingSource = extensionSource(input.incoming, referenceNames);
  const baseSource = input.targetBase?.rootKind === 'cf' && input.targetBase.hasConfigurationXml && input.targetBase.configurationHash
    ? extensionSource(input.targetBase, referenceNames, true)
    : undefined;
  const [target, incoming, provenBase] = await Promise.all([
    materializeCatalogEntries(targetSource, referenceNames),
    materializeCatalogEntries(incomingSource, referenceNames),
    baseSource ? materializeCatalogEntries(baseSource, referenceNames) : Promise.resolve(new Map<string, readonly ConfigurationRootReferenceDescriptor[]>()),
  ]);
  return {
    catalog: { target, provenBase, incoming },
    metadataActionsByNodeId: bindMetadataActions(input.metadataActions, incoming, target),
  };
}

interface DescriptorSource {
  readonly sourceId: string;
  readonly rootPath: string;
  readonly objects: readonly DescriptorObject[];
  readonly baseConfigurationWitness?: { readonly sourceId: string; readonly expectedHash: string };
}

interface DescriptorObject {
  readonly qualifiedName: string;
  readonly metadataType: string;
  readonly filePath: string;
  readonly relativePath: string;
  readonly expectedHash?: string;
  readonly registered: boolean;
}

function buildCfSource(
  inventory: ConfigurationInventory,
  sourceId: string,
  registrations: ReadonlySet<string>,
  referenceNames: ReadonlySet<string>,
): DescriptorSource {
  const objects: DescriptorObject[] = [];
  for (const object of inventory.objects) {
    if (!isReferenceType(object.metadataType) || !referenceNames.has(normalizeReferenceValue(object.qualifiedName))) {continue;}
    const objectName = finalName(object.qualifiedName);
    const registered = registrations.has(`${object.metadataType}\0${objectName}`);
    if (!registered) {continue;}
    const artifact = (inventory.artifactsByObjectId.get(object.objectId) ?? []).find((item) => item.kind === 'metadataXml' && samePath(item.filePath, object.descriptorPath));
    const relativePath = artifact?.relativePath ?? relativePathFromRoot(inventory.rootPath, object.descriptorPath);
    if (!relativePath) {continue;}
    objects.push({
      qualifiedName: object.qualifiedName,
      metadataType: object.metadataType,
      filePath: artifact?.filePath ?? object.descriptorPath,
      relativePath,
      ...(artifact?.contentHash ? { expectedHash: normalizeHash(artifact.contentHash) } : {}),
      registered: true,
    });
  }
  return { sourceId, rootPath: inventory.rootPath, objects };
}

function extensionSource(index: ExtensionMetadataIndex, referenceNames: ReadonlySet<string>, provenBase = false): DescriptorSource {
  const objects: DescriptorObject[] = [];
  for (const object of index.objects) {
    if (!isReferenceType(object.metadataType) || !referenceNames.has(normalizeReferenceValue(object.qualifiedName)) ||
        !object.valid || !object.descriptorRelativePath) {continue;}
    objects.push({
      qualifiedName: object.qualifiedName,
      metadataType: object.metadataType,
      filePath: path.resolve(index.canonicalRootPath ?? index.rootPath, ...object.descriptorRelativePath.split('/')),
      relativePath: object.descriptorRelativePath,
      ...(object.descriptorHash ? { expectedHash: normalizeHash(object.descriptorHash) } : {}),
      registered: true,
    });
  }
  const rootProperties = index.rootProperties;
  const canProveBase = provenBase && index.rootKind === 'cf' && index.hasConfigurationXml && Boolean(index.configurationHash) && rootProperties?.propertiesValid;
  return {
    sourceId: index.sourceId,
    rootPath: index.canonicalRootPath ?? index.rootPath,
    objects,
    ...(canProveBase ? { baseConfigurationWitness: { sourceId: index.sourceId, expectedHash: normalizeHash(index.configurationHash!) } } : {}),
  };
}

async function materializeCatalogEntries(
  source: DescriptorSource,
  referenceNames: ReadonlySet<string>,
): Promise<Map<string, readonly ConfigurationRootReferenceDescriptor[]>> {
  const indexed = new Map<string, DescriptorObject[]>();
  for (const object of source.objects) {
    const key = normalizeReferenceValue(object.qualifiedName);
    const candidates = indexed.get(key) ?? [];
    candidates.push(object);
    indexed.set(key, candidates);
  }
  const captures = new Map<string, Promise<ConfigurationRootReferenceDescriptor | undefined>>();
  const result = new Map<string, readonly ConfigurationRootReferenceDescriptor[]>();
  for (const key of referenceNames) {
    const candidates = indexed.get(key) ?? [];
    const descriptors: ConfigurationRootReferenceDescriptor[] = [];
    for (const candidate of candidates) {
      if (!candidate.registered) {continue;}
      const cacheKey = `${source.sourceId}\0${candidate.relativePath}`;
      let capture = captures.get(cacheKey);
      if (!capture) {
        capture = captureDescriptor(source, candidate);
        captures.set(cacheKey, capture);
      }
      const descriptor = await capture;
      if (descriptor) {descriptors.push(descriptor);}
    }
    if (descriptors.length > 0) {result.set(key, descriptors);}
  }
  return result;
}

async function captureDescriptor(source: DescriptorSource, object: DescriptorObject): Promise<ConfigurationRootReferenceDescriptor | undefined> {
  try {
    let relativePath = object.relativePath.replace(/\\/gu, '/');
    let expectedHash = object.expectedHash;
    if (!expectedHash) {
      const bounded = await assertPathWithinRoot(source.rootPath, object.filePath);
      await assertNoSymlinkSegments(bounded.canonicalRoot, bounded.canonicalTarget);
      const captured = await captureMergePath(bounded.canonicalTarget, { retainContent: false });
      if (captured.state !== 'file') {return undefined;}
      relativePath = canonicalRelativePath(bounded.canonicalRoot, bounded.canonicalTarget);
      expectedHash = normalizeHash(captured.hash);
    }
    if (!isSha256(expectedHash) || !isSafeRelativePath(relativePath)) {return undefined;}
    const proofWitnesses = source.baseConfigurationWitness
      ? [{ sourceId: source.baseConfigurationWitness.sourceId, relativePath: 'Configuration.xml', expectedHash: source.baseConfigurationWitness.expectedHash, kind: 'file' as const }]
      : undefined;
    return {
      qualifiedName: object.qualifiedName,
      metadataType: object.metadataType as 'Language' | 'Role',
      sourceId: source.sourceId,
      relativePath,
      expectedHash,
      ...(proofWitnesses ? { proofWitnesses } : {}),
    };
  } catch {
    return undefined;
  }
}

function bindMetadataActions(
  actions: readonly ConfigurationRootMetadataActionInput[],
  incoming: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>,
  target: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>,
): ReadonlyMap<string, ConfigurationRootMetadataSelectionAction> {
  const result = new Map<string, ConfigurationRootMetadataSelectionAction>();
  for (const action of actions) {
    const candidates = (action.operation === 'add' ? incoming : target).get(normalizeReferenceValue(action.qualifiedName)) ?? [];
    const descriptor = candidates.find((candidate) => candidate.metadataType === action.metadataType &&
      candidate.sourceId === action.sourceId && sameRelativePath(candidate.relativePath, action.relativePath) &&
      (!action.expectedHash || normalizeHash(action.expectedHash) === candidate.expectedHash));
    if (!descriptor || candidates.filter((candidate) => candidate.metadataType === action.metadataType &&
        candidate.sourceId === action.sourceId && sameRelativePath(candidate.relativePath, action.relativePath)).length !== 1) {continue;}
    result.set(action.nodeId, { nodeId: action.nodeId, operation: action.operation, descriptor });
  }
  return result;
}

function collectSnapshotReferences(...snapshots: readonly (ConfigurationRootPropertiesSideSnapshot | undefined)[]): ReadonlySet<string> {
  const result = new Set<string>();
  for (const snapshot of snapshots) {
    if (!snapshot?.propertiesValid) {continue;}
    try {
      const root = parseXmlDocument(snapshot.adapterViewXml).root;
      const configurations = elementChildren(root).filter((element) => element.localName === 'Configuration' && namespaceUriForName(element) === MD_CLASSES);
      const properties = configurations.length === 1
        ? elementChildren(configurations[0]!).filter((element) => element.localName === 'Properties' && namespaceUriForName(element) === MD_CLASSES)
        : [];
      if (properties.length !== 1) {continue;}
      for (const field of elementChildren(properties[0]!)) {
        if (field.localName === 'DefaultLanguage' && namespaceUriForName(field) === MD_CLASSES) {
          addReference(result, textContent(field), 'Language');
        } else if (field.localName === 'DefaultRoles' && namespaceUriForName(field) === MD_CLASSES) {
          for (const item of elementChildren(field)) {
            if (item.localName !== 'Item' || namespaceUriForName(item) !== READABLE || !hasExpandedType(item, 'MDObjectRef')) {continue;}
            addReference(result, textContent(item), 'Role');
          }
        }
      }
    } catch {
      // Invalid detached views stay read-only in the projection; no descriptor scan is needed.
    }
  }
  return result;
}

function addReference(result: Set<string>, raw: string, type: 'Language' | 'Role'): void {
  const value = raw.trim();
  const prefix = `${type}.`;
  if (!value.startsWith(prefix) || value.length <= prefix.length || value !== raw) {return;}
  result.add(normalizeReferenceValue(value));
}

function hasExpandedType(element: ReturnType<typeof elementChildren>[number], localName: string): boolean {
  const typeAttributes = element.attributes.filter((attribute) => attribute.localName === 'type' && namespaceUriForName(element, attribute.name, true) === XSI);
  if (typeAttributes.length !== 1) {return false;}
  const value = typeAttributes[0]!.value.trim();
  const split = value.indexOf(':');
  if (split <= 0 || split !== value.lastIndexOf(':') || split === value.length - 1) {return false;}
  const typeNamespace = namespaceUriForName(element, value);
  return typeNamespace === READABLE && value.slice(split + 1) === localName;
}

function isReferenceType(value: string): value is 'Language' | 'Role' {
  return value === 'Language' || value === 'Role';
}

function finalName(qualifiedName: string): string {
  return qualifiedName.slice(qualifiedName.indexOf('.') + 1);
}

function normalizeHash(value: string): string {
  return value.startsWith('sha256:') ? value.slice('sha256:'.length) : value;
}

function isSha256(value: string): boolean {
  return /^[\da-f]{64}$/iu.test(value);
}

function relativePathFromRoot(rootPath: string, filePath: string): string | undefined {
  const relative = path.relative(rootPath, filePath).replace(/\\/gu, '/');
  return isSafeRelativePath(relative) ? relative : undefined;
}

function canonicalRelativePath(rootPath: string, filePath: string): string {
  return path.relative(rootPath, filePath).replace(/\\/gu, '/');
}

function isSafeRelativePath(value: string): boolean {
  return Boolean(value) && !value.startsWith('/') && !/^[A-Za-z]:/u.test(value) && !value.split('/').some((part) => part === '..' || part === '');
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => path.resolve(value).replace(/[\\/]+$/u, '').toLocaleLowerCase('en-US');
  return normalize(left) === normalize(right);
}

function sameRelativePath(left: string, right: string): boolean {
  return left.replace(/\\/gu, '/').toLocaleLowerCase('en-US') === right.replace(/\\/gu, '/').toLocaleLowerCase('en-US');
}
