import { randomUUID } from 'crypto';
import * as vscode from 'vscode';

import { showFormDiff, type FormDiffSide } from '../formEditor/formDiffPanel';
import { showTemplateDiff, type DiffSide } from '../templateEditor/templateDiffPanel';
import type {
  VisualArtifactComparisonResolution,
  VisualArtifactDiffKind,
} from './visualArtifactComparison';

export interface VisualDiffWorkspaceLike {
  readonly payload: {
    readonly locked: boolean;
    readonly visualDiffNodes?: Readonly<Record<string, VisualArtifactDiffKind>>;
  };
  resolveVisualArtifactComparison?: (nodeId: string) => Promise<VisualArtifactComparisonResolution>;
}

export interface VisualDiffOpenInput {
  readonly webview: Pick<vscode.Webview, 'postMessage'>;
  readonly workspace: VisualDiffWorkspaceLike;
  readonly title: string;
  readonly state: { busy: boolean };
  readonly nodeId: string;
  readonly isDisposed: () => boolean;
  readonly postState: () => Promise<void>;
  readonly postError: (message: string) => Promise<void>;
}

export interface VisualArtifactDiffControllerDeps {
  readonly showFormDiff?: (extensionUri: vscode.Uri, title: string, left: FormDiffSide, right: FormDiffSide) => unknown;
  readonly showTemplateDiff?: (extensionUri: vscode.Uri, title: string, left: DiffSide, right: DiffSide) => unknown;
}

export interface VisualArtifactDiffController extends vscode.Disposable {
  open(input: VisualDiffOpenInput): Promise<void>;
}

class SnapshotTextProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly docs = new Map<string, string>();
  private counter = 0;

  remember(scheme: string, text: string, fileName: string): vscode.Uri {
    const uri = vscode.Uri.parse(`${scheme}:/${this.counter++}/${encodeURIComponent(fileName)}`);
    this.docs.set(uri.toString(), text);
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }

  dispose(): void {
    this.docs.clear();
  }
}

/** Dispatches visual semantic diffs (forms, templates, DCS) from the configuration compare webview. */
export function createVisualArtifactDiffController(
  extensionUri?: vscode.Uri,
  deps: VisualArtifactDiffControllerDeps = {},
): VisualArtifactDiffController {
  const scheme = `onec-config-compare-visual-${randomUUID()}`;
  const provider = new SnapshotTextProvider();
  const registration = extensionUri && vscode.workspace.registerTextDocumentContentProvider
    ? vscode.workspace.registerTextDocumentContentProvider(scheme, provider)
    : undefined;
  const openForm = deps.showFormDiff ?? showFormDiff;
  const openTemplate = deps.showTemplateDiff ?? showTemplateDiff;
  let disposed = false;

  return {
    async open(input): Promise<void> {
      const reportError = async (message: string, releaseBusy = true): Promise<void> => {
        if (releaseBusy) {
          input.state.busy = false;
        }
        if (disposed || input.isDisposed()) {
          return;
        }
        await input.postError(message);
        await input.postState();
      };

      if (input.state.busy) {
        await reportError('Операция сравнения уже выполняется. Дождитесь её завершения.', false);
        return;
      }
      if (!extensionUri) {
        await reportError('Визуальное сравнение недоступно в текущем контексте.', false);
        return;
      }
      if (!input.workspace.resolveVisualArtifactComparison || !input.workspace.payload.visualDiffNodes?.[input.nodeId]) {
        await reportError('Визуальное сравнение этого объекта недоступно. Обновите сравнение.', false);
        return;
      }

      input.state.busy = true;
      await input.postState();
      let resolution: VisualArtifactComparisonResolution;
      try {
        resolution = await input.workspace.resolveVisualArtifactComparison(input.nodeId);
      } catch {
        await reportError('Не удалось прочитать файлы для визуального сравнения. Обновите сравнение.');
        return;
      }
      if (disposed || input.isDisposed()) {
        return;
      }
      if (!resolution.ok) {
        await reportError(resolution.message);
        return;
      }

      const { snapshot } = resolution;
      const fileName = snapshot.kind === 'form' ? 'Form.xml' : 'Template.xml';
      const leftUri = provider.remember(scheme, snapshot.leftText, fileName);
      const rightUri = provider.remember(scheme, snapshot.rightText, fileName);
      const kindTitle = snapshot.kind === 'form' ? 'форма' : snapshot.kind === 'dcs' ? 'СКД' : 'макет';
      const panelTitle = `Сравнение (${kindTitle}): Приёмник ↔ Источник — ${snapshot.label}`;

      try {
        if (snapshot.kind === 'form') {
          openForm(
            extensionUri,
            panelTitle,
            {
              text: snapshot.leftText,
              label: 'Приёмник',
              uri: leftUri,
              ...(snapshot.leftModuleText !== undefined ? { moduleText: snapshot.leftModuleText } : {}),
            },
            {
              text: snapshot.rightText,
              label: 'Источник',
              uri: rightUri,
              ...(snapshot.rightModuleText !== undefined ? { moduleText: snapshot.rightModuleText } : {}),
            },
          );
        } else {
          openTemplate(
            extensionUri,
            panelTitle,
            { text: snapshot.leftText, label: 'Приёмник', uri: leftUri },
            { text: snapshot.rightText, label: 'Источник', uri: rightUri },
          );
        }
        if (disposed || input.isDisposed()) {
          return;
        }
        input.state.busy = false;
        await input.postState();
      } catch {
        await reportError('Не удалось открыть панель визуального сравнения.');
      }
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      provider.dispose();
      registration?.dispose();
    },
  };
}
