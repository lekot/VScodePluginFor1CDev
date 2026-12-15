import path from 'path';
import type { MergeFileWitness } from '../merge/mergePreview';
import { captureMergePath } from '../merge/mergeSnapshot';
import { materializeConfigurationRootProperties } from '../configurationRootPropertiesMaterializer';
import { selectedConfigurationRootMetadataDelta } from '../configurationRootPropertiesReferenceResolver';
import type { ConfigurationRootPropertySelection } from '../configurationRootPropertiesTypes';
import type { ExtensionMaterializerInput } from './extensionTransfer';
import { CONFIGURATION_XML } from '../../constants/fileNames';

export async function selectedExtensionRootProperties(input: ExtensionMaterializerInput, nodeIds: readonly string[]): Promise<readonly ConfigurationRootPropertySelection[]> {
  const selections = input.rootProperties ? nodeIds.map((id) => input.rootProperties!.selectionsByNodeId.get(id)).filter((value): value is ConfigurationRootPropertySelection => Boolean(value)) : [];
  if (selections.length > 0) {
    const current = await captureMergePath(path.join(input.target.canonicalRootPath ?? input.target.rootPath, CONFIGURATION_XML), { retainContent: false });
    if (current.state !== 'file' || current.hash !== input.rootProperties!.target.rawHash) {throw new Error('Целевой Configuration.xml изменился после сравнения корневых свойств.');}
  }
  return selections;
}

export async function applySelectedExtensionRootProperties(input: ExtensionMaterializerInput, selections: readonly ConfigurationRootPropertySelection[], nodeIds: readonly string[], content: Buffer): Promise<{ readonly content: Buffer; readonly sourceWitnesses: readonly MergeFileWitness[] } | { readonly diagnostic: string }> {
  if (!input.rootProperties || selections.length === 0) {return { content, sourceWitnesses: [] };}
  const delta = selectedConfigurationRootMetadataDelta({ selectedNodeIds: nodeIds, metadataActionsByNodeId: input.rootProperties.metadataActionsByNodeId });
  return materializeConfigurationRootProperties({ target: input.rootProperties.target, source: input.rootProperties.source, contentAfterRootMutations: content, selections, references: input.rootProperties.references, selectedMetadataDelta: delta });
}

export async function applyRootPropertiesIfSelected(
  input: ExtensionMaterializerInput,
  selections: readonly ConfigurationRootPropertySelection[],
  nodeIds: readonly string[],
  content: Buffer,
): Promise<{ readonly content: Buffer; readonly sourceWitnesses: readonly MergeFileWitness[] } | { readonly diagnostic: string }> {
  return selections.length === 0 ? { content, sourceWitnesses: [] } : applySelectedExtensionRootProperties(input, selections, nodeIds, content);
}
