import { randomUUID } from 'crypto';
import {
  elementChildren,
  textContent,
  type XmlChildNode,
  type XmlElement,
} from '../../compareMerge/xml/xmlDom';

export interface DesignerLocalizedTextEntry {
  readonly lang: string;
  readonly content: string;
}

export function findChild(parent: XmlElement | undefined, localName: string): XmlElement | undefined {
  if (!parent) {
    return undefined;
  }
  return elementChildren(parent).find((child) => child.localName === localName);
}

export function getChildText(parent: XmlElement | undefined, localName: string): string {
  const child = findChild(parent, localName);
  return child ? textContent(child).trim() : '';
}

export function getAttr(el: XmlElement, name: string): string | undefined {
  return el.attributes.find((attr) => attr.name === name)?.value;
}

export function makeAttr(name: string, value: string): XmlElement['attributes'][number] {
  const colonIdx = name.indexOf(':');
  return {
    name,
    localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
    value,
    quote: '"',
  };
}

export function createElement(name: string, attributes: XmlElement['attributes'] = []): XmlElement {
  const colonIdx = name.indexOf(':');
  return {
    kind: 'element',
    name,
    localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
    attributes,
    children: [],
  };
}

export function attachParents(parent: XmlElement): void {
  for (const child of parent.children) {
    if (child.kind === 'element') {
      child.parent = parent;
      attachParents(child);
    }
  }
}

export function isWhitespaceOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      return false;
    }
  }
  return text.length > 0;
}

export function appendWithIndent(parent: XmlElement, child: XmlElement, indent: string): void {
  child.parent = parent;
  const closingIndent = indent.endsWith('\t') ? indent.slice(0, -1) : indent;
  const last = parent.children[parent.children.length - 1];
  if (last && last.kind === 'text' && isWhitespaceOnly(last.text)) {
    parent.children.pop();
  }
  parent.children.push({ kind: 'text', text: indent }, child, { kind: 'text', text: closingIndent });
}

export function ensureChild(parent: XmlElement, tagName: string, indent: string): XmlElement {
  const existing = findChild(parent, tagName);
  if (existing) {
    return existing;
  }
  const el = createElement(tagName);
  appendWithIndent(parent, el, indent);
  return el;
}

export function ensureUuidAttr(el: XmlElement, id: string): string {
  const existing = el.attributes.find((a) => a.name === 'uuid');
  const value = id.trim() || existing?.value || randomUUID();
  if (existing) {
    existing.value = value;
  } else {
    el.attributes.unshift(makeAttr('uuid', value));
  }
  return value;
}

export function setTextProperty(props: XmlElement, tagName: string, value: string, indent: string): void {
  let el = findChild(props, tagName);
  if (!el) {
    el = createElement(tagName);
    appendWithIndent(props, el, indent);
  }
  el.children = value ? [{ kind: 'text', text: value }] : [];
}

export function parseDesignerSynonyms(synonymEl: XmlElement | undefined): DesignerLocalizedTextEntry[] {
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

export function parseEdtSynonyms(el: XmlElement): DesignerLocalizedTextEntry[] {
  return elementChildren(el)
    .filter((child) => child.localName === 'synonym')
    .map((item) => ({
      lang: getChildText(item, 'key'),
      content: getChildText(item, 'value'),
    }))
    .filter((entry) => entry.lang.length > 0);
}

export function setSynonymsProperty(
  props: XmlElement,
  tagName: string,
  entries: readonly DesignerLocalizedTextEntry[],
  indent: string,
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
}

export function reconcileNamedChildren<T extends { readonly id: string; readonly name: string }>(
  childObjects: XmlElement,
  tagName: string,
  items: readonly T[],
  itemIndent: string,
  closingIndent: string,
  updateElement: (el: XmlElement, item: T) => void,
): void {
  const existingById = new Map<string, XmlElement>();
  const existingByName = new Map<string, XmlElement>();
  const preservedNodes: XmlChildNode[] = [];

  for (const node of childObjects.children) {
    if (node.kind === 'element' && node.localName === tagName) {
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
  for (const item of items) {
    const matched = (item.id && existingById.get(item.id))
      || (item.name && existingByName.get(item.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    const el = matched ?? createElement(tagName, [makeAttr('uuid', item.id || randomUUID())]);
    updateElement(el, item);
    nextChildren.push({ kind: 'text', text: itemIndent }, el);
  }
  if (nextChildren.length > 0) {
    nextChildren.push({ kind: 'text', text: closingIndent });
  }
  childObjects.children = nextChildren;
  attachParents(childObjects);
}

/** Ensures `<InternalInfo>` has `<xr:GeneratedType name="..." category="...">`, preserving sibling entries. */
export function ensureGeneratedType(
  ownerEl: XmlElement,
  expectedName: string,
  category: string,
  infoIndent: string,
  genIndent: string,
  leafIndent: string,
): void {
  const internalInfo = ensureChild(ownerEl, 'InternalInfo', infoIndent);
  const existing = elementChildren(internalInfo).find(
    (el) => el.localName === 'GeneratedType' && getAttr(el, 'category') === category,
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
    makeAttr('category', category),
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
  appendWithIndent(internalInfo, genEl, genIndent);
  attachParents(internalInfo);
}

/** Linear-time 1C metadata identifier check (ASCII + Cyrillic letters, digits, underscore). */
export function isValid1cIdentifier(name: string): boolean {
  if (name.length === 0) {
    return false;
  }
  if (!isIdentStartChar(name.charCodeAt(0))) {
    return false;
  }
  for (let i = 1; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (!isIdentStartChar(code) && !(code >= 0x30 && code <= 0x39)) {
      return false;
    }
  }
  return true;
}

function isIdentStartChar(code: number): boolean {
  return code === 0x5f // _
    || (code >= 0x41 && code <= 0x5a) // A-Z
    || (code >= 0x61 && code <= 0x7a) // a-z
    || (code >= 0x410 && code <= 0x44f) // А-я
    || code === 0x401 // Ё
    || code === 0x451; // ё
}
