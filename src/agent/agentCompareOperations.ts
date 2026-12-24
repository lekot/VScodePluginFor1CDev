import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import type { CompareCancellationToken } from '../compareMerge/compareCancellation';
import { isConfigurationCompareCancelled } from '../compareMerge/compareCancellation';
import type { CompareTreeNode } from '../compareMerge/compareTreeTypes';
import {
  buildConfigurationCompare,
  type ConfigurationCompareInput,
  type ConfigurationCompareResult,
} from '../compareMerge/configurationCompareService';
import type {
  ConfigurationCompareWorkspace,
  WorkspacePreviewDto,
} from '../compareMerge/configurationCompareWorkspace';
import type { PairPickCandidate } from '../compareMerge/customPairing';
import { resolveConfigurationCompareExtensionBaseRoots } from '../commands/configurationCompareCommands';
import type { AgentResult } from './types';
import type {
  AgentCompareCloseData,
  AgentCompareCloseParams,
  AgentCompareExecuteData,
  AgentCompareExecuteParams,
  AgentCompareListData,
  AgentCompareListItem,
  AgentCompareListParams,
  AgentComparePairData,
  AgentComparePairParams,
  AgentComparePreviewData,
  AgentComparePreviewParams,
  AgentCompareStartData,
  AgentCompareStartParams,
} from './agentCompareTypes';

const MAX_COMPARE_SESSIONS = 8;
const MAX_VALUE_LENGTH = 500;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const CONTAINER_ONLY_KINDS = new Set([
  'configCompare',
  'metadataGroup',
  'bslGroup',
  'adapterGroup',
  'diagnosticsGroup',
  'extensionObjectGroup',
  'extensionRootPropertyGroup',
  'extensionDiagnosticGroup',
]);

interface StoredCompareSession {
  readonly sessionId: string;
  readonly workspace: ConfigurationCompareWorkspace;
  readonly targetRootPath: string;
  readonly sourceRootPath: string;
  readonly targetConfigurationId?: string;
  readonly previews: Map<string, WorkspacePreviewDto>;
  lastAccessedAt: number;
}

export interface AgentCompareStartDeps {
  readonly resolveConfigurationRoot: (configurationId?: string) => Promise<{ rootPath: string; configurationId?: string }>;
  readonly backupBasePath?: string;
  readonly cancellation?: CompareCancellationToken;
  readonly buildCompare?: (input: ConfigurationCompareInput) => Promise<ConfigurationCompareResult>;
  readonly resolveExtensionBaseRoots?: (left: string, right: string) => Promise<Readonly<Partial<Record<'left' | 'right', string>>>>;
}

export type AgentCompareTargetWriteRunner = (
  configurationId: string,
  operation: () => Promise<AgentResult<AgentCompareExecuteData>>
) => Promise<AgentResult<AgentCompareExecuteData>>;

export class AgentCompareSessionRegistry {
  private readonly sessions = new Map<string, StoredCompareSession>();
  private readonly maxSessions: number;
  private accessTick = 0;

  constructor(maxSessions = MAX_COMPARE_SESSIONS) {
    this.maxSessions = Math.max(1, maxSessions);
  }

  get size(): number {
    return this.sessions.size;
  }

  register(input: Omit<StoredCompareSession, 'lastAccessedAt' | 'previews'>): StoredCompareSession {
    while (this.sessions.size >= this.maxSessions) {
      this.evictLeastRecentlyUsed();
    }
    const stored: StoredCompareSession = {
      ...input,
      previews: new Map(),
      lastAccessedAt: ++this.accessTick,
    };
    this.sessions.set(stored.sessionId, stored);
    return stored;
  }

  get(sessionId: string): StoredCompareSession | undefined {
    const stored = this.sessions.get(sessionId);
    if (stored) {
      stored.lastAccessedAt = ++this.accessTick;
    }
    return stored;
  }

  close(sessionId: string): boolean {
    const stored = this.sessions.get(sessionId);
    if (!stored) {
      return false;
    }
    this.sessions.delete(sessionId);
    stored.previews.clear();
    stored.workspace.dispose();
    return true;
  }

  dispose(): void {
    for (const stored of this.sessions.values()) {
      stored.previews.clear();
      stored.workspace.dispose();
    }
    this.sessions.clear();
  }

  private evictLeastRecentlyUsed(): void {
    let oldest: StoredCompareSession | undefined;
    for (const candidate of this.sessions.values()) {
      if (!oldest || candidate.lastAccessedAt < oldest.lastAccessedAt) {
        oldest = candidate;
      }
    }
    if (oldest) {
      this.close(oldest.sessionId);
    }
  }
}

export class AgentCompareOperations {
  constructor(private readonly registry: AgentCompareSessionRegistry) {}

  async start(
    params: AgentCompareStartParams,
    deps: AgentCompareStartDeps
  ): Promise<AgentResult<AgentCompareStartData>> {
    try {
      if (params.targetPath && params.configurationId) {
        return fail('INVALID_ARGUMENTS', 'Укажите либо configurationId, либо targetPath, но не оба одновременно.');
      }
      if (params.sourcePath && params.sourceConfigurationId) {
        return fail('INVALID_ARGUMENTS', 'Укажите либо sourcePath, либо sourceConfigurationId, но не оба одновременно.');
      }
      if (!params.sourcePath && !params.sourceConfigurationId) {
        return fail('INVALID_ARGUMENTS', 'Укажите sourcePath или sourceConfigurationId.');
      }

      const targetResolved = params.targetPath
        ? { rootPath: path.resolve(params.targetPath), configurationId: undefined }
        : await deps.resolveConfigurationRoot(params.configurationId);
      const sourceResolved = params.sourcePath
        ? { rootPath: path.resolve(params.sourcePath) }
        : await deps.resolveConfigurationRoot(params.sourceConfigurationId);

      const targetCheck = await assertDirectory(targetResolved.rootPath, 'целевой конфигурации');
      if (targetCheck) {
        return targetCheck;
      }
      const sourceCheck = await assertDirectory(sourceResolved.rootPath, 'исходной конфигурации');
      if (sourceCheck) {
        return sourceCheck;
      }

      const resolveBaseRoots = deps.resolveExtensionBaseRoots
        ?? ((left: string, right: string) => resolveConfigurationCompareExtensionBaseRoots(left, right));
      const extensionBaseRoots = await resolveBaseRoots(targetResolved.rootPath, sourceResolved.rootPath);
      const backupRootPath = path.join(
        deps.backupBasePath ?? path.join(os.tmpdir(), 'cdt-agent-compare'),
        'merge-backups',
        `${Date.now()}-${randomUUID()}`
      );
      const buildCompare = deps.buildCompare ?? buildConfigurationCompare;
      const result = await buildCompare({
        leftRootPath: targetResolved.rootPath,
        rightRootPath: sourceResolved.rootPath,
        extensionBaseRoots,
        backupRootPath,
        customPairs: params.customPairs,
        cancellation: deps.cancellation,
      });

      const strategy = params.strategy ?? 'right';
      if (strategy !== 'right') {
        const strategyRes = await result.workspace.setStrategy(strategy, { cancellation: deps.cancellation });
        if (!strategyRes.ok) {
          result.workspace.dispose();
          return {
            success: false,
            code: 'COMPARE_STRATEGY_FAILED',
            error: strategyRes.diagnostics[0]?.suggestedAction ?? 'Не удалось применить стратегию сравнения.',
          };
        }
      }

      const sessionId = `cmp-${randomUUID()}`;
      this.registry.register({
        sessionId,
        workspace: result.workspace,
        targetRootPath: targetResolved.rootPath,
        sourceRootPath: sourceResolved.rootPath,
        targetConfigurationId: targetResolved.configurationId,
      });

      const payload = result.workspace.payload;
      return {
        success: true,
        data: {
          sessionId,
          mode: payload.comparisonInfo?.mode ?? 'configuration',
          strategy: payload.strategy ?? strategy,
          targetRootPath: targetResolved.rootPath,
          sourceRootPath: sourceResolved.rootPath,
          stats: payload.stats,
          customPairs: result.workspace.getCustomPairs(),
          bslModuleDiffCount: payload.bslModuleDiffNodeIds?.length ?? 0,
          diagnostics: [...result.session.state.messages],
        },
      };
    } catch (error) {
      if (isConfigurationCompareCancelled(error) || deps.cancellation?.isCancellationRequested) {
        return fail('REQUEST_CANCELLED', 'Сравнение конфигураций отменено.');
      }
      return fail('COMPARE_START_FAILED', error instanceof Error ? error.message : String(error));
    }
  }

  list(params: AgentCompareListParams): AgentResult<AgentCompareListData> {
    const stored = this.registry.get(params.sessionId);
    if (!stored) {
      return fail('COMPARE_SESSION_NOT_FOUND', `Сессия сравнения ${params.sessionId} не найдена или закрыта.`);
    }

    const onlyDifferences = params.onlyDifferences ?? true;
    const limit = clampLimit(params.limit);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const query = params.query?.trim().toLocaleLowerCase('ru');
    const metadataTypeFilter = params.metadataType?.trim().toLocaleLowerCase('en-US');

    const flat: AgentCompareListItem[] = [];
    flattenNodes(stored.workspace.payload.root, [], undefined, flat);

    const matched = flat.filter((item) => {
      if (onlyDifferences && item.status === 'equal' && !item.conflict) {
        return false;
      }
      if (params.mergeableOnly === true && !item.mergeable) {
        return false;
      }
      if (params.status && item.status !== params.status) {
        return false;
      }
      if (params.kind && item.kind !== params.kind) {
        return false;
      }
      if (metadataTypeFilter && item.metadataType?.toLocaleLowerCase('en-US') !== metadataTypeFilter) {
        return false;
      }
      if (query) {
        const haystack = [
          item.label,
          item.qualifiedName,
          item.path,
          item.nodeId,
          item.leftValue,
          item.rightValue,
        ].filter(Boolean).join(' ').toLocaleLowerCase('ru');
        if (!haystack.includes(query)) {
          return false;
        }
      }
      return true;
    });

    const page = matched.slice(offset, offset + limit);
    return {
      success: true,
      data: {
        sessionId: stored.sessionId,
        totalMatched: matched.length,
        returned: page.length,
        offset,
        limit,
        hasMore: offset + page.length < matched.length,
        stats: stored.workspace.payload.stats,
        customPairs: stored.workspace.getCustomPairs(),
        items: page,
      },
    };
  }

  async pair(
    params: AgentComparePairParams,
    cancellation?: CompareCancellationToken
  ): Promise<AgentResult<AgentComparePairData>> {
    const stored = this.registry.get(params.sessionId);
    if (!stored) {
      return fail('COMPARE_SESSION_NOT_FOUND', `Сессия сравнения ${params.sessionId} не найдена или закрыта.`);
    }

    if (params.action === 'list') {
      return {
        success: true,
        data: {
          sessionId: stored.sessionId,
          action: 'list',
          customPairs: stored.workspace.getCustomPairs(),
        },
      };
    }

    if (params.action === 'candidates') {
      const limit = clampLimit(params.limit);
      const raw = stored.workspace.getAvailablePairCandidates();
      const filter = (items: readonly PairPickCandidate[]): PairPickCandidate[] =>
        filterPairCandidates(items, params.metadataType, params.query, limit);
      return {
        success: true,
        data: {
          sessionId: stored.sessionId,
          action: 'candidates',
          customPairs: stored.workspace.getCustomPairs(),
          candidates: {
            left: filter(raw.left),
            right: filter(raw.right),
          },
        },
      };
    }

    const leftQualifiedName = params.leftQualifiedName?.trim();
    const rightQualifiedName = params.rightQualifiedName?.trim();
    if (!leftQualifiedName || !rightQualifiedName) {
      return fail('INVALID_ARGUMENTS', 'Для действий add и remove требуются leftQualifiedName и rightQualifiedName.');
    }

    const result = params.action === 'add'
      ? await stored.workspace.addCustomPair({ leftQualifiedName, rightQualifiedName }, { cancellation })
      : await stored.workspace.removeCustomPair({ leftQualifiedName, rightQualifiedName }, { cancellation });

    stored.previews.clear();
    if (!result.ok) {
      return {
        success: false,
        code: result.diagnostics[0]?.code ?? 'COMPARE_PAIR_FAILED',
        error: result.diagnostics[0]?.suggestedAction ?? 'Не удалось обновить ручное сопоставление.',
      };
    }
    return {
      success: true,
      data: {
        sessionId: stored.sessionId,
        action: params.action,
        customPairs: stored.workspace.getCustomPairs(),
        stats: stored.workspace.payload.stats,
        diagnostics: result.diagnostics,
      },
    };
  }

  async preview(params: AgentComparePreviewParams): Promise<AgentResult<AgentComparePreviewData>> {
    const stored = this.registry.get(params.sessionId);
    if (!stored) {
      return fail('COMPARE_SESSION_NOT_FOUND', `Сессия сравнения ${params.sessionId} не найдена или закрыта.`);
    }
    if (!Array.isArray(params.nodeIds) || params.nodeIds.length === 0) {
      return fail('INVALID_ARGUMENTS', 'Укажите хотя бы один nodeId для построения preview.');
    }

    const result = await stored.workspace.createPreviewForNodeIds(params.nodeIds);
    if (!result.ok) {
      return {
        success: false,
        code: result.diagnostics[0]?.code ?? 'COMPARE_PREVIEW_FAILED',
        error: result.diagnostics[0]?.suggestedAction ?? 'Не удалось построить preview объединения.',
      };
    }
    stored.previews.set(result.preview.previewId, result.preview);
    return {
      success: true,
      data: {
        sessionId: stored.sessionId,
        previewId: result.preview.previewId,
        summary: result.preview.summary,
        operationCount: result.preview.operationCount,
        destructiveCount: result.preview.destructiveCount,
        items: result.preview.items,
        diagnostics: result.diagnostics,
      },
    };
  }

  async execute(
    params: AgentCompareExecuteParams,
    runTargetWrite?: AgentCompareTargetWriteRunner
  ): Promise<AgentResult<AgentCompareExecuteData>> {
    const stored = this.registry.get(params.sessionId);
    if (!stored) {
      return fail('COMPARE_SESSION_NOT_FOUND', `Сессия сравнения ${params.sessionId} не найдена или закрыта.`);
    }
    const preview = stored.previews.get(params.previewId);
    if (!preview) {
      return fail('COMPARE_PREVIEW_NOT_FOUND', `Preview ${params.previewId} не найден в сессии ${params.sessionId}.`);
    }
    if (preview.destructiveCount > 0 && params.destructiveConfirmed !== true) {
      return {
        success: false,
        code: 'DESTRUCTIVE_CONFIRMATION_REQUIRED',
        error: 'Объединение содержит destructive-операции; передайте destructiveConfirmed: true для подтверждения.',
        data: {
          sessionId: stored.sessionId,
          previewId: params.previewId,
          appliedCount: 0,
          skippedCount: 0,
          failedCount: 0,
          backupPaths: [],
          locked: stored.workspace.payload.locked,
          refreshed: false,
          stats: stored.workspace.payload.stats,
          diagnostics: [],
        },
      };
    }

    const runMerge = async (): Promise<AgentResult<AgentCompareExecuteData>> => {
      const approval = stored.workspace.approvePreview(params.previewId);
      if (!approval.ok) {
        return {
          success: false,
          code: approval.diagnostics[0]?.code ?? 'COMPARE_APPROVE_FAILED',
          error: approval.diagnostics[0]?.suggestedAction ?? 'Не удалось подтвердить preview.',
        };
      }
      const execution = await stored.workspace.executeApprovedPreview(params.previewId, {
        destructiveConfirmed: params.destructiveConfirmed === true,
        refreshAfterExecute: params.refresh === true,
      });
      stored.previews.clear();
      if (!execution.ok) {
        return {
          success: false,
          code: execution.diagnostics[0]?.code ?? 'COMPARE_EXECUTE_FAILED',
          error: execution.diagnostics[0]?.suggestedAction ?? 'Не удалось выполнить объединение.',
        };
      }
      return {
        success: true,
        data: {
          sessionId: stored.sessionId,
          previewId: params.previewId,
          appliedCount: execution.result.applied.length,
          skippedCount: execution.result.skipped.length,
          failedCount: execution.result.failed.length,
          backupPaths: [...execution.result.backupPaths],
          locked: execution.locked,
          refreshed: execution.refreshed === true,
          stats: stored.workspace.payload.stats,
          diagnostics: execution.diagnostics,
        },
      };
    };

    if (stored.targetConfigurationId && runTargetWrite) {
      return runTargetWrite(stored.targetConfigurationId, runMerge);
    }
    return runMerge();
  }

  close(params: AgentCompareCloseParams): AgentResult<AgentCompareCloseData> {
    const closed = this.registry.close(params.sessionId);
    return {
      success: true,
      data: {
        sessionId: params.sessionId,
        closed,
      },
    };
  }
}

function flattenNodes(
  node: CompareTreeNode,
  trail: readonly string[],
  inheritedMetadataType: string | undefined,
  out: AgentCompareListItem[]
): void {
  const isRootContainer = CONTAINER_ONLY_KINDS.has(node.kind);
  const nextTrail = isRootContainer ? trail : [...trail, node.label];
  const metadataType = node.presentation?.metadataType ?? inheritedMetadataType;
  if (!isRootContainer) {
    out.push({
      nodeId: node.id,
      path: nextTrail.join(' / '),
      label: node.label,
      kind: node.kind,
      status: node.status,
      mergeable: node.mergeable === true,
      ...(node.destructive ? { destructive: true } : {}),
      ...(node.replacement ? { replacement: true } : {}),
      ...(metadataType ? { metadataType } : {}),
      ...(node.presentation?.qualifiedName ? { qualifiedName: node.presentation.qualifiedName } : {}),
      ...(node.leftValue !== undefined ? { leftValue: truncateValue(node.leftValue) } : {}),
      ...(node.rightValue !== undefined ? { rightValue: truncateValue(node.rightValue) } : {}),
      ...(node.mergeState ? { mergeState: node.mergeState } : {}),
      ...(node.conflict ? { conflict: node.conflict } : {}),
      ...(node.presentation?.customPair ? { customPair: { ...node.presentation.customPair } } : {}),
    });
  }
  for (const child of node.children) {
    flattenNodes(child, nextTrail, metadataType, out);
  }
}

function filterPairCandidates(
  candidates: readonly PairPickCandidate[],
  metadataType: string | undefined,
  query: string | undefined,
  limit: number
): PairPickCandidate[] {
  const typeFilter = metadataType?.trim().toLocaleLowerCase('en-US');
  const queryFilter = query?.trim().toLocaleLowerCase('ru');
  const result: PairPickCandidate[] = [];
  for (const candidate of candidates) {
    if (typeFilter && candidate.metadataType.toLocaleLowerCase('en-US') !== typeFilter) {
      continue;
    }
    if (queryFilter && !candidate.qualifiedName.toLocaleLowerCase('ru').includes(queryFilter)) {
      continue;
    }
    result.push({ ...candidate });
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}

function truncateValue(value: string): string {
  return value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH)}…` : value;
}

function clampLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_LIST_LIMIT;
  }
  return Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(raw)));
}

async function assertDirectory(
  targetPath: string,
  label: string
): Promise<AgentResult<never> | undefined> {
  try {
    const stat = await fs.stat(targetPath);
    if (!stat.isDirectory()) {
      return fail('INVALID_PATH', `Путь ${label} не является каталогом: ${targetPath}`);
    }
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail('INVALID_PATH', `Каталог ${label} недоступен (${targetPath}): ${message}`);
  }
}

function fail(code: string, error: string): AgentResult<never> {
  return { success: false, code, error };
}
