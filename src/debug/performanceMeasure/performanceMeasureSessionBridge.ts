import { randomUUID } from 'crypto';
import type { ResolverConfigRoot } from '../moduleIdResolver';
import type { RdbgMeasureResultEvent } from '../rdbg/rdbgEvents';
import type { MeasureModeState, MeasureResultCustomEventBody } from './performanceMeasureTypes';

export interface MeasureCapableClient {
  setMeasureMode(measureModeSeanceId?: string): Promise<void>;
}

export interface CustomRequestOutcome {
  readonly handled: boolean;
  readonly body?: unknown;
  readonly error?: string;
}

/** Keeps DAP session state for RDBG performance measurement mode. */
export class PerformanceMeasureSessionBridge {
  private activeSeanceId: string | undefined;

  constructor(private readonly getClient: () => MeasureCapableClient | undefined) {}

  get state(): MeasureModeState {
    return this.activeSeanceId
      ? { active: true, seanceId: this.activeSeanceId }
      : { active: false, seanceId: undefined };
  }

  async handleCustomRequest(command: string, args: unknown): Promise<CustomRequestOutcome> {
    if (command === 'cdtGetMeasureState') {
      return { handled: true, body: this.state };
    }
    if (command !== 'cdtSetMeasureMode') {
      return { handled: false };
    }

    const client = this.getClient();
    if (!client) {
      return { handled: true, error: 'Нет активного подключения к RDBG-серверу отладки.' };
    }
    const record = (args && typeof args === 'object' ? args : {}) as { enabled?: unknown; seanceId?: unknown };
    const enabled = record.enabled === true;

    if (enabled) {
      const seanceId = typeof record.seanceId === 'string' && record.seanceId.trim().length > 0
        ? record.seanceId.trim()
        : randomUUID();
      await client.setMeasureMode(seanceId);
      this.activeSeanceId = seanceId;
      return { handled: true, body: { active: true, seanceId } };
    }

    const stoppedSeanceId = this.activeSeanceId;
    await client.setMeasureMode(undefined);
    this.activeSeanceId = undefined;
    return { handled: true, body: { active: false, seanceId: stoppedSeanceId } };
  }

  emitMeasureEvent(
    event: RdbgMeasureResultEvent,
    configRoots: readonly ResolverConfigRoot[],
    sendCustomEvent: (dapEvent: { event: string; body: MeasureResultCustomEventBody }) => void,
  ): void {
    sendCustomEvent({
      event: 'cdtMeasureResult',
      body: {
        seanceId: this.activeSeanceId ?? 'default',
        configRoots,
        measure: event.measure,
      },
    });
  }

  async stopIfActive(): Promise<void> {
    if (!this.activeSeanceId) {
      return;
    }
    const client = this.getClient();
    this.activeSeanceId = undefined;
    if (!client) {
      return;
    }
    try {
      await client.setMeasureMode(undefined);
    } catch {
      // Ignore errors while tearing down the session.
    }
  }
}
