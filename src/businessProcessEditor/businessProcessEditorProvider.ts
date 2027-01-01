import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TreeNode } from '../models/treeNode';
import { Logger } from '../utils/logger';
import { escapeJsonForScript } from '../utils/escapeJsonForScript';
import { renderSecureWebviewHtml } from '../utils/webviewSecurity';
import { EditorSessionCoordinator } from '../services/editorSession/editorSessionCoordinator';
import type { BusinessProcessDiagnostic, BusinessProcessModel } from './businessProcessTypes';
import {
  formatBusinessProcessSummary,
  validateBusinessProcessModel,
} from './businessProcessValidator';
import {
  inspectBusinessProcessHandlers,
  openOrCreateBusinessProcessHandler,
  resolveBusinessProcessModulePath,
} from './businessProcessModuleLink';
import {
  loadBusinessProcessFromDisk,
  planAndCommitBusinessProcess,
  resolveBusinessProcessFlowchartPath,
} from './businessProcessStorage';

type BpEditorMessage =
  | { type: 'save'; model: BusinessProcessModel; filePath?: string; generation?: number }
  | { type: 'openXml' }
  | { type: 'openFlowchartXml' }
  | { type: 'openModule' }
  | { type: 'openHandler'; handler: string; eventName: string }
  | { type: 'createHandler'; handler: string; eventName: string }
  | { type: 'refreshHandlers' }
  | { type: 'copyRouteMap'; model?: BusinessProcessModel };

/** Specialized visual route map editor for 1C BusinessProcess (`Ext/Flowchart.xml`). */
export class BusinessProcessEditorProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentName: string | undefined;
  private currentModel: BusinessProcessModel | undefined;
  private sessionExpectedRev: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, '..', 'businessProcessEditor', 'businessProcessWebview.html');
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(this.context.extensionPath, 'src', 'businessProcessEditor', 'businessProcessWebview.html');
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is BpEditorMessage {
    if (!msg || typeof msg !== 'object') {
      return false;
    }
    const m = msg as Record<string, unknown>;
    switch (m.type) {
      case 'save':
        return Boolean(m.model && typeof m.model === 'object');
      case 'openHandler':
      case 'createHandler':
        return typeof m.handler === 'string' && typeof m.eventName === 'string';
      case 'openXml':
      case 'openFlowchartXml':
      case 'openModule':
      case 'refreshHandlers':
        return true;
      case 'copyRouteMap':
        return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
      default:
        return false;
    }
  }

  async show(node: TreeNode): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage('У бизнес-процесса отсутствует путь к файлу метаданных.');
      return;
    }

    let model: BusinessProcessModel;
    let rev: string;
    try {
      const snapshot = loadBusinessProcessFromDisk(filePath);
      model = snapshot.model;
      rev = snapshot.rev;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error('Failed to load BusinessProcess bundle', err);
      void vscode.window.showErrorMessage(detail);
      return;
    }

    const session = this.sessions.begin({ panel: this.panel, target: { filePath, nodeName: node.name } });
    this.currentFilePath = filePath;
    this.currentName = model.name || node.name;
    this.currentModel = model;
    this.sessionExpectedRev = rev;

    const title = `Карта маршрута: ${this.currentName}`;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'businessProcessEditor',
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

    const modulePath = resolveBusinessProcessModulePath(filePath, this.currentName);
    const handlerMap = inspectBusinessProcessHandlers(modulePath);
    const payload = {
      model,
      filePath,
      generation: session.generation,
      handlers: Object.fromEntries(handlerMap.entries()),
      diagnostics: validateBusinessProcessModel(model, new Set(handlerMap.keys())),
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        '// __BUSINESS_PROCESS_DATA_PLACEHOLDER__':
          `window.__BUSINESS_PROCESS_DATA__ = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: BpEditorMessage): Promise<void> {
    const filePath = this.currentFilePath;
    const bpName = this.currentName;
    if (!filePath || !bpName) {
      return;
    }
    const modulePath = resolveBusinessProcessModulePath(filePath, bpName);

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openXml':
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
        return;
      case 'openFlowchartXml': {
        const flowPath = resolveBusinessProcessFlowchartPath(filePath, bpName);
        if (!fs.existsSync(flowPath)) {
          void vscode.window.showWarningMessage(`Файл карты маршрута не найден: ${flowPath}`);
          return;
        }
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(flowPath));
        return;
      }
      case 'openModule':
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(modulePath));
        return;
      case 'openHandler':
      case 'createHandler': {
        const res = await openOrCreateBusinessProcessHandler(
          modulePath,
          msg.handler,
          msg.eventName,
          msg.type === 'createHandler',
        );
        if (!res.opened && res.message) {
          void vscode.window.showWarningMessage(res.message);
        } else if (res.created) {
          this.postRefreshedHandlers(modulePath);
        }
        return;
      }
      case 'refreshHandlers':
        this.postRefreshedHandlers(modulePath);
        return;
      case 'copyRouteMap': {
        const model = msg.model ?? this.currentModel;
        if (model) {
          await vscode.env.clipboard.writeText(formatBusinessProcessSummary(model));
          void vscode.window.showInformationMessage('Описание карты маршрута скопировано в буфер обмена.');
        }
        return;
      }
    }
  }

  private postRefreshedHandlers(modulePath: string): void {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentModel) {
      return;
    }
    const handlerMap = inspectBusinessProcessHandlers(modulePath);
    session.postMessage({
      type: 'handlersUpdated',
      handlers: Object.fromEntries(handlerMap.entries()),
      diagnostics: validateBusinessProcessModel(this.currentModel, new Set(handlerMap.keys())),
    });
  }

  private postSaveError(
    session: NonNullable<typeof this.sessions.currentSession>,
    filePath: string,
    generation: number,
    error: string,
    diagnostics?: BusinessProcessDiagnostic[],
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
    nextModel: BusinessProcessModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentModel) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale BusinessProcess save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale BusinessProcess save generation ${requestGeneration}`);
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

    const modulePath = resolveBusinessProcessModulePath(targetFilePath, this.currentName ?? nextModel.name);
    const handlerMap = inspectBusinessProcessHandlers(modulePath);
    const handlerKeys = new Set(handlerMap.keys());
    const diagnostics = validateBusinessProcessModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      this.postSaveError(session, targetFilePath, targetGeneration, blocking.message, diagnostics);
      return;
    }

    await session.runGuardedSave(snapshot, async () => {
      try {
        const result = await planAndCommitBusinessProcess(targetFilePath, nextModel, {
          kind: 'businessProcessEditor.save',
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
            result.message ?? 'Не удалось сохранить бизнес-процесс.',
          );
          return;
        }
        this.sessionExpectedRev = result.rev;
        this.currentModel = result.model;
        session.postMessage({
          type: 'saveResult',
          ok: true,
          filePath: targetFilePath,
          generation: targetGeneration,
          model: result.model,
          handlers: Object.fromEntries(handlerMap.entries()),
          diagnostics: validateBusinessProcessModel(result.model, handlerKeys),
          affectedFiles: result.affectedFiles,
        });
      } catch (err) {
        Logger.error('Failed to save BusinessProcess bundle', err);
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
