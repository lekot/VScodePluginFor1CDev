import { textContent, elementChildren, type XmlElement } from '../../xml/xmlDom';
import type { IndexedChild } from './semanticXmlAdapter';
import { DESCRIPTOR_OBJECT_NAMES } from './semanticXmlPolicy';

const FILE_BACKED_KINDS = new Set(['Form', 'Template', 'Command']);

/**
 * For manually paired CF objects, resolves unmatched ChildObjects children
 * (Attribute, Dimension, Resource, TabularSection, etc.) by unique
 * (localName, normalized Properties.Name) so properties diff & merge while
 * preserving the target child's UUID.
 */
export function buildCustomChildMatchMap(
  leftOrdered: readonly IndexedChild[],
  rightOrdered: readonly IndexedChild[],
  leftMap: ReadonlyMap<string, IndexedChild>,
  rightMap: ReadonlyMap<string, IndexedChild>,
): {
  leftForRight: Map<string, IndexedChild>;
  matchedLeftKeys: Set<string>;
} {
  const unmatchedLeft = leftOrdered.filter((item) => !rightMap.has(item.key));
  const unmatchedRight = rightOrdered.filter((item) => !leftMap.has(item.key));
  const leftGroups = groupByTypeAndName(unmatchedLeft);
  const rightGroups = groupByTypeAndName(unmatchedRight);
  const leftForRight = new Map<string, IndexedChild>();
  const matchedLeftKeys = new Set<string>();

  for (const [groupKey, rightItems] of rightGroups) {
    const leftItems = leftGroups.get(groupKey);
    if (rightItems.length !== 1 || leftItems?.length !== 1) {
      continue;
    }
    const leftItem = leftItems[0]!;
    const rightItem = rightItems[0]!;
    leftForRight.set(rightItem.key, leftItem);
    matchedLeftKeys.add(leftItem.key);
  }

  return { leftForRight, matchedLeftKeys };
}

function groupByTypeAndName(items: readonly IndexedChild[]): Map<string, IndexedChild[]> {
  const result = new Map<string, IndexedChild[]>();
  for (const item of items) {
    const local = item.element.dom.localName;
    if (!DESCRIPTOR_OBJECT_NAMES.has(local) || FILE_BACKED_KINDS.has(local)) {
      continue;
    }
    const name = childPropertiesName(item.element.dom);
    if (!name) {
      continue;
    }
    const key = `${local}:${name}`;
    const list = result.get(key) ?? [];
    list.push(item);
    result.set(key, list);
  }
  return result;
}

function childPropertiesName(element: XmlElement): string | undefined {
  const props = elementChildren(element).find((child) => child.localName === 'Properties');
  const nameEl = props && elementChildren(props).find((child) => child.localName === 'Name');
  const raw = nameEl ? textContent(nameEl).trim() : '';
  return raw ? raw.normalize('NFC') : undefined;
}
