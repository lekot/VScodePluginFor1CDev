import type { CompareTreeNode } from '../compareTreeTypes';
import { buildExtensionConfigurationRootReferenceCatalog, type ConfigurationRootMetadataActionInput } from '../configurationRootPropertiesReferences';
import { configurationRootPropertyPolicies } from '../configurationRootPropertiesPolicy';
import { projectConfigurationRootProperties } from '../configurationRootPropertiesProjection';
import type { ConfigurationRootPropertiesHostContext } from '../configurationRootPropertiesTypes';
import type { CompareMessage } from '../domain/compareContracts';
import type { CompareSession } from '../domain/compareSession';
import type { ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';

export async function projectExtensionRootProperties(input: {
  readonly target: ExtensionMetadataIndex;
  readonly incoming: ExtensionMetadataIndex;
  readonly targetBase?: ExtensionMetadataIndex;
  readonly rows: readonly ExtensionTransferRow[];
  readonly session: CompareSession;
  readonly globalBlockReason?: string;
}): Promise<{ readonly node?: CompareTreeNode; readonly host?: ConfigurationRootPropertiesHostContext; readonly diagnostics: readonly CompareMessage[]; }> {
  if (!input.target.rootProperties || !input.incoming.rootProperties) {return { diagnostics: [] };}
  const metadataActions: ConfigurationRootMetadataActionInput[] = input.rows.flatMap((row) => {
    const object = row.incoming;
    const operation = row.target && !row.incoming ? 'remove' : !row.target && object ? 'add' : undefined;
    const descriptor = operation === 'remove' ? row.target : object;
    if (!descriptor || !operation || (descriptor.metadataType !== 'Language' && descriptor.metadataType !== 'Role') || !descriptor.descriptorRelativePath || !descriptor.descriptorHash) {return [];}
    return [{ nodeId: row.id, operation, qualifiedName: descriptor.qualifiedName, metadataType: descriptor.metadataType,
      sourceId: descriptor.sourceId, relativePath: descriptor.descriptorRelativePath, expectedHash: descriptor.descriptorHash }];
  });
  const references = await buildExtensionConfigurationRootReferenceCatalog({ target: input.target, incoming: input.incoming, targetBase: input.targetBase, metadataActions });
  const projected = await projectConfigurationRootProperties({
    target: input.target.rootProperties,
    source: input.incoming.rootProperties,
    references: references.catalog,
    policies: configurationRootPropertyPolicies(),
    session: input.session,
    strategy: 'full',
  });
  const blocked = Boolean(input.globalBlockReason);
  return {
    node: blocked ? readonlyTree(projected.nodes[0], input.globalBlockReason!) : projected.nodes[0],
    host: {
      target: projected.target,
      source: projected.source,
      references: projected.references,
      selectionsByNodeId: blocked ? new Map() : projected.selectionsByNodeId,
      metadataActionsByNodeId: references.metadataActionsByNodeId,
    },
    diagnostics: projected.diagnostics,
  };
}

function readonlyTree(node: CompareTreeNode | undefined, reason: string): CompareTreeNode | undefined {
  if (!node) {return undefined;}
  return { ...node, mergeable: false, mergeState: { state: 'blocked', reason, targetFilePath: node.mergeState?.targetFilePath }, children: node.children.map((child) => readonlyTree(child, reason)!).filter(Boolean) };
}
