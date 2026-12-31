import * as vscode from 'vscode';
import type { AgentResult } from './types';
import type {
  CompactMeasureRoutine,
  CompactPerformanceMeasureReport,
  DebugGetMeasureParams,
  DebugMeasureReportResult,
  DebugMeasureRunSummary,
  DebugStartMeasureParams,
  DebugStartMeasureResult,
  DebugStopMeasureParams,
} from './agentDebugTypes';
import type { DebugSessionRegistry } from './debugSessionRegistry';
import {
  getActivePerformanceMeasureController,
  PerformanceMeasureController,
} from '../debug/performanceMeasure/performanceMeasureController';
import type { PerformanceMeasureSnapshot } from '../debug/performanceMeasure/performanceMeasureTypes';
import { formatMeasureSummaryMarkdown } from '../debug/performanceMeasure/performanceMeasureWebviewHtml';

const DEFAULT_TOP_LIMIT = 50;
const MIN_TOP_LIMIT = 1;
const MAX_TOP_LIMIT = 500;
const DEFAULT_DRAIN_MS = 600;
const MIN_DRAIN_MS = 0;
const MAX_DRAIN_MS = 5000;

export interface AgentDebugMeasureOperationsDeps {
  readonly debugRegistry: DebugSessionRegistry;
  readonly getController?: () => PerformanceMeasureController | undefined;
}

/** Builds a bounded, agent-friendly projection of a raw RDBG performance snapshot. */
export function buildCompactMeasureReport(
  snapshot: PerformanceMeasureSnapshot,
  topLimit: number,
): CompactPerformanceMeasureReport {
  const allRoutines: CompactMeasureRoutine[] = [];
  for (const mod of snapshot.modules) {
    for (const routine of mod.routines) {
      allRoutines.push({
        moduleLabel: routine.moduleLabel,
        ...(routine.filePath ? { filePath: routine.filePath } : {}),
        name: routine.name,
        kind: routine.kind,
        startLine: routine.startLine,
        calls: routine.calls,
        totalTimeMs: routine.totalTimeMs,
        selfTimeMs: routine.selfTimeMs,
        percentOfTotal: routine.percentOfTotal,
        serverCalls: routine.serverCalls,
        lineCount: routine.lines.length,
      });
    }
  }
  allRoutines.sort((a, b) =>
    (b.selfTimeMs - a.selfTimeMs)
    || (b.totalTimeMs - a.totalTimeMs)
    || (b.calls - a.calls),
  );

  const modules = snapshot.modules.slice(0, topLimit).map((mod) => ({
    label: mod.label,
    ...(mod.filePath ? { filePath: mod.filePath } : {}),
    ...(mod.extensionName ? { extensionName: mod.extensionName } : {}),
    calls: mod.calls,
    totalTimeMs: mod.totalTimeMs,
    selfTimeMs: mod.selfTimeMs,
    percentOfTotal: mod.percentOfTotal,
    serverCalls: mod.serverCalls,
    routineCount: mod.routines.length,
  }));

  const routines = allRoutines.slice(0, topLimit);
  const hotLines = snapshot.hotLines.slice(0, topLimit).map((line) => ({
    moduleLabel: line.moduleLabel,
    ...(line.filePath ? { filePath: line.filePath } : {}),
    routineName: line.routineName,
    lineNo: line.lineNo,
    sourceText: line.sourceText,
    calls: line.calls,
    totalTimeMs: line.totalTimeMs,
    selfTimeMs: line.selfTimeMs,
    percentOfTotal: line.percentOfTotal,
    serverCalls: line.serverCalls,
  }));

  return {
    seanceId: snapshot.seanceId,
    label: snapshot.label,
    startedAt: snapshot.startedAt,
    ...(snapshot.stoppedAt !== undefined ? { stoppedAt: snapshot.stoppedAt } : {}),
    totals: {
      totalTimeMs: snapshot.totalTimeMs,
      totalSelfTimeMs: snapshot.totalSelfTimeMs,
      serverIndependentTimeMs: snapshot.serverIndependentTimeMs,
      totalCalls: snapshot.totalCalls,
      totalServerCalls: snapshot.totalServerCalls,
      lineCount: snapshot.lineCount,
      moduleCount: snapshot.modules.length,
      routineCount: allRoutines.length,
    },
    targets: snapshot.targets.map((target) => ({
      id: target.id,
      targetType: target.targetType,
      userName: target.userName,
    })),
    modules,
    routines,
    hotLines,
    truncated: {
      modules: snapshot.modules.length > topLimit,
      routines: allRoutines.length > topLimit,
      hotLines: snapshot.hotLines.length > topLimit,
    },
  };
}

/** Resolves a BSL debug session from an explicit sessionId, activeDebugSession, or registry tail. */
export function resolveBslDebugSession(
  registry: DebugSessionRegistry,
  sessionId?: string,
): { readonly session: vscode.DebugSession } | { readonly error: string } {
  if (sessionId !== undefined) {
    const entry = registry.get(sessionId);
    if (entry?.session.type === 'bsl') {
      return { session: entry.session };
    }
    const active = vscode.debug.activeDebugSession;
    if (active && active.type === 'bsl' && active.id === sessionId) {
      return { session: active };
    }
    return { error: `Отладочная сессия не найдена: ${sessionId}` };
  }

  const active = vscode.debug.activeDebugSession;
  if (active && active.type === 'bsl') {
    return { session: active };
  }
  const sessions = registry.list().filter((s) => s.type === 'bsl');
  if (sessions.length > 0) {
    return { session: sessions[sessions.length - 1] };
  }
  return { error: 'Активная сессия отладки BSL не найдена.' };
}

/** Agent API facade over the shared PerformanceMeasureController. */
export class AgentDebugMeasureOperations implements vscode.Disposable {
  private fallbackController: PerformanceMeasureController | undefined;

  constructor(private readonly deps: AgentDebugMeasureOperationsDeps) {}

  private resolveController(): PerformanceMeasureController {
    const shared = this.deps.getController?.() ?? getActivePerformanceMeasureController();
    if (shared) {
      return shared;
    }
    if (!this.fallbackController) {
      this.fallbackController = new PerformanceMeasureController({
        getActiveDebugSession: () => {
          const resolved = resolveBslDebugSession(this.deps.debugRegistry);
          return 'session' in resolved ? resolved.session : undefined;
        },
        openReportPanel: () => undefined,
      });
    }
    return this.fallbackController;
  }

  async startMeasure(params: DebugStartMeasureParams = {}): Promise<AgentResult<DebugStartMeasureResult>> {
    const sessionId = validateOptionalId(params.sessionId, 'sessionId');
    if (sessionId.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: sessionId.error };
    }
    const resolved = resolveBslDebugSession(this.deps.debugRegistry, sessionId.value);
    if ('error' in resolved) {
      return { success: false, code: 'DEBUG_SESSION_NOT_FOUND', error: resolved.error };
    }
    const controller = this.resolveController();
    const outcome = await controller.startMeasure({ session: resolved.session, silent: true });
    if (!outcome.ok) {
      return { success: false, code: 'MEASURE_START_FAILED', error: outcome.error };
    }
    return {
      success: true,
      data: {
        sessionId: outcome.sessionId,
        seanceId: outcome.seanceId,
        recording: true,
      },
    };
  }

  async stopMeasure(params: DebugStopMeasureParams = {}): Promise<AgentResult<DebugMeasureReportResult>> {
    const sessionId = validateOptionalId(params.sessionId, 'sessionId');
    if (sessionId.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: sessionId.error };
    }
    const topLimit = validateRangeInt(params.topLimit, DEFAULT_TOP_LIMIT, MIN_TOP_LIMIT, MAX_TOP_LIMIT, 'topLimit');
    if (topLimit.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: topLimit.error };
    }
    const drainMs = validateRangeInt(params.drainMs, DEFAULT_DRAIN_MS, MIN_DRAIN_MS, MAX_DRAIN_MS, 'drainMs');
    if (drainMs.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: drainMs.error };
    }

    let session: vscode.DebugSession | undefined;
    if (sessionId.value !== undefined) {
      const resolved = resolveBslDebugSession(this.deps.debugRegistry, sessionId.value);
      if ('error' in resolved) {
        return { success: false, code: 'DEBUG_SESSION_NOT_FOUND', error: resolved.error };
      }
      session = resolved.session;
    } else {
      const resolved = resolveBslDebugSession(this.deps.debugRegistry);
      if ('session' in resolved) {
        session = resolved.session;
      }
    }

    const controller = this.resolveController();
    const outcome = await controller.stopMeasure({
      session,
      openPanel: params.openPanel ?? false,
      drainMs: drainMs.value,
      silent: true,
    });
    if (!outcome.ok) {
      return { success: false, code: 'MEASURE_STOP_FAILED', error: outcome.error };
    }
    return {
      success: true,
      data: buildResultPayload(
        controller,
        outcome.snapshot,
        topLimit.value,
        params.includeMarkdown === true,
      ),
    };
  }

  async getMeasure(params: DebugGetMeasureParams = {}): Promise<AgentResult<DebugMeasureReportResult>> {
    const seanceId = validateOptionalId(params.seanceId, 'seanceId');
    if (seanceId.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: seanceId.error };
    }
    const topLimit = validateRangeInt(params.topLimit, DEFAULT_TOP_LIMIT, MIN_TOP_LIMIT, MAX_TOP_LIMIT, 'topLimit');
    if (topLimit.error) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: topLimit.error };
    }
    const controller = this.resolveController();
    const snapshot = controller.getSnapshot(seanceId.value);
    if (seanceId.value !== undefined && !snapshot) {
      return {
        success: false,
        code: 'MEASURE_RUN_NOT_FOUND',
        error: `Замер производительности не найден: ${seanceId.value}`,
      };
    }
    return {
      success: true,
      data: buildResultPayload(
        controller,
        snapshot,
        topLimit.value,
        params.includeMarkdown === true,
      ),
    };
  }

  dispose(): void {
    this.fallbackController?.dispose();
    this.fallbackController = undefined;
  }
}

function buildResultPayload(
  controller: PerformanceMeasureController,
  snapshot: PerformanceMeasureSnapshot | undefined,
  topLimit: number,
  includeMarkdown: boolean,
): DebugMeasureReportResult {
  const state = controller.getState();
  const runs: DebugMeasureRunSummary[] = state.runs.map((run) => ({
    seanceId: run.seanceId,
    label: run.label,
    startedAt: run.startedAt,
    ...(run.stoppedAt !== undefined ? { stoppedAt: run.stoppedAt } : {}),
    totalTimeMs: run.totalTimeMs,
    totalSelfTimeMs: run.totalSelfTimeMs,
    totalCalls: run.totalCalls,
    totalServerCalls: run.totalServerCalls,
    lineCount: run.lineCount,
  }));
  return {
    recording: state.recording,
    ...(snapshot ? { seanceId: snapshot.seanceId } : {}),
    runCount: runs.length,
    runs,
    ...(snapshot ? { report: buildCompactMeasureReport(snapshot, topLimit) } : {}),
    ...(snapshot && includeMarkdown ? { markdown: formatMeasureSummaryMarkdown(snapshot) } : {}),
  };
}

function validateOptionalId(
  raw: string | undefined,
  fieldName: string,
): { readonly value?: string; readonly error?: string } {
  if (raw === undefined) {
    return {};
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return { error: `Параметр ${fieldName} должен быть непустой строкой.` };
  }
  return { value: raw.trim() };
}

function validateRangeInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
  fieldName: string,
): { readonly value: number; readonly error?: string } {
  if (raw === undefined) {
    return { value: fallback };
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    return { value: fallback, error: `Параметр ${fieldName} должен быть целым числом от ${min} до ${max}.` };
  }
  return { value: raw };
}
