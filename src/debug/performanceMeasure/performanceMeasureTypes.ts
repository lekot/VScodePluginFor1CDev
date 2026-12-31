import type { ResolverConfigRoot } from '../moduleIdResolver';
import type { RdbgPerformanceInfo } from '../rdbg/rdbgTypes';

export interface MeasureTargetSummary {
  readonly id: string;
  readonly targetType: string;
  readonly userName: string;
}

export interface MeasureLineEntry {
  readonly moduleKey: string;
  readonly moduleLabel: string;
  readonly filePath?: string;
  readonly routineName: string;
  readonly lineNo: number;
  readonly sourceText: string;
  readonly calls: number;
  readonly totalTimeMs: number;
  readonly selfTimeMs: number;
  readonly percentOfTotal: number;
  readonly serverCalls: number;
}

export interface MeasureRoutineEntry {
  readonly key: string;
  readonly moduleKey: string;
  readonly moduleLabel: string;
  readonly filePath?: string;
  readonly name: string;
  readonly kind: 'procedure' | 'function' | 'moduleBody';
  readonly startLine: number;
  readonly calls: number;
  readonly totalTimeMs: number;
  readonly selfTimeMs: number;
  readonly percentOfTotal: number;
  readonly serverCalls: number;
  readonly lines: readonly MeasureLineEntry[];
}

export interface MeasureModuleEntry {
  readonly key: string;
  readonly label: string;
  readonly filePath?: string;
  readonly extensionName?: string;
  readonly calls: number;
  readonly totalTimeMs: number;
  readonly selfTimeMs: number;
  readonly percentOfTotal: number;
  readonly serverCalls: number;
  readonly routines: readonly MeasureRoutineEntry[];
}

export interface PerformanceMeasureSnapshot {
  readonly seanceId: string;
  readonly label: string;
  readonly startedAt: number;
  readonly stoppedAt?: number;
  readonly totalTimeMs: number;
  readonly totalSelfTimeMs: number;
  readonly serverIndependentTimeMs: number;
  readonly totalCalls: number;
  readonly totalServerCalls: number;
  readonly lineCount: number;
  readonly targets: readonly MeasureTargetSummary[];
  readonly modules: readonly MeasureModuleEntry[];
  readonly hotLines: readonly MeasureLineEntry[];
}

export interface MeasureResultCustomEventBody {
  readonly seanceId: string;
  readonly configRoots: readonly ResolverConfigRoot[];
  readonly measure: RdbgPerformanceInfo;
}

export interface MeasureModeState {
  readonly active: boolean;
  readonly seanceId?: string;
}
