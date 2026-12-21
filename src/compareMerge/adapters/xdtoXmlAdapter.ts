import * as path from 'path';

import { XDTO_PROPERTY_FIELD_LABELS } from '../../xdtoPackageCompare/xdtoPackageCompareModel';
import type { AdapterCompareInput, AdapterCompareResult, MergeAdapter } from './mergeAdapter';
import type { XmlElementKindInput } from './semanticXml/semanticXmlAdapter';
import { buildXmlAdapterResult } from './semanticXml/semanticXmlAdapter';
import { namespaceUriForName } from './semanticXml/semanticXmlIdentity';
import { XDTO_NAMESPACE } from './semanticXml/semanticXmlXdto';

const XDTO_STRUCTURES = new Set([
  'package', 'import', 'objectType', 'valueType', 'property', 'typeDef', 'enumeration', 'pattern',
]);

const XDTO_ATTRIBUTE_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(XDTO_PROPERTY_FIELD_LABELS.map(([key, label]) => [key === 'defaultValue' ? 'default' : key, label])),
  targetNamespace: 'Пространство имен',
  elementFormQualified: 'Квалификация элементов',
  attributeFormQualified: 'Квалификация атрибутов',
  base: 'Базовый тип',
  variety: 'Вариант',
  open: 'Открытый',
  sequenced: 'Последовательный',
  ordered: 'Упорядоченный',
  abstract: 'Абстрактный',
  mixed: 'Смешанный',
  length: 'Длина',
  minLength: 'Минимальная длина',
  maxLength: 'Максимальная длина',
  totalDigits: 'Всего цифр',
  fractionDigits: 'Цифр после запятой',
  minInclusive: 'Минимум (включительно)',
  maxInclusive: 'Максимум (включительно)',
  minExclusive: 'Минимум (строго)',
  maxExclusive: 'Максимум (строго)',
  whiteSpace: 'Пробельные символы',
  itemType: 'Тип элемента',
  memberTypes: 'Типы объединения',
  namespace: 'Пространство имен импорта',
  schemaLocation: 'Расположение схемы',
};

const XDTO_ELEMENT_LABELS: Readonly<Record<string, string>> = {
  objectType: 'Тип объекта',
  valueType: 'Тип значения',
  property: 'Свойство',
  import: 'Импорт',
  typeDef: 'Вложенный тип',
  enumeration: 'Перечисление',
  pattern: 'Шаблон',
};

export const xdtoXmlAdapter: MergeAdapter = {
  kind: 'xdtoXml',
  async compare(input: AdapterCompareInput): Promise<AdapterCompareResult> {
    const container = input.match.left?.containerPath ?? input.match.right?.containerPath ?? '';
    const defaultPath = path.join(container, 'Ext', 'Package.bin');
    return buildXmlAdapterResult(input, {
      adapterKind: 'xdtoXml',
      rootLabel: 'XDTO-пакет',
      rootKind: 'xdtoXml',
      nodeIdPrefix: 'xdtoXml',
      targetFilePath: input.artifactPaths?.left ?? defaultPath,
      sourceFilePath: input.artifactPaths?.right ?? (input.match.right ? path.join(input.match.right.containerPath, 'Ext', 'Package.bin') : undefined),
      semanticKind: 'xdtoXml',
      elementKind: ({ element }) => {
        const name = localName(element.name);
        if (name === 'objectType') { return 'xdtoObjectType'; }
        if (name === 'valueType') { return 'xdtoValueType'; }
        if (name === 'property') { return 'xdtoProperty'; }
        if (name === 'import') { return 'xdtoImport'; }
        if (name === 'typeDef') { return 'xdtoTypeDef'; }
        return 'xmlElement';
      },
      elementLabel: formatXdtoLabel,
      knownComplexElement: ({ element }) => namespaceUriForName(element.dom) === XDTO_NAMESPACE && XDTO_STRUCTURES.has(localName(element.name)),
    });
  },
};

function formatXdtoLabel({ element }: XmlElementKindInput): string | undefined {
  if (element.name.startsWith('@')) {
    const attrName = element.name.slice(1);
    return XDTO_ATTRIBUTE_LABELS[localName(attrName)] ?? attrName;
  }
  const name = localName(element.name);
  const typeLabel = XDTO_ELEMENT_LABELS[name];
  if (!typeLabel) { return undefined; }
  const identity = element.attributes.name
    ?? element.attributes.ref
    ?? element.attributes.namespace
    ?? element.attributes.schemaLocation
    ?? (element.text?.trim() || undefined);
  return identity ? `${typeLabel}: ${identity}` : typeLabel;
}

function localName(name: string): string {
  return name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
}
