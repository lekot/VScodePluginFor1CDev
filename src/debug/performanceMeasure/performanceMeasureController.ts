import * as path from 'path';
import * as vscode from 'vscode';
import {
  buildMeasureModuleKey,
  PerformanceMeasureAggregator,
} from './performanceMeasureAggregator';
import { resolveBslPathFromRdbgModule } from '../moduleIdResolver';
import { PerformanceMeasurePanel } from './performanceMeasurePanel';
import type {
  MeasureResultCustomEventBody,
  PerformanceMeasureSnapshot,
} from './performanceMeasureTypes';

const CONTEXT_MEASURE_ACTIVE = '1cMetadataTree.debugMeasureActive';
const MAX_HISTORY_RUNS = 20;

export interface PerformanceMeasureUiState {
  readonly recording: boolean;
  readonly decorationsEnabled: boolean;
  readonly runs: readonly PerformanceMeasureSnapshot[];
  readonly activeSnapshot?: PerformanceMeasureSnapshot;
}

export interface PerformanceMeasureControllerDeps {
  readonly getActiveDebugSession?: () => vscode.DebugSession | undefined;
  readonly openReportPanel?: () => void;
  readonly onStateChanged?: (state: PerformanceMeasureUiState) => void;
}

/** Coordinates RDBG performance measurement commands, status bar, report form, and BSL heat decorations. */
export class PerformanceMeasureController implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly runs = new Map<string, PerformanceMeasureSnapshot>();
  private readonly runOrder: string[] = [];
  private activeAggregator: PerformanceMeasureAggregator | undefined;
  private activeSeanceId: string | undefined;
  private selectedSeanceId: string | undefined;
  private recording = false;
  private decorationsEnabled = true;
  private readonly panel: PerformanceMeasurePanel;
  private statusBarItem: vscode.StatusBarItem | undefined;
  private hotDecorationType: vscode.TextEditorDecorationType | undefined;
  private warmDecorationType: vscode.TextEditorDecorationType | undefined;
  private readonly getActiveDebugSession: () => vscode.DebugSession | undefined;
  private readonly openReportPanel: () => void;
  private readonly onStateChanged?: (state: PerformanceMeasureUiState) => void;

  constructor(deps: PerformanceMeasureControllerDeps = {}) {
    this.getActiveDebugSession = deps.getActiveDebugSession ?? (() => {
      const session = vscode.debug.activeDebugSession;
      return session?.type === 'bsl' ? session : undefined;
    });
    this.panel = new PerformanceMeasurePanel({
      getState: () => this.getState(),
      onStartMeasure: () => this.startMeasure(),
      onStopMeasure: () => this.stopMeasure(),
      onSelectRun: (seanceId) => this.selectRun(seanceId),
      onToggleDecorations: () => this.toggleDecorations(),
      onClearHistory: () => this.clearHistory(),
    });
    this.openReportPanel = deps.openReportPanel ?? (() => this.panel.show());
    this.onStateChanged = deps.onStateChanged;
    this.initUiHooks();
  }

  private initUiHooks(): void {
    try {
      this.statusBarItem = vscode.window.createStatusBarItem?.(vscode.StatusBarAlignment.Left, 50);
      this.hotDecorationType = vscode.window.createTextEditorDecorationType?.({
        isWholeLine: true,
        backgroundColor: 'rgba(220, 38, 38, 0.12)',
        after: { color: '#ef4444', margin: '0 0 0 18px' },
      });
      this.warmDecorationType = vscode.window.createTextEditorDecorationType?.({
        isWholeLine: true,
        backgroundColor: 'rgba(217, 119, 6, 0.08)',
        after: { color: '#d97706', margin: '0 0 0 18px' },
      });
      if (vscode.debug.onDidReceiveDebugSessionCustomEvent) {
        this.disposables.push(
          vscode.debug.onDidReceiveDebugSessionCustomEvent((event) => {
            if (event.session.type === 'bsl') {
              this.handleCustomEvent(event.event, event.body);
            }
          }),
        );
      }
      if (vscode.debug.onDidChangeActiveDebugSession) {
        this.disposables.push(
          vscode.debug.onDidChangeActiveDebugSession(() => this.updateStatusBar()),
        );
      }
      if (vscode.debug.onDidTerminateDebugSession) {
        this.disposables.push(
          vscode.debug.onDidTerminateDebugSession((session) => {
            if (session.type === 'bsl' && this.recording) {
              this.finishRecording(false);
            }
            this.updateStatusBar();
          }),
        );
      }
      if (vscode.window.onDidChangeActiveTextEditor) {
        this.disposables.push(
          vscode.window.onDidChangeActiveTextEditor(() => this.applyDecorations()),
        );
      }
      this.disposables.push(
        vscode.commands.registerCommand('1c-metadata-tree.debug.startMeasure', () => this.startMeasure()),
        vscode.commands.registerCommand('1c-metadata-tree.debug.stopMeasure', () => this.stopMeasure()),
        vscode.commands.registerCommand('1c-metadata-tree.debug.openMeasureReport', () => this.openReportPanel()),
        vscode.commands.registerCommand('1c-metadata-tree.debug.toggleMeasureDecorations', () => this.toggleDecorations()),
      );
      this.updateStatusBar();
    } catch {
      // Headless unit test stubs may omit optional VS Code window/debug events.
    }
  }

  getState(): PerformanceMeasureUiState {
    const runs = this.runOrder
      .map((id) => this.runs.get(id))
      .filter((item): item is PerformanceMeasureSnapshot => item !== undefined);
    const activeSnapshot = this.selectedSeanceId
      ? this.runs.get(this.selectedSeanceId)
      : runs[0];
    return {
      recording: this.recording,
      decorationsEnabled: this.decorationsEnabled,
      runs,
      ...(activeSnapshot ? { activeSnapshot } : {}),
    };
  }

  async startMeasure(): Promise<void> {
    const session = this.getActiveDebugSession();
    if (!session) {
      void vscode.window.showWarningMessage('Запустите сессию отладки BSL, чтобы начать замер производительности.');
      return;
    }
    try {
      const response = await session.customRequest('cdtSetMeasureMode', { enabled: true }) as { seanceId?: string } | undefined;
      const seanceId = response?.seanceId || `measure-${Date.now()}`;
      const runNumber = this.runOrder.length + 1;
      this.activeSeanceId = seanceId;
      this.selectedSeanceId = seanceId;
      this.recording = true;
      this.activeAggregator = new PerformanceMeasureAggregator({
        seanceId,
        label: `Замер #${runNumber}`,
      });
      this.storeSnapshot(this.activeAggregator.buildSnapshot());
      this.setContext(true);
      this.updateStatusBar();
      this.publishState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Не удалось начать замер производительности: ${message}`);
    }
  }

  async stopMeasure(): Promise<void> {
    const session = this.getActiveDebugSession();
    if (session && this.recording) {
      try {
        await session.customRequest('cdtSetMeasureMode', { enabled: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Не удалось остановить замер производительности: ${message}`);
      }
    }
    this.finishRecording(true);
  }

  handleCustomEvent(eventName: string, body: unknown): void {
    if (eventName !== 'cdtMeasureResult') {
      return;
    }
    const payload = body as MeasureResultCustomEventBody | undefined;
    if (!payload?.measure) {
      return;
    }
    const seanceId = payload.seanceId || this.activeSeanceId || `measure-${Date.now()}`;
    if (!this.activeAggregator || this.activeSeanceId !== seanceId) {
      this.activeSeanceId = seanceId;
      this.activeAggregator = new PerformanceMeasureAggregator({
        seanceId,
        label: `Замер #${this.runOrder.length + 1}`,
      });
    }
    const roots = payload.configRoots ?? [];
    this.activeAggregator.ingest(payload.measure, roots);
    const snapshot = this.activeAggregator.buildSnapshot();
    this.storeSnapshot(snapshot);
    this.selectedSeanceId = seanceId;
    this.publishState();
    this.applyDecorations();
    if (roots.length > 0) {
      void this.resolveModulePathsAsync(this.activeAggregator, payload, roots);
    }
  }

  private async resolveModulePathsAsync(
    aggregator: PerformanceMeasureAggregator,
    payload: MeasureResultCustomEventBody,
    roots: NonNullable<MeasureResultCustomEventBody['configRoots']>,
  ): Promise<void> {
    const resolved: Record<string, string> = {};
    for (const mod of payload.measure.modules) {
      try {
        const filePath = await resolveBslPathFromRdbgModule(mod.moduleId, [...roots]);
        if (filePath) {
          resolved[buildMeasureModuleKey(mod.moduleId)] = filePath;
        }
      } catch {
        // Unresolved module falls back to ID label.
      }
    }
    if (Object.keys(resolved).length === 0) {
      return;
    }
    // Re-ingest with 0 ticks solely to enrich cached filePath/label/routine metadata.
    aggregator.ingest(
      {
        ...payload.measure,
        totalDurability: 0,
        totalIndepServerWorkTime: 0,
        modules: payload.measure.modules.map((m) => ({ moduleId: m.moduleId, lines: [] })),
      },
      roots,
      resolved,
    );
    this.storeSnapshot(aggregator.buildSnapshot());
    this.publishState();
    this.applyDecorations();
  }

  selectRun(seanceId: string): void {
    if (this.runs.has(seanceId)) {
      this.selectedSeanceId = seanceId;
      this.publishState();
      this.applyDecorations();
    }
  }

  toggleDecorations(): void {
    this.decorationsEnabled = !this.decorationsEnabled;
    this.applyDecorations();
    this.publishState();
  }

  clearHistory(): void {
    this.runs.clear();
    this.runOrder.length = 0;
    this.selectedSeanceId = undefined;
    this.activeAggregator = undefined;
    this.applyDecorations();
    this.publishState();
  }

  private finishRecording(openPanel: boolean): void {
    if (this.activeAggregator) {
      this.activeAggregator.markStopped();
      this.storeSnapshot(this.activeAggregator.buildSnapshot());
    }
    this.recording = false;
    this.setContext(false);
    this.updateStatusBar();
    this.publishState();
    this.applyDecorations();
    if (openPanel) {
      this.openReportPanel();
    }
  }

  private storeSnapshot(snapshot: PerformanceMeasureSnapshot): void {
    if (!this.runs.has(snapshot.seanceId)) {
      this.runOrder.unshift(snapshot.seanceId);
      while (this.runOrder.length > MAX_HISTORY_RUNS) {
        const removed = this.runOrder.pop();
        if (removed) {
          this.runs.delete(removed);
        }
      }
    }
    this.runs.set(snapshot.seanceId, snapshot);
  }

  private publishState(): void {
    const state = this.getState();
    this.panel.postState(state);
    this.onStateChanged?.(state);
  }

  private setContext(active: boolean): void {
    void vscode.commands.executeCommand('setContext', CONTEXT_MEASURE_ACTIVE, active);
  }

  private updateStatusBar(): void {
    const item = this.statusBarItem;
    if (!item) {
      return;
    }
    if (!this.getActiveDebugSession()) {
      item.hide();
      return;
    }
    if (this.recording) {
      item.text = '$(debug-stop) Стоп замер';
      item.tooltip = 'Остановить замер производительности 1С и открыть отчёт';
      item.command = '1c-metadata-tree.debug.stopMeasure';
    } else {
      item.text = '$(pulse) Замер';
      item.tooltip = 'Начать замер производительности 1С (RDBG)';
      item.command = '1c-metadata-tree.debug.startMeasure';
    }
    item.show();
  }

  private applyDecorations(): void {
    if (!this.hotDecorationType || !this.warmDecorationType) {
      return;
    }
    const editors = vscode.window.visibleTextEditors ?? [];
    const snapshot = this.getState().activeSnapshot;
    for (const editor of editors) {
      if (!this.decorationsEnabled || !snapshot || editor.document.languageId !== 'bsl') {
        editor.setDecorations(this.hotDecorationType, []);
        editor.setDecorations(this.warmDecorationType, []);
        continue;
      }
      const editorKey = normalizeFsKey(editor.document.uri.fsPath);
      const hot: vscode.DecorationOptions[] = [];
      const warm: vscode.DecorationOptions[] = [];
      for (const line of snapshot.hotLines) {
        if (!line.filePath || normalizeFsKey(line.filePath) !== editorKey || line.lineNo <= 0) {
          continue;
        }
        const lineIndex = line.lineNo - 1;
        if (lineIndex >= editor.document.lineCount) {
          continue;
        }
        const range = new vscode.Range(lineIndex, 0, lineIndex, 0);
        const option: vscode.DecorationOptions = {
          range,
          renderOptions: {
            after: {
              contentText: ` · ${line.selfTimeMs.toFixed(1)} мс (${line.percentOfTotal.toFixed(1)}%) · ×${line.calls}`,
            },
          },
        };
        if (line.percentOfTotal >= 20) {
          hot.push(option);
        } else if (line.percentOfTotal >= 5) {
          warm.push(option);
        }
      }
      editor.setDecorations(this.hotDecorationType, hot);
      editor.setDecorations(this.warmDecorationType, warm);
    }
  }

  dispose(): void {
    this.panel.dispose();
    this.statusBarItem?.dispose();
    this.hotDecorationType?.dispose();
    this.warmDecorationType?.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
  }
}

function normalizeFsKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLocaleLowerCase() : resolved;
}
