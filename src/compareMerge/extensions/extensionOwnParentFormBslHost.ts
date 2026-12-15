import * as path from 'path';

import type { MergeFileWitness } from '../merge/mergePreview';
import { captureMergePath } from '../merge/mergeSnapshot';
import { captureExtensionAdoptedConfigurationWitnesses } from './extensionAdoptedSemanticContext';
import type { ExtensionCapturedFile, ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow, ExtensionSemanticSelection } from './extensionTransfer';
import {
  captureOwnFormFromOwner, captureOwnFormOwner, nestedFormDescriptorPath, normalizeOwnFormName, normalizeOwnFormPath, readFormRegistrations,
  type CapturedOwnFormIdentity,
} from './extensionOwnFormCapture';

const OWN_PARENT_FORM_TYPES = new Set([
  'Catalog', 'Document', 'DataProcessor', 'Report', 'InformationRegister', 'ChartOfAccounts',
  'ChartOfCharacteristicTypes', 'ChartOfCalculationTypes', 'ExchangePlan', 'BusinessProcess', 'Task',
  'AccumulationRegister', 'AccountingRegister', 'CalculationRegister', 'DocumentJournal', 'FilterCriterion', 'Enum', 'SettingsStorage',
]);

export interface CapturedOwnParentFormSelection {
  readonly kind: 'own-parent-form';
  readonly rowId: string;
  readonly targetOwner: ExtensionIndexedObject;
  readonly sourceOwner: ExtensionIndexedObject;
  readonly targetIdentity: CapturedOwnFormIdentity;
  readonly sourceIdentity: CapturedOwnFormIdentity;
  readonly targetRelativePath: string;
  readonly sourceRelativePath: string;
  readonly targetHash: string;
  readonly sourceHash: string;
  readonly targetDescriptorFile: ExtensionCapturedFile;
  readonly sourceDescriptorFile: ExtensionCapturedFile;
  readonly targetModuleFile: ExtensionCapturedFile;
  readonly sourceModuleFile: ExtensionCapturedFile;
  readonly requiredWitnesses: readonly MergeFileWitness[];
}

export interface CapturedOwnParentFormMatch {
  readonly recipe: CapturedOwnParentFormSelection;
  readonly targetXml: Buffer;
  readonly sourceXml: Buffer;
}

export function isOwnParentFormOwnerPair(row: ExtensionTransferRow, targetRoot: ExtensionMetadataIndex, incomingRoot: ExtensionMetadataIndex): boolean {
  const target = row.target;
  const source = row.incoming;
  const left = target?.identity;
  const right = source?.identity;
  return Boolean(target && source && left && right && row.targetRoot === targetRoot && row.incomingRoot === incomingRoot
    && targetRoot.rootKind === 'cfe' && incomingRoot.rootKind === 'cfe'
    && row.action === 'full-copy' && !row.reason && target.valid && source.valid
    && target.supportedRootType && source.supportedRootType && !target.unsupportedReason && !source.unsupportedReason
    && OWN_PARENT_FORM_TYPES.has(target.metadataType)
    && target.metadataType === source.metadataType && left.type === target.metadataType && right.type === source.metadataType
    && left.ownership === 'own' && right.ownership === 'own' && left.name === target.name && right.name === source.name
    && target.qualifiedName === source.qualifiedName && row.qualifiedName === target.qualifiedName
    && left.uuid.toLowerCase() === right.uuid.toLowerCase() && validUuid(left.uuid));
}

export async function prepareExtensionOwnParentForms(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
}): Promise<{ readonly matchedForms: readonly CapturedOwnParentFormMatch[] }> {
  const { row, targetRoot, incomingRoot } = input;
  const matchedForms: CapturedOwnParentFormMatch[] = [];
  if (!isOwnParentFormOwnerPair(row, targetRoot, incomingRoot)) { return { matchedForms }; }
  const target = row.target!;
  const source = row.incoming!;
  const left = readFormRegistrations(target);
  const right = readFormRegistrations(source);
  if (left.error || right.error || !left.names.length || !right.names.length) { return { matchedForms }; }
  const sourceNames = new Map(right.names.map((name) => [normalizeOwnFormName(name), name]));
  const names = left.names.filter((name) => sourceNames.get(normalizeOwnFormName(name))?.normalize('NFC') === name.normalize('NFC'));
  if (!names.length) { return { matchedForms }; }
  const [targetContext, sourceContext, configurations] = await Promise.all([
    captureOwnFormOwner(targetRoot, target), captureOwnFormOwner(incomingRoot, source),
    captureExtensionAdoptedConfigurationWitnesses({ targetRoot, incomingRoot, baseRoots: [] }),
  ]);
  if (!targetContext.ok || !sourceContext.ok || !configurations.ok) { return { matchedForms }; }
  for (const name of names) {
    const sourceName = sourceNames.get(normalizeOwnFormName(name))!;
    const [a, b] = await Promise.all([captureOwnFormFromOwner(targetContext.context, name), captureOwnFormFromOwner(sourceContext.context, sourceName)]);
    if (!a.ok || !b.ok || a.value.identity.name.normalize('NFC') !== b.value.identity.name.normalize('NFC') || a.value.identity.uuid !== b.value.identity.uuid) { continue; }
    const targetModule = await captureModule(targetContext.context.sidecarFilesByPath, targetRoot, a.value.bodyRelativePath);
    const sourceModule = await captureModule(sourceContext.context.sidecarFilesByPath, incomingRoot, b.value.bodyRelativePath);
    if (!targetModule || !sourceModule) { continue; }
    matchedForms.push({ targetXml: a.value.body, sourceXml: b.value.body, recipe: {
      kind: 'own-parent-form', rowId: row.id, targetOwner: target, sourceOwner: source,
      targetIdentity: a.value.identity, sourceIdentity: b.value.identity,
      targetRelativePath: a.value.bodyRelativePath, sourceRelativePath: b.value.bodyRelativePath,
      targetHash: a.value.bodyWitness.expectedHash, sourceHash: b.value.bodyWitness.expectedHash,
      targetDescriptorFile: targetContext.context.sidecarFilesByPath.get(normalizeOwnFormPath(a.value.descriptorRelativePath))![0]!,
      sourceDescriptorFile: sourceContext.context.sidecarFilesByPath.get(normalizeOwnFormPath(b.value.descriptorRelativePath))![0]!,
      targetModuleFile: targetModule.file, sourceModuleFile: sourceModule.file,
      requiredWitnesses: [...configurations.witnesses, a.value.ownerWitness, b.value.ownerWitness,
        a.value.descriptorWitness, b.value.descriptorWitness, a.value.bodyWitness, b.value.bodyWitness, targetModule.witness, sourceModule.witness],
    } });
  }
  return { matchedForms };
}

async function captureModule(files: ReadonlyMap<string, readonly ExtensionCapturedFile[]>, root: ExtensionMetadataIndex, bodyPath: string): Promise<{ readonly file: ExtensionCapturedFile; readonly witness: MergeFileWitness } | undefined> {
  const relativePath = path.posix.join(path.posix.dirname(bodyPath), 'Form', 'Module.bsl');
  const matches = files.get(normalizeOwnFormPath(relativePath)) ?? [];
  if (matches.length !== 1) { return undefined; }
  try {
    const snapshot = await captureMergePath(path.join(root.canonicalRootPath ?? root.rootPath, relativePath), { retainContent: false });
    if (snapshot.state !== 'file' || normalizeHash(snapshot.hash) !== normalizeHash(matches[0]!.hash)) { return undefined; }
    return { file: matches[0]!, witness: { sourceId: root.sourceId, relativePath, expectedHash: normalizeHash(snapshot.hash), kind: 'file' } };
  } catch { return undefined; }
}

export function matchesCapturedOwnParentFormSelection(row: ExtensionTransferRow, selection: Pick<ExtensionSemanticSelection, 'rowId' | 'kind' | 'targetRelativePath' | 'sourceRelativePath' | 'targetHash' | 'sourceHash' | 'dependencyWitnesses' | 'ownParentForm'>): boolean {
  const recipe = selection.ownParentForm;
  if (!recipe || recipe.kind !== 'own-parent-form' || selection.kind !== 'formXml' || recipe.rowId !== row.id || selection.rowId !== row.id
    || recipe.targetOwner !== row.target || recipe.sourceOwner !== row.incoming
    || !isOwnParentFormOwnerPair(row, row.targetRoot, row.incomingRoot)
    || recipe.targetIdentity.ownership !== 'own' || recipe.sourceIdentity.ownership !== 'own'
    || recipe.targetIdentity.type !== 'Form' || recipe.sourceIdentity.type !== 'Form'
    || recipe.targetIdentity.name.normalize('NFC') !== recipe.sourceIdentity.name.normalize('NFC') || !validUuid(recipe.targetIdentity.uuid)
    || !recipe.targetIdentity.name || /[\\/\0]/u.test(recipe.targetIdentity.name) || ['.', '..'].includes(recipe.targetIdentity.name)
    || recipe.targetIdentity.uuid.toLowerCase() !== recipe.sourceIdentity.uuid.toLowerCase()
    || normalizeOwnFormPath(recipe.targetRelativePath) !== normalizeOwnFormPath(selection.targetRelativePath)
    || normalizeOwnFormPath(recipe.sourceRelativePath) !== normalizeOwnFormPath(selection.sourceRelativePath)
    || recipe.targetHash !== selection.targetHash || recipe.sourceHash !== selection.sourceHash || !recipe.requiredWitnesses.length) { return false; }
  const supplied = new Map((selection.dependencyWitnesses ?? []).map((w) => [witnessKey(w), normalizeHash(w.expectedHash)]));
  return recipe.requiredWitnesses.every((w) => supplied.get(witnessKey(w)) === normalizeHash(w.expectedHash))
    && matchesOwnParentWitnesses(row, recipe);
}

function matchesOwnParentWitnesses(row: ExtensionTransferRow, recipe: CapturedOwnParentFormSelection): boolean {
  const witnesses = new Map(recipe.requiredWitnesses.map((w) => [witnessKey(w), normalizeHash(w.expectedHash)]));
  const matches = (root: ExtensionMetadataIndex, relativePath: string | undefined, hash: string | undefined): boolean => {
    if (!relativePath || !hash) { return false; }
    const actual = witnesses.get(witnessKey({ sourceId: root.sourceId, relativePath, expectedHash: '', kind: 'file' }));
    return Boolean(actual && /^[\da-f]{64}$/u.test(actual) && actual === normalizeHash(hash));
  };
  for (const [root, owner, identity, bodyPath, bodyHash, descriptorFile, moduleFile] of [
    [row.targetRoot, recipe.targetOwner, recipe.targetIdentity, recipe.targetRelativePath, recipe.targetHash, recipe.targetDescriptorFile, recipe.targetModuleFile],
    [row.incomingRoot, recipe.sourceOwner, recipe.sourceIdentity, recipe.sourceRelativePath, recipe.sourceHash, recipe.sourceDescriptorFile, recipe.sourceModuleFile],
  ] as const) {
    if (!owner.sidecarRelativePath || !owner.descriptorRelativePath || !owner.descriptorHash || !root.configurationHash || !descriptorFile || !moduleFile) { return false; }
    const descriptor = nestedFormDescriptorPath(owner, identity.name);
    const body = path.posix.join(owner.sidecarRelativePath.replace(/\\/gu, '/'), 'Forms', identity.name, 'Ext', 'Form.xml');
    const module = path.posix.join(path.posix.dirname(body), 'Form', 'Module.bsl');
    if (normalizeOwnFormPath(bodyPath) !== normalizeOwnFormPath(body)
      || normalizeOwnFormPath(descriptorFile.relativePath) !== normalizeOwnFormPath(descriptor)
      || normalizeOwnFormPath(moduleFile.relativePath) !== normalizeOwnFormPath(module)
      || !matches(root, 'Configuration.xml', root.configurationHash) || !matches(root, owner.descriptorRelativePath, owner.descriptorHash)
      || !matches(root, descriptor, descriptorFile.hash) || !matches(root, bodyPath, bodyHash) || !matches(root, module, moduleFile.hash)) { return false; }
  }
  return true;
}

function witnessKey(witness: MergeFileWitness): string { return `${witness.sourceId}\0${normalizeOwnFormPath(witness.relativePath)}\0${witness.kind ?? 'file'}`; }
function validUuid(value: string): boolean { return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(value) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(value); }
function normalizeHash(value: string): string { return value.replace(/^sha256:/iu, '').toLowerCase(); }
