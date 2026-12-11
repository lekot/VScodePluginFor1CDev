import type { CompareMessage } from '../domain/compareContracts';
import type { CompareTreeNode } from '../compareTreeTypes';
import type { BslModuleComparisonReference } from '../bsl/bslModuleComparison';
import type { ExtensionLinkedRoutineSelection } from './extensionLinkedDesignerBsl';
import type { ExtensionBslModuleSnapshot, ExtensionBslProjection, ExtensionBslWholeModuleSelection } from './extensionBslModuleTypes';

export interface ExtensionBslProjectionCollection {
  readonly routineSelections: Map<string, ExtensionLinkedRoutineSelection>;
  readonly moduleSelections: Map<string, ExtensionBslWholeModuleSelection>;
  readonly moduleSnapshots: ExtensionBslModuleSnapshot[];
  readonly comparisons: Map<string, BslModuleComparisonReference>;
}

export function createExtensionBslProjectionCollection(): ExtensionBslProjectionCollection {
  return {
    routineSelections: new Map(),
    moduleSelections: new Map(),
    moduleSnapshots: [],
    comparisons: new Map(),
  };
}

export function appendExtensionBslProjection(
  collection: ExtensionBslProjectionCollection,
  projection: ExtensionBslProjection,
  diagnostics: CompareMessage[],
): readonly CompareTreeNode[] {
  for (const [id, selection] of projection.routineSelections) {collection.routineSelections.set(id, selection);}
  for (const [id, selection] of projection.moduleSelections) {collection.moduleSelections.set(id, selection);}
  collection.moduleSnapshots.push(...projection.moduleSnapshots);
  for (const [id, comparison] of projection.comparisons) {collection.comparisons.set(id, comparison);}
  diagnostics.push(...projection.diagnostics);
  return projection.nodes;
}
