import * as path from 'path';

import { getStandardModules, isConfigurationRootModuleKind, type MetadataStandardModuleDescriptor, type StandardModuleKind } from '../../constants/metadataModuleDescriptors';
import { MetadataType } from '../../models/treeNode';
import { scanBslInterceptorBlocks } from '../../extensionSupport/cfeProject/bslInterceptorScanner';
import { ensureCfeModulePropertyState, validateCfeModulePropertyState } from '../../extensionSupport/cfeProject/interceptorService';
import type { CfeModuleKind } from '../../extensionSupport/cfeProject/interceptorTypes';
import { MetadataTypeMapper } from '../../utils/metadataTypeMapper';
import type { CompareMessage } from '../domain/compareContracts';
import type { CompareTreeNode } from '../compareTreeTypes';
import { createBslModuleComparisonReference, type BslModuleComparisonReference } from '../bsl/bslModuleComparison';
import { diffBslModules } from '../bsl/bslRoutineDiff';
import { indexBslModuleSource, type BslModuleIdentity, type SupportedBslModuleKind } from '../bsl/bslModuleIndexer';
import { captureMergePath } from '../merge/mergeSnapshot';
import { MISSING_TARGET_HASH, type MergeFileWitness } from '../merge/mergePreview';
import type { ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';
import type { ExtensionBslBaseModule, ExtensionBslCapturedModule, ExtensionBslProjection, ExtensionBslRoutineModuleDescriptor, ExtensionBslWholeModuleSelection } from './extensionBslModuleTypes';
import { buildExtensionBslRoutineNodes } from './extensionBslRoutineProjection';
import { hasChangeAndValidateDecorator } from './extensionInterceptScanner';
import type { ExtensionBslBaseOwnerLookupContext } from './extensionBslBaseOwnerLookup';
import { elementChildren, parseXmlDocument, textContent } from '../xml/xmlDom';
import { namespaceUriForName } from '../adapters/semanticXml/semanticXmlIdentity';
import { MDCLASSES_NAMESPACE } from '../linkedDesignerRootConfiguration';

export type { ExtensionBslProjection, ExtensionBslWholeModuleSelection } from './extensionBslModuleTypes';

const MODULE_KIND_MAP: Readonly<Partial<Record<Exclude<StandardModuleKind, import('../../constants/metadataModuleDescriptors').ConfigurationRootModuleKind>, CfeModuleKind>>> = {
  ObjectModule: 'ObjectModule',
  ManagerModule: 'ManagerModule',
  RecordSetModule: 'RecordSetModule',
  ValueManagerModule: 'ValueManagerModule',
  CommonModule: 'Module',
};

const BSL_KIND_MAP: Readonly<Record<CfeModuleKind, SupportedBslModuleKind>> = {
  Module: 'CommonModule',
  ObjectModule: 'Object',
  ManagerModule: 'Manager',
  RecordSetModule: 'RecordSet',
  ValueManagerModule: 'ValueManager',
};

const COMMON_COMMAND_MODULE_DESCRIPTOR: ExtensionBslRoutineModuleDescriptor & Pick<MetadataStandardModuleDescriptor, 'fileName'> = {
  kind: 'CommandModule',
  label: 'Модуль команды',
  fileName: 'CommandModule.bsl',
};

export async function projectExtensionStandardBslModules(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly rightSnapshotId: string;
  readonly baseOwnerLookup: ExtensionBslBaseOwnerLookupContext;
}): Promise<ExtensionBslProjection> {
  const { row, targetRoot, incomingRoot } = input;
  const nodes: CompareTreeNode[] = [];
  const mergeableNodeIds: string[] = [];
  const routineSelections = new Map<string, import('./extensionLinkedDesignerBsl').ExtensionLinkedRoutineSelection>();
  const moduleSelections = new Map<string, ExtensionBslWholeModuleSelection>();
  const moduleSnapshots: import('./extensionBslModuleTypes').ExtensionBslModuleSnapshot[] = [];
  const comparisons = new Map<string, BslModuleComparisonReference>();
  const diagnostics: CompareMessage[] = [];
  const targetOwner = row.target;
  const sourceOwner = row.incoming;
  if (targetRoot.rootKind !== 'cfe' || incomingRoot.rootKind !== 'cfe'
    || !targetOwner?.descriptorRelativePath || !sourceOwner?.descriptorRelativePath) {
    return { nodes, mergeableNodeIds, routineSelections, moduleSelections, moduleSnapshots, comparisons, diagnostics };
  }
  const targetType = MetadataTypeMapper.map(targetOwner.metadataType);
  const sourceType = MetadataTypeMapper.map(sourceOwner.metadataType);
  if (targetType === MetadataType.Unknown || targetType !== sourceType || targetType === MetadataType.Configuration) {
    return { nodes, mergeableNodeIds, routineSelections, moduleSelections, moduleSnapshots, comparisons, diagnostics };
  }
  const permission = moduleTransferPermission(row, input.baseOwnerLookup);
  const targetDescriptors = descriptorsByKind(getStandardModules(targetType));
  const sourceDescriptors = descriptorsByKind(getStandardModules(sourceType));
  for (const kind of [...targetDescriptors.keys()].filter((item) => sourceDescriptors.has(item))) {
    if (isConfigurationRootModuleKind(kind)) {continue;}
    const descriptor = targetDescriptors.get(kind)!;
    const propertyKind = MODULE_KIND_MAP[kind as keyof typeof MODULE_KIND_MAP];
    if (!propertyKind) {continue;}
    const moduleKind = BSL_KIND_MAP[propertyKind];
    const targetRelativePath = moduleRelativePath(targetOwner, descriptor);
    const sourceRelativePath = moduleRelativePath(sourceOwner, descriptor);
    if (!targetRelativePath || !sourceRelativePath) {continue;}
    const targetFiles = exactFiles(targetOwner, targetRelativePath);
    const sourceFiles = exactFiles(sourceOwner, sourceRelativePath);
    const moduleId = `extension:${row.id}:bsl:${kind}`;
    const nodeId = `bsl:module:${moduleId}`;
    if (targetFiles.length > 1 || sourceFiles.length > 1) {
      const reason = 'Путь стандартного BSL-модуля неоднозначен; глубокое сравнение и перенос заблокированы.';
      nodes.push(moduleErrorNode(nodeId, moduleId, descriptor.label, 'changed', reason));
      diagnostics.push(compareDiagnostic(reason, incomingRoot.sourceId, nodeId));
      continue;
    }
    const targetFile = targetFiles[0];
    const sourceFile = sourceFiles[0];
    if (!targetFile && !sourceFile) {continue;}
    const witnesses = moduleWitnesses(row, descriptor, input.baseOwnerLookup, targetFile, sourceFile);
    if (!targetFile && sourceFile) {
      const content = await captureIndexedFile(incomingRoot, sourceFile);
      if (!content) {
        const reason = `Не удалось проверить байты исходного BSL-модуля ${sourceRelativePath}.`;
        nodes.push(moduleErrorNode(nodeId, moduleId, descriptor.label, 'rightOnly', reason));
        diagnostics.push(compareDiagnostic(reason, incomingRoot.sourceId, nodeId));
        continue;
      }
      const interceptReason = unpairedTransferReason(content);
      const stateReason = adoptedSourceModuleStateReason(sourceOwner, incomingRoot, propertyKind);
      const targetStateReason = targetOwner.identity?.ownership === 'adopted'
        ? adoptedTargetModuleStateUpdateReason(targetOwner, targetRoot, propertyKind)
        : undefined;
      const allowed = permission.allowed && !interceptReason && !stateReason && !targetStateReason;
      const reason = permission.allowed ? interceptReason ?? stateReason ?? targetStateReason : permission.reason;
      nodes.push({
        id: nodeId, label: descriptor.label, kind: 'bslModule', status: 'rightOnly', mergeable: allowed,
        ...(reason ? { conflict: { kind: 'unsupported', blocking: true, message: reason } } : {}),
        mergeState: allowed ? { state: 'ready', targetFilePath: targetRelativePath }
          : { state: 'readOnly', reason: reason ?? 'Перенос модуля недоступен.' },
        presentation: { metadataType: targetOwner.metadataType, moduleKind: kind, qualifiedName: row.qualifiedName }, children: [],
      });
      if (allowed) {
        moduleSelections.set(nodeId, { nodeId, rowId: row.id, moduleKind: propertyKind, targetRelativePath, content, sourceWitnesses: witnesses });
        mergeableNodeIds.push(nodeId);
      }
      continue;
    }
    if (targetFile && !sourceFile) {
      const reason = 'Удаление target-only BSL-модуля требует отдельного ручного подтверждения и не включается в массовый перенос.';
      nodes.push({
        id: nodeId, label: descriptor.label, kind: 'bslModule', status: 'leftOnly', destructive: true,
        mergeable: false, mergeState: { state: 'blocked', reason },
        conflict: { kind: 'unsupported', blocking: true, message: reason },
        presentation: { metadataType: targetOwner.metadataType, moduleKind: kind, qualifiedName: row.qualifiedName }, children: [],
      });
      continue;
    }
    const [target, source] = await Promise.all([
      captureModule(targetRoot, targetOwner, targetFile!, moduleKind, moduleId),
      captureModule(incomingRoot, sourceOwner, sourceFile!, moduleKind, moduleId),
    ]);
    if (!target || !source) {
      const reason = 'BSL-модуль изменился после индексации или не прошёл безопасный захват; глубокое сравнение заблокировано.';
      nodes.push(moduleErrorNode(nodeId, moduleId, descriptor.label, 'changed', reason));
      diagnostics.push(compareDiagnostic(reason, incomingRoot.sourceId, nodeId));
      continue;
    }
    const base = await captureCommonBaseModule(row, descriptor, moduleKind, moduleId, input.baseOwnerLookup);
    const sourceStateReason = adoptedSourceModuleStateReason(sourceOwner, incomingRoot, propertyKind);
    const targetStateReason = adoptedTargetModuleStateReason(targetOwner, targetRoot, propertyKind);
    const effectivePermission = permission.allowed && !sourceStateReason && !targetStateReason && !base?.proofReason
      ? permission
      : { allowed: false, reason: permission.reason ?? sourceStateReason ?? targetStateReason ?? base?.proofReason };
    const children = buildExtensionBslRoutineNodes({
      row, moduleId, descriptor, targetRoot, incomingRoot, targetRelativePath, sourceRelativePath,
      rightSnapshotId: input.rightSnapshotId, target, source, base, permission: effectivePermission, witnesses, routineSelections,
      ...(base?.module ? { changeAndValidate: { baseSource: base.module.source, baseRoutines: base.module.index.routines } } : {}),
    });
    for (const child of children) {
      if (routineSelections.has(child.id) && !mergeableNodeIds.includes(child.id)) {mergeableNodeIds.push(child.id);}
    }
    if (target.decoratorError || source.decoratorError) {
      const reason = target.decoratorError ?? source.decoratorError!;
      children.unshift(diagnosticNode(`${nodeId}:decorator`, reason));
    }
    const diff = diffBslModules({ left: target.index, right: source.index });
    if (diff.nonRoutineChange) {children.push(diagnosticNode(`${nodeId}:nonroutine`, diff.nonRoutineChange.message));}
    for (const diagnostic of diff.diagnostics.filter((item) => item.blocking)) {
      children.push(diagnosticNode(`${nodeId}:parse:${children.length}`, diagnostic.message));
    }
    const status = targetFile!.hash === sourceFile!.hash ? 'equal' : 'changed';
    const permissionReason = effectivePermission.allowed ? 'Выберите безопасное изменение отдельной процедуры.' : effectivePermission.reason;
    nodes.push({
      id: nodeId, label: descriptor.label, kind: 'bslModule', status, mergeable: false,
      mergeState: { state: 'readOnly', reason: permissionReason },
      ...(effectivePermission.allowed ? {} : {
        conflict: {
          kind: permission.allowed ? 'unsupported' : 'identityConflict',
          blocking: true,
          message: effectivePermission.reason ?? 'Identity владельца или активность модуля не подтверждена.',
        },
      }),
      presentation: { metadataType: targetOwner.metadataType, moduleKind: kind, qualifiedName: row.qualifiedName, bslRoutineAnalysis: 'complete' },
      children,
    });
    moduleSnapshots.push({
      moduleId, targetRelativePath, sourceRelativePath,
      targetHash: targetFile!.hash, sourceHash: sourceFile!.hash,
      targetContent: target.source, sourceContent: source.source,
      rowId: row.id, moduleKind: propertyKind, sourceWitnesses: witnesses,
      routineCandidateIds: new Map(children.filter((child) => routineSelections.has(child.id)).map((child) => [child.label, child.id])),
    });
    comparisons.set(nodeId, createBslModuleComparisonReference({
      nodeId,
      moduleLabel: `${row.qualifiedName}: ${descriptor.label}`,
      leftFilePath: path.join(targetRoot.canonicalRootPath ?? targetRoot.rootPath, targetRelativePath),
      rightFilePath: path.join(incomingRoot.canonicalRootPath ?? incomingRoot.rootPath, sourceRelativePath),
      leftText: target.source,
      rightText: source.source,
    }));
  }
  if (targetOwner.metadataType === 'CommonCommand' && sourceOwner.metadataType === 'CommonCommand') {
    const command = await projectExtensionCommonCommandModule(input);
    nodes.push(...command.nodes);
    mergeableNodeIds.push(...command.mergeableNodeIds);
    for (const [id, selection] of command.routineSelections) {routineSelections.set(id, selection);}
    for (const [id, selection] of command.moduleSelections) {moduleSelections.set(id, selection);}
    moduleSnapshots.push(...command.moduleSnapshots);
    for (const [id, comparison] of command.comparisons) {comparisons.set(id, comparison);}
    diagnostics.push(...command.diagnostics);
  }
  if (targetOwner.metadataType !== 'CommonCommand' && sourceOwner.metadataType !== 'CommonCommand') {
    const nested = await projectExtensionNestedCommandModules(input);
    nodes.push(...nested.nodes);
    mergeableNodeIds.push(...nested.mergeableNodeIds);
    for (const [id, selection] of nested.routineSelections) {routineSelections.set(id, selection);}
    for (const [id, selection] of nested.moduleSelections) {moduleSelections.set(id, selection);}
    moduleSnapshots.push(...nested.moduleSnapshots);
    for (const [id, comparison] of nested.comparisons) {comparisons.set(id, comparison);}
    diagnostics.push(...nested.diagnostics);
  }
  return { nodes, mergeableNodeIds, routineSelections, moduleSelections, moduleSnapshots, comparisons, diagnostics };
}

async function projectExtensionNestedCommandModules(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly rightSnapshotId: string;
  readonly baseOwnerLookup: ExtensionBslBaseOwnerLookupContext;
}): Promise<ExtensionBslProjection> {
  const empty: ExtensionBslProjection = { nodes: [], mergeableNodeIds: [], routineSelections: new Map(), moduleSelections: new Map(), moduleSnapshots: [], comparisons: new Map(), diagnostics: [] };
  const targetOwner = input.row.target;
  const sourceOwner = input.row.incoming;
  if (input.targetRoot.rootKind !== 'cfe' || input.incomingRoot.rootKind !== 'cfe'
    || !targetOwner || !sourceOwner || input.row.action !== 'full-copy' || input.row.reason
    || targetOwner.identity?.ownership !== 'own' || sourceOwner.identity?.ownership !== 'own'
    || targetOwner.identity.type !== sourceOwner.identity.type
    || targetOwner.identity.uuid.toLowerCase() !== sourceOwner.identity.uuid.toLowerCase()
    || targetOwner.qualifiedName !== sourceOwner.qualifiedName
    || !targetOwner.descriptorContent || !sourceOwner.descriptorContent
    || !targetOwner.sidecarRelativePath || !sourceOwner.sidecarRelativePath) { return empty; }
  const targetRegistrations = readNestedCommandRegistrations(targetOwner.descriptorContent, targetOwner);
  const sourceRegistrations = readNestedCommandRegistrations(sourceOwner.descriptorContent, sourceOwner);
  if (!targetRegistrations || !sourceRegistrations) { return empty; }
  const targetByName = new Map(targetRegistrations.map((item) => [item.name.normalize('NFC'), item]));
  const sourceByName = new Map(sourceRegistrations.map((item) => [item.name.normalize('NFC'), item]));
  if (targetByName.size !== targetRegistrations.length || sourceByName.size !== sourceRegistrations.length) { return empty; }
  const result = { nodes: [] as CompareTreeNode[], mergeableNodeIds: [] as string[], routineSelections: new Map<string, import('./extensionLinkedDesignerBsl').ExtensionLinkedRoutineSelection>(), moduleSelections: new Map<string, ExtensionBslWholeModuleSelection>(), moduleSnapshots: [] as import('./extensionBslModuleTypes').ExtensionBslModuleSnapshot[], comparisons: new Map<string, BslModuleComparisonReference>(), diagnostics: [] as CompareMessage[] };
  for (const [key, targetCommand] of targetByName) {
    const sourceCommand = sourceByName.get(key);
    if (!sourceCommand) { continue; }
    const targetDescriptorPath = path.posix.join(targetOwner.sidecarRelativePath, 'Commands', `${targetCommand.name}.xml`);
    const sourceDescriptorPath = path.posix.join(sourceOwner.sidecarRelativePath, 'Commands', `${sourceCommand.name}.xml`);
    const targetDescriptor = exactFiles(targetOwner, targetDescriptorPath);
    const sourceDescriptor = exactFiles(sourceOwner, sourceDescriptorPath);
    if (targetDescriptor.length !== 1 || sourceDescriptor.length !== 1) { continue; }
    const [targetDescriptorContent, sourceDescriptorContent] = await Promise.all([
      captureIndexedFile(input.targetRoot, targetDescriptor[0]!), captureIndexedFile(input.incomingRoot, sourceDescriptor[0]!),
    ]);
    const targetCommandUuid = nestedCommandDescriptorUuid(targetDescriptorContent, targetCommand.name);
    const sourceCommandUuid = nestedCommandDescriptorUuid(sourceDescriptorContent, sourceCommand.name);
    if (!targetCommandUuid || !sourceCommandUuid || targetCommandUuid.toLowerCase() !== sourceCommandUuid.toLowerCase()) { continue; }
    const targetModulePath = path.posix.join(path.posix.dirname(targetDescriptorPath), targetCommand.name, 'Ext', 'CommandModule.bsl');
    const sourceModulePath = path.posix.join(path.posix.dirname(sourceDescriptorPath), sourceCommand.name, 'Ext', 'CommandModule.bsl');
    const targetFiles = exactFiles(targetOwner, targetModulePath);
    const sourceFiles = exactFiles(sourceOwner, sourceModulePath);
    if (targetFiles.length !== 1 || sourceFiles.length !== 1) { continue; }
    const moduleId = `extension:${input.row.id}:bsl:Command:${targetCommand.name}`;
    const nodeId = `bsl:module:${moduleId}`;
    const [target, source] = await Promise.all([
      captureModule(input.targetRoot, targetOwner, targetFiles[0]!, 'Command', moduleId),
      captureModule(input.incomingRoot, sourceOwner, sourceFiles[0]!, 'Command', moduleId),
    ]);
    if (!target || !source) { continue; }
    const witnesses = [...moduleWitnesses(input.row, COMMON_COMMAND_MODULE_DESCRIPTOR, input.baseOwnerLookup, targetFiles[0], sourceFiles[0]),
      { sourceId: input.targetRoot.sourceId, relativePath: targetDescriptorPath, expectedHash: targetDescriptor[0]!.hash, kind: 'file' as const },
      { sourceId: input.incomingRoot.sourceId, relativePath: sourceDescriptorPath, expectedHash: sourceDescriptor[0]!.hash, kind: 'file' as const }];
    const uniqueWitnesses = [...new Map(witnesses.map((w) => [`${w.sourceId}\0${w.relativePath}\0${w.kind ?? 'file'}`, w])).values()];
    const routineSelections = result.routineSelections;
    const children = buildExtensionBslRoutineNodes({ row: input.row, moduleId, descriptor: COMMON_COMMAND_MODULE_DESCRIPTOR,
      targetRoot: input.targetRoot, incomingRoot: input.incomingRoot, targetRelativePath: targetModulePath, sourceRelativePath: sourceModulePath,
      rightSnapshotId: input.rightSnapshotId, target, source, permission: { allowed: true }, witnesses: uniqueWitnesses, routineSelections });
    const diff = diffBslModules({ left: target.index, right: source.index });
    if (diff.nonRoutineChange) { children.push(diagnosticNode(`${nodeId}:nonroutine`, diff.nonRoutineChange.message)); }
    const moduleNode: CompareTreeNode = { id: nodeId, label: `${COMMON_COMMAND_MODULE_DESCRIPTOR.label}: ${targetCommand.name}`, kind: 'bslModule',
      status: targetFiles[0]!.hash === sourceFiles[0]!.hash ? 'equal' : 'changed', mergeable: false,
      mergeState: { state: 'readOnly', reason: 'Выберите безопасное изменение отдельной процедуры.' },
      presentation: { metadataType: targetOwner.metadataType, moduleKind: 'CommandModule', qualifiedName: `${input.row.qualifiedName}.Command.${targetCommand.name}`, bslRoutineAnalysis: 'complete' }, children };
    result.nodes.push(moduleNode);
    result.mergeableNodeIds.push(...children.filter((child) => routineSelections.has(child.id)).map((child) => child.id));
    result.moduleSnapshots.push({ moduleId, targetRelativePath: targetModulePath, sourceRelativePath: sourceModulePath, targetHash: targetFiles[0]!.hash, sourceHash: sourceFiles[0]!.hash,
      targetContent: target.source, sourceContent: source.source, rowId: input.row.id, moduleKind: 'CommandModule', sourceWitnesses: uniqueWitnesses,
      routineCandidateIds: new Map(children.filter((child) => routineSelections.has(child.id)).map((child) => [child.label, child.id])) });
    result.comparisons.set(nodeId, createBslModuleComparisonReference({ nodeId, moduleLabel: `${input.row.qualifiedName}.Command.${targetCommand.name}: ${COMMON_COMMAND_MODULE_DESCRIPTOR.label}`,
      leftFilePath: path.join(input.targetRoot.canonicalRootPath ?? input.targetRoot.rootPath, targetModulePath), rightFilePath: path.join(input.incomingRoot.canonicalRootPath ?? input.incomingRoot.rootPath, sourceModulePath), leftText: target.source, rightText: source.source }));
  }
  return result;
}

function readNestedCommandRegistrations(content: Buffer, owner: ExtensionIndexedObject): Array<{ name: string }> | undefined {
  try {
    const root = parseXmlDocument(content.toString('utf8')).root;
    const ownerElement = elementChildren(root)[0];
    if (namespaceUriForName(root) !== MDCLASSES_NAMESPACE
      || !ownerElement || ownerElement.localName !== (owner.descriptorRootTag ?? owner.metadataType)
      || namespaceUriForName(ownerElement) !== MDCLASSES_NAMESPACE) { return undefined; }
    const properties = elementChildren(ownerElement).filter((item) => item.localName === 'Properties');
    const names = properties.length === 1 ? elementChildren(properties[0]!).filter((item) => item.localName === 'Name') : [];
    if (properties.length !== 1 || namespaceUriForName(properties[0]!) !== MDCLASSES_NAMESPACE
      || names.length !== 1 || namespaceUriForName(names[0]!) !== MDCLASSES_NAMESPACE
      || textContent(names[0]!).trim().normalize('NFC') !== owner.name.normalize('NFC')) { return undefined; }
    const containers = elementChildren(ownerElement).filter((item) => item.localName === 'ChildObjects');
    if (containers.length > 1 || containers.length === 0 || namespaceUriForName(containers[0]!) !== MDCLASSES_NAMESPACE) { return []; }
    const commands = elementChildren(containers[0]!).filter((item) => item.localName === 'Command' && namespaceUriForName(item) === MDCLASSES_NAMESPACE);
    const result: Array<{ name: string }> = [];
    for (const command of commands) {
      const name = textContent(command).trim();
      if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') { return undefined; }
      result.push({ name });
    }
    return result;
  } catch { return undefined; }
}

function nestedCommandDescriptorUuid(content: Buffer | undefined, name: string): string | undefined {
  if (!content) { return undefined; }
  try {
    const root = parseXmlDocument(content.toString('utf8')).root; const children = elementChildren(root);
    if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MDCLASSES_NAMESPACE
      || children.length !== 1 || children[0]!.localName !== 'Command' || namespaceUriForName(children[0]!) !== MDCLASSES_NAMESPACE
      || /<(?:[\w.-]+:)?(?:ObjectBelonging|ExtendedConfigurationObject)\b/iu.test(content.toString('utf8'))) { return undefined; }
    const command = children[0]!; const actualUuid = command.attributes.find((item) => item.localName === 'uuid')?.value.trim();
    const props = elementChildren(command).filter((item) => item.localName === 'Properties');
    const names = props.length === 1 ? elementChildren(props[0]!).filter((item) => item.localName === 'Name') : [];
    if (props.length !== 1 || namespaceUriForName(props[0]!) !== MDCLASSES_NAMESPACE
      || names.length !== 1 || namespaceUriForName(names[0]!) !== MDCLASSES_NAMESPACE
      || textContent(names[0]!).trim().normalize('NFC') !== name.normalize('NFC')
      || !actualUuid || !isCanonicalMetadataUuid(actualUuid)) { return undefined; }
    return actualUuid;
  } catch { return undefined; }
}

function isCanonicalMetadataUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
    && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(value);
}

async function projectExtensionCommonCommandModule(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly rightSnapshotId: string;
  readonly baseOwnerLookup: ExtensionBslBaseOwnerLookupContext;
}): Promise<ExtensionBslProjection> {
  const empty: ExtensionBslProjection = {
    nodes: [], mergeableNodeIds: [], routineSelections: new Map(), moduleSelections: new Map(),
    moduleSnapshots: [], comparisons: new Map(), diagnostics: [],
  };
  const { row, targetRoot, incomingRoot } = input;
  const targetOwner = row.target;
  const sourceOwner = row.incoming;
  const targetIdentity = targetOwner?.identity;
  const sourceIdentity = sourceOwner?.identity;
  if (targetRoot.rootKind !== 'cfe' || incomingRoot.rootKind !== 'cfe'
    || targetOwner?.metadataType !== 'CommonCommand' || sourceOwner?.metadataType !== 'CommonCommand'
    || !targetOwner.descriptorRelativePath || !targetOwner.descriptorHash
    || !sourceOwner.descriptorRelativePath || !sourceOwner.descriptorHash
    || !targetIdentity || !sourceIdentity
    || targetIdentity.type !== 'CommonCommand' || sourceIdentity.type !== 'CommonCommand'
    || targetIdentity.ownership !== 'own' || sourceIdentity.ownership !== 'own'
    || targetIdentity.uuid.toLowerCase() !== sourceIdentity.uuid.toLowerCase()
    || targetOwner.qualifiedName !== sourceOwner.qualifiedName
    || targetOwner.qualifiedName !== row.qualifiedName
    || row.action !== 'full-copy' || row.reason) {
    return empty;
  }
  const targetRelativePath = moduleRelativePath(targetOwner, COMMON_COMMAND_MODULE_DESCRIPTOR);
  const sourceRelativePath = moduleRelativePath(sourceOwner, COMMON_COMMAND_MODULE_DESCRIPTOR);
  if (!targetRelativePath || !sourceRelativePath) {return empty;}
  const targetFiles = exactFiles(targetOwner, targetRelativePath);
  const sourceFiles = exactFiles(sourceOwner, sourceRelativePath);
  if (targetFiles.length > 1 || sourceFiles.length > 1) {
    const moduleId = `extension:${row.id}:bsl:CommandModule`;
    const nodeId = `bsl:module:${moduleId}`;
    const reason = 'Путь CommandModule CommonCommand неоднозначен; глубокое сравнение и перенос заблокированы.';
    return {
      ...empty,
      nodes: [moduleErrorNode(nodeId, moduleId, COMMON_COMMAND_MODULE_DESCRIPTOR.label, 'changed', reason)],
      diagnostics: [compareDiagnostic(reason, incomingRoot.sourceId, nodeId)],
    };
  }
  const targetFile = targetFiles[0];
  const sourceFile = sourceFiles[0];
  if (!targetFile || !sourceFile) {return empty;}

  const moduleId = `extension:${row.id}:bsl:CommandModule`;
  const nodeId = `bsl:module:${moduleId}`;
  const witnesses = moduleWitnesses(row, COMMON_COMMAND_MODULE_DESCRIPTOR, input.baseOwnerLookup, targetFile, sourceFile);
  const [target, source] = await Promise.all([
    captureModule(targetRoot, targetOwner, targetFile, 'Command', moduleId),
    captureModule(incomingRoot, sourceOwner, sourceFile, 'Command', moduleId),
  ]);
  if (!target || !source) {
    const reason = 'CommandModule CommonCommand изменился после индексации или не прошёл безопасный захват; глубокое сравнение заблокировано.';
    return {
      ...empty,
      nodes: [moduleErrorNode(nodeId, moduleId, COMMON_COMMAND_MODULE_DESCRIPTOR.label, 'changed', reason)],
      diagnostics: [compareDiagnostic(reason, incomingRoot.sourceId, nodeId)],
    };
  }
  const permission = moduleTransferPermission(row, input.baseOwnerLookup);
  if (!permission.allowed) {return empty;}
  const routineSelections = new Map<string, import('./extensionLinkedDesignerBsl').ExtensionLinkedRoutineSelection>();
  const children = buildExtensionBslRoutineNodes({
    row, moduleId, descriptor: COMMON_COMMAND_MODULE_DESCRIPTOR, targetRoot, incomingRoot,
    targetRelativePath, sourceRelativePath, rightSnapshotId: input.rightSnapshotId,
    target, source, permission, witnesses, routineSelections,
  });
  const mergeableNodeIds = children.filter((child) => routineSelections.has(child.id)).map((child) => child.id);
  if (target.decoratorError || source.decoratorError) {
    const reason = target.decoratorError ?? source.decoratorError!;
    children.unshift(diagnosticNode(`${nodeId}:decorator`, reason));
  }
  const diff = diffBslModules({ left: target.index, right: source.index });
  if (diff.nonRoutineChange) {children.push(diagnosticNode(`${nodeId}:nonroutine`, diff.nonRoutineChange.message));}
  for (const diagnostic of diff.diagnostics.filter((item) => item.blocking)) {
    children.push(diagnosticNode(`${nodeId}:parse:${children.length}`, diagnostic.message));
  }
  const status = targetFile.hash === sourceFile.hash ? 'equal' : 'changed';
  const nodes: CompareTreeNode[] = [{
    id: nodeId, label: COMMON_COMMAND_MODULE_DESCRIPTOR.label, kind: 'bslModule', status, mergeable: false,
    mergeState: { state: 'readOnly', reason: 'Выберите безопасное изменение отдельной процедуры.' },
    presentation: {
      metadataType: targetOwner.metadataType, moduleKind: 'CommandModule',
      qualifiedName: row.qualifiedName, bslRoutineAnalysis: 'complete',
    },
    children,
  }];
  const moduleSnapshots: import('./extensionBslModuleTypes').ExtensionBslModuleSnapshot[] = [{
    moduleId, targetRelativePath, sourceRelativePath,
    targetHash: targetFile.hash, sourceHash: sourceFile.hash,
    targetContent: target.source, sourceContent: source.source,
    rowId: row.id, moduleKind: 'CommandModule', sourceWitnesses: witnesses,
    routineCandidateIds: new Map(children.filter((child) => routineSelections.has(child.id)).map((child) => [child.label, child.id])),
  }];
  const comparisons = new Map<string, BslModuleComparisonReference>([[nodeId, createBslModuleComparisonReference({
    nodeId,
    moduleLabel: `${row.qualifiedName}: ${COMMON_COMMAND_MODULE_DESCRIPTOR.label}`,
    leftFilePath: path.join(targetRoot.canonicalRootPath ?? targetRoot.rootPath, targetRelativePath),
    rightFilePath: path.join(incomingRoot.canonicalRootPath ?? incomingRoot.rootPath, sourceRelativePath),
    leftText: target.source,
    rightText: source.source,
  })]]);
  return { nodes, mergeableNodeIds, routineSelections, moduleSelections: new Map(), moduleSnapshots, comparisons, diagnostics: [] };
}

function descriptorsByKind(descriptors: readonly MetadataStandardModuleDescriptor[]): Map<StandardModuleKind, MetadataStandardModuleDescriptor> {
  return new Map(descriptors.map((descriptor) => [descriptor.kind, descriptor]));
}

function moduleTransferPermission(
  row: ExtensionTransferRow,
  baseOwnerLookup: ExtensionBslBaseOwnerLookupContext,
): { allowed: boolean; reason?: string } {
  const target = row.target?.identity;
  const source = row.incoming?.identity;
  if (!target || !source || target.type !== source.type || row.target?.qualifiedName !== row.incoming?.qualifiedName) {
    return { allowed: false, reason: row.reason ?? 'Пара владельцев не имеет подтверждённой identity; BSL сравнение доступно только для чтения.' };
  }
  if (target.ownership === 'own' && source.ownership === 'own'
    && target.uuid.toLowerCase() === source.uuid.toLowerCase()
    && row.action === 'full-copy' && !row.reason) {return { allowed: true };}
  if (target.ownership === 'adopted' && source.ownership === 'adopted'
    && target.sourceUuid?.toLowerCase() === source.sourceUuid?.toLowerCase()
    && row.sameProvenBase === true && row.action === 'adopted-cfe-copy' && !row.reason
    && baseOwnerLookup.lookup(row.targetBase, target.type, target.sourceUuid).state === 'found'
    && baseOwnerLookup.lookup(row.incomingBase, source.type, source.sourceUuid).state === 'found') {return { allowed: true };}
  if (target.ownership !== source.ownership) {
    return { allowed: false, reason: 'Собственный и adopted владельцы образуют конфликт ownership; BSL diff доступен только для чтения.' };
  }
  return { allowed: false, reason: row.reason ?? 'UUID, anchor или общая доказанная base не подтверждены; BSL diff доступен только для чтения.' };
}

async function captureCommonBaseModule(
  row: ExtensionTransferRow,
  descriptor: MetadataStandardModuleDescriptor,
  moduleKind: SupportedBslModuleKind,
  moduleId: string,
  baseOwnerLookup: ExtensionBslBaseOwnerLookupContext,
): Promise<ExtensionBslBaseModule | undefined> {
  const leftRoot = row.targetBase;
  const rightRoot = row.incomingBase;
  if (!leftRoot || !rightRoot || leftRoot.rootKind !== 'cf' || rightRoot.rootKind !== 'cf') {return undefined;}
  const targetIdentity = row.target?.identity;
  const sourceIdentity = row.incoming?.identity;
  if (!targetIdentity || !sourceIdentity) {return undefined;}
  if (targetIdentity.ownership !== 'adopted' || sourceIdentity.ownership !== 'adopted') {return undefined;}
  const targetAnchor = targetIdentity.ownership === 'adopted' ? targetIdentity.sourceUuid : targetIdentity.uuid;
  const sourceAnchor = sourceIdentity.ownership === 'adopted' ? sourceIdentity.sourceUuid : sourceIdentity.uuid;
  if (!targetAnchor || targetAnchor.toLowerCase() !== sourceAnchor?.toLowerCase()
    || leftRoot.configurationHash !== rightRoot.configurationHash
    || leftRoot.configurationUuid?.toLowerCase() !== rightRoot.configurationUuid?.toLowerCase()) {return undefined;}
  const leftMatch = baseOwnerLookup.lookup(leftRoot, targetIdentity.type, targetAnchor);
  const rightMatch = baseOwnerLookup.lookup(rightRoot, sourceIdentity.type, sourceAnchor);
  const leftOwner = leftMatch.state === 'found' ? leftMatch.owner : undefined;
  const rightOwner = rightMatch.state === 'found' ? rightMatch.owner : undefined;
  if (!leftOwner || !rightOwner || !leftOwner.descriptorHash || leftOwner.descriptorHash !== rightOwner.descriptorHash) {return undefined;}
  const leftRelative = moduleRelativePath(leftOwner, descriptor);
  const rightRelative = moduleRelativePath(rightOwner, descriptor);
  if (!leftRelative || !rightRelative) {return undefined;}
  const leftFiles = exactFiles(leftOwner, leftRelative);
  const rightFiles = exactFiles(rightOwner, rightRelative);
  if (leftFiles.length > 1 || rightFiles.length > 1) {
    return { root: leftRoot, owner: leftOwner, proofReason: 'Общий base содержит неоднозначный путь стандартного BSL-модуля.' };
  }
  const leftFile = leftFiles[0];
  const rightFile = rightFiles[0];
  if (!leftFile && !rightFile) {return { root: leftRoot, owner: leftOwner, moduleMissing: true };}
  if (!leftFile || !rightFile) {
    return { root: leftRoot, owner: leftOwner, proofReason: 'BSL-модуль присутствует только в одной версии общей base; автоматический перенос заблокирован.' };
  }
  if (leftFile.hash !== rightFile.hash) {
    return { root: leftRoot, owner: leftOwner, proofReason: 'BSL-модули общей base различаются; автоматический перенос заблокирован.' };
  }
  const [left, right] = await Promise.all([
    captureModule(leftRoot, leftOwner, leftFile, moduleKind, moduleId),
    captureModule(rightRoot, rightOwner, rightFile, moduleKind, moduleId),
  ]);
  return left && right
    ? { root: leftRoot, owner: leftOwner, module: left }
    : { root: leftRoot, owner: leftOwner, proofReason: 'Не удалось одинаково захватить BSL-модуль общей base.' };
}

async function captureModule(
  root: ExtensionMetadataIndex,
  owner: ExtensionIndexedObject,
  file: ExtensionIndexedObject['sidecarFiles'][number],
  moduleKind: SupportedBslModuleKind,
  moduleId: string,
): Promise<ExtensionBslCapturedModule | undefined> {
  const content = await captureIndexedFile(root, file);
  if (!content) {return undefined;}
  const source = content.toString('utf8');
  const identity: BslModuleIdentity = {
    sourceId: root.sourceId, side: root.side,
    filePath: path.join(root.canonicalRootPath ?? root.rootPath, file.relativePath),
    configRoot: root.canonicalRootPath ?? root.rootPath,
    metadataType: owner.metadataType, objectName: owner.name, moduleKind, moduleId,
    displayName: `${owner.qualifiedName} / ${file.relativePath}`,
  };
  const index = indexBslModuleSource({ identity, source });
  try {
    const decorators = new Map<string, import('./extensionBslModuleTypes').ExtensionBslDecoratorIdentity>();
    for (const block of scanBslInterceptorBlocks(source)) {
      if (decorators.has(block.method.normalizedName)) {throw new Error(`Для процедуры «${block.method.name}» обнаружено несколько декораторов перехватчика.`);}
      decorators.set(block.method.normalizedName, {
        kind: block.interceptorKind,
        targetMethod: block.targetMethodName.normalize('NFC').toLocaleLowerCase('en-US'),
      });
    }
    return { file, content, source, index, decorators };
  } catch (error) {
    return { file, content, source, index, decorators: new Map(), decoratorError: error instanceof Error ? error.message : String(error) };
  }
}

async function captureIndexedFile(root: ExtensionMetadataIndex, file: ExtensionIndexedObject['sidecarFiles'][number]): Promise<Buffer | undefined> {
  const absolutePath = path.join(root.canonicalRootPath ?? root.rootPath, file.relativePath);
  const snapshot = await captureMergePath(absolutePath, { retainContent: true }).catch(() => undefined);
  return snapshot?.state === 'file' && snapshot.hash === file.hash && snapshot.contentBase64 !== undefined
    ? Buffer.from(snapshot.contentBase64, 'base64') : undefined;
}

function moduleRelativePath(owner: ExtensionIndexedObject, descriptor: Pick<MetadataStandardModuleDescriptor, 'fileName'>): string | undefined {
  return owner.sidecarRelativePath
    ? path.posix.join(owner.sidecarRelativePath.replace(/\\/gu, '/'), 'Ext', descriptor.fileName)
    : undefined;
}

function exactFiles(owner: ExtensionIndexedObject, relativePath: string): ExtensionIndexedObject['sidecarFiles'][number][] {
  const expected = normalizeRelative(relativePath);
  return owner.sidecarFiles.filter((file) => normalizeRelative(file.relativePath) === expected);
}

function normalizeRelative(value: string): string {
  const normalized = value.replace(/\\/gu, '/');
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
}

function moduleWitnesses(
  row: ExtensionTransferRow,
  descriptor: Pick<MetadataStandardModuleDescriptor, 'fileName'>,
  baseOwnerLookup: ExtensionBslBaseOwnerLookupContext,
  targetModule?: ExtensionIndexedObject['sidecarFiles'][number],
  sourceModule?: ExtensionIndexedObject['sidecarFiles'][number],
): MergeFileWitness[] {
  const witnesses: MergeFileWitness[] = [];
  const adoptedPair = row.target?.identity?.ownership === 'adopted' && row.incoming?.identity?.ownership === 'adopted';
  const witnessRoots = adoptedPair
    ? [row.targetRoot, row.incomingRoot, row.targetBase, row.incomingBase]
    : [row.targetRoot, row.incomingRoot];
  for (const root of witnessRoots) {
    if (root?.configurationHash) {witnesses.push({ sourceId: root.sourceId, relativePath: 'Configuration.xml', expectedHash: root.configurationHash, kind: 'file' });}
  }
  for (const object of [row.target, row.incoming]) {
    if (object?.descriptorRelativePath && object.descriptorHash) {
      witnesses.push({ sourceId: object.sourceId, relativePath: object.descriptorRelativePath, expectedHash: object.descriptorHash, kind: 'file' });
    }
  }
  if (adoptedPair) {
    for (const [root, identity] of [
      [row.targetBase, row.target?.identity],
      [row.incomingBase, row.incoming?.identity],
    ] as const) {
      if (!root || !identity) {continue;}
      const lookup = baseOwnerLookup.lookup(root, identity.type, identity.sourceUuid);
      const owner = lookup.state === 'found' ? lookup.owner : undefined;
      if (owner?.descriptorRelativePath && owner.descriptorHash) {
        witnesses.push({ sourceId: root.sourceId, relativePath: owner.descriptorRelativePath, expectedHash: owner.descriptorHash, kind: 'file' });
        const relativePath = moduleRelativePath(owner, descriptor);
        const files = relativePath ? exactFiles(owner, relativePath) : [];
        if (relativePath && files.length <= 1) {
          witnesses.push({
            sourceId: root.sourceId,
            relativePath,
            expectedHash: files[0]?.hash ?? MISSING_TARGET_HASH,
            kind: 'file',
          });
        }
      }
    }
  }
  if (targetModule) {witnesses.push({ sourceId: row.targetRoot.sourceId, relativePath: targetModule.relativePath, expectedHash: targetModule.hash, kind: 'file' });}
  if (sourceModule) {witnesses.push({ sourceId: row.incomingRoot.sourceId, relativePath: sourceModule.relativePath, expectedHash: sourceModule.hash, kind: 'file' });}
  const unique = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {unique.set(`${witness.sourceId}\0${witness.relativePath}\0${witness.kind ?? 'file'}`, witness);}
  return [...unique.values()];
}

function unpairedTransferReason(content: Buffer): string | undefined {
  return hasChangeAndValidateDecorator(content)
    ? 'Перехват ИзменениеИКонтроль требует доказательства базового BSL-модуля и конкретного метода; без полного proof перенос заблокирован.'
    : undefined;
}

function adoptedSourceModuleStateReason(
  owner: ExtensionIndexedObject,
  root: ExtensionMetadataIndex,
  moduleKind: CfeModuleKind,
): string | undefined {
  if (owner.identity?.ownership !== 'adopted' || !root.formatVersion) {return undefined;}
  if (!owner.descriptorContent) {return 'Не удалось проверить PropertyState источника для стандартного модуля CFE.';}
  try {
    validateCfeModulePropertyState(owner.descriptorContent.toString('utf8'), owner.metadataType, moduleKind, root.formatVersion);
    return undefined;
  } catch (error) {
    return `PropertyState источника стандартного модуля неоднозначен: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function adoptedTargetModuleStateReason(
  owner: ExtensionIndexedObject,
  root: ExtensionMetadataIndex,
  moduleKind: CfeModuleKind,
): string | undefined {
  if (owner.identity?.ownership !== 'adopted' || !root.formatVersion) {return undefined;}
  if (!owner.descriptorContent) {return 'Не удалось проверить PropertyState целевого стандартного модуля CFE.';}
  try {
    validateCfeModulePropertyState(owner.descriptorContent.toString('utf8'), owner.metadataType, moduleKind, root.formatVersion);
    return undefined;
  } catch (error) {
    return `PropertyState целевого стандартного модуля неоднозначен: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function adoptedTargetModuleStateUpdateReason(
  owner: ExtensionIndexedObject,
  root: ExtensionMetadataIndex,
  moduleKind: CfeModuleKind,
): string | undefined {
  if (owner.identity?.ownership !== 'adopted' || !root.formatVersion) {return undefined;}
  if (!owner.descriptorContent) {return 'Не удалось захватить owner descriptor для атомарного обновления PropertyState.';}
  try {
    ensureCfeModulePropertyState(owner.descriptorContent.toString('utf8'), owner.metadataType, moduleKind, root.formatVersion);
    return undefined;
  } catch (error) {
    return `Не удалось безопасно подготовить PropertyState целевого модуля: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function moduleErrorNode(nodeId: string, moduleId: string, label: string, status: CompareTreeNode['status'], reason: string): CompareTreeNode {
  return {
    id: nodeId, label, kind: 'bslModule', status, mergeable: false,
    mergeState: { state: 'readOnly', reason }, conflict: { kind: 'unsupported', blocking: true, message: reason },
    presentation: { qualifiedName: moduleId, bslRoutineAnalysis: 'partial' }, children: [],
  };
}

function diagnosticNode(id: string, reason: string): CompareTreeNode {
  return {
    id: `bsl:diagnostic:${encodeURIComponent(id)}`, label: reason, kind: 'diagnostic', status: 'changed',
    mergeable: false, mergeState: { state: 'blocked', reason }, conflict: { kind: 'bslParse', blocking: true, message: reason }, children: [],
  };
}

function compareDiagnostic(message: string, sourceId: string, nodeId?: string): CompareMessage {
  return { severity: 'error', code: 'EXTENSION_BSL_COMPARE_BLOCKED', phase: 'compare', sourceId, nodeId, blocking: true, suggestedAction: message };
}
