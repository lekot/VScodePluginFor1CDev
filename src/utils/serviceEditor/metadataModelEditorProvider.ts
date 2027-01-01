import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TreeNode } from '../../models/treeNode';
import { Logger } from '../logger';
import { escapeJsonForScript } from '../escapeJsonForScript';
import { renderSecureWebviewHtml } from '../webviewSecurity';
import { getConfigurationMutationEngine } from '../../services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../../services/configurationSession/atomicFileStorage';
import { projectMutationFailure, unwrapMutationReceipt } from '../../services/configurationSession/mutationReceiptError';
import { EditorSessionCoordinator } from '../../services/editorSession/editorSessionCoordinator';

export interface MetadataModelEditorConfig<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  THandler,
> {
  readonly viewType: string;
  readonly logLabel: string;
  readonly label: string;
  readonly labelGenitive: string;
  readonly mutationKind: string;
  readonly webviewSubdir: string;
  readonly webviewFileName: string;
  readonly dataPlaceholder: string;
  readonly dataGlobalName: string;
  readonly copyMessageType: 'copyRoutes' | 'copyContract';
  readonly copiedToast: string;
  readonly saveProtocol: 'split' | 'unified';
  readonly parseXml: (xml: string, filePath: string) => TModel;
  readonly serializeXml: (model: TModel, originalXml: string) => string;
  readonly validate: (model: TModel, handlerKeys: ReadonlySet<string>) => TDiag[];
  readonly resolveModulePath: (filePath: string, serviceName: string) => string;
  readonly inspectHandlers: (modulePath: string) => Map<string, THandler>;
  readonly openOrCreateHandler: (
    modulePath: string,
    handlerName: string,
    createIfMissing: boolean,
  ) => Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }>;
  readonly formatSummary: (model: TModel) => string;
  readonly buildInitialExtra?: (model: TModel, initialItemName?: string) => Record<string, unknown>;
}

type EditorMessage<TModel> =
  | { type: 'save'; model: TModel; filePath?: string; generation?: number }
  | { type: 'openHandler'; handler: string }
  | { type: 'createHandler'; handler: string }
  | { type: 'openModule' }
  | { type: 'openXml' }
  | { type: 'copyRoutes' | 'copyContract'; model?: TModel }
  | { type: 'refreshHandlers' };

/** Shared webview lifecycle, strict CSP, BSL linkage, and CAS save coordinator for #31 editors. */
export class MetadataModelEditorProvider<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  THandler,
> implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentName: string | undefined;
  private currentModel: TModel | undefined;
  private sessionExpectedHash: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly config: MetadataModelEditorConfig<TModel, TDiag, THandler>,
  ) {}

  private resolveWebviewHtmlPath(): string {
    const primary = path.join(__dirname, '..', '..', this.config.webviewSubdir, this.config.webviewFileName);
    if (fs.existsSync(primary)) {
      return primary;
    }
    const fallback = path.join(this.context.extensionPath, 'src', this.config.webviewSubdir, this.config.webviewFileName);
    return fs.existsSync(fallback) ? fallback : primary;
  }

  private isValidMessage(msg: unknown): msg is EditorMessage<TModel> {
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
      case 'copyContract':
        return m.type === this.config.copyMessageType
          && (m.model === undefined || (typeof m.model === 'object' && m.model !== null));
      default:
        return false;
    }
  }

  async show(node: TreeNode, initialItemName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage(`У ${this.config.labelGenitive} отсутствует путь к файлу метаданных.`);
      return;
    }

    let xmlText: string;
    try {
      xmlText = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      Logger.error(`Failed to read ${this.config.logLabel} XML`, err);
      void vscode.window.showErrorMessage(`Не удалось прочитать файл ${this.config.labelGenitive}.`);
      return;
    }

    let model: TModel;
    try {
      model = this.config.parseXml(xmlText, filePath);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error(`Failed to parse ${this.config.logLabel} XML`, err);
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
    this.sessionExpectedHash = hashContent(xmlText);

    const title = `${this.config.label}: ${this.currentName}`;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      this.panel.title = title;
    } else {
      this.panel = vscode.window.createWebviewPanel(
        this.config.viewType,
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

    const modulePath = this.config.resolveModulePath(filePath, this.currentName);
    const handlerMap = this.config.inspectHandlers(modulePath);
    const payload = {
      model,
      filePath,
      generation: session.generation,
      handlers: Object.fromEntries(handlerMap.entries()),
      diagnostics: this.config.validate(model, new Set(handlerMap.keys())),
      ...(this.config.buildInitialExtra ? this.config.buildInitialExtra(model, initialItemName) : {}),
    };

    const template = fs.readFileSync(this.resolveWebviewHtmlPath(), 'utf8');
    this.panel.webview.html = renderSecureWebviewHtml(template, {
      webview: this.panel.webview,
      csp: { allowUnsafeInlineStyles: true },
      substitutions: {
        [this.config.dataPlaceholder]:
          `window.${this.config.dataGlobalName} = ${escapeJsonForScript(JSON.stringify(payload))};`,
      },
    });
  }

  private async handleMessage(msg: EditorMessage<TModel>): Promise<void> {
    const filePath = this.currentFilePath;
    const serviceName = this.currentName;
    if (!filePath || !serviceName) {
      return;
    }
    const modulePath = this.config.resolveModulePath(filePath, serviceName);

    switch (msg.type) {
      case 'save':
        await this.handleSave(msg.model, msg.filePath, msg.generation);
        return;
      case 'openHandler':
      case 'createHandler': {
        const res = await this.config.openOrCreateHandler(modulePath, msg.handler, msg.type === 'createHandler');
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
      case 'copyRoutes':
      case 'copyContract': {
        const model = msg.model ?? this.currentModel;
        if (model) {
          await vscode.env.clipboard.writeText(this.config.formatSummary(model));
          void vscode.window.showInformationMessage(this.config.copiedToast);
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
    const handlerMap = this.config.inspectHandlers(modulePath);
    const diagnostics = this.config.validate(this.currentModel, new Set(handlerMap.keys()));
    session.postMessage({
      type: 'handlersUpdated',
      handlers: Object.fromEntries(handlerMap.entries()),
      diagnostics,
    });
  }

  private postSaveError(
    session: NonNullable<typeof this.sessions.currentSession>,
    filePath: string,
    generation: number,
    message: string,
    diagnostics?: TDiag[],
  ): void {
    if (this.config.saveProtocol === 'split') {
      session.postMessage({
        type: 'saveError',
        filePath,
        generation,
        message,
        ...(diagnostics ? { diagnostics } : {}),
      });
    } else {
      session.postMessage({
        type: 'saveResult',
        ok: false,
        filePath,
        generation,
        error: message,
        ...(diagnostics ? { diagnostics } : {}),
      });
    }
  }

  private async handleSave(
    nextModel: TModel,
    requestFilePath?: string,
    requestGeneration?: number,
  ): Promise<void> {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentFilePath || !this.currentModel) {
      return;
    }
    if (requestFilePath !== undefined && requestFilePath !== this.currentFilePath) {
      Logger.warn(`Discarding stale ${this.config.logLabel} save for '${requestFilePath}'`);
      return;
    }
    if (requestGeneration !== undefined && requestGeneration !== session.generation) {
      Logger.warn(`Discarding stale ${this.config.logLabel} save generation ${requestGeneration}`);
      return;
    }

    const snapshot = session.snapshot();
    const targetFilePath = this.currentFilePath;
    const targetGeneration = snapshot.generation;
    const snapshotExpectedHash = this.sessionExpectedHash;

    if (this.currentModel.mode === 'readonly') {
      this.postSaveError(session, targetFilePath, targetGeneration, 'Формат EDT (.mdo) доступен только для чтения.');
      return;
    }

    const modulePath = this.config.resolveModulePath(targetFilePath, this.currentName ?? nextModel.name);
    const handlerMap = this.config.inspectHandlers(modulePath);
    const handlerKeys = new Set(handlerMap.keys());
    const diagnostics = this.config.validate(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      this.postSaveError(session, targetFilePath, targetGeneration, blocking.message, diagnostics);
      return;
    }

    await session.runGuardedSave(snapshot, async () => {
      try {
        const receipt = await getConfigurationMutationEngine().transformFile(
          targetFilePath,
          {
            kind: this.config.mutationKind,
            resourcePath: targetFilePath,
            expectedRevision: snapshotExpectedHash,
            session: { id: targetFilePath, generation: targetGeneration },
          },
          async (fileState) => {
            const xml = this.config.serializeXml(nextModel, fileState.content);
            return { content: xml, result: this.config.parseXml(xml, targetFilePath) };
          },
        );
        const failureMessage = receipt.status === 'conflict'
          ? (receipt.code === 'STALE_TARGET_REVISION'
            ? `Конфликт сохранения: файл ${this.config.labelGenitive} был изменён другим процессом.`
            : `Конфликт сохранения ${this.config.labelGenitive}: ${receipt.message}`)
          : receipt.status !== 'committed'
            ? `Ошибка записи файла ${this.config.labelGenitive}: ${receipt.message}`
            : undefined;
        const savedModel = unwrapMutationReceipt(receipt, failureMessage);

        if (session.isCurrent(snapshot)) {
          this.sessionExpectedHash = receipt.newRevision;
          this.currentModel = savedModel;
          const postDiagnostics = this.config.validate(savedModel, handlerKeys);
          if (this.config.saveProtocol === 'split') {
            session.postMessage({
              type: 'saveSuccess',
              filePath: targetFilePath,
              generation: targetGeneration,
              model: savedModel,
              diagnostics: postDiagnostics,
            });
          } else {
            session.postMessage({
              type: 'saveResult',
              ok: true,
              filePath: targetFilePath,
              generation: targetGeneration,
              model: savedModel,
              handlers: Object.fromEntries(handlerMap.entries()),
              diagnostics: postDiagnostics,
            });
          }
        }
      } catch (err) {
        Logger.error(`Failed to save ${this.config.logLabel} XML`, err);
        if (session.isCurrent(snapshot)) {
          const failureProjection = projectMutationFailure(err);
          this.postSaveError(
            session,
            targetFilePath,
            targetGeneration,
            failureProjection?.message ?? `Не удалось сохранить файл ${this.config.labelGenitive}.`,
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
