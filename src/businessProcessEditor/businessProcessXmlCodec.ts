import {
  elementChildren,
  parseXmlDocument,
  serializeXmlDocument,
  type XmlDocument,
  type XmlElement,
} from '../compareMerge/xml/xmlDom';
import {
  ensureChild,
  findChild,
  getAttr,
  getChildText,
  parseDesignerSynonyms,
  parseEdtSynonyms,
  setSynonymsProperty,
  setTextProperty,
} from '../utils/xml/designerMetadataXmlHelpers';
import type { BusinessProcessModel, BusinessProcessRoutePoint, BpRoutePointKind } from './businessProcessTypes';
import { parseFlowchartXml } from './businessProcessFlowchartCodec';
import { analyzeBusinessProcessBranches } from './businessProcessValidator';

const READONLY_EDT_REASON = 'Формат EDT (.mdo) открыт только для чтения. Редактирование доступно для Designer XML.';

/** Parses a 1C BusinessProcess descriptor + optional Ext/Flowchart.xml (or EDT .mdo readonly). */
export function parseBusinessProcessBundle(
  rootXml: string,
  flowchartXml: string | undefined,
  filePath?: string,
  flowchartPath?: string,
): BusinessProcessModel {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(rootXml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать XML бизнес-процесса: ${detail}`);
  }

  const root = doc.root;
  const isMdoPath = typeof filePath === 'string' && filePath.toLocaleLowerCase('en-US').endsWith('.mdo');

  if (root.localName === 'MetaDataObject') {
    const bpEl = findChild(root, 'BusinessProcess');
    if (!bpEl) {
      throw new Error('В файле MetaDataObject отсутствует элемент BusinessProcess.');
    }
    return parseDesignerBusinessProcess(bpEl, flowchartXml, flowchartPath, isMdoPath);
  }

  if (root.localName === 'BusinessProcess') {
    const hasMdclassNs = root.name.includes(':')
      || root.attributes.some((a) => a.name.startsWith('xmlns:') && a.value.includes('g5.1c.ru/v8/dt/metadata/mdclass'));
    if (hasMdclassNs || !findChild(root, 'Properties')) {
      return parseEdtXmiBusinessProcess(root, flowchartPath);
    }
    const base = parseDesignerBusinessProcess(root, flowchartXml, flowchartPath, true);
    return { ...base, format: 'edt-inline', mode: 'readonly', readonlyReason: READONLY_EDT_REASON };
  }

  throw new Error(`Неподдерживаемый корневой элемент XML бизнес-процесса: <${root.name}>.`);
}

/** Losslessly updates modeled root BusinessProcess properties while preserving all other XML untouched. */
export function serializeBusinessProcessRootDesignerXml(
  model: BusinessProcessModel,
  originalRootXml: string,
): string {
  const doc = parseXmlDocument(originalRootXml);
  const root = doc.root;
  const bpEl = root.localName === 'MetaDataObject' ? findChild(root, 'BusinessProcess') : root;
  if (!bpEl) {
    throw new Error('Исходный XML не содержит элемент BusinessProcess.');
  }
  const eol = doc.lineEnding ?? '\r\n';
  const props = ensureChild(bpEl, 'Properties', `${eol}\t\t`);
  const propIndent = `${eol}\t\t\t`;
  setSynonymsProperty(props, 'Synonym', model.synonyms, propIndent);
  setTextProperty(props, 'Comment', model.comment, propIndent);
  setTextProperty(props, 'Task', model.taskRef, propIndent);
  setTextProperty(props, 'CreateTaskInPrivilegedMode', String(Boolean(model.createTaskInPrivilegedMode)), propIndent);
  return serializeXmlDocument(doc);
}

function parseDesignerBusinessProcess(
  bpEl: XmlElement,
  flowchartXml: string | undefined,
  flowchartPath: string | undefined,
  readonlyMode: boolean,
): BusinessProcessModel {
  const props = findChild(bpEl, 'Properties');
  const parsedFlow = flowchartXml !== undefined
    ? parseFlowchartXml(flowchartXml)
    : { routePoints: [], links: [], preservedItemCount: 0 };
  const unresolvedBranches = flowchartXml !== undefined
    ? analyzeBusinessProcessBranches(parsedFlow.routePoints, parsedFlow.links)
    : [];

  return {
    mode: readonlyMode ? 'readonly' : 'editable',
    ...(readonlyMode ? { readonlyReason: READONLY_EDT_REASON } : {}),
    format: readonlyMode ? 'edt-inline' : 'designer',
    id: getAttr(bpEl, 'uuid') ?? '',
    name: getChildText(props, 'Name'),
    synonyms: parseDesignerSynonyms(findChild(props, 'Synonym')),
    comment: getChildText(props, 'Comment'),
    taskRef: getChildText(props, 'Task'),
    createTaskInPrivilegedMode: getChildText(props, 'CreateTaskInPrivilegedMode').toLocaleLowerCase('en-US') === 'true',
    hasFlowchartFile: flowchartXml !== undefined,
    ...(flowchartPath ? { flowchartPath } : {}),
    routePoints: parsedFlow.routePoints,
    links: parsedFlow.links,
    preservedItemCount: parsedFlow.preservedItemCount,
    unresolvedBranches,
  };
}

function parseEdtXmiBusinessProcess(root: XmlElement, flowchartPath?: string): BusinessProcessModel {
  const routePoints: BusinessProcessRoutePoint[] = elementChildren(root)
    .filter((el) => el.localName === 'routePoints')
    .map((el, idx) => ({
      id: idx + 1,
      uuid: getAttr(el, 'uuid') ?? '',
      kind: 'Activity' as BpRoutePointKind,
      name: getChildText(el, 'name'),
      title: parseEdtSynonyms(el),
      location: { top: 40 + idx * 100, left: 260, bottom: 100 + idx * 100, right: 420 },
      events: [],
    }));
  return {
    mode: 'readonly',
    readonlyReason: READONLY_EDT_REASON,
    format: 'edt-xmi',
    id: getAttr(root, 'uuid') ?? '',
    name: getChildText(root, 'name'),
    synonyms: parseEdtSynonyms(root),
    comment: getChildText(root, 'comment'),
    taskRef: getChildText(root, 'task'),
    createTaskInPrivilegedMode: getChildText(root, 'createTaskInPrivilegedMode').toLocaleLowerCase('en-US') === 'true',
    hasFlowchartFile: false,
    ...(flowchartPath ? { flowchartPath } : {}),
    routePoints,
    links: [],
    preservedItemCount: 0,
    unresolvedBranches: [],
  };
}
