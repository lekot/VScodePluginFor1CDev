import type { XmlAttribute, XmlChildNode, XmlElement } from './xmlDom';

/**
 * Checks whether two DOM subtrees serialize identically under `captureXmlSubtree`
 * without allocating cloned DOM trees or serialized XML strings.
 */
export function areXmlSubtreesEquivalent(left: XmlElement, right: XmlElement): boolean {
  if (left.name !== right.name || left.children.length !== right.children.length) {
    return false;
  }
  for (let index = 0; index < left.children.length; index += 1) {
    if (!areXmlChildrenEquivalent(left.children[index]!, right.children[index]!)) {
      return false;
    }
  }
  return areEffectiveRootAttributesEquivalent(left, right);
}

function areXmlChildrenEquivalent(left: XmlChildNode, right: XmlChildNode): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind !== 'element') {
    return left.text === (right as typeof left).text;
  }
  const rightElement = right as XmlElement;
  if (
    left.name !== rightElement.name ||
    left.attributes.length !== rightElement.attributes.length ||
    left.children.length !== rightElement.children.length
  ) {
    return false;
  }
  for (let index = 0; index < left.attributes.length; index += 1) {
    if (!areXmlAttributesEqual(left.attributes[index]!, rightElement.attributes[index]!)) {
      return false;
    }
  }
  for (let index = 0; index < left.children.length; index += 1) {
    if (!areXmlChildrenEquivalent(left.children[index]!, rightElement.children[index]!)) {
      return false;
    }
  }
  return true;
}

function areXmlAttributesEqual(left: XmlAttribute, right: XmlAttribute): boolean {
  return left.name === right.name && left.value === right.value && left.quote === right.quote;
}

function areEffectiveRootAttributesEquivalent(left: XmlElement, right: XmlElement): boolean {
  const leftEffective = collectEffectiveRootAttributes(left);
  const rightEffective = collectEffectiveRootAttributes(right);
  if (leftEffective.length !== rightEffective.length) {
    return false;
  }
  for (let index = 0; index < leftEffective.length; index += 1) {
    if (!areXmlAttributesEqual(leftEffective[index]!, rightEffective[index]!)) {
      return false;
    }
  }
  return true;
}

function collectEffectiveRootAttributes(element: XmlElement): XmlAttribute[] {
  const own = element.attributes;
  const inherited = new Map<string, XmlAttribute>();
  let current: XmlElement | undefined = element;
  while (current) {
    for (const attribute of current.attributes) {
      if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) {
        if (!inherited.has(attribute.name)) {
          inherited.set(attribute.name, attribute);
        }
      }
    }
    current = current.parent;
  }
  if (inherited.size === 0) {
    return own;
  }
  let result: XmlAttribute[] | undefined;
  for (const declaration of inherited.values()) {
    if (!own.some((attribute) => attribute.name === declaration.name)) {
      if (!result) {
        result = [...own];
      }
      result.push(declaration);
    }
  }
  return result ?? own;
}
