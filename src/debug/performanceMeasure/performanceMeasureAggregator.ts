import * as fs from 'fs';
import * as path from 'path';
import { parseBslRoutines } from '../../bsl/routineRangeProvider';
import type { BslRoutineInfo } from '../../bsl/bslRoutineTypes';
import type { ResolverConfigRoot } from '../moduleIdResolver';
import type { RdbgModuleId, RdbgPerformanceInfo } from '../rdbg/rdbgTypes';
import type {
  MeasureLineEntry,
  MeasureModuleEntry,
  MeasureRoutineEntry,
  MeasureTargetSummary,
  PerformanceMeasureSnapshot,
} from './performanceMeasureTypes';

const DEFAULT_PERF_FREQUENCY = 10_000_000;
const MODULE_BODY_LABEL = '<Тело модуля>';
const MAX_HOT_LINES = 500;

interface LineAccumulator {
  calls: number;
  durabilityTicks: number;
  pureDurabilityTicks: number;
  serverCalls: number;
}

interface ModuleAccumulator {
  readonly key: string;
  readonly moduleId: RdbgModuleId;
  filePath?: string;
  label?: string;
  readonly lines: Map<number, LineAccumulator>;
}

interface CachedModuleSource {
  readonly lines: readonly string[];
  readonly routines: readonly BslRoutineInfo[];
}

export interface PerformanceMeasureAggregatorOptions {
  readonly seanceId: string;
  readonly label?: string;
  readonly startedAt?: number;
  readonly resolveModulePath?: (
    moduleId: RdbgModuleId,
    configRoots: readonly ResolverConfigRoot[],
  ) => string | undefined;
  readonly resolveModuleLabel?: (
    moduleId: RdbgModuleId,
    filePath: string | undefined,
  ) => string | undefined;
  readonly readSourceFile?: (filePath: string) => string | undefined;
}

/** Aggregates streaming RDBG performance chunks into a UI-ready snapshot. */
export class PerformanceMeasureAggregator {
  private readonly seanceId: string;
  private readonly label: string;
  private readonly startedAt: number;
  private stoppedAt: number | undefined;
  private readonly targets = new Map<string, MeasureTargetSummary>();
  private readonly modules = new Map<string, ModuleAccumulator>();
  private readonly sourceCache = new Map<string, CachedModuleSource | null>();
  private totalDurabilityMs = 0;
  private serverIndependentTimeMs = 0;

  private readonly resolveModulePath: NonNullable<PerformanceMeasureAggregatorOptions['resolveModulePath']>;
  private readonly resolveModuleLabel: NonNullable<PerformanceMeasureAggregatorOptions['resolveModuleLabel']>;
  private readonly readSourceFile: NonNullable<PerformanceMeasureAggregatorOptions['readSourceFile']>;

  constructor(options: PerformanceMeasureAggregatorOptions) {
    this.seanceId = options.seanceId;
    this.label = options.label ?? `Замер ${formatClock(options.startedAt ?? Date.now())}`;
    this.startedAt = options.startedAt ?? Date.now();
    this.resolveModulePath = options.resolveModulePath ?? (() => undefined);
    this.resolveModuleLabel = options.resolveModuleLabel ?? defaultModuleLabel;
    this.readSourceFile = options.readSourceFile ?? readTextFileSafe;
  }

  markStopped(timestamp = Date.now()): void {
    this.stoppedAt = timestamp;
  }

  ingest(
    chunk: RdbgPerformanceInfo,
    configRoots: readonly ResolverConfigRoot[],
    resolvedPaths?: Readonly<Record<string, string>>,
  ): void {
    const frequency = chunk.performanceFrequency > 0
      ? chunk.performanceFrequency
      : DEFAULT_PERF_FREQUENCY;
    const targetId = chunk.target.id || 'unknown';
    if (!this.targets.has(targetId)) {
      this.targets.set(targetId, {
        id: targetId,
        targetType: String(chunk.target.targetType || ''),
        userName: chunk.target.userName || '',
      });
    }

    this.totalDurabilityMs += ticksToMs(chunk.totalDurability, frequency);
    this.serverIndependentTimeMs += ticksToMs(chunk.totalIndepServerWorkTime, frequency);

    const scale = 1000 / frequency;
    for (const mod of chunk.modules) {
      const key = moduleKey(mod.moduleId);
      let modAcc = this.modules.get(key);
      if (!modAcc) {
        modAcc = {
          key,
          moduleId: mod.moduleId,
          lines: new Map<number, LineAccumulator>(),
        };
        this.modules.set(key, modAcc);
      }
      if (!modAcc.filePath) {
        const resolvedPath = resolvedPaths?.[key] ?? this.resolveModulePath(mod.moduleId, configRoots);
        if (resolvedPath) {
          modAcc.filePath = resolvedPath;
          modAcc.label = this.resolveModuleLabel(mod.moduleId, modAcc.filePath);
        }
      }
      if (!modAcc.label) {
        modAcc.label = this.resolveModuleLabel(mod.moduleId, modAcc.filePath);
      }

      for (const line of mod.lines) {
        const lineNo = Math.max(0, Math.round(line.lineNo));
        let lineAcc = modAcc.lines.get(lineNo);
        if (!lineAcc) {
          lineAcc = { calls: 0, durabilityTicks: 0, pureDurabilityTicks: 0, serverCalls: 0 };
          modAcc.lines.set(lineNo, lineAcc);
        }
        lineAcc.calls += line.frequency;
        // Store normalized ticks in millisecond-scaled units so mixed frequencies merge cleanly.
        lineAcc.durabilityTicks += line.durability * scale;
        lineAcc.pureDurabilityTicks += line.pureDurability * scale;
        lineAcc.serverCalls += line.serverCallSignal;
      }
    }
  }

  buildSnapshot(): PerformanceMeasureSnapshot {
    const rawLines: Array<{
      readonly moduleKey: string;
      readonly moduleLabel: string;
      readonly filePath?: string;
      readonly routine: { readonly key: string; readonly name: string; readonly kind: 'procedure' | 'function' | 'moduleBody'; readonly startLine: number };
      readonly lineNo: number;
      readonly sourceText: string;
      readonly calls: number;
      readonly totalTimeMs: number;
      readonly selfTimeMs: number;
      readonly serverCalls: number;
    }> = [];

    let totalSelfTimeMs = 0;
    let totalCalls = 0;
    let totalServerCalls = 0;

    for (const modAcc of this.modules.values()) {
      const modLabel = modAcc.label || fallbackModuleLabel(modAcc.moduleId);
      const source = modAcc.filePath ? this.getCachedSource(modAcc.filePath) : undefined;
      for (const [lineNo, lineAcc] of modAcc.lines.entries()) {
        const routine = findRoutineForLine(source?.routines ?? [], lineNo);
        const routineMeta = routine
          ? {
              key: `${modAcc.key}::${routine.name}`,
              name: routine.name,
              kind: routine.kind,
              startLine: routine.range.startLine,
            }
          : {
              key: `${modAcc.key}::<moduleBody>`,
              name: MODULE_BODY_LABEL,
              kind: 'moduleBody' as const,
              startLine: 1,
            };
        const sourceText = source && lineNo > 0 && lineNo <= source.lines.length
          ? source.lines[lineNo - 1].trim()
          : '';
        totalSelfTimeMs += lineAcc.pureDurabilityTicks;
        totalCalls += lineAcc.calls;
        totalServerCalls += lineAcc.serverCalls;
        rawLines.push({
          moduleKey: modAcc.key,
          moduleLabel: modLabel,
          filePath: modAcc.filePath,
          routine: routineMeta,
          lineNo,
          sourceText,
          calls: lineAcc.calls,
          totalTimeMs: lineAcc.durabilityTicks,
          selfTimeMs: lineAcc.pureDurabilityTicks,
          serverCalls: lineAcc.serverCalls,
        });
      }
    }

    const percentDenominator = totalSelfTimeMs > 0 ? totalSelfTimeMs : this.totalDurabilityMs;
    const moduleMap = new Map<string, {
      readonly key: string;
      readonly label: string;
      readonly filePath?: string;
      readonly extensionName?: string;
      readonly routineMap: Map<string, {
        readonly key: string;
        readonly name: string;
        readonly kind: 'procedure' | 'function' | 'moduleBody';
        readonly startLine: number;
        readonly lines: MeasureLineEntry[];
        calls: number;
        totalTimeMs: number;
        selfTimeMs: number;
        serverCalls: number;
      }>;
      calls: number;
      totalTimeMs: number;
      selfTimeMs: number;
      serverCalls: number;
    }>();
    const allLines: MeasureLineEntry[] = [];

    for (const item of rawLines) {
      const lineEntry: MeasureLineEntry = {
        moduleKey: item.moduleKey,
        moduleLabel: item.moduleLabel,
        ...(item.filePath ? { filePath: item.filePath } : {}),
        routineName: item.routine.name,
        lineNo: item.lineNo,
        sourceText: item.sourceText,
        calls: item.calls,
        totalTimeMs: roundMs(item.totalTimeMs),
        selfTimeMs: roundMs(item.selfTimeMs),
        percentOfTotal: toPercent(item.selfTimeMs, percentDenominator),
        serverCalls: item.serverCalls,
      };
      allLines.push(lineEntry);

      let modBucket = moduleMap.get(item.moduleKey);
      if (!modBucket) {
        const modAcc = this.modules.get(item.moduleKey)!;
        modBucket = {
          key: item.moduleKey,
          label: item.moduleLabel,
          filePath: item.filePath,
          extensionName: modAcc.moduleId.extensionName,
          routineMap: new Map(),
          calls: 0,
          totalTimeMs: 0,
          selfTimeMs: 0,
          serverCalls: 0,
        };
        moduleMap.set(item.moduleKey, modBucket);
      }
      modBucket.calls += item.calls;
      modBucket.totalTimeMs += item.totalTimeMs;
      modBucket.selfTimeMs += item.selfTimeMs;
      modBucket.serverCalls += item.serverCalls;

      let routineBucket = modBucket.routineMap.get(item.routine.key);
      if (!routineBucket) {
        routineBucket = {
          key: item.routine.key,
          name: item.routine.name,
          kind: item.routine.kind,
          startLine: item.routine.startLine,
          lines: [],
          calls: 0,
          totalTimeMs: 0,
          selfTimeMs: 0,
          serverCalls: 0,
        };
        modBucket.routineMap.set(item.routine.key, routineBucket);
      }
      routineBucket.calls += item.calls;
      routineBucket.totalTimeMs += item.totalTimeMs;
      routineBucket.selfTimeMs += item.selfTimeMs;
      routineBucket.serverCalls += item.serverCalls;
      routineBucket.lines.push(lineEntry);
    }

    const modules: MeasureModuleEntry[] = [...moduleMap.values()]
      .map((modBucket): MeasureModuleEntry => {
        const routines: MeasureRoutineEntry[] = [...modBucket.routineMap.values()]
          .map((routineBucket): MeasureRoutineEntry => ({
            key: routineBucket.key,
            moduleKey: modBucket.key,
            moduleLabel: modBucket.label,
            ...(modBucket.filePath ? { filePath: modBucket.filePath } : {}),
            name: routineBucket.name,
            kind: routineBucket.kind,
            startLine: routineBucket.startLine,
            calls: routineBucket.calls,
            totalTimeMs: roundMs(routineBucket.totalTimeMs),
            selfTimeMs: roundMs(routineBucket.selfTimeMs),
            percentOfTotal: toPercent(routineBucket.selfTimeMs, percentDenominator),
            serverCalls: routineBucket.serverCalls,
            lines: [...routineBucket.lines].sort(compareByHotness),
          }))
          .sort(compareByHotness);

        return {
          key: modBucket.key,
          label: modBucket.label,
          ...(modBucket.filePath ? { filePath: modBucket.filePath } : {}),
          ...(modBucket.extensionName ? { extensionName: modBucket.extensionName } : {}),
          calls: modBucket.calls,
          totalTimeMs: roundMs(modBucket.totalTimeMs),
          selfTimeMs: roundMs(modBucket.selfTimeMs),
          percentOfTotal: toPercent(modBucket.selfTimeMs, percentDenominator),
          serverCalls: modBucket.serverCalls,
          routines,
        };
      })
      .sort(compareByHotness);

    const hotLines = [...allLines].sort(compareByHotness).slice(0, MAX_HOT_LINES);
    const effectiveTotalMs = this.totalDurabilityMs > 0 ? this.totalDurabilityMs : totalSelfTimeMs;

    return {
      seanceId: this.seanceId,
      label: this.label,
      startedAt: this.startedAt,
      ...(this.stoppedAt !== undefined ? { stoppedAt: this.stoppedAt } : {}),
      totalTimeMs: roundMs(effectiveTotalMs),
      totalSelfTimeMs: roundMs(totalSelfTimeMs),
      serverIndependentTimeMs: roundMs(this.serverIndependentTimeMs),
      totalCalls,
      totalServerCalls,
      lineCount: allLines.length,
      targets: [...this.targets.values()],
      modules,
      hotLines,
    };
  }

  private getCachedSource(filePath: string): CachedModuleSource | undefined {
    const cached = this.sourceCache.get(filePath);
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    const content = this.readSourceFile(filePath);
    if (content === undefined) {
      this.sourceCache.set(filePath, null);
      return undefined;
    }
    const parsed = parseBslRoutines(content);
    const entry: CachedModuleSource = {
      lines: content.split(/\r\n|\r|\n/u),
      routines: parsed.routines,
    };
    this.sourceCache.set(filePath, entry);
    return entry;
  }
}

export function buildMeasureModuleKey(moduleId: RdbgModuleId): string {
  return moduleKey(moduleId);
}

function moduleKey(moduleId: RdbgModuleId): string {
  return `${moduleId.extensionName ?? ''}|${moduleId.objectId}|${moduleId.propertyId}`;
}

function fallbackModuleLabel(moduleId: RdbgModuleId): string {
  const prefix = moduleId.extensionName ? `[${moduleId.extensionName}] ` : '';
  return `${prefix}${moduleId.objectId}:${moduleId.propertyId}`;
}

function defaultModuleLabel(moduleId: RdbgModuleId, filePath: string | undefined): string {
  if (!filePath) {
    return fallbackModuleLabel(moduleId);
  }
  const normalized = filePath.replace(/\\/g, '/');
  const extIdx = normalized.lastIndexOf('/Ext/');
  const prefix = moduleId.extensionName ? `[${moduleId.extensionName}] ` : '';
  if (extIdx > 0) {
    const parts = normalized.slice(0, extIdx).split('/');
    const tail = parts.slice(-2).join('.');
    const fileBase = path.basename(normalized, '.bsl');
    return `${prefix}${tail}.${fileBase}`;
  }
  return `${prefix}${path.basename(filePath)}`;
}

function findRoutineForLine(routines: readonly BslRoutineInfo[], lineNo: number): BslRoutineInfo | undefined {
  for (const routine of routines) {
    if (lineNo >= routine.range.startLine && lineNo <= routine.range.endLine) {
      return routine;
    }
  }
  return undefined;
}

function readTextFileSafe(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

function ticksToMs(ticks: number, frequency: number): number {
  if (!Number.isFinite(ticks) || !Number.isFinite(frequency) || frequency <= 0) {
    return 0;
  }
  return (ticks * 1000) / frequency;
}

function toPercent(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.round(((value / total) * 100) * 10) / 10;
}

function roundMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value * 100) / 100;
}

function compareByHotness(
  left: { readonly selfTimeMs: number; readonly totalTimeMs: number; readonly calls: number },
  right: { readonly selfTimeMs: number; readonly totalTimeMs: number; readonly calls: number },
): number {
  if (right.selfTimeMs !== left.selfTimeMs) {
    return right.selfTimeMs - left.selfTimeMs;
  }
  if (right.totalTimeMs !== left.totalTimeMs) {
    return right.totalTimeMs - left.totalTimeMs;
  }
  return right.calls - left.calls;
}

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
