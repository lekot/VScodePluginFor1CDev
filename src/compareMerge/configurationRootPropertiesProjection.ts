import * as path from 'path';

import { getPropertyLabel } from '../constants/propertyLabels';
import type { CompareTreeNode, CompareTreeStatus } from './compareTreeTypes';
import type { CompareMessage } from './domain/compareContracts';
import { buildXmlAdapterResult, type XmlElementKindInput, type XmlElementNode } from './adapters/semanticXml/semanticXmlAdapter';
import type { AdapterCompareInput, ConfigurationInventory, ExecutableCandidateFactory, MetadataObjectUnit, XmlPatchPayload } from './adapters/mergeAdapter';
import { normalizeQNameValue, normalizeReferenceValue, namespaceUriForName } from './adapters/semanticXml/semanticXmlIdentity';
import { parseXmlAddressPointer } from './xml/xmlAddress';
import { captureXmlSubtree, elementChildren, parseXmlDocument, textContent, type XmlElement } from './xml/xmlDom';
import { configurationRootPropertyNamespaces, isConfigurationRootWritablePair } from './configurationRootPropertiesPolicy';
import type {
  ConfigurationRootPropertiesInput,
  ConfigurationRootPropertiesProjection,
  ConfigurationRootPropertiesSideSnapshot,
  ConfigurationRootPropertyPolicy,
  ConfigurationRootWritableField,
  ConfigurationRootReferenceCatalog,
  ConfigurationRootReferenceDescriptor,
  ConfigurationRootPropertySelection,
} from './configurationRootPropertiesTypes';
import { alignConfigurationRootSourceIdentity } from './configurationRootPropertiesCapture';

export const CONFIGURATION_ROOT_PROPERTIES_GROUP_ID = 'configurationRootProperties:group';
export const CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX = 'configurationRootProperties:';

const MD_CLASSES = configurationRootPropertyNamespaces.mdClasses;
const CORE = configurationRootPropertyNamespaces.core;
const READABLE = configurationRootPropertyNamespaces.readable;
const APPLICATION = configurationRootPropertyNamespaces.application;
const XSI = configurationRootPropertyNamespaces.xsi;
const LOCAL_STRING_FIELDS = new Set<ConfigurationRootWritableField>([
  'Synonym', 'BriefInformation', 'DetailedInformation', 'Copyright', 'VendorInformationAddress', 'ConfigurationInformationAddress',
]);
const UNORDERED_COLLECTION_FIELDS = new Set<ConfigurationRootWritableField>(['DefaultRoles', 'UsePurposes', 'UsedMobileApplicationFunctionalities']);

interface RootSideFields {
  readonly root: XmlElement;
  readonly configuration: XmlElement;
  readonly properties: XmlElement;
  readonly byName: ReadonlyMap<string, readonly XmlElement[]>;
}

interface ValidatedRootItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

interface FieldValidation {
  readonly valid: boolean;
  readonly reason?: string;
  readonly items?: readonly ValidatedRootItem[];
  readonly references?: readonly string[];
}

interface RootFieldProfile {
  readonly name: string;
  readonly policy?: ConfigurationRootPropertyPolicy;
  readonly target?: XmlElement;
  readonly source?: XmlElement;
  readonly writable: boolean;
  readonly reason?: string;
  readonly targetValidation?: FieldValidation;
  readonly sourceValidation?: FieldValidation;
}

export async function projectConfigurationRootProperties(
  input: ConfigurationRootPropertiesInput,
): Promise<ConfigurationRootPropertiesProjection> {
  const diagnostics: CompareMessage[] = [];
  const selectionsByNodeId = new Map<string, ConfigurationRootPropertySelection>();
  const targetSide = parseRootSide(input.target.adapterViewXml);
  const sourceSide = parseRootSide(input.source.adapterViewXml);
  const rootRows = identityNodes(input.target, input.source);
  if (!targetSide || !sourceSide || !input.target.propertiesValid || !input.source.propertiesValid) {
    const reason = input.target.propertiesReason ?? input.source.propertiesReason ?? 'Корневая идентичность Configuration.xml не подтверждена.';
    diagnostics.push(rootDiagnostic(input.source, reason));
    return {
      nodes: [propertiesGroup([...rootRows], input.target.filePath)],
      selectionsByNodeId,
      target: input.target,
      source: input.source,
      references: input.references,
      diagnostics,
    };
  }

  const fields = profileRootFields(input, targetSide, sourceSide, diagnostics);
  const writableFields = new Set(fields.filter((field) => field.writable).map((field) => field.name));
  const fieldNodes = new Map<string, CompareTreeNode>();
  if (writableFields.size > 0) {
    const alignedSource = alignConfigurationRootSourceIdentity(input.source, input.target);
    if (!alignedSource) {
      diagnostics.push(rootDiagnostic(input.source, 'Не удалось выровнять только идентичность корневой Configuration.xml для сравнения.'));
    } else {
      const compareInput = adapterInput(input, input.target.adapterViewXml, alignedSource);
      const result = buildXmlAdapterResult(compareInput, {
        adapterKind: 'metadataXml',
        rootLabel: 'Корневые свойства',
        rootKind: 'configurationRootPropertiesAdapter',
        nodeIdPrefix: CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX + 'adapter',
        targetFilePath: input.target.filePath,
        sourceFilePath: input.source.filePath,
        semanticKind: 'metadataXml',
        knownComplexElement: ({ element, parent }) => isKnownRootFieldElement(element, parent, writableFields),
        elementIdentityKey: (context) => rootElementIdentityKey(context, writableFields),
        elementLabel: (context) => rootElementLabel(context, writableFields),
      });
      diagnostics.push(...result.diagnostics);
      for (const node of directRootPropertyNodes(result.nodes)) {
        const fieldName = rootPropertyNameFromNode(node);
        if (!fieldName || !writableFields.has(fieldName)) {continue;}
        const profile = fields.find((candidate) => candidate.name === fieldName);
        const policy = profile?.policy;
        if (!profile || !policy) {continue;}
        const sourceKeys = new Set((profile.sourceValidation?.items ?? []).map((item) => item.key));
        const targetOnlyLocalStringKeys = policy.shape === 'LocalString'
          ? new Set((profile.targetValidation?.items ?? []).filter((item) => !sourceKeys.has(item.key)).map((item) => item.key))
          : new Set<string>();
        const transformed = transformRootPropertyNode({
          node,
          fieldName,
          policy,
          targetOnlyLocalStringKeys,
          input,
          candidateFactories: result.candidateFactories,
          selectionsByNodeId,
        });
        if (transformed) {fieldNodes.set(fieldName, propertyFieldNode(fieldName, transformed, input.target.filePath));}
      }
    }
  }

  for (const field of fields) {
    if (field.writable) {continue;}
    const node = readOnlyFieldNode(field, input);
    if (node) {fieldNodes.set(field.name, node);}
  }
  for (const field of fields) {
    if (!field.writable || !field.policy || !field.targetValidation?.items) {continue;}
    const sourceKeys = new Set((field.sourceValidation?.items ?? []).map((item) => item.key));
    const presentKeys = new Set(collectItemKeys(fieldNodes.get(field.name), selectionsByNodeId));
    for (const item of field.targetValidation.items) {
      if (sourceKeys.has(item.key) || presentKeys.has(item.key)) {continue;}
      const id = `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}${field.name}:preserved:${encodeURIComponent(item.key)}`;
      const preserved: CompareTreeNode = {
        id,
        label: item.label,
        kind: 'configurationRootPropertyItem',
        status: 'leftOnly',
        leftValue: item.value,
        rightValue: '',
        mergeable: false,
        payloadRef: `configurationRootProperty:${field.name}`,
        mergeState: { state: 'readOnly', reason: 'Элемент отсутствует в source и сохраняется в целевой конфигурации.', targetFilePath: input.target.filePath },
        children: [],
      };
      const parent = fieldNodes.get(field.name);
      if (parent) {parent.children.push(preserved);}
      else {fieldNodes.set(field.name, propertyFieldNode(field.name, preserved, input.target.filePath));}
    }
  }

  for (const field of fields) {
    const node = fieldNodes.get(field.name);
    if (node) {rootRows.push(node);}
  }
  return {
    nodes: [propertiesGroup(rootRows, input.target.filePath)],
    selectionsByNodeId,
    target: input.target,
    source: input.source,
    references: input.references,
    diagnostics,
  };
}

export function isConfigurationRootPropertiesNodeId(nodeId: string): boolean {
  return nodeId.startsWith(CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX);
}

function profileRootFields(
  input: ConfigurationRootPropertiesInput,
  targetSide: RootSideFields,
  sourceSide: RootSideFields,
  diagnostics: CompareMessage[],
): RootFieldProfile[] {
  const names = new Set([...targetSide.byName.keys(), ...sourceSide.byName.keys()]);
  const result: RootFieldProfile[] = [];
  const policyNames = new Map(input.policies.map((policy) => [policy.name, policy]));
  for (const name of names) {
    if (name === 'Name' || name === 'ObjectBelonging' || name === 'ConfigurationExtensionPurpose') {continue;}
    const targetMatches = targetSide.byName.get(name) ?? [];
    const sourceMatches = sourceSide.byName.get(name) ?? [];
    const target = targetMatches.length === 1 ? targetMatches[0] : undefined;
    const source = sourceMatches.length === 1 ? sourceMatches[0] : undefined;
    const policy = policyNames.get(name as ConfigurationRootWritableField);
    let reason: string | undefined;
    let targetValidation: FieldValidation | undefined;
    let sourceValidation: FieldValidation | undefined;
    if (targetMatches.length > 1 || sourceMatches.length > 1) {
      reason = 'Поле свойства Configuration.xml повторяется; автоматическое сопоставление отключено.';
    } else if (!target || !source) {
      reason = 'Поле присутствует только с одной стороны; добавление и удаление корневого свойства не разрешено.';
    } else if (!policy) {
      reason = 'Поле отсутствует в закрытой матрице корневых свойств.';
    } else if (!isConfigurationRootWritablePair(policy, input.target.rootKind, input.target.formatVersion, input.source.rootKind, input.source.formatVersion)) {
      reason = 'Для этой пары типов и форматов поле доступно только для чтения.';
    } else if (namespaceUriForName(target) !== MD_CLASSES || namespaceUriForName(source) !== MD_CLASSES) {
      reason = 'Поле использует неподдерживаемый namespace.';
    } else {
      targetValidation = validateField(policy, target, input.target.rootKind, input.target.formatVersion);
      sourceValidation = validateField(policy, source, input.source.rootKind, input.source.formatVersion);
      if (!targetValidation.valid || !sourceValidation.valid) {
        reason = targetValidation.reason ?? sourceValidation.reason ?? 'Форма корневого поля не подтверждена.';
      } else if (policy.referenceTargetType && !referencesAreAvailable(input.references, policy.referenceTargetType, targetValidation.references ?? [], 'target')) {
        reason = 'Существующая целевая ссылка не подтверждена зарегистрированным объектом метаданных.';
      } else if (policy.referenceTargetType && !referencesAreAvailable(input.references, policy.referenceTargetType, sourceValidation.references ?? [], 'source')) {
        reason = 'Входящая ссылка не подтверждена целевым, базовым или выбранным объектом метаданных.';
      }
    }
    const writable = !reason && Boolean(target && source && policy && targetValidation?.valid && sourceValidation?.valid);
    if (reason && (targetMatches.length > 0 || sourceMatches.length > 0)) {
      diagnostics.push(rootDiagnostic(input.source, `${name}: ${reason}`));
    }
    result.push({ name, policy, target, source, writable, reason, targetValidation, sourceValidation });
  }
  return result;
}

function validateField(
  policy: ConfigurationRootPropertyPolicy,
  element: XmlElement,
  rootKind: ConfigurationRootPropertiesSideSnapshot['rootKind'],
  formatVersion: string,
): FieldValidation {
  if (hasNonNamespaceAttributes(element)) {return invalidField('Поле содержит неподдерживаемые атрибуты.');}
  if (policy.shape === 'scalar' || policy.shape === 'enum' || policy.shape === 'reference') {
    if (elementChildren(element).length > 0 || hasNonNamespaceAttributes(element)) {
      return invalidField('Ожидалось простое значение без вложенных элементов и атрибутов.');
    }
    const value = textContent(element);
    if (policy.shape === 'enum') {
      const domain = policy.enumValuesByRootKind?.[rootKind];
      if (!domain || !domain.includes(value.trim()) || value !== value.trim()) {return invalidField('Значение перечисления неизвестно для текущего root kind/format.');}
    }
    if (policy.name === 'IncludeHelpInContents' || policy.name === 'UseManagedFormInOrdinaryApplication' || policy.name === 'UseOrdinaryFormInManagedApplication') {
      if (value !== 'true' && value !== 'false') {return invalidField('Булево значение должно быть строго true или false.');}
    }
    if (policy.name === 'NamePrefix' && value.length > 0 && !/^[\p{L}_][\p{L}\p{N}_]{0,79}$/u.test(value)) {
      return invalidField('Префикс имени не соответствует допустимому идентификатору.');
    }
    if (policy.shape === 'reference') {
      const qualifiedName = value.trim();
      const expectedPrefix = `${policy.referenceTargetType}.`;
      if (!qualifiedName.startsWith(expectedPrefix) || qualifiedName.length <= expectedPrefix.length || value !== value.trim()) {
        return invalidField(`Ожидалась ссылка вида ${expectedPrefix}<Имя>.`);
      }
      return { valid: true, references: [qualifiedName] };
    }
    return { valid: true };
  }

  if (policy.shape === 'LocalString') {return validateLocalString(element);}
  if (policy.shape === 'referenceCollection') {return validateDefaultRoles(element);}
  if (policy.shape === 'enumCollection') {return validateUsePurposes(policy, element, rootKind);}
  return validateMobileFunctionalities(policy, element, rootKind, formatVersion);
}

function validateLocalString(element: XmlElement): FieldValidation {
  if (hasNonNamespaceAttributes(element)) {return invalidField('LocalString содержит неподдерживаемые атрибуты.');}
  const items: ValidatedRootItem[] = [];
  const keys = new Set<string>();
  for (const child of elementChildren(element)) {
    if (child.localName !== 'item' || namespaceUriForName(child) !== CORE || hasNonNamespaceAttributes(child)) {
      return invalidField('LocalString содержит неизвестный элемент или namespace.');
    }
    const lang = uniqueChild(child, 'lang', CORE);
    const content = uniqueChild(child, 'content', CORE);
    const children = elementChildren(child);
    if (!lang || !content || children.length !== 2 || elementChildren(lang).length > 0 || elementChildren(content).length > 0 ||
        hasNonNamespaceAttributes(lang) || hasNonNamespaceAttributes(content)) {
      return invalidField('LocalString item должен содержать ровно один v8:lang и v8:content.');
    }
    const language = textContent(lang);
    if (language !== language.trim() || !/^[A-Za-z0-9-]{1,32}$/u.test(language)) {return invalidField('Код языка LocalString некорректен.');}
    const key = language.toLocaleLowerCase('en-US');
    if (keys.has(key)) {return invalidField('Код языка LocalString повторяется.');}
    keys.add(key);
    items.push({ key, label: language, value: textContent(content) });
  }
  return { valid: true, items };
}

function validateDefaultRoles(element: XmlElement): FieldValidation {
  if (hasNonNamespaceAttributes(element)) {return invalidField('DefaultRoles содержит неподдерживаемые атрибуты.');}
  const items: ValidatedRootItem[] = [];
  const keys = new Set<string>();
  const references: string[] = [];
  for (const item of elementChildren(element)) {
    if (item.localName !== 'Item' || namespaceUriForName(item) !== READABLE || elementChildren(item).length > 0 ||
        !hasOnlyExpandedType(item, READABLE, 'MDObjectRef')) {
      return invalidField('DefaultRoles содержит некорректный xr:Item/xsi:type MDObjectRef.');
    }
    const qualifiedName = textContent(item).trim();
    if (!qualifiedName.startsWith('Role.') || qualifiedName.length <= 'Role.'.length || textContent(item) !== qualifiedName) {
      return invalidField('DefaultRoles item должен содержать ссылку Role.<Имя>.');
    }
    const key = qualifiedName.toLocaleLowerCase('en-US');
    if (keys.has(key)) {return invalidField('Квалифицированная ссылка Role повторяется в DefaultRoles.');}
    keys.add(key);
    references.push(qualifiedName);
    items.push({ key, label: qualifiedName, value: qualifiedName });
  }
  return { valid: true, items, references };
}

function validateUsePurposes(policy: ConfigurationRootPropertyPolicy, element: XmlElement, rootKind: 'cf' | 'cfe'): FieldValidation {
  if (rootKind === 'cfe') {return invalidField('Для CFE UsePurposes остаётся доступным только для чтения в начальной матрице.');}
  if (hasNonNamespaceAttributes(element)) {return invalidField('UsePurposes содержит неподдерживаемые атрибуты.');}
  const domain = policy.enumValuesByRootKind?.[rootKind] ?? [];
  const items: ValidatedRootItem[] = [];
  const keys = new Set<string>();
  for (const value of elementChildren(element)) {
    if (value.localName !== 'Value' || namespaceUriForName(value) !== CORE || elementChildren(value).length > 0 ||
        !hasOnlyExpandedType(value, APPLICATION, 'ApplicationUsePurpose')) {
      return invalidField('UsePurposes содержит некорректный v8:Value/xsi:type ApplicationUsePurpose.');
    }
    const enumValue = textContent(value).trim();
    if (textContent(value) !== enumValue || !domain.includes(enumValue)) {return invalidField('UsePurposes содержит значение вне закрытого домена.');}
    if (keys.has(enumValue)) {return invalidField('Значение UsePurposes повторяется.');}
    keys.add(enumValue);
    items.push({ key: enumValue, label: enumValue, value: enumValue });
  }
  return { valid: true, items };
}

function validateMobileFunctionalities(
  policy: ConfigurationRootPropertyPolicy,
  element: XmlElement,
  rootKind: 'cf' | 'cfe',
  formatVersion: string,
): FieldValidation {
  if (hasNonNamespaceAttributes(element)) {return invalidField('UsedMobileApplicationFunctionalities содержит неподдерживаемые атрибуты.');}
  const domain = policy.enumValuesByRootKind?.[rootKind] ?? [];
  const items: ValidatedRootItem[] = [];
  const keys = new Set<string>();
  for (const functionality of elementChildren(element)) {
    if (functionality.localName !== 'functionality' || namespaceUriForName(functionality) !== APPLICATION || hasNonNamespaceAttributes(functionality)) {
      return invalidField('UsedMobileApplicationFunctionalities содержит неизвестный элемент или namespace.');
    }
    const nameElement = uniqueChild(functionality, 'functionality', APPLICATION);
    const useElement = uniqueChild(functionality, 'use', APPLICATION);
    if (!nameElement || !useElement || elementChildren(nameElement).length > 0 || elementChildren(useElement).length > 0 ||
        elementChildren(functionality).length !== 2 || hasNonNamespaceAttributes(nameElement) || hasNonNamespaceAttributes(useElement)) {
      return invalidField('Функциональность должна содержать ровно имя и app:use.');
    }
    const name = textContent(nameElement).trim();
    const enabled = textContent(useElement);
    if (textContent(nameElement) !== name || !domain.includes(name) || (name === 'TextToSpeech' && Number(formatVersion.slice(2)) < 20) ||
        (enabled !== 'true' && enabled !== 'false')) {
      return invalidField('Функциональность содержит неизвестное имя или нестрогое app:use значение.');
    }
    const key = name.toLocaleLowerCase('en-US');
    if (keys.has(key)) {return invalidField('Имя функциональности повторяется.');}
    keys.add(key);
    items.push({ key, label: name, value: enabled });
  }
  return { valid: true, items };
}

function hasExpandedType(element: XmlElement, expectedNamespace: string, expectedLocalName: string): boolean {
  const attributes = element.attributes.filter((attribute) => attribute.localName === 'type');
  if (attributes.length !== 1 || namespaceUriForName(element, attributes[0]!.name, true) !== XSI) {return false;}
  return normalizeQNameValue(attributes[0]!.value, element) === `{${expectedNamespace}}${expectedLocalName}`;
}

function hasOnlyExpandedType(element: XmlElement, expectedNamespace: string, expectedLocalName: string): boolean {
  const attributes = element.attributes.filter((attribute) => attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:'));
  return attributes.length === 1 && hasExpandedType(element, expectedNamespace, expectedLocalName);
}

function uniqueChild(parent: XmlElement, localName: string, namespace: string): XmlElement | undefined {
  const matches = elementChildren(parent).filter((child) => child.localName === localName);
  return matches.length === 1 && namespaceUriForName(matches[0]!) === namespace ? matches[0] : undefined;
}

function hasNonNamespaceAttributes(element: XmlElement): boolean {
  return element.attributes.some((attribute) => attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:'));
}

function invalidField(reason: string): FieldValidation {
  return { valid: false, reason };
}

function referencesAreAvailable(
  catalog: ConfigurationRootReferenceCatalog,
  metadataType: 'Language' | 'Role',
  qualifiedNames: readonly string[],
  side: 'target' | 'source',
): boolean {
  for (const name of qualifiedNames) {
    const target = typedDescriptors(catalog.target, name, metadataType);
    const base = typedDescriptors(catalog.provenBase, name, metadataType);
    const incoming = side === 'source' ? typedDescriptors(catalog.incoming, name, metadataType) : [];
    if (target.length === 1 || (!target.length && base.length === 1) || (!target.length && !base.length && incoming.length === 1)) {continue;}
    return false;
  }
  return true;
}

function typedDescriptors(
  catalog: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>,
  qualifiedName: string,
  metadataType: 'Language' | 'Role',
): readonly ConfigurationRootReferenceDescriptor[] {
  return (catalog.get(normalizeReferenceValue(qualifiedName)) ?? []).filter((descriptor) => descriptor.metadataType === metadataType);
}

function adapterInput(input: ConfigurationRootPropertiesInput, left: string, right: string): AdapterCompareInput {
  const targetObject = rootObjectUnit(input.target);
  const sourceObject = rootObjectUnit(input.source);
  const leftInventory: ConfigurationInventory = { rootPath: input.target.rootPath, objects: [], artifactsByObjectId: new Map() };
  const rightInventory: ConfigurationInventory = { rootPath: input.source.rootPath, objects: [], artifactsByObjectId: new Map() };
  return {
    strategy: input.strategy,
    leftInventory,
    rightInventory,
    match: { left: targetObject, right: sourceObject },
    session: input.session,
    artifactPaths: { left: input.target.filePath, right: input.source.filePath },
    semanticContextWitnesses: [rootWitness(input.target), rootWitness(input.source)],
    snapshots: { left, right },
  };
}

function rootObjectUnit(snapshot: ConfigurationRootPropertiesSideSnapshot): MetadataObjectUnit {
  return {
    objectId: `${snapshot.sourceId}:configuration-root`,
    qualifiedName: 'Configuration',
    metadataType: 'Configuration',
    uuid: snapshot.rawIdentity.uuid,
    descriptorPath: snapshot.filePath,
    containerPath: snapshot.rootPath,
  };
}

function rootWitness(snapshot: ConfigurationRootPropertiesSideSnapshot): NonNullable<XmlPatchPayload['sourceWitnesses']>[number] {
  return {
    sourceId: snapshot.sourceId,
    relativePath: path.relative(snapshot.rootPath, snapshot.filePath).replace(/\\/g, '/'),
    expectedHash: snapshot.rawHash,
    kind: 'file',
  };
}

function parseRootSide(source: string): RootSideFields | undefined {
  try {
    const root = parseXmlDocument(source).root;
    const configurations = elementChildren(root).filter((element) => element.localName === 'Configuration' && namespaceUriForName(element) === MD_CLASSES);
    const propertiesList = configurations.length === 1
      ? elementChildren(configurations[0]!).filter((element) => element.localName === 'Properties' && namespaceUriForName(element) === MD_CLASSES)
      : [];
    if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MD_CLASSES || configurations.length !== 1 || propertiesList.length !== 1) {return undefined;}
    const byName = new Map<string, XmlElement[]>();
    for (const field of elementChildren(propertiesList[0]!)) {
      const items = byName.get(field.localName) ?? [];
      items.push(field);
      byName.set(field.localName, items);
    }
    return { root, configuration: configurations[0]!, properties: propertiesList[0]!, byName };
  } catch {
    return undefined;
  }
}

function identityNodes(target: ConfigurationRootPropertiesSideSnapshot, source: ConfigurationRootPropertiesSideSnapshot): CompareTreeNode[] {
  const identityFields: Array<{ name: string; label: string; left?: string; right?: string }> = [
    { name: 'kind', label: getPropertyLabel('RootKind'), left: rootKindLabel(target.rootKind), right: rootKindLabel(source.rootKind) },
    { name: 'Name', label: getPropertyLabel('Name'), left: target.rawIdentity.name, right: source.rawIdentity.name },
    { name: 'uuid', label: getPropertyLabel('UUID'), left: target.rawIdentity.uuid, right: source.rawIdentity.uuid },
  ];
  if (target.rawIdentity.objectBelonging !== undefined || source.rawIdentity.objectBelonging !== undefined) {
    identityFields.push({ name: 'ObjectBelonging', label: getPropertyLabel('ObjectBelonging'), left: target.rawIdentity.objectBelonging, right: source.rawIdentity.objectBelonging });
  }
  return identityFields.map((field) => ({
    id: `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}identity:${field.name}`,
    label: field.label,
    kind: 'configurationRootIdentity',
    status: field.left === field.right ? 'equal' : 'changed',
    leftValue: field.left ?? 'Не определено',
    rightValue: field.right ?? 'Не определено',
    mergeable: false,
    payloadRef: `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}identity:${field.name}`,
    mergeState: { state: 'readOnly', reason: 'Идентичность корневой конфигурации доступна только для чтения.', targetFilePath: target.filePath },
    children: [],
  }));
}

function rootKindLabel(kind: 'cf' | 'cfe'): string {
  return kind === 'cf' ? 'Конфигурация' : 'Расширение';
}

function readOnlyFieldNode(field: RootFieldProfile, input: ConfigurationRootPropertiesInput): CompareTreeNode | undefined {
  const left = field.target;
  const right = field.source;
  if (!left && !right) {return undefined;}
  const status: CompareTreeStatus = !left ? 'rightOnly' : !right ? 'leftOnly' : captureXmlSubtree(left) === captureXmlSubtree(right) ? 'equal' : 'changed';
  if (status === 'equal' && field.policy) {return undefined;}
  const value = (element: XmlElement | undefined): string => {
    if (!element) {return '';}
    return elementChildren(element).length === 0 ? textContent(element) : captureXmlSubtree(element);
  };
  const leaf: CompareTreeNode = {
    id: `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}${field.name}:readonly`,
    label: getPropertyLabel(field.name),
    kind: 'configurationRootPropertyItem',
    status,
    leftValue: value(left),
    rightValue: value(right),
    mergeable: false,
    payloadRef: `configurationRootProperty:${field.name}`,
    mergeState: { state: 'readOnly', reason: field.reason ?? 'Поле доступно только для чтения.', targetFilePath: input.target.filePath },
    children: [],
  };
  return propertyFieldNode(field.name, leaf, input.target.filePath);
}

function propertyFieldNode(fieldName: string, child: CompareTreeNode, targetPath: string): CompareTreeNode {
  if (isDirectFieldNode(child, fieldName)) {
    return {
      ...child,
      label: getPropertyLabel(fieldName),
      kind: 'configurationRootProperty',
      payloadRef: `configurationRootProperty:${fieldName}`,
      children: child.children,
    };
  }
  return {
    id: `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}${fieldName}:field`,
    label: getPropertyLabel(fieldName),
    kind: 'configurationRootProperty',
    status: child.status,
    mergeable: false,
    payloadRef: `configurationRootProperty:${fieldName}`,
    mergeState: child.mergeState ?? { state: 'readOnly', targetFilePath: targetPath },
    children: [child],
  };
}

function isDirectFieldNode(node: CompareTreeNode, fieldName: string): boolean {
  const pointer = nodePointer(node);
  if (!pointer) {return false;}
  try {
    const segments = parseXmlAddressPointer(pointer);
    return segments.length === 4 && segments[0]!.localName === 'MetaDataObject' && segments[1]!.localName === 'Configuration' &&
      segments[2]!.localName === 'Properties' && segments[3]!.localName === fieldName;
  } catch {
    return false;
  }
}

function propertiesGroup(children: CompareTreeNode[], targetPath: string): CompareTreeNode {
  return {
    id: CONFIGURATION_ROOT_PROPERTIES_GROUP_ID,
    label: 'Свойства конфигурации',
    kind: 'configurationRootProperties',
    status: children.some((child) => child.status !== 'equal') ? 'changed' : 'equal',
    mergeable: false,
    mergeState: { state: 'readOnly', targetFilePath: targetPath },
    children,
  };
}

function transformRootPropertyNode(input: {
  readonly node: CompareTreeNode;
  readonly fieldName: string;
  readonly policy: ConfigurationRootPropertyPolicy;
  readonly targetOnlyLocalStringKeys: ReadonlySet<string>;
  readonly input: ConfigurationRootPropertiesInput;
  readonly candidateFactories: ReadonlyMap<string, ExecutableCandidateFactory>;
  readonly selectionsByNodeId: Map<string, ConfigurationRootPropertySelection>;
}): CompareTreeNode | undefined {
  const { node, fieldName, policy } = input;
  if (policy.shape === 'LocalString' && isTargetOnlyLocalStringItem(node, fieldName, input.targetOnlyLocalStringKeys)) {return undefined;}
  const pointer = nodePointer(node);
  const pointerField = pointer ? topLevelPropertyFromPointer(pointer) : undefined;
  if (pointerField && pointerField !== fieldName) {return undefined;}
  if (node.kind === 'xmlOrder' && UNORDERED_COLLECTION_FIELDS.has(fieldName as ConfigurationRootWritableField)) {return undefined;}
  const factory = input.candidateFactories.get(node.id);
  let transformedId = node.id;
  let transformedMergeable = node.mergeable;
  let mergeState = node.mergeState;
  if (factory) {
    const operation = operationFor(policy, node.status);
    if (!operation || !policy.operations.includes(operation)) {
      transformedMergeable = false;
      mergeState = { state: 'readOnly', reason: 'Операция не разрешена матрицей этого корневого свойства.', targetFilePath: input.input.target.filePath };
    } else {
      transformedId = `${CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX}${fieldName}:${encodeURIComponent(node.id)}`;
      const candidateFactory: ExecutableCandidateFactory = async () => {
        const result = await factory();
        return result.ok ? { ok: true, candidate: { ...result.candidate, nodeId: transformedId } } : result;
      };
      input.selectionsByNodeId.set(transformedId, {
        nodeId: transformedId,
        property: fieldName as ConfigurationRootWritableField,
        operation,
        ...(selectionItemKey(fieldName, policy, node) ? { itemKey: selectionItemKey(fieldName, policy, node) } : {}),
        targetRawHash: input.input.target.rawHash,
        sourceRawHash: input.input.source.rawHash,
        targetAdapterViewHash: input.input.target.adapterViewHash,
        candidateFactory,
      });
      transformedMergeable = true;
    }
  }
  const children = node.children
    .map((child) => transformRootPropertyNode({ ...input, node: child }))
    .filter((child): child is CompareTreeNode => Boolean(child));
  return {
    ...node,
    id: transformedId,
    mergeable: transformedMergeable,
    ...(mergeState ? { mergeState } : {}),
    children,
  };
}

function isTargetOnlyLocalStringItem(
  node: CompareTreeNode,
  fieldName: string,
  targetOnlyLocalStringKeys: ReadonlySet<string>,
): boolean {
  if (node.kind !== 'xmlElement' || node.status !== 'leftOnly' || targetOnlyLocalStringKeys.size === 0) {return false;}
  const pointer = nodePointer(node);
  if (!pointer) {return false;}
  try {
    const segments = parseXmlAddressPointer(pointer);
    return segments.length === 5 &&
      segments[0]!.localName === 'MetaDataObject' &&
      segments[1]!.localName === 'Configuration' &&
      segments[2]!.localName === 'Properties' &&
      segments[3]!.localName === fieldName &&
      segments[4]!.localName === 'item' &&
      targetOnlyLocalStringKeys.has(node.label.toLocaleLowerCase('en-US'));
  } catch {
    return false;
  }
}

function operationFor(policy: ConfigurationRootPropertyPolicy, status: CompareTreeStatus): ConfigurationRootPropertyPolicy['operations'][number] | undefined {
  if (policy.shape === 'scalar' || policy.shape === 'enum' || policy.shape === 'reference') {
    return status === 'changed' ? 'replace' : undefined;
  }
  return status === 'rightOnly' ? 'add' : status === 'leftOnly' ? 'remove' : status === 'changed' ? 'update' : undefined;
}

function selectionItemKey(fieldName: string, policy: ConfigurationRootPropertyPolicy, node: CompareTreeNode): string | undefined {
  if (!policy.stableItemKey) {return undefined;}
  const value = node.rightValue || node.leftValue || node.label;
  if (policy.stableItemKey === 'languageCode') {return node.label && node.label !== getPropertyLabel(fieldName) ? node.label : undefined;}
  if (policy.stableItemKey === 'qualifiedMetadataName') {return value.trim().startsWith('Role.') ? value.trim() : undefined;}
  if (policy.stableItemKey === 'functionalityName') {return node.label && node.label !== getPropertyLabel(fieldName) ? node.label : undefined;}
  return value.trim() || undefined;
}

function collectItemKeys(
  node: CompareTreeNode | undefined,
  selections: ReadonlyMap<string, ConfigurationRootPropertySelection>,
): string[] {
  if (!node) {return [];}
  const selectionKey = selections.get(node.id)?.itemKey;
  const preservedKey = node.id.includes(':preserved:')
    ? decodeURIComponent(node.id.slice(node.id.lastIndexOf(':preserved:') + ':preserved:'.length))
    : undefined;
  return [selectionKey, preservedKey, ...node.children.flatMap((child) => collectItemKeys(child, selections))].filter((key): key is string => Boolean(key));
}

function rootElementIdentityKey(input: XmlElementKindInput, fields: ReadonlySet<string>): string | undefined {
  const context = rootPropertyContext(input.element, fields);
  if (!context) {return undefined;}
  const { fieldName, element, parent } = context;
  if (fieldName === 'DefaultRoles' && element.dom.localName === 'Item' && parent.dom.localName === 'DefaultRoles' && namespaceUriForName(element.dom) === READABLE) {
    return normalizeReferenceValue(`Role.${textContent(element.dom).trim()}`);
  }
  if (fieldName === 'UsePurposes' && element.dom.localName === 'Value' && parent.dom.localName === 'UsePurposes' && namespaceUriForName(element.dom) === CORE) {
    return textContent(element.dom).trim();
  }
  if (fieldName === 'UsedMobileApplicationFunctionalities' && element.dom.localName === 'functionality' && parent.dom.localName === 'UsedMobileApplicationFunctionalities' && namespaceUriForName(element.dom) === APPLICATION) {
    const child = elementChildren(element.dom).find((candidate) => candidate.localName === 'functionality' && namespaceUriForName(candidate) === APPLICATION);
    return child ? textContent(child).trim() : undefined;
  }
  if (LOCAL_STRING_FIELDS.has(fieldName as ConfigurationRootWritableField) && element.dom.localName === 'item' && parent.dom.localName === fieldName && namespaceUriForName(element.dom) === CORE) {
    const language = uniqueChild(element.dom, 'lang', CORE);
    return language ? `lang=${textContent(language).trim()}` : undefined;
  }
  return undefined;
}

function rootElementLabel(input: XmlElementKindInput, fields: ReadonlySet<string>): string | undefined {
  const context = rootPropertyContext(input.element, fields);
  if (!context) {return undefined;}
  const { fieldName, element, parent } = context;
  if (element === context.fieldElement) {return getPropertyLabel(fieldName);}
  if (LOCAL_STRING_FIELDS.has(fieldName as ConfigurationRootWritableField) && element.dom.localName === 'item') {
    const language = uniqueChild(element.dom, 'lang', CORE);
    return language ? textContent(language).trim() : undefined;
  }
  if (LOCAL_STRING_FIELDS.has(fieldName as ConfigurationRootWritableField) && element.dom.localName === 'content' && parent.dom.localName === 'item') {
    const language = uniqueChild(parent.dom, 'lang', CORE);
    return language ? textContent(language).trim() : undefined;
  }
  if (fieldName === 'DefaultRoles' && element.dom.localName === 'Item') {return textContent(element.dom).trim();}
  if (fieldName === 'UsePurposes' && element.dom.localName === 'Value') {return textContent(element.dom).trim();}
  if (fieldName === 'UsedMobileApplicationFunctionalities' && element.dom.localName === 'functionality' && parent.dom.localName === 'UsedMobileApplicationFunctionalities') {
    const child = elementChildren(element.dom).find((candidate) => candidate.localName === 'functionality' && namespaceUriForName(candidate) === APPLICATION);
    return child ? textContent(child).trim() : undefined;
  }
  if (fieldName === 'UsedMobileApplicationFunctionalities' && element.dom.localName === 'use') {
    let current: XmlElementNode | undefined = element;
    while (current && !(current.dom.localName === 'functionality' && current.parent?.dom.localName === fieldName)) {current = current.parent;}
    const child = current && elementChildren(current.dom).find((candidate) => candidate.localName === 'functionality' && namespaceUriForName(candidate) === APPLICATION);
    return child ? textContent(child).trim() : undefined;
  }
  return undefined;
}

function isKnownRootFieldElement(element: XmlElementNode, parent: XmlElementNode | undefined, fields: ReadonlySet<string>): boolean {
  if (!parent) {return false;}
  if (namespaceUriForName(element.dom) === MD_CLASSES
    && ((element.dom.localName === 'Configuration' && parent.dom.localName === 'MetaDataObject')
      || (element.dom.localName === 'Properties' && parent.dom.localName === 'Configuration'))) {
    return true;
  }
  const context = rootPropertyContext(element, fields);
  if (!context) {return false;}
  const field = context.fieldName as ConfigurationRootWritableField;
  return LOCAL_STRING_FIELDS.has(field) || field === 'DefaultRoles' || field === 'UsePurposes' || field === 'UsedMobileApplicationFunctionalities';
}

function rootPropertyContext(element: XmlElementNode, fields: ReadonlySet<string>): { fieldName: string; fieldElement: XmlElementNode; element: XmlElementNode; parent: XmlElementNode } | undefined {
  let current: XmlElementNode | undefined = element;
  let fieldElement: XmlElementNode | undefined;
  while (current && current.dom.localName !== 'Properties') {
    fieldElement = current;
    current = current.parent;
  }
  const properties = current;
  const configuration = properties?.parent;
  const metadataRoot = configuration?.parent;
  if (!properties || !configuration || !metadataRoot || configuration.dom.localName !== 'Configuration' || metadataRoot.dom.localName !== 'MetaDataObject' ||
      namespaceUriForName(properties.dom) !== MD_CLASSES || namespaceUriForName(configuration.dom) !== MD_CLASSES || namespaceUriForName(metadataRoot.dom) !== MD_CLASSES ||
      !fieldElement || !fields.has(fieldElement.dom.localName) || namespaceUriForName(fieldElement.dom) !== MD_CLASSES || !element.parent) {return undefined;}
  return { fieldName: fieldElement.dom.localName, fieldElement, element, parent: element.parent };
}

function directRootPropertyNodes(nodes: readonly CompareTreeNode[]): CompareTreeNode[] {
  const result: CompareTreeNode[] = [];
  const visit = (node: CompareTreeNode): void => {
    const pointer = nodePointer(node);
    if (pointer && isDirectRootPropertyPointer(pointer)) {
      result.push(node);
      return;
    }
    for (const child of node.children) {visit(child);}
  };
  for (const node of nodes) {visit(node);}
  return result;
}

function isDirectRootPropertyPointer(pointer: string): boolean {
  try {
    const segments = parseXmlAddressPointer(pointer);
    return segments.length === 4 && segments[0]!.localName === 'MetaDataObject' && segments[1]!.localName === 'Configuration' && segments[2]!.localName === 'Properties';
  } catch {
    return false;
  }
}

function rootPropertyNameFromNode(node: CompareTreeNode): string | undefined {
  const pointer = nodePointer(node);
  return pointer ? topLevelPropertyFromPointer(pointer) : undefined;
}

function nodePointer(node: CompareTreeNode): string | undefined {
  if (node.payloadRef?.startsWith('xmlPatch:')) {return node.payloadRef.slice('xmlPatch:'.length);}
  for (const marker of [':property:', ':element:', ':order:']) {
    const index = node.id.lastIndexOf(marker);
    if (index < 0) {continue;}
    try {return decodeURIComponent(node.id.slice(index + marker.length));} catch {return undefined;}
  }
  return undefined;
}

function topLevelPropertyFromPointer(pointer: string): string | undefined {
  try {
    const segments = parseXmlAddressPointer(pointer);
    return segments.length >= 4 && segments[0]!.localName === 'MetaDataObject' && segments[1]!.localName === 'Configuration' && segments[2]!.localName === 'Properties'
      ? segments[3]!.localName
      : undefined;
  } catch {
    return undefined;
  }
}

function rootDiagnostic(snapshot: ConfigurationRootPropertiesSideSnapshot, message: string): CompareMessage {
  return {
    severity: 'warning',
    code: 'CONFIGURATION_ROOT_PROPERTIES_READ_ONLY',
    phase: 'compare',
    sourceId: snapshot.sourceId,
    path: snapshot.filePath,
    blocking: false,
    suggestedAction: message,
  };
}
