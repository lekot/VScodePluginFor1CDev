import type { ConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import type { ConfigurationId } from '../services/configurationSession/types';

import { compareCodeUnits } from '../utils/compareCodeUnits';
import type { CompareTreeNode, CompareTreeStats } from './compareTreeTypes';
import type { CompareBuildOptions } from './compareProgress';
import type { CompareTreeProjection } from './projection/compareTreeProjection';
import { listCanonicalBslModuleComparisonNodeIds, resolveVerifiedBslModuleComparison, type BslModuleComparisonReference, type BslModuleComparisonResolution } from './bsl/bslModuleComparison';
import { listVisualArtifactDiffKinds, resolveVisualArtifactComparison, type VisualArtifactComparisonReference, type VisualArtifactComparisonResolution, type VisualArtifactDiffKind } from './visualArtifactComparison';
import { CompareSession } from './domain/compareSession';
import type { CompareMessage, CustomMetadataPair } from './domain/compareContracts';
import {
  addCustomPairToList,
  removeCustomPairFromList,
  type PairPickCandidate,
} from './customPairing';
import {
  createMergePreview,
  validateMergePreflight,
  type MergeCandidate,
  type MergePreview,
  type PreflightResult,
} from './merge/mergePlanner';
import {
  executeBslMergePreview,
  type MergeExecutionResult,
  type MergeExecutorInput,
} from './merge/mergeExecutor';
import { validateSemanticXmlCandidates } from './merge/semanticXmlPreviewValidation';
import { runWithPreviewMaterializationCache } from './merge/previewMaterializationScope';
import { isConfigurationCompareCancelled } from './compareCancellation';
import {
  buildBackupAndRollbackPlans,
  buildNodeIndex,
  currentSnapshotIds,
  currentTargetHashes,
  isDefined,
  markAppliedNodesInProjection,
  previewHasDestructiveOperations,
  previewOperationIsDestructive,
  safeRelativePreviewPath,
} from './configurationCompareWorkspaceHelpers';
import {
  cancelledRefreshDiagnostic,
  redactConfigurationCompareDiagnostic,
  configurationCompareWorkspaceDiagnostic as diagnostic,
} from './configurationCompareWorkspaceDiagnostics';

const LEFT_SOURCE_ID = 'left-source';
export type CompareJoinStrategy = 'left' | 'right' | 'full';

export interface ConfigCompareWebviewPayload {
  root: CompareTreeNode;
  stats: CompareTreeStats;
  sourceRoots: {
    left: string;
    right: string;
  };
  locked: boolean;
  strategy?: CompareJoinStrategy;
  comparisonInfo?: ConfigurationCompareInfo;
  bslModuleDiffNodeIds?: string[];
  visualDiffNodes?: Record<string, VisualArtifactDiffKind>;
  customPairs?: readonly CustomMetadataPair[];
}

export interface ConfigurationCompareInfo {
  mode: 'extension';
  targetLabel: string;
  sourceLabel: string;
  limitations: readonly string[];
}

export interface WorkspaceSelectionState {
  selectedNodeIds: string[];
  executableNodeIds: string[];
  canCreatePreview: boolean;
  diagnostics: CompareMessage[];
}

export interface WorkspacePreviewItemDto {
  nodeId: string;
  label: string;
  kind: string;
  status: CompareTreeNode['status'];
  destructive?: boolean;
  previewPath?: string;
  previewEffect?: 'create' | 'replace' | 'delete';
}

export interface WorkspacePreviewDto {
  previewId: string;
  summary: string;
  operationCount: number;
  destructiveCount: number;
  items: WorkspacePreviewItemDto[];
  diagnostics: CompareMessage[];
}

export type WorkspacePreviewResult =
  | {
      ok: true;
      preview: WorkspacePreviewDto;
      diagnostics: [];
    }
  | {
      ok: false;
      diagnostics: CompareMessage[];
    };

export type WorkspaceApprovalResult =
  | {
      ok: true;
      preview: WorkspacePreviewDto;
      diagnostics: [];
    }
  | {
      ok: false;
      diagnostics: CompareMessage[];
    };

export type WorkspaceExecutionResult =
  | {
      ok: true;
      result: MergeExecutionResult;
      payload: ConfigCompareWebviewPayload;
      locked: boolean;
      refreshed?: boolean;
      diagnostics: CompareMessage[];
    }
  | {
      ok: false;
      locked: boolean;
      diagnostics: CompareMessage[];
      result?: MergeExecutionResult;
    };

export interface WorkspaceExecutionOptions {
  destructiveConfirmed?: boolean;
  /** Re-run full compare refresh immediately after merge commit (default: false). */
  refreshAfterExecute?: boolean;
}

export type WorkspaceRefreshResult =
  | {
      ok: true;
      payload: ConfigCompareWebviewPayload;
      locked: false;
      diagnostics: [];
    }
  | {
      ok: false;
      payload: ConfigCompareWebviewPayload;
      locked: boolean;
      diagnostics: CompareMessage[];
    };

export type WorkspaceStrategyResult =
  | {
      ok: true;
      payload: ConfigCompareWebviewPayload;
      diagnostics: [];
    }
  | {
      ok: false;
      payload: ConfigCompareWebviewPayload;
      diagnostics: CompareMessage[];
    };

export type ExecutableCandidateFactoryResult =
  | {
      ok: true;
      candidate: MergeCandidate;
    }
  | {
      ok: false;
      diagnostics: CompareMessage[];
    };

export type ExecutableCandidateFactory = () => Promise<ExecutableCandidateFactoryResult>;
export type WorkspaceSelectionMaterializer = (nodeIds: readonly string[]) => Promise<{ ok: true; candidates: readonly MergeCandidate[] } | { ok: false; diagnostics: CompareMessage[] }>;

export interface ConfigurationCompareWorkspaceState {
  session: CompareSession;
  projection: CompareTreeProjection;
  candidateFactories: ReadonlyMap<string, ExecutableCandidateFactory>;
  materializeSelection?: WorkspaceSelectionMaterializer;
  mergeableNodeIds?: readonly string[];
  comparisonInfo?: ConfigurationCompareInfo;
  bslModuleComparisons?: ReadonlyMap<string, BslModuleComparisonReference>;
  visualArtifactComparisons?: ReadonlyMap<string, VisualArtifactComparisonReference>;
  customPairs?: readonly CustomMetadataPair[];
  availablePairTargets?: { left: readonly PairPickCandidate[]; right: readonly PairPickCandidate[] };
}

export interface ConfigurationCompareWorkspaceInput extends ConfigurationCompareWorkspaceState {
  leftRootPath: string;
  rightRootPath: string;
  createdAt?: Date;
  backupRootPath: string;
  mutationEngine?: ConfigurationMutationEngine;
  configurationId?: ConfigurationId;
  refreshWorkspace?: (strategy: CompareJoinStrategy, options?: CompareBuildOptions, customPairs?: readonly CustomMetadataPair[]) => Promise<ConfigurationCompareWorkspaceState>;
  createPreview?: typeof createMergePreview;
  validatePreflight?: typeof validateMergePreflight;
  executeMerge?: (input: MergeExecutorInput) => Promise<MergeExecutionResult>;
}

interface PreviewRecord {
  preview: MergePreview;
  redacted: WorkspacePreviewDto;
  selectedNodeIds: readonly string[];
  approved: boolean;
}

export class ConfigurationCompareWorkspace {
  private session: CompareSession;
  private projection: CompareTreeProjection;
  private readonly leftRootPath: string;
  private readonly rightRootPath: string;
  private readonly createdAt: Date;
  private readonly backupRootPath: string;
  private readonly mutationEngine?: ConfigurationMutationEngine;
  private readonly configurationId?: ConfigurationId;
  private readonly refreshWorkspace?: (strategy: CompareJoinStrategy, options?: CompareBuildOptions, customPairs?: readonly CustomMetadataPair[]) => Promise<ConfigurationCompareWorkspaceState>;
  private readonly createPreview: typeof createMergePreview;
  private readonly validatePreflight: typeof validateMergePreflight;
  private readonly executeMerge: (input: MergeExecutorInput) => Promise<MergeExecutionResult>;
  private readonly previewRecords = new Map<string, PreviewRecord>();
  private candidateFactories: Map<string, ExecutableCandidateFactory>;
  private materializeSelection?: WorkspaceSelectionMaterializer;
  private mergeableNodeIds: string[] = [];
  private nodesById = new Map<string, CompareTreeNode>();
  private comparisonInfo?: ConfigurationCompareInfo;
  private bslModuleComparisons: ReadonlyMap<string, BslModuleComparisonReference> = new Map();
  private visualArtifactComparisons: ReadonlyMap<string, VisualArtifactComparisonReference> = new Map();
  private customPairs: CustomMetadataPair[] = [];
  private committedCustomPairs: CustomMetadataPair[] = [];
  private availablePairTargets: { left: readonly PairPickCandidate[]; right: readonly PairPickCandidate[] } = { left: [], right: [] };
  private selectionRevision = 0;
  private previewCounter = 0;
  private disposed = false;
  private locked = false;
  private retryableCompareRefreshLock = false;
  private refreshGeneration = 0;
  private committedStrategy: CompareJoinStrategy = 'right';
  private strategy: CompareJoinStrategy = 'right';

  constructor(input: ConfigurationCompareWorkspaceInput) {
    this.session = input.session;
    this.projection = input.projection;
    this.leftRootPath = input.leftRootPath;
    this.rightRootPath = input.rightRootPath;
    this.createdAt = input.createdAt ?? new Date();
    this.backupRootPath = input.backupRootPath;
    this.mutationEngine = input.mutationEngine;
    this.configurationId = input.configurationId;
    this.refreshWorkspace = input.refreshWorkspace;
    this.createPreview = input.createPreview ?? createMergePreview;
    this.validatePreflight = input.validatePreflight ?? validateMergePreflight;
    this.executeMerge = input.executeMerge ?? executeBslMergePreview;
    this.candidateFactories = new Map();
    this.applyWorkspaceState(input);
  }

  get payload(): ConfigCompareWebviewPayload {
    return {
      root: this.projection.root,
      stats: this.projection.stats,
      sourceRoots: {
        left: this.leftRootPath,
        right: this.rightRootPath,
      },
      locked: this.locked,
      strategy: this.strategy,
      comparisonInfo: this.comparisonInfo,
      bslModuleDiffNodeIds: this.listBslModuleComparisonNodeIds(),
      visualDiffNodes: this.listVisualArtifactDiffNodes(),
      customPairs: this.customPairs.map((pair) => ({ ...pair })),
    };
  }

  getCustomPairs(): CustomMetadataPair[] {
    return this.customPairs.map((pair) => ({ ...pair }));
  }

  getAvailablePairCandidates(): { left: readonly PairPickCandidate[]; right: readonly PairPickCandidate[] } {
    return {
      left: [...this.availablePairTargets.left],
      right: [...this.availablePairTargets.right],
    };
  }

  async addCustomPair(pair: CustomMetadataPair, options?: CompareBuildOptions): Promise<WorkspaceStrategyResult> {
    return this.updateCustomPairs((pairs) => addCustomPairToList(pairs, pair), options);
  }

  async removeCustomPair(pair: CustomMetadataPair, options?: CompareBuildOptions): Promise<WorkspaceStrategyResult> {
    return this.updateCustomPairs((pairs) => removeCustomPairFromList(pairs, pair), options);
  }

  private async updateCustomPairs(
    update: (pairs: readonly CustomMetadataPair[]) => CustomMetadataPair[],
    options?: CompareBuildOptions
  ): Promise<WorkspaceStrategyResult> {
    if (this.comparisonInfo?.mode === 'extension') {
      return {
        ok: false,
        payload: this.payload,
        diagnostics: [diagnostic('CONFIG_COMPARE_CUSTOM_PAIR_UNSUPPORTED', 'Ручное сопоставление объектов пока доступно только для сравнения конфигураций CF↔CF.')],
      };
    }
    const unavailable = this.disposed || (this.locked && !this.retryableCompareRefreshLock)
      ? this.unavailableDiagnostic()
      : undefined;
    if (unavailable) {
      return { ok: false, payload: this.payload, diagnostics: [unavailable] };
    }
    this.customPairs = update(this.customPairs);
    const result = await this.refresh(options);
    return result.ok
      ? { ok: true, payload: result.payload, diagnostics: [] }
      : { ok: false, payload: this.payload, diagnostics: result.diagnostics };
  }

  listVisualArtifactDiffNodes(): Record<string, VisualArtifactDiffKind> {
    if (this.disposed || this.locked || this.visualArtifactComparisons.size === 0) { return {}; }
    return listVisualArtifactDiffKinds(this.projection.root, this.visualArtifactComparisons);
  }

  async resolveVisualArtifactComparison(nodeId: string): Promise<VisualArtifactComparisonResolution> {
    if (this.unavailableDiagnostic()) { return { ok: false, message: 'Обновите сравнение перед открытием визуального сравнения.' }; }
    return resolveVisualArtifactComparison({ nodeId, reference: this.visualArtifactComparisons.get(nodeId), leftRootPath: this.leftRootPath, rightRootPath: this.rightRootPath });
  }

  listBslModuleComparisonNodeIds(): string[] {
    if (this.disposed || this.locked || this.bslModuleComparisons.size === 0) {
      return [];
    }
    return listCanonicalBslModuleComparisonNodeIds(this.projection.root, this.bslModuleComparisons);
  }

  async resolveBslModuleComparison(nodeId: string): Promise<BslModuleComparisonResolution> {
    const unavailable = this.unavailableDiagnostic();
    if (unavailable) {
      return { ok: false, message: 'Обновите сравнение перед открытием файла модуля.' };
    }
    const reference = this.bslModuleComparisons.get(nodeId);
    const session = this.session;
    const projection = this.projection;
    return resolveVerifiedBslModuleComparison({
      nodeId,
      reference,
      root: projection.root,
      leftRootPath: this.leftRootPath,
      rightRootPath: this.rightRootPath,
      isCurrent: () => {
        const currentModule = this.nodesById.get(nodeId);
        return !this.unavailableDiagnostic() &&
          this.session === session &&
          this.projection === projection &&
          this.bslModuleComparisons.get(nodeId) === reference &&
          currentModule?.kind === 'bslModule';
      },
    });
  }

  selectNodeIds(nodeIds: readonly string[]): WorkspaceSelectionState {
    this.selectionRevision += 1;
    const mergeableNodeIds = new Set(this.availableMergeableNodeIds());
    const executableNodeIds = nodeIds.filter((nodeId) => mergeableNodeIds.has(nodeId));
    const diagnostics =
      executableNodeIds.length > 0 && executableNodeIds.length === nodeIds.length
        ? []
        : [
            diagnostic(
              'CONFIG_COMPARE_SINGLE_EXECUTABLE_REQUIRED',
              'Выберите один или несколько исполняемых узлов сравнения перед построением preview.'
            ),
          ];

    return {
      selectedNodeIds: [...nodeIds],
      executableNodeIds,
      canCreatePreview: diagnostics.length === 0,
      diagnostics,
    };
  }

  listMergeableNodeIds(): string[] {
    return this.disposed ? [] : this.availableMergeableNodeIds().sort(compareCodeUnits);
  }

  async setStrategy(
    strategy: CompareJoinStrategy,
    options?: CompareBuildOptions
  ): Promise<WorkspaceStrategyResult> {
    const unavailable =
      this.disposed || (this.locked && !this.retryableCompareRefreshLock)
      ? this.unavailableDiagnostic()
      : undefined;
    if (unavailable) {
      return { ok: false, payload: this.payload, diagnostics: [unavailable] };
    }

    this.strategy = strategy;
    const refreshResult = await this.refresh(options);
    return refreshResult.ok
      ? { ok: true, payload: refreshResult.payload, diagnostics: [] }
      : { ok: false, payload: this.payload, diagnostics: refreshResult.diagnostics };
  }

  async createPreviewForNodeIds(nodeIds: readonly string[]): Promise<WorkspacePreviewResult> {
    const unavailable = this.unavailableDiagnostic();
    if (unavailable) {
      return { ok: false, diagnostics: [unavailable] };
    }

    if (nodeIds.length === 0) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_SINGLE_EXECUTABLE_REQUIRED',
            'Выберите один или несколько исполняемых узлов сравнения перед построением preview.'
          ),
        ],
      };
    }

    const mergeableNodeIds = new Set(this.availableMergeableNodeIds());
    const unknownNodeIds = nodeIds.filter((nodeId) => !mergeableNodeIds.has(nodeId));
    if (unknownNodeIds.length > 0) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            nodeIds.length > 1
              ? 'CONFIG_COMPARE_SINGLE_EXECUTABLE_REQUIRED'
              : 'CONFIG_COMPARE_UNKNOWN_SELECTION',
            nodeIds.length > 1
              ? 'Выберите только исполняемые узлы сравнения перед построением preview.'
              : 'Selected compare node is not registered as an executable host-side merge candidate.',
            unknownNodeIds[0]
          ),
        ],
      };
    }

    const session = this.session;
    const materializationRevision = ++this.selectionRevision;
    const prepared = await runWithPreviewMaterializationCache(async () => {
      let candidates: MergeCandidate[];
      if (this.materializeSelection) {
        const result = await this.materializeSelection(nodeIds);
        const stale = this.materializationContextDiagnostic(session, materializationRevision);
        if (stale) {
          return { ok: false as const, diagnostics: [stale] };
        }
        if (!result.ok) {
          return { ok: false as const, diagnostics: result.diagnostics.map(redactConfigurationCompareDiagnostic) };
        }
        candidates = [...result.candidates];
        if (candidates.length === 0) {
          return {
            ok: false as const,
            diagnostics: [
              diagnostic(
                'CONFIG_COMPARE_EMPTY_SELECTION',
                'Для выбранных объектов не создано операций preview.'
              ),
            ],
          };
        }
      } else {
        const materialized = await this.materializeLegacyCandidates(nodeIds);
        const stale = this.materializationContextDiagnostic(session, materializationRevision);
        if (stale) {
          return { ok: false as const, diagnostics: [stale] };
        }
        if (!materialized.ok) {
          return { ok: false as const, diagnostics: materialized.diagnostics };
        }
        candidates = materialized.candidates;
      }

      const semanticDiagnostics = await validateSemanticXmlCandidates(candidates, this.leftRootPath);
      const stale = this.materializationContextDiagnostic(session, materializationRevision);
      if (stale) {
        return { ok: false as const, diagnostics: [stale] };
      }
      if (semanticDiagnostics.length > 0) {
        return { ok: false as const, diagnostics: semanticDiagnostics.map(redactConfigurationCompareDiagnostic) };
      }
      return { ok: true as const, candidates };
    });
    if (!prepared.ok) {
      return prepared;
    }
    const candidates = prepared.candidates;

    const previewId = this.nextPreviewId();
    const validation = this.createPreview({
      session,
      previewId,
      targetSourceId: LEFT_SOURCE_ID,
      snapshotIds: currentSnapshotIds(session),
      createdAt: this.createdAt.toISOString(),
      candidates,
      currentTargetHashes: currentTargetHashes(candidates),
    });

    if (!validation.ok) {
      return { ok: false, diagnostics: validation.diagnostics.map(redactConfigurationCompareDiagnostic) };
    }

    const redacted = this.redactPreview(validation.preview);
    this.previewRecords.set(previewId, {
      preview: validation.preview,
      redacted,
      selectedNodeIds: [...nodeIds],
      approved: false,
    });

    return {
      ok: true,
      preview: redacted,
      diagnostics: [],
    };
  }

  approvePreview(previewId: string): WorkspaceApprovalResult {
    const unavailable = this.unavailableDiagnostic();
    if (unavailable) {
      return { ok: false, diagnostics: [unavailable] };
    }

    const record = this.previewRecords.get(previewId);
    if (!record) {
      return {
        ok: false,
        diagnostics: [diagnostic('CONFIG_COMPARE_PREVIEW_NOT_FOUND', 'Preview недоступен.')],
      };
    }

    try {
      this.session.approvePreview(previewId);
    } catch (error) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_PREVIEW_APPROVE_FAILED',
            error instanceof Error ? error.message : String(error)
          ),
        ],
      };
    }

    record.approved = true;
    return {
      ok: true,
      preview: record.redacted,
      diagnostics: [],
    };
  }

  async executeApprovedPreview(
    previewId: string,
    options: WorkspaceExecutionOptions = {}
  ): Promise<WorkspaceExecutionResult> {
    const unavailable = this.unavailableDiagnostic();
    if (unavailable) {
      return { ok: false, locked: this.locked, diagnostics: [unavailable] };
    }

    const record = this.previewRecords.get(previewId);
    if (!record) {
      return {
        ok: false,
        locked: this.locked,
        diagnostics: [diagnostic('CONFIG_COMPARE_PREVIEW_NOT_FOUND', 'Preview недоступен.')],
      };
    }
    if (!record.approved) {
      return {
        ok: false,
        locked: this.locked,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_PREVIEW_NOT_APPROVED',
            'Подтвердите текущий preview перед выполнением.'
          ),
        ],
      };
    }
    if (previewHasDestructiveOperations(record.preview) && options.destructiveConfirmed !== true) {
      return {
        ok: false,
        locked: this.locked,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_DESTRUCTIVE_CONFIRMATION_REQUIRED',
            'Merge содержит destructive-операции. Подтвердите выполнение повторно.'
          ),
        ],
      };
    }

    const preflight = this.buildPreflight(record.preview);
    if (!preflight.ok) {
      return {
        ok: false,
        locked: this.locked,
        diagnostics: preflight.diagnostics.map(redactConfigurationCompareDiagnostic),
      };
    }

    const result = await this.executeMerge({
      session: this.session,
      preflight,
      mutationEngine: this.mutationEngine,
      configurationId: this.configurationId,
    });
    const executionDiagnostics = result.diagnostics.map(redactConfigurationCompareDiagnostic);
    const ok = result.receipt
      ? result.receipt.status === 'committed'
      : result.failed.length === 0;
    if (!ok) {
      const mutationStatus = result.receipt?.status ?? result.mutationFailure?.status;
      if (mutationStatus === 'recoveryRequired' || mutationStatus === 'inDoubt') {
        this.locked = true;
        this.retryableCompareRefreshLock = false;
        this.invalidateVolatileState();
      }
      const backupPaths = result.backupPaths.length > 0
        ? result.backupPaths
        : result.failed.map((failure) => failure.backupPath).filter(isDefined);
      return {
        ok: false,
        locked: this.locked,
        diagnostics: executionDiagnostics,
        result: {
          ...result,
          backupPaths,
        },
      };
    }

    if (options.refreshAfterExecute === true) {
      const refreshResult = await this.refresh();
      if (!refreshResult.ok) {
        return {
          ok: true,
          result,
          payload: this.payload,
          locked: true,
          refreshed: false,
          diagnostics: [...executionDiagnostics, ...refreshResult.diagnostics],
        };
      }
      return {
        ok: true,
        result,
        payload: this.payload,
        locked: this.locked,
        refreshed: true,
        diagnostics: executionDiagnostics,
      };
    }

    this.previewRecords.clear();
    this.selectionRevision += 1;
    const appliedNodeIds = new Set([
      ...record.selectedNodeIds,
      ...record.preview.operations.map((operation) => operation.nodeId),
    ]);
    const { projection, clearedNodeIds } = markAppliedNodesInProjection(this.projection, appliedNodeIds);
    this.projection = projection;
    for (const id of clearedNodeIds) {
      this.candidateFactories.delete(id);
    }
    this.mergeableNodeIds = this.mergeableNodeIds.filter((id) => !clearedNodeIds.has(id));
    this.nodesById = buildNodeIndex(this.projection.root);

    return {
      ok: true,
      result,
      payload: this.payload,
      locked: this.locked,
      refreshed: false,
      diagnostics: executionDiagnostics,
    };
  }

  async refresh(options?: CompareBuildOptions): Promise<WorkspaceRefreshResult> {
    const unavailable = this.disposed
      ? diagnostic('CONFIG_COMPARE_WORKSPACE_DISPOSED', 'Workspace сравнения закрыт.')
      : undefined;
    if (unavailable) {
      return { ok: false, payload: this.payload, locked: true, diagnostics: [unavailable] };
    }

    const refreshGeneration = ++this.refreshGeneration;
    this.previewRecords.clear();
    const retryableCompareRefresh = !this.locked || this.retryableCompareRefreshLock;
    this.locked = true;
    if (!this.refreshWorkspace) {
      this.locked = true;
      this.retryableCompareRefreshLock = false;
      this.strategy = this.committedStrategy;
      this.customPairs = [...this.committedCustomPairs];
      return {
        ok: false,
        payload: this.payload,
        locked: true,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_REFRESH_UNAVAILABLE',
            'Refresh workspace сравнения недоступен в этом контексте.'
          ),
        ],
      };
    }
    if (retryableCompareRefresh) {
      this.retryableCompareRefreshLock = true;
    }
    try {
      const refreshed = await this.refreshWorkspace(this.strategy, options, this.customPairs);
      if (this.disposed) {
        refreshed.session.dispose();
        return {
          ok: false,
          payload: this.payload,
          locked: true,
          diagnostics: [
            diagnostic('CONFIG_COMPARE_WORKSPACE_DISPOSED', 'Workspace сравнения закрыт.'),
          ],
        };
      }
      if (refreshGeneration !== this.refreshGeneration) {
        refreshed.session.dispose();
        return {
          ok: false,
          payload: this.payload,
          locked: this.locked,
          diagnostics: [cancelledRefreshDiagnostic()],
        };
      }
      if (options?.cancellation?.isCancellationRequested) {
        refreshed.session.dispose();
        this.locked = true;
        this.strategy = this.committedStrategy;
        this.customPairs = [...this.committedCustomPairs];
        this.retryableCompareRefreshLock = retryableCompareRefresh;
        return {
          ok: false,
          payload: this.payload,
          locked: true,
          diagnostics: [cancelledRefreshDiagnostic()],
        };
      }
      const previousSession = this.session;
      this.applyWorkspaceState(refreshed);
      this.committedStrategy = this.strategy;
      this.committedCustomPairs = [...this.customPairs];
      previousSession.dispose();
      this.locked = false;
      this.retryableCompareRefreshLock = false;
      return {
        ok: true,
        payload: this.payload,
        locked: false,
        diagnostics: [],
      };
    } catch (error) {
      if (this.disposed) {
        return {
          ok: false,
          payload: this.payload,
          locked: true,
          diagnostics: [
            diagnostic('CONFIG_COMPARE_WORKSPACE_DISPOSED', 'Workspace сравнения закрыт.'),
          ],
        };
      }
      if (refreshGeneration !== this.refreshGeneration) {
        return {
          ok: false,
          payload: this.payload,
          locked: this.locked,
          diagnostics: [cancelledRefreshDiagnostic()],
        };
      }
      this.locked = true;
      this.retryableCompareRefreshLock = retryableCompareRefresh;
      if (options?.cancellation?.isCancellationRequested || isConfigurationCompareCancelled(error)) {
        this.strategy = this.committedStrategy;
        this.customPairs = [...this.committedCustomPairs];
        return {
          ok: false,
          payload: this.payload,
          locked: true,
          diagnostics: [cancelledRefreshDiagnostic()],
        };
      }
      this.strategy = this.committedStrategy;
      this.customPairs = [...this.committedCustomPairs];
      return {
        ok: false,
        payload: this.payload,
        locked: true,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_REFRESH_FAILED',
            error instanceof Error ? error.message : String(error)
          ),
        ],
      };
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.locked = true;
    this.retryableCompareRefreshLock = false;
    this.invalidateVolatileState();
    this.session.dispose();
  }

  private buildPreflight(preview: MergePreview): PreflightResult {
    const { backupPlan, rollbackPlan } = buildBackupAndRollbackPlans(preview, this.backupRootPath);
    return this.validatePreflight({
      session: this.session,
      previewId: preview.previewId,
      approvedPreviewId: preview.previewId,
      currentTargetHashes: currentTargetHashes(preview.operations),
      backupPlan,
      rollbackPlan,
    });
  }

  private redactPreview(preview: MergePreview): WorkspacePreviewDto {
    const items = preview.operations.map((operation) => {
      const node = this.nodesById.get(operation.nodeId);
      const previewPath = safeRelativePreviewPath(operation.previewPath);
      return {
        nodeId: operation.nodeId,
        label: node?.label ?? operation.nodeId,
        kind: node?.kind ?? 'unknown',
        status: node?.status ?? 'changed',
        ...(previewOperationIsDestructive(operation, node?.destructive) ? { destructive: true } : {}),
        ...(previewPath ? { previewPath } : {}),
        ...(operation.previewEffect ? { previewEffect: operation.previewEffect } : {}),
      };
    });

    return {
      previewId: preview.previewId,
      summary: preview.summary,
      operationCount: preview.operations.length,
      destructiveCount: items.filter((item) => item.destructive).length,
      items,
      diagnostics: preview.diagnostics.map(redactConfigurationCompareDiagnostic),
    };
  }

  private unavailableDiagnostic(): CompareMessage | undefined {
    if (this.disposed) {
      return diagnostic('CONFIG_COMPARE_WORKSPACE_DISPOSED', 'Workspace сравнения закрыт.');
    }
    if (this.locked) {
      return diagnostic('CONFIG_COMPARE_WORKSPACE_LOCKED', 'Workspace сравнения заблокирован.');
    }

    return undefined;
  }

  private invalidateVolatileState(): void {
    this.previewRecords.clear();
    this.candidateFactories.clear();
    this.materializeSelection = undefined;
    this.mergeableNodeIds = [];
    this.nodesById.clear();
    this.bslModuleComparisons = new Map();
    this.visualArtifactComparisons = new Map();
  }

  private availableMergeableNodeIds(): string[] {
    return this.materializeSelection
      ? [...this.mergeableNodeIds]
      : [...this.candidateFactories.keys()];
  }

  private applyWorkspaceState(state: ConfigurationCompareWorkspaceState): void {
    this.selectionRevision += 1;
    this.session = state.session;
    this.projection = state.projection;
    this.candidateFactories = new Map(state.candidateFactories);
    this.materializeSelection = state.materializeSelection;
    this.mergeableNodeIds = state.materializeSelection
      ? [...new Set(state.mergeableNodeIds ?? [])]
      : [...this.candidateFactories.keys()];
    this.nodesById = buildNodeIndex(state.projection.root);
    this.comparisonInfo = state.comparisonInfo;
    this.bslModuleComparisons = new Map(state.bslModuleComparisons ?? []);
    this.visualArtifactComparisons = new Map(state.visualArtifactComparisons ?? []);
    if (state.customPairs !== undefined) {
      this.customPairs = state.customPairs.map((pair) => ({ ...pair }));
      this.committedCustomPairs = state.customPairs.map((pair) => ({ ...pair }));
    }
    if (state.availablePairTargets !== undefined) {
      this.availablePairTargets = {
        left: [...state.availablePairTargets.left],
        right: [...state.availablePairTargets.right],
      };
    }
  }

  private async materializeLegacyCandidates(
    nodeIds: readonly string[]
  ): Promise<{ ok: true; candidates: MergeCandidate[] } | { ok: false; diagnostics: CompareMessage[] }> {
    const firstNodeId = nodeIds[0];
    const firstFactory = firstNodeId ? this.candidateFactories.get(firstNodeId) : undefined;
    if (!firstNodeId || !firstFactory) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            'CONFIG_COMPARE_UNKNOWN_SELECTION',
            'Выбранный узел сравнения не зарегистрирован как исполняемый host-side кандидат merge.',
            firstNodeId
          ),
        ],
      };
    }

    const firstResult = await firstFactory();
    if (!firstResult.ok) {
      return { ok: false, diagnostics: firstResult.diagnostics.map(redactConfigurationCompareDiagnostic) };
    }

    const candidates: MergeCandidate[] = [firstResult.candidate];
    const diagnostics: CompareMessage[] = [];
    for (const nodeId of nodeIds.slice(1)) {
      const factory = this.candidateFactories.get(nodeId);
      if (!factory) {
        diagnostics.push(
          diagnostic(
            'CONFIG_COMPARE_UNKNOWN_SELECTION',
            'Selected compare node is not registered as an executable host-side merge candidate.',
            nodeId
          )
        );
        continue;
      }
      const result = await factory();
      if (result.ok) {
        candidates.push(result.candidate);
      } else {
        diagnostics.push(...result.diagnostics.map(redactConfigurationCompareDiagnostic));
      }
    }
    return diagnostics.length > 0 ? { ok: false, diagnostics } : { ok: true, candidates };
  }

  private materializationContextDiagnostic(
    session: CompareSession,
    selectionRevision: number
  ): CompareMessage | undefined {
    const unavailable = this.unavailableDiagnostic();
    if (unavailable) {
      return unavailable;
    }
    if (this.session !== session || this.selectionRevision !== selectionRevision) {
      return diagnostic(
        'CONFIG_COMPARE_SELECTION_STALE',
        'Выбор или состояние сравнения изменились во время построения preview. Повторите выбор.'
      );
    }
    return undefined;
  }

  private nextPreviewId(): string {
    this.previewCounter += 1;
    return `preview-${this.previewCounter}`;
  }
}
