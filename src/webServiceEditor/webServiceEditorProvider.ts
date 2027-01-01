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
import type {
  WebServiceEditorDocument,
  WebServiceHandlerInfo,
  WebServiceModel,
} from './webServiceTypes';
import { parseWebServiceXml, serializeWebServiceDesignerXml } from './webServiceXmlCodec';
import { formatWebServiceSummary, validateWebServiceModel } from './webServiceValidator';
import {
  inspectWebServiceHandlers,
  openOrCreateWebServiceHandler,
  resolveWebServiceModulePath,
  resolveWsReferenceWsdlPath,
} from './webServiceModuleLink';

type WebServiceWebviewMessage =
  | { type: 'save'; model: WebServiceModel; filePath?: string; generation?: number }
  | { type: 'openHandler'; procedureName: string; parameterNames?: string[]; hasReturnValue?: boolean }
  | { type: 'createHandler'; procedureName: string; parameterNames?: string[]; hasReturnValue?: boolean }
  | { type: 'openModule' }
  | { type: 'openXml' }
  | { type: 'openWsdl' }
  | { type: 'copyContract'; document?: WebServiceEditorDocument }
  | { type: 'refreshHandlers' };

/** Specialized visual editor for 1C WebService (SOAP) and WSReference (WSDL readonly). */
export class WebServiceEditorProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentServiceName: string | undefined;
  private currentDocument: WebServiceEditorDocument | undefined;
  private currentWsdlPath: string | undefined;
  private sessionExpectedHash: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, 'webServiceWebview.html');
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(this.context.extensionPath, 'src', 'webServiceEditor', 'webServiceWebview.html');
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is WebServiceWebviewMessage {
    if (!msg || typeof msg !== 'object') {
      return false;
    }
    const m = msg as Record<string, unknown>;
    switch (m.type) {
      case 'save':
        return Boolean(m.model && typeof m.model === 'object');
      case 'openHandler':
      case 'createHandler':
        return typeof m.procedureName === 'string';
      case 'openModule':
      case 'openXml':
      case 'openWsdl':
      case 'refreshHandlers':
        return true;
      case 'copyContract':
        return m.document === undefined || (typeof m.document === 'object' && m.document !== null);
      default:
        return false;
    }
  }

  async show(node: TreeNode, initialOperationName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage('У Web-сервиса отсутствует путь к файлу метаданных.');
      return;
    }

    let xmlText: string;
    try {
      xmlText = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      Logger.error('Failed to read WebService XML', err);
      void vscode.window.showErrorMessage('Не удалось прочитать файл Web-сервиса.');
      return;
    }

    const candidateWsdlPath = resolveWsReferenceWsdlPath(filePath, node.name);
    let wsdlText: string | undefined;
    let resolvedWsdlPath: string | undefined;
    if (fs.existsSync(candidateWsdlPath)) {
      try {
        wsdlText = fs.readFileSync(candidateWsdlPath, 'utf8');
        resolvedWsdlPath = candidateWsdlPath;
      } catch {
        // Unreadable WSDL keeps metadata properties visible without failing.
      }
    }

    let document: WebServiceEditorDocument;
    try {
      document = parseWebServiceXml(xmlText, filePath, wsdlText, resolvedWsdlPath);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error('Failed to parse WebService XML', err);
      void vscode.window.showErrorMessage(detail);
      return;
    }

    const session = this.sessions.begin({
      panel: this.panel,
      target: { filePath, nodeName: node.name },
    });
    this.currentFilePath = filePath;
    this.currentServiceName = document.name || node.name;
    this.currentDocument = document;
    this.currentWsdlPath = document.kind === 'wsReference' ? document.wsdlPath : undefined;
    this.sessionExpectedHash = hashContent(xmlText);

    const title = document.kind === 'wsReference'
      ? `WS-ссылка: ${this.currentServiceName}`
      : `Web-сервис: ${this.currentServiceName}`;

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        'webServiceEditor',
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
          this.currentDocument = undefined;
          this.currentWsdlPath = undefined;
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

    const modulePath = resolveWebServiceModulePath(filePath, this.currentServiceName);
    const handlerMap = document.kind === 'webService'
      ? inspectWebServiceHandlers(modulePath)
      : new Map<string, WebServiceHandlerInfo>();
    const handlersObj = Object.fromEntries(handlerMap.entries());
    const diagnostics = document.kind === 'webService'
      ? validateWebServiceModel(document, new Set(handlerMap.keys()))
      : [];
    const initialOperationIdx = document.kind === 'webService' && initialOperationName
      ? document.operations.findIndex(
        (op) => op.name.toLocaleLowerCase('ru-RU') === initialOperationName.toLocaleLowerCase('ru-RU'),
      )
      : -1;

    const payload = {
      document,
      filePath,
      generation: session.generation,
      handlers: handlersObj,
      diagnostics,
      initialOperationIdx,
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        '// __WEB_SERVICE_DATA_PLACEHOLDER__':
          `window.__WEB_SERVICE_DATA__ = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: WebServiceWebviewMessage): Promise<void> {
    const filePath = this.currentFilePath;
    const serviceName = this.currentServiceName;
    if (!filePath || !serviceName) {
      return;
    }
    const modulePath = resolveWebServiceModulePath(filePath, serviceName);

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openHandler':
      case 'createHandler': {
        const res = await openOrCreateWebServiceHandler(
          modulePath,
          msg.procedureName,
          Array.isArray(msg.parameterNames) ? msg.parameterNames : [],
          Boolean(msg.hasReturnValue),
          msg.type === 'createHandler',
        );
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
      case 'openWsdl':
        if (this.currentWsdlPath) {
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(this.currentWsdlPath));
        }
        return;
      case 'copyContract': {
        const doc = msg.document ?? this.currentDocument;
        if (doc) {
          await vscode.env.clipboard.writeText(formatWebServiceSummary(doc));
          void vscode.window.showInformationMessage('Контракт Web-сервиса скопирован в буфер обмена.');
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
    if (!session || !session.isCurrent() || !this.currentDocument || this.currentDocument.kind !== 'webService') {
      return;
    }
    const handlerMap = inspectWebServiceHandlers(modulePath);
    const handlers: Record<string, WebServiceHandlerInfo> = Object.fromEntries(handlerMap.entries());
    const diagnostics = validateWebServiceModel(this.currentDocument, new Set(handlerMap.keys()));
    session.postMessage({ type: 'handlersUpdated', handlers, diagnostics });
  }

  private async handleSave(
    nextModel: WebServiceModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentDocument) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale WebService save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale WebService save generation ${requestGeneration}`);
      return;
    }

    const snapshot = session.snapshot();
    const targetFilePath = this.currentFilePath;
    const targetGeneration = snapshot.generation;
    const snapshotExpectedHash = this.sessionExpectedHash;

    if (this.currentDocument.kind !== 'webService' || this.currentDocument.mode === 'readonly') {
      session.postMessage({
        type: 'saveResult',
        ok: false,
        filePath: targetFilePath,
        generation: targetGeneration,
        error: 'Объект открыт только для чтения.',
      });
      return;
    }

    const modulePath = resolveWebServiceModulePath(targetFilePath, this.currentServiceName ?? nextModel.name);
    const handlerMap = inspectWebServiceHandlers(modulePath);
    const handlerKeys = new Set(handlerMap.keys());
    const diagnostics = validateWebServiceModel(nextModel, handlerKeys);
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
        const mutationEngine = getConfigurationMutationEngine();
        const receipt = await mutationEngine.transformFile(
          targetFilePath,
          {
            kind: 'webServiceEditor.save',
            resourcePath: targetFilePath,
            expectedRevision: snapshotExpectedHash,
            session: { id: targetFilePath, generation: targetGeneration },
          },
          async (fileState) => {
            const xml = serializeWebServiceDesignerXml(nextModel, fileState.content);
            const reparsed = parseWebServiceXml(xml, targetFilePath);
            if (reparsed.kind !== 'webService') {
              throw new Error('Сериализованный XML не является WebService.');
            }
            return { content: xml, result: reparsed };
          },
        );

        let failureMessage: string | undefined;
        if (receipt.status === 'conflict') {
          failureMessage = receipt.code === 'STALE_TARGET_REVISION'
            ? 'Конфликт сохранения: файл Web-сервиса был изменён другим процессом.'
            : `Конфликт сохранения Web-сервиса: ${receipt.message}`;
        } else if (receipt.status !== 'committed') {
          failureMessage = `Ошибка записи файла Web-сервиса: ${receipt.message}`;
        }
        const savedModel = unwrapMutationReceipt(receipt, failureMessage);

        if (session.isCurrent(snapshot)) {
          this.sessionExpectedHash = receipt.newRevision;
          this.currentDocument = savedModel;
          const postDiagnostics = validateWebServiceModel(savedModel, handlerKeys);
          session.postMessage({
            type: 'saveResult',
            ok: true,
            filePath: targetFilePath,
            generation: targetGeneration,
            document: savedModel,
            handlers: Object.fromEntries(handlerMap.entries()),
            diagnostics: postDiagnostics,
          });
        }
      } catch (err) {
        Logger.error('Failed to save WebService XML', err);
        if (session.isCurrent(snapshot)) {
          const failureProjection = projectMutationFailure(err);
          session.postMessage({
            type: 'saveResult',
            ok: false,
            filePath: targetFilePath,
            generation: targetGeneration,
            error: failureProjection?.message ?? 'Не удалось сохранить файл Web-сервиса.',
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
