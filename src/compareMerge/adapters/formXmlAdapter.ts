import * as path from 'path';

import type { AdapterCompareInput, AdapterCompareResult, MergeAdapter } from './mergeAdapter';
import { buildXmlAdapterResult } from './semanticXml/semanticXmlAdapter';
import { classifyFormCommandReference, SHARED_FORM_VALUE_STRUCTURES } from './semanticXml/semanticXmlPolicy';
import { elementChildren, parseXmlDocument, textContent, type XmlElement } from '../xml/xmlDom';
import { parseXmlAddressPointer } from '../xml/xmlAddress';

const FORM_GROUPS = new Set(['Attributes', 'Commands', 'Parameters', 'ChildItems', 'Events']);
const FORM_ITEMS = new Set([
  'Item', 'Attribute', 'Command', 'Parameter', 'InputField', 'Table', 'UsualGroup', 'Button',
  'LabelField', 'Decoration', 'CheckBoxField', 'RadioButtonField', 'LabelDecoration', 'PictureField',
  'PictureDecoration', 'CalendarField', 'CommandBar', 'ButtonGroup', 'Popup',
  'Pages', 'Page', 'PageItem', 'Column', 'SearchStringAddition', 'SearchControlAddition', 'AutoCommandBar',
]);
const FORM_COMPLEX_ELEMENTS = new Set([
  'Form', 'ChildItems', 'Attributes', 'Commands', 'Parameters', 'Item', 'UsualGroup', 'Table', 'InputField',
  'Button', 'LabelField', 'Decoration', 'CheckBoxField', 'RadioButtonField', 'Pages', 'Page', 'Columns',
  'AutoCommandBar', 'CommandBar', 'ButtonGroup', 'Popup', 'PictureDecoration', 'CalendarField',
  'ContextMenu', 'ExtendedTooltip', 'Properties', 'Events', 'Attribute', 'Command', 'Parameter',
  'Title', 'Presentation', 'Picture', 'Representation',
]);

export const formXmlAdapter: MergeAdapter = {
  kind: 'formXml',
  async compare(input: AdapterCompareInput): Promise<AdapterCompareResult> {
    const targetFilePath = input.artifactPaths?.left ?? formPath(input);
    const result = buildXmlAdapterResult(input, {
      adapterKind: 'formXml',
      rootLabel: 'Form XML',
      rootKind: 'formXml',
      nodeIdPrefix: 'formXml',
      targetFilePath,
      sourceFilePath: input.artifactPaths?.right ?? formSourcePath(input),
      semanticKind: 'formXml',
      elementKind: ({ element }) => {
        const name = localName(element.name);
        if (FORM_GROUPS.has(name)) {
          return 'formGroup';
        }
        if (FORM_ITEMS.has(name)) {
          return 'formItem';
        }
        return 'xmlElement';
      },
      knownComplexElement: ({ element }) => {
        const name = localName(element.name);
        return FORM_COMPLEX_ELEMENTS.has(name) || SHARED_FORM_VALUE_STRUCTURES.has(name);
      },
    });
    return markOrphanCommandButtonsReadOnly(result, input, targetFilePath);
  },
};

function markOrphanCommandButtonsReadOnly(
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
  const availableCommands = collectFormCommandNames(leftRoot);
  const availableElements = collectFormElementNames(leftRoot);
  const rightElementsByKey = indexFormElementsByIdAndName(rightRoot);
  const executableRightOnly = collectExecutableRightOnlyInfo(result.nodes, result.candidateFactories, rightElementsByKey.byId);
  for (const cmd of executableRightOnly.commands) {availableCommands.add(cmd);}
  for (const elName of executableRightOnly.elements) {availableElements.add(elName);}

  const candidateFactories = new Map(result.candidateFactories);
  let changed = false;
  const visit = (node: AdapterCompareResult['nodes'][number]): AdapterCompareResult['nodes'][number] => {
    const children = node.children.map(visit);
    if (node.status === 'rightOnly' && node.mergeable && candidateFactories.has(node.id)) {
      const rightEl = findRightFormElement(node.payloadRef, rightElementsByKey.byId);
      if (rightEl) {
        const missingCmd = findMissingCommandRef(rightEl, availableCommands, availableElements);
        if (missingCmd) {
          candidateFactories.delete(node.id);
          changed = true;
          return {
            ...node,
            mergeable: false,
            mergeState: {
              state: 'readOnly',
              reason: `Элемент ссылается на команду формы «${missingCmd}», недоступную для переноса в целевую форму.`,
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

function collectFormCommandNames(root: XmlElement): Set<string> {
  const names = new Set<string>();
  for (const child of elementChildren(root)) {
    if (child.localName !== 'Commands') {continue;}
    for (const cmd of elementChildren(child)) {
      if (cmd.localName !== 'Command') {continue;}
      const name = cmd.attributes.find((a) => a.localName === 'name')?.value?.trim();
      if (name) {names.add(normalizeFormRef(name));}
    }
  }
  return names;
}

function indexFormElementsByIdAndName(root: XmlElement): { byId: Map<string, XmlElement> } {
  const byId = new Map<string, XmlElement>();
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    const id = el.attributes.find((a) => a.localName === 'id')?.value;
    if (id !== undefined) {
      byId.set(`${el.localName}\0${id}`, el);
    }
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return { byId };
}

function collectFormElementNames(root: XmlElement): Set<string> {
  const names = new Set<string>();
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    const id = el.attributes.find((a) => a.localName === 'id')?.value;
    const name = el.attributes.find((a) => a.localName === 'name')?.value?.trim();
    if (id && name) {names.add(normalizeFormRef(name));}
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return names;
}

function collectExecutableRightOnlyInfo(
  nodes: readonly AdapterCompareResult['nodes'][number][],
  candidateFactories: AdapterCompareResult['candidateFactories'],
  byId: ReadonlyMap<string, XmlElement>,
): { commands: Set<string>; elements: Set<string> } {
  const commands = new Set<string>();
  const elements = new Set<string>();
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.status === 'rightOnly' && node.mergeable && candidateFactories.has(node.id) && node.payloadRef?.startsWith('xmlPatch:')) {
      const rightEl = findRightFormElement(node.payloadRef, byId);
      if (rightEl) {
        if (rightEl.localName === 'Command') {
          const name = rightEl.attributes.find((a) => a.localName === 'name')?.value?.trim();
          if (name) {commands.add(normalizeFormRef(name));}
        }
        const subStack: XmlElement[] = [rightEl];
        while (subStack.length > 0) {
          const sub = subStack.pop()!;
          const id = sub.attributes.find((a) => a.localName === 'id')?.value;
          const name = sub.attributes.find((a) => a.localName === 'name')?.value?.trim();
          if (id && name) {elements.add(normalizeFormRef(name));}
          for (const child of elementChildren(sub)) {subStack.push(child);}
        }
      }
    }
    for (const child of node.children) {stack.push(child);}
  }
  return { commands, elements };
}

function findRightFormElement(payloadRef: string | undefined, byId: ReadonlyMap<string, XmlElement>): XmlElement | undefined {
  if (!payloadRef?.startsWith('xmlPatch:')) {return undefined;}
  try {
    const segments = parseXmlAddressPointer(payloadRef.slice('xmlPatch:'.length));
    const last = segments[segments.length - 1];
    if (last?.selector.startsWith('id=')) {
      return byId.get(`${last.localName}\0${last.selector.slice('id='.length)}`);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function findMissingCommandRef(
  element: XmlElement,
  availableCommands: ReadonlySet<string>,
  availableElements: ReadonlySet<string>,
): string | undefined {
  const stack: XmlElement[] = [element];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.localName === 'CommandName') {
      const value = textContent(el).trim();
      const ref = classifyFormCommandReference(value);
      if (ref.kind === 'itemStandard') {
        if (!availableElements.has(normalizeFormRef(ref.itemName))) {
          return value;
        }
      } else if (ref.kind === 'local') {
        if (!availableCommands.has(normalizeFormRef(ref.commandName)) && !availableCommands.has(normalizeFormRef(value))) {
          return value;
        }
      }
    }
    for (const child of elementChildren(el)) {stack.push(child);}
  }
  return undefined;
}

function normalizeFormRef(value: string): string {
  return value.trim().normalize('NFC').toLocaleLowerCase('en-US');
}

function formPath(input: AdapterCompareInput): string {
  const leftContainer = input.match.left?.containerPath;
  const rightContainer = input.match.right?.containerPath;
  return path.join(leftContainer ?? rightContainer ?? '', 'Ext', 'Form.xml');
}

function formSourcePath(input: AdapterCompareInput): string | undefined {
  const container = input.match.right?.containerPath;
  return container ? path.join(container, 'Ext', 'Form.xml') : undefined;
}

function localName(name: string): string {
  return name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
}
