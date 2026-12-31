import * as fs from 'fs/promises';
import * as path from 'path';
import { pathToFileURL } from 'url';

import type { ConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import type { ConfigurationId } from '../services/configurationSession/types';
import { locateMetadataFileWithinRoot } from '../services/metadataFileLocator';
import { compareCodeUnits } from '../utils/compareCodeUnits';
import { registerExecutableRoutineCandidates } from './bsl/bslCandidateRegistration';
import {
  type BslModuleIndexEntry,
  type BslModuleDiagnostic,
} from './bsl/bslModuleIndexer';
import { collectBslInventorySources, resolveBslInventoryIdentities } from './bsl/bslInventoryCollection';
import {
  createBslModuleComparisonReferences,
  type BslModuleComparisonReference,
} from './bsl/bslModuleComparison';
import { streamPairedBslModules } from './bsl/bslPairedStreaming';
import { selectBslSourceRetention } from './bsl/bslSourceRetention';
import {
  diffBslModules,
} from './bsl/bslRoutineDiff';
import {
  ConfigurationCompareWorkspace,
  type ConfigurationCompareWorkspaceState,
  type ExecutableCandidateFactory,
} from './configurationCompareWorkspace';
import type { AdapterCompareResult, CompareJoinStrategy } from './adapters/mergeAdapter';
import {
  awaitAllSettled,
  buildAdapterCompareResults,
} from './compareBuildPipeline';
import { CompareSession } from './domain/compareSession';
import { resolveCustomBslModulePairs } from './bsl/bslCustomPairing';
import { availablePairTargetsFromMetadata } from './customPairing';
import { collectVisualArtifactComparisons } from './visualArtifactComparison';
import type { CompareMessage, CompareSide, CustomMetadataPair, MetadataIdentity } from './domain/compareContracts';
import {
  appendHashedBslArtifacts,
  hydrateConfigurationInventoryFromManifest,
} from './inventory/configurationInventory';
import { buildConfigurationFileManifest, metadataObjectId } from './inventory/configurationFileManifest';
import type { ConfigurationFileManifest } from './inventory/configurationFileManifest';
import { normalizeAbsolutePath } from './linkedDesignerUtils';
import { findInventoryObjectByDescriptor, metadataDescriptorPathKey } from './metadataObjectLookup';
import { discoverConfigurationCompareManifest } from './configurationCompareManifest';
import type { PrefetchedDirectoryEntry } from './metadata/metadataIndexer';
import {
  buildCompareTreeProjection,
  type CompareTreeProjection,
  type BslRoutineDiffProjectionInput,
} from './projection/compareTreeProjection';
import { type CompareCancellationToken, throwIfCompareCancelled } from './compareCancellation';
import {
  buildFormXmlModulePathMap,
  createBslArtifactHashIndex,
  mapLinkedModulesByTargetPath,
} from './linkedDesignerContext';
import { captureLinkedFormXmlSnapshots } from './linkedDesignerCapture';
import { prepareLinkedDesignerBslContext } from './linkedDesignerBslContext';
import { collectUnmatchedLinkedDesignerBslPaths } from './linkedDesignerPackageIndex';
import { tryBuildExtensionCompareState } from './extensions/extensionCompare';
import {
  createReadOnlyCompareProjection,
  publishCompareBuildProgress,
  type CompareBuildOptions,
  type CompareBuildProgress,
} from './compareProgress';
import { tryBuildEdtUnsupportedState } from './edtUnsupportedCompare';
import {
  bindLinkedDesignerPackageNodes,
  buildLinkedDesignerPackageReferenceIndex,
  captureLinkedRootConfiguration,
  materializeLinkedDesignerSelection,
  type LinkedDesignerMaterializerContext,
} from './linkedDesignerMaterializer';
import { bindLinkedTemplateTypeTransitionNodes, captureLinkedTemplateTypeTransitions } from './linkedDesignerTemplateTransitions';
import {
  captureConfigurationRootModules,
  compareConfigurationRootModuleArtifacts,
  guardConfigurationRootBslCandidateFactories,
} from './configurationRootModules';
import { buildConfigurationRootComposerModuleSnapshots } from './configurationRootComposerSnapshots';
import { buildCfConfigurationRootReferenceCatalog, type ConfigurationRootMetadataActionInput } from './configurationRootPropertiesReferences';
import { configurationRootPropertyPolicies } from './configurationRootPropertiesPolicy';
import { projectConfigurationRootProperties } from './configurationRootPropertiesProjection';
import type { ConfigurationRootPropertiesHostContext } from './configurationRootPropertiesTypes';

function linkedRootMetadataActions(copies: ReadonlyMap<string, import('./linkedDesignerTypes').LinkedRootObjectCopyRecipe> | undefined): readonly ConfigurationRootMetadataActionInput[] {
  if (!copies) {return [];}
  const actions: ConfigurationRootMetadataActionInput[] = [];
  for (const recipe of copies.values()) {
    const metadataType = recipe.rootRegistration.rootTag === 'Role' || recipe.rootRegistration.rootTag === 'Language' ? recipe.rootRegistration.rootTag : undefined;
    if (!metadataType || !recipe.sourceDescriptorRelativePath) {continue;}
    actions.push({ nodeId: recipe.registrationNodeId, operation: 'add', qualifiedName: recipe.qualifiedName, metadataType, sourceId: 'right-source', relativePath: recipe.sourceDescriptorRelativePath, expectedHash: recipe.sourceDescriptorHash });
  }
  return actions;
}

const LEFT_SOURCE_ID = 'left-source';
const RIGHT_SOURCE_ID = 'right-source';
const DEFAULT_COMPARE_LIMITS: Required<ConfigurationCompareLimits> = {
  metadataReadConcurrency: 16,
  directoryReadConcurrency: 8,
  inventoryReadConcurrency: 16,
  bslReadConcurrency: 8,
  adapterReadConcurrency: 8,
};
export interface ConfigurationCompareInput extends CompareBuildOptions {
  leftRootPath: string;
  rightRootPath: string;
  backupRootPath: string;
  mutationEngine?: ConfigurationMutationEngine;
  configurationId?: ConfigurationId;
  createdAt?: Date;
  extensionBaseRoots?: Readonly<Partial<Record<CompareSide, string>>>;
  limits?: ConfigurationCompareLimits;
  io?: ConfigurationCompareIo;
  customPairs?: readonly CustomMetadataPair[];
}

export interface ConfigurationCompareIo {
  readTextFile?: (filePath: string) => Promise<string>;
}

export interface ConfigurationCompareLimits {
  metadataReadConcurrency?: number;
  directoryReadConcurrency?: number;
  inventoryReadConcurrency?: number;
  bslReadConcurrency?: number;
  adapterReadConcurrency?: number;
}

export interface ConfigurationCompareResult {
  session: CompareSession;
  projection: CompareTreeProjection;
  workspace: ConfigurationCompareWorkspace;
}

export async function buildConfigurationCompare(
  input: ConfigurationCompareInput
): Promise<ConfigurationCompareResult> {
  throwIfCompareCancelled(input.cancellation);
  const state = await buildConfigurationCompareState(input);
  try {
    throwIfCompareCancelled(input.cancellation);
  } catch (error) {
    state.session.dispose();
    throw error;
  }
  const refreshInput: ConfigurationCompareInput = {
    ...input,
    cancellation: undefined,
    onProgress: undefined,
  };
  const workspace = new ConfigurationCompareWorkspace({
    ...state,
    leftRootPath: path.normalize(input.leftRootPath),
    rightRootPath: path.normalize(input.rightRootPath),
    createdAt: input.createdAt,
    backupRootPath: input.backupRootPath,
    mutationEngine: input.mutationEngine,
    configurationId: input.configurationId,
    refreshWorkspace: (strategy, options, customPairs) =>
      buildConfigurationCompareState({ ...refreshInput, ...options, customPairs }, strategy),
  });

  return {
    session: state.session,
    projection: state.projection,
    workspace,
  };
}

async function buildConfigurationCompareState(
  input: ConfigurationCompareInput,
  strategy: CompareJoinStrategy = 'right'
): Promise<ConfigurationCompareWorkspaceState> {
  publishCompareBuildProgress(input, { phase: 'detecting' });
  const edtState = await tryBuildEdtUnsupportedState(input);
  if (edtState) {
    throwIfCompareCancelledAndDispose(input.cancellation, edtState.session);
    publishProjectionProgress(input, 'projecting', edtState.projection);
    return edtState;
  }
  const extensionState = await tryBuildExtensionCompareState(input, strategy, {
    skipObjectMarkerScanWhenValidCf: true,
  });
  if (extensionState) {
    throwIfCompareCancelledAndDispose(input.cancellation, extensionState.session);
    publishProjectionProgress(input, 'projecting', extensionState.projection);
    return extensionState;
  }
  const leftRootPath = path.normalize(input.leftRootPath);
  const rightRootPath = path.normalize(input.rightRootPath);
  const createdAt = input.createdAt ?? new Date();
  const session = CompareSession.create({
    sessionId: `configuration-compare-${createdAt.getTime()}`,
    createdAt: createdAt.toISOString(),
    sources: [
      {
        sourceId: LEFT_SOURCE_ID,
        side: 'left',
        kind: 'workspace',
        displayName: path.basename(leftRootPath) || leftRootPath,
        rootUri: pathToFileURL(leftRootPath).toString(),
        targetWorkspaceRoot: leftRootPath,
        writable: true,
      },
      {
        sourceId: RIGHT_SOURCE_ID,
        side: 'right',
        kind: 'file',
        displayName: path.basename(rightRootPath) || rightRootPath,
        rootUri: pathToFileURL(rightRootPath).toString(),
        writable: false,
      },
    ],
  });
  const limits = { ...DEFAULT_COMPARE_LIMITS, ...input.limits };
  let leftSources: Map<string, string> | undefined;
  let rightSources: Map<string, string> | undefined;
  try {
    throwIfCompareCancelled(input.cancellation);
    publishCompareBuildProgress(input, { phase: 'metadata' });
    const leftDescriptorRawHashes = new Map<string, string>();
    const rightDescriptorRawHashes = new Map<string, string>();
    const leftDiscoveredDirectoryEntries = new Map<string, readonly PrefetchedDirectoryEntry[]>();
    const rightDiscoveredDirectoryEntries = new Map<string, readonly PrefetchedDirectoryEntry[]>();
    const { leftMetadata, rightMetadata, metadata, cfeMarkerSeen } = await discoverConfigurationCompareManifest({
      left: { sourceId: LEFT_SOURCE_ID, rootPath: leftRootPath, allowMissingRoot: true },
      right: { sourceId: RIGHT_SOURCE_ID, rootPath: rightRootPath },
      metadataReadConcurrency: limits.metadataReadConcurrency,
      directoryReadConcurrency: limits.directoryReadConcurrency,
      cancellation: input.cancellation,
      leftDescriptorRawHashes,
      rightDescriptorRawHashes,
      leftDiscoveredDirectoryEntries,
      rightDiscoveredDirectoryEntries,
      customPairs: input.customPairs,
    });
    if (cfeMarkerSeen) {
      leftDiscoveredDirectoryEntries.clear();
      rightDiscoveredDirectoryEntries.clear();
      session.dispose();
      const fallbackExtensionState = await tryBuildExtensionCompareState(input, strategy);
      if (fallbackExtensionState) {
        throwIfCompareCancelledAndDispose(input.cancellation, fallbackExtensionState.session);
        publishProjectionProgress(input, 'projecting', fallbackExtensionState.projection);
        return fallbackExtensionState;
      }
      throw new Error('Deferred CFE marker was detected during metadata indexing, but extension compare did not activate.');
    }
    const partialMetadata = { ...metadata, matches: [] };
    const indexedMetadataCount = leftMetadata.length + rightMetadata.length;
    publishCompareBuildProgress(input, {
      phase: 'metadata',
      completed: indexedMetadataCount,
      total: indexedMetadataCount,
    });
    if (input.onProgress) {
      publishProjectionProgress(
        input,
        'metadata',
        buildCompareTreeProjection({ metadata: partialMetadata })
      );
    }
    publishCompareBuildProgress(input, { phase: 'inventory' });
    let leftManifest: ConfigurationFileManifest;
    let rightManifest: ConfigurationFileManifest;
    try {
      [leftManifest, rightManifest] = await awaitAllSettled([
        buildConfigurationFileManifest(leftRootPath, {
          identities: leftMetadata,
          cancellation: input.cancellation,
          prefetchedDirectoryEntries: leftDiscoveredDirectoryEntries,
        }),
        buildConfigurationFileManifest(rightRootPath, {
          identities: rightMetadata,
          cancellation: input.cancellation,
          prefetchedDirectoryEntries: rightDiscoveredDirectoryEntries,
        }),
      ]);
    } finally {
      leftDiscoveredDirectoryEntries.clear();
      rightDiscoveredDirectoryEntries.clear();
    }
    const rootConfigurationCapture = await captureLinkedRootConfiguration(leftRootPath, rightRootPath);
    const rootModules = await captureConfigurationRootModules({
      leftRootPath,
      rightRootPath,
      rootConfiguration: rootConfigurationCapture,
    });
    for (const diagnostic of rootModules.diagnostics) {session.addMessage(diagnostic);}
    const matchedLeftOwnerIds = new Set(metadata.matches.map((match) => metadataObjectId(match.left)));
    const matchedRightOwnerIds = new Set(metadata.matches.map((match) => metadataObjectId(match.right)));
    const [leftHydratedInventory, rightHydratedInventory] = await awaitAllSettled([
      hydrateConfigurationInventoryFromManifest({
        manifest: leftManifest,
        matchedOwnerObjectIds: matchedLeftOwnerIds,
        cancellation: input.cancellation,
        artifactConcurrency: limits.inventoryReadConcurrency,
        descriptorRawHashes: leftDescriptorRawHashes,
      }),
      hydrateConfigurationInventoryFromManifest({
        manifest: rightManifest,
        matchedOwnerObjectIds: matchedRightOwnerIds,
        cancellation: input.cancellation,
        artifactConcurrency: limits.inventoryReadConcurrency,
        descriptorRawHashes: rightDescriptorRawHashes,
      }),
    ]);
    leftDescriptorRawHashes.clear();
    rightDescriptorRawHashes.clear();
    publishCompareBuildProgress(input, { phase: 'inventory', completed: 5, total: 5 });

    throwIfCompareCancelled(input.cancellation);
    publishCompareBuildProgress(input, { phase: 'bsl' });
    const [leftResolution, rightResolution] = await awaitAllSettled([
      resolveBslInventoryIdentities({
        sourceId: LEFT_SOURCE_ID,
        side: 'left',
        configRoot: leftRootPath,
        filePaths: collectBslManifestPaths(leftManifest),
        cancellation: input.cancellation,
        locationResolver: (filePath) => locateMetadataFileWithinRoot(filePath, leftRootPath),
      }),
      resolveBslInventoryIdentities({
        sourceId: RIGHT_SOURCE_ID,
        side: 'right',
        configRoot: rightRootPath,
        filePaths: collectBslManifestPaths(rightManifest),
        cancellation: input.cancellation,
        locationResolver: (filePath) => locateMetadataFileWithinRoot(filePath, rightRootPath),
      }),
    ]);
    const customBslPairs = resolveCustomBslModulePairs({
      matches: metadata.matches,
      leftFiles: leftResolution.files,
      rightFiles: rightResolution.files,
    });
    const retention = selectBslSourceRetention({
      left: leftResolution.files,
      right: rightResolution.files,
      matchedFormModuleIds: collectMatchedFormModuleIds(metadata.matches),
      customPairs: customBslPairs,
    });
    const deferredPackageBslPaths = collectUnmatchedLinkedDesignerBslPaths({
      metadata,
      leftManifest,
      rightManifest,
      strategy,
    });
    const leftReadPaths = collectBslReadPaths({
      manifest: leftManifest,
      matchedOwnerObjectIds: matchedLeftOwnerIds,
      analysisPaths: retention.leftPaths,
      deferredPackagePaths: deferredPackageBslPaths.left,
    });
    const rightReadPaths = collectBslReadPaths({
      manifest: rightManifest,
      matchedOwnerObjectIds: matchedRightOwnerIds,
      analysisPaths: retention.rightPaths,
      deferredPackagePaths: deferredPackageBslPaths.right,
    });
    const leftResolutionModuleIds = new Set(
      leftResolution.files.flatMap((file) => file.identity ? [file.identity.moduleId] : []),
    );
    const missingTargetFormRightPaths = new Set(
      rightResolution.files
        .filter((file) => file.identity?.moduleKind === 'Form'
          && retention.rightPaths.has(file.filePath)
          && !leftResolutionModuleIds.has(file.identity.moduleId))
        .map((file) => file.filePath),
    );
    const leftCollection = await collectBslInventorySources({
      resolution: leftResolution,
      retainedPaths: new Set(),
      analysisPaths: new Set(),
      readPaths: leftReadPaths,
      concurrency: limits.bslReadConcurrency,
      cancellation: input.cancellation,
      readTextFile: input.io?.readTextFile,
      readFileBytes: (filePath) => fs.readFile(filePath),
    });
    const rightCollection = await collectBslInventorySources({
      resolution: rightResolution,
      retainedPaths: missingTargetFormRightPaths,
      analysisPaths: missingTargetFormRightPaths,
      readPaths: rightReadPaths,
      concurrency: limits.bslReadConcurrency,
      cancellation: input.cancellation,
      readTextFile: input.io?.readTextFile,
      readFileBytes: (filePath) => fs.readFile(filePath),
    });
    const leftInventory = appendHashedBslArtifacts({
      inventory: leftHydratedInventory,
      manifest: leftManifest,
      rawFileHashes: leftCollection.rawFileHashes ?? new Map(),
      includedPaths: leftReadPaths,
    });
    const rightInventory = appendHashedBslArtifacts({
      inventory: rightHydratedInventory,
      manifest: rightManifest,
      rawFileHashes: rightCollection.rawFileHashes ?? new Map(),
      includedPaths: rightReadPaths,
    });
    const linkedFormXmlCapture = await captureLinkedFormXmlSnapshots(leftInventory, { includeReferenceOwnerSnapshots: false });
    const linkedDesignerIndex = await buildLinkedDesignerPackageReferenceIndex({
      metadata,
      leftInventory,
      rightInventory,
      leftManifest,
      rightManifest,
      leftRootPath,
      rightRootPath,
      strategy,
      rootConfigurationCapture,
    });
    let rootPropertiesHostContext: ConfigurationRootPropertiesHostContext | undefined;
    let rootPropertiesAdapterResult: AdapterCompareResult | undefined;
    const capturedRootConfiguration = linkedDesignerIndex.rootConfiguration;
    if (capturedRootConfiguration?.targetRootProperties && capturedRootConfiguration.sourceRootProperties) {
      const referenceBuild = await buildCfConfigurationRootReferenceCatalog({
        target: {
          inventory: leftInventory,
          rootProperties: capturedRootConfiguration.targetRootProperties,
          registrations: capturedRootConfiguration.targetHasRegistrations,
        },
        incoming: {
          inventory: rightInventory,
          rootProperties: capturedRootConfiguration.sourceRootProperties,
          registrations: capturedRootConfiguration.sourceHasRegistrations,
        },
        metadataActions: linkedRootMetadataActions(linkedDesignerIndex.wholeObjectCopiesByNodeId),
      });
      const rootPropertiesProjection = await projectConfigurationRootProperties({
        target: capturedRootConfiguration.targetRootProperties,
        source: capturedRootConfiguration.sourceRootProperties,
        references: referenceBuild.catalog,
        policies: configurationRootPropertyPolicies(),
        session,
        strategy,
      });
      for (const diagnostic of rootPropertiesProjection.diagnostics) {session.addMessage(diagnostic);}
      rootPropertiesHostContext = {
        target: rootPropertiesProjection.target,
        source: rootPropertiesProjection.source,
        references: rootPropertiesProjection.references,
        selectionsByNodeId: rootPropertiesProjection.selectionsByNodeId,
        metadataActionsByNodeId: referenceBuild.metadataActionsByNodeId,
      };
      rootPropertiesAdapterResult = {
        nodes: [...rootPropertiesProjection.nodes],
        candidateFactories: new Map(),
        diagnostics: [],
      };
    }
    const linkedTemplateTransitions = await captureLinkedTemplateTypeTransitions({
      metadata,
      leftInventory,
      rightInventory,
      leftRootPath,
      rightRootPath,
    });
    for (const diagnostic of linkedDesignerIndex.diagnostics) {session.addMessage(diagnostic);}
    leftSources = leftCollection.sources;
    rightSources = rightCollection.sources;
    for (const [filePath, source] of rootModules.leftSources) {leftSources.set(filePath, source);}
    for (const [filePath, source] of rootModules.rightSources) {rightSources.set(filePath, source);}
    const leftBsl = leftCollection.index;
    const rightBsl = rightCollection.index;
    leftBsl.modules.push(...rootModules.leftModules);
    rightBsl.modules.push(...rootModules.rightModules);
    const rootModuleIds = new Set([...rootModules.leftModules, ...rootModules.rightModules]
      .map((module) => module.identity.moduleId));
    leftBsl.diagnostics.push(...rootModules.leftModules.flatMap((module) => module.diagnostics));
    rightBsl.diagnostics.push(...rootModules.rightModules.flatMap((module) => module.diagnostics));
    rootModules.leftSources.clear();
    rootModules.rightSources.clear();
    throwIfCompareCancelled(input.cancellation);
    const indexedBslSourceCount = leftCollection.sourceCount + rightCollection.sourceCount;
    publishCompareBuildProgress(input, {
      phase: 'bsl',
      completed: indexedBslSourceCount,
      total: indexedBslSourceCount,
    });

    const leftSnapshotId = `configuration-compare-${createdAt.getTime()}-left`;
    const rightSnapshotId = `configuration-compare-${createdAt.getTime()}-right`;
    session.registerSnapshot({
      snapshotId: leftSnapshotId,
      sourceId: LEFT_SOURCE_ID,
      snapshotRoot: pathToFileURL(leftRootPath).toString(),
      origin: pathToFileURL(leftRootPath).toString(),
      createdAt: createdAt.toISOString(),
      retentionUntil: createdAt.toISOString(),
      sourceRevision: `files:${leftCollection.contentHash}`,
      readOnly: false,
      cleanupPolicy: 'manual',
      contentHash: leftCollection.contentHash,
    });
    session.registerSnapshot({
      snapshotId: rightSnapshotId,
      sourceId: RIGHT_SOURCE_ID,
      snapshotRoot: pathToFileURL(rightRootPath).toString(),
      origin: pathToFileURL(rightRootPath).toString(),
      createdAt: createdAt.toISOString(),
      retentionUntil: createdAt.toISOString(),
      sourceRevision: `files:${rightCollection.contentHash}`,
      readOnly: true,
      cleanupPolicy: 'manual',
      contentHash: rightCollection.contentHash,
    });

    const leftBslHashIndex = createBslArtifactHashIndex(leftInventory);
    const rightBslHashIndex = createBslArtifactHashIndex(rightInventory);
    const changedFormModuleIds = collectChangedFormModuleIds(metadata.matches, leftInventory, rightInventory);
    const streamedBsl = await streamPairedBslModules({
      leftFiles: leftResolution.files,
      rightFiles: rightResolution.files,
      excludedModuleIds: rootModuleIds,
      changedFormModuleIds,
      customPairs: customBslPairs,
      leftSuppressedUnmatchedPaths: collectBslPathsOwnedBy(metadata.unmatchedLeft, leftManifest),
      rightSuppressedUnmatchedPaths: collectBslPathsOwnedBy(metadata.unmatchedRight, rightManifest),
      leftRawHashes: leftCollection.rawFileHashes,
      rightRawHashes: rightCollection.rawFileHashes,
      leftTextHashes: leftCollection.textHashes,
      rightTextHashes: rightCollection.textHashes,
      leftHashIndex: leftBslHashIndex,
      rightHashIndex: rightBslHashIndex,
      leftRootPath,
      rightRootPath,
      readTextFile: input.io?.readTextFile ?? ((filePath: string) => fs.readFile(filePath, 'utf-8')),
      concurrency: limits.bslReadConcurrency,
      cancellation: input.cancellation,
      session,
      rightSnapshotId,
      registerCandidates: registerExecutableRoutineCandidates,
      onUnmatchedModule: addUnmatchedBslMessage,
    });
    const rootBsl = buildBslProjectionInputs({
      leftModules: rootModules.leftModules,
      rightModules: rootModules.rightModules,
      leftSuppressedUnmatchedPaths: collectBslPathsOwnedBy(metadata.unmatchedLeft, leftManifest),
      rightSuppressedUnmatchedPaths: collectBslPathsOwnedBy(metadata.unmatchedRight, rightManifest),
      leftSources,
      rightSources,
      session,
      rightSnapshotId,
    });
    const bsl = {
      items: [...streamedBsl.items, ...rootBsl.items],
      matchedDiagnostics: new Set([...rootBsl.matchedDiagnostics]),
      candidateFactories: new Map<string, ExecutableCandidateFactory>([
        ...streamedBsl.candidateFactories,
        ...rootBsl.candidateFactories,
      ]),
    };
    guardConfigurationRootBslCandidateFactories({
      candidateFactories: bsl.candidateFactories,
      context: rootModules,
      targetRootPath: leftRootPath,
      sourceRootPath: rightRootPath,
    });
    const rootComposerModules = buildConfigurationRootComposerModuleSnapshots({
      context: rootModules,
      targetRootPath: leftRootPath,
      sourceRootPath: rightRootPath,
      targetSources: leftSources,
      sourceSources: rightSources,
      routineCandidateFactories: bsl.candidateFactories,
    });
    const linkedBslContext = await prepareLinkedDesignerBslContext({
      metadata,
      leftInventory,
      rightInventory,
      leftModules: leftBsl.modules.filter((module) => !rootModuleIds.has(module.identity.moduleId)),
      rightModules: rightBsl.modules.filter((module) => !rootModuleIds.has(module.identity.moduleId)),
      leftSources,
      leftRootPath,
      rightRootPath,
      rightSources,
      rightSnapshotId,
      targetSourceId: LEFT_SOURCE_ID,
      rootConfiguration: linkedDesignerIndex.rootConfiguration,
      formXmlSnapshots: linkedFormXmlCapture.snapshots,
      bslItems: bsl.items,
      candidateFactories: bsl.candidateFactories,
      precomputedLinkedModules: streamedBsl.linkedModules,
    });
    if (input.onProgress) {
      publishProjectionProgress(
        input,
        'bsl',
        buildCompareTreeProjection({
          metadata: partialMetadata,
          bsl: bsl.items,
          messages: [...session.state.messages],
        })
      );
    }
    const linkedModules = [...linkedBslContext.modules, ...rootComposerModules];
    const { eventRoutineDependencies, defaultFormDependencies } = linkedBslContext;
    const rootModuleComparisons = createBslModuleComparisonReferences({
      leftModules: rootModules.leftModules,
      rightModules: rootModules.rightModules,
      leftSources,
      rightSources,
    });
    const bslModuleComparisons = new Map<string, BslModuleComparisonReference>([
      ...streamedBsl.bslModuleComparisons,
      ...rootModuleComparisons,
    ]);
    // Candidate factories and linked snapshots retain the module details they still need.
    leftBsl.modules.length = 0;
    rightBsl.modules.length = 0;
    // Candidate factories retain only sources for matched/mergeable modules.
    // Release the full workspace maps before XML adapter processing.
    leftSources.clear();
    rightSources.clear();
    rootModules.leftModules.length = 0;
    rootModules.rightModules.length = 0;
    leftSources = undefined;
    rightSources = undefined;

    const adapterResults = await buildAdapterCompareResults({
      targetSourceId: LEFT_SOURCE_ID,
      strategy,
      leftInventory,
      rightInventory,
      metadata,
      session,
      cancellation: input.cancellation,
      concurrency: limits.adapterReadConcurrency,
      readTextFile: input.io?.readTextFile,
      linkedDesignerPackages: linkedDesignerIndex.packageReferences,
      wholeObjectCopies: linkedDesignerIndex.wholeObjectCopiesByNodeId,
      linkedModules,
      eventRoutineDependencies,
      defaultFormDependencies,
      ...(input.onProgress
        ? {
            onProgress: (completed: number, total: number, completedResults: readonly AdapterCompareResult[]) => {
              if (completed === 0) {
                publishCompareBuildProgress(input, { phase: 'comparing', completed, total });
                return;
              }
              const projection = buildCompareTreeProjection({
                metadata: partialMetadata,
                bsl: bsl.items,
                adapterResults: completedResults,
                messages: [...session.state.messages],
              });
              publishProjectionProgress(input, 'comparing', projection, completed, total);
            },
          }
        : {}),
    });
    const rootAdapterResult = await compareConfigurationRootModuleArtifacts({
      context: rootModules,
      strategy,
      session,
      leftSnapshotId,
      rightSnapshotId,
      targetRootPath: leftRootPath,
      sourceRootPath: rightRootPath,
    });
    const allAdapterResults = rootAdapterResult ? [...adapterResults, rootAdapterResult] : adapterResults;
    const bound = bindLinkedDesignerPackageNodes({
      results: allAdapterResults,
      packages: linkedDesignerIndex.packageReferences,
      blockedPresenceNodeIds: linkedDesignerIndex.blockedPresenceNodeIds,
    });
    const transitionBound = bindLinkedTemplateTypeTransitionNodes({
      results: bound.results,
      candidates: linkedTemplateTransitions,
      targetRootPath: leftRootPath,
    });
    const projectedAdapterResults = [
      ...transitionBound.results,
      ...(rootPropertiesAdapterResult ? [rootPropertiesAdapterResult] : []),
    ];
    const candidateFactories = new Map<string, ExecutableCandidateFactory>(bsl.candidateFactories);
    for (const result of projectedAdapterResults) {
      result.candidateFactories.forEach((factory, nodeId) => candidateFactories.set(nodeId, factory));
    }
    throwIfCompareCancelled(input.cancellation);
    publishCompareBuildProgress(input, { phase: 'projecting' });
    const projection = buildCompareTreeProjection({
      metadata,
      bsl: [
        ...bsl.items,
        { diagnostics: leftBsl.diagnostics.filter((item) => !bsl.matchedDiagnostics.has(item)) },
        { diagnostics: rightBsl.diagnostics.filter((item) => !bsl.matchedDiagnostics.has(item)) },
      ],
      adapterResults: projectedAdapterResults,
      messages: session.state.messages,
    });
    publishProjectionProgress(input, 'projecting', projection);
    const modulesByTargetPath = mapLinkedModulesByTargetPath(leftRootPath, linkedModules);
    const materializerContext: LinkedDesignerMaterializerContext = {
      targetRootPath: leftRootPath,
      sourceRootPath: rightRootPath,
      targetSourceId: LEFT_SOURCE_ID,
      sourceId: RIGHT_SOURCE_ID,
      rightSnapshotId,
      session,
      candidateFactories,
      packagesByNodeId: bound.packagesByNodeId,
      packageReferencesByNodeId: bound.packageReferencesByNodeId,
      packageManifests: { target: leftManifest, source: rightManifest },
      rootConfigurationStates: linkedDesignerIndex.rootConfigurationStates,
      wholeObjectCopiesByNodeId: linkedDesignerIndex.wholeObjectCopiesByNodeId,
      rootConfiguration: linkedDesignerIndex.rootConfiguration,
      rootProperties: rootPropertiesHostContext,
      formModules: linkedModules.filter((module) => module.moduleId.includes('.Form.') || module.moduleId.startsWith('CommonForm.')),
      modulesByTargetPath,
      formXmlSnapshots: linkedFormXmlCapture.snapshots,
      formXmlSnapshotIssues: linkedFormXmlCapture.issues,
      formReferenceOwnerSnapshots: linkedFormXmlCapture.referenceOwners,
      formReferenceOwnerSnapshotIssues: linkedFormXmlCapture.referenceOwnerIssues,
      formReferenceOwnerReferences: linkedFormXmlCapture.referenceOwnerReferences,
      formReferenceOwnerReferenceIssues: linkedFormXmlCapture.referenceOwnerIssues,
      eventRoutineDependencies,
      defaultFormDependencies,
      formXmlModuleByTargetPath: buildFormXmlModulePathMap(metadata, linkedModules, leftInventory),
      expectedFormModuleHashes: new Map(linkedModules.filter((module) => module.targetHash && module.targetMissing !== true).map((module) => [module.moduleId, module.targetHash!])),
      templateTypeTransitionsByNodeId: transitionBound.transitionsByNodeId,
    };
    return {
      session,
      projection,
      candidateFactories,
      mergeableNodeIds: [...candidateFactories.keys(), ...(rootPropertiesHostContext ? [...rootPropertiesHostContext.selectionsByNodeId.keys()] : [])],
      bslModuleComparisons,
      visualArtifactComparisons: collectVisualArtifactComparisons({ root: projection.root, leftRootPath, rightRootPath }),
      customPairs: [...(input.customPairs ?? [])],
      availablePairTargets: availablePairTargetsFromMetadata(leftMetadata, rightMetadata),
      materializeSelection: (nodeIds) => materializeLinkedDesignerSelection(materializerContext, nodeIds),
    };
  } catch (error) {
    leftSources?.clear();
    rightSources?.clear();
    session.dispose();
    throw error;
  }
}

function publishProjectionProgress(
  options: ConfigurationCompareInput,
  phase: CompareBuildProgress['phase'],
  projection: CompareTreeProjection,
  completed?: number,
  total?: number
): void {
  if (!options.onProgress) {
    return;
  }
  publishCompareBuildProgress(options, {
    phase,
    ...(completed === undefined ? {} : { completed }),
    ...(total === undefined ? {} : { total }),
    projection: createReadOnlyCompareProjection(projection),
  });
}

function throwIfCompareCancelledAndDispose(
  cancellation: CompareCancellationToken | undefined,
  session: CompareSession
): void {
  try {
    throwIfCompareCancelled(cancellation);
  } catch (error) {
    session.dispose();
    throw error;
  }
}

function collectBslManifestPaths(manifest: ConfigurationFileManifest): string[] {
  return manifest.entries
    .filter((entry) => entry.artifactKindHint === 'bslModule')
    .map((entry) => entry.filePath)
    .sort((left, right) => left.localeCompare(right));
}

function collectBslReadPaths(input: {
  readonly manifest: ConfigurationFileManifest;
  readonly matchedOwnerObjectIds: ReadonlySet<string>;
  readonly analysisPaths: ReadonlySet<string>;
  readonly deferredPackagePaths: ReadonlySet<string>;
}): ReadonlySet<string> {
  const result = new Set(input.analysisPaths);
  for (const entry of input.manifest.entries) {
    if (entry.artifactKindHint === 'bslModule'
      && input.matchedOwnerObjectIds.has(entry.ownerObjectId)
      && !input.deferredPackagePaths.has(entry.filePath)) {
      result.add(entry.filePath);
    }
  }
  return result;
}

function collectChangedFormModuleIds(
  matches: readonly { left: MetadataIdentity; right: MetadataIdentity }[],
  leftInventory: { readonly objectsByDescriptorPath: ReadonlyMap<string, import('./inventory/configurationInventory').MetadataObjectUnit>; readonly artifactsByObjectId: ReadonlyMap<string, import('./inventory/configurationInventory').ArtifactUnit[]> },
  rightInventory: { readonly objectsByDescriptorPath: ReadonlyMap<string, import('./inventory/configurationInventory').MetadataObjectUnit>; readonly artifactsByObjectId: ReadonlyMap<string, import('./inventory/configurationInventory').ArtifactUnit[]> },
): Set<string> {
  const changed = new Set<string>();
  for (const { left, right } of matches) {
    if (left.metadataType !== right.metadataType || left.qualifiedName !== right.qualifiedName) {
      continue;
    }
    if (left.metadataType !== 'Form' && left.metadataType !== 'CommonForm') {
      continue;
    }
    const leftObj = findInventoryObjectByDescriptor(leftInventory as Parameters<typeof findInventoryObjectByDescriptor>[0], left.filePath);
    const rightObj = findInventoryObjectByDescriptor(rightInventory as Parameters<typeof findInventoryObjectByDescriptor>[0], right.filePath);
    const leftForms = leftObj ? (leftInventory.artifactsByObjectId.get(leftObj.objectId) ?? []).filter((a) => a.kind === 'formXml') : [];
    const rightForms = rightObj ? (rightInventory.artifactsByObjectId.get(rightObj.objectId) ?? []).filter((a) => a.kind === 'formXml') : [];
    if (leftForms.length !== 1 || rightForms.length !== 1 || leftForms[0]!.contentHash !== rightForms[0]!.contentHash) {
      changed.add(`${left.qualifiedName}.FormModule`);
    }
  }
  return changed;
}

function collectMatchedFormModuleIds(
  matches: readonly { left: MetadataIdentity; right: MetadataIdentity }[]
): Set<string> {
  const moduleIds = new Set<string>();
  for (const { left, right } of matches) {
    if (left.metadataType !== right.metadataType || left.qualifiedName !== right.qualifiedName) {
      continue;
    }
    if (left.metadataType === 'Form' || left.metadataType === 'CommonForm') {
      moduleIds.add(`${left.qualifiedName}.FormModule`);
    }
  }
  return moduleIds;
}

function buildBslProjectionInputs(input: {
  leftModules: readonly BslModuleIndexEntry[];
  rightModules: readonly BslModuleIndexEntry[];
  leftSuppressedUnmatchedPaths: ReadonlySet<string>;
  rightSuppressedUnmatchedPaths: ReadonlySet<string>;
  leftSources: ReadonlyMap<string, string>;
  rightSources: ReadonlyMap<string, string>;
  session: CompareSession;
  rightSnapshotId: string;
}): {
  items: BslRoutineDiffProjectionInput[];
  matchedDiagnostics: Set<BslModuleDiagnostic>;
  candidateFactories: Map<string, ExecutableCandidateFactory>;
} {
  const leftByModuleId = groupModulesById(input.leftModules);
  const rightByModuleId = groupModulesById(input.rightModules);
  const moduleIds = new Set([...leftByModuleId.keys(), ...rightByModuleId.keys()]);
  const projections: BslRoutineDiffProjectionInput[] = [];
  const matchedDiagnostics = new Set<BslModuleDiagnostic>();
  const candidateFactories = new Map<string, ExecutableCandidateFactory>();

  for (const moduleId of [...moduleIds].sort(compareCodeUnits)) {
    const leftMatches = leftByModuleId.get(moduleId) ?? [];
    const rightMatches = rightByModuleId.get(moduleId) ?? [];

    if (leftMatches.length === 1 && rightMatches.length === 1) {
      const left = leftMatches[0];
      const right = rightMatches[0];
      const diff = diffBslModules({ left, right });
      const candidateFactoriesForModule = new Map<string, ExecutableCandidateFactory>();
      const blockedRoutineReasons = registerExecutableRoutineCandidates({
        left,
        right,
        diff,
        leftSource: input.leftSources.get(left.identity.filePath),
        rightSource: input.rightSources.get(right.identity.filePath),
        rightSnapshotId: input.rightSnapshotId,
        candidateFactories: candidateFactoriesForModule,
      });
      candidateFactoriesForModule.forEach((factory, nodeId) =>
        candidateFactories.set(nodeId, factory)
      );
      projections.push({
        diff,
        targetFilePath: left.identity.filePath,
        mergeableRoutineIds: [...candidateFactoriesForModule.keys()],
        blockedRoutineReasons,
      });
      left.diagnostics.forEach((diagnostic) => matchedDiagnostics.add(diagnostic));
      right.diagnostics.forEach((diagnostic) => matchedDiagnostics.add(diagnostic));
      continue;
    }

    if (leftMatches.length === 1 && rightMatches.length === 0
      && input.leftSuppressedUnmatchedPaths.has(normalizeAbsolutePath(leftMatches[0]!.identity.filePath))) {
      continue;
    }
    if (rightMatches.length === 1 && leftMatches.length === 0
      && input.rightSuppressedUnmatchedPaths.has(normalizeAbsolutePath(rightMatches[0]!.identity.filePath))) {
      continue;
    }
    addUnmatchedBslMessage(input.session, moduleId, leftMatches, rightMatches);
  }

  return { items: projections, matchedDiagnostics, candidateFactories };
}

function collectBslPathsOwnedBy(
  identities: readonly MetadataIdentity[],
  manifest: ConfigurationFileManifest,
): ReadonlySet<string> {
  const result = new Set<string>();
  for (const identity of identities) {
    const object = manifest.objectsByDescriptorPath.get(metadataDescriptorPathKey(identity.filePath));
    if (!object) {continue;}
    for (const entry of manifest.entriesByOwnerObjectId.get(object.objectId) ?? []) {
      if (entry.artifactKindHint === 'bslModule') {result.add(normalizeAbsolutePath(entry.filePath));}
    }
  }
  return result;
}

function groupModulesById(
  modules: readonly BslModuleIndexEntry[]
): Map<string, BslModuleIndexEntry[]> {
  const grouped = new Map<string, BslModuleIndexEntry[]>();
  for (const module of modules) {
    const items = grouped.get(module.identity.moduleId);
    if (items) {
      items.push(module);
    } else {
      grouped.set(module.identity.moduleId, [module]);
    }
  }

  return grouped;
}

function addUnmatchedBslMessage(
  session: CompareSession,
  moduleId: string,
  leftMatches: readonly BslModuleIndexEntry[],
  rightMatches: readonly BslModuleIndexEntry[]
): void {
  const message = createUnmatchedBslMessage(moduleId, leftMatches, rightMatches);
  session.addMessage(message);
}

function createUnmatchedBslMessage(
  moduleId: string,
  leftMatches: readonly BslModuleIndexEntry[],
  rightMatches: readonly BslModuleIndexEntry[]
): CompareMessage {
  const side = leftMatches.length > 0 ? 'left' : 'right';
  const sourceId = side === 'left' ? LEFT_SOURCE_ID : RIGHT_SOURCE_ID;
  const pathSource = leftMatches[0] ?? rightMatches[0];
  const code =
    leftMatches.length === 0
      ? 'BSL_MODULE_RIGHT_ONLY'
      : rightMatches.length === 0
        ? 'BSL_MODULE_LEFT_ONLY'
        : 'BSL_MODULE_AMBIGUOUS';
  const suggestedAction =
    code === 'BSL_MODULE_AMBIGUOUS'
      ? `BSL module ${moduleId} has ambiguous matches.`
      : `BSL module ${moduleId} has no matching module on the other side.`;

  return {
    severity: code === 'BSL_MODULE_AMBIGUOUS' ? 'error' : 'warning',
    code,
    phase: 'compare',
    sourceId,
    nodeId: moduleId,
    path: pathSource?.identity.filePath,
    blocking: code === 'BSL_MODULE_AMBIGUOUS',
    suggestedAction,
  };
}
