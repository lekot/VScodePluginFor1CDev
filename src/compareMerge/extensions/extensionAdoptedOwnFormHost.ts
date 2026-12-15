import * as path from 'path';

import type { MergeFileWitness } from '../merge/mergePreview';
import { MISSING_TARGET_HASH } from '../merge/mergePreview';
import { captureMergePath } from '../merge/mergeSnapshot';
import type { ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';
import type { ExtensionAdoptedRowProof } from './extensionAdoptedSemanticContext';
import type { ExtensionAdoptedUuidSnapshot } from './adoptedDesignerUuidContext';
import { proveRegisteredOwnFormDescriptorUuid } from './adoptedDesignerUuidContext';
import type { ExtensionLinkedDesignerPackage } from './extensionLinkedDesignerPackages';
import {
  captureOwnFormFromOwner, captureOwnFormOwner, nestedFormDescriptorPath, readFormRegistrations,
  normalizeOwnFormName as normalizeName, normalizeOwnFormPath as normalizePath,
  type CapturedOwnForm, type CapturedOwnFormIdentity, type OwnFormOwnerCaptureResult,
} from './extensionOwnFormCapture';

export type CapturedAdoptedOwnFormIdentity = CapturedOwnFormIdentity;

/** Host-created recipe required to admit an ordinary Form adapter selection in an adopted row. */
export interface CapturedAdoptedOwnFormSelection {
  readonly rowId: string;
  readonly targetRelativePath: string;
  readonly sourceRelativePath: string;
  readonly targetHash: string;
  readonly sourceHash: string;
  readonly targetIdentity: CapturedAdoptedOwnFormIdentity;
  readonly sourceIdentity: CapturedAdoptedOwnFormIdentity;
  readonly requiredWitnesses: readonly MergeFileWitness[];
}

export interface ExtensionAdoptedOwnFormBlocker {
  readonly name: string;
  readonly relativePath: string;
  readonly reason: string;
}

export interface ExtensionAdoptedOwnFormPackageProof {
  readonly packageId: string;
  readonly descriptorSourceRelativePath: string;
  readonly dependencyWitnesses: readonly MergeFileWitness[];
  readonly descriptorUuidWitnesses: readonly MergeFileWitness[];
}

export interface CapturedAdoptedOwnFormMatch {
  readonly recipe: CapturedAdoptedOwnFormSelection;
  readonly targetXml: Buffer;
  readonly sourceXml: Buffer;
}

export interface ExtensionAdoptedOwnFormPreparation {
  readonly ownFormRegistrations: { readonly target: readonly string[]; readonly source: readonly string[] };
  readonly packageProofs: readonly ExtensionAdoptedOwnFormPackageProof[];
  readonly matchedForms: readonly CapturedAdoptedOwnFormMatch[];
  readonly descriptorWitnesses: readonly MergeFileWitness[];
  readonly blockers: readonly ExtensionAdoptedOwnFormBlocker[];
}

export async function prepareExtensionAdoptedOwnForms(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly proof: Extract<ExtensionAdoptedRowProof, { readonly ok: true }>;
  readonly uuidSnapshot: ExtensionAdoptedUuidSnapshot;
  readonly linkedPackages: readonly ExtensionLinkedDesignerPackage[];
  readonly configurationWitnesses: readonly MergeFileWitness[];
}): Promise<ExtensionAdoptedOwnFormPreparation> {
  const targetOwner = input.row.target!;
  const sourceOwner = input.row.incoming!;
  const ownerCaptures = createOwnerCaptures();
  const targetCaptureOwner = ownerCaptures(input.targetRoot, targetOwner);
  const sourceCaptureOwner = ownerCaptures(input.incomingRoot, sourceOwner);
  const bases = [ownerCaptures(input.proof.baseRoot, input.proof.baseObject),
    ...(input.proof.otherBaseRoot && input.proof.otherBaseObject
      ? [ownerCaptures(input.proof.otherBaseRoot, input.proof.otherBaseObject)] : [])];
  const targetRegistrations = readFormRegistrations(targetOwner);
  const sourceRegistrations = readFormRegistrations(sourceOwner);
  const baseRegistrations = readFormRegistrations(input.proof.baseObject);
  const otherBaseRegistrations = input.proof.otherBaseObject ? readFormRegistrations(input.proof.otherBaseObject) : undefined;
  const blockers: ExtensionAdoptedOwnFormBlocker[] = [];
  if (targetRegistrations.error) { blockers.push(blocker('', targetOwner.descriptorRelativePath ?? '', targetRegistrations.error)); }
  if (sourceRegistrations.error) { blockers.push(blocker('', sourceOwner.descriptorRelativePath ?? '', sourceRegistrations.error)); }
  if (baseRegistrations.error) { blockers.push(blocker('', input.proof.baseObject.descriptorRelativePath ?? '', baseRegistrations.error)); }
  if (otherBaseRegistrations?.error) { blockers.push(blocker('', input.proof.otherBaseObject!.descriptorRelativePath ?? '', otherBaseRegistrations.error)); }
  if (targetRegistrations.error || sourceRegistrations.error || baseRegistrations.error || otherBaseRegistrations?.error) {
    return emptyPreparation(blockers);
  }

  const targetNames = new Map(targetRegistrations.names.map((name) => [normalizeName(name), name]));
  const sourceNames = new Map(sourceRegistrations.names.map((name) => [normalizeName(name), name]));
  const baseNames = new Set(baseRegistrations.names.map(normalizeName));
  const otherBaseNames = otherBaseRegistrations ? new Set(otherBaseRegistrations.names.map(normalizeName)) : undefined;
  const targetAllowlist: string[] = [];
  const sourceAllowlist: string[] = [];
  const packageProofs: ExtensionAdoptedOwnFormPackageProof[] = [];
  const matchedForms: CapturedAdoptedOwnFormMatch[] = [];
  const descriptorWitnesses: MergeFileWitness[] = [];
  const allNames = new Set([...targetNames.keys(), ...sourceNames.keys()]);

  for (const key of allNames) {
    const targetName = targetNames.get(key);
    const sourceName = sourceNames.get(key);
    if (baseNames.has(key) || otherBaseNames?.has(key)) {
      if (targetName && isAdoptedCfeOwner(input.targetRoot, targetOwner)) {
        const target = await captureOwnForm(targetCaptureOwner, targetName);
        if (target.ok && target.value.identity.ownership === 'own') {
          blockers.push(blocker(targetName, target.value.descriptorRelativePath,
            'Имя Form зарегистрировано в proven base; физическая own Form не может подменить унаследованную регистрацию.'));
        }
      }
      if (sourceName && isAdoptedCfeOwner(input.incomingRoot, sourceOwner)) {
        const source = await captureOwnForm(sourceCaptureOwner, sourceName);
        if (source.ok && source.value.identity.ownership === 'own') {
          blockers.push(blocker(sourceName, source.value.descriptorRelativePath,
            'Имя Form зарегистрировано в proven base; физическая own Form не может подменить унаследованную регистрацию.'));
        }
      }
      continue;
    }

    const baseAbsence = await captureBaseAbsence(bases, key, [targetName, sourceName].filter((name): name is string => Boolean(name)));
    if (!baseAbsence.ok) {
      blockers.push(blocker(targetName ?? sourceName ?? '', baseAbsence.relativePath, baseAbsence.reason));
      continue;
    }
    descriptorWitnesses.push(...baseAbsence.witnesses);

    const targetCapture = targetName ? await captureOwnForm(targetCaptureOwner, targetName) : undefined;
    const sourceCapture = sourceName ? await captureOwnForm(sourceCaptureOwner, sourceName) : undefined;
    if (targetCapture && !targetCapture.ok) {
      blockers.push(blocker(targetName!, targetCapture.relativePath, targetCapture.reason));
      continue;
    }
    if (sourceCapture && !sourceCapture.ok) {
      blockers.push(blocker(sourceName!, sourceCapture.relativePath, sourceCapture.reason));
      if (targetCapture?.ok) { targetAllowlist.push(targetCapture.value.name); }
      continue;
    }
    const targetForm = targetCapture?.ok ? targetCapture.value : undefined;
    const sourceForm = sourceCapture?.ok ? sourceCapture.value : undefined;
    if (targetForm && sourceForm) {
      if (!sameOwnFormIdentity(targetForm.identity, sourceForm.identity)) {
        blockers.push(blocker(sourceForm.name, sourceForm.descriptorRelativePath,
          'Target/source own Form имеют разные exact type, name или UUID; форма остаётся scoped read-only.'));
        continue;
      }
      targetAllowlist.push(targetForm.name);
      sourceAllowlist.push(sourceForm.name);
      const witnesses = dedupeWitnesses([
        ...input.configurationWitnesses,
        targetForm.ownerWitness,
        sourceForm.ownerWitness,
        targetForm.descriptorWitness,
        sourceForm.descriptorWitness,
        targetForm.bodyWitness,
        sourceForm.bodyWitness,
        ...baseAbsence.witnesses,
      ]);
      matchedForms.push({
        recipe: {
          rowId: input.row.id,
          targetRelativePath: targetForm.bodyRelativePath,
          sourceRelativePath: sourceForm.bodyRelativePath,
          targetHash: targetForm.bodyWitness.expectedHash,
          sourceHash: sourceForm.bodyWitness.expectedHash,
          targetIdentity: targetForm.identity,
          sourceIdentity: sourceForm.identity,
          requiredWitnesses: witnesses,
        },
        targetXml: Buffer.from(targetForm.body),
        sourceXml: Buffer.from(sourceForm.body),
      });
      descriptorWitnesses.push(targetForm.ownerWitness, sourceForm.ownerWitness, targetForm.descriptorWitness, sourceForm.descriptorWitness);
      continue;
    }
    if (targetForm) {
      targetAllowlist.push(targetForm.name);
      descriptorWitnesses.push(targetForm.ownerWitness, targetForm.descriptorWitness);
      continue;
    }
    if (!sourceForm) { continue; }

    const packageMatches = input.linkedPackages.filter((candidate) => candidate.action === 'copy'
      && candidate.kind === 'Form' && normalizeName(candidate.name) === key);
    if (packageMatches.length !== 1) {
      blockers.push(blocker(sourceForm.name, sourceForm.descriptorRelativePath,
        packageMatches.length === 0
          ? 'Новая own Form не имеет полного связанного registration/descriptor/body package; перенос доступен только для чтения.'
          : 'Новый own Form связан с неоднозначными Designer packages; перенос доступен только для чтения.'));
      continue;
    }
    const packageRecipe = packageMatches[0]!;
    const packageCapture = validateCapturedPackage(packageRecipe, sourceForm);
    if (!packageCapture.ok) {
      blockers.push(blocker(sourceForm.name, packageCapture.relativePath, packageCapture.reason));
      continue;
    }
    const uuidProof = proveRegisteredOwnFormDescriptorUuid(input.uuidSnapshot, {
      sourceId: input.incomingRoot.sourceId,
      relativePath: sourceForm.descriptorRelativePath,
      name: sourceForm.name,
      uuid: sourceForm.identity.uuid,
      descriptorContent: sourceForm.descriptor,
      formatVersion: input.incomingRoot.formatVersion ?? '',
    });
    if (!uuidProof.ok) {
      blockers.push(blocker(sourceForm.name, sourceForm.descriptorRelativePath, uuidProof.reason));
      continue;
    }
    sourceAllowlist.push(sourceForm.name);
    packageProofs.push({
      packageId: packageRecipe.packageId,
      descriptorSourceRelativePath: sourceForm.descriptorRelativePath,
      dependencyWitnesses: dedupeWitnesses([
        ...input.configurationWitnesses,
        witnessFor(input.targetRoot, targetOwner),
        witnessFor(input.incomingRoot, sourceOwner),
        ...baseAbsence.witnesses,
      ]),
      descriptorUuidWitnesses: uuidProof.witnesses,
    });
    descriptorWitnesses.push(sourceForm.ownerWitness, sourceForm.descriptorWitness, sourceForm.bodyWitness);
  }

  return {
    ownFormRegistrations: { target: uniqueNames(targetAllowlist), source: uniqueNames(sourceAllowlist) },
    packageProofs,
    matchedForms,
    descriptorWitnesses: dedupeWitnesses(descriptorWitnesses),
    blockers,
  };
}

/** Allows only the exact host-captured matched own Form body recipe for adopted rows. */
export function matchesCapturedAdoptedOwnFormSelection(
  row: ExtensionTransferRow,
  selection: {
    readonly nodeId: string;
    readonly rowId: string;
    readonly kind: string;
    readonly targetRelativePath: string;
    readonly sourceRelativePath: string;
    readonly targetHash: string;
    readonly sourceHash: string;
    readonly dependencyWitnesses?: readonly MergeFileWitness[];
    readonly adoptedOwnForm?: CapturedAdoptedOwnFormSelection;
  },
): boolean {
  const recipe = selection.adoptedOwnForm;
  if (!recipe || selection.kind !== 'formXml' || selection.rowId !== row.id || recipe.rowId !== row.id
    || !row.target || !row.incoming || recipe.targetIdentity.ownership !== 'own' || recipe.sourceIdentity.ownership !== 'own'
    || recipe.targetIdentity.type !== 'Form' || recipe.sourceIdentity.type !== 'Form'
    || !sameOwnFormIdentity(recipe.targetIdentity, recipe.sourceIdentity)
    || !samePath(recipe.targetRelativePath, selection.targetRelativePath)
    || !samePath(recipe.sourceRelativePath, selection.sourceRelativePath)
    || recipe.targetHash !== selection.targetHash || recipe.sourceHash !== selection.sourceHash
    || !recipe.requiredWitnesses.length) { return false; }
  const supplied = new Map((selection.dependencyWitnesses ?? []).map((item) => [witnessKey(item), normalizeHash(item.expectedHash)]));
  return recipe.requiredWitnesses.every((witness) => supplied.get(witnessKey(witness)) === normalizeHash(witness.expectedHash));
}

interface OwnerCapture {
  readonly root: ExtensionMetadataIndex;
  readonly owner: ExtensionIndexedObject;
  readonly getContext: () => Promise<OwnFormOwnerCaptureResult>;
}

function createOwnerCaptures(): (root: ExtensionMetadataIndex, owner: ExtensionIndexedObject) => OwnerCapture {
  const byRoot = new Map<ExtensionMetadataIndex, Map<ExtensionIndexedObject, OwnerCapture>>();
  return (root, owner) => {
    let owners = byRoot.get(root);
    if (!owners) { owners = new Map(); byRoot.set(root, owners); }
    let capture = owners.get(owner);
    if (!capture) {
      let pending: Promise<OwnFormOwnerCaptureResult> | undefined;
      capture = { root, owner, getContext: () => pending ??= captureOwnFormOwner(root, owner) };
      owners.set(owner, capture);
    }
    return capture;
  };
}

async function captureOwnForm(capture: OwnerCapture, name: string): ReturnType<typeof captureOwnFormFromOwner> {
  const result = await capture.getContext();
  if (!result.ok) { return { ...result, relativePath: result.relativePath || nestedFormDescriptorPath(capture.owner, name) }; }
  return captureOwnFormFromOwner(result.context, name);
}

async function captureBaseAbsence(
  bases: readonly OwnerCapture[],
  normalizedName: string,
  displayNames: readonly string[],
): Promise<{ readonly ok: true; readonly witnesses: readonly MergeFileWitness[] } | { readonly ok: false; readonly relativePath: string; readonly reason: string }> {
  const witnesses: MergeFileWitness[] = [];
  for (const { root, owner, getContext } of bases) {
    if (!owner.descriptorRelativePath || !owner.descriptorHash || !owner.descriptorContent || !owner.sidecarRelativePath) {
      return { ok: false, relativePath: owner.descriptorRelativePath ?? '', reason: `Captured CF base owner не имеет descriptor для проверки отсутствия Form ${displayNames.join('/')}.` };
    }
    const ownerCapture = await getContext();
    if (!ownerCapture.ok) { return ownerCapture; }
    if (ownerCapture.context.registrations.has(normalizedName)) {
      return { ok: false, relativePath: owner.descriptorRelativePath, reason: `Form ${displayNames.join('/')} зарегистрирована в captured CF base.` };
    }
    for (const displayName of [...new Set(displayNames)]) {
      const descriptorRelativePath = nestedFormDescriptorPath(owner, displayName);
      const snapshot = await captureMergePath(path.join(root.canonicalRootPath ?? root.rootPath, descriptorRelativePath), { retainContent: false }).catch(() => undefined);
      if (!snapshot || snapshot.state !== 'missing') {
        return { ok: false, relativePath: descriptorRelativePath, reason: `В captured CF base существует nested descriptor ${descriptorRelativePath} без registration; own Form package неоднозначен.` };
      }
      witnesses.push({ sourceId: root.sourceId, relativePath: descriptorRelativePath, expectedHash: MISSING_TARGET_HASH, kind: 'file' });
    }
    witnesses.push(ownerCapture.context.ownerWitness);
  }
  return { ok: true, witnesses: dedupeWitnesses(witnesses) };
}

function validateCapturedPackage(
  recipe: ExtensionLinkedDesignerPackage,
  source: CapturedOwnForm,
): { readonly ok: true } | { readonly ok: false; readonly relativePath: string; readonly reason: string } {
  const descriptor = recipe.members.filter((member) => samePath(member.sourceRelativePath ?? '', source.descriptorRelativePath));
  const body = recipe.members.filter((member) => samePath(member.sourceRelativePath ?? '', source.bodyRelativePath));
  if (descriptor.length !== 1 || body.length !== 1
    || !descriptor[0]!.content || !body[0]!.content
    || normalizeHash(descriptor[0]!.sourceHash ?? '') !== normalizeHash(source.descriptorWitness.expectedHash)
    || normalizeHash(body[0]!.sourceHash ?? '') !== normalizeHash(source.bodyWitness.expectedHash)
    || !descriptor[0]!.content.equals(source.descriptor)
    || !body[0]!.content.equals(source.body)) {
    return { ok: false, relativePath: source.descriptorRelativePath, reason: 'Linked Form package не совпадает с одним captured own descriptor и Form.xml.' };
  }
  if (recipe.members.some((member) => member.expectedTargetHash !== MISSING_TARGET_HASH)) {
    return { ok: false, relativePath: source.descriptorRelativePath, reason: 'Target уже содержит файл нового own Form package.' };
  }
  return { ok: true };
}

function witnessFor(root: ExtensionMetadataIndex, owner: ExtensionIndexedObject): MergeFileWitness {
  return {
    sourceId: root.sourceId,
    relativePath: owner.descriptorRelativePath ?? '',
    expectedHash: normalizeHash(owner.descriptorHash ?? ''),
    kind: 'file',
  };
}

function blocker(name: string, relativePath: string, reason: string): ExtensionAdoptedOwnFormBlocker {
  return { name, relativePath, reason };
}

function emptyPreparation(blockers: readonly ExtensionAdoptedOwnFormBlocker[]): ExtensionAdoptedOwnFormPreparation {
  return {
    ownFormRegistrations: { target: [], source: [] }, packageProofs: [], matchedForms: [], descriptorWitnesses: [], blockers,
  };
}

function uniqueNames(names: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const name of names) { byKey.set(normalizeName(name), name); }
  return [...byKey.values()];
}

function sameOwnFormIdentity(left: CapturedAdoptedOwnFormIdentity, right: CapturedAdoptedOwnFormIdentity): boolean {
  return left.ownership === 'own' && right.ownership === 'own' && left.type === right.type
    && left.name.trim().normalize('NFC') === right.name.trim().normalize('NFC')
    && normalizeUuid(left.uuid) === normalizeUuid(right.uuid);
}

function normalizeUuid(value: string): string { return value.toLowerCase(); }
function normalizeHash(value: string): string { return value.replace(/^sha256:/iu, '').toLowerCase(); }
function samePath(left: string, right: string): boolean { return normalizePath(left) === normalizePath(right); }
function witnessKey(witness: MergeFileWitness): string { return `${witness.sourceId}\0${normalizePath(witness.relativePath)}\0${witness.kind ?? 'file'}`; }
function dedupeWitnesses(witnesses: readonly MergeFileWitness[]): MergeFileWitness[] {
  const output = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {
    const key = witnessKey(witness);
    const previous = output.get(key);
    if (previous && normalizeHash(previous.expectedHash) !== normalizeHash(witness.expectedHash)) {
      throw new Error(`Conflicting own Form witnesses for ${witness.sourceId}:${witness.relativePath}.`);
    }
    output.set(key, { ...witness, expectedHash: witness.expectedHash === MISSING_TARGET_HASH ? witness.expectedHash : normalizeHash(witness.expectedHash) });
  }
  return [...output.values()];
}
function isAdoptedCfeOwner(root: ExtensionMetadataIndex, owner: ExtensionIndexedObject): boolean {
  return root.rootKind === 'cfe' && owner.identity?.ownership === 'adopted';
}
