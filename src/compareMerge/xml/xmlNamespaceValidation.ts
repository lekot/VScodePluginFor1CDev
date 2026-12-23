import type { XmlElement } from './xmlDom';

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

/** Validates XML namespace declarations, prefix bindings, and expanded attribute uniqueness. */
export function validateNamespaceBindings(element: XmlElement, inherited: Map<string, string>): void {
  let namespaces = inherited;
  let copied = false;
  let nonDeclarationCount = 0;

  for (const attribute of element.attributes) {
    if (attribute.name === 'xmlns') {
      validateNamespaceUri(attribute.value, '');
      if (!copied) {
        namespaces = new Map(inherited);
        copied = true;
      }
      namespaces.set('', attribute.value);
      continue;
    }
    if (!attribute.name.startsWith('xmlns:')) {
      nonDeclarationCount += 1;
      continue;
    }

    const prefix = attribute.name.slice('xmlns:'.length);
    if (!prefix || prefix === 'xmlns') {
      throw new Error(`Invalid XML namespace prefix declaration: ${attribute.name}`);
    }
    if (prefix === 'xml') {
      if (attribute.value !== XML_NAMESPACE) {
        throw new Error('Invalid XML namespace prefix binding for xml');
      }
    } else {
      if (!attribute.value) {
        throw new Error(`Invalid XML namespace prefix binding for ${prefix}`);
      }
      validateNamespaceUri(attribute.value, prefix);
    }
    if (!copied) {
      namespaces = new Map(inherited);
      copied = true;
    }
    namespaces.set(prefix, attribute.value);
  }

  const elementName = splitQualifiedName(element.name);
  if (elementName.prefix && !namespaces.get(elementName.prefix)) {
    throw new Error(`Unbound XML namespace prefix: ${elementName.prefix}`);
  }

  if (nonDeclarationCount === 1) {
    for (const attribute of element.attributes) {
      if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) {
        continue;
      }
      const attributeName = splitQualifiedName(attribute.name);
      if (attributeName.prefix && !namespaces.get(attributeName.prefix)) {
        throw new Error(`Unbound XML namespace prefix: ${attributeName.prefix}`);
      }
      break;
    }
  } else if (nonDeclarationCount >= 2) {
    let firstExpanded: string | undefined;
    let expandedAttributes: Set<string> | undefined;
    for (const attribute of element.attributes) {
      if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) {
        continue;
      }
      const attributeName = splitQualifiedName(attribute.name);
      const namespaceUri = attributeName.prefix ? namespaces.get(attributeName.prefix) : '';
      if (attributeName.prefix && !namespaceUri) {
        throw new Error(`Unbound XML namespace prefix: ${attributeName.prefix}`);
      }
      const expandedName = `${namespaceUri ?? ''}\0${attributeName.localName}`;
      if (firstExpanded === undefined) {
        firstExpanded = expandedName;
        continue;
      }
      if (!expandedAttributes) {
        if (expandedName === firstExpanded) {
          throw new Error(`Duplicate XML attribute by namespace: ${attribute.name}`);
        }
        expandedAttributes = new Set([firstExpanded, expandedName]);
        continue;
      }
      if (expandedAttributes.has(expandedName)) {
        throw new Error(`Duplicate XML attribute by namespace: ${attribute.name}`);
      }
      expandedAttributes.add(expandedName);
    }
  }

  for (const child of element.children) {
    if (child.kind === 'element') {
      validateNamespaceBindings(child, namespaces);
    }
  }
}

function validateNamespaceUri(value: string, prefix: string): void {
  if (value === XMLNS_NAMESPACE || (prefix !== 'xml' && value === XML_NAMESPACE)) {
    throw new Error(`Invalid XML namespace URI for prefix ${prefix || '(default)'}`);
  }
}

function splitQualifiedName(name: string): { prefix?: string; localName: string } {
  const firstColon = name.indexOf(':');
  if (firstColon < 0) {
    return { localName: name };
  }
  if (firstColon === 0 || firstColon !== name.lastIndexOf(':') || firstColon === name.length - 1) {
    throw new Error(`Invalid XML qualified name: ${name}`);
  }
  return { prefix: name.slice(0, firstColon), localName: name.slice(firstColon + 1) };
}
