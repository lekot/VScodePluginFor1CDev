import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TreeNode } from '../models/treeNode';
import { Logger } from '../utils/logger';
import { escapeJsonForScript } from '../utils/escapeJsonForScript';
import { renderSecureWebviewHtml } from '../utils/webviewSecurity';
import { getConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { projectMutationFailure, unwrapMutationReceipt } from '../services/configurationSession/mutationReceiptError';
import { EditorSessionCoordinator } from '../services/editorSession/editorSessionCoordinator';
import type { HttpServiceHandlerInfo, HttpServiceModel } from './httpServiceTypes';
import { parseHttpServiceXml, serializeHttpServiceDesignerXml } from './httpServiceXmlCodec';
import { formatRoutesSummary, validateHttpServiceModel } from './httpServiceValidator';
import {
  inspectHttpServiceHandlers,
  openOrCreateHttpServiceHandler,
  resolveHttpServiceModulePath,
} from './httpServiceModuleLink';

type HttpServiceWebviewMessage =
  | { type: 'save'; model: HttpServiceModel; filePath?: string; generation?: number }
  | { type: 'openHandler'; handler: string }
  | { type: 'createHandler'; handler: string }
  | { type: 'openModule' }
  | { type: 'openXml' }
  | { type: 'copyRoutes'; model?: HttpServiceModel }
  | { type: 'refreshHandlers' };

/** Specialized visual editor for 1C HTTPService URL templates, methods, and BSL handlers. */
export class HttpServiceEditorProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentServiceName: string | undefined;
  private currentModel: HttpServiceModel | undefined;
  private sessionExpectedHash: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, 'httpServiceWebview.html');
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(this.context.extensionPath, 'src', 'httpServiceEditor', 'httpServiceWebview.html');
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is HttpServiceWebviewMessage {
    if (!msg || typeof msg !== 'object') {
      return false;
    }
    const m = msg as Record<string, unknown>;
    switch (m.type) {
      case 'save':
        return Boolean(m.model && typeof m.model === 'object');
      case 'openHandler':
      case 'createHandler':
        return typeof m.handler === 'string';
      case 'openModule':
      case 'openXml':
      case 'refreshHandlers':
        return true;
      case 'copyRoutes':
        return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
      default:
        return false;
    }
  }

  async show(node: TreeNode, initialTemplateName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage('У HTTP-сервиса отсутствует путь к файлу метаданных.');
      return;
    }

    let xmlText: string;
    try {
      xmlText = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      Logger.error('Failed to read HTTPService XML', err);
      void vscode.window.showErrorMessage('Не удалось прочитать файл HTTP-сервиса.');
      return;
    }

    let model: HttpServiceModel;
    try {
      model = parseHttpServiceXml(xmlText, filePath);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error('Failed to parse HTTPService XML', err);
      void vscode.window.showErrorMessage(detail);
      return;
    }

    const session = this.sessions.begin({
      panel: this.panel,
      target: { filePath, nodeName: node.name },
    });
    this.currentFilePath = filePath;
    this.currentServiceName = model.name || node.name;
    this.currentModel = model;
    this.sessionExpectedHash = hashContent(xmlText);

    const title = `HTTP-сервис: ${this.currentServiceName}`;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'httpServiceEditor',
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
          this.currentServiceName = undefined;
          this.currentModel = undefined;
          this.sessionExpectedHash = undefined;
        },
        null,
        this.disposables,
      );
      this.panel.webview.onDidReceiveMessage(
        (message: unknown) => {
          if (!this.isValidMessage(message)) {
            return;
          }
          void this.handleMessage(message);
        },
        null,
        this.disposables,
      );
    }
    session.panel = this.panel;

    const modulePath = resolveHttpServiceModulePath(filePath, this.currentServiceName);
    const handlerMap = inspectHttpServiceHandlers(modulePath);
    const handlersObj = Object.fromEntries(handlerMap.entries());
    const diagnostics = validateHttpServiceModel(model, new Set(handlerMap.keys()));

    const payload = {
      model,
      filePath,
      generation: session.generation,
      handlers: handlersObj,
      diagnostics,
      ...(initialTemplateName ? { initialTemplateName } : {}),
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        '// __HTTP_SERVICE_DATA_PLACEHOLDER__':
          `window.__httpServiceData = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: HttpServiceWebviewMessage): Promise<void> {
    const filePath = this.currentFilePath;
    const serviceName = this.currentServiceName;
    if (!filePath || !serviceName) {
      return;
    }
    const modulePath = resolveHttpServiceModulePath(filePath, serviceName);

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openHandler':
      case 'createHandler': {
        const res = await openOrCreateHttpServiceHandler(modulePath, msg.handler, msg.type === 'createHandler');
        if (!res.opened && res.message) {
          void vscode.window.showWarningMessage(res.message);
        } else if (res.created) {
          this.postRefreshedHandlers(modulePath);
        }
        return;
      }
      case 'openModule':
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(modulePath));
        return;
      case 'openXml':
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
        return;
      case 'copyRoutes': {
        const model = msg.model ?? this.currentModel;
        if (model) {
          await vscode.env.clipboard.writeText(formatRoutesSummary(model));
          void vscode.window.showInformationMessage('Маршруты HTTP-сервиса скопированы в буфер обмена.');
        }
        return;
      }
      case 'refreshHandlers':
        this.postRefreshedHandlers(modulePath);
        return;
    }
  }

  private postRefreshedHandlers(modulePath: string): void {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentModel) {
      return;
    }
    const handlerMap = inspectHttpServiceHandlers(modulePath);
    const handlers: Record<string, HttpServiceHandlerInfo> = Object.fromEntries(handlerMap.entries());
    const diagnostics = validateHttpServiceModel(this.currentModel, new Set(handlerMap.keys()));
    session.postMessage({ type: 'handlersUpdated', handlers, diagnostics });
  }

  private async handleSave(
    nextModel: HttpServiceModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentModel) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale HTTPService save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale HTTPService save generation ${requestGeneration}`);
      return;
    }

    const snapshot = session.snapshot();
    const targetFilePath = this.currentFilePath;
    const targetGeneration = snapshot.generation;
    const snapshotExpectedHash = this.sessionExpectedHash;

    if (this.currentModel.mode === 'readonly') {
      session.postMessage({
        type: 'saveError',
        filePath: targetFilePath,
        generation: targetGeneration,
        message: 'Формат EDT (.mdo) доступен только для чтения.',
      });
      return;
    }

    const modulePath = resolveHttpServiceModulePath(targetFilePath, this.currentServiceName ?? nextModel.name);
    const handlerKeys = new Set(inspectHttpServiceHandlers(modulePath).keys());
    const diagnostics = validateHttpServiceModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      session.postMessage({
        type: 'saveError',
        filePath: targetFilePath,
        generation: targetGeneration,
        message: blocking.message,
        diagnostics,
      });
      return;
    }

    await session.runGuardedSave(snapshot, async () => {
      try {
        const mutationEngine = getConfigurationMutationEngine();
        const receipt = await mutationEngine.transformFile(
          targetFilePath,
          {
            kind: 'httpServiceEditor.save',
            resourcePath: targetFilePath,
            expectedRevision: snapshotExpectedHash,
            session: { id: targetFilePath, generation: targetGeneration },
          },
          async (fileState) => {
            const xml = serializeHttpServiceDesignerXml(nextModel, fileState.content);
            const reparsed = parseHttpServiceXml(xml, targetFilePath);
            return { content: xml, result: reparsed };
          },
        );

        let failureMessage: string | undefined;
        if (receipt.status === 'conflict') {
          failureMessage = receipt.code === 'STALE_TARGET_REVISION'
            ? 'Конфликт сохранения: файл HTTP-сервиса был изменён другим процессом.'
            : `Конфликт сохранения HTTP-сервиса: ${receipt.message}`;
        } else if (receipt.status !== 'committed') {
          failureMessage = `Ошибка записи файла HTTP-сервиса: ${receipt.message}`;
        }
        const savedModel = unwrapMutationReceipt(receipt, failureMessage);

        if (session.isCurrent(snapshot)) {
          this.sessionExpectedHash = receipt.newRevision;
          this.currentModel = savedModel;
          const postDiagnostics = validateHttpServiceModel(savedModel, handlerKeys);
          session.postMessage({
            type: 'saveSuccess',
            filePath: targetFilePath,
            generation: targetGeneration,
            model: savedModel,
            diagnostics: postDiagnostics,
          });
        }
      } catch (err) {
        Logger.error('Failed to save HTTPService XML', err);
        if (session.isCurrent(snapshot)) {
          const failureProjection = projectMutationFailure(err);
          session.postMessage({
            type: 'saveError',
            filePath: targetFilePath,
            generation: targetGeneration,
            ...(failureProjection ?? { message: 'Не удалось сохранить файл HTTP-сервиса.' }),
          });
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
