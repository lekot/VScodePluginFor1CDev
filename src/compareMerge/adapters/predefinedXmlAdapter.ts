import * as path from 'path';

import type { AdapterCompareInput, AdapterCompareResult, MergeAdapter } from './mergeAdapter';
import { buildXmlAdapterResult } from './semanticXml/semanticXmlAdapter';
import { elementChildren, parseXmlDocument, textContent, type XmlElement } from '../xml/xmlDom';
import { parseXmlAddressPointer } from '../xml/xmlAddress';

export const predefinedXmlAdapter: MergeAdapter = {
  kind: 'predefinedXml',
  async compare(input: AdapterCompareInput): Promise<AdapterCompareResult> {
    const targetFilePath = input.artifactPaths?.left ?? predefinedPath(input);
    const result = buildXmlAdapterResult(input, {
      adapterKind: 'predefinedXml',
      rootLabel: 'Predefined XML',
      rootKind: 'predefinedXml',
      nodeIdPrefix: 'predefinedXml',
      targetFilePath,
      sourceFilePath: input.artifactPaths?.right ?? predefinedSourcePath(input),
      semanticKind: 'predefinedXml',
      elementKind: ({ element }) => (localName(element.name) === 'Item' ? 'predefinedItem' : 'xmlElement'),
      knownComplexElement: ({ element }) => ['PredefinedData', 'Item'].includes(localName(element.name)),
    });
    return markDuplicateNamePredefinedItemsReadOnly(result, input, targetFilePath);
  },
};

function markDuplicateNamePredefinedItemsReadOnly(
  result: AdapterCompareResult,
  input: AdapterCompareInput,
  targetFilePath: string,
): AdapterCompareResult {
  if (result.nodes.length === 0 || result.candidateFactories.size === 0) {return result;}
  let leftRoot: XmlElement;
  let rightRoot: XmlElement;
  try {
    leftRoot = input.parsedSnapshots?.left ?? parseXmlDocument(input.snapshots.left).root;
    rightRoot = input.parsedSnapshots?.right ?? parseXmlDocument(input.snapshots.right).root;
  } catch {
    return result;
  }
  const existingNames = collectItemNames(leftRoot);
  if (existingNames.size === 0) {return result;}
  const rightItemsById = indexItemsById(rightRoot);
  const candidateFactories = new Map(result.candidateFactories);
  let changed = false;

  const visit = (node: AdapterCompareResult['nodes'][number]): AdapterCompareResult['nodes'][number] => {
    const children = node.children.map(visit);
    if (node.kind === 'predefinedItem' && node.status === 'rightOnly' && node.mergeable && candidateFactories.has(node.id)) {
      const itemId = extractItemId(node.payloadRef);
      const rightItem = itemId ? rightItemsById.get(itemId.toLocaleLowerCase('en-US')) : undefined;
      if (rightItem) {
        const collision = findDuplicateName(rightItem, existingNames);
        if (collision) {
          candidateFactories.delete(node.id);
          changed = true;
          return {
            ...node,
            mergeable: false,
            mergeState: {
              state: 'readOnly',
              reason: `В целевой конфигурации уже есть предопределённый элемент с именем «${collision}» и другим UUID.`,
              targetFilePath,
            },
            children,
          };
        }
      }
    }
    return children.some((child, i) => child !== node.children[i]) ? { ...node, children } : node;
  };
  const nodes = result.nodes.map(visit);
  return changed ? { ...result, nodes, candidateFactories } : result;
}

function collectItemNames(root: XmlElement): Set<string> {
  const names = new Set<string>();
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.localName === 'Item') {
      const nameEl = elementChildren(el).find((c) => c.localName === 'Name');
      const val = nameEl ? textContent(nameEl).trim() : '';
      if (val) {names.add(normalizeName(val));}
    }
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return names;
}

function indexItemsById(root: XmlElement): Map<string, XmlElement> {
  const map = new Map<string, XmlElement>();
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.localName === 'Item') {
      const id = el.attributes.find((a) => a.localName === 'id')?.value;
      if (id) {map.set(id.toLocaleLowerCase('en-US'), el);}
    }
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return map;
}

function findDuplicateName(item: XmlElement, existingNames: ReadonlySet<string>): string | undefined {
  const stack: XmlElement[] = [item];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.localName === 'Item') {
      const nameEl = elementChildren(el).find((c) => c.localName === 'Name');
      const val = nameEl ? textContent(nameEl).trim() : '';
      if (val && existingNames.has(normalizeName(val))) {
        return val;
      }
    }
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return undefined;
}

function extractItemId(payloadRef: string | undefined): string | undefined {
  if (!payloadRef?.startsWith('xmlPatch:')) {return undefined;}
  try {
    const segments = parseXmlAddressPointer(payloadRef.slice('xmlPatch:'.length));
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const seg = segments[i]!;
      if (seg.localName === 'Item' && seg.selector.startsWith('id=')) {
        return seg.selector.slice('id='.length);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeName(value: string): string {
  return value.trim().normalize('NFC').toLocaleLowerCase('en-US');
}

function predefinedPath(input: AdapterCompareInput): string {
  const leftContainer = input.match.left?.containerPath;
  const rightContainer = input.match.right?.containerPath;
  return path.join(leftContainer ?? rightContainer ?? '', 'Ext', 'Predefined.xml');
}

function predefinedSourcePath(input: AdapterCompareInput): string | undefined {
  const container = input.match.right?.containerPath;
  return container ? path.join(container, 'Ext', 'Predefined.xml') : undefined;
}

function localName(name: string): string {
  return name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
}
