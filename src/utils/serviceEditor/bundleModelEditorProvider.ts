import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TreeNode } from '../../models/treeNode';
import { Logger } from '../logger';
import { escapeJsonForScript } from '../escapeJsonForScript';
import { resolveBundledHtmlPath } from '../resolveBundledAssetPath';
import { renderSecureWebviewHtml } from '../webviewSecurity';
import { EditorSessionCoordinator } from '../../services/editorSession/editorSessionCoordinator';
import type { BundleCommitResult } from './multiFileBundleHelper';

export interface BundleEditorConfig<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TAffected,
> {
  readonly viewType: string;
  readonly logLabel: string;
  readonly titlePrefix: string;
  readonly labelGenitive: string;
  readonly mutationKind: string;
  readonly webviewSubdir: string;
  readonly webviewFileName: string;
  readonly dataPlaceholder: string;
  readonly dataGlobalName: string;
  readonly modelKey?: 'model' | 'document';
  readonly saveProtocol?: 'unified' | 'split';
  readonly includeHandlersOnSaveSuccess?: boolean;
  readonly includeAffectedFilesOnSaveSuccess?: boolean;
  readonly readonlyError: string;
  readonly saveErrorFallback: string;
  readonly getTitle?: (model: TModel, fallbackName: string) => string;
  readonly loadFromDisk: (filePath: string, nodeName: string) => { readonly model: TModel; readonly rev: string };
  readonly commit: (
    filePath: string,
    nextModel: TModel,
    options: { kind: string; expectedRev?: string; session: { id: string; generation: number } },
  ) => Promise<BundleCommitResult<TModel, TAffected>>;
  readonly validate: (model: TModel, handlerKeys?: ReadonlySet<string>) => TDiag[];
  readonly isValidCustomMessage?: (msg: Record<string, unknown>) => boolean;
  readonly handleCustomMessage?: (ctx: BundleCustomMessageContext<TModel, TDiag>) => Promise<void>;
  readonly inspectHandlers?: (filePath: string, name: string) => {
    readonly handlers: Readonly<Record<string, unknown>>;
    readonly handlerKeys: ReadonlySet<string>;
  };
  readonly buildInitialExtra?: (model: TModel, initialItemName?: string) => Record<string, unknown>;
}

export interface BundleCustomMessageContext<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
> {
  readonly msg: Record<string, unknown>;
  readonly filePath: string;
  readonly name: string;
  readonly currentModel: TModel | undefined;
  readonly postHandlersUpdated: () => void;
  readonly postMessage: (payload: unknown) => void;
  readonly _diagType?: TDiag;
}

/** Shared webview lifecycle, strict CSP, stale-save guard, and atomic multi-file commit base for #31 bundle editors. */
export class BundleModelEditorProvider<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TAffected,
> implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private readonly sessions = new EditorSessionCoordinator<{ filePath: string; nodeName: string }>();
  private currentFilePath: string | undefined;
  private currentName: string | undefined;
  private currentModel: TModel | undefined;
  private sessionExpectedRev: string | undefined;

  get sessionGeneration(): number {
    return this.sessions.generation;
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly config: BundleEditorConfig<TModel, TDiag, TAffected>,
  ) {}

  private resolveWebviewHtmlPath(): string {
    return resolveBundledHtmlPath(
      __dirname,
      this.context.extensionPath,
      path.join(this.config.webviewSubdir, this.config.webviewFileName),
    );
  }

  private isValidMessage(msg: unknown): msg is Record<string, unknown> {
    if (!msg || typeof msg !== 'object') {
      return false;
    }
    const m = msg as Record<string, unknown>;
    if (m.type === 'save') {
      return Boolean(m.model && typeof m.model === 'object');
    }
    if (m.type === 'openXml') {
      return true;
    }
    return Boolean(this.config.isValidCustomMessage?.(m));
  }

  async show(node: TreeNode, initialItemName?: string): Promise<void> {
    const filePath = node.filePath;
    if (!filePath) {
      void vscode.window.showErrorMessage(`У ${this.config.labelGenitive} отсутствует путь к файлу метаданных.`);
      return;
    }

    let model: TModel;
    let rev: string;
    try {
      const snapshot = this.config.loadFromDisk(filePath, node.name);
      model = snapshot.model;
      rev = snapshot.rev;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      Logger.error(`Failed to load ${this.config.logLabel} bundle`, err);
      void vscode.window.showErrorMessage(detail);
      return;
    }

    const session = this.sessions.begin({ panel: this.panel, target: { filePath, nodeName: node.name } });
    this.currentFilePath = filePath;
    this.currentName = model.name || node.name;
    this.currentModel = model;
    this.sessionExpectedRev = rev;

    const title = this.config.getTitle
      ? this.config.getTitle(model, this.currentName)
      : `${this.config.titlePrefix}: ${this.currentName}`;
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
          this.sessionExpectedRev = undefined;
        },
        null,
        this.disposables,
      );
      this.panel.webview.onDidReceiveMessage(
        (message: unknown) => {
          if (this.isValidMessage(message)) {
            void this.dispatchMessage(message);
          }
        },
        null,
        this.disposables,
      );
    }
    session.panel = this.panel;

    const inspected = this.config.inspectHandlers?.(filePath, this.currentName);
    const modelKey = this.config.modelKey ?? 'model';
    const payload = {
      [modelKey]: model,
      filePath,
      generation: session.generation,
      ...(inspected ? { handlers: inspected.handlers } : {}),
      diagnostics: this.config.validate(model, inspected?.handlerKeys),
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

  private async dispatchMessage(msg: Record<string, unknown>): Promise<void> {
    const filePath = this.currentFilePath;
    const name = this.currentName;
    if (!filePath || !name) {
      return;
    }
    if (msg.type === 'save') {
      await this.handleSave(
        msg.model as TModel,
        typeof msg.filePath === 'string' ? msg.filePath : undefined,
        typeof msg.generation === 'number' ? msg.generation : undefined,
      );
      return;
    }
    if (msg.type === 'openXml') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
      return;
    }
    if (this.config.handleCustomMessage) {
      await this.config.handleCustomMessage({
        msg,
        filePath,
        name,
        currentModel: this.currentModel,
        postHandlersUpdated: () => this.postHandlersUpdated(),
        postMessage: (payload) => { this.sessions.currentSession?.postMessage(payload); },
      });
    }
  }

  private postHandlersUpdated(): void {
    const session = this.sessions.currentSession;
    if (!session || !session.isCurrent() || !this.currentModel || !this.currentFilePath || !this.currentName) {
      return;
    }
    const inspected = this.config.inspectHandlers?.(this.currentFilePath, this.currentName);
    if (!inspected) {
      return;
    }
    session.postMessage({
      type: 'handlersUpdated',
      handlers: inspected.handlers,
      diagnostics: this.config.validate(this.currentModel, inspected.handlerKeys),
    });
  }

  private postSaveError(
    session: NonNullable<typeof this.sessions.currentSession>,
    filePath: string,
    generation: number,
    error: string,
    diagnostics?: TDiag[],
  ): void {
    if (this.config.saveProtocol === 'split') {
      session.postMessage({
        type: 'saveError',
        filePath,
        generation,
        message: error,
        ...(diagnostics ? { diagnostics } : {}),
      });
      return;
    }
    session.postMessage({
      type: 'saveResult',
      ok: false,
      filePath,
      generation,
      error,
      ...(diagnostics ? { diagnostics } : {}),
    });
  }

  private async handleSave(nextModel: TModel, requestFilePath?: string, requestGeneration?: number): Promise<void> {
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
    const expectedRev = this.sessionExpectedRev;

    if (this.currentModel.mode === 'readonly') {
      this.postSaveError(session, targetFilePath, targetGeneration, this.config.readonlyError);
      return;
    }
    const inspected = this.config.inspectHandlers?.(targetFilePath, this.currentName ?? nextModel.name);
    const diagnostics = this.config.validate(nextModel, inspected?.handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      this.postSaveError(session, targetFilePath, targetGeneration, blocking.message, diagnostics);
      return;
    }
    await session.runGuardedSave(snapshot, async () => {
      try {
        const result = await this.config.commit(targetFilePath, nextModel, {
          kind: this.config.mutationKind,
          expectedRev,
          session: { id: targetFilePath, generation: targetGeneration },
        });
        if (!session.isCurrent(snapshot)) {
          return;
        }
        if (result.status !== 'committed' || !result.model) {
          this.postSaveError(session, targetFilePath, targetGeneration, result.message ?? this.config.saveErrorFallback);
          return;
        }
        this.sessionExpectedRev = result.rev;
        this.currentModel = result.model;
        this.currentName = result.model.name;
        const modelKey = this.config.modelKey ?? 'model';
        const postDiagnostics = this.config.validate(result.model, inspected?.handlerKeys);
        if (this.config.saveProtocol === 'split') {
          session.postMessage({
            type: 'saveSuccess',
            filePath: targetFilePath,
            generation: targetGeneration,
            [modelKey]: result.model,
            diagnostics: postDiagnostics,
          });
        } else {
          session.postMessage({
            type: 'saveResult',
            ok: true,
            filePath: targetFilePath,
            generation: targetGeneration,
            [modelKey]: result.model,
            ...(inspected && this.config.includeHandlersOnSaveSuccess !== false ? { handlers: inspected.handlers } : {}),
            diagnostics: postDiagnostics,
            ...(this.config.includeAffectedFilesOnSaveSuccess !== false ? { affectedFiles: result.affectedFiles } : {}),
          });
        }
      } catch (err) {
        Logger.error(`Failed to save ${this.config.logLabel} bundle`, err);
        if (session.isCurrent(snapshot)) {
          this.postSaveError(session, targetFilePath, targetGeneration, err instanceof Error ? err.message : String(err));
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
