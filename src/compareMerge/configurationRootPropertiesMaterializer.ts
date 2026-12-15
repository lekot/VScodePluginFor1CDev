import { applySelectedXmlPatches } from './merge/semanticXmlMerge';
import { hashXmlText } from './xml/xmlPatch';
import type { MergeFileWitness } from './merge/mergePreview';
import type {
  ConfigurationRootPropertiesMaterializerInput,
  ConfigurationRootPropertiesOutput,
} from './configurationRootPropertiesTypes';
import { resolveConfigurationRootReference } from './configurationRootPropertiesReferenceResolver';

/** Applies selected root-property patches after registrations/purpose have been composed. */
export async function materializeConfigurationRootProperties(
  input: ConfigurationRootPropertiesMaterializerInput,
): Promise<ConfigurationRootPropertiesOutput | { readonly diagnostic: string }> {
  if (input.selections.some((selection) => selection.targetRawHash !== input.target.rawHash || selection.sourceRawHash !== input.source.rawHash || selection.targetAdapterViewHash !== input.target.adapterViewHash)) {
    return { diagnostic: 'Captured root-properties raw hash изменился после compare.' };
  }
  const selectedWitnesses: MergeFileWitness[] = [
    { sourceId: input.target.sourceId, relativePath: 'Configuration.xml', expectedHash: input.target.rawHash, kind: 'file' },
    { sourceId: input.source.sourceId, relativePath: 'Configuration.xml', expectedHash: input.source.rawHash, kind: 'file' },
  ];
  const patches = [];
  for (const selection of input.selections) {
    const isDefaultRolesRemoval = selection.property === 'DefaultRoles' && selection.operation === 'remove';
    if (isDefaultRolesRemoval && !selection.itemKey) {
      return { diagnostic: 'Корневое свойство DefaultRoles не содержит проверяемого ключа ссылки.' };
    }
    if (!isDefaultRolesRemoval && (selection.property === 'DefaultLanguage' || selection.property === 'DefaultRoles')) {
      const targetType = selection.property === 'DefaultLanguage' ? 'Language' : 'Role';
      if (!selection.itemKey) {return { diagnostic: `Корневое свойство ${selection.property} не содержит проверяемого ключа ссылки.` };}
      const resolved = resolveConfigurationRootReference({
        qualifiedName: selection.itemKey,
        targetType,
        catalog: input.references,
        selectedMetadataDelta: input.selectedMetadataDelta,
      });
      if (resolved.status !== 'resolved') {return { diagnostic: resolved.reason };}
      selectedWitnesses.push(...resolved.witnesses);
    }
    const result = await selection.candidateFactory();
    if (!result.ok) {return { diagnostic: result.diagnostics[0]?.suggestedAction ?? `Не удалось подготовить ${selection.property}.` };}
    const patch = result.candidate.xmlPatch;
    if (!patch || patch.semanticKind !== 'metadataXml') {return { diagnostic: `Кандидат ${selection.property} не содержит проверяемого XML patch.` };}
    if (patch.expectedOldHash !== selection.targetAdapterViewHash) {
      return { diagnostic: `Кандидат ${selection.property} не совпадает с captured adapter-view hash.` };
    }
    patches.push({
      ...patch,
      expectedOldHash: hashXmlText(input.contentAfterRootMutations.toString('utf8')),
    });
    selectedWitnesses.push(...(result.candidate.sourceWitnesses ?? []), ...(patch.sourceWitnesses ?? []));
  }
  if (patches.length === 0) {return { content: input.contentAfterRootMutations, sourceWitnesses: selectedWitnesses };}
  const applied = applySelectedXmlPatches(input.contentAfterRootMutations.toString('utf8'), patches);
  if (!applied.ok) {return { diagnostic: applied.message };}
  return { content: Buffer.from(applied.source, 'utf8'), sourceWitnesses: dedupeWitnesses(selectedWitnesses) };
}

function dedupeWitnesses(witnesses: readonly MergeFileWitness[]): MergeFileWitness[] {
  const result = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {result.set(`${witness.sourceId}\0${witness.relativePath}\0${witness.kind ?? 'file'}`, witness);}
  return [...result.values()];
}
