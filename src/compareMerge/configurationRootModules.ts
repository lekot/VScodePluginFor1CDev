import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
  getStandardModules,
  isConfigurationRootModuleKind,
  type ConfigurationRootModuleKind,
  type MetadataStandardModuleDescriptor,
} from '../constants/metadataModuleDescriptors';
import { MetadataType } from '../models/treeNode';
import { assertNoSymlinkSegments, assertPathWithinRoot } from '../services/configurationSession/pathBoundary';
import { indexBslModuleSource, type BslModuleIdentity, type BslModuleIndexEntry } from './bsl/bslModuleIndexer';
import type { CompareMessage, CompareSide } from './domain/compareContracts';
import type { CompareSession } from './domain/compareSession';
import { fileObjectAdapter } from './adapters/fileObjectAdapter';
import type { AdapterCompareResult, CompareJoinStrategy, ExecutableCandidateFactory } from './adapters/mergeAdapter';
import type { ArtifactUnit, ConfigurationInventory, MetadataObjectUnit } from './inventory/configurationInventory';
import { createArtifactUnitFromKnownHash } from './inventory/configurationArtifacts';
import { MDCLASSES_NAMESPACE, type RootConfigurationCapture } from './linkedDesignerRootConfiguration';
import type { MergeFileWitness } from './merge/mergePreview';
import { elementChildren, parseXmlDocument, textContent, type XmlElement } from './xml/xmlDom';
import { hasCfeMetadataMarker, namespaceUriForName } from './adapters/semanticXml/semanticXmlIdentity';

const ROOT_MODULE_DESCRIPTORS = getStandardModules(MetadataType.Configuration)
  .filter((descriptor): descriptor is MetadataStandardModuleDescriptor & { kind: ConfigurationRootModuleKind } =>
    isConfigurationRootModuleKind(descriptor.kind));

export interface ConfigurationRootModulesContext {
  readonly state: 'none' | 'ready' | 'blocked';
  readonly diagnostics: readonly CompareMessage[];
  readonly leftOwner?: MetadataObjectUnit;
  readonly rightOwner?: MetadataObjectUnit;
  readonly leftArtifacts: readonly ArtifactUnit[];
  readonly rightArtifacts: readonly ArtifactUnit[];
  readonly leftModules: BslModuleIndexEntry[];
  readonly rightModules: BslModuleIndexEntry[];
  readonly leftSources: Map<string, string>;
  readonly rightSources: Map<string, string>;
  readonly descriptorWitnesses: readonly MergeFileWitness[];
}

interface CapturedRootModule {
  readonly descriptor: MetadataStandardModuleDescriptor & { kind: ConfigurationRootModuleKind };
  readonly filePath: string;
  readonly bytes: Buffer;
  readonly hash: string;
}

interface CapturedRootSide {
  readonly rootPath: string;
  readonly side: CompareSide;
  readonly sourceId: string;
  readonly modules: ReadonlyMap<ConfigurationRootModuleKind, CapturedRootModule>;
  readonly issue?: string;
}

interface RootOwnerProof {
  readonly name: string;
  readonly uuid: string;
  readonly object: MetadataObjectUnit;
}

/** Captures only the four standard Configuration/Ext module paths and proves their real root owner. */
export async function captureConfigurationRootModules(input: {
  readonly leftRootPath: string;
  readonly rightRootPath: string;
  readonly rootConfiguration: RootConfigurationCapture;
}): Promise<ConfigurationRootModulesContext> {
  const [left, right] = await Promise.all([
    captureRootSide(input.leftRootPath, 'left', 'left-source'),
    captureRootSide(input.rightRootPath, 'right', 'right-source'),
  ]);
  const hasModuleEvidence = left.issue !== undefined || right.issue !== undefined
    || left.modules.size > 0 || right.modules.size > 0;
  if (!hasModuleEvidence) {
    return emptyContext('none');
  }

  if (left.issue || right.issue) {
    return blockedContext(rootDiagnostic(
      'CONFIGURATION_ROOT_MODULE_PATH_INVALID',
      left.issue ?? right.issue ?? 'Не удалось безопасно прочитать точные пути root-модулей Configuration.',
      'right-source',
      'Ext'
    ));
  }

  const capture = input.rootConfiguration;
  const snapshot = capture.snapshot;
  const leftProof = snapshot?.targetContent && snapshot.targetHash
    ? parseRootOwner(snapshot.targetContent, input.leftRootPath)
    : undefined;
  const rightProof = snapshot?.sourceContent && snapshot.sourceHash
    ? parseRootOwner(snapshot.sourceContent, input.rightRootPath)
    : undefined;
  if (capture.targetState !== 'file' || capture.sourceState !== 'file' || !leftProof || !rightProof) {
    const invalidSourceId = capture.targetState !== 'file' || !leftProof ? 'left-source' : 'right-source';
    return blockedContext(rootDiagnostic(
      'CONFIGURATION_ROOT_OWNER_INVALID',
      'Root-модули требуют валидные Configuration.xml с единственным объектом Configuration, именем и UUID на обеих сторонах сравнения.',
      invalidSourceId,
      'Configuration.xml'
    ));
  }

  const descriptorWitnesses: MergeFileWitness[] = [
    { sourceId: 'left-source', relativePath: 'Configuration.xml', expectedHash: snapshot!.targetHash },
    { sourceId: 'right-source', relativePath: 'Configuration.xml', expectedHash: snapshot!.sourceHash! },
  ];
  const leftModules: BslModuleIndexEntry[] = [];
  const rightModules: BslModuleIndexEntry[] = [];
  const leftSources = new Map<string, string>();
  const rightSources = new Map<string, string>();
  const leftArtifacts: ArtifactUnit[] = [];
  const rightArtifacts: ArtifactUnit[] = [];

  for (const descriptor of ROOT_MODULE_DESCRIPTORS) {
    const leftModule = left.modules.get(descriptor.kind);
    const rightModule = right.modules.get(descriptor.kind);
    if (leftModule?.hash) {
      leftArtifacts.push(createRootArtifact(left.rootPath, leftProof.object, leftModule));
    }
    if (rightModule?.hash) {
      rightArtifacts.push(createRootArtifact(right.rootPath, rightProof.object, rightModule));
    }
    if (!leftModule || !rightModule) {
      continue;
    }
    const leftSource = leftModule.bytes.toString('utf8');
    const rightSource = rightModule.bytes.toString('utf8');
    const leftEntry = indexBslModuleSource({
      identity: rootModuleIdentity(left, leftProof, descriptor, leftModule.filePath),
      source: leftSource,
    });
    const rightEntry = indexBslModuleSource({
      identity: rootModuleIdentity(right, rightProof, descriptor, rightModule.filePath),
      source: rightSource,
    });
    leftModules.push(leftEntry);
    rightModules.push(rightEntry);
    leftSources.set(leftModule.filePath, leftSource);
    rightSources.set(rightModule.filePath, rightSource);
  }

  return {
    state: 'ready',
    diagnostics: [],
    leftOwner: leftProof.object,
    rightOwner: rightProof.object,
    leftArtifacts,
    rightArtifacts,
    leftModules,
    rightModules,
    leftSources,
    rightSources,
    descriptorWitnesses,
  };
}

export function guardConfigurationRootBslCandidateFactories(input: {
  readonly candidateFactories: Map<string, ExecutableCandidateFactory>;
  readonly context: ConfigurationRootModulesContext;
  readonly targetRootPath: string;
  readonly sourceRootPath: string;
}): void {
  const rootModuleIds = new Set([...input.context.leftModules, ...input.context.rightModules]
    .map((module) => module.identity.moduleId));
  for (const [nodeId, factory] of input.candidateFactories) {
    if (![...rootModuleIds].some((moduleId) => nodeId.startsWith(`bsl:routine:${moduleId}:`))) {continue;}
    input.candidateFactories.set(nodeId, guardConfigurationRootCandidateFactory(factory, {
      targetRootPath: input.targetRootPath,
      sourceRootPath: input.sourceRootPath,
      descriptorWitnesses: input.context.descriptorWitnesses,
      nodeId,
    }));
  }
}

export async function compareConfigurationRootModuleArtifacts(input: {
  readonly context: ConfigurationRootModulesContext;
  readonly strategy: CompareJoinStrategy;
  readonly session: CompareSession;
  readonly leftSnapshotId: string;
  readonly rightSnapshotId: string;
  readonly targetRootPath: string;
  readonly sourceRootPath: string;
}): Promise<AdapterCompareResult | undefined> {
  const { context } = input;
  if (context.state !== 'ready' || !context.leftOwner || !context.rightOwner) {return undefined;}
  const leftInventory = rootOwnerInventory(path.dirname(context.leftOwner.descriptorPath), context.leftOwner, context.leftArtifacts);
  const rightInventory = rootOwnerInventory(path.dirname(context.rightOwner.descriptorPath), context.rightOwner, context.rightArtifacts);
  const result = await fileObjectAdapter.compare({
    strategy: input.strategy,
    leftInventory,
    rightInventory,
    match: { left: context.leftOwner, right: context.rightOwner },
    session: input.session,
    snapshots: { left: input.leftSnapshotId, right: input.rightSnapshotId },
  });
  const candidateFactories = new Map<string, ExecutableCandidateFactory>();
  for (const [nodeId, factory] of result.candidateFactories) {
    candidateFactories.set(nodeId, guardConfigurationRootCandidateFactory(factory, {
      targetRootPath: input.targetRootPath,
      sourceRootPath: input.sourceRootPath,
      descriptorWitnesses: context.descriptorWitnesses,
      nodeId,
    }));
  }
  return { ...result, candidateFactories };
}

function rootOwnerInventory(
  rootPath: string,
  owner: MetadataObjectUnit,
  artifacts: readonly ArtifactUnit[],
): ConfigurationInventory {
  return {
    rootPath,
    objects: [owner],
    artifactsByObjectId: new Map([[owner.objectId, [...artifacts]]]),
    objectsByDescriptorPath: new Map(),
  };
}

/** Re-reads every captured root descriptor before preview; execution rechecks the attached witnesses. */
export function guardConfigurationRootCandidateFactory(
  factory: () => Promise<import('./adapters/mergeAdapter').ExecutableCandidateFactoryResult>,
  input: {
    readonly targetRootPath: string;
    readonly sourceRootPath: string;
    readonly descriptorWitnesses: readonly MergeFileWitness[];
    readonly nodeId: string;
  },
): () => Promise<import('./adapters/mergeAdapter').ExecutableCandidateFactoryResult> {
  return async () => {
    for (const witness of input.descriptorWitnesses) {
      const rootPath = witness.sourceId === 'left-source' ? input.targetRootPath : input.sourceRootPath;
      const current = await captureDescriptorHash(path.join(rootPath, witness.relativePath));
      if (current !== witness.expectedHash) {
        return {
          ok: false,
          diagnostics: [rootDiagnostic(
            'CONFIGURATION_ROOT_DESCRIPTOR_DRIFT',
            'Configuration.xml изменился после сравнения; обновите сравнение перед предпросмотром root-модуля.',
            witness.sourceId,
            witness.relativePath,
            input.nodeId,
            'preview'
          )],
        };
      }
    }
    const result = await factory();
    if (!result.ok) {return result;}
    return {
      ok: true,
      candidate: {
        ...result.candidate,
        sourceWitnesses: [...(result.candidate.sourceWitnesses ?? []), ...input.descriptorWitnesses],
      },
    };
  };
}

function rootModuleIdentity(
  root: CapturedRootSide,
  owner: RootOwnerProof,
  descriptor: MetadataStandardModuleDescriptor & { kind: ConfigurationRootModuleKind },
  filePath: string,
): BslModuleIdentity {
  return {
    sourceId: root.sourceId,
    side: root.side,
    filePath,
    configRoot: root.rootPath,
    metadataType: MetadataType.Configuration,
    objectName: owner.name,
    moduleKind: descriptor.kind,
    moduleId: `${MetadataType.Configuration}.${descriptor.kind}`,
    displayName: descriptor.label,
  };
}

function createRootArtifact(
  rootPath: string,
  owner: MetadataObjectUnit,
  module: CapturedRootModule,
): ArtifactUnit {
  return createArtifactUnitFromKnownHash({
    rootPath,
    ownerObjectId: owner.objectId,
    filePath: module.filePath,
  }, `sha256:${module.hash}`);
}

async function captureRootSide(rootPath: string, side: CompareSide, sourceId: string): Promise<CapturedRootSide> {
  const modules = new Map<ConfigurationRootModuleKind, CapturedRootModule>();
  const extPath = path.join(rootPath, 'Ext');
  try {
    const extStat = await fs.lstat(extPath);
    if (extStat.isSymbolicLink() || !extStat.isDirectory()) {
      return { rootPath, side, sourceId, modules, issue: 'Корневой каталог Ext должен быть обычным каталогом без ссылок.' };
    }
  } catch (error) {
    if (isMissing(error)) {
      return { rootPath, side, sourceId, modules };
    }
    return { rootPath, side, sourceId, modules, issue: 'Не удалось проверить корневой каталог Ext.' };
  }
  for (const descriptor of ROOT_MODULE_DESCRIPTORS) {
    const filePath = path.join(rootPath, 'Ext', descriptor.fileName);
    let canonicalRoot: string;
    let canonicalPath: string;
    try {
      const canonical = await assertPathWithinRoot(rootPath, filePath);
      canonicalRoot = canonical.canonicalRoot;
      canonicalPath = canonical.canonicalTarget;
      await assertNoSymlinkSegments(canonicalRoot, canonicalPath);
    } catch (error) {
      if (isMissing(error)) {
        continue;
      }
      return { rootPath, side, sourceId, modules, issue: `Не удалось безопасно проверить ${path.join('Ext', descriptor.fileName)}.` };
    }

    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(filePath);
    } catch (error) {
      if (isMissing(error)) {continue;}
      return { rootPath, side, sourceId, modules, issue: `Не удалось проверить ${path.join('Ext', descriptor.fileName)}.` };
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { rootPath, side, sourceId, modules, issue: `Путь ${path.join('Ext', descriptor.fileName)} не является обычным файлом.` };
    }
    try {
      const bytes = await fs.readFile(filePath);
      modules.set(descriptor.kind, {
        descriptor,
        filePath,
        bytes,
        hash: createHash('sha256').update(bytes).digest('hex'),
      });
    } catch {
      return { rootPath, side, sourceId, modules, issue: `Не удалось прочитать ${path.join('Ext', descriptor.fileName)}.` };
    }
  }
  return { rootPath, side, sourceId, modules };
}

function parseRootOwner(content: Buffer, rootPath: string): RootOwnerProof | undefined {
  try {
    const root = parseXmlDocument(content.toString('utf8')).root;
    if (root.localName !== 'MetaDataObject'
      || namespaceUriForName(root) !== MDCLASSES_NAMESPACE
      || hasCfeMetadataMarker(root)) {
      return undefined;
    }
    const metadata = elementChildren(root);
    if (metadata.length !== 1 || metadata[0]!.localName !== 'Configuration'
      || namespaceUriForName(metadata[0]!) !== MDCLASSES_NAMESPACE) {
      return undefined;
    }
    const owner = metadata[0]!;
    const properties = exactChildren(owner, 'Properties');
    if (properties.length !== 1 || namespaceUriForName(properties[0]!) !== MDCLASSES_NAMESPACE) {
      return undefined;
    }
    const names = exactChildren(properties[0]!, 'Name');
    if (names.length !== 1 || namespaceUriForName(names[0]!) !== MDCLASSES_NAMESPACE) {
      return undefined;
    }
    const name = textContent(names[0]!).trim();
    if (!name) {return undefined;}
    const uuidAttributes = owner.attributes.filter((attribute) => attribute.name === 'uuid');
    const uuid = uuidAttributes.length === 1 ? uuidAttributes[0]!.value.trim() : '';
    if (namespaceUriForName(owner, 'uuid', true) !== '' || !isUuid(uuid)) {return undefined;}
    const qualifiedName = `${MetadataType.Configuration}.${name}`;
    return {
      name,
      uuid,
      object: {
        objectId: `configuration-root:uuid:${uuid}`,
        qualifiedName,
        metadataType: MetadataType.Configuration,
        uuid,
        descriptorPath: path.join(rootPath, 'Configuration.xml'),
        containerPath: rootPath,
      },
    };
  } catch {
    return undefined;
  }
}

function exactChildren(parent: XmlElement, localName: string): XmlElement[] {
  return elementChildren(parent).filter((element) => element.localName === localName);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

async function captureDescriptorHash(filePath: string): Promise<string | undefined> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {return undefined;}
    const bytes = await fs.readFile(filePath);
    return createHash('sha256').update(bytes).digest('hex');
  } catch {
    return undefined;
  }
}

function rootDiagnostic(
  code: string,
  message: string,
  sourceId: string,
  relativePath: string,
  nodeId?: string,
  phase: 'compare' | 'preview' = 'compare',
): CompareMessage {
  return {
    severity: 'warning',
    code,
    phase,
    sourceId,
    ...(nodeId ? { nodeId } : {}),
    path: relativePath,
    blocking: phase === 'preview',
    suggestedAction: `${message} Проверьте Configuration.xml и выполните сравнение повторно.`,
  };
}

function blockedContext(diagnostic: CompareMessage): ConfigurationRootModulesContext {
  return { ...emptyContext('blocked'), diagnostics: [diagnostic] };
}

function emptyContext(state: 'none' | 'blocked'): ConfigurationRootModulesContext {
  return {
    state,
    diagnostics: [],
    leftArtifacts: [],
    rightArtifacts: [],
    leftModules: [],
    rightModules: [],
    leftSources: new Map(),
    rightSources: new Map(),
    descriptorWitnesses: [],
  };
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}
