import * as path from 'path';

import type { MergeFileWitness } from '../merge/mergePreview';
import { captureMergePath } from '../merge/mergeSnapshot';
import { requiredLinkedDesignerBodyPath } from '../linkedDesignerPackageRules';
import { elementChildren, parseXmlDocument, textContent } from '../xml/xmlDom';
import { namespaceUriForName } from '../adapters/semanticXml/semanticXmlIdentity';
import type { ExtensionCapturedFile, ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';

const MDCLASSES_NAMESPACE = 'http://v8.1c.ru/8.3/MDClasses'; // NOSONAR: fixed 1C XML namespace; HTTPS names a different namespace.
const LOGFORM_NAMESPACE = 'http://v8.1c.ru/8.3/xcf/logform'; // NOSONAR: fixed 1C XML namespace; no network request is made.
const UUID_PATTERN = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;

export interface CapturedOwnFormIdentity {
  readonly ownership: 'own';
  readonly type: 'Form';
  readonly name: string;
  readonly uuid: string;
}

export interface CapturedOwnForm {
  readonly name: string;
  readonly descriptorRelativePath: string;
  readonly bodyRelativePath: string;
  readonly descriptor: Buffer;
  readonly body: Buffer;
  readonly identity: CapturedOwnFormIdentity;
  readonly descriptorWitness: MergeFileWitness;
  readonly bodyWitness: MergeFileWitness;
  readonly ownerWitness: MergeFileWitness;
}

export interface OwnFormOwnerContext {
  readonly root: ExtensionMetadataIndex;
  readonly owner: ExtensionIndexedObject;
  readonly descriptor: Buffer;
  readonly ownerWitness: MergeFileWitness;
  readonly registrations: ReadonlyMap<string, string>;
  readonly sidecarFilesByPath: ReadonlyMap<string, readonly ExtensionCapturedFile[]>;
}

type OwnFormCaptureFailure = { readonly ok: false; readonly relativePath: string; readonly reason: string };
export type OwnFormOwnerCaptureResult = { readonly ok: true; readonly context: OwnFormOwnerContext } | OwnFormCaptureFailure;
export type OwnFormCaptureResult = { readonly ok: true; readonly value: CapturedOwnForm } | OwnFormCaptureFailure;

/** Captures the physical owner once for this preparation and preserves sidecar multiplicity. */
export async function captureOwnFormOwner(root: ExtensionMetadataIndex, owner: ExtensionIndexedObject): Promise<OwnFormOwnerCaptureResult> {
  if (!owner.descriptorRelativePath || !owner.descriptorHash || !owner.descriptorContent || !owner.sidecarRelativePath) {
    return { ok: false, relativePath: owner.descriptorRelativePath ?? '', reason: `Для ${owner.qualifiedName} отсутствует owner descriptor или sidecar.` };
  }
  const capture = await captureIndexedFile(root, owner.descriptorRelativePath, owner.descriptorHash);
  if (!capture.ok) { return { ok: false, relativePath: owner.descriptorRelativePath, reason: capture.reason }; }
  const registrations = readFormRegistrationsFromBytes(capture.content, owner);
  if (registrations.error) { return { ok: false, relativePath: owner.descriptorRelativePath, reason: registrations.error }; }
  const sidecarFilesByPath = new Map<string, ExtensionCapturedFile[]>();
  for (const file of owner.sidecarFiles) {
    const key = normalizeOwnFormPath(file.relativePath);
    const files = sidecarFilesByPath.get(key);
    if (files) { files.push(file); } else { sidecarFilesByPath.set(key, [file]); }
  }
  return { ok: true, context: {
    root, owner, descriptor: capture.content, ownerWitness: capture.witness,
    registrations: new Map(registrations.names.map((name) => [normalizeOwnFormName(name), name])),
    sidecarFilesByPath,
  } };
}

/** Captures a single strictly registered own Form using the already captured owner. */
export async function captureOwnFormFromOwner(context: OwnFormOwnerContext, name: string): Promise<OwnFormCaptureResult> {
  const { root, owner } = context;
  const relativePath = nestedFormDescriptorPath(owner, name);
  if (!context.registrations.has(normalizeOwnFormName(name))) {
    return { ok: false, relativePath: owner.descriptorRelativePath!, reason: `Form ${name} не имеет единственной exact регистрации у owner.` };
  }
  const descriptorFiles = context.sidecarFilesByPath.get(normalizeOwnFormPath(relativePath)) ?? [];
  if (descriptorFiles.length !== 1) {
    return { ok: false, relativePath, reason: `Registered Form ${name} не имеет единственного nested descriptor.` };
  }
  const descriptorCapture = await captureIndexedFile(root, relativePath, descriptorFiles[0]!.hash);
  if (!descriptorCapture.ok) { return { ok: false, relativePath, reason: descriptorCapture.reason }; }
  const identity = parseOwnFormDescriptor(descriptorCapture.content, name, root.formatVersion ?? '');
  if (!identity) { return { ok: false, relativePath, reason: `Nested descriptor ${relativePath} не является exact own Form identity/version.` }; }
  const bodyRelativePath = requiredLinkedDesignerBodyPath('Form', relativePath, descriptorCapture.content);
  if (!bodyRelativePath) { return { ok: false, relativePath, reason: `Невозможно вывести Form.xml для ${relativePath}.` }; }
  const bodyFiles = context.sidecarFilesByPath.get(normalizeOwnFormPath(bodyRelativePath)) ?? [];
  if (bodyFiles.length !== 1) { return { ok: false, relativePath: bodyRelativePath, reason: `Form ${name} не имеет единственного физического Form.xml.` }; }
  const bodyCapture = await captureIndexedFile(root, bodyRelativePath, bodyFiles[0]!.hash);
  if (!bodyCapture.ok) { return { ok: false, relativePath: bodyRelativePath, reason: bodyCapture.reason }; }
  if (!validStandaloneFormBody(bodyCapture.content, root.formatVersion ?? '')) {
    return { ok: false, relativePath: bodyRelativePath, reason: `Form.xml ${bodyRelativePath} имеет неверную namespace/version или содержит BaseForm.` };
  }
  return { ok: true, value: {
    name, descriptorRelativePath: relativePath, bodyRelativePath,
    descriptor: descriptorCapture.content, body: bodyCapture.content, identity,
    descriptorWitness: descriptorCapture.witness, bodyWitness: bodyCapture.witness, ownerWitness: context.ownerWitness,
  } };
}

export function nestedFormDescriptorPath(owner: ExtensionIndexedObject, name: string): string {
  const sidecar = owner.sidecarRelativePath?.replace(/\\/gu, '/').replace(/\/$/u, '');
  return sidecar ? `${sidecar}/Forms/${name}.xml` : `${owner.descriptorRelativePath ?? ''}#Forms/${name}.xml`;
}

export function normalizeOwnFormName(value: string): string { return value.trim().normalize('NFC').toLocaleLowerCase('en-US'); }
export function normalizeOwnFormPath(value: string): string {
  const normalized = value.replace(/\\/gu, '/').normalize('NFC');
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
}

interface FormRegistrationSet {
  readonly names: readonly string[];
  readonly error?: string;
}

async function captureIndexedFile(
  root: ExtensionMetadataIndex,
  relativePath: string,
  expectedHash: string,
): Promise<{ readonly ok: true; readonly content: Buffer; readonly witness: MergeFileWitness } | { readonly ok: false; readonly reason: string }> {
  try {
    const snapshot = await captureMergePath(path.join(root.canonicalRootPath ?? root.rootPath, relativePath), { retainContent: true });
    if (snapshot.state !== 'file' || snapshot.contentBase64 === undefined || normalizeHash(snapshot.hash) !== normalizeHash(expectedHash)) {
      return { ok: false, reason: `Физический файл ${relativePath} отсутствует или изменился после индексации.` };
    }
    const content = Buffer.from(snapshot.contentBase64, 'base64');
    return { ok: true, content, witness: { sourceId: root.sourceId, relativePath, expectedHash: normalizeHash(snapshot.hash), kind: 'file' } };
  } catch (error) {
    return { ok: false, reason: `Не удалось захватить ${relativePath}: ${errorMessage(error)}` };
  }
}

export function readFormRegistrations(owner: ExtensionIndexedObject): FormRegistrationSet {
  if (!owner.descriptorContent) { return { names: [], error: `Descriptor ${owner.descriptorRelativePath ?? owner.qualifiedName} недоступен.` }; }
  return readFormRegistrationsFromBytes(owner.descriptorContent, owner);
}

function readFormRegistrationsFromBytes(content: Buffer, owner: ExtensionIndexedObject): FormRegistrationSet {
  try {
    const descriptors = registeredFormsFromOwner(content, owner);
    return descriptors;
  } catch (error) {
    return { names: [], error: `Не удалось разобрать Form registration у ${owner.qualifiedName}: ${errorMessage(error)}` };
  }
}

function registeredFormsFromOwner(content: Buffer, owner: ExtensionIndexedObject): FormRegistrationSet {
  const root = parseXmlDocument(content.toString('utf8')).root;
  if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MDCLASSES_NAMESPACE) {
    return { names: [], error: 'Owner descriptor должен иметь MDClasses/MetaDataObject root.' };
  }
  const ownerObjects = elementChildren(root).filter((item) => namespaceUriForName(item) === MDCLASSES_NAMESPACE);
  if (ownerObjects.length !== 1) { return { names: [], error: 'Owner descriptor должен содержать ровно один MDClasses root object.' }; }
  const expectedType = owner.descriptorRootTag ?? owner.metadataType;
  const properties = elementChildren(ownerObjects[0]!).filter((item) => item.localName === 'Properties'
    && namespaceUriForName(item) === MDCLASSES_NAMESPACE);
  const namesInProperties = properties.length === 1
    ? elementChildren(properties[0]!).filter((item) => item.localName === 'Name' && namespaceUriForName(item) === MDCLASSES_NAMESPACE)
    : [];
  if (ownerObjects[0]!.localName !== expectedType || properties.length !== 1 || namesInProperties.length !== 1
    || textContent(namesInProperties[0]!).trim().normalize('NFC') !== owner.name.trim().normalize('NFC')
    || Boolean(owner.identity?.uuid && (attribute(ownerObjects[0]!, 'uuid') ?? '').toLowerCase() !== owner.identity.uuid.toLowerCase())) {
    return { names: [], error: 'Captured owner descriptor не совпадает с exact indexed root identity.' };
  }
  const containers = elementChildren(ownerObjects[0]!).filter((item) => item.localName === 'ChildObjects');
  if (containers.length > 1 || containers.some((item) => namespaceUriForName(item) !== MDCLASSES_NAMESPACE)) {
    return { names: [], error: 'Owner descriptor имеет неоднозначный MDClasses/ChildObjects.' };
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const child of containers[0] ? elementChildren(containers[0]) : []) {
    if (child.localName !== 'Form' || namespaceUriForName(child) !== MDCLASSES_NAMESPACE) { continue; }
    const name = textContent(child).trim();
    const key = normalizeOwnFormName(name);
    if (!name || /[\\/\0]/u.test(name) || name === '.' || name === '..' || elementChildren(child).length > 0 || seen.has(key)) {
      return { names: [], error: `Form registration ${name || '(empty)'} пустая, повторная или неоднозначная.` };
    }
    seen.add(key);
    names.push(name);
  }
  const metadataType = owner.descriptorRootTag ?? owner.metadataType;
  if (owner.metadataType !== metadataType) { return { names: [], error: 'Owner descriptor root type не совпадает с metadata index.' }; }
  return { names };
}

function parseOwnFormDescriptor(content: Buffer, name: string, formatVersion: string): CapturedOwnFormIdentity | undefined {
  try {
    const root = parseXmlDocument(content.toString('utf8')).root;
    if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MDCLASSES_NAMESPACE
      || attribute(root, 'version') !== formatVersion) { return undefined; }
    const roots = elementChildren(root);
    if (roots.length !== 1 || roots[0]!.localName !== 'Form' || namespaceUriForName(roots[0]!) !== MDCLASSES_NAMESPACE) { return undefined; }
    const form = roots[0]!;
    const uuid = attribute(form, 'uuid')?.trim() ?? '';
    if (!UUID_PATTERN.test(uuid) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(uuid)) { return undefined; }
    const properties = elementChildren(form).filter((item) => item.localName === 'Properties' && namespaceUriForName(item) === MDCLASSES_NAMESPACE);
    if (properties.length !== 1) { return undefined; }
    const propertyChildren = elementChildren(properties[0]!);
    const names = propertyChildren.filter((item) => item.localName === 'Name' && namespaceUriForName(item) === MDCLASSES_NAMESPACE);
    if (names.length !== 1 || textContent(names[0]!).trim().normalize('NFC') !== name.trim().normalize('NFC')) { return undefined; }
    if (propertyChildren.some((item) => item.localName === 'ObjectBelonging' || item.localName === 'ExtendedConfigurationObject')) { return undefined; }
    return { ownership: 'own', type: 'Form', name: textContent(names[0]!).trim(), uuid: uuid.toLowerCase() };
  } catch {
    return undefined;
  }
}

function validStandaloneFormBody(content: Buffer, formatVersion: string): boolean {
  try {
    const root = parseXmlDocument(content.toString('utf8')).root;
    if (root.localName !== 'Form' || namespaceUriForName(root) !== LOGFORM_NAMESPACE || attribute(root, 'version') !== formatVersion) { return false; }
    return !containsNamedElement(root, 'BaseForm');
  } catch {
    return false;
  }
}

function containsNamedElement(element: ReturnType<typeof parseXmlDocument>['root'], localName: string): boolean {
  if (element.localName === localName) { return true; }
  return elementChildren(element).some((child) => containsNamedElement(child, localName));
}

function attribute(element: ReturnType<typeof parseXmlDocument>['root'], name: string): string | undefined {
  return element.attributes.find((item) => item.name === name)?.value;
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function normalizeHash(value: string): string { return value.replace(/^sha256:/iu, '').toLowerCase(); }
