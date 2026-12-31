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
  HTTP_SERVICE_METHODS,
  type HttpServiceHttpMethod,
  type HttpServiceMethodModel,
  type HttpServiceModel,
  type HttpServiceReuseSessions,
  type HttpServiceUrlTemplateModel,
  type LocalizedTextEntry,
} from './httpServiceTypes';

const NS_MDCLASSES = 'http://v8.1c.ru/8.3/MDClasses'; // NOSONAR — XML namespace URI per 1C MDClasses XSD, not an HTTP transport URL
const NS_V8 = 'http://v8.1c.ru/8.1/data/core'; // NOSONAR — XML namespace URI per 1C core XSD, not an HTTP transport URL
const VALID_METHODS = new Set<string>(HTTP_SERVICE_METHODS);

/** Parses a 1C HTTPService definition from Designer XML or EDT .mdo (readonly). */
export function parseHttpServiceXml(xml: string, filePath?: string): HttpServiceModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(xml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML HTTP-сервиса: ${detail}`);
  }

  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');

  if (root.localName === 'MetaDataObject') {
    const serviceEl = findChild(root, 'HTTPService');
    if (!serviceEl) {
      throw new Error('В корневом файле MetaDataObject отсутствует элемент HTTPService.');
    }
    return parseDesignerService(serviceEl, isMdoPath);
  }

  if (root.localName === 'HTTPService') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiService(root);
    }
    return {
      ...parseDesignerService(root, true),
      format: 'edt-inline',
      mode: 'readonly',
      readonlyReason: 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.',
    };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML HTTP-сервиса: <${root.name}>.`);
}

/**
 * Losslessly serializes an HTTPService model back to Designer XML, preserving BOM, EOL,
 * declaration, namespaces, <InternalInfo>, unknown properties, unknown languages, and
 * non-URLTemplate/Method child elements.
 */
export function serializeHttpServiceDesignerXml(
  model: HttpServiceModel,
  originalXml?: string,
): string {
  const doc = originalXml ? parseXmlDocument(originalXml) : createEmptyDesignerDocument(model);
  const root = doc.root;
  const serviceEl = root.localName === 'MetaDataObject' ? findChild(root, 'HTTPService') : root;
  if (!serviceEl) {
    throw new Error('Исходный XML не содержит элемент HTTPService.');
  }

  const eol = doc.lineEnding ?? '\r\n';
  ensureUuidAttr(serviceEl, model.id);
  const props = ensureChild(serviceEl, 'Properties', `${eol}\t\t`);
  setTextProperty(props, 'Name', model.name, `${eol}\t\t\t`);
  setSynonymsProperty(props, 'Synonym', model.synonyms, `${eol}\t\t\t`, eol);
  setTextProperty(props, 'Comment', model.comment, `${eol}\t\t\t`);
  setTextProperty(props, 'RootURL', model.rootURL, `${eol}\t\t\t`);
  setTextProperty(props, 'ReuseSessions', model.reuseSessions, `${eol}\t\t\t`);
  setTextProperty(props, 'SessionMaxAge', String(model.sessionMaxAge), `${eol}\t\t\t`);

  const childObjects = ensureChild(serviceEl, 'ChildObjects', `${eol}\t\t`);
  reconcileUrlTemplates(childObjects, model.urlTemplates, eol);

  return serializeXmlDocument(doc);
}

function parseDesignerService(serviceEl: XmlElement, readonlyMode: boolean): HttpServiceModel {
  const props = findChild(serviceEl, 'Properties');
  const childObjects = findChild(serviceEl, 'ChildObjects');
  const urlTemplates = childObjects
    ? elementChildren(childObjects)
      .filter((el) => el.localName === 'URLTemplate')
      .map(parseDesignerUrlTemplate)
    : [];

  return {
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode
      ? { readonlyReason: 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.' }
      : {}),
    format: readonlyMode ? 'edt-inline' : 'designer',
    id: getAttr(serviceEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    rootURL: getChildText(props, 'RootURL'),
    reuseSessions: normalizeReuseSessions(getChildText(props, 'ReuseSessions')),
    sessionMaxAge: parseSessionMaxAge(getChildText(props, 'SessionMaxAge')),
    urlTemplates,
  };
}

function parseDesignerUrlTemplate(el: XmlElement): HttpServiceUrlTemplateModel {
  const props = findChild(el, 'Properties');
  const childObjects = findChild(el, 'ChildObjects');
  const methods = childObjects
    ? elementChildren(childObjects)
      .filter((child) => child.localName === 'Method')
      .map(parseDesignerMethod)
    : [];

  return {
    id: getAttr(el, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    template: getChildText(props, 'Template'),
    methods,
  };
}

function parseDesignerMethod(el: XmlElement): HttpServiceMethodModel {
  const props = findChild(el, 'Properties');
  return {
    id: getAttr(el, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    httpMethod: normalizeHttpMethod(getChildText(props, 'HTTPMethod')),
    handler: getChildText(props, 'Handler'),
  };
}

function parseEdtXmiService(root: XmlElement): HttpServiceModel {
  const urlTemplates = elementChildren(root)
    .filter((child) => child.localName === 'urlTemplates')
    .map((tplEl): HttpServiceUrlTemplateModel => ({
      id: getAttr(tplEl, 'uuid') ?? '',
      name: getChildText(tplEl, 'name'),
      synonyms: parseEdtSynonyms(tplEl),
      comment: getChildText(tplEl, 'comment'),
      template: getChildText(tplEl, 'template'),
      methods: elementChildren(tplEl)
        .filter((child) => child.localName === 'methods')
        .map((mEl): HttpServiceMethodModel => ({
          id: getAttr(mEl, 'uuid') ?? '',
          name: getChildText(mEl, 'name'),
          synonyms: parseEdtSynonyms(mEl),
          comment: getChildText(mEl, 'comment'),
          httpMethod: normalizeHttpMethod(getChildText(mEl, 'httpMethod')),
          handler: getChildText(mEl, 'handler'),
        })),
    }));

  return {
    mode: 'readonly',
    readonlyReason: 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.',
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: getChildText(root, 'name'),
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    rootURL: getChildText(root, 'rootURL'),
    reuseSessions: normalizeReuseSessions(getChildText(root, 'reuseSessions')),
    sessionMaxAge: parseSessionMaxAge(getChildText(root, 'sessionMaxAge')),
    urlTemplates,
  };
}

function parseDesignerSynonyms(synonymEl: XmlElement | undefined): LocalizedTextEntry[] {
  if (!synonymEl) {
    return [];
  }
  const result: LocalizedTextEntry[] = [];
  for (const item of elementChildren(synonymEl)) {
    if (item.localName !== 'item') {
      continue;
    }
    const lang = getChildText(item, 'lang').trim();
    const content = getChildText(item, 'content');
    if (lang) {
      result.push({ lang, content });
    }
  }
  return result;
}

function parseEdtSynonyms(owner: XmlElement): LocalizedTextEntry[] {
  const result: LocalizedTextEntry[] = [];
  for (const child of elementChildren(owner)) {
    if (child.localName !== 'synonym') {
      continue;
    }
    const lang = getChildText(child, 'key').trim();
    const content = getChildText(child, 'value');
    if (lang) {
      result.push({ lang, content });
    }
  }
  return result;
}

function reconcileUrlTemplates(
  childObjects: XmlElement,
  templates: readonly HttpServiceUrlTemplateModel[],
  eol: string,
): void {
  const existingById = new Map<string, XmlElement>();
  const otherChildren: XmlElement[] = [];

  for (const child of elementChildren(childObjects)) {
    if (child.localName === 'URLTemplate') {
      const id = getAttr(child, 'uuid');
      if (id) {
        existingById.set(id, child);
      }
    } else {
      otherChildren.push(child);
    }
  }

  const nextNodes: XmlChildNode[] = [];
  for (const tpl of templates) {
    const existing = tpl.id ? existingById.get(tpl.id) : undefined;
    const tplEl = existing ?? makeElement('URLTemplate', [{ name: 'uuid', localName: 'uuid', value: tpl.id || randomUUID(), quote: '"' }]);
    ensureUuidAttr(tplEl, tpl.id);
    const props = ensureChild(tplEl, 'Properties', `${eol}\t\t\t\t`);
    setTextProperty(props, 'Name', tpl.name, `${eol}\t\t\t\t\t`);
    setSynonymsProperty(props, 'Synonym', tpl.synonyms, `${eol}\t\t\t\t\t`, eol);
    setTextProperty(props, 'Comment', tpl.comment, `${eol}\t\t\t\t\t`);
    setTextProperty(props, 'Template', tpl.template, `${eol}\t\t\t\t\t`);

    const tplChildren = ensureChild(tplEl, 'ChildObjects', `${eol}\t\t\t\t`);
    reconcileMethods(tplChildren, tpl.methods, eol);

    nextNodes.push({ kind: 'text', text: `${eol}\t\t\t` }, tplEl);
  }

  for (const other of otherChildren) {
    nextNodes.push({ kind: 'text', text: `${eol}\t\t\t` }, other);
  }

  if (nextNodes.length > 0) {
    nextNodes.push({ kind: 'text', text: `${eol}\t\t` });
  }
  childObjects.children = nextNodes;
  attachParents(childObjects);
}

function reconcileMethods(
  childObjects: XmlElement,
  methods: readonly HttpServiceMethodModel[],
  eol: string,
): void {
  const existingById = new Map<string, XmlElement>();
  const otherChildren: XmlElement[] = [];

  for (const child of elementChildren(childObjects)) {
    if (child.localName === 'Method') {
      const id = getAttr(child, 'uuid');
      if (id) {
        existingById.set(id, child);
      }
    } else {
      otherChildren.push(child);
    }
  }

  const nextNodes: XmlChildNode[] = [];
  for (const method of methods) {
    const existing = method.id ? existingById.get(method.id) : undefined;
    const methodEl = existing ?? makeElement('Method', [{ name: 'uuid', localName: 'uuid', value: method.id || randomUUID(), quote: '"' }]);
    ensureUuidAttr(methodEl, method.id);
    const props = ensureChild(methodEl, 'Properties', `${eol}\t\t\t\t\t\t`);
    setTextProperty(props, 'Name', method.name, `${eol}\t\t\t\t\t\t\t`);
    setSynonymsProperty(props, 'Synonym', method.synonyms, `${eol}\t\t\t\t\t\t\t`, eol);
    setTextProperty(props, 'Comment', method.comment, `${eol}\t\t\t\t\t\t\t`);
    setTextProperty(props, 'HTTPMethod', method.httpMethod, `${eol}\t\t\t\t\t\t\t`);
    setTextProperty(props, 'Handler', method.handler, `${eol}\t\t\t\t\t\t\t`);

    nextNodes.push({ kind: 'text', text: `${eol}\t\t\t\t\t` }, methodEl);
  }

  for (const other of otherChildren) {
    nextNodes.push({ kind: 'text', text: `${eol}\t\t\t\t\t` }, other);
  }

  if (nextNodes.length > 0) {
    nextNodes.push({ kind: 'text', text: `${eol}\t\t\t\t` });
  }
  childObjects.children = nextNodes;
  attachParents(childObjects);
}

function createEmptyDesignerDocument(model: HttpServiceModel): XmlDocument {
  const serviceEl = makeElement('HTTPService', [
    { name: 'uuid', localName: 'uuid', value: model.id || randomUUID(), quote: '"' },
  ]);
  const root = makeElement('MetaDataObject', [
    { name: 'xmlns', localName: 'xmlns', value: NS_MDCLASSES, quote: '"' },
    { name: 'xmlns:v8', localName: 'v8', value: NS_V8, quote: '"' },
    { name: 'version', localName: 'version', value: '2.20', quote: '"' },
  ]);
  root.children = [{ kind: 'text', text: '\r\n\t' }, serviceEl, { kind: 'text', text: '\r\n' }];
  attachParents(root);
  return {
    declaration: '<?xml version="1.0" encoding="UTF-8"?>',
    hasBom: false,
    lineEnding: '\r\n',
    root,
  };
}

function setTextProperty(props: XmlElement, localName: string, value: string, indent: string): void {
  const existing = findChild(props, localName);
  if (existing) {
    existing.children = value === '' ? [] : [{ kind: 'text', text: value }];
    return;
  }
  const el = makeElement(localName, []);
  el.children = value === '' ? [] : [{ kind: 'text', text: value }];
  appendFormattedChild(props, el, indent);
}

function setSynonymsProperty(
  props: XmlElement,
  localName: string,
  entries: readonly LocalizedTextEntry[],
  indent: string,
  eol: string,
): void {
  const el = ensureChild(props, localName, indent);
  const existingByLang = new Map<string, XmlElement>();
  const extraItems: XmlElement[] = [];

  for (const child of elementChildren(el)) {
    if (child.localName !== 'item') {
      extraItems.push(child);
      continue;
    }
    const lang = getChildText(child, 'lang').trim();
    if (lang) {
      existingByLang.set(lang, child);
    }
  }

  const nextNodes: XmlChildNode[] = [];
  const itemIndent = `${indent}\t`;
  for (const entry of entries) {
    const lang = entry.lang.trim();
    if (!lang) {
      continue;
    }
    const item = existingByLang.get(lang) ?? makeElement('v8:item', []);
    existingByLang.delete(lang);
    setTextProperty(item, 'lang', lang, `${itemIndent}\t`);
    setTextProperty(item, 'content', entry.content, `${itemIndent}\t`);
    fixV8TagNames(item);
    nextNodes.push({ kind: 'text', text: itemIndent }, item);
  }
  for (const extra of extraItems) {
    nextNodes.push({ kind: 'text', text: itemIndent }, extra);
  }
  if (nextNodes.length > 0) {
    nextNodes.push({ kind: 'text', text: indent });
  } else {
    el.children = [];
    void eol;
    return;
  }
  el.children = nextNodes;
  attachParents(el);
}

function fixV8TagNames(item: XmlElement): void {
  item.name = 'v8:item';
  item.localName = 'item';
  for (const child of elementChildren(item)) {
    if (child.localName === 'lang') {
      child.name = 'v8:lang';
    } else if (child.localName === 'content') {
      child.name = 'v8:content';
    }
  }
}

function ensureChild(parent: XmlElement, localName: string, indent: string): XmlElement {
  const existing = findChild(parent, localName);
  if (existing) {
    return existing;
  }
  const el = makeElement(localName, []);
  appendFormattedChild(parent, el, indent);
  return el;
}

function appendFormattedChild(parent: XmlElement, child: XmlElement, indent: string): void {
  child.parent = parent;
  const last = parent.children[parent.children.length - 1];
  if (last && last.kind === 'text' && /^[\r\n\t ]+$/.test(last.text)) {
    parent.children.splice(parent.children.length - 1, 0, { kind: 'text', text: indent }, child);
  } else {
    const closeIndent = indent.length > 1 ? indent.slice(0, -1) : indent;
    parent.children.push({ kind: 'text', text: indent }, child, { kind: 'text', text: closeIndent });
  }
}

function makeElement(name: string, attributes: XmlElement['attributes']): XmlElement {
  const sep = name.indexOf(':');
  return {
    kind: 'element',
    name,
    localName: sep >= 0 ? name.slice(sep + 1) : name,
    attributes,
    children: [],
  };
}

function ensureUuidAttr(el: XmlElement, preferredId: string): void {
  const existing = el.attributes.find((a) => a.localName === 'uuid');
  const nextVal = preferredId.trim() || existing?.value || randomUUID();
  if (existing) {
    existing.value = nextVal;
  } else {
    el.attributes.unshift({ name: 'uuid', localName: 'uuid', value: nextVal, quote: '"' });
  }
}

function attachParents(parent: XmlElement): void {
  for (const child of parent.children) {
    if (child.kind === 'element') {
      child.parent = parent;
      attachParents(child);
    }
  }
}

function findChild(parent: XmlElement | undefined, localName: string): XmlElement | undefined {
  if (!parent) {
    return undefined;
  }
  return elementChildren(parent).find((child) => child.localName === localName);
}

function getChildText(parent: XmlElement | undefined, localName: string): string {
  const child = findChild(parent, localName);
  return child ? textContent(child) : '';
}

function getAttr(el: XmlElement, localName: string): string | undefined {
  return el.attributes.find((a) => a.localName === localName)?.value;
}

function normalizeHttpMethod(raw: string): HttpServiceHttpMethod {
  const upper = raw.trim().toUpperCase();
  return VALID_METHODS.has(upper) ? (upper as HttpServiceHttpMethod) : 'ANY';
}

function normalizeReuseSessions(raw: string): HttpServiceReuseSessions {
  return raw.trim() === 'DontUse' ? 'DontUse' : 'AutoUse';
}

function parseSessionMaxAge(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 20;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 20;
}
