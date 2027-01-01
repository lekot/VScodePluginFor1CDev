import { randomUUID } from 'crypto';
import {
  elementChildren,
  parseXmlDocument,
  serializeXmlDocument,
  textContent,
  type XmlChildNode,
  type XmlDocument,
  type XmlElement,
} from '../compareMerge/xml/xmlDom';
import {
  WEB_SERVICE_DATA_LOCK_MODES,
  WEB_SERVICE_REUSE_SESSIONS_VALUES,
  WEB_SERVICE_TRANSFER_DIRECTIONS,
  type LocalizedTextEntry,
  type WebServiceDataLockMode,
  type WebServiceEditorDocument,
  type WebServiceModel,
  type WebServiceOperationModel,
  type WebServiceParameterModel,
  type WebServiceReuseSessions,
  type WebServiceTransferDirection,
  type WebServiceXdtoPackageRef,
  type WsReferenceContractModel,
  type WsReferenceOperationInfo,
  type WsReferencePortInfo,
  type XdtoTypeRef,
} from './webServiceTypes';

const NS_MDCLASSES = 'http://v8.1c.ru/8.3/MDClasses'; // NOSONAR — XML namespace URI per 1C MDClasses XSD, not an HTTP transport URL
const NS_V8 = 'http://v8.1c.ru/8.1/data/core'; // NOSONAR — XML namespace URI per 1C core XSD, not an HTTP transport URL
const NS_XR = 'http://v8.1c.ru/8.3/xcf/readable'; // NOSONAR — XML namespace URI per 1C readable XSD, not an HTTP transport URL
const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance'; // NOSONAR — XML Schema Instance namespace URI
const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';
const READONLY_WSREF_REASON = 'WS-ссылка (WSDL-контракт) открыта только для чтения.';

const VALID_REUSE = new Set<string>(WEB_SERVICE_REUSE_SESSIONS_VALUES);
const VALID_LOCK = new Set<string>(WEB_SERVICE_DATA_LOCK_MODES);
const VALID_DIR = new Set<string>(WEB_SERVICE_TRANSFER_DIRECTIONS);

/** Parses a 1C WebService (Designer XML / EDT .mdo readonly) or WSReference (+ optional WSDL). */
export function parseWebServiceXml(
  xml: string,
  filePath?: string,
  wsdlXml?: string,
  wsdlPath?: string,
): WebServiceEditorDocument {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(xml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML Web-сервиса: ${detail}`);
  }

  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');

  if (root.localName === 'MetaDataObject') {
    const wsEl = findChild(root, 'WebService');
    if (wsEl) {
      return parseDesignerWebService(wsEl, isMdoPath);
    }
    const wsRefEl = findChild(root, 'WSReference');
    if (wsRefEl) {
      return parseWsReference(wsRefEl, wsdlXml, wsdlPath);
    }
    throw new Error('В файле MetaDataObject отсутствует элемент WebService или WSReference.');
  }

  if (root.localName === 'WebService') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiWebService(root);
    }
    return {
      ...parseDesignerWebService(root, true),
      format: 'edt-inline',
      mode: 'readonly',
      readonlyReason: READONLY_EDT_REASON,
    };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML Web-сервиса: <${root.name}>.`);
}

/**
 * Losslessly serializes a WebServiceModel back to Designer XML, preserving BOM, EOL,
 * declaration, namespaces, <InternalInfo>, unknown properties, unknown languages, inline
 * xmlns declarations on XDTO types, and non-Operation/Parameter child elements.
 */
export function serializeWebServiceDesignerXml(model: WebServiceModel, originalXml?: string): string {
  const doc = originalXml ? parseXmlDocument(originalXml) : createEmptyDesignerDocument(model);
  const root = doc.root;
  const wsEl = root.localName === 'MetaDataObject' ? findChild(root, 'WebService') : root;
  if (!wsEl) {
    throw new Error('Исходный XML не содержит элемент WebService.');
  }

  const eol = doc.lineEnding ?? '\r\n';
  ensureUuidAttr(wsEl, model.id);
  const props = ensureChild(wsEl, 'Properties', `${eol}\t\t`);
  setTextProperty(props, 'Name', model.name, `${eol}\t\t\t`);
  setSynonymsProperty(props, 'Synonym', model.synonyms, `${eol}\t\t\t`, eol);
  setTextProperty(props, 'Comment', model.comment, `${eol}\t\t\t`);
  setTextProperty(props, 'Namespace', model.namespace, `${eol}\t\t\t`);
  setXdtoPackagesProperty(props, model.xdtoPackages, `${eol}\t\t\t`, eol);
  setTextProperty(props, 'DescriptorFileName', model.descriptorFileName, `${eol}\t\t\t`);
  setTextProperty(props, 'ReuseSessions', model.reuseSessions, `${eol}\t\t\t`);
  setTextProperty(props, 'SessionMaxAge', String(model.sessionMaxAge), `${eol}\t\t\t`);

  const childObjects = ensureChild(wsEl, 'ChildObjects', `${eol}\t\t`);
  reconcileOperations(childObjects, model.operations, eol);

  return serializeXmlDocument(doc);
}

function parseDesignerWebService(wsEl: XmlElement, readonlyMode: boolean): WebServiceModel {
  const props = findChild(wsEl, 'Properties');
  const childObjects = findChild(wsEl, 'ChildObjects');
  const operations = childObjects
    ? elementChildren(childObjects)
      .filter((el) => el.localName === 'Operation')
      .map(parseDesignerOperation)
    : [];

  return {
    kind: 'webService',
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format: readonlyMode ? 'edt-inline' : 'designer',
    id: getAttr(wsEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    namespace: getChildText(props, 'Namespace'),
    descriptorFileName: getChildText(props, 'DescriptorFileName'),
    reuseSessions: normalizeReuseSessions(getChildText(props, 'ReuseSessions')),
    sessionMaxAge: parseSessionMaxAge(getChildText(props, 'SessionMaxAge')),
    xdtoPackages: parseXdtoPackages(findChild(props, 'XDTOPackages')),
    operations,
  };
}

function parseDesignerOperation(opEl: XmlElement): WebServiceOperationModel {
  const props = findChild(opEl, 'Properties');
  const childObjects = findChild(opEl, 'ChildObjects');
  const parameters = childObjects
    ? elementChildren(childObjects)
      .filter((el) => el.localName === 'Parameter')
      .map(parseDesignerParameter)
    : [];

  return {
    id: getAttr(opEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    returnType: parseXdtoTypeRef(findChild(props, 'XDTOReturningValueType')),
    nillable: parseBoolText(getChildText(props, 'Nillable')),
    transactioned: parseBoolText(getChildText(props, 'Transactioned')),
    procedureName: getChildText(props, 'ProcedureName'),
    dataLockControlMode: normalizeDataLockMode(getChildText(props, 'DataLockControlMode')),
    parameters,
  };
}

function parseDesignerParameter(paramEl: XmlElement): WebServiceParameterModel {
  const props = findChild(paramEl, 'Properties');
  return {
    id: getAttr(paramEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    valueType: parseXdtoTypeRef(findChild(props, 'XDTOValueType')),
    nillable: parseBoolText(getChildText(props, 'Nillable')),
    transferDirection: normalizeTransferDirection(getChildText(props, 'TransferDirection')),
  };
}

function parseEdtXmiWebService(root: XmlElement): WebServiceModel {
  const operations: WebServiceOperationModel[] = elementChildren(root)
    .filter((el) => el.localName === 'operations')
    .map((opEl) => ({
      id: getAttr(opEl, 'uuid') ?? '',
      name: getChildText(opEl, 'name'),
      synonyms: parseEdtSynonyms(opEl),
      comment: getChildText(opEl, 'comment'),
      returnType: parseXdtoTypeRef(findChild(opEl, 'xdtoReturningValueType')),
      nillable: parseBoolText(getChildText(opEl, 'nillable')),
      transactioned: parseBoolText(getChildText(opEl, 'transactioned')),
      procedureName: getChildText(opEl, 'procedureName'),
      dataLockControlMode: normalizeDataLockMode(getChildText(opEl, 'dataLockControlMode')),
      parameters: elementChildren(opEl)
        .filter((el) => el.localName === 'parameters')
        .map((pEl) => ({
          id: getAttr(pEl, 'uuid') ?? '',
          name: getChildText(pEl, 'name'),
          synonyms: parseEdtSynonyms(pEl),
          comment: getChildText(pEl, 'comment'),
          valueType: parseXdtoTypeRef(findChild(pEl, 'xdtoValueType')),
          nillable: parseBoolText(getChildText(pEl, 'nillable')),
          transferDirection: normalizeTransferDirection(getChildText(pEl, 'transferDirection')),
        })),
    }));

  const xdtoPackages: WebServiceXdtoPackageRef[] = elementChildren(root)
    .filter((el) => el.localName === 'xdtoPackages')
    .map((el) => ({
      kind: textContent(el).trim().startsWith('XDTOPackage.') ? 'mdObjectRef' : 'uri',
      value: textContent(el).trim(),
    }));

  return {
    kind: 'webService',
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: getChildText(root, 'name'),
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    namespace: getChildText(root, 'namespace'),
    descriptorFileName: getChildText(root, 'descriptorFileName'),
    reuseSessions: normalizeReuseSessions(getChildText(root, 'reuseSessions')),
    sessionMaxAge: parseSessionMaxAge(getChildText(root, 'sessionMaxAge')),
    xdtoPackages,
    operations,
  };
}

function parseWsReference(
  refEl: XmlElement,
  wsdlXml?: string,
  wsdlPath?: string,
): WsReferenceContractModel {
  const props = findChild(refEl, 'Properties');
  let targetNamespace = '';
  const ports: WsReferencePortInfo[] = [];
  const operations: WsReferenceOperationInfo[] = [];

  if (wsdlXml) {
    try {
      const wsdlDoc = parseXmlDocument(wsdlXml);
      const defs = wsdlDoc.root;
      targetNamespace = getAttr(defs, 'targetNamespace') ?? '';
      parseWsdlPorts(defs, ports);
      parseWsdlOperations(defs, operations);
    } catch {
      // Malformed WSDL keeps metadata properties readable without crashing the inspector.
    }
  }

  return {
    kind: 'wsReference',
    mode: 'readonly',
    readonlyReason: READONLY_WSREF_REASON,
    format: 'designer',
    id: getAttr(refEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    locationURL: getChildText(props, 'LocationURL'),
    targetNamespace,
    ...(wsdlPath ? { wsdlPath } : {}),
    ports,
    operations,
  };
}

function parseWsdlPorts(defs: XmlElement, ports: WsReferencePortInfo[]): void {
  for (const svcEl of elementChildren(defs).filter((el) => el.localName === 'service')) {
    const serviceName = getAttr(svcEl, 'name') ?? '';
    for (const portEl of elementChildren(svcEl).filter((el) => el.localName === 'port')) {
      const addrEl = elementChildren(portEl).find((el) => el.localName === 'address');
      const addrNs = addrEl?.name.includes(':')
        ? resolvePrefixNamespace(defs, addrEl.name.slice(0, addrEl.name.indexOf(':')))
        : '';
      const soapVersion: WsReferencePortInfo['soapVersion'] = addrNs.includes('soap12')
        ? '1.2'
        : addrNs.includes('soap')
          ? '1.1'
          : 'unknown';
      ports.push({
        serviceName,
        portName: getAttr(portEl, 'name') ?? '',
        binding: getAttr(portEl, 'binding') ?? '',
        address: addrEl ? (getAttr(addrEl, 'location') ?? '') : '',
        soapVersion,
      });
    }
  }
}

function parseWsdlOperations(defs: XmlElement, operations: WsReferenceOperationInfo[]): void {
  for (const ptEl of elementChildren(defs).filter((el) => el.localName === 'portType')) {
    const portType = getAttr(ptEl, 'name') ?? '';
    for (const opEl of elementChildren(ptEl).filter((el) => el.localName === 'operation')) {
      const inputEl = findChild(opEl, 'input');
      const outputEl = findChild(opEl, 'output');
      const faults = elementChildren(opEl)
        .filter((el) => el.localName === 'fault')
        .map((el) => getAttr(el, 'name') ?? getAttr(el, 'message') ?? '')
        .filter(Boolean);
      operations.push({
        portType,
        name: getAttr(opEl, 'name') ?? '',
        inputMessage: inputEl ? (getAttr(inputEl, 'message') ?? getAttr(inputEl, 'name') ?? '') : '',
        outputMessage: outputEl ? (getAttr(outputEl, 'message') ?? getAttr(outputEl, 'name') ?? '') : '',
        faults,
      });
    }
  }
}

function resolvePrefixNamespace(el: XmlElement, prefix: string): string {
  const attrName = `xmlns:${prefix}`;
  return getAttr(el, attrName) ?? '';
}

function parseXdtoTypeRef(el: XmlElement | undefined): XdtoTypeRef {
  if (!el) {
    return { typeName: '' };
  }
  const typeName = textContent(el).trim();
  const colonIdx = typeName.indexOf(':');
  if (colonIdx > 0) {
    const prefix = typeName.slice(0, colonIdx);
    const xmlnsUri = getAttr(el, `xmlns:${prefix}`);
    if (xmlnsUri) {
      return { typeName, xmlnsPrefix: prefix, xmlnsUri };
    }
  }
  return { typeName };
}

function parseXdtoPackages(el: XmlElement | undefined): WebServiceXdtoPackageRef[] {
  if (!el) {
    return [];
  }
  const result: WebServiceXdtoPackageRef[] = [];
  for (const item of elementChildren(el).filter((child) => child.localName === 'Item')) {
    const valueEl = findChild(item, 'Value');
    if (!valueEl) {
      continue;
    }
    const xsiType = getAttr(valueEl, 'xsi:type') ?? '';
    const value = textContent(valueEl).trim();
    const presentation = getChildText(item, 'Presentation');
    const checkState = getChildText(item, 'CheckState');
    result.push({
      kind: xsiType.endsWith('MDObjectRef') ? 'mdObjectRef' : 'uri',
      value,
      ...(presentation ? { presentation } : {}),
      ...(checkState ? { checkState } : {}),
    });
  }
  return result;
}

function parseDesignerSynonyms(synonymEl: XmlElement | undefined): LocalizedTextEntry[] {
  if (!synonymEl) {
    return [];
  }
  return elementChildren(synonymEl)
    .filter((child) => child.localName === 'item')
    .map((item) => ({
      lang: getChildText(item, 'lang'),
      content: getChildText(item, 'content'),
    }))
    .filter((entry) => entry.lang.length > 0);
}

function parseEdtSynonyms(el: XmlElement): LocalizedTextEntry[] {
  return elementChildren(el)
    .filter((child) => child.localName === 'synonym')
    .map((item) => ({
      lang: getChildText(item, 'key'),
      content: getChildText(item, 'value'),
    }))
    .filter((entry) => entry.lang.length > 0);
}

function createEmptyDesignerDocument(model: WebServiceModel): XmlDocument {
  const eol = '\r\n';
  const skeleton = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject xmlns="${NS_MDCLASSES}" xmlns:v8="${NS_V8}" xmlns:xr="${NS_XR}" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="${NS_XSI}" version="2.20">`,
    `\t<WebService uuid="${model.id || randomUUID()}">`,
    '\t\t<Properties/>',
    '\t\t<ChildObjects/>',
    '\t</WebService>',
    '</MetaDataObject>',
  ].join(eol);
  return parseXmlDocument(skeleton);
}

function reconcileOperations(
  childObjects: XmlElement,
  operations: readonly WebServiceOperationModel[],
  eol: string,
): void {
  const existingById = new Map<string, XmlElement>();
  const existingByName = new Map<string, XmlElement>();
  const preservedNodes: XmlChildNode[] = [];

  for (const node of childObjects.children) {
    if (node.kind === 'element' && node.localName === 'Operation') {
      const id = getAttr(node, 'uuid');
      const name = getChildText(findChild(node, 'Properties'), 'Name');
      if (id) {
        existingById.set(id, node);
      }
      if (name) {
        existingByName.set(name.toLocaleLowerCase('ru-RU'), node);
      }
    } else if (!(node.kind === 'text' && node.text.trim() === '')) {
      preservedNodes.push(node);
    }
  }

  const nextChildren: XmlChildNode[] = [...preservedNodes];
  for (const op of operations) {
    const matched = (op.id && existingById.get(op.id))
      || (op.name && existingByName.get(op.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    const opEl = matched ?? createElement('Operation', [
      makeAttr('uuid', op.id || randomUUID()),
    ]);
    updateOperationElement(opEl, op, eol);
    nextChildren.push({ kind: 'text', text: `${eol}\t\t\t` }, opEl);
  }
  if (nextChildren.length > 0) {
    nextChildren.push({ kind: 'text', text: `${eol}\t\t` });
  }
  childObjects.children = nextChildren;
  attachParents(childObjects);
}

function updateOperationElement(opEl: XmlElement, op: WebServiceOperationModel, eol: string): void {
  ensureUuidAttr(opEl, op.id);
  const props = ensureChild(opEl, 'Properties', `${eol}\t\t\t\t`);
  setTextProperty(props, 'Name', op.name, `${eol}\t\t\t\t\t`);
  setSynonymsProperty(props, 'Synonym', op.synonyms, `${eol}\t\t\t\t\t`, eol);
  setTextProperty(props, 'Comment', op.comment, `${eol}\t\t\t\t\t`);
  setXdtoTypeProperty(props, 'XDTOReturningValueType', op.returnType, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'Nillable', String(op.nillable), `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'Transactioned', String(op.transactioned), `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'ProcedureName', op.procedureName, `${eol}\t\t\t\t\t`);
  setTextProperty(props, 'DataLockControlMode', op.dataLockControlMode, `${eol}\t\t\t\t\t`);

  const childObjects = ensureChild(opEl, 'ChildObjects', `${eol}\t\t\t\t`);
  reconcileParameters(childObjects, op.parameters, eol);
}

function reconcileParameters(
  childObjects: XmlElement,
  parameters: readonly WebServiceParameterModel[],
  eol: string,
): void {
  const existingById = new Map<string, XmlElement>();
  const existingByName = new Map<string, XmlElement>();
  const preservedNodes: XmlChildNode[] = [];

  for (const node of childObjects.children) {
    if (node.kind === 'element' && node.localName === 'Parameter') {
      const id = getAttr(node, 'uuid');
      const name = getChildText(findChild(node, 'Properties'), 'Name');
      if (id) {
        existingById.set(id, node);
      }
      if (name) {
        existingByName.set(name.toLocaleLowerCase('ru-RU'), node);
      }
    } else if (!(node.kind === 'text' && node.text.trim() === '')) {
      preservedNodes.push(node);
    }
  }

  const nextChildren: XmlChildNode[] = [...preservedNodes];
  for (const param of parameters) {
    const matched = (param.id && existingById.get(param.id))
      || (param.name && existingByName.get(param.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    const paramEl = matched ?? createElement('Parameter', [
      makeAttr('uuid', param.id || randomUUID()),
    ]);
    updateParameterElement(paramEl, param, eol);
    nextChildren.push({ kind: 'text', text: `${eol}\t\t\t\t\t` }, paramEl);
  }
  if (nextChildren.length > 0) {
    nextChildren.push({ kind: 'text', text: `${eol}\t\t\t\t` });
  }
  childObjects.children = nextChildren;
  attachParents(childObjects);
}

function updateParameterElement(
  paramEl: XmlElement,
  param: WebServiceParameterModel,
  eol: string,
): void {
  ensureUuidAttr(paramEl, param.id);
  const props = ensureChild(paramEl, 'Properties', `${eol}\t\t\t\t\t\t`);
  setTextProperty(props, 'Name', param.name, `${eol}\t\t\t\t\t\t\t`);
  setSynonymsProperty(props, 'Synonym', param.synonyms, `${eol}\t\t\t\t\t\t\t`, eol);
  setTextProperty(props, 'Comment', param.comment, `${eol}\t\t\t\t\t\t\t`);
  setXdtoTypeProperty(props, 'XDTOValueType', param.valueType, `${eol}\t\t\t\t\t\t\t`);
  setTextProperty(props, 'Nillable', String(param.nillable), `${eol}\t\t\t\t\t\t\t`);
  setTextProperty(props, 'TransferDirection', param.transferDirection, `${eol}\t\t\t\t\t\t\t`);
}

function setXdtoPackagesProperty(
  props: XmlElement,
  packages: readonly WebServiceXdtoPackageRef[],
  indent: string,
  eol: string,
): void {
  let el = findChild(props, 'XDTOPackages');
  if (!el) {
    el = createElement('XDTOPackages');
    appendWithIndent(props, el, indent);
  }
  if (packages.length === 0) {
    el.children = [];
    return;
  }
  const innerIndent = `${indent}\t`;
  const itemIndent = `${innerIndent}\t`;
  const nextChildren: XmlChildNode[] = [];
  for (const pkg of packages) {
    const itemEl = createElement('xr:Item');
    const presEl = createElement('xr:Presentation');
    if (pkg.presentation) {
      presEl.children = [{ kind: 'text', text: pkg.presentation }];
    }
    const checkEl = createElement('xr:CheckState');
    checkEl.children = [{ kind: 'text', text: pkg.checkState ?? '0' }];
    const valEl = createElement('xr:Value', [
      makeAttr('xsi:type', pkg.kind === 'mdObjectRef' ? 'xr:MDObjectRef' : 'xs:string'),
    ]);
    valEl.children = [{ kind: 'text', text: pkg.value }];

    itemEl.children = [
      { kind: 'text', text: itemIndent }, presEl,
      { kind: 'text', text: itemIndent }, checkEl,
      { kind: 'text', text: itemIndent }, valEl,
      { kind: 'text', text: innerIndent },
    ];
    nextChildren.push({ kind: 'text', text: innerIndent }, itemEl);
  }
  nextChildren.push({ kind: 'text', text: indent });
  el.children = nextChildren;
  attachParents(el);
  void eol;
}

function setXdtoTypeProperty(
  props: XmlElement,
  tagName: string,
  typeRef: XdtoTypeRef,
  indent: string,
): void {
  let el = findChild(props, tagName);
  if (!el) {
    el = createElement(tagName);
    appendWithIndent(props, el, indent);
  }
  const preservedAttrs = el.attributes.filter((a) => !a.name.startsWith('xmlns:'));
  if (typeRef.xmlnsPrefix && typeRef.xmlnsUri) {
    preservedAttrs.push(makeAttr(`xmlns:${typeRef.xmlnsPrefix}`, typeRef.xmlnsUri));
  }
  el.attributes = preservedAttrs;
  if (!typeRef.typeName) {
    el.children = [];
    return;
  }
  el.children = [{ kind: 'text', text: typeRef.typeName }];
}

function setTextProperty(props: XmlElement, tagName: string, value: string, indent: string): void {
  let el = findChild(props, tagName);
  if (!el) {
    el = createElement(tagName);
    appendWithIndent(props, el, indent);
  }
  if (!value) {
    el.children = [];
    return;
  }
  el.children = [{ kind: 'text', text: value }];
}

function setSynonymsProperty(
  props: XmlElement,
  tagName: string,
  entries: readonly LocalizedTextEntry[],
  indent: string,
  eol: string,
): void {
  let el = findChild(props, tagName);
  if (!el) {
    el = createElement(tagName);
    appendWithIndent(props, el, indent);
  }
  if (entries.length === 0) {
    el.children = [];
    return;
  }
  const innerIndent = `${indent}\t`;
  const leafIndent = `${innerIndent}\t`;
  const nextChildren: XmlChildNode[] = [];
  for (const entry of entries) {
    if (!entry.lang) {
      continue;
    }
    const langEl = createElement('v8:lang');
    langEl.children = [{ kind: 'text', text: entry.lang }];
    const contentEl = createElement('v8:content');
    if (entry.content) {
      contentEl.children = [{ kind: 'text', text: entry.content }];
    }
    const itemEl = createElement('v8:item');
    itemEl.children = [
      { kind: 'text', text: leafIndent }, langEl,
      { kind: 'text', text: leafIndent }, contentEl,
      { kind: 'text', text: innerIndent },
    ];
    nextChildren.push({ kind: 'text', text: innerIndent }, itemEl);
  }
  if (nextChildren.length === 0) {
    el.children = [];
    return;
  }
  nextChildren.push({ kind: 'text', text: indent });
  el.children = nextChildren;
  attachParents(el);
  void eol;
}

function ensureUuidAttr(el: XmlElement, id: string): void {
  const existing = el.attributes.find((a) => a.name === 'uuid');
  const value = id || existing?.value || randomUUID();
  if (existing) {
    existing.value = value;
  } else {
    el.attributes.unshift(makeAttr('uuid', value));
  }
}

function ensureChild(parent: XmlElement, tagName: string, indent: string): XmlElement {
  const existing = findChild(parent, tagName);
  if (existing) {
    return existing;
  }
  const el = createElement(tagName);
  appendWithIndent(parent, el, indent);
  return el;
}

function appendWithIndent(parent: XmlElement, child: XmlElement, indent: string): void {
  child.parent = parent;
  const closingIndent = indent.endsWith('\t') ? indent.slice(0, -1) : indent;
  const last = parent.children[parent.children.length - 1];
  if (last && last.kind === 'text' && isWhitespaceOnly(last.text)) {
    parent.children.pop();
  }
  parent.children.push({ kind: 'text', text: indent }, child, { kind: 'text', text: closingIndent });
}

function isWhitespaceOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      return false;
    }
  }
  return text.length > 0;
}

function makeAttr(name: string, value: string): XmlElement['attributes'][number] {
  const colonIdx = name.indexOf(':');
  return {
    name,
    localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
    value,
    quote: '"',
  };
}

function attachParents(parent: XmlElement): void {
  for (const child of parent.children) {
    if (child.kind === 'element') {
      child.parent = parent;
      attachParents(child);
    }
  }
}

function createElement(name: string, attributes: XmlElement['attributes'] = []): XmlElement {
  const colonIdx = name.indexOf(':');
  return {
    kind: 'element',
    name,
    localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
    attributes,
    children: [],
  };
}

function findChild(parent: XmlElement | undefined, localName: string): XmlElement | undefined {
  if (!parent) {
    return undefined;
  }
  return elementChildren(parent).find((child) => child.localName === localName);
}

function getChildText(parent: XmlElement | undefined, localName: string): string {
  const child = findChild(parent, localName);
  return child ? textContent(child).trim() : '';
}

function getAttr(el: XmlElement, name: string): string | undefined {
  return el.attributes.find((attr) => attr.name === name)?.value;
}

function normalizeReuseSessions(raw: string): WebServiceReuseSessions {
  return VALID_REUSE.has(raw) ? (raw as WebServiceReuseSessions) : 'DontUse';
}

function normalizeDataLockMode(raw: string): WebServiceDataLockMode {
  return VALID_LOCK.has(raw) ? (raw as WebServiceDataLockMode) : 'Managed';
}

function normalizeTransferDirection(raw: string): WebServiceTransferDirection {
  return VALID_DIR.has(raw) ? (raw as WebServiceTransferDirection) : 'In';
}

function parseBoolText(raw: string): boolean {
  return raw.toLocaleLowerCase('en-US') === 'true';
}

function parseSessionMaxAge(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 20;
}
