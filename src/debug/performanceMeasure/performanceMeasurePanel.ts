import * as vscode from 'vscode';
import type { PerformanceMeasureUiState } from './performanceMeasureController';
import {
  buildPerformanceMeasureHtml,
  formatMeasureSummaryMarkdown,
} from './performanceMeasureWebviewHtml';

export interface PerformanceMeasurePanelHandlers {
  readonly getState: () => PerformanceMeasureUiState;
  readonly onStartMeasure: () => Promise<void>;
  readonly onStopMeasure: () => Promise<void>;
  readonly onSelectRun: (seanceId: string) => void;
  readonly onToggleDecorations: () => void;
  readonly onClearHistory: () => void;
}

/** Manages the singleton Webview form displaying 1C RDBG performance measurements. */
export class PerformanceMeasurePanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly handlers: PerformanceMeasurePanelHandlers) {}

  show(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.postState(this.handlers.getState());
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      '1c-performance-measure',
      'Замер производительности 1С',
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    panel.webview.html = buildPerformanceMeasureHtml();
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message);
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    this.panel = panel;
  }

  postState(state: PerformanceMeasureUiState): void {
    if (!this.panel) {
      return;
    }
    void this.panel.webview.postMessage({ type: 'state', state });
  }

  private async handleMessage(raw: unknown): Promise<void> {
    const message = raw as { type?: unknown; seanceId?: unknown; filePath?: unknown; lineNo?: unknown } | undefined;
    if (!message || typeof message.type !== 'string') {
      return;
    }
    switch (message.type) {
      case 'ready':
        this.postState(this.handlers.getState());
        break;
      case 'startMeasure':
        await this.handlers.onStartMeasure();
        break;
      case 'stopMeasure':
        await this.handlers.onStopMeasure();
        break;
      case 'selectRun':
        if (typeof message.seanceId === 'string') {
          this.handlers.onSelectRun(message.seanceId);
        }
        break;
      case 'toggleDecorations':
        this.handlers.onToggleDecorations();
        break;
      case 'clearHistory':
        this.handlers.onClearHistory();
        break;
      case 'copySummary': {
        const snap = this.handlers.getState().activeSnapshot;
        if (!snap) {
          void vscode.window.showInformationMessage('Нет активного замера для копирования.');
          break;
        }
        await vscode.env.clipboard.writeText(formatMeasureSummaryMarkdown(snap));
        void vscode.window.showInformationMessage('Отчёт замера производительности скопирован в буфер обмена.');
        break;
      }
      case 'navigate': {
        if (typeof message.filePath !== 'string' || !message.filePath.trim()) {
          break;
        }
        const lineIndex = Math.max(0, (Number(message.lineNo) || 1) - 1);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(message.filePath));
        const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
        const pos = new vscode.Position(lineIndex, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        break;
      }
      default:
        break;
    }
  }

  dispose(): void {
    this.panel?.dispose();
    this.panel = undefined;
  }
}
