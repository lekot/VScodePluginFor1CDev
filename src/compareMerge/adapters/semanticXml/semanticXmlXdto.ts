import { parseXdtoPackage } from '../../../parsers/xdtoPackageParser';
import { buildXmlAddress, elementChildren, type XmlElement } from '../../xml/xmlDom';
import { namespaceUriForName, unboundQNamePrefix } from './semanticXmlIdentity';
import type { SemanticXmlDiagnostic } from './semanticXmlValidator';

export const XDTO_NAMESPACE = 'http://v8.1c.ru/8.1/xdto'; // NOSONAR: fixed 1C XML namespace; no network request is made.
const XML_SCHEMA_INSTANCE_NAMESPACE = 'http://www.w3.org/2001/XMLSchema-instance';
const SINGLE_QNAME_ATTRIBUTES = new Set(['type', 'base', 'ref', 'itemType']);

/** Validates XDTO package structure, required identities, and QName bindings. */
export function xdtoDiagnostics(root: XmlElement, source: string): SemanticXmlDiagnostic[] {
  const diagnostics: SemanticXmlDiagnostic[] = [];
  const normalizedSource = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const parsed = parseXdtoPackage(normalizedSource);
  for (const item of parsed.diagnostics) {
    if (item.severity === 'error') {
      diagnostics.push(diagnostic('XML_XDTO_PARSE_FAILED', item.message, root));
    }
  }

  walk(root, (element, parent) => {
    const elementNs = namespaceUriForName(element);
    if (elementNs === XDTO_NAMESPACE && parent && namespaceUriForName(parent) === XDTO_NAMESPACE) {
      if ((element.localName === 'objectType' || element.localName === 'valueType') && parent.localName === 'package') {
        if (!attrValue(element, 'name')) {
          diagnostics.push(diagnostic('XML_XDTO_IDENTITY_MISSING', `У элемента ${element.localName} отсутствует обязательный атрибут name.`, element));
        }
      } else if (element.localName === 'import' && parent.localName === 'package') {
        if (!attrValue(element, 'namespace') && !attrValue(element, 'schemaLocation')) {
          diagnostics.push(diagnostic('XML_XDTO_IDENTITY_MISSING', 'У директивы import отсутствует namespace или schemaLocation.', element));
        }
      } else if (element.localName === 'property' && (parent.localName === 'package' || parent.localName === 'objectType' || parent.localName === 'typeDef')) {
        if (!attrValue(element, 'name') && !attrValue(element, 'ref')) {
          diagnostics.push(diagnostic('XML_XDTO_IDENTITY_MISSING', 'У элемента property отсутствует обязательный атрибут name или ref.', element));
        }
      }
    }

    for (const attribute of element.attributes) {
      const value = attribute.value.trim();
      if (!value) {
        continue;
      }
      const attrNs = namespaceUriForName(element, attribute.name, true);
      if (SINGLE_QNAME_ATTRIBUTES.has(attribute.localName) && attrNs === '') {
        checkQName(value, attribute.name, element, diagnostics);
      } else if (attribute.localName === 'memberTypes' && attrNs === '') {
        for (const token of value.split(/\s+/u).filter(Boolean)) {
          checkQName(token, attribute.name, element, diagnostics);
        }
      } else if (attribute.localName === 'type' && attrNs === XML_SCHEMA_INSTANCE_NAMESPACE) {
        checkQName(value, attribute.name, element, diagnostics);
      }
    }
  });

  return diagnostics;
}

function checkQName(value: string, attributeName: string, element: XmlElement, diagnostics: SemanticXmlDiagnostic[]): void {
  // 1C writes Clark-notation expanded names (e.g. "{http://...}TypeName") inside memberTypes.
  if (/^\{[^}]+\}.+$/u.test(value)) {
    return;
  }
  const prefix = unboundQNamePrefix(value, element);
  if (prefix) {
    diagnostics.push(diagnostic(
      'XML_XDTO_UNBOUND_QNAME_PREFIX',
      `Префикс QName «${prefix}» в атрибуте ${attributeName}="${value}" не объявлен.`,
      element,
    ));
  }
}

function attrValue(element: XmlElement, localName: string): string | undefined {
  const value = element.attributes.find((attribute) => attribute.localName === localName)?.value.trim();
  return value || undefined;
}

function walk(element: XmlElement, visitor: (element: XmlElement, parent?: XmlElement) => void, parent?: XmlElement): void {
  visitor(element, parent);
  for (const child of elementChildren(element)) {
    walk(child, visitor, element);
  }
}

function diagnostic(code: string, message: string, element: XmlElement): SemanticXmlDiagnostic {
  return {
    code,
    message,
    pointer: buildXmlAddress('xdto.xml', element).pointer,
    blocking: true,
  };
}
