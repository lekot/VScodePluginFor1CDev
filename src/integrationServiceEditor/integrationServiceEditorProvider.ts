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
import type { IntegrationServiceHandlerInfo, IntegrationServiceModel } from './integrationServiceTypes';
import {
  parseIntegrationServiceXml,
  serializeIntegrationServiceDesignerXml,
} from './integrationServiceXmlCodec';
import {
  formatIntegrationServiceSummary,
  validateIntegrationServiceModel,
} from './integrationServiceValidator';
import {
  inspectIntegrationServiceHandlers,
  openOrCreateIntegrationServiceHandler,
  resolveIntegrationServiceModulePath,
} from './integrationServiceModuleLink';

type IntegrationWebviewMessage =
  | { type: 'save'; model: IntegrationServiceModel; filePath?: string; generation?: number }
  | { type: 'openHandler'; handler: string }
  | { type: 'createHandler'; handler: string }
  | { type: 'openModule' }
  | { type: 'openXml' }
  | { type: 'copyContract'; model?: IntegrationServiceModel }
  | { type: 'refreshHandlers' };

/** Specialized visual editor for 1C IntegrationService channels, directions, and BSL handlers. */
export class IntegrationServiceEditorProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentServiceName: string | undefined;
  private currentModel: IntegrationServiceModel | undefined;
  private sessionExpectedHash: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, 'integrationServiceWebview.html');
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(this.context.extensionPath, 'src', 'integrationServiceEditor', 'integrationServiceWebview.html');
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is IntegrationWebviewMessage {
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
      case 'copyContract':
        return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
      default:
        return false;
    }
  }

  async show(node: TreeNode, initialChannelName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage('У сервиса интеграции отсутствует путь к файлу метаданных.');
      return;
    }

    let xmlText: string;
    try {
      xmlText = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      Logger.error('Failed to read IntegrationService XML', err);
      void vscode.window.showErrorMessage('Не удалось прочитать файл сервиса интеграции.');
      return;
    }

    let model: IntegrationServiceModel;
    try {
      model = parseIntegrationServiceXml(xmlText, filePath);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error('Failed to parse IntegrationService XML', err);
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

    const title = `Сервис интеграции: ${this.currentServiceName}`;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'integrationServiceEditor',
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
          if (this.isValidMessage(message)) {
            void this.handleMessage(message);
          }
        },
        null,
        this.disposables,
      );
    }
    session.panel = this.panel;

    const modulePath = resolveIntegrationServiceModulePath(filePath, this.currentServiceName);
    const handlerMap = inspectIntegrationServiceHandlers(modulePath);
    const initialChannelIdx = initialChannelName
      ? model.channels.findIndex(
        (ch) => ch.name.toLocaleLowerCase('ru-RU') === initialChannelName.toLocaleLowerCase('ru-RU'),
      )
      : 0;
    const payload = {
      model,
      filePath,
      generation: session.generation,
      handlers: Object.fromEntries(handlerMap.entries()),
      diagnostics: validateIntegrationServiceModel(model, new Set(handlerMap.keys())),
      initialChannelIdx,
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        '// __INTEGRATION_SERVICE_DATA_PLACEHOLDER__':
          `window.__INTEGRATION_SERVICE_DATA__ = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: IntegrationWebviewMessage): Promise<void> {
    const filePath = this.currentFilePath;
    const serviceName = this.currentServiceName;
    if (!filePath || !serviceName) {
      return;
    }
    const modulePath = resolveIntegrationServiceModulePath(filePath, serviceName);

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openHandler':
      case 'createHandler': {
        const res = await openOrCreateIntegrationServiceHandler(modulePath, msg.handler, msg.type === 'createHandler');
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
      case 'copyContract': {
        const model = msg.model ?? this.currentModel;
        if (model) {
          await vscode.env.clipboard.writeText(formatIntegrationServiceSummary(model));
          void vscode.window.showInformationMessage('Контракт сервиса интеграции скопирован в буфер обмена.');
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
    const handlerMap = inspectIntegrationServiceHandlers(modulePath);
    const handlers: Record<string, IntegrationServiceHandlerInfo> = Object.fromEntries(handlerMap.entries());
    const diagnostics = validateIntegrationServiceModel(this.currentModel, new Set(handlerMap.keys()));
    session.postMessage({ type: 'handlersUpdated', handlers, diagnostics });
  }

  private async handleSave(
    nextModel: IntegrationServiceModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentModel) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale IntegrationService save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale IntegrationService save generation ${requestGeneration}`);
      return;
    }

    const snapshot = session.snapshot();
    const targetFilePath = this.currentFilePath;
    const targetGeneration = snapshot.generation;
    const snapshotExpectedHash = this.sessionExpectedHash;

    if (this.currentModel.mode === 'readonly') {
      session.postMessage({
        type: 'saveResult',
        ok: false,
        filePath: targetFilePath,
        generation: targetGeneration,
        error: 'Формат EDT (.mdo) доступен только для чтения.',
      });
      return;
    }

    const modulePath = resolveIntegrationServiceModulePath(targetFilePath, this.currentServiceName ?? nextModel.name);
    const handlerMap = inspectIntegrationServiceHandlers(modulePath);
    const handlerKeys = new Set(handlerMap.keys());
    const diagnostics = validateIntegrationServiceModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      session.postMessage({
        type: 'saveResult',
        ok: false,
        filePath: targetFilePath,
        generation: targetGeneration,
        error: blocking.message,
        diagnostics,
      });
      return;
    }

    await session.runGuardedSave(snapshot, async () => {
      try {
        const receipt = await getConfigurationMutationEngine().transformFile(
          targetFilePath,
          {
            kind: 'integrationServiceEditor.save',
            resourcePath: targetFilePath,
            expectedRevision: snapshotExpectedHash,
            session: { id: targetFilePath, generation: targetGeneration },
          },
          async (fileState) => {
            const xml = serializeIntegrationServiceDesignerXml(nextModel, fileState.content);
            return { content: xml, result: parseIntegrationServiceXml(xml, targetFilePath) };
          },
        );
        const failureMessage = receipt.status === 'conflict'
          ? (receipt.code === 'STALE_TARGET_REVISION'
            ? 'Конфликт сохранения: файл сервиса интеграции был изменён другим процессом.'
            : `Конфликт сохранения сервиса интеграции: ${receipt.message}`)
          : receipt.status !== 'committed'
            ? `Ошибка записи файла сервиса интеграции: ${receipt.message}`
            : undefined;
        const savedModel = unwrapMutationReceipt(receipt, failureMessage);

        if (session.isCurrent(snapshot)) {
          this.sessionExpectedHash = receipt.newRevision;
          this.currentModel = savedModel;
          session.postMessage({
            type: 'saveResult',
            ok: true,
            filePath: targetFilePath,
            generation: targetGeneration,
            model: savedModel,
            handlers: Object.fromEntries(handlerMap.entries()),
            diagnostics: validateIntegrationServiceModel(savedModel, handlerKeys),
          });
        }
      } catch (err) {
        Logger.error('Failed to save IntegrationService XML', err);
        if (session.isCurrent(snapshot)) {
          const failureProjection = projectMutationFailure(err);
          session.postMessage({
            type: 'saveResult',
            ok: false,
            filePath: targetFilePath,
            generation: targetGeneration,
            error: failureProjection?.message ?? 'Не удалось сохранить файл сервиса интеграции.',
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
