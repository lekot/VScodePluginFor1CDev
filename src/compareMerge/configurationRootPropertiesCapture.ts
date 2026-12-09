import { XmlParser } from '../parsers/xmlParser';
import {
  cloneXmlElement,
  elementChildren,
  parseXmlDocument,
  serializeXmlElement,
  textContent,
  type XmlElement,
  type XmlTextNode,
} from './xml/xmlDom';
import { namespaceUriForName } from './adapters/semanticXml/semanticXmlIdentity';
import { hashXmlText } from './xml/xmlPatch';
import { configurationRootPropertyNamespaces } from './configurationRootPropertiesPolicy';
import type { ConfigurationRootKind, ConfigurationRootPropertiesSideSnapshot } from './configurationRootPropertiesTypes';

const MD_CLASSES = configurationRootPropertyNamespaces.mdClasses;

export interface ConfigurationRootPropertiesView {
  readonly adapterViewXml?: string;
  readonly propertiesValid: boolean;
  readonly propertiesReason?: string;
}

export function captureConfigurationRootPropertiesFromDom(input: {
  readonly root: XmlElement;
  readonly rawContent: Buffer;
  readonly rawHash: string;
  readonly rootPath: string;
  readonly filePath: string;
  readonly sourceId: string;
  readonly side: 'target' | 'source' | 'base';
  readonly rootKind: ConfigurationRootKind;
}): ConfigurationRootPropertiesSideSnapshot {
  const view = buildDomRootView(input.root, input.rootKind);
  return createConfigurationRootPropertiesSideSnapshot({
    ...input,
    formatVersion: uniqueUnprefixedAttribute(input.root, 'version') ?? '',
    ...view,
  });
}

/** Builds a root-only adapter view from the existing CFE root object parse. */
export function buildCfeRootPropertiesView(parsed: Record<string, unknown>): ConfigurationRootPropertiesView {
  const envelopeEntry = singleElementEntry(parsed, 'MetaDataObject');
  if (!envelopeEntry || !isRecord(envelopeEntry.value)) {
    return { propertiesValid: false, propertiesReason: 'Configuration.xml не содержит единственный MetaDataObject.' };
  }
  const configurationEntry = singleElementEntry(envelopeEntry.value, 'Configuration');
  if (!configurationEntry || !isRecord(configurationEntry.value)) {
    return { propertiesValid: false, propertiesReason: 'Configuration.xml не содержит единственный Configuration.' };
  }
  const propertiesEntry = singleElementEntry(configurationEntry.value, 'Properties');
  if (!propertiesEntry || !isRecord(propertiesEntry.value)) {
    return { propertiesValid: false, propertiesReason: 'Configuration.xml не содержит единственный прямой Properties.' };
  }

  try {
    const configuration = copyAttributes(configurationEntry.value);
    configuration[propertiesEntry.key] = cloneXmlValue(propertiesEntry.value);
    const envelope = copyAttributes(envelopeEntry.value);
    envelope[configurationEntry.key] = configuration;
    const adapterViewXml = XmlParser.objectToXml({ [envelopeEntry.key]: envelope });
    const reparsed = parseXmlDocument(adapterViewXml).root;
    const parsedConfiguration = oneChild(reparsed, 'Configuration');
    const parsedProperties = parsedConfiguration && oneChild(parsedConfiguration, 'Properties');
    if (!isRootPropertiesWrapper(reparsed, parsedConfiguration, parsedProperties)) {
      return { adapterViewXml, propertiesValid: false, propertiesReason: 'Не удалось сохранить namespace-контракт detached root view.' };
    }
    return { adapterViewXml, propertiesValid: true };
  } catch (error) {
    return { propertiesValid: false, propertiesReason: error instanceof Error ? error.message : String(error) };
  }
}

export function createConfigurationRootPropertiesSideSnapshot(input: {
  readonly sourceId: string;
  readonly side: 'target' | 'source' | 'base';
  readonly rootPath: string;
  readonly filePath: string;
  readonly rootKind: ConfigurationRootKind;
  readonly formatVersion: string;
  readonly rawHash: string;
  readonly rawContent: Buffer;
  readonly adapterViewXml?: string;
  readonly propertiesValid: boolean;
  readonly propertiesReason?: string;
}): ConfigurationRootPropertiesSideSnapshot {
  const rawIdentity = { name: undefined as string | undefined, uuid: undefined as string | undefined, objectBelonging: undefined as string | undefined };
  let namespaceBindings: { prefix: string; uri: string }[] = [];
  let propertiesValid = input.propertiesValid;
  let propertiesReason = input.propertiesReason;
  const adapterViewXml = detachText(input.adapterViewXml) ?? '';
  if (adapterViewXml) {
    try {
      const root = parseXmlDocument(adapterViewXml).root;
      const configuration = oneChild(root, 'Configuration');
      const properties = configuration && oneChild(configuration, 'Properties');
      if (!configuration || !properties || !isRootPropertiesWrapper(root, configuration, properties)) {
        propertiesValid = false;
        propertiesReason ??= 'Detached root view не сохранил исходные expanded names.';
      } else {
        const version = uniqueUnprefixedAttribute(root, 'version');
        const name = singleDomChildText(properties, 'Name');
        const uuid = uniqueUnprefixedAttribute(configuration, 'uuid');
        const belongingNodes = directChildren(properties, 'ObjectBelonging');
        const belonging = singleDomChildText(properties, 'ObjectBelonging');
        if (!version || version !== input.formatVersion || !name || !uuid ||
            belongingNodes.length > 1 || (belongingNodes.length === 1 && !belonging) ||
            (input.rootKind === 'cfe' && belonging !== 'Adopted')) {
          propertiesValid = false;
          propertiesReason ??= 'Корневая идентичность Configuration.xml неполна или использует неверный namespace.';
        } else {
          rawIdentity.name = detachText(name);
          rawIdentity.uuid = detachText(uuid);
          rawIdentity.objectBelonging = detachText(belonging);
        }
        namespaceBindings = namespaceBindingList(root);
      }
    } catch (error) {
      propertiesValid = false;
      propertiesReason ??= error instanceof Error ? error.message : String(error);
    }
  } else {
    propertiesValid = false;
  }
  const normalizedReason = propertiesReason?.trim();
  return {
    sourceId: input.sourceId,
    side: input.side,
    rootPath: input.rootPath,
    filePath: input.filePath,
    rootKind: input.rootKind,
    formatVersion: detachText(input.formatVersion) ?? '',
    rawHash: normalizeHash(input.rawHash),
    rawContent: input.rawContent,
    rawIdentity,
    adapterViewXml,
    adapterViewHash: hashXmlText(adapterViewXml),
    namespaceBindings: namespaceBindings.map((binding) => ({
      prefix: detachText(binding.prefix) ?? '',
      uri: detachText(binding.uri) ?? '',
    })),
    propertiesValid,
    ...(normalizedReason ? { propertiesReason: normalizedReason } : {}),
  };
}

export function alignConfigurationRootSourceIdentity(
  source: ConfigurationRootPropertiesSideSnapshot,
  target: ConfigurationRootPropertiesSideSnapshot,
): string | undefined {
  if (!source.propertiesValid || !target.propertiesValid || !source.rawIdentity.uuid || !target.rawIdentity.uuid ||
      target.rawIdentity.name === undefined) {
    return undefined;
  }
  try {
    const root = parseXmlDocument(source.adapterViewXml).root;
    const configuration = oneChild(root, 'Configuration');
    const properties = configuration && oneChild(configuration, 'Properties');
    const names = properties ? directChildren(properties, 'Name') : [];
    const uuids = configuration ? configuration.attributes.filter((attribute) => attribute.localName === 'uuid') : [];
    if (!configuration || !properties || names.length !== 1 || uuids.length !== 1 || elementChildren(names[0]!).length > 0) {
      return undefined;
    }
    uuids[0]!.value = target.rawIdentity.uuid;
    names[0]!.children = [{ kind: 'text', text: target.rawIdentity.name } satisfies XmlTextNode];
    return serializeXmlElement(root);
  } catch {
    return undefined;
  }
}

function buildDomRootView(root: XmlElement, rootKind: ConfigurationRootKind): ConfigurationRootPropertiesView {
  if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MD_CLASSES) {
    return { propertiesValid: false, propertiesReason: 'Root MetaDataObject использует неподдерживаемый namespace.' };
  }
  const configurations = directChildren(root, 'Configuration');
  if (configurations.length !== 1 || namespaceUriForName(configurations[0]!) !== MD_CLASSES) {
    return { propertiesValid: false, propertiesReason: 'Configuration.xml не содержит единственный прямой Configuration.' };
  }
  const properties = directChildren(configurations[0]!, 'Properties');
  if (properties.length !== 1 || namespaceUriForName(properties[0]!) !== MD_CLASSES) {
    return { propertiesValid: false, propertiesReason: 'Configuration.xml не содержит единственный прямой Properties.' };
  }
  const rootClone = shallowXmlElement(root);
  const configurationClone = shallowXmlElement(configurations[0]!);
  const propertiesClone = cloneXmlElement(properties[0]!);
  rootClone.children = [configurationClone];
  configurationClone.parent = rootClone;
  configurationClone.children = [propertiesClone];
  propertiesClone.parent = configurationClone;
  const adapterViewXml = serializeXmlElement(rootClone);
  try {
    const reparsed = parseXmlDocument(adapterViewXml).root;
    const parsedConfiguration = oneChild(reparsed, 'Configuration');
    const parsedProperties = parsedConfiguration && oneChild(parsedConfiguration, 'Properties');
    const formatVersion = uniqueUnprefixedAttribute(reparsed, 'version');
    const uuid = parsedConfiguration && uniqueUnprefixedAttribute(parsedConfiguration, 'uuid');
    const name = parsedProperties && singleDomChildText(parsedProperties, 'Name');
    const belongingNodes = parsedProperties ? directChildren(parsedProperties, 'ObjectBelonging') : [];
    const belonging = parsedProperties && singleDomChildText(parsedProperties, 'ObjectBelonging');
    const identityValid = Boolean(formatVersion && uuid && name) &&
      belongingNodes.length <= 1 && (belongingNodes.length === 0 || Boolean(belonging)) &&
      (rootKind !== 'cfe' || belonging === 'Adopted');
    return isRootPropertiesWrapper(reparsed, parsedConfiguration, parsedProperties) && identityValid
      ? { adapterViewXml, propertiesValid: true }
      : { adapterViewXml, propertiesValid: false, propertiesReason: 'Корневая идентичность или namespace-контракт Configuration.xml некорректен.' };
  } catch (error) {
    return { adapterViewXml, propertiesValid: false, propertiesReason: error instanceof Error ? error.message : String(error) };
  }
}

function shallowXmlElement(element: XmlElement): XmlElement {
  return {
    kind: 'element',
    name: detachText(element.name) ?? element.name,
    localName: detachText(element.localName) ?? element.localName,
    attributes: element.attributes.map((attribute) => ({
      name: detachText(attribute.name) ?? attribute.name,
      localName: detachText(attribute.localName) ?? attribute.localName,
      value: detachText(attribute.value) ?? attribute.value,
      quote: attribute.quote,
    })),
    children: [],
  };
}

function isRootPropertiesWrapper(
  root: XmlElement,
  configuration: XmlElement | undefined,
  properties: XmlElement | undefined,
): boolean {
  return root.localName === 'MetaDataObject' && namespaceUriForName(root) === MD_CLASSES &&
    elementChildren(root).length === 1 && configuration?.localName === 'Configuration' &&
    namespaceUriForName(configuration) === MD_CLASSES && elementChildren(configuration).length === 1 &&
    properties?.localName === 'Properties' && namespaceUriForName(properties) === MD_CLASSES;
}

function singleDomChildText(parent: XmlElement, name: string): string | undefined {
  const children = directChildren(parent, name);
  if (children.length !== 1 || namespaceUriForName(children[0]!) !== MD_CLASSES || elementChildren(children[0]!).length > 0) {
    return undefined;
  }
  const text = textContent(children[0]!);
  return text.length > 0 ? text : undefined;
}

function directChildren(parent: XmlElement, name: string): XmlElement[] {
  return elementChildren(parent).filter((child) => child.localName === name);
}

function oneChild(parent: XmlElement, name: string): XmlElement | undefined {
  const children = directChildren(parent, name);
  return children.length === 1 ? children[0] : undefined;
}

function uniqueUnprefixedAttribute(element: XmlElement, name: string): string | undefined {
  const matches = element.attributes.filter((attribute) => attribute.localName === name);
  return matches.length === 1 && matches[0]!.name === name && matches[0]!.value.length > 0
    ? matches[0]!.value
    : undefined;
}

function namespaceBindingList(root: XmlElement): { prefix: string; uri: string }[] {
  const bindings = new Map<string, string>();
  const pending = [root];
  while (pending.length > 0) {
    const element = pending.pop()!;
    for (const attribute of element.attributes) {
      if (attribute.name === 'xmlns') { bindings.set('', attribute.value); }
      else if (attribute.name.startsWith('xmlns:')) { bindings.set(attribute.name.slice(6), attribute.value); }
    }
    pending.push(...elementChildren(element));
  }
  return [...bindings].map(([prefix, uri]) => ({ prefix, uri })).sort((left, right) => left.prefix.localeCompare(right.prefix));
}

function singleElementEntry(record: Record<string, unknown>, name: string): { key: string; value: unknown } | undefined {
  const entries = Object.entries(record).filter(([key, value]) => !isXmlMetaKey(key) && localName(key) === name && value !== undefined);
  if (entries.length !== 1) { return undefined; }
  const [key, rawValue] = entries[0]!;
  const value = Array.isArray(rawValue) ? (rawValue.length === 1 ? rawValue[0] : undefined) : rawValue;
  return value === undefined ? undefined : { key, value };
}

function copyAttributes(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key.startsWith('@_')).map(([key, value]) => [key, cloneXmlValue(value)]));
}

function cloneXmlValue(value: unknown): unknown {
  if (Array.isArray(value)) { return value.map(cloneXmlValue); }
  if (isRecord(value)) { return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneXmlValue(child)])); }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isXmlMetaKey(value: string): boolean {
  return value.startsWith('@_') || value === '#text' || value === '__cdata';
}

function localName(value: string): string {
  const separator = value.lastIndexOf(':');
  return separator < 0 ? value : value.slice(separator + 1);
}

function normalizeHash(value: string): string {
  return value.replace(/^sha256:/iu, '').toLowerCase();
}

function detachText(value: string | undefined): string | undefined {
  return value === undefined ? undefined : Buffer.from(value, 'utf8').toString('utf8');
}
