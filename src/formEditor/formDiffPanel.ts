import * as path from 'path';
import * as vscode from 'vscode';
import { Logger } from '../utils/logger';
import {
  buildPreviewCoreHtml,
  FORM_DIFF_CORE_SCRIPTS,
  FORM_DIFF_CORE_STYLES,
  previewCoreRoot,
} from '../templateEditor/previewCoreHtml';
import { LinkedCancellation } from '../templateEditor/gitHeadReader';
import {
  readCurrent,
  readGitHead,
  TemplateRevisionContentProvider,
} from '../templateEditor/templateDiffPanel';

/** Scheme of the read-only documents that hold a compared Form.xml revision for XML diff fallback. */
export const FORM_REVISION_SCHEME = '1c-form-revision';

export interface FormDiffSide {
  /** Form.xml text; '' for a side that does not exist (e.g. a newly added form). */
  text: string;
  label: string;
  /** Document URI opened by the plain XML diff fallback button. */
  uri: vscode.Uri;
  /** Optional adjacent Form/Module.bsl text to show in the «Модуль» tab. */
  moduleText?: string;
}

/** Opens the visual semantic comparison of two managed forms (and optional form modules). */
export function showFormDiff(
  extensionUri: vscode.Uri,
  title: string,
  left: FormDiffSide,
  right: FormDiffSide,
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(
    '1c-form-diff',
    title,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [previewCoreRoot(extensionUri)],
    },
  );
  // Register listener before setting HTML so 'ready' cannot be missed.
  panel.webview.onDidReceiveMessage((msg: unknown) => {
    const type = msg && typeof msg === 'object' ? (msg as { type?: unknown }).type : undefined;
    if (type === 'ready') {
      void panel.webview.postMessage({
        type: 'show',
        left: {
          text: left.text,
          label: left.label,
          ...(left.moduleText !== undefined ? { moduleText: left.moduleText } : {}),
        },
        right: {
          text: right.text,
          label: right.label,
          ...(right.moduleText !== undefined ? { moduleText: right.moduleText } : {}),
        },
      });
    } else if (type === 'showXml') {
      void vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, `${title} (XML)`);
    }
  });
  panel.webview.html = buildPreviewCoreHtml(panel.webview, extensionUri, {
    title,
    body: '<div id="diff-panel"></div>',
    scripts: [...FORM_DIFF_CORE_SCRIPTS, 'host/form-diff.js'],
    styles: FORM_DIFF_CORE_STYLES,
  });
  return panel;
}

function targetFormUri(arg: unknown): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) {
    return arg;
  }
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (tab instanceof vscode.TabInputCustom || tab instanceof vscode.TabInputText) {
    return tab.uri;
  }
  return undefined;
}

async function readOptionalCurrentFile(
  filePath: string,
  reader: typeof readCurrent,
): Promise<string | undefined> {
  try {
    return await reader(vscode.Uri.file(filePath));
  } catch {
    return undefined;
  }
}

async function readOptionalHeadFile(
  filePath: string,
  token: LinkedCancellation,
  reader: typeof readGitHead,
): Promise<string | undefined> {
  try {
    return await reader(filePath, { token });
  } catch {
    return undefined;
  }
}

export interface RegisterFormDiffCommandsDeps {
  readonly readGitHead?: typeof readGitHead;
  readonly readCurrent?: typeof readCurrent;
  readonly showFormDiff?: typeof showFormDiff;
}

/** Registers «compare Form.xml with Git HEAD» command. */
export function registerFormDiffCommands(
  extensionUri: vscode.Uri,
  deps: RegisterFormDiffCommandsDeps = {},
): vscode.Disposable[] {
  const readHead = deps.readGitHead ?? readGitHead;
  const readCurrentFile = deps.readCurrent ?? readCurrent;
  const openDiff = deps.showFormDiff ?? showFormDiff;
  const revisions = new TemplateRevisionContentProvider();
  const disposables: vscode.Disposable[] = [];
  const register = (factory: () => vscode.Disposable): void => {
    disposables.push(factory());
  };

  register(() => vscode.workspace.registerTextDocumentContentProvider(FORM_REVISION_SCHEME, revisions));
  register(() =>
    vscode.commands.registerCommand('1c-form-editor.compareWithHead', async (arg?: unknown) => {
      const uri = targetFormUri(arg);
      if (!uri || uri.scheme !== 'file') {
        void vscode.window.showWarningMessage('Выберите файл формы Form.xml.');
        return;
      }
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Сравнение формы с HEAD',
          cancellable: true,
        },
        async (_progress, token) => {
          const cancellation = new LinkedCancellation(token);
          const modulePath = path.join(path.dirname(uri.fsPath), 'Form', 'Module.bsl');
          try {
            const [base, current, baseModule, currentModule] = await Promise.all([
              readHead(uri.fsPath, { token: cancellation }),
              readCurrentFile(uri),
              readOptionalHeadFile(modulePath, cancellation, readHead),
              readOptionalCurrentFile(modulePath, readCurrentFile),
            ]);
            if (token.isCancellationRequested) {
              return;
            }
            const name = path.basename(uri.fsPath);
            const leftUri = revisions.remember(base, name);
            openDiff(
              extensionUri,
              `${name}: HEAD ↔ текущий`,
              {
                text: base,
                label: 'HEAD',
                uri: leftUri,
                ...(baseModule !== undefined || currentModule !== undefined ? { moduleText: baseModule ?? '' } : {}),
              },
              {
                text: current,
                label: 'Текущий файл',
                uri,
                ...(baseModule !== undefined || currentModule !== undefined ? { moduleText: currentModule ?? '' } : {}),
              },
            );
          } catch (error) {
            if (!token.isCancellationRequested) {
              Logger.error('Form compare with HEAD failed', error);
              const message = error instanceof Error ? error.message : String(error);
              void vscode.window.showErrorMessage(`Не удалось сравнить форму с HEAD: ${message}`);
            }
          } finally {
            cancellation.dispose();
          }
        },
      );
    }),
  );

  return disposables;
}
