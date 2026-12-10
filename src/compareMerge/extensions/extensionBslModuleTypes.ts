import type { CompareMessage } from '../domain/compareContracts';
import type { CompareTreeNode } from '../compareTreeTypes';
import type { BslModuleComparisonReference } from '../bsl/bslModuleComparison';
import type { LinkedFormModuleSnapshot } from '../linkedDesignerTypes';
import type { MergeFileWitness } from '../merge/mergePreview';
import type { MetadataStandardModuleDescriptor, StandardModuleKind } from '../../constants/metadataModuleDescriptors';
import type { ExtensionTransferRow } from './extensionTransfer';
import type { ExtensionLinkedRoutineSelection } from './extensionLinkedDesignerBsl';
import type { CfeModuleKind } from '../../extensionSupport/cfeProject/interceptorTypes';

export interface ExtensionBslDecoratorIdentity {
  readonly kind: 'before' | 'after' | 'instead' | 'changeAndValidate';
  readonly targetMethod: string;
}

export interface ExtensionBslCapturedModule {
  readonly file: import('./extensionMetadataIndex').ExtensionIndexedObject['sidecarFiles'][number];
  readonly content: Buffer;
  readonly source: string;
  readonly index: import('../bsl/bslModuleIndexer').BslModuleIndexEntry;
  readonly decorators: ReadonlyMap<string, ExtensionBslDecoratorIdentity>;
  readonly decoratorError?: string;
}

export interface ExtensionBslBaseModule {
  readonly root: import('./extensionMetadataIndex').ExtensionMetadataIndex;
  readonly owner: import('./extensionMetadataIndex').ExtensionIndexedObject;
  readonly module?: ExtensionBslCapturedModule;
  readonly moduleMissing?: true;
  readonly proofReason?: string;
}

export interface ExtensionBslWholeModuleSelection {
  readonly nodeId: string;
  readonly rowId: string;
  readonly moduleKind: CfeModuleKind;
  readonly targetRelativePath: string;
  readonly content: Buffer;
  readonly sourceWitnesses: readonly MergeFileWitness[];
}

export interface ExtensionBslRoutineModuleDescriptor {
  readonly kind: StandardModuleKind | 'CommandModule' | 'FormModule';
  readonly label: string;
}

export type ExtensionBslModuleSnapshotKind = CfeModuleKind | 'CommandModule';

export interface ExtensionBslModuleSnapshot extends LinkedFormModuleSnapshot {
  readonly rowId: string;
  readonly moduleKind: ExtensionBslModuleSnapshotKind;
  readonly sourceWitnesses: readonly MergeFileWitness[];
}

export interface ExtensionBslProjection {
  readonly nodes: readonly CompareTreeNode[];
  readonly mergeableNodeIds: readonly string[];
  readonly routineSelections: ReadonlyMap<string, ExtensionLinkedRoutineSelection>;
  readonly moduleSelections: ReadonlyMap<string, ExtensionBslWholeModuleSelection>;
  readonly moduleSnapshots: readonly ExtensionBslModuleSnapshot[];
  readonly comparisons: ReadonlyMap<string, BslModuleComparisonReference>;
  readonly diagnostics: readonly CompareMessage[];
}

export interface ExtensionBslModulePermission {
  readonly allowed: boolean;
  readonly reason?: string;
}

export type ExtensionBslRowModuleContext = {
  readonly row: ExtensionTransferRow;
  readonly moduleId: string;
  readonly descriptor: MetadataStandardModuleDescriptor;
  readonly targetRelativePath: string;
  readonly sourceRelativePath: string;
  readonly targetRoot: import('./extensionMetadataIndex').ExtensionMetadataIndex;
  readonly incomingRoot: import('./extensionMetadataIndex').ExtensionMetadataIndex;
  readonly rightSnapshotId: string;
  readonly witnesses: readonly MergeFileWitness[];
  readonly permission: ExtensionBslModulePermission;
};
