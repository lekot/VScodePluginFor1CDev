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
  parseEdtSynonyms,
  setSynonymsProperty,
  setTextProperty,
} from '../utils/xml/designerMetadataXmlHelpers';
import type {
  EdsSimpleFieldType,
  ExternalDataSourceFieldModel,
  ExternalDataSourceFormatMapping,
  ExternalDataSourceFunctionModel,
  ExternalDataSourceMappingEntry,
  ExternalDataSourceModel,
  ExternalDataSourceTableModel,
  ExternalDataSourceUnrepresentableItem,
} from './externalDataSourceTypes';
import {
  buildDesignerNamespacesAttr,
  extractFieldName,
  normalizeIsolationLevel,
  normalizeLockMode,
  normalizeTableDataType,
  normalizeTableType,
  parseDesignerTable,
  serializeExternalDataSourceTableDesignerXml,
  VALID_SIMPLE_FIELD_TYPES,
} from './externalDataSourceTableXmlCodec';

export { serializeExternalDataSourceTableDesignerXml };

const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';

/** Extracts scalar `<Table>TableName</Table>` references from a Designer ExternalDataSource root XML. */
export function extractDesignerExternalDataSourceTableNames(rootXml: string): string[] {
  const doc = parseXmlDocument(rootXml);
  const root = doc.root;
  const edsEl = root.localName === 'MetaDataObject' ? findChild(root, 'ExternalDataSource') : root;
  const childObjects = findChild(edsEl, 'ChildObjects');
  if (!childObjects) {
    return [];
  }
  return elementChildren(childObjects)
    .filter((el) => el.localName === 'Table')
    .map((el) => textContent(el).trim())
    .filter((name) => name.length > 0);
}

/** Parses a 1C ExternalDataSource bundle (Designer split files or EDT .mdo readonly). */
export function parseExternalDataSourceBundle(
  rootXml: string,
  tableXmlByName: ReadonlyMap<string, string>,
  filePath?: string,
  tableFilePaths?: ReadonlyMap<string, string>,
): ExternalDataSourceModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(rootXml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML внешнего источника данных: ${detail}`);
  }

  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');

  if (root.localName === 'MetaDataObject') {
    const edsEl = findChild(root, 'ExternalDataSource');
    if (!edsEl) {
      throw new Error('В файле MetaDataObject отсутствует элемент ExternalDataSource.');
    }
    return parseDesignerExternalDataSource(edsEl, tableXmlByName, tableFilePaths, isMdoPath);
  }

  if (root.localName === 'ExternalDataSource') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiExternalDataSource(root);
    }
    const base = parseDesignerExternalDataSource(root, tableXmlByName, tableFilePaths, true);
    return {
      ...base,
      format: 'edt-inline',
      mode: 'readonly',
      readonlyReason: READONLY_EDT_REASON,
      formatMapping: buildExternalDataSourceMapping(
        base.name,
        'edt-inline',
        base.tables,
        base.functions,
        base.unrepresentableItems,
      ),
    };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML внешнего источника данных: <${root.name}>.`);
}

/** Builds a deterministic structural mapping between Designer split XML files and EDT inline .mdo. */
export function buildExternalDataSourceMapping(
  sourceName: string,
  sourceFormat: 'designer' | 'edt-xmi' | 'edt-inline',
  tables: readonly ExternalDataSourceTableModel[],
  functions: readonly ExternalDataSourceFunctionModel[],
  unrepresentableItems: readonly ExternalDataSourceUnrepresentableItem[],
): ExternalDataSourceFormatMapping {
  const entries: ExternalDataSourceMappingEntry[] = [
    {
      objectKind: 'source',
      name: sourceName,
      designerPath: `ExternalDataSources/${sourceName}.xml`,
      edtPath: `src/ExternalDataSources/${sourceName}/${sourceName}.mdo`,
      status: sourceFormat === 'designer' ? 'mapped' : 'readonly-preserved',
    },
  ];

  for (const table of tables) {
    entries.push({
      objectKind: 'table',
      name: table.name,
      designerPath: `ExternalDataSources/${sourceName}/Tables/${table.name}.xml`,
      edtPath: `src/ExternalDataSources/${sourceName}/${sourceName}.mdo#tables[name=${table.name}]`,
      status: table.missingFile ? 'unrepresentable' : (sourceFormat === 'designer' ? 'mapped' : 'readonly-preserved'),
      ...(table.missingFile ? { note: 'Отсутствует файл таблицы Designer XML.' } : {}),
    });
    for (const field of table.fields) {
      entries.push({
        objectKind: 'field',
        name: `${table.name}.${field.name}`,
        designerPath: `ExternalDataSources/${sourceName}/Tables/${table.name}.xml#Field.${field.name}`,
        edtPath: `src/ExternalDataSources/${sourceName}/${sourceName}.mdo#tables[name=${table.name}]/fields[name=${field.name}]`,
        status: field.type.kind === 'unrepresentable'
          ? 'unrepresentable'
          : (sourceFormat === 'designer' ? 'mapped' : 'readonly-preserved'),
        ...(field.type.unrepresentableReason ? { note: field.type.unrepresentableReason } : {}),
      });
    }
  }

  for (const fn of functions) {
    entries.push({
      objectKind: 'function',
      name: fn.name,
      designerPath: `ExternalDataSources/${sourceName}.xml#Function.${fn.name}`,
      edtPath: `src/ExternalDataSources/${sourceName}/${sourceName}.mdo#functions[name=${fn.name}]`,
      status: sourceFormat === 'designer' ? 'mapped' : 'readonly-preserved',
    });
  }

  for (const item of unrepresentableItems) {
    if (item.kind === 'child-object' || item.kind === 'edt-feature') {
      entries.push({
        objectKind: 'unrepresentable',
        name: item.location,
        designerPath: `ExternalDataSources/${sourceName}.xml#${item.xmlTag}`,
        edtPath: `src/ExternalDataSources/${sourceName}/${sourceName}.mdo#${item.xmlTag}`,
        status: 'unrepresentable',
        note: item.reason,
      });
    }
  }

  return {
    sourceFormat,
    storageLayout: sourceFormat === 'edt-xmi' ? 'inline-mdo' : 'split-files',
    entries,
    unrepresentableItems,
  };
}

/**
 * Losslessly serializes the root ExternalDataSource Designer XML, preserving BOM, EOL, namespaces,
 * unknown properties, `<InternalInfo>`, and non-Table/non-Function child nodes (e.g. `<Cube>`).
 */
export function serializeExternalDataSourceRootDesignerXml(
  model: ExternalDataSourceModel,
  originalRootXml?: string,
): string {
  const doc = originalRootXml ? parseXmlDocument(originalRootXml) : createEmptyRootDesignerDocument(model);
  const root = doc.root;
  const edsEl = root.localName === 'MetaDataObject' ? findChild(root, 'ExternalDataSource') : root;
  if (!edsEl) {
    throw new Error('Исходный XML не содержит элемент ExternalDataSource.');
  }

  const eol = doc.lineEnding ?? '\r\n';
  ensureUuidAttr(edsEl, model.id);
  ensureGeneratedType(edsEl, `ExternalDataSourceManager.${model.name}`, 'Manager', `${eol}\t\t`, `${eol}\t\t\t`, `${eol}\t\t\t\t`);
  ensureGeneratedType(edsEl, `ExternalDataSourceTablesManager.${model.name}`, 'TablesManager', `${eol}\t\t`, `${eol}\t\t\t`, `${eol}\t\t\t\t`);
  ensureGeneratedType(edsEl, `ExternalDataSourceCubesManager.${model.name}`, 'CubesManager', `${eol}\t\t`, `${eol}\t\t\t`, `${eol}\t\t\t\t`);

  const props = ensureChild(edsEl, 'Properties', `${eol}\t\t`);
  setTextProperty(props, 'Name', model.name, `${eol}\t\t\t`);
  setSynonymsProperty(props, 'Synonym', model.synonyms, `${eol}\t\t\t`);
  setTextProperty(props, 'Comment', model.comment, `${eol}\t\t\t`);
  setTextProperty(props, 'DataLockControlMode', model.dataLockControlMode, `${eol}\t\t\t`);

  const childObjects = ensureChild(edsEl, 'ChildObjects', `${eol}\t\t`);
  reconcileRootChildObjects(childObjects, model, eol);

  return serializeXmlDocument(doc);
}

function parseDesignerExternalDataSource(
  edsEl: XmlElement,
  tableXmlByName: ReadonlyMap<string, string>,
  tableFilePaths: ReadonlyMap<string, string> | undefined,
  readonlyMode: boolean,
): ExternalDataSourceModel {
  const props = findChild(edsEl, 'Properties');
  const sourceName = getChildText(props, 'Name');
  const childObjects = findChild(edsEl, 'ChildObjects');
  const unrepresentableItems: ExternalDataSourceUnrepresentableItem[] = [];
  const tables: ExternalDataSourceTableModel[] = [];
  const functions: ExternalDataSourceFunctionModel[] = [];

  if (childObjects) {
    for (const child of elementChildren(childObjects)) {
      if (child.localName === 'Table') {
        const tableName = textContent(child).trim();
        if (!tableName) {
          continue;
        }
        const tableXml = tableXmlByName.get(tableName);
        const tableFilePath = tableFilePaths?.get(tableName);
        if (tableXml !== undefined) {
          tables.push(parseDesignerTable(tableXml, tableName, tableFilePath, unrepresentableItems));
        } else {
          tables.push(createMissingTableStub(tableName, tableFilePath));
          unrepresentableItems.push({
            kind: 'child-object',
            location: `Table.${tableName}`,
            xmlTag: 'Table',
            reason: `Файл таблицы Tables/${tableName}.xml не найден; ссылка сохраняется в корневом XML.`,
            preserved: true,
          });
        }
      } else if (child.localName === 'Function') {
        functions.push(parseDesignerFunction(child));
      } else {
        const nameHint = getChildText(findChild(child, 'Properties'), 'Name') || textContent(child).trim();
        unrepresentableItems.push({
          kind: 'child-object',
          location: nameHint ? `${child.localName}.${nameHint}` : child.localName,
          xmlTag: child.localName,
          reason: `Дочерний элемент <${child.localName}> не поддерживается формой и сохраняется в XML без изменений.`,
          preserved: true,
        });
      }
    }
  }

  const format: 'designer' | 'edt-inline' = readonlyMode ? 'edt-inline' : 'designer';
  return {
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format,
    id: getAttr(edsEl, 'uuid') ?? '',
    name: sourceName,
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    dataLockControlMode: normalizeLockMode(getChildText(props, 'DataLockControlMode')),
    tables,
    functions,
    unrepresentableItems,
    formatMapping: buildExternalDataSourceMapping(sourceName, format, tables, functions, unrepresentableItems),
  };
}

function parseDesignerFunction(fnEl: XmlElement): ExternalDataSourceFunctionModel {
  const props = findChild(fnEl, 'Properties');
  return {
    id: getAttr(fnEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    expressionInDataSource: getChildText(props, 'ExpressionInDataSource'),
  };
}

function parseEdtXmiExternalDataSource(root: XmlElement): ExternalDataSourceModel {
  const sourceName = getChildText(root, 'name');
  const unrepresentableItems: ExternalDataSourceUnrepresentableItem[] = [];
  const tables: ExternalDataSourceTableModel[] = [];
  const functions: ExternalDataSourceFunctionModel[] = [];

  for (const el of elementChildren(root)) {
    if (el.localName === 'tables') {
      const tableName = getChildText(el, 'name');
      const fields: ExternalDataSourceFieldModel[] = elementChildren(el)
        .filter((child) => child.localName === 'fields')
        .map((fieldEl) => {
          const fieldName = getChildText(fieldEl, 'name');
          const typeEl = findChild(fieldEl, 'type');
          const rawTypes = typeEl
            ? elementChildren(typeEl).filter((t) => t.localName === 'types').map((t) => textContent(t).trim()).filter(Boolean)
            : [];
          const singlePrimitive = rawTypes.length === 1 && VALID_SIMPLE_FIELD_TYPES.has(rawTypes[0])
            ? (rawTypes[0] as EdsSimpleFieldType)
            : undefined;
          if (!singlePrimitive) {
            unrepresentableItems.push({
              kind: 'field-type',
              location: `Table.${tableName}.Field.${fieldName}`,
              xmlTag: 'type',
              reason: `EDT-тип поля (${rawTypes.join(', ') || 'неизвестно'}) открыт только для чтения.`,
              preserved: true,
            });
          }
          return {
            id: getAttr(fieldEl, 'uuid') ?? '',
            name: fieldName,
            synonyms: parseEdtSynonyms(fieldEl),
            comment: getChildText(fieldEl, 'comment'),
            nameInDataSource: getChildText(fieldEl, 'nameInDataSource'),
            readOnly: getChildText(fieldEl, 'readOnly').toLocaleLowerCase('en-US') === 'true',
            allowNull: getChildText(fieldEl, 'allowNull').toLocaleLowerCase('en-US') === 'true',
            type: singlePrimitive
              ? { kind: 'simple', rawTypes, primitiveType: singlePrimitive }
              : {
                kind: 'unrepresentable',
                rawTypes,
                unrepresentableReason: `EDT-тип поля (${rawTypes.join(', ') || 'неизвестно'}) открыт только для чтения.`,
              },
          };
        });
      const keyFields = elementChildren(el)
        .filter((child) => child.localName === 'keyFields')
        .map((child) => extractFieldName(textContent(child).trim()))
        .filter(Boolean);
      tables.push({
        id: getAttr(el, 'uuid') ?? '',
        name: tableName,
        synonyms: parseEdtSynonyms(el),
        comment: getChildText(el, 'comment'),
        tableType: normalizeTableType(getChildText(el, 'tableType')),
        nameInDataSource: getChildText(el, 'nameInDataSource'),
        expressionInDataSource: getChildText(el, 'expressionInDataSource'),
        tableDataType: normalizeTableDataType(getChildText(el, 'tableDataType')),
        keyFields,
        presentationField: extractFieldName(getChildText(el, 'presentationField')),
        parentField: extractFieldName(getChildText(el, 'parentField')),
        readOnly: getChildText(el, 'readOnly').toLocaleLowerCase('en-US') === 'true',
        transactionsIsolationLevel: normalizeIsolationLevel(getChildText(el, 'transactionsIsolationLevel')),
        dataLockControlMode: normalizeLockMode(getChildText(el, 'dataLockControlMode')),
        fields,
      });
    } else if (el.localName === 'functions') {
      functions.push({
        id: getAttr(el, 'uuid') ?? '',
        name: getChildText(el, 'name'),
        synonyms: parseEdtSynonyms(el),
        comment: getChildText(el, 'comment'),
        expressionInDataSource: getChildText(el, 'expressionInDataSource'),
      });
    } else if (el.localName === 'cubes' || el.localName === 'dimensionTables') {
      unrepresentableItems.push({
        kind: 'edt-feature',
        location: `${el.localName}.${getChildText(el, 'name') || 'unnamed'}`,
        xmlTag: el.localName,
        reason: `Элемент EDT <${el.localName}> отображается только для чтения и не преобразуется автоматически.`,
        preserved: true,
      });
    }
  }

  return {
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: sourceName,
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    dataLockControlMode: normalizeLockMode(getChildText(root, 'dataLockControlMode')),
    tables,
    functions,
    unrepresentableItems,
    formatMapping: buildExternalDataSourceMapping(sourceName, 'edt-xmi', tables, functions, unrepresentableItems),
  };
}

function reconcileRootChildObjects(
  childObjects: XmlElement,
  model: ExternalDataSourceModel,
  eol: string,
): void {
  const itemIndent = `${eol}\t\t\t`;
  const closingIndent = `${eol}\t\t`;
  const preservedNodes: XmlChildNode[] = [];
  const existingFunctionsById = new Map<string, XmlElement>();
  const existingFunctionsByName = new Map<string, XmlElement>();

  for (const node of childObjects.children) {
    if (node.kind === 'element' && node.localName === 'Table') {
      continue;
    }
    if (node.kind === 'element' && node.localName === 'Function') {
      const id = getAttr(node, 'uuid');
      const name = getChildText(findChild(node, 'Properties'), 'Name');
      if (id) {
        existingFunctionsById.set(id, node);
      }
      if (name) {
        existingFunctionsByName.set(name.toLocaleLowerCase('ru-RU'), node);
      }
      continue;
    }
    if (!(node.kind === 'text' && node.text.trim() === '')) {
      preservedNodes.push(node);
    }
  }

  const nextChildren: XmlChildNode[] = [];
  for (const table of model.tables) {
    const tableRefEl = createElement('Table');
    tableRefEl.children = [{ kind: 'text', text: table.name }];
    nextChildren.push({ kind: 'text', text: itemIndent }, tableRefEl);
  }
  for (const fn of model.functions) {
    const matched = (fn.id && existingFunctionsById.get(fn.id))
      || (fn.name && existingFunctionsByName.get(fn.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    const fnEl = matched ?? createElement('Function', [makeAttr('uuid', fn.id || randomUUID())]);
    updateFunctionElement(fnEl, fn, eol);
    nextChildren.push({ kind: 'text', text: itemIndent }, fnEl);
  }
  for (const node of preservedNodes) {
    if (node.kind === 'element') {
      nextChildren.push({ kind: 'text', text: itemIndent }, node);
    } else {
      nextChildren.push(node);
    }
  }
  if (nextChildren.length > 0) {
    nextChildren.push({ kind: 'text', text: closingIndent });
  }
  childObjects.children = nextChildren;
  attachParents(childObjects);
}

function updateFunctionElement(fnEl: XmlElement, fn: ExternalDataSourceFunctionModel, eol: string): void {
  ensureUuidAttr(fnEl, fn.id);
  const props = ensureChild(fnEl, 'Properties', `${eol}\t\t\t\t`);
  const propIndent = `${eol}\t\t\t\t\t`;
  setTextProperty(props, 'Name', fn.name, propIndent);
  setSynonymsProperty(props, 'Synonym', fn.synonyms, propIndent);
  setTextProperty(props, 'Comment', fn.comment, propIndent);
  setTextProperty(props, 'ExpressionInDataSource', fn.expressionInDataSource, propIndent);
}

function createMissingTableStub(tableName: string, filePath?: string): ExternalDataSourceTableModel {
  return {
    id: '',
    name: tableName,
    synonyms: [],
    comment: '',
    tableType: 'Table',
    nameInDataSource: tableName,
    expressionInDataSource: '',
    tableDataType: 'NonobjectData',
    keyFields: [],
    presentationField: '',
    parentField: '',
    readOnly: false,
    transactionsIsolationLevel: 'Auto',
    dataLockControlMode: 'Automatic',
    ...(filePath ? { filePath } : {}),
    missingFile: true,
    fields: [],
  };
}

function createEmptyRootDesignerDocument(model: ExternalDataSourceModel): XmlDocument {
  const eol = '\r\n';
  const skeleton = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${buildDesignerNamespacesAttr()} version="2.20">`,
    `\t<ExternalDataSource uuid="${model.id || randomUUID()}">`,
    '\t\t<InternalInfo/>',
    '\t\t<Properties/>',
    '\t\t<ChildObjects/>',
    '\t</ExternalDataSource>',
    '</MetaDataObject>',
  ].join(eol);
  return parseXmlDocument(skeleton);
}
