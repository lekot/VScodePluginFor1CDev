import { throwIfCompareCancelled, type CompareCancellationToken } from '../compareCancellation';
import type { CompareTreeNode } from '../compareTreeTypes';
import type { CompareMessage } from '../domain/compareContracts';
import type { LinkedEventDependency, LinkedFormModuleSnapshot } from '../linkedDesignerTypes';
import type { ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';
import { normalizeOwnFormPath } from './extensionOwnFormCapture';
import { collectExtensionEventDependencies, projectExtensionFormEventHandlers, type ExtensionFormEventProjection, type ExtensionLinkedRoutineSelection } from './extensionLinkedDesignerBsl';
import type { pairedXmlSidecars } from './extensionSemanticSidecars';

type PairedSidecars = ReturnType<typeof pairedXmlSidecars>;
type SidecarPair = PairedSidecars['pairs'][number];

/** Projects ordinary paired sidecars while leaving specially prepared Forms to their host. */
export async function appendPairedExtensionSidecars(input: {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly paired: PairedSidecars;
  readonly ownParentPaths: ReadonlySet<string>;
  readonly hasAdoptedProjection: boolean;
  readonly hasAdoptedRoleRights: boolean;
  readonly cancellation?: CompareCancellationToken;
  readonly rightSnapshotId: string;
  readonly readSidecar: (root: ExtensionMetadataIndex, file: ExtensionIndexedObject['sidecarFiles'][number]) => Promise<Buffer | undefined>;
  readonly readDiagnostic: (row: ExtensionTransferRow, relativePath: string) => CompareMessage;
  readonly compare: (pair: SidecarPair, events?: ExtensionFormEventProjection) => Promise<CompareTreeNode | undefined>;
  readonly childNodes: CompareTreeNode[];
  readonly diagnostics: CompareMessage[];
  readonly linkedRoutineSelections: Map<string, ExtensionLinkedRoutineSelection>;
  readonly linkedFormModules: LinkedFormModuleSnapshot[];
  readonly linkedEventDependencies: Map<string, LinkedEventDependency>;
}): Promise<void> {
  const { row, diagnostics } = input;
  for (const duplicatePath of input.hasAdoptedProjection ? [] : input.paired.duplicatePaths) {
    diagnostics.push({ severity: 'error', code: 'EXTENSION_SEMANTIC_PATH_AMBIGUOUS', phase: 'compare',
      sourceId: row.incoming!.sourceId, path: duplicatePath, nodeId: row.id, blocking: true,
      suggestedAction: 'Несколько XML sidecar-файлов имеют один и тот же нормализованный относительный путь; семантическое сопоставление этого пути пропущено.' });
  }
  for (const pair of input.paired.pairs) {
    if ((pair.kind === 'formXml' && (input.hasAdoptedProjection || input.ownParentPaths.has(normalizeOwnFormPath(pair.target.relativePath))))
      || (pair.kind === 'roleRightsXml' && (input.hasAdoptedProjection || input.hasAdoptedRoleRights))) { continue; }
    throwIfCompareCancelled(input.cancellation);
    const [targetXml, sourceXml] = pair.kind === 'formXml'
      ? await Promise.all([input.readSidecar(input.targetRoot, pair.target), input.readSidecar(input.incomingRoot, pair.source)])
      : [undefined, undefined];
    if (pair.kind === 'formXml' && (!targetXml || !sourceXml)) { diagnostics.push(input.readDiagnostic(row, pair.relativePath)); }
    const events = pair.kind === 'formXml' && targetXml && sourceXml ? await projectExtensionFormEventHandlers({
      row, targetRoot: input.targetRoot, incomingRoot: input.incomingRoot, targetOwner: row.target!, incomingOwner: row.incoming!,
      targetFormPath: pair.target.relativePath, sourceFormPath: pair.source.relativePath,
      targetFormXml: targetXml, sourceFormXml: sourceXml, rightSnapshotId: input.rightSnapshotId,
    }) : undefined;
    if (events) {
      diagnostics.push(...events.diagnostics);
      events.routineSelections.forEach((selection, id) => input.linkedRoutineSelections.set(id, selection));
      if (events.module) { input.linkedFormModules.push(events.module); }
    }
    const node = await input.compare(pair, events);
    throwIfCompareCancelled(input.cancellation);
    if (node) { input.childNodes.push(node); }
    if (node && events?.module) {
      collectExtensionEventDependencies({ nodes: node.children, capabilities: events.context, module: events.module, output: input.linkedEventDependencies });
    }
    if (events) { input.childNodes.push(...events.routineNodes); }
  }
}
