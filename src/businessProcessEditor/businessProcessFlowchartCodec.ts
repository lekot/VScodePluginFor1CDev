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
  appendWithIndent,
  attachParents,
  createElement,
  ensureChild,
  findChild,
  getAttr,
  getChildText,
  makeAttr,
  parseDesignerSynonyms,
  setSynonymsProperty,
  setTextProperty,
} from '../utils/xml/designerMetadataXmlHelpers';
import {
  BP_ROUTE_POINT_KINDS,
  type BpRoutePointKind,
  type BusinessProcessBranchKind,
  type BusinessProcessEventEntry,
  type BusinessProcessLink,
  type BusinessProcessPointLocation,
  type BusinessProcessRoutePoint,
} from './businessProcessTypes';

const NS_SCHEME = 'http://v8.1c.ru/8.3/xcf/scheme'; // NOSONAR — XML namespace URI per 1C GraphicalSchema XSD
const NS_SCH = 'http://v8.1c.ru/8.2/data/graphscheme'; // NOSONAR — XML namespace URI per 1C XSD
const NS_STYLE = 'http://v8.1c.ru/8.1/data/ui/style'; // NOSONAR — XML namespace URI per 1C XSD
const NS_V8 = 'http://v8.1c.ru/8.1/data/core'; // NOSONAR — XML namespace URI per 1C core XSD
const NS_V8UI = 'http://v8.1c.ru/8.1/data/ui'; // NOSONAR — XML namespace URI per 1C UI XSD
const NS_WEB = 'http://v8.1c.ru/8.1/data/ui/colors/web'; // NOSONAR — XML namespace URI per 1C XSD
const NS_WIN = 'http://v8.1c.ru/8.1/data/ui/colors/windows'; // NOSONAR — XML namespace URI per 1C XSD
const NS_XS = 'http://www.w3.org/2001/XMLSchema'; // NOSONAR — XML Schema namespace URI
const NS_XSI = 'http://www.w3.org/2001/XMLSchema-instance'; // NOSONAR — XML Schema Instance namespace URI

const POINT_KIND_SET = new Set<string>(BP_ROUTE_POINT_KINDS);

const DEFAULT_EVENTS: Readonly<Partial<Record<BpRoutePointKind, readonly string[]>>> = {
  Start: ['BeforeStart'],
  Completion: ['OnComplete'],
  Activity: [
    'InteractiveActivationProcessing',
    'BeforeCreateTasks',
    'OnCreateTask',
    'OnExecute',
    'CheckExecutionProcessing',
    'BeforeExecute',
    'BeforeExecuteInteractively',
  ],
  Condition: ['ConditionCheck'],
  Processing: ['Processing'],
};

export interface ParsedFlowchartResult {
  readonly routePoints: BusinessProcessRoutePoint[];
  readonly links: BusinessProcessLink[];
  readonly preservedItemCount: number;
}

/** Parses a 1C BusinessProcess `Ext/Flowchart.xml` (`GraphicalSchema`) into route points and links. */
export function parseFlowchartXml(flowchartXml: string): ParsedFlowchartResult {
  let doc: XmlDocument;
  try {
    doc = parseXmlDocument(flowchartXml);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Не удалось разобрать Flowchart.xml: ${detail}`);
  }
  const root = doc.root;
  if (root.localName !== 'GraphicalSchema') {
    throw new Error(`Неподдерживаемый корневой элемент Flowchart.xml: <${root.name}>.`);
  }
  const itemsEl = findChild(root, 'Items');
  const routePoints: BusinessProcessRoutePoint[] = [];
  const rawLinks: Array<Omit<BusinessProcessLink, 'branchKind'>> = [];
  let preservedItemCount = 0;

  if (itemsEl) {
    for (const child of elementChildren(itemsEl)) {
      if (POINT_KIND_SET.has(child.localName)) {
        routePoints.push(parseRoutePoint(child, child.localName as BpRoutePointKind));
      } else if (child.localName === 'ConnectionLine') {
        rawLinks.push(parseConnectionLine(child));
      } else {
        preservedItemCount += 1;
      }
    }
  }

  const pointsByName = new Map<string, BusinessProcessRoutePoint>();
  for (const pt of routePoints) {
    pointsByName.set(pt.name.toLocaleLowerCase('ru-RU'), pt);
  }

  const links: BusinessProcessLink[] = rawLinks.map((link) => ({
    ...link,
    branchKind: resolveBranchKind(link.fromItem, link.fromPortIndex, link.decorative, pointsByName),
  }));

  return { routePoints, links, preservedItemCount };
}

/**
 * Losslessly serializes route points and links back to 1C Designer `Ext/Flowchart.xml`.
 * Preserves BOM, EOL, namespaces, PrintParameters, Decorations, unknown tags, and untouched point XML.
 */
export function serializeFlowchartDesignerXml(
  routePoints: readonly BusinessProcessRoutePoint[],
  links: readonly BusinessProcessLink[],
  originalFlowchartXml?: string,
): string {
  const doc = originalFlowchartXml ? parseXmlDocument(originalFlowchartXml) : createEmptyFlowchartDocument();
  const root = doc.root;
  if (root.localName !== 'GraphicalSchema') {
    throw new Error(`Исходный Flowchart.xml не содержит элемент GraphicalSchema: <${root.name}>.`);
  }
  const eol = doc.lineEnding ?? '\r\n';
  const itemsEl = ensureChild(root, 'Items', `${eol}\t`);
  const itemIndent = `${eol}\t\t`;
  const closingIndent = `${eol}\t`;

  const existingPointsByUuid = new Map<string, XmlElement>();
  const existingPointsById = new Map<number, XmlElement>();
  const existingPointsByName = new Map<string, XmlElement>();
  const existingLinksById = new Map<number, XmlElement>();
  const existingLinksByName = new Map<string, XmlElement>();
  const preservedNodes: XmlChildNode[] = [];
  let maxId = 0;

  for (const node of itemsEl.children) {
    if (node.kind === 'element') {
      const numericId = Number.parseInt(getAttr(node, 'id') ?? '', 10);
      if (Number.isFinite(numericId) && numericId > maxId) {
        maxId = numericId;
      }
      if (POINT_KIND_SET.has(node.localName)) {
        const uuid = getAttr(node, 'uuid');
        const name = getChildText(findChild(node, 'Properties'), 'Name');
        if (uuid) {
          existingPointsByUuid.set(uuid, node);
        }
        if (Number.isFinite(numericId)) {
          existingPointsById.set(numericId, node);
        }
        if (name) {
          existingPointsByName.set(name.toLocaleLowerCase('ru-RU'), node);
        }
      } else if (node.localName === 'ConnectionLine') {
        const name = getChildText(findChild(node, 'Properties'), 'Name');
        if (Number.isFinite(numericId)) {
          existingLinksById.set(numericId, node);
        }
        if (name) {
          existingLinksByName.set(name.toLocaleLowerCase('ru-RU'), node);
        }
      } else {
        preservedNodes.push(node);
      }
    } else if (!(node.kind === 'text' && node.text.trim() === '')) {
      preservedNodes.push(node);
    }
  }

  const nextId = (preferred: number): number => {
    if (preferred > 0) {
      if (preferred > maxId) {
        maxId = preferred;
      }
      return preferred;
    }
    maxId += 1;
    return maxId;
  };

  const pointsByName = new Map<string, BusinessProcessRoutePoint>();
  const usedIds = new Set<number>();
  const nextChildren: XmlChildNode[] = [];

  for (const pt of routePoints) {
    pointsByName.set(pt.name.toLocaleLowerCase('ru-RU'), pt);
    const matched = (pt.uuid && existingPointsByUuid.get(pt.uuid))
      || (pt.id > 0 && existingPointsById.get(pt.id))
      || (pt.name && existingPointsByName.get(pt.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    const isSameKind = matched && matched.localName === pt.kind;
    let assignedId = nextId(pt.id > 0 && !usedIds.has(pt.id) ? pt.id : 0);
    while (usedIds.has(assignedId)) {
      assignedId = nextId(0);
    }
    usedIds.add(assignedId);
    const el = isSameKind
      ? matched
      : createRoutePointElement(pt, assignedId, eol);
    updateRoutePointElement(el, pt, assignedId, eol);
    nextChildren.push({ kind: 'text', text: itemIndent }, el);
  }

  for (const link of links) {
    const matched = (link.id > 0 && existingLinksById.get(link.id))
      || (link.name && existingLinksByName.get(link.name.toLocaleLowerCase('ru-RU')))
      || undefined;
    let assignedId = nextId(link.id > 0 && !usedIds.has(link.id) ? link.id : 0);
    while (usedIds.has(assignedId)) {
      assignedId = nextId(0);
    }
    usedIds.add(assignedId);
    const el = matched ?? createConnectionLineElement(link, assignedId, pointsByName, eol);
    updateConnectionLineElement(el, link, assignedId, pointsByName, !matched, eol);
    nextChildren.push({ kind: 'text', text: itemIndent }, el);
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
  itemsEl.children = nextChildren;
  attachParents(itemsEl);
  return serializeXmlDocument(doc);
}

/** Resolves branchKind for a connection line based on its source route point. */
export function resolveBranchKind(
  fromItem: string,
  fromPortIndex: number,
  decorative: boolean,
  pointsByName: ReadonlyMap<string, BusinessProcessRoutePoint>,
): BusinessProcessBranchKind {
  if (decorative) {
    return 'default';
  }
  const src = pointsByName.get(fromItem.toLocaleLowerCase('ru-RU'));
  if (!src || src.kind !== 'Condition') {
    return 'default';
  }
  if (src.truePortIndex !== undefined && fromPortIndex === src.truePortIndex) {
    return 'true';
  }
  if (src.falsePortIndex !== undefined && fromPortIndex === src.falsePortIndex) {
    return 'false';
  }
  return 'unresolved';
}

function parseRoutePoint(el: XmlElement, kind: BpRoutePointKind): BusinessProcessRoutePoint {
  const props = findChild(el, 'Properties');
  const locEl = findChild(props, 'Location');
  const location: BusinessProcessPointLocation = {
    top: parseIntOrDefault(locEl ? getAttr(locEl, 'top') : undefined, 20),
    left: parseIntOrDefault(locEl ? getAttr(locEl, 'left') : undefined, 200),
    bottom: parseIntOrDefault(locEl ? getAttr(locEl, 'bottom') : undefined, 80),
    right: parseIntOrDefault(locEl ? getAttr(locEl, 'right') : undefined, 320),
  };
  const eventsEl = findChild(el, 'Events');
  const events: BusinessProcessEventEntry[] = eventsEl
    ? elementChildren(eventsEl)
      .filter((ev) => ev.localName === 'Event')
      .map((ev) => ({ name: getAttr(ev, 'name') ?? '', handler: textContent(ev).trim() }))
      .filter((ev) => ev.name.length > 0)
    : [];

  const truePortRaw = getChildText(props, 'TruePortIndex');
  const falsePortRaw = getChildText(props, 'FalsePortIndex');
  return {
    id: parseIntOrDefault(getAttr(el, 'id'), 0),
    uuid: getAttr(el, 'uuid') ?? '',
    kind,
    name: getChildText(props, 'Name'),
    title: parseDesignerSynonyms(findChild(props, 'Title')),
    location,
    ...(kind === 'Activity' ? {
      taskDescription: getChildText(props, 'TaskDescription'),
      explanation: getChildText(props, 'Explanation'),
      group: getChildText(props, 'Group').toLocaleLowerCase('en-US') === 'true',
    } : {}),
    ...(kind === 'Condition' ? {
      truePortIndex: parseIntOrDefault(truePortRaw, 3),
      falsePortIndex: parseIntOrDefault(falsePortRaw, 1),
    } : {}),
    events,
  };
}

function parseConnectionLine(el: XmlElement): Omit<BusinessProcessLink, 'branchKind'> {
  const props = findChild(el, 'Properties');
  const connectEl = findChild(props, 'Connect');
  const fromEl = findChild(connectEl, 'From');
  const toEl = findChild(connectEl, 'To');
  return {
    id: parseIntOrDefault(getAttr(el, 'id'), 0),
    name: getChildText(props, 'Name'),
    title: parseDesignerSynonyms(findChild(props, 'Title')),
    fromItem: getChildText(fromEl, 'Item'),
    fromPortIndex: parseIntOrDefault(getChildText(fromEl, 'PortIndex'), 4),
    toItem: getChildText(toEl, 'Item'),
    toPortIndex: parseIntOrDefault(getChildText(toEl, 'PortIndex'), 2),
    decorative: getChildText(props, 'DecorativeLine').toLocaleLowerCase('en-US') === 'true',
  };
}

function updateRoutePointElement(
  el: XmlElement,
  pt: BusinessProcessRoutePoint,
  assignedId: number,
  eol: string,
): void {
  setAttr(el, 'id', String(assignedId));
  setAttr(el, 'uuid', pt.uuid || getAttr(el, 'uuid') || randomUUID());
  const props = ensureChild(el, 'Properties', `${eol}\t\t\t`);
  const propIndent = `${eol}\t\t\t\t`;
  setTextProperty(props, 'Name', pt.name, propIndent);
  setSynonymsProperty(props, 'Title', pt.title, propIndent);
  const locEl = ensureChild(props, 'Location', propIndent);
  setAttr(locEl, 'top', String(Math.round(pt.location.top)));
  setAttr(locEl, 'left', String(Math.round(pt.location.left)));
  setAttr(locEl, 'bottom', String(Math.round(pt.location.bottom)));
  setAttr(locEl, 'right', String(Math.round(pt.location.right)));

  if (pt.kind === 'Activity') {
    setTextProperty(props, 'TaskDescription', pt.taskDescription ?? '', propIndent);
    setTextProperty(props, 'Explanation', pt.explanation ?? '', propIndent);
    setTextProperty(props, 'Group', String(Boolean(pt.group)), propIndent);
  } else if (pt.kind === 'Condition') {
    setTextProperty(props, 'TruePortIndex', String(pt.truePortIndex ?? 3), propIndent);
    setTextProperty(props, 'FalsePortIndex', String(pt.falsePortIndex ?? 1), propIndent);
  }

  if (pt.events.length > 0 || findChild(el, 'Events')) {
    const eventsEl = ensureChild(el, 'Events', `${eol}\t\t\t`);
    const existingEvents = new Map<string, XmlElement>();
    for (const ev of elementChildren(eventsEl)) {
      if (ev.localName === 'Event') {
        const evName = getAttr(ev, 'name');
        if (evName) {
          existingEvents.set(evName, ev);
        }
      }
    }
    for (const ev of pt.events) {
      let evEl = existingEvents.get(ev.name);
      if (!evEl) {
        evEl = createElement('Event', [makeAttr('name', ev.name)]);
        appendWithIndent(eventsEl, evEl, `${eol}\t\t\t\t`);
      }
      evEl.children = ev.handler ? [{ kind: 'text', text: ev.handler }] : [];
    }
  }
}

function updateConnectionLineElement(
  el: XmlElement,
  link: BusinessProcessLink,
  assignedId: number,
  pointsByName: ReadonlyMap<string, BusinessProcessRoutePoint>,
  recomputePivots: boolean,
  eol: string,
): void {
  setAttr(el, 'id', String(assignedId));
  const props = ensureChild(el, 'Properties', `${eol}\t\t\t`);
  const propIndent = `${eol}\t\t\t\t`;
  setTextProperty(props, 'Name', link.name, propIndent);
  setSynonymsProperty(props, 'Title', link.title, propIndent);

  const connectEl = ensureChild(props, 'Connect', propIndent);
  const fromEl = ensureChild(connectEl, 'From', `${propIndent}\t`);
  const toEl = ensureChild(connectEl, 'To', `${propIndent}\t`);
  setTextProperty(fromEl, 'Item', link.fromItem, `${propIndent}\t\t`);
  setTextProperty(fromEl, 'PortIndex', String(link.fromPortIndex), `${propIndent}\t\t`);
  setTextProperty(toEl, 'Item', link.toItem, `${propIndent}\t\t`);
  setTextProperty(toEl, 'PortIndex', String(link.toPortIndex), `${propIndent}\t\t`);
  setTextProperty(props, 'DecorativeLine', String(Boolean(link.decorative)), propIndent);

  if (recomputePivots) {
    const pivotsEl = ensureChild(props, 'PivotPoints', propIndent);
    const p1 = getPortCoords(pointsByName.get(link.fromItem.toLocaleLowerCase('ru-RU')), link.fromPortIndex);
    const p2 = getPortCoords(pointsByName.get(link.toItem.toLocaleLowerCase('ru-RU')), link.toPortIndex);
    const pt1 = createElement('Point', [makeAttr('x', String(Math.round(p1.x))), makeAttr('y', String(Math.round(p1.y)))]);
    const pt2 = createElement('Point', [makeAttr('x', String(Math.round(p2.x))), makeAttr('y', String(Math.round(p2.y)))]);
    pivotsEl.children = [
      { kind: 'text', text: `${propIndent}\t` }, pt1,
      { kind: 'text', text: `${propIndent}\t` }, pt2,
      { kind: 'text', text: propIndent },
    ];
    attachParents(pivotsEl);
  }
}

function createRoutePointElement(pt: BusinessProcessRoutePoint, assignedId: number, eol: string): XmlElement {
  const defaultEvents = DEFAULT_EVENTS[pt.kind] ?? [];
  const evXml = defaultEvents.length > 0
    ? `${eol}\t\t\t<Events>${defaultEvents.map((n) => `${eol}\t\t\t\t<Event name="${n}"/>`).join('')}${eol}\t\t\t</Events>`
    : '';
  const extraProps = pt.kind === 'Activity'
    ? `${eol}\t\t\t\t<TaskDescription/>${eol}\t\t\t\t<Explanation/>${eol}\t\t\t\t<Group>false</Group>`
    : pt.kind === 'Condition'
      ? `${eol}\t\t\t\t<TruePortIndex>${pt.truePortIndex ?? 3}</TruePortIndex>${eol}\t\t\t\t<FalsePortIndex>${pt.falsePortIndex ?? 1}</FalsePortIndex>`
      : '';
  const xml = [
    `<GraphicalSchema xmlns="${NS_SCHEME}" xmlns:sch="${NS_SCH}" xmlns:style="${NS_STYLE}" xmlns:v8="${NS_V8}" xmlns:v8ui="${NS_V8UI}" xmlns:xs="${NS_XS}" xmlns:xsi="${NS_XSI}" version="2.20">`,
    '\t<Items>',
    `\t\t<${pt.kind} id="${assignedId}" uuid="${pt.uuid || randomUUID()}">`,
    '\t\t\t<Properties>',
    `\t\t\t\t<Name>${pt.name}</Name>`,
    '\t\t\t\t<Title/>',
    '\t\t\t\t<ToolTip/>',
    `\t\t\t\t<TabOrder>${assignedId}</TabOrder>`,
    '\t\t\t\t<BackColor>auto</BackColor>',
    '\t\t\t\t<TextColor>style:FormTextColor</TextColor>',
    '\t\t\t\t<LineColor>style:BorderColor</LineColor>',
    '\t\t\t\t<GroupNumber>0</GroupNumber>',
    '\t\t\t\t<ZOrder>0</ZOrder>',
    '\t\t\t\t<Hyperlink>false</Hyperlink>',
    '\t\t\t\t<Transparent>false</Transparent>',
    '\t\t\t\t<Font kind="AutoFont"/>',
    '\t\t\t\t<HorizontalAlign>Center</HorizontalAlign>',
    '\t\t\t\t<VerticalAlign>Center</VerticalAlign>',
    '\t\t\t\t<PictureLocation>Left</PictureLocation>',
    `\t\t\t\t<Location top="${pt.location.top}" left="${pt.location.left}" bottom="${pt.location.bottom}" right="${pt.location.right}"/>`,
    '\t\t\t\t<Border width="1" gap="false"><v8ui:style xsi:type="sch:ConnectorLineType">Solid</v8ui:style></Border>',
    '\t\t\t\t<Picture/>',
    '\t\t\t\t<PictureSize>AutoSize</PictureSize>',
    extraProps,
    '\t\t\t</Properties>',
    evXml,
    `\t\t</${pt.kind}>`,
    '\t</Items>',
    '</GraphicalSchema>',
  ].filter(Boolean).join(eol);
  const parsed = parseXmlDocument(xml);
  const items = findChild(parsed.root, 'Items')!;
  return elementChildren(items)[0]!;
}

function createConnectionLineElement(
  link: BusinessProcessLink,
  assignedId: number,
  pointsByName: ReadonlyMap<string, BusinessProcessRoutePoint>,
  eol: string,
): XmlElement {
  const p1 = getPortCoords(pointsByName.get(link.fromItem.toLocaleLowerCase('ru-RU')), link.fromPortIndex);
  const p2 = getPortCoords(pointsByName.get(link.toItem.toLocaleLowerCase('ru-RU')), link.toPortIndex);
  const xml = [
    `<GraphicalSchema xmlns="${NS_SCHEME}" xmlns:sch="${NS_SCH}" xmlns:style="${NS_STYLE}" xmlns:v8="${NS_V8}" xmlns:v8ui="${NS_V8UI}" xmlns:xs="${NS_XS}" xmlns:xsi="${NS_XSI}" version="2.20">`,
    '\t<Items>',
    `\t\t<ConnectionLine id="${assignedId}">`,
    '\t\t\t<Properties>',
    `\t\t\t\t<Name>${link.name}</Name>`,
    '\t\t\t\t<Title/>',
    '\t\t\t\t<ToolTip/>',
    `\t\t\t\t<TabOrder>${assignedId}</TabOrder>`,
    '\t\t\t\t<BackColor>#000000</BackColor>',
    '\t\t\t\t<TextColor>style:FormTextColor</TextColor>',
    '\t\t\t\t<LineColor>style:BorderColor</LineColor>',
    '\t\t\t\t<GroupNumber>0</GroupNumber>',
    '\t\t\t\t<ZOrder>1</ZOrder>',
    '\t\t\t\t<Hyperlink>false</Hyperlink>',
    '\t\t\t\t<Transparent>false</Transparent>',
    '\t\t\t\t<Font kind="AutoFont"/>',
    '\t\t\t\t<HorizontalAlign>Center</HorizontalAlign>',
    '\t\t\t\t<VerticalAlign>Center</VerticalAlign>',
    '\t\t\t\t<PictureLocation>Left</PictureLocation>',
    '\t\t\t\t<PivotPoints>',
    `\t\t\t\t\t<Point x="${Math.round(p1.x)}" y="${Math.round(p1.y)}"/>`,
    `\t\t\t\t\t<Point x="${Math.round(p2.x)}" y="${Math.round(p2.y)}"/>`,
    '\t\t\t\t</PivotPoints>',
    '\t\t\t\t<Connect>',
    `\t\t\t\t\t<From><Item>${link.fromItem}</Item><PortIndex>${link.fromPortIndex}</PortIndex></From>`,
    `\t\t\t\t\t<To><Item>${link.toItem}</Item><PortIndex>${link.toPortIndex}</PortIndex></To>`,
    '\t\t\t\t</Connect>',
    '\t\t\t\t<Line width="1" gap="false"><v8ui:style xsi:type="sch:ConnectorLineType">Solid</v8ui:style></Line>',
    `\t\t\t\t<DecorativeLine>${String(Boolean(link.decorative))}</DecorativeLine>`,
    '\t\t\t\t<TextLocation>FirstSegment</TextLocation>',
    '\t\t\t\t<BeginArrow>None</BeginArrow>',
    '\t\t\t\t<EndArrow>Filled</EndArrow>',
    '\t\t\t</Properties>',
    '\t\t</ConnectionLine>',
    '\t</Items>',
    '</GraphicalSchema>',
  ].join(eol);
  const parsed = parseXmlDocument(xml);
  const items = findChild(parsed.root, 'Items')!;
  return elementChildren(items)[0]!;
}

function getPortCoords(
  pt: BusinessProcessRoutePoint | undefined,
  portIndex: number,
): { x: number; y: number } {
  if (!pt) {
    return { x: 0, y: 0 };
  }
  const cx = (pt.location.left + pt.location.right) / 2;
  const cy = (pt.location.top + pt.location.bottom) / 2;
  switch (portIndex) {
    case 1: return { x: pt.location.left, y: cy };
    case 2: return { x: cx, y: pt.location.top };
    case 3: return { x: pt.location.right, y: cy };
    case 4: return { x: cx, y: pt.location.bottom };
    default: return { x: cx, y: cy };
  }
}

function createEmptyFlowchartDocument(): XmlDocument {
  const eol = '\r\n';
  const skeleton = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<GraphicalSchema xmlns="${NS_SCHEME}" xmlns:sch="${NS_SCH}" xmlns:style="${NS_STYLE}" xmlns:v8="${NS_V8}" xmlns:v8ui="${NS_V8UI}" xmlns:web="${NS_WEB}" xmlns:win="${NS_WIN}" xmlns:xs="${NS_XS}" xmlns:xsi="${NS_XSI}" version="2.20">`,
    '\t<BackColor>style:FieldBackColor</BackColor>',
    '\t<GridEnabled>true</GridEnabled>',
    '\t<DrawGridMode>Lines</DrawGridMode>',
    '\t<GridHorizontalStep>20</GridHorizontalStep>',
    '\t<GridVerticalStep>20</GridVerticalStep>',
    '\t<PrintParameters>',
    '\t\t<TopMargin>10</TopMargin>',
    '\t\t<LeftMargin>10</LeftMargin>',
    '\t\t<BottomMargin>10</BottomMargin>',
    '\t\t<RightMargin>10</RightMargin>',
    '\t\t<BlackAndWhite>false</BlackAndWhite>',
    '\t\t<FitPageMode>Auto</FitPageMode>',
    '\t</PrintParameters>',
    '\t<Items/>',
    '</GraphicalSchema>',
  ].join(eol);
  return parseXmlDocument(skeleton);
}

function setAttr(el: XmlElement, name: string, value: string): void {
  const existing = el.attributes.find((a) => a.name === name);
  if (existing) {
    existing.value = value;
  } else {
    el.attributes.push(makeAttr(name, value));
  }
}

function parseIntOrDefault(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}
