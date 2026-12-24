import type {
  CompareTreeConflict,
  CompareTreeMergeState,
  CompareTreeStats,
  CompareTreeStatus,
} from '../compareMerge/compareTreeTypes';
import type { CompareJoinStrategy, WorkspacePreviewItemDto } from '../compareMerge/configurationCompareWorkspace';
import type { PairPickCandidate } from '../compareMerge/customPairing';
import type { CompareMessage, CustomMetadataPair } from '../compareMerge/domain/compareContracts';

export interface AgentCompareStartParams {
  readonly configurationId?: string;
  readonly targetPath?: string;
  readonly sourcePath?: string;
  readonly sourceConfigurationId?: string;
  readonly strategy?: CompareJoinStrategy;
  readonly customPairs?: readonly CustomMetadataPair[];
  readonly background?: boolean;
}

export interface AgentCompareListParams {
  readonly sessionId: string;
  readonly query?: string;
  readonly metadataType?: string;
  readonly kind?: string;
  readonly status?: CompareTreeStatus;
  readonly mergeableOnly?: boolean;
  readonly onlyDifferences?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export interface AgentComparePairParams {
  readonly sessionId: string;
  readonly action: 'add' | 'remove' | 'list' | 'candidates';
  readonly leftQualifiedName?: string;
  readonly rightQualifiedName?: string;
  readonly metadataType?: string;
  readonly query?: string;
  readonly limit?: number;
  readonly background?: boolean;
}

export interface AgentComparePreviewParams {
  readonly sessionId: string;
  readonly nodeIds: readonly string[];
}

export interface AgentCompareExecuteParams {
  readonly sessionId: string;
  readonly previewId: string;
  readonly destructiveConfirmed?: boolean;
  readonly refresh?: boolean;
}

export interface AgentCompareCloseParams {
  readonly sessionId: string;
}

export interface AgentCompareStartData {
  readonly sessionId: string;
  readonly mode: 'configuration' | 'extension';
  readonly strategy: CompareJoinStrategy;
  readonly targetRootPath: string;
  readonly sourceRootPath: string;
  readonly stats: CompareTreeStats;
  readonly customPairs: CustomMetadataPair[];
  readonly bslModuleDiffCount: number;
  readonly diagnostics: CompareMessage[];
}

export interface AgentCompareListItem {
  readonly nodeId: string;
  readonly path: string;
  readonly label: string;
  readonly kind: string;
  readonly status: CompareTreeStatus;
  readonly mergeable: boolean;
  readonly destructive?: boolean;
  readonly replacement?: boolean;
  readonly metadataType?: string;
  readonly qualifiedName?: string;
  readonly leftValue?: string;
  readonly rightValue?: string;
  readonly mergeState?: CompareTreeMergeState;
  readonly conflict?: CompareTreeConflict;
  readonly customPair?: CustomMetadataPair;
}

export interface AgentCompareListData {
  readonly sessionId: string;
  readonly totalMatched: number;
  readonly returned: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly stats: CompareTreeStats;
  readonly customPairs: CustomMetadataPair[];
  readonly items: AgentCompareListItem[];
}

export interface AgentComparePairData {
  readonly sessionId: string;
  readonly action: AgentComparePairParams['action'];
  readonly customPairs: CustomMetadataPair[];
  readonly candidates?: {
    readonly left: PairPickCandidate[];
    readonly right: PairPickCandidate[];
  };
  readonly stats?: CompareTreeStats;
  readonly diagnostics?: CompareMessage[];
}

export interface AgentComparePreviewData {
  readonly sessionId: string;
  readonly previewId: string;
  readonly summary: string;
  readonly operationCount: number;
  readonly destructiveCount: number;
  readonly items: WorkspacePreviewItemDto[];
  readonly diagnostics: CompareMessage[];
}

export interface AgentCompareExecuteData {
  readonly sessionId: string;
  readonly previewId: string;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly backupPaths: string[];
  readonly locked: boolean;
  readonly refreshed?: boolean;
  readonly stats: CompareTreeStats;
  readonly diagnostics: CompareMessage[];
}

export interface AgentCompareCloseData {
  readonly sessionId: string;
  readonly closed: boolean;
}
