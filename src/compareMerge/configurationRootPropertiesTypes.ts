import type { CompareTreeNode } from './compareTreeTypes';
import type { CompareMessage } from './domain/compareContracts';
import type { CompareSession } from './domain/compareSession';
import type { ExecutableCandidateFactory } from './adapters/mergeAdapter';
import type { MergeFileWitness } from './merge/mergePreview';

export type ConfigurationRootKind = 'cf' | 'cfe';
export type ConfigurationRootPropertyOperation = 'replace' | 'add' | 'update' | 'remove';
export type ConfigurationRootWritableField =
  | 'Comment' | 'Vendor' | 'Version' | 'NamePrefix'
  | 'UpdateCatalogAddress' | 'AdditionalFullTextSearchDictionaries'
  | 'Synonym' | 'BriefInformation' | 'DetailedInformation' | 'Copyright'
  | 'VendorInformationAddress' | 'ConfigurationInformationAddress'
  | 'IncludeHelpInContents' | 'UseManagedFormInOrdinaryApplication'
  | 'UseOrdinaryFormInManagedApplication' | 'ScriptVariant'
  | 'DataLockControlMode' | 'ObjectAutonumerationMode' | 'ModalityUseMode'
  | 'SynchronousPlatformExtensionAndAddInCallUseMode' | 'DatabaseTablespacesUseMode'
  | 'MainClientApplicationWindowMode' | 'DefaultLanguage' | 'DefaultRoles'
  | 'UsePurposes' | 'UsedMobileApplicationFunctionalities';

export interface ConfigurationRootPropertiesSideSnapshot {
  readonly sourceId: string;
  readonly side: 'target' | 'source' | 'base';
  readonly rootPath: string;
  readonly filePath: string;
  readonly rootKind: ConfigurationRootKind;
  readonly formatVersion: string;
  readonly rawHash: string;
  readonly rawContent: Buffer;
  readonly rawIdentity: {
    readonly name?: string;
    readonly uuid?: string;
    readonly objectBelonging?: string;
  };
  readonly adapterViewXml: string;
  readonly adapterViewHash: string;
  readonly namespaceBindings: readonly { readonly prefix: string; readonly uri: string }[];
  readonly propertiesValid: boolean;
  readonly propertiesReason?: string;
}

export interface ConfigurationRootWritablePair {
  readonly targetKind: ConfigurationRootKind;
  readonly targetFormat: string;
  readonly sourceKind: ConfigurationRootKind;
  readonly sourceFormat: string;
}

export interface ConfigurationRootPropertyPolicy {
  readonly name: ConfigurationRootWritableField;
  readonly label: string;
  readonly shape: 'scalar' | 'LocalString' | 'reference' | 'referenceCollection' | 'enum' | 'enumCollection' | 'keyedCollection';
  readonly writablePairs: readonly ConfigurationRootWritablePair[];
  readonly operations: readonly ConfigurationRootPropertyOperation[];
  readonly stableItemKey?: 'languageCode' | 'qualifiedMetadataName' | 'enumValue' | 'functionalityName';
  readonly referenceTargetType?: 'Language' | 'Role';
  readonly enumValuesByRootKind?: Partial<Readonly<Record<ConfigurationRootKind, readonly string[]>>>;
}

export interface ConfigurationRootReferenceDescriptor {
  readonly qualifiedName: string;
  readonly metadataType: 'Language' | 'Role';
  readonly sourceId: string;
  readonly relativePath: string;
  readonly expectedHash: string;
  readonly proofWitnesses?: readonly MergeFileWitness[];
}

export interface ConfigurationRootReferenceCatalog {
  readonly target: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
  readonly provenBase: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
  readonly incoming: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
}

export type ConfigurationRootReferenceResolution =
  | { readonly status: 'resolved'; readonly descriptor: ConfigurationRootReferenceDescriptor; readonly witnesses: readonly MergeFileWitness[] }
  | { readonly status: 'missing' | 'removed' | 'wrongType' | 'ambiguous'; readonly reason: string };

export interface ConfigurationRootMetadataSelectionDelta {
  readonly additions: readonly ConfigurationRootReferenceDescriptor[];
  readonly removals: readonly ConfigurationRootReferenceDescriptor[];
}

export interface ConfigurationRootMetadataSelectionAction {
  readonly nodeId: string;
  readonly operation: 'add' | 'remove';
  readonly descriptor: ConfigurationRootReferenceDescriptor;
}

export interface ConfigurationRootPropertySelection {
  readonly nodeId: string;
  readonly property: ConfigurationRootWritableField;
  readonly operation: ConfigurationRootPropertyOperation;
  readonly itemKey?: string;
  readonly targetRawHash: string;
  readonly sourceRawHash: string;
  readonly targetAdapterViewHash: string;
  readonly candidateFactory: ExecutableCandidateFactory;
}

export interface ConfigurationRootPropertiesProjection {
  readonly nodes: readonly CompareTreeNode[];
  readonly selectionsByNodeId: ReadonlyMap<string, ConfigurationRootPropertySelection>;
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly diagnostics: readonly CompareMessage[];
}

export interface ConfigurationRootPropertiesHostContext {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly selectionsByNodeId: ReadonlyMap<string, ConfigurationRootPropertySelection>;
  readonly metadataActionsByNodeId: ReadonlyMap<string, ConfigurationRootMetadataSelectionAction>;
}

export interface ConfigurationRootPropertiesOutput {
  readonly content: Buffer;
  readonly sourceWitnesses: readonly MergeFileWitness[];
}

export interface ConfigurationRootPropertiesMaterializerInput {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly contentAfterRootMutations: Buffer;
  readonly selections: readonly ConfigurationRootPropertySelection[];
  readonly references: ConfigurationRootReferenceCatalog;
  readonly selectedMetadataDelta: ConfigurationRootMetadataSelectionDelta;
}

export interface ConfigurationRootPropertiesInput {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly policies: readonly ConfigurationRootPropertyPolicy[];
  readonly session: CompareSession;
  readonly strategy: 'left' | 'right' | 'full';
}
