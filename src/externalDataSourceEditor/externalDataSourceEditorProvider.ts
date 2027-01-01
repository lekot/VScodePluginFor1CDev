import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TreeNode } from '../models/treeNode';
import { Logger } from '../utils/logger';
import { escapeJsonForScript } from '../utils/escapeJsonForScript';
import { renderSecureWebviewHtml } from '../utils/webviewSecurity';
import { EditorSessionCoordinator } from '../services/editorSession/editorSessionCoordinator';
import type { ExternalDataSourceDiagnostic, ExternalDataSourceModel } from './externalDataSourceTypes';
import {
  formatExternalDataSourceSummary,
  validateExternalDataSourceModel,
} from './externalDataSourceValidator';
import {
  loadExternalDataSourceFromDisk,
  planAndCommitExternalDataSource,
  resolveExternalDataSourceTableFilePath,
} from './externalDataSourceStorage';

type EdsEditorMessage =
  | { type: 'save'; model: ExternalDataSourceModel; filePath?: string; generation?: number }
  | { type: 'openXml' }
  | { type: 'openTableXml'; tableName: string }
  | { type: 'copySchema'; model?: ExternalDataSourceModel };

/** Specialized visual editor for 1C ExternalDataSource (tables, fields, functions, Designer↔EDT mapping). */
export class ExternalDataSourceEditorProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentName: string | undefined;
  private currentModel: ExternalDataSourceModel | undefined;
  private sessionExpectedRev: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, '..', 'externalDataSourceEditor', 'externalDataSourceWebview.html');
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(
      this.context.extensionPath,
      'src',
      'externalDataSourceEditor',
      'externalDataSourceWebview.html',
    );
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is EdsEditorMessage {
    if (!msg || typeof msg !== 'object') {
      return false;
    }
    const m = msg as Record<string, unknown>;
    switch (m.type) {
      case 'save':
        return Boolean(m.model && typeof m.model === 'object');
      case 'openXml':
        return true;
      case 'openTableXml':
        return typeof m.tableName === 'string' && m.tableName.trim().length > 0;
      case 'copySchema':
        return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
      default:
        return false;
    }
  }

  async show(node: TreeNode, initialTableName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage('У внешнего источника данных отсутствует путь к файлу метаданных.');
      return;
    }

    let model: ExternalDataSourceModel;
    let rev: string;
    try {
      const snapshot = loadExternalDataSourceFromDisk(filePath);
      model = snapshot.model;
      rev = snapshot.rev;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error('Failed to load ExternalDataSource bundle', err);
      void vscode.window.showErrorMessage(detail);
      return;
    }

    const session = this.sessions.begin({
      panel: this.panel,
      target: { filePath, nodeName: node.name },
    });
    this.currentFilePath = filePath;
    this.currentName = model.name || node.name;
    this.currentModel = model;
    this.sessionExpectedRev = rev;

    const title = `Внешний источник: ${this.currentName}`;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'externalDataSourceEditor',
        title,
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [this.context.extensionUri],
        },
      );
      this.panel.onDidDispose(
        () => {
          this.panel = undefined;
          this.currentFilePath = undefined;
          this.currentName = undefined;
          this.currentModel = undefined;
          this.sessionExpectedRev = undefined;
        },
        null,
        this.disposables,
      );
      this.panel.webview.onDidReceiveMessage(
        (message: unknown) => {
          if (this.isValidMessage(message)) {
            void this.handleMessage(message);
          }
        },
        null,
        this.disposables,
      );
    }
    session.panel = this.panel;

    const initialTableIdx = initialTableName
      ? Math.max(
        0,
        model.tables.findIndex(
          (t) => t.name.toLocaleLowerCase('ru-RU') === initialTableName.toLocaleLowerCase('ru-RU'),
        ),
      )
      : 0;
    const payload = {
      model,
      filePath,
      generation: session.generation,
      initialTableIdx,
      diagnostics: validateExternalDataSourceModel(model),
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        '// __EXTERNAL_DATA_SOURCE_DATA_PLACEHOLDER__':
          `window.__EXTERNAL_DATA_SOURCE_DATA__ = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: EdsEditorMessage): Promise<void> {
    const filePath = this.currentFilePath;
    const sourceName = this.currentName;
    if (!filePath || !sourceName) {
      return;
    }

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openXml':
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
        return;
      case 'openTableXml': {
        try {
          const tablePath = resolveExternalDataSourceTableFilePath(filePath, sourceName, msg.tableName);
          if (!fs.existsSync(tablePath)) {
            void vscode.window.showWarningMessage(`Файл таблицы не найден: ${tablePath}`);
            return;
          }
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(tablePath));
        } catch (err) {
          void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      case 'copySchema': {
        const model = msg.model ?? this.currentModel;
        if (model) {
          await vscode.env.clipboard.writeText(formatExternalDataSourceSummary(model));
          void vscode.window.showInformationMessage('Схема внешнего источника данных скопирована в буфер обмена.');
        }
        return;
      }
    }
  }

  private postSaveError(
    session: NonNullable<typeof this.sessions.currentSession>,
    filePath: string,
    generation: number,
    error: string,
    diagnostics?: ExternalDataSourceDiagnostic[],
  ): void {
    session.postMessage({
      type: 'saveResult',
      ok: false,
      filePath,
      generation,
      error,
      ...(diagnostics ? { diagnostics } : {}),
    });
  }

  private async handleSave(
    nextModel: ExternalDataSourceModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentModel) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale ExternalDataSource save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale ExternalDataSource save generation ${requestGeneration}`);
      return;
    }

    const snapshot = session.snapshot();
    const targetFilePath = this.currentFilePath;
    const targetGeneration = snapshot.generation;
    const expectedRev = this.sessionExpectedRev;

    if (this.currentModel.mode === 'readonly') {
      this.postSaveError(session, targetFilePath, targetGeneration, 'Формат EDT (.mdo) доступен только для чтения.');
      return;
    }

    const diagnostics = validateExternalDataSourceModel(nextModel);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      this.postSaveError(session, targetFilePath, targetGeneration, blocking.message, diagnostics);
      return;
    }

    await session.runGuardedSave(snapshot, async () => {
      try {
        const result = await planAndCommitExternalDataSource(targetFilePath, nextModel, {
          kind: 'externalDataSourceEditor.save',
          expectedRev,
          session: { id: targetFilePath, generation: targetGeneration },
        });
        if (!session.isCurrent(snapshot)) {
          return;
        }
        if (result.status !== 'committed' || !result.model) {
          this.postSaveError(
            session,
            targetFilePath,
            targetGeneration,
            result.message ?? 'Не удалось сохранить внешний источник данных.',
          );
          return;
        }
        this.sessionExpectedRev = result.rev;
        this.currentModel = result.model;
        this.currentName = result.model.name;
        session.postMessage({
          type: 'saveResult',
          ok: true,
          filePath: targetFilePath,
          generation: targetGeneration,
          model: result.model,
          diagnostics: validateExternalDataSourceModel(result.model),
          affectedFiles: result.affectedFiles,
        });
      } catch (err) {
        Logger.error('Failed to save ExternalDataSource bundle', err);
        if (session.isCurrent(snapshot)) {
          this.postSaveError(
            session,
            targetFilePath,
            targetGeneration,
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    });
  }

  dispose(): void {
    this.sessions.dispose();
    if (this.panel) {
      this.panel.dispose();
      this.panel = undefined;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
