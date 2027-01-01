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
  attachParents,
  createElement,
  findChild,
  getAttr,
  getChildText,
  parseDesignerSynonyms,
  setTextProperty,
  type DesignerLocalizedTextEntry,
} from '../utils/xml/designerMetadataXmlHelpers';
import {
  KNOWN_EDT_CHILD_COLLECTIONS,
  KNOWN_EDT_LOCALIZED_PROPERTIES_SET,
  KNOWN_LOCALIZED_PROPERTIES_SET,
  type LocalizationEntryModel,
  type LocalizationEntryScope,
  type LocalizationModel,
  type LocalizationWorkspaceContext,
} from './localizationTypes';
import { emptyLocalizationWorkspaceContext } from './localizationWorkspaceContext';

const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';

interface DesignerSlotRef {
  readonly key: string;
  readonly scope: LocalizationEntryScope;
  readonly ownerPath: string;
  readonly ownerKind: string;
  readonly ownerName: string;
  readonly propertyName: string;
  readonly tagName: string;
  readonly element: XmlElement;
  readonly values: readonly DesignerLocalizedTextEntry[];
}

function getKnownLangCodeSet(ctx: LocalizationWorkspaceContext): ReadonlySet<string> {
  return new Set(
    ctx.languages
      .map((l) => l.languageCode.trim().toLocaleLowerCase('en-US'))
      .filter((c) => c.length > 0),
  );
}

function findUnknownLanguages(
  values: readonly DesignerLocalizedTextEntry[],
  knownCodes: ReadonlySet<string>,
): string[] {
  if (knownCodes.size === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const v of values) {
    const code = v.lang.trim();
    const key = code.toLocaleLowerCase('en-US');
    if (code && !knownCodes.has(key) && !seen.has(key)) {
      seen.add(key);
      result.push(code);
    }
  }
  return result;
}

function isDesignerLocalizedElement(el: XmlElement): boolean {
  if (KNOWN_LOCALIZED_PROPERTIES_SET.has(el.localName)) {
    return true;
  }
  return elementChildren(el).some((child) => child.localName === 'item');
}

function collectPropertySlots(
  propsEl: XmlElement | undefined,
  scope: LocalizationEntryScope,
  ownerPath: string,
  ownerKind: string,
  ownerName: string,
  out: DesignerSlotRef[],
): void {
  if (!propsEl) {
    return;
  }
  for (const child of elementChildren(propsEl)) {
    if (!isDesignerLocalizedElement(child)) {
      continue;
    }
    const key = ownerPath ? `${ownerPath}.${child.localName}` : child.localName;
    out.push({
      key,
      scope,
      ownerPath,
      ownerKind,
      ownerName,
      propertyName: child.localName,
      tagName: child.name,
      element: child,
      values: parseDesignerSynonyms(child),
    });
  }
}

function collectChildObjectSlots(childObjectsEl: XmlElement | undefined, prefixPath: string, out: DesignerSlotRef[]): void {
  if (!childObjectsEl) {
    return;
  }
  for (const child of elementChildren(childObjectsEl)) {
    const props = findChild(child, 'Properties');
    const name = getChildText(props, 'Name') || getAttr(child, 'name') || '';
    if (!name) {
      continue;
    }
    const ownerPath = prefixPath ? `${prefixPath}.${child.localName}.${name}` : `${child.localName}.${name}`;
    collectPropertySlots(props, 'childObject', ownerPath, child.localName, name, out);
    collectChildObjectSlots(findChild(child, 'ChildObjects'), ownerPath, out);
  }
}

function collectDesignerSlots(objectEl: XmlElement): DesignerSlotRef[] {
  const out: DesignerSlotRef[] = [];
  const props = findChild(objectEl, 'Properties');
  const objName = getChildText(props, 'Name') || objectEl.localName;
  collectPropertySlots(props, 'object', '', objectEl.localName, objName, out);

  const stdAttrs = findChild(props, 'StandardAttributes');
  if (stdAttrs) {
    for (const stdAttr of elementChildren(stdAttrs)) {
      if (stdAttr.localName !== 'StandardAttribute') {
        continue;
      }
      const stdName = getAttr(stdAttr, 'name') || '';
      if (!stdName) {
        continue;
      }
      collectPropertySlots(stdAttr, 'standardAttribute', `StandardAttribute.${stdName}`, 'StandardAttribute', stdName, out);
    }
  }
  collectChildObjectSlots(findChild(objectEl, 'ChildObjects'), '', out);
  return out;
}

function findPrimaryDesignerObject(root: XmlElement): XmlElement | undefined {
  if (root.localName !== 'MetaDataObject') {
    return root;
  }
  return elementChildren(root)[0];
}

function collectUnknownCodesUnion(entries: readonly LocalizationEntryModel[]): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  for (const entry of entries) {
    for (const lang of entry.unknownLanguages) {
      const key = lang.toLocaleLowerCase('en-US');
      if (!seen.has(key)) {
        seen.add(key);
        all.push(lang);
      }
    }
  }
  return all;
}

/** Parses multilingual entries from any Designer XML metadata object or EDT `.mdo` file (readonly). */
export function parseLocalizationXml(
  xml: string,
  filePath?: string,
  workspaceContext?: LocalizationWorkspaceContext,
): LocalizationModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(xml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML локализации: ${detail}`);
  }
  const ctx = workspaceContext ?? emptyLocalizationWorkspaceContext();
  const knownCodes = getKnownLangCodeSet(ctx);
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');
  const root = doc.root;

  if (root.localName === 'MetaDataObject') {
    const objEl = findPrimaryDesignerObject(root);
    if (!objEl) {
      throw new Error('В файле MetaDataObject отсутствует объект метаданных.');
    }
    return buildDesignerModel(objEl, ctx, knownCodes, isMdoPath);
  }

  const hasMdclassNs = root.name.includes(':')
    || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
  if (hasMdclassNs || isMdoPath || !findChild(root, 'Properties')) {
    return buildEdtModel(root, ctx, knownCodes);
  }
  return buildDesignerModel(root, ctx, knownCodes, false);
}

function buildDesignerModel(
  objEl: XmlElement,
  ctx: LocalizationWorkspaceContext,
  knownCodes: ReadonlySet<string>,
  readonly: boolean,
): LocalizationModel {
  const props = findChild(objEl, 'Properties');
  const entries: LocalizationEntryModel[] = collectDesignerSlots(objEl).map((slot) => ({
    key: slot.key,
    scope: slot.scope,
    ownerPath: slot.ownerPath,
    ownerKind: slot.ownerKind,
    ownerName: slot.ownerName,
    propertyName: slot.propertyName,
    tagName: slot.tagName,
    values: slot.values,
    unknownLanguages: findUnknownLanguages(slot.values, knownCodes),
  }));
  return {
    mode: readonly ? 'readonly' : 'editable',
    ...(readonly ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format: readonly ? 'edt-inline' : 'designer',
    objectTag: objEl.localName,
    uuid: getAttr(objEl, 'uuid') ?? '',
    name: getChildText(props, 'Name') || objEl.localName,
    comment: getChildText(props, 'Comment'),
    ...(objEl.localName === 'Language' ? { languageCode: getChildText(props, 'LanguageCode') } : {}),
    preserveUnknownLanguages: true,
    entries,
    unknownLanguageCodes: collectUnknownCodesUnion(entries),
    workspaceContext: ctx,
  };
}

function edtTagToPascal(tag: string): string {
  return tag.charAt(0).toUpperCase() + tag.slice(1);
}

function parseEdtEntriesFromElement(
  el: XmlElement,
  scope: LocalizationEntryScope,
  ownerPath: string,
  ownerKind: string,
  ownerName: string,
  knownCodes: ReadonlySet<string>,
  out: LocalizationEntryModel[],
): void {
  const grouped = new Map<string, DesignerLocalizedTextEntry[]>();
  for (const child of elementChildren(el)) {
    if (!KNOWN_EDT_LOCALIZED_PROPERTIES_SET.has(child.localName)) {
      continue;
    }
    const lang = getChildText(child, 'key');
    if (!lang) {
      continue;
    }
    const list = grouped.get(child.localName) ?? [];
    list.push({ lang, content: getChildText(child, 'value') });
    grouped.set(child.localName, list);
  }
  for (const [tag, values] of grouped.entries()) {
    const propertyName = edtTagToPascal(tag);
    out.push({
      key: ownerPath ? `${ownerPath}.${propertyName}` : propertyName,
      scope,
      ownerPath,
      ownerKind,
      ownerName,
      propertyName,
      tagName: tag,
      values,
      unknownLanguages: findUnknownLanguages(values, knownCodes),
    });
  }
  for (const child of elementChildren(el)) {
    if (!KNOWN_EDT_CHILD_COLLECTIONS.includes(child.localName as (typeof KNOWN_EDT_CHILD_COLLECTIONS)[number])) {
      continue;
    }
    const childName = getChildText(child, 'name');
    if (!childName) {
      continue;
    }
    const childKind = edtTagToPascal(child.localName.replace(/s$/u, ''));
    const childPath = ownerPath ? `${ownerPath}.${childKind}.${childName}` : `${childKind}.${childName}`;
    parseEdtEntriesFromElement(child, 'childObject', childPath, childKind, childName, knownCodes, out);
  }
}

function buildEdtModel(
  root: XmlElement,
  ctx: LocalizationWorkspaceContext,
  knownCodes: ReadonlySet<string>,
): LocalizationModel {
  const entries: LocalizationEntryModel[] = [];
  const objTag = root.localName;
  const objName = getChildText(root, 'name') || objTag;
  parseEdtEntriesFromElement(root, 'object', '', objTag, objName, knownCodes, entries);
  return {
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    objectTag: objTag,
    uuid: getAttr(root, 'uuid') ?? '',
    name: objName,
    comment: getChildText(root, 'comment'),
    ...(objTag === 'Language' ? { languageCode: getChildText(root, 'languageCode') } : {}),
    preserveUnknownLanguages: true,
    entries,
    unknownLanguageCodes: collectUnknownCodesUnion(entries),
    workspaceContext: ctx,
  };
}

function sameLocalizedValues(
  a: readonly DesignerLocalizedTextEntry[],
  b: readonly DesignerLocalizedTextEntry[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].lang !== b[i].lang || a[i].content !== b[i].content) {
      return false;
    }
  }
  return true;
}

function mergeEffectiveValues(
  original: readonly DesignerLocalizedTextEntry[],
  next: readonly DesignerLocalizedTextEntry[],
  knownCodes: ReadonlySet<string>,
  preserveUnknown: boolean,
): DesignerLocalizedTextEntry[] {
  const nextClean = next.filter((v) => v.lang.trim().length > 0).map((v) => ({
    lang: v.lang.trim(),
    content: v.content,
  }));
  if (!preserveUnknown || knownCodes.size === 0) {
    return nextClean;
  }
  const nextByLower = new Map<string, DesignerLocalizedTextEntry>();
  for (const item of nextClean) {
    nextByLower.set(item.lang.toLocaleLowerCase('en-US'), item);
  }
  const result: DesignerLocalizedTextEntry[] = [];
  const emitted = new Set<string>();
  for (const orig of original) {
    const key = orig.lang.trim().toLocaleLowerCase('en-US');
    const updated = nextByLower.get(key);
    if (updated) {
      result.push(updated);
      emitted.add(key);
    } else if (!knownCodes.has(key)) {
      result.push(orig);
      emitted.add(key);
    }
  }
  for (const item of nextClean) {
    const key = item.lang.toLocaleLowerCase('en-US');
    if (!emitted.has(key)) {
      result.push(item);
      emitted.add(key);
    }
  }
  return result;
}

function detectElementIndent(el: XmlElement, fallback: string): string {
  const parent = el.parent;
  if (!parent) {
    return fallback;
  }
  const idx = parent.children.indexOf(el);
  if (idx > 0) {
    const prev = parent.children[idx - 1];
    if (prev.kind === 'text' && prev.text.trim() === '') {
      return prev.text;
    }
  }
  return fallback;
}

function setLocalizedElementInPlace(
  targetEl: XmlElement,
  effective: readonly DesignerLocalizedTextEntry[],
  eol: string,
): void {
  const baseIndent = detectElementIndent(targetEl, `${eol}\t\t\t`);
  const itemIndent = `${baseIndent}\t`;
  const leafIndent = `${itemIndent}\t`;

  const existingByLower = new Map<string, XmlElement>();
  for (const child of elementChildren(targetEl)) {
    if (child.localName === 'item') {
      const lang = getChildText(child, 'lang').toLocaleLowerCase('en-US');
      if (lang && !existingByLower.has(lang)) {
        existingByLower.set(lang, child);
      }
    }
  }

  if (effective.length === 0) {
    targetEl.children = [];
    return;
  }

  const nextChildren: XmlChildNode[] = [];
  for (const entry of effective) {
    const key = entry.lang.toLocaleLowerCase('en-US');
    const existing = existingByLower.get(key);
    if (existing) {
      const contentEl = findChild(existing, 'content');
      if (contentEl) {
        const curText = textContent(contentEl);
        if (curText !== entry.content) {
          contentEl.children = entry.content ? [{ kind: 'text', text: entry.content }] : [];
        }
      } else {
        const newContent = createElement('v8:content');
        if (entry.content) {
          newContent.children = [{ kind: 'text', text: entry.content }];
        }
        existing.children.push({ kind: 'text', text: leafIndent }, newContent, { kind: 'text', text: itemIndent });
      }
      nextChildren.push({ kind: 'text', text: itemIndent }, existing);
    } else {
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
        { kind: 'text', text: itemIndent },
      ];
      nextChildren.push({ kind: 'text', text: itemIndent }, itemEl);
    }
  }
  nextChildren.push({ kind: 'text', text: baseIndent });
  targetEl.children = nextChildren;
  attachParents(targetEl);
}

/**
 * Losslessly serializes multilingual entries back to Designer XML.
 * Preserves unknown languages (by default), untouched tags (including self-closing), `xr:` prefixes, comments, BOM, and EOL.
 */
export function serializeLocalizationDesignerXml(
  model: LocalizationModel,
  originalXml: string,
  options?: { readonly preserveUnknownLanguages?: boolean },
): string {
  const preserveUnknown = options?.preserveUnknownLanguages ?? model.preserveUnknownLanguages ?? true;
  const doc = parseXmlDocument(originalXml);
  const objEl = findPrimaryDesignerObject(doc.root);
  if (!objEl) {
    throw new Error('Исходный XML не содержит объект метаданных.');
  }
  const eol = doc.lineEnding ?? '\r\n';
  const props = findChild(objEl, 'Properties');
  const propIndent = `${eol}\t\t\t`;

  if (props) {
    if (model.objectTag === 'Language' && model.languageCode !== undefined) {
      const origCode = getChildText(props, 'LanguageCode');
      if (origCode !== model.languageCode) {
        setTextProperty(props, 'LanguageCode', model.languageCode.trim(), propIndent);
      }
    }
    const origComment = getChildText(props, 'Comment');
    if (origComment !== model.comment) {
      setTextProperty(props, 'Comment', model.comment, propIndent);
    }
  }

  const knownCodes = getKnownLangCodeSet(model.workspaceContext);
  const slotByKey = new Map<string, DesignerSlotRef>();
  for (const slot of collectDesignerSlots(objEl)) {
    slotByKey.set(slot.key, slot);
  }

  for (const entry of model.entries) {
    const slot = slotByKey.get(entry.key);
    if (!slot) {
      continue;
    }
    const effective = mergeEffectiveValues(slot.values, entry.values, knownCodes, preserveUnknown);
    if (sameLocalizedValues(slot.values, effective)) {
      continue;
    }
    setLocalizedElementInPlace(slot.element, effective, eol);
  }

  return serializeXmlDocument(doc);
}
