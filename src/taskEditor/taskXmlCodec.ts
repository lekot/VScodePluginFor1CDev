import {
  elementChildren,
  parseXmlDocument,
  serializeXmlDocument,
  type XmlChildNode,
  type XmlDocument,
  type XmlElement,
} from '../compareMerge/xml/xmlDom';
import {
  appendWithIndent,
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
  TASK_AUTO_PREFIX_VALUES,
  TASK_FILL_CHECKING_VALUES,
  TASK_INDEXING_VALUES,
  TASK_USE_DONT_USE_VALUES,
  type TaskAddressingAttributeModel,
  type TaskAddressingWorkspaceContext,
  type TaskAutoPrefix,
  type TaskFillChecking,
  type TaskIndexing,
  type TaskModel,
  type TaskUseDontUse,
} from './taskTypes';
import { emptyTaskWorkspaceContext, extractDesignerRawTypes } from './taskWorkspaceContext';

const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';

const VALID_AUTO_PREFIX = new Set<string>(TASK_AUTO_PREFIX_VALUES);
const VALID_INDEXING = new Set<string>(TASK_INDEXING_VALUES);
const VALID_FILL_CHECKING = new Set<string>(TASK_FILL_CHECKING_VALUES);
const VALID_USE_DONT_USE = new Set<string>(TASK_USE_DONT_USE_VALUES);

/** Parses a 1C Task metadata object from Designer XML or EDT `.mdo` (readonly). */
export function parseTaskXml(
  xml: string,
  filePath?: string,
  workspaceContext?: TaskAddressingWorkspaceContext,
): TaskModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(xml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML задачи: ${detail}`);
  }
  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');
  const ctx = workspaceContext ?? emptyTaskWorkspaceContext();

  if (root.localName === 'MetaDataObject') {
    const taskEl = findChild(root, 'Task');
    if (!taskEl) {
      throw new Error('В файле MetaDataObject отсутствует элемент Task.');
    }
    return parseDesignerTask(taskEl, ctx, isMdoPath);
  }

  if (root.localName === 'Task') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiTask(root, ctx);
    }
    const base = parseDesignerTask(root, ctx, true);
    return { ...base, format: 'edt-inline', mode: 'readonly', readonlyReason: READONLY_EDT_REASON };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML задачи: <${root.name}>.`);
}

/**
 * Losslessly serializes Task addressing rules and `<AddressingAttribute>` children back to Designer XML.
 * Preserves BOM, EOL, `<InternalInfo>`, `<StandardAttributes>`, non-addressing properties, and other children.
 */
export function serializeTaskDesignerXml(model: TaskModel, originalXml: string): string {
  const doc = parseXmlDocument(originalXml);
  const root = doc.root;
  const taskEl = root.localName === 'MetaDataObject' ? findChild(root, 'Task') : root;
  if (!taskEl) {
    throw new Error('Исходный XML не содержит элемент Task.');
  }
  const eol = doc.lineEnding ?? '\r\n';
  const props = ensureChild(taskEl, 'Properties', `${eol}\t\t`);
  const propIndent = `${eol}\t\t\t`;

  setSynonymsProperty(props, 'Synonym', model.synonyms, propIndent);
  setTextProperty(props, 'Comment', model.comment, propIndent);
  setTextProperty(props, 'Addressing', model.addressing.trim(), propIndent);
  setTextProperty(props, 'MainAddressingAttribute', formatMainAddressingAttrRef(model.name, model.mainAddressingAttribute), propIndent);
  setTextProperty(props, 'CurrentPerformer', model.currentPerformer.trim(), propIndent);
  setTextProperty(props, 'TaskNumberAutoPrefix', model.taskNumberAutoPrefix, propIndent);

  const childObjects = ensureChild(taskEl, 'ChildObjects', `${eol}\t\t`);
  reconcileNamedChildren(
    childObjects,
    'AddressingAttribute',
    model.addressingAttributes,
    `${eol}\t\t\t`,
    `${eol}\t\t`,
    (attrEl, attr) => updateAddressingAttributeElement(attrEl, attr, eol),
  );
  return serializeXmlDocument(doc);
}

/** Extracts bare addressing attribute name from `Task.<Task>.AddressingAttribute.<Attr>` or returns trimmed text. */
export function extractMainAddressingAttrName(rawRef: string): string {
  const trimmed = rawRef.trim();
  if (!trimmed) {
    return '';
  }
  const marker = '.AddressingAttribute.';
  const idx = trimmed.lastIndexOf(marker);
  return idx >= 0 ? trimmed.slice(idx + marker.length).trim() : trimmed;
}

function formatMainAddressingAttrRef(taskName: string, rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.includes('.AddressingAttribute.')
    ? trimmed
    : `Task.${taskName}.AddressingAttribute.${trimmed}`;
}

function parseDesignerTask(
  taskEl: XmlElement,
  workspaceContext: TaskAddressingWorkspaceContext,
  readonlyMode: boolean,
): TaskModel {
  const props = findChild(taskEl, 'Properties');
  const childObjects = findChild(taskEl, 'ChildObjects');
  const addressingAttributes: TaskAddressingAttributeModel[] = childObjects
    ? elementChildren(childObjects)
      .filter((el) => el.localName === 'AddressingAttribute')
      .map(parseDesignerAddressingAttr)
    : [];

  return {
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format: readonlyMode ? 'edt-inline' : 'designer',
    id: getAttr(taskEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    addressing: getChildText(props, 'Addressing'),
    mainAddressingAttribute: extractMainAddressingAttrName(getChildText(props, 'MainAddressingAttribute')),
    currentPerformer: getChildText(props, 'CurrentPerformer'),
    taskNumberAutoPrefix: normalizeEnum(getChildText(props, 'TaskNumberAutoPrefix'), VALID_AUTO_PREFIX, 'DontUse') as TaskAutoPrefix,
    addressingAttributes,
    workspaceContext,
  };
}

function parseDesignerAddressingAttr(el: XmlElement): TaskAddressingAttributeModel {
  const props = findChild(el, 'Properties');
  const typeInfo = extractDesignerRawTypes(findChild(props, 'Type'));
  return {
    id: getAttr(el, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    rawTypes: typeInfo.rawTypes,
    typeEditable: !typeInfo.hasTypeSet && !typeInfo.hasQualifiers && typeInfo.rawTypes.length === 1,
    addressingDimension: getChildText(props, 'AddressingDimension'),
    indexing: normalizeEnum(getChildText(props, 'Indexing'), VALID_INDEXING, 'DontIndex') as TaskIndexing,
    fillChecking: normalizeEnum(getChildText(props, 'FillChecking'), VALID_FILL_CHECKING, 'DontCheck') as TaskFillChecking,
    fullTextSearch: normalizeEnum(getChildText(props, 'FullTextSearch'), VALID_USE_DONT_USE, 'Use') as TaskUseDontUse,
    dataHistory: normalizeEnum(getChildText(props, 'DataHistory'), VALID_USE_DONT_USE, 'Use') as TaskUseDontUse,
  };
}

function parseEdtXmiTask(root: XmlElement, workspaceContext: TaskAddressingWorkspaceContext): TaskModel {
  const addressingAttributes: TaskAddressingAttributeModel[] = elementChildren(root)
    .filter((el) => el.localName === 'addressingAttributes')
    .map((el) => {
      const typeEl = findChild(el, 'type');
      const rawTypes = typeEl
        ? elementChildren(typeEl).filter((t) => t.localName === 'types').map((t) => t.children.map((c) => (c.kind === 'text' ? c.text : '')).join('').trim()).filter(Boolean)
        : [];
      return {
        id: getAttr(el, 'uuid') ?? '',
        name: getChildText(el, 'name'),
        synonyms: parseEdtSynonyms(el),
        comment: getChildText(el, 'comment'),
        rawTypes,
        typeEditable: false,
        addressingDimension: getChildText(el, 'addressingDimension'),
        indexing: normalizeEnum(getChildText(el, 'indexing'), VALID_INDEXING, 'DontIndex') as TaskIndexing,
        fillChecking: normalizeEnum(getChildText(el, 'fillChecking'), VALID_FILL_CHECKING, 'DontCheck') as TaskFillChecking,
        fullTextSearch: normalizeEnum(getChildText(el, 'fullTextSearch'), VALID_USE_DONT_USE, 'Use') as TaskUseDontUse,
        dataHistory: normalizeEnum(getChildText(el, 'dataHistory'), VALID_USE_DONT_USE, 'Use') as TaskUseDontUse,
      };
    });
  return {
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: getChildText(root, 'name'),
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    addressing: getChildText(root, 'addressing'),
    mainAddressingAttribute: extractMainAddressingAttrName(getChildText(root, 'mainAddressingAttribute')),
    currentPerformer: getChildText(root, 'currentPerformer'),
    taskNumberAutoPrefix: normalizeEnum(getChildText(root, 'taskNumberAutoPrefix'), VALID_AUTO_PREFIX, 'DontUse') as TaskAutoPrefix,
    addressingAttributes,
    workspaceContext,
  };
}

function updateAddressingAttributeElement(
  attrEl: XmlElement,
  attr: TaskAddressingAttributeModel,
  eol: string,
): void {
  const isNew = !findChild(attrEl, 'Properties');
  ensureUuidAttr(attrEl, attr.id);
  const props = ensureChild(attrEl, 'Properties', `${eol}\t\t\t\t`);
  const propIndent = `${eol}\t\t\t\t\t`;

  if (isNew) {
    populateNewAddressingAttributeProperties(props, attr, propIndent);
    return;
  }

  setTextProperty(props, 'Name', attr.name, propIndent);
  setSynonymsProperty(props, 'Synonym', attr.synonyms, propIndent);
  setTextProperty(props, 'Comment', attr.comment, propIndent);
  if (attr.typeEditable && attr.rawTypes.length === 1) {
    setSingleV8Type(props, attr.rawTypes[0], propIndent);
  }
  setTextProperty(props, 'FillChecking', attr.fillChecking, propIndent);
  setTextProperty(props, 'Indexing', attr.indexing, propIndent);
  setTextProperty(props, 'AddressingDimension', attr.addressingDimension.trim(), propIndent);
  setTextProperty(props, 'FullTextSearch', attr.fullTextSearch, propIndent);
  setTextProperty(props, 'DataHistory', attr.dataHistory, propIndent);
}

function populateNewAddressingAttributeProperties(
  props: XmlElement,
  attr: TaskAddressingAttributeModel,
  propIndent: string,
): void {
  setTextProperty(props, 'Name', attr.name, propIndent);
  setSynonymsProperty(props, 'Synonym', attr.synonyms, propIndent);
  setTextProperty(props, 'Comment', attr.comment, propIndent);
  setSingleV8Type(props, attr.rawTypes[0] ?? 'xs:string', propIndent);
  setTextProperty(props, 'PasswordMode', 'false', propIndent);
  setTextProperty(props, 'Format', '', propIndent);
  setTextProperty(props, 'EditFormat', '', propIndent);
  setTextProperty(props, 'ToolTip', '', propIndent);
  setTextProperty(props, 'MarkNegatives', 'false', propIndent);
  setTextProperty(props, 'Mask', '', propIndent);
  setTextProperty(props, 'MultiLine', 'false', propIndent);
  setTextProperty(props, 'ExtendedEdit', 'false', propIndent);
  appendWithIndent(props, createElement('MinValue', [makeAttr('xsi:nil', 'true')]), propIndent);
  appendWithIndent(props, createElement('MaxValue', [makeAttr('xsi:nil', 'true')]), propIndent);
  setTextProperty(props, 'FillFromFillingValue', 'true', propIndent);
  appendWithIndent(props, createElement('FillValue', [makeAttr('xsi:nil', 'true')]), propIndent);
  setTextProperty(props, 'FillChecking', attr.fillChecking, propIndent);
  setTextProperty(props, 'ChoiceFoldersAndItems', 'Items', propIndent);
  setTextProperty(props, 'ChoiceParameterLinks', '', propIndent);
  setTextProperty(props, 'ChoiceParameters', '', propIndent);
  setTextProperty(props, 'QuickChoice', 'Auto', propIndent);
  setTextProperty(props, 'CreateOnInput', 'Auto', propIndent);
  setTextProperty(props, 'ChoiceForm', '', propIndent);
  setTextProperty(props, 'LinkByType', '', propIndent);
  setTextProperty(props, 'ChoiceHistoryOnInput', 'Auto', propIndent);
  setTextProperty(props, 'Indexing', attr.indexing, propIndent);
  setTextProperty(props, 'AddressingDimension', attr.addressingDimension.trim(), propIndent);
  setTextProperty(props, 'FullTextSearch', attr.fullTextSearch, propIndent);
  setTextProperty(props, 'DataHistory', attr.dataHistory, propIndent);
}

function setSingleV8Type(props: XmlElement, typeName: string, propIndent: string): void {
  const typeEl = ensureChild(props, 'Type', propIndent);
  const innerIndent = `${propIndent}\t`;
  const v8TypeEl = createElement('v8:Type');
  v8TypeEl.children = [{ kind: 'text', text: typeName }];
  const nextChildren: XmlChildNode[] = [
    { kind: 'text', text: innerIndent },
    v8TypeEl,
    { kind: 'text', text: propIndent },
  ];
  typeEl.children = nextChildren;
  attachParents(typeEl);
}

function normalizeEnum(raw: string, allowed: ReadonlySet<string>, fallback: string): string {
  return allowed.has(raw) ? raw : fallback;
}
