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
  appendWithIndent,
  attachParents,
  createElement,
  ensureChild,
  ensureGeneratedType,
  ensureUuidAttr,
  findChild,
  getAttr,
  getChildText,
  makeAttr,
  parseDesignerSynonyms,
  reconcileNamedChildren,
  setSynonymsProperty,
  setTextProperty,
} from '../utils/xml/designerMetadataXmlHelpers';
import {
  EDS_DATA_LOCK_MODES,
  EDS_DATE_FRACTIONS,
  EDS_ISOLATION_LEVELS,
  EDS_NUMBER_ALLOWED_SIGNS,
  EDS_SIMPLE_FIELD_TYPES,
  EDS_STRING_ALLOWED_LENGTHS,
  EDS_TABLE_DATA_TYPES,
  EDS_TABLE_TYPES,
  type EdsDataLockMode,
  type EdsDateFractions,
  type EdsIsolationLevel,
  type EdsNumberAllowedSign,
  type EdsSimpleFieldType,
  type EdsStringAllowedLength,
  type EdsTableDataType,
  type EdsTableType,
  type ExternalDataSourceFieldModel,
  type ExternalDataSourceFieldTypeModel,
  type ExternalDataSourceTableModel,
  type ExternalDataSourceUnrepresentableItem,
} from './externalDataSourceTypes';

const NS_MDCLASSES = 'http://v8.1c.ru/8.3/MDClasses'; // NOSONAR — XML namespace URI per 1C MDClasses XSD
const NS_APP = 'http://v8.1c.ru/8.2/managed-application/core'; // NOSONAR — XML namespace URI per 1C XSD
const NS_CFG = 'http://v8.1c.ru/8.1/data/enterprise/current-config'; // NOSONAR — XML namespace URI per 1C XSD
const NS_CMI = 'http://v8.1c.ru/8.2/managed-application/cmi'; // NOSONAR — XML namespace URI per 1C XSD
const NS_ENT = 'http://v8.1c.ru/8.1/data/enterprise'; // NOSONAR — XML namespace URI per 1C XSD
const NS_LF = 'http://v8.1c.ru/8.2/managed-application/logform'; // NOSONAR — XML namespace URI per 1C XSD
const NS_STYLE = 'http://v8.1c.ru/8.1/data/ui/style'; // NOSONAR — XML namespace URI per 1C XSD
const NS_SYS = 'http://v8.1c.ru/8.1/data/ui/fonts/system'; // NOSONAR — XML namespace URI per 1C XSD
const NS_V8 = 'http://v8.1c.ru/8.1/data/core'; // NOSONAR — XML namespace URI per 1C core XSD
const NS_V8UI = 'http://v8.1c.ru/8.1/data/ui'; // NOSONAR — XML namespace URI per 1C UI XSD
const NS_WEB = 'http://v8.1c.ru/8.1/data/ui/colors/web'; // NOSONAR — XML namespace URI per 1C XSD
const NS_WIN = 'http://v8.1c.ru/8.1/data/ui/colors/windows'; // NOSONAR — XML namespace URI per 1C XSD
const NS_XEN = 'http://v8.1c.ru/8.3/xcf/enums'; // NOSONAR — XML namespace URI per 1C XSD
const NS_XPR = 'http://v8.1c.ru/8.3/xcf/predef'; // NOSONAR — XML namespace URI per 1C XSD
const NS_XR = 'http://v8.1c.ru/8.3/xcf/readable'; // NOSONAR — XML namespace URI per 1C readable XSD
const NS_XS = 'http://www.w3.org/2001/XMLSchema'; // NOSONAR — XML Schema namespace URI
const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance'; // NOSONAR — XML Schema Instance namespace URI

export const VALID_SIMPLE_FIELD_TYPES = new Set<string>(EDS_SIMPLE_FIELD_TYPES);
const VALID_LOCK_MODES = new Set<string>(EDS_DATA_LOCK_MODES);
const VALID_TABLE_TYPES = new Set<string>(EDS_TABLE_TYPES);
const VALID_TABLE_DATA_TYPES = new Set<string>(EDS_TABLE_DATA_TYPES);
const VALID_ISOLATION_LEVELS = new Set<string>(EDS_ISOLATION_LEVELS);
const VALID_STRING_LEN_MODES = new Set<string>(EDS_STRING_ALLOWED_LENGTHS);
const VALID_NUMBER_SIGNS = new Set<string>(EDS_NUMBER_ALLOWED_SIGNS);
const VALID_DATE_FRACTIONS = new Set<string>(EDS_DATE_FRACTIONS);

const TABLE_GENERATED_TYPES: readonly { readonly prefix: string; readonly category: string }[] = [
  { prefix: 'ExternalDataSourceTableManager', category: 'Manager' },
  { prefix: 'ExternalDataSourceTableObject', category: 'Object' },
  { prefix: 'ExternalDataSourceTableRef', category: 'Ref' },
  { prefix: 'ExternalDataSourceTableList', category: 'List' },
  { prefix: 'ExternalDataSourceTableRecord', category: 'Record' },
  { prefix: 'ExternalDataSourceTableRecordSet', category: 'RecordSet' },
  { prefix: 'ExternalDataSourceTableRecordKey', category: 'RecordKey' },
  { prefix: 'ExternalDataSourceTableRecordManager', category: 'RecordManager' },
];

const UNMODELED_TABLE_PROPS: readonly { readonly tag: string; readonly reason: string }[] = [
  { tag: 'Characteristics', reason: 'Настройки характеристик таблицы сохраняются в XML без изменений.' },
  { tag: 'BasedOn', reason: 'Список документов/объектов основания сохраняется в XML без изменений.' },
  { tag: 'DataLockFields', reason: 'Поля блокировки данных сохраняются в XML без изменений.' },
  { tag: 'UnfilledParentValue', reason: 'Значение незаполненного родителя сохраняется в XML без изменений.' },
];

export function buildDesignerNamespacesAttr(): string {
  return [
    `xmlns="${NS_MDCLASSES}"`,
    `xmlns:app="${NS_APP}"`,
    `xmlns:cfg="${NS_CFG}"`,
    `xmlns:cmi="${NS_CMI}"`,
    `xmlns:ent="${NS_ENT}"`,
    `xmlns:lf="${NS_LF}"`,
    `xmlns:style="${NS_STYLE}"`,
    `xmlns:sys="${NS_SYS}"`,
    `xmlns:v8="${NS_V8}"`,
    `xmlns:v8ui="${NS_V8UI}"`,
    `xmlns:web="${NS_WEB}"`,
    `xmlns:win="${NS_WIN}"`,
    `xmlns:xen="${NS_XEN}"`,
    `xmlns:xpr="${NS_XPR}"`,
    `xmlns:xr="${NS_XR}"`,
    `xmlns:xs="${NS_XS}"`,
    `xmlns:xsi="${NS_XSI}"`,
  ].join(' ');
}

/**
 * Losslessly serializes a single ExternalDataSource Table Designer XML file.
 * Existing files preserve unknown properties, `<InternalInfo>`, and unrepresentable `<Type>` XML verbatim.
 */
export function serializeExternalDataSourceTableDesignerXml(
  sourceName: string,
  table: ExternalDataSourceTableModel,
  originalTableXml?: string,
): string {
  const doc = originalTableXml
    ? parseXmlDocument(originalTableXml)
    : createEmptyTableDesignerDocument(sourceName, table);
  const root = doc.root;
  const tableEl = root.localName === 'MetaDataObject' ? findChild(root, 'Table') : root;
  if (!tableEl) {
    throw new Error('Исходный XML таблицы не содержит элемент Table.');
  }

  const eol = doc.lineEnding ?? '\r\n';
  ensureUuidAttr(tableEl, table.id);
  for (const gen of TABLE_GENERATED_TYPES) {
    ensureGeneratedType(
      tableEl,
      `${gen.prefix}.${sourceName}.${table.name}`,
      gen.category,
      `${eol}\t\t`,
      `${eol}\t\t\t`,
      `${eol}\t\t\t\t`,
    );
  }

  const props = ensureChild(tableEl, 'Properties', `${eol}\t\t`);
  const propIndent = `${eol}\t\t\t`;
  setTextProperty(props, 'Name', table.name, propIndent);
  setSynonymsProperty(props, 'Synonym', table.synonyms, propIndent);
  setTextProperty(props, 'Comment', table.comment, propIndent);
  setTextProperty(props, 'TableType', table.tableType, propIndent);
  setTextProperty(props, 'NameInDataSource', table.nameInDataSource, propIndent);
  setTextProperty(props, 'ExpressionInDataSource', table.expressionInDataSource, propIndent);
  setTextProperty(props, 'TableDataType', table.tableDataType, propIndent);
  setKeyFieldsProperty(props, sourceName, table.name, table.keyFields, propIndent);
  setTextProperty(props, 'PresentationField', formatFieldRef(sourceName, table.name, table.presentationField), propIndent);
  setTextProperty(props, 'ParentField', formatFieldRef(sourceName, table.name, table.parentField), propIndent);
  setTextProperty(props, 'ReadOnly', String(table.readOnly), propIndent);
  setTextProperty(props, 'TransactionsIsolationLevel', table.transactionsIsolationLevel, propIndent);
  setTextProperty(props, 'DataLockControlMode', table.dataLockControlMode, propIndent);

  const childObjects = ensureChild(tableEl, 'ChildObjects', `${eol}\t\t`);
  reconcileNamedChildren(
    childObjects,
    'Field',
    table.fields,
    `${eol}\t\t\t`,
    `${eol}\t\t`,
    (fieldEl, field) => updateFieldElement(fieldEl, field, eol),
  );

  return serializeXmlDocument(doc);
}

/** Parses a Designer XML Table file and records unmodeled properties / opaque field types. */
export function parseDesignerTable(
  tableXml: string,
  fallbackName: string,
  filePath: string | undefined,
  unrepresentableItems: ExternalDataSourceUnrepresentableItem[],
): ExternalDataSourceTableModel {
  const doc = parseXmlDocument(tableXml);
  const root = doc.root;
  const tableEl = root.localName === 'MetaDataObject' ? findChild(root, 'Table') : root;
  if (!tableEl) {
    throw new Error(`Файл таблицы "${fallbackName}" не содержит элемент <Table>.`);
  }
  const props = findChild(tableEl, 'Properties');
  const tableName = getChildText(props, 'Name') || fallbackName;

  for (const spec of UNMODELED_TABLE_PROPS) {
    const el = findChild(props, spec.tag);
    if (el && hasNonNilContent(el)) {
      unrepresentableItems.push({
        kind: 'table-property',
        location: `Table.${tableName}.${spec.tag}`,
        xmlTag: spec.tag,
        reason: spec.reason,
        preserved: true,
      });
    }
  }

  const keyFieldsEl = findChild(props, 'KeyFields');
  const keyFields = keyFieldsEl
    ? elementChildren(keyFieldsEl)
      .filter((el) => el.localName === 'Field')
      .map((el) => extractFieldName(textContent(el).trim()))
      .filter((name) => name.length > 0)
    : [];

  const childObjects = findChild(tableEl, 'ChildObjects');
  const fields: ExternalDataSourceFieldModel[] = [];
  if (childObjects) {
    for (const child of elementChildren(childObjects)) {
      if (child.localName === 'Field') {
        fields.push(parseDesignerField(child, tableName, unrepresentableItems));
      } else {
        unrepresentableItems.push({
          kind: 'child-object',
          location: `Table.${tableName}.${child.localName}`,
          xmlTag: child.localName,
          reason: `Дочерний элемент таблицы <${child.localName}> сохраняется в XML без изменений.`,
          preserved: true,
        });
      }
    }
  }

  return {
    id: getAttr(tableEl, 'uuid') ?? '',
    name: tableName,
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    tableType: normalizeTableType(getChildText(props, 'TableType')),
    nameInDataSource: getChildText(props, 'NameInDataSource'),
    expressionInDataSource: getChildText(props, 'ExpressionInDataSource'),
    tableDataType: normalizeTableDataType(getChildText(props, 'TableDataType')),
    keyFields,
    presentationField: extractFieldName(getChildText(props, 'PresentationField')),
    parentField: extractFieldName(getChildText(props, 'ParentField')),
    readOnly: getChildText(props, 'ReadOnly').toLocaleLowerCase('en-US') === 'true',
    transactionsIsolationLevel: normalizeIsolationLevel(getChildText(props, 'TransactionsIsolationLevel')),
    dataLockControlMode: normalizeLockMode(getChildText(props, 'DataLockControlMode')),
    ...(filePath ? { filePath } : {}),
    fields,
  };
}

function parseDesignerField(
  fieldEl: XmlElement,
  tableName: string,
  unrepresentableItems: ExternalDataSourceUnrepresentableItem[],
): ExternalDataSourceFieldModel {
  const props = findChild(fieldEl, 'Properties');
  const fieldName = getChildText(props, 'Name');
  const parsedType = parseDesignerFieldType(findChild(props, 'Type'));
  if (parsedType.kind === 'unrepresentable') {
    unrepresentableItems.push({
      kind: 'field-type',
      location: `Table.${tableName}.Field.${fieldName}`,
      xmlTag: 'Type',
      reason: parsedType.unrepresentableReason ?? 'Тип поля непредставим в упрощённой форме и сохраняется verbatim.',
      preserved: true,
    });
  }
  return {
    id: getAttr(fieldEl, 'uuid') ?? '',
    name: fieldName,
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    nameInDataSource: getChildText(props, 'NameInDataSource'),
    readOnly: getChildText(props, 'ReadOnly').toLocaleLowerCase('en-US') === 'true',
    allowNull: getChildText(props, 'AllowNull').toLocaleLowerCase('en-US') === 'true',
    type: parsedType,
  };
}

function parseDesignerFieldType(typeEl: XmlElement | undefined): ExternalDataSourceFieldTypeModel {
  if (!typeEl) {
    return {
      kind: 'unrepresentable',
      rawTypes: [],
      unrepresentableReason: 'Элемент <Type> отсутствует или пуст; сохраняется без изменений.',
    };
  }
  const typeTags = elementChildren(typeEl)
    .filter((el) => el.localName === 'Type')
    .map((el) => textContent(el).trim())
    .filter((val) => val.length > 0);
  const typeSets = elementChildren(typeEl)
    .filter((el) => el.localName === 'TypeSet')
    .map((el) => textContent(el).trim())
    .filter((val) => val.length > 0);

  const rawTypes = [...typeTags, ...typeSets];
  if (typeSets.length > 0 || typeTags.length !== 1 || !VALID_SIMPLE_FIELD_TYPES.has(typeTags[0])) {
    const label = rawTypes.length > 0 ? rawTypes.join(', ') : 'неизвестный тип';
    return {
      kind: 'unrepresentable',
      rawTypes,
      unrepresentableReason: `Составной/ссылочный или специальный тип (${label}) сохраняется в XML без изменений.`,
    };
  }

  const primitiveType = typeTags[0] as EdsSimpleFieldType;
  if (primitiveType === 'xs:string') {
    const quals = findChild(typeEl, 'StringQualifiers');
    return {
      kind: 'simple',
      rawTypes,
      primitiveType,
      stringLength: parseIntOrDefault(getChildText(quals, 'Length'), 50),
      stringAllowedLength: normalizeStringAllowedLength(getChildText(quals, 'AllowedLength')),
    };
  }
  if (primitiveType === 'xs:decimal') {
    const quals = findChild(typeEl, 'NumberQualifiers');
    return {
      kind: 'simple',
      rawTypes,
      primitiveType,
      numberDigits: parseIntOrDefault(getChildText(quals, 'Digits'), 10),
      numberFractionDigits: parseIntOrDefault(getChildText(quals, 'FractionDigits'), 0),
      numberAllowedSign: normalizeNumberSign(getChildText(quals, 'AllowedSign')),
    };
  }
  if (primitiveType === 'xs:dateTime') {
    const quals = findChild(typeEl, 'DateQualifiers');
    return {
      kind: 'simple',
      rawTypes,
      primitiveType,
      dateFractions: normalizeDateFractions(getChildText(quals, 'DateFractions')),
    };
  }
  return { kind: 'simple', rawTypes, primitiveType };
}

function updateFieldElement(fieldEl: XmlElement, field: ExternalDataSourceFieldModel, eol: string): void {
  const isNewField = !findChild(fieldEl, 'Properties');
  ensureUuidAttr(fieldEl, field.id);
  const props = ensureChild(fieldEl, 'Properties', `${eol}\t\t\t\t`);
  const propIndent = `${eol}\t\t\t\t\t`;

  if (isNewField) {
    populateDefaultFieldProperties(props, field, propIndent);
    return;
  }

  setTextProperty(props, 'Name', field.name, propIndent);
  setSynonymsProperty(props, 'Synonym', field.synonyms, propIndent);
  setTextProperty(props, 'Comment', field.comment, propIndent);
  if (field.type.kind === 'simple' && field.type.primitiveType) {
    writeSimpleFieldType(props, field.type, propIndent);
  }
  setTextProperty(props, 'NameInDataSource', field.nameInDataSource, propIndent);
  setTextProperty(props, 'ReadOnly', String(field.readOnly), propIndent);
  setTextProperty(props, 'AllowNull', String(field.allowNull), propIndent);
}

function populateDefaultFieldProperties(
  props: XmlElement,
  field: ExternalDataSourceFieldModel,
  propIndent: string,
): void {
  setTextProperty(props, 'Name', field.name, propIndent);
  setSynonymsProperty(props, 'Synonym', field.synonyms, propIndent);
  setTextProperty(props, 'Comment', field.comment, propIndent);
  writeSimpleFieldType(
    props,
    field.type.kind === 'simple' && field.type.primitiveType
      ? field.type
      : { kind: 'simple', rawTypes: ['xs:string'], primitiveType: 'xs:string', stringLength: 50, stringAllowedLength: 'Variable' },
    propIndent,
  );
  setTextProperty(props, 'PasswordMode', 'false', propIndent);
  setTextProperty(props, 'Format', '', propIndent);
  setTextProperty(props, 'EditFormat', '', propIndent);
  setTextProperty(props, 'ToolTip', '', propIndent);
  setTextProperty(props, 'MarkNegatives', 'false', propIndent);
  setTextProperty(props, 'Mask', '', propIndent);
  setTextProperty(props, 'MultiLine', 'false', propIndent);
  setTextProperty(props, 'ExtendedEdit', 'false', propIndent);
  setNilElement(props, 'MinValue', propIndent);
  setNilElement(props, 'MaxValue', propIndent);
  setTextProperty(props, 'FillFromFillingValue', 'false', propIndent);
  setNilElement(props, 'FillValue', propIndent);
  setTextProperty(props, 'FillChecking', 'DontCheck', propIndent);
  setTextProperty(props, 'ChoiceParameterLinks', '', propIndent);
  setTextProperty(props, 'ChoiceParameters', '', propIndent);
  setTextProperty(props, 'QuickChoice', 'Auto', propIndent);
  setTextProperty(props, 'CreateOnInput', 'Auto', propIndent);
  setTextProperty(props, 'ChoiceHistoryOnInput', 'Auto', propIndent);
  setTextProperty(props, 'ChoiceForm', '', propIndent);
  setTextProperty(props, 'NameInDataSource', field.nameInDataSource, propIndent);
  setTextProperty(props, 'ReadOnly', String(field.readOnly), propIndent);
  setTextProperty(props, 'AllowNull', String(field.allowNull), propIndent);
}

function writeSimpleFieldType(
  props: XmlElement,
  typeModel: ExternalDataSourceFieldTypeModel,
  propIndent: string,
): void {
  const typeEl = ensureChild(props, 'Type', propIndent);
  const primitive = typeModel.primitiveType ?? 'xs:string';
  const innerIndent = `${propIndent}\t`;
  const leafIndent = `${innerIndent}\t`;
  const v8TypeEl = createElement('v8:Type');
  v8TypeEl.children = [{ kind: 'text', text: primitive }];
  const children: XmlChildNode[] = [{ kind: 'text', text: innerIndent }, v8TypeEl];

  if (primitive === 'xs:string') {
    const quals = createElement('v8:StringQualifiers');
    quals.children = [
      { kind: 'text', text: leafIndent }, makeTextElement('v8:Length', String(typeModel.stringLength ?? 50)),
      { kind: 'text', text: leafIndent }, makeTextElement('v8:AllowedLength', typeModel.stringAllowedLength ?? 'Variable'),
      { kind: 'text', text: innerIndent },
    ];
    children.push({ kind: 'text', text: innerIndent }, quals);
  } else if (primitive === 'xs:decimal') {
    const quals = createElement('v8:NumberQualifiers');
    quals.children = [
      { kind: 'text', text: leafIndent }, makeTextElement('v8:Digits', String(typeModel.numberDigits ?? 10)),
      { kind: 'text', text: leafIndent }, makeTextElement('v8:FractionDigits', String(typeModel.numberFractionDigits ?? 0)),
      { kind: 'text', text: leafIndent }, makeTextElement('v8:AllowedSign', typeModel.numberAllowedSign ?? 'Any'),
      { kind: 'text', text: innerIndent },
    ];
    children.push({ kind: 'text', text: innerIndent }, quals);
  } else if (primitive === 'xs:dateTime') {
    const quals = createElement('v8:DateQualifiers');
    quals.children = [
      { kind: 'text', text: leafIndent }, makeTextElement('v8:DateFractions', typeModel.dateFractions ?? 'DateTime'),
      { kind: 'text', text: innerIndent },
    ];
    children.push({ kind: 'text', text: innerIndent }, quals);
  }

  children.push({ kind: 'text', text: propIndent });
  typeEl.children = children;
  attachParents(typeEl);
}

function setKeyFieldsProperty(
  props: XmlElement,
  sourceName: string,
  tableName: string,
  keyFields: readonly string[],
  propIndent: string,
): void {
  const el = ensureChild(props, 'KeyFields', propIndent);
  const nonEmpty = keyFields.map((f) => f.trim()).filter((f) => f.length > 0);
  if (nonEmpty.length === 0) {
    el.children = [];
    return;
  }
  const innerIndent = `${propIndent}\t`;
  const children: XmlChildNode[] = [];
  for (const fieldName of nonEmpty) {
    const refEl = createElement('xr:Field');
    refEl.children = [{ kind: 'text', text: formatFieldRef(sourceName, tableName, fieldName) }];
    children.push({ kind: 'text', text: innerIndent }, refEl);
  }
  children.push({ kind: 'text', text: propIndent });
  el.children = children;
  attachParents(el);
}

function makeTextElement(name: string, text: string): XmlElement {
  const el = createElement(name);
  el.children = text ? [{ kind: 'text', text }] : [];
  return el;
}

function setNilElement(props: XmlElement, tagName: string, indent: string): void {
  const el = createElement(tagName, [makeAttr('xsi:nil', 'true')]);
  appendWithIndent(props, el, indent);
}

function formatFieldRef(sourceName: string, tableName: string, fieldName: string): string {
  const trimmed = fieldName.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.includes('.Field.')
    ? trimmed
    : `ExternalDataSource.${sourceName}.Table.${tableName}.Field.${trimmed}`;
}

export function extractFieldName(rawRef: string): string {
  const trimmed = rawRef.trim();
  if (!trimmed) {
    return '';
  }
  const marker = '.Field.';
  const idx = trimmed.lastIndexOf(marker);
  if (idx >= 0) {
    return trimmed.slice(idx + marker.length).trim();
  }
  const slashMarker = '/fields[name=';
  const slashIdx = trimmed.lastIndexOf(slashMarker);
  if (slashIdx >= 0 && trimmed.endsWith(']')) {
    return trimmed.slice(slashIdx + slashMarker.length, -1).trim();
  }
  return trimmed;
}

function hasNonNilContent(el: XmlElement): boolean {
  if (getAttr(el, 'xsi:nil') === 'true') {
    return false;
  }
  return elementChildren(el).length > 0 || textContent(el).trim().length > 0;
}

function createEmptyTableDesignerDocument(sourceName: string, table: ExternalDataSourceTableModel): XmlDocument {
  const eol = '\r\n';
  const skeleton = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${buildDesignerNamespacesAttr()} version="2.20">`,
    `\t<Table uuid="${table.id || ''}">`,
    '\t\t<InternalInfo/>',
    '\t\t<Properties>',
    `\t\t\t<Name>${table.name}</Name>`,
    '\t\t\t<Synonym/>',
    '\t\t\t<Comment/>',
    `\t\t\t<TableType>${table.tableType}</TableType>`,
    `\t\t\t<NameInDataSource>${table.nameInDataSource}</NameInDataSource>`,
    `\t\t\t<ExpressionInDataSource>${table.expressionInDataSource}</ExpressionInDataSource>`,
    `\t\t\t<TableDataType>${table.tableDataType}</TableDataType>`,
    '\t\t\t<KeyFields/>',
    '\t\t\t<PresentationField/>',
    '\t\t\t<ParentField/>',
    '\t\t\t<UnfilledParentValue xsi:nil="true"/>',
    '\t\t\t<Characteristics/>',
    '\t\t\t<UseStandardCommands>true</UseStandardCommands>',
    '\t\t\t<QuickChoice>false</QuickChoice>',
    '\t\t\t<InputByString/>',
    '\t\t\t<CreateOnInput>Auto</CreateOnInput>',
    '\t\t\t<SearchStringModeOnInputByString>Begin</SearchStringModeOnInputByString>',
    '\t\t\t<ChoiceDataGetModeOnInputByString>Directly</ChoiceDataGetModeOnInputByString>',
    '\t\t\t<ChoiceHistoryOnInput>Auto</ChoiceHistoryOnInput>',
    '\t\t\t<DefaultObjectForm/>',
    '\t\t\t<DefaultRecordForm/>',
    '\t\t\t<DefaultListForm/>',
    '\t\t\t<DefaultChoiceForm/>',
    '\t\t\t<ObjectPresentation/>',
    '\t\t\t<ExtendedObjectPresentation/>',
    '\t\t\t<RecordPresentation/>',
    '\t\t\t<ExtendedRecordPresentation/>',
    '\t\t\t<ListPresentation/>',
    '\t\t\t<ExtendedListPresentation/>',
    '\t\t\t<Explanation/>',
    '\t\t\t<IncludeHelpInContents>false</IncludeHelpInContents>',
    `\t\t\t<ReadOnly>${String(table.readOnly)}</ReadOnly>`,
    `\t\t\t<TransactionsIsolationLevel>${table.transactionsIsolationLevel}</TransactionsIsolationLevel>`,
    '\t\t\t<DataVersionField/>',
    '\t\t\t<EditType>InDialog</EditType>',
    '\t\t\t<BasedOn/>',
    '\t\t\t<DataLockFields/>',
    `\t\t\t<DataLockControlMode>${table.dataLockControlMode}</DataLockControlMode>`,
    '\t\t</Properties>',
    '\t\t<ChildObjects/>',
    '\t</Table>',
    '</MetaDataObject>',
  ].join(eol);
  const doc = parseXmlDocument(skeleton);
  const tableEl = findChild(doc.root, 'Table');
  if (tableEl) {
    ensureUuidAttr(tableEl, table.id);
    for (const gen of TABLE_GENERATED_TYPES) {
      ensureGeneratedType(
        tableEl,
        `${gen.prefix}.${sourceName}.${table.name}`,
        gen.category,
        `${eol}\t\t`,
        `${eol}\t\t\t`,
        `${eol}\t\t\t\t`,
      );
    }
  }
  return doc;
}

function parseIntOrDefault(raw: string, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizeLockMode(raw: string): EdsDataLockMode {
  return VALID_LOCK_MODES.has(raw) ? (raw as EdsDataLockMode) : 'Automatic';
}

export function normalizeTableType(raw: string): EdsTableType {
  return VALID_TABLE_TYPES.has(raw) ? (raw as EdsTableType) : 'Table';
}

export function normalizeTableDataType(raw: string): EdsTableDataType {
  return VALID_TABLE_DATA_TYPES.has(raw) ? (raw as EdsTableDataType) : 'NonobjectData';
}

export function normalizeIsolationLevel(raw: string): EdsIsolationLevel {
  return VALID_ISOLATION_LEVELS.has(raw) ? (raw as EdsIsolationLevel) : 'Auto';
}

function normalizeStringAllowedLength(raw: string): EdsStringAllowedLength {
  return VALID_STRING_LEN_MODES.has(raw) ? (raw as EdsStringAllowedLength) : 'Variable';
}

function normalizeNumberSign(raw: string): EdsNumberAllowedSign {
  return VALID_NUMBER_SIGNS.has(raw) ? (raw as EdsNumberAllowedSign) : 'Any';
}

function normalizeDateFractions(raw: string): EdsDateFractions {
  return VALID_DATE_FRACTIONS.has(raw) ? (raw as EdsDateFractions) : 'DateTime';
}
