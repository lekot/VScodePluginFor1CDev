import { randomUUID } from 'crypto';
import {
  elementChildren,
  parseXmlDocument,
  serializeXmlDocument,
  type XmlDocument,
  type XmlElement,
} from '../compareMerge/xml/xmlDom';
import {
  attachParents,
  createElement,
  ensureChild,
  ensureUuidAttr,
  findChild,
  getAttr,
  getChildText,
  makeAttr,
  parseDesignerSynonyms,
  parseEdtSynonyms,
  reconcileNamedChildren,
  setSynonymsProperty,
  setTextProperty,
} from '../utils/xml/designerMetadataXmlHelpers';
import {
  INTEGRATION_CHANNEL_DIRECTIONS,
  type IntegrationChannelDirection,
  type IntegrationServiceChannelModel,
  type IntegrationServiceModel,
} from './integrationServiceTypes';

const NS_MDCLASSES = 'http://v8.1c.ru/8.3/MDClasses'; // NOSONAR — XML namespace URI per 1C MDClasses XSD, not an HTTP transport URL
const NS_V8 = 'http://v8.1c.ru/8.1/data/core'; // NOSONAR — XML namespace URI per 1C core XSD, not an HTTP transport URL
const NS_XR = 'http://v8.1c.ru/8.3/xcf/readable'; // NOSONAR — XML namespace URI per 1C readable XSD, not an HTTP transport URL
const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance'; // NOSONAR — XML Schema Instance namespace URI
const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';
const VALID_DIRS = new Set<string>(INTEGRATION_CHANNEL_DIRECTIONS);

/** Parses a 1C IntegrationService from Designer XML or EDT .mdo (readonly). */
export function parseIntegrationServiceXml(xml: string, filePath?: string): IntegrationServiceModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(xml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML сервиса интеграции: ${detail}`);
  }

  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');

  if (root.localName === 'MetaDataObject') {
    const svcEl = findChild(root, 'IntegrationService');
    if (!svcEl) {
      throw new Error('В файле MetaDataObject отсутствует элемент IntegrationService.');
    }
    return parseDesignerIntegrationService(svcEl, isMdoPath);
  }

  if (root.localName === 'IntegrationService') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiIntegrationService(root);
    }
    return {
      ...parseDesignerIntegrationService(root, true),
      format: 'edt-inline',
      mode: 'readonly',
      readonlyReason: READONLY_EDT_REASON,
    };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML сервиса интеграции: <${root.name}>.`);
}

/**
 * Losslessly serializes an IntegrationServiceModel back to Designer XML, preserving BOM, EOL,
 * declaration, namespaces, <InternalInfo>, unknown properties, unknown languages, and non-channel
 * child nodes. Ensures every channel has a valid IntegrationServiceChannelManager GeneratedType.
 */
export function serializeIntegrationServiceDesignerXml(
  model: IntegrationServiceModel,
  originalXml?: string,
): string {
  const doc = originalXml ? parseXmlDocument(originalXml) : createEmptyDesignerDocument(model);
  const root = doc.root;
  const svcEl = root.localName === 'MetaDataObject' ? findChild(root, 'IntegrationService') : root;
  if (!svcEl) {
    throw new Error('Исходный XML не содержит элемент IntegrationService.');
  }

  const eol = doc.lineEnding ?? '\r\n';
  ensureUuidAttr(svcEl, model.id);
  ensureGeneratedType(
    svcEl,
    `IntegrationServiceManager.${model.name}`,
    `${eol}\t\t`,
    `${eol}\t\t\t`,
    `${eol}\t\t\t\t`,
  );

  const props = ensureChild(svcEl, 'Properties', `${eol}\t\t`);
  setTextProperty(props, 'Name', model.name, `${eol}\t\t\t`);
  setSynonymsProperty(props, 'Synonym', model.synonyms, `${eol}\t\t\t`);
  setTextProperty(props, 'Comment', model.comment, `${eol}\t\t\t`);
  setTextProperty(props, 'ExternalIntegrationServiceAddress', model.externalIntegrationServiceAddress, `${eol}\t\t\t`);

  const childObjects = ensureChild(svcEl, 'ChildObjects', `${eol}\t\t`);
  reconcileNamedChildren(
    childObjects,
    'IntegrationServiceChannel',
    model.channels,
    `${eol}\t\t\t`,
    `${eol}\t\t`,
    (chEl, ch) => updateChannelElement(chEl, model.name, ch, eol),
  );

  return serializeXmlDocument(doc);
}

function parseDesignerIntegrationService(svcEl: XmlElement, readonlyMode: boolean): IntegrationServiceModel {
  const props = findChild(svcEl, 'Properties');
  const childObjects = findChild(svcEl, 'ChildObjects');
  const channels = childObjects
    ? elementChildren(childObjects)
      .filter((el) => el.localName === 'IntegrationServiceChannel')
      .map(parseDesignerChannel)
    : [];

  return {
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format: readonlyMode ? 'edt-inline' : 'designer',
    id: getAttr(svcEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    externalIntegrationServiceAddress: getChildText(props, 'ExternalIntegrationServiceAddress'),
    channels,
  };
}

function parseDesignerChannel(chEl: XmlElement): IntegrationServiceChannelModel {
  const props = findChild(chEl, 'Properties');
  return {
    id: getAttr(chEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    externalChannelName: getChildText(props, 'ExternalIntegrationServiceChannelName'),
    messageDirection: normalizeDirection(getChildText(props, 'MessageDirection')),
    receiveMessageProcessing: getChildText(props, 'ReceiveMessageProcessing'),
    transactioned: getChildText(props, 'Transactioned').toLocaleLowerCase('en-US') === 'true',
  };
}

function parseEdtXmiIntegrationService(root: XmlElement): IntegrationServiceModel {
  const channels: IntegrationServiceChannelModel[] = elementChildren(root)
    .filter((el) => el.localName === 'integrationServiceChannels')
    .map((chEl) => ({
      id: getAttr(chEl, 'uuid') ?? '',
      name: getChildText(chEl, 'name'),
      synonyms: parseEdtSynonyms(chEl),
      comment: getChildText(chEl, 'comment'),
      externalChannelName: getChildText(chEl, 'externalIntegrationServiceChannelName'),
      messageDirection: normalizeDirection(getChildText(chEl, 'messageDirection')),
      receiveMessageProcessing: getChildText(chEl, 'receiveMessageProcessing'),
      transactioned: getChildText(chEl, 'transactioned').toLocaleLowerCase('en-US') === 'true',
    }));

  return {
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: getChildText(root, 'name'),
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    externalIntegrationServiceAddress: getChildText(root, 'externalIntegrationServiceAddress'),
    channels,
  };
}

function updateChannelElement(
  chEl: XmlElement,
  serviceName: string,
  ch: IntegrationServiceChannelModel,
  eol: string,
): void {
  ensureUuidAttr(chEl, ch.id);
  ensureGeneratedType(
    chEl,
    `IntegrationServiceChannelManager.${serviceName}.${ch.name}`,
    `${eol}\t\t\t\t`,
    `${eol}\t\t\t\t\t`,
    `${eol}\t\t\t\t\t\t`,
  );
  const props = ensureChild(chEl, 'Properties', `${eol}\t\t\t\t`);
  setTextProperty(props, 'Name', ch.name, `${eol}\t\t\t\t\t`);
  setSynonymsProperty(props, 'Synonym', ch.synonyms, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'Comment', ch.comment, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'ExternalIntegrationServiceChannelName', ch.externalChannelName, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'MessageDirection', ch.messageDirection, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'ReceiveMessageProcessing', ch.receiveMessageProcessing, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'Transactioned', String(ch.transactioned), `${eol}\t\t\t\t\t`);
}

function ensureGeneratedType(
  ownerEl: XmlElement,
  expectedName: string,
  infoIndent: string,
  genIndent: string,
  leafIndent: string,
): void {
  const internalInfo = ensureChild(ownerEl, 'InternalInfo', infoIndent);
  const existing = elementChildren(internalInfo).find(
    (el) => el.localName === 'GeneratedType' && getAttr(el, 'category') === 'Manager',
  );
  if (existing) {
    const nameAttr = existing.attributes.find((a) => a.name === 'name');
    if (nameAttr) {
      nameAttr.value = expectedName;
    } else {
      existing.attributes.unshift(makeAttr('name', expectedName));
    }
    return;
  }

  const genEl = createElement('xr:GeneratedType', [
    makeAttr('name', expectedName),
    makeAttr('category', 'Manager'),
  ]);
  const typeIdEl = createElement('xr:TypeId');
  typeIdEl.children = [{ kind: 'text', text: randomUUID() }];
  const valueIdEl = createElement('xr:ValueId');
  valueIdEl.children = [{ kind: 'text', text: randomUUID() }];
  genEl.children = [
    { kind: 'text', text: leafIndent }, typeIdEl,
    { kind: 'text', text: leafIndent }, valueIdEl,
    { kind: 'text', text: genIndent },
  ];
  internalInfo.children = [
    { kind: 'text', text: genIndent }, genEl,
    { kind: 'text', text: infoIndent },
  ];
  attachParents(internalInfo);
}

function createEmptyDesignerDocument(model: IntegrationServiceModel): XmlDocument {
  const eol = '\r\n';
  const skeleton = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject xmlns="${NS_MDCLASSES}" xmlns:v8="${NS_V8}" xmlns:xr="${NS_XR}" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="${NS_XSI}" version="2.20">`,
    `\t<IntegrationService uuid="${model.id || randomUUID()}">`,
    '\t\t<InternalInfo/>',
    '\t\t<Properties/>',
    '\t\t<ChildObjects/>',
    '\t</IntegrationService>',
    '</MetaDataObject>',
  ].join(eol);
  return parseXmlDocument(skeleton);
}

function normalizeDirection(raw: string): IntegrationChannelDirection {
  return VALID_DIRS.has(raw) ? (raw as IntegrationChannelDirection) : 'Receive';
}
