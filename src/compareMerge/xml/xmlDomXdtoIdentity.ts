import type { XmlElement } from './xmlDom';

export const XDTO_XML_NAMESPACE = 'http://v8.1c.ru/8.1/xdto'; // NOSONAR: fixed 1C XML namespace; no network request is made.

export function structuredXdtoXmlIdentity(
  element: XmlElement,
  parent: XmlElement,
  helpers: {
    readonly elementNamespace: (node: XmlElement) => string | undefined;
    readonly expandQName: (node: XmlElement, value: string) => string;
    readonly normalizeValue: (value: string) => string;
  },
): string | undefined {
  const name = element.localName;
  const parentName = parent.localName;
  if (name === 'import' && parentName === 'package') {
    const ns = element.attributes.find((attribute) => attribute.localName === 'namespace')?.value.trim() ?? '';
    const loc = element.attributes.find((attribute) => attribute.localName === 'schemaLocation')?.value.trim() ?? '';
    if (ns || loc) {
      return `xdto-import=${helpers.normalizeValue(ns)}|${helpers.normalizeValue(loc)}`;
    }
    return undefined;
  }
  if ((name === 'objectType' || name === 'valueType') && parentName === 'package') {
    const attrName = element.attributes.find((attribute) => attribute.localName === 'name')?.value.trim();
    return attrName ? `xdto-${name}=${helpers.normalizeValue(attrName)}` : undefined;
  }
  if (name === 'property' && (parentName === 'package' || parentName === 'objectType' || parentName === 'typeDef')) {
    const attrName = element.attributes.find((attribute) => attribute.localName === 'name')?.value.trim();
    if (attrName) {
      return `xdto-property=name:${helpers.normalizeValue(attrName)}`;
    }
    const attrRef = element.attributes.find((attribute) => attribute.localName === 'ref')?.value.trim();
    return attrRef ? `xdto-property=ref:${helpers.normalizeValue(helpers.expandQName(element, attrRef))}` : undefined;
  }
  if (name === 'typeDef' && parentName === 'property') {
    return 'xdto-typeDef=1';
  }
  if ((name === 'enumeration' || name === 'pattern') && (parentName === 'valueType' || parentName === 'typeDef')) {
    const text = directText(element).trim().normalize('NFC');
    if (!text) {
      return undefined;
    }
    const matches = parent.children.filter((sibling): sibling is XmlElement =>
      sibling.kind === 'element'
      && sibling.localName === name
      && helpers.elementNamespace(sibling) === XDTO_XML_NAMESPACE
      && directText(sibling).trim().normalize('NFC') === text,
    );
    return matches.length === 1 ? `xdto-${name}=${text}` : undefined;
  }
  return undefined;
}

function directText(element: XmlElement): string {
  return element.children
    .map((child) => child.kind === 'text' || child.kind === 'cdata' ? child.text : '')
    .join('');
}
