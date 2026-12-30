import * as path from 'path';
import * as vscode from 'vscode';
import type { DistributionCommandsContext } from '../extension/extensionFeatureContexts';
import type { InfobaseEntry } from '../infobases/models/infobaseEntry';
import type { InfobaseTreeEntry } from '../infobases/infobaseTreeProvider';
import { MetadataType, type TreeNode } from '../models/treeNode';
import { inspectConfigurationXmlMetadata } from '../services/distribution/distributionPreflight';
import { buildDistributionFiles as defaultBuildDistributionFiles } from '../services/distribution/distributionService';
import type {
  BuildDistributionFilesOptions,
  DistributionBuildResult,
  DistributionSource,
} from '../services/distribution/distributionTypes';
import type { StreamCancellation } from '../services/process/streamingProcessRunner';

type ArtifactMode = 'both' | 'cfu' | 'cf';
type PreviousMode = 'cfDirectory' | 'cfFiles' | 'xmlDirectories' | 'versions';

interface ModeChoice extends vscode.QuickPickItem {
  readonly mode: ArtifactMode;
}

interface PreviousModeChoice extends vscode.QuickPickItem {
  readonly prevMode: PreviousMode;
}

interface SourceChoice extends vscode.QuickPickItem {
  readonly sourceKind: 'currentXml' | 'otherXml' | 'infobase';
  readonly directoryPath?: string;
  readonly entry?: InfobaseEntry;
}

export interface RegisterDistributionCommandsDeps {
  readonly state: DistributionCommandsContext;
  readonly buildDistributionFiles?: (options: BuildDistributionFilesOptions) => Promise<DistributionBuildResult>;
}

/** Registers UI command to build 1C distribution (.cf) and update (.cfu) files. */
export function registerDistributionCommands(deps: RegisterDistributionCommandsDeps): vscode.Disposable[] {
  const runBuild = deps.buildDistributionFiles ?? defaultBuildDistributionFiles;
  const disposable = vscode.commands.registerCommand(
    '1c-metadata-tree.distribution.build',
    async (arg?: unknown) => {
      await executeDistributionWizard(deps.state, runBuild, arg);
    }
  );
  return [disposable];
}

async function executeDistributionWizard(
  state: DistributionCommandsContext,
  runBuild: (options: BuildDistributionFilesOptions) => Promise<DistributionBuildResult>,
  arg: unknown
): Promise<void> {
  const source = await resolveSource(state, arg);
  if (!source) {
    return;
  }

  const defaultBaseName = await deriveDefaultBaseName(source);
  const modeChoice = await vscode.window.showQuickPick<ModeChoice>(
    [
      {
        mode: 'both',
        label: 'Полный .cf + обновление .cfu',
        description: 'Если предыдущих .cf ещё нет — соберётся только .cf',
      },
      {
        mode: 'cfu',
        label: 'Только обновление .cfu',
        description: 'Требуется хотя бы одна предыдущая версия',
      },
      {
        mode: 'cf',
        label: 'Только полный .cf',
        description: 'Файл полной поставки (подходит для -f в будущих обновлениях)',
      },
    ],
    {
      title: 'Сборка файлов поставки',
      placeHolder: 'Выберите, какие файлы нужно сформировать',
      ignoreFocusOut: true,
    }
  );
  if (!modeChoice) {
    return;
  }

  const wantCf = modeChoice.mode === 'cf' || modeChoice.mode === 'both';
  const wantCfu = modeChoice.mode === 'cfu' || modeChoice.mode === 'both';

  let previousCfPaths: readonly string[] | undefined;
  let previousCfDirectory: string | undefined;
  let previousXmlDirectories: readonly string[] | undefined;
  let previousVersions: readonly string[] | undefined;

  if (wantCfu) {
    const prevChoice = await pickPreviousVersions(source);
    if (!prevChoice) {
      return;
    }
    previousCfPaths = prevChoice.previousCfPaths;
    previousCfDirectory = prevChoice.previousCfDirectory;
    previousXmlDirectories = prevChoice.previousXmlDirectories;
    previousVersions = prevChoice.previousVersions;
  }

  const baseDir = previousCfDirectory
    ?? (source.kind === 'xmlDirectory' ? path.dirname(source.directoryPath) : undefined);

  let cfFilePath: string | undefined;
  if (wantCf) {
    const defaultPath = baseDir ? path.join(baseDir, `${defaultBaseName}.cf`) : `${defaultBaseName}.cf`;
    const cfUri = await vscode.window.showSaveDialog({
      title: 'Сохранить полный файл поставки (.cf)',
      defaultUri: vscode.Uri.file(defaultPath),
      filters: { 'Файл поставки 1С': ['cf'] },
      saveLabel: 'Выбрать',
    });
    if (!cfUri) {
      return;
    }
    cfFilePath = cfUri.fsPath;
  }

  let cfuFilePath: string | undefined;
  if (wantCfu) {
    const cfuDir = cfFilePath ? path.dirname(cfFilePath) : baseDir;
    const defaultPath = cfuDir ? path.join(cfuDir, `${defaultBaseName}.cfu`) : `${defaultBaseName}.cfu`;
    const cfuUri = await vscode.window.showSaveDialog({
      title: 'Сохранить файл обновления (.cfu)',
      defaultUri: vscode.Uri.file(defaultPath),
      filters: { 'Файл обновления 1С': ['cfu'] },
      saveLabel: 'Собрать',
    });
    if (!cfuUri) {
      return;
    }
    cfuFilePath = cfuUri.fsPath;
  }

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Сборка файлов поставки 1С…',
      cancellable: true,
    },
    (progress, token) => runBuild({
      source,
      ...(cfFilePath ? { cfFilePath } : {}),
      ...(cfuFilePath ? { cfuFilePath } : {}),
      ...(previousCfPaths ? { previousCfPaths } : {}),
      ...(previousCfDirectory ? { previousCfDirectory } : {}),
      ...(previousXmlDirectories ? { previousXmlDirectories } : {}),
      ...(previousVersions ? { previousVersions } : {}),
      cancellation: toStreamCancellation(token),
      onStage: (message) => progress.report({ message }),
    })
  );

  await reportBuildResult(result);
}

async function resolveSource(
  state: DistributionCommandsContext,
  arg: unknown
): Promise<DistributionSource | undefined> {
  if (isInfobaseTreeEntry(arg)) {
    return buildInfobaseSource(state, arg.entry);
  }
  if (isConfigurationTreeNode(arg)) {
    const configDir = resolveConfigDirFromNode(arg, state);
    if (configDir) {
      return { kind: 'xmlDirectory', directoryPath: configDir };
    }
  }

  const items: SourceChoice[] = [];
  const currentConfigPath = state.treeDataProvider.getConfigPath?.();
  if (currentConfigPath) {
    items.push({
      sourceKind: 'currentXml',
      directoryPath: currentConfigPath,
      label: 'Текущая XML-конфигурация',
      description: currentConfigPath,
    });
  }
  items.push({
    sourceKind: 'otherXml',
    label: 'Выбрать другой каталог XML-конфигурации…',
    description: 'Сборка через временную файловую ИБ',
  });
  const entries = await state.infobaseStorage.load();
  for (const entry of entries) {
    if (entry.type === 'file' || entry.type === 'server') {
      items.push({
        sourceKind: 'infobase',
        entry,
        label: entry.name,
        description: entry.type === 'file' ? entry.filePath : `${entry.server}\\${entry.database}`,
      });
    }
  }

  const picked = await vscode.window.showQuickPick<SourceChoice>(items, {
    title: 'Источник конфигурации для поставки',
    placeHolder: 'Выберите XML-проект или информационную базу',
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  if (picked.sourceKind === 'currentXml' && picked.directoryPath) {
    return { kind: 'xmlDirectory', directoryPath: picked.directoryPath };
  }
  if (picked.sourceKind === 'infobase' && picked.entry) {
    return buildInfobaseSource(state, picked.entry);
  }
  const folder = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Выбрать каталог XML',
    title: 'Каталог с Configuration.xml',
  });
  return folder?.[0] ? { kind: 'xmlDirectory', directoryPath: folder[0].fsPath } : undefined;
}

async function buildInfobaseSource(
  state: DistributionCommandsContext,
  entry: InfobaseEntry
): Promise<DistributionSource> {
  const user = entry.user?.trim();
  if (!user) {
    return { kind: 'infobase', entry };
  }
  const password = entry.hasStoredPassword
    ? await state.infobaseStorage.readPasswordSecret(entry.id)
    : undefined;
  return {
    kind: 'infobase',
    entry,
    credentials: password ? { user, password } : { user },
  };
}

async function pickPreviousVersions(source: DistributionSource): Promise<{
  readonly previousCfPaths?: readonly string[];
  readonly previousCfDirectory?: string;
  readonly previousXmlDirectories?: readonly string[];
  readonly previousVersions?: readonly string[];
} | undefined> {
  const choices: PreviousModeChoice[] = [
    {
      prevMode: 'cfDirectory',
      label: 'Папка с предыдущими .cf',
      description: 'Автоматически взять все *.cf (исключая целевой новый .cf)',
    },
    {
      prevMode: 'cfFiles',
      label: 'Выбрать файлы предыдущих версий (.cf)…',
      description: 'Один или несколько файлов поставки .cf',
    },
    {
      prevMode: 'xmlDirectories',
      label: 'Каталог XML предыдущей версии…',
      description: 'Временный .cf поставки соберётся автоматически',
    },
  ];
  if (source.kind === 'infobase') {
    choices.push({
      prevMode: 'versions',
      label: 'Номера предыдущих версий (-v)',
      description: 'Поиск в настроенном каталоге поставки ИБ',
    });
  }

  const picked = await vscode.window.showQuickPick<PreviousModeChoice>(choices, {
    title: 'Предыдущие версии для файла обновления (.cfu)',
    placeHolder: 'Укажите источник предыдущих версий',
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }

  if (picked.prevMode === 'cfDirectory') {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Выбрать папку',
      title: 'Папка с файлами поставки предыдущих версий (.cf)',
    });
    return selected?.[0] ? { previousCfDirectory: selected[0].fsPath } : undefined;
  }
  if (picked.prevMode === 'cfFiles') {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
      filters: { 'Файлы поставки 1С': ['cf'] },
      openLabel: 'Выбрать .cf',
      title: 'Выберите один или несколько файлов поставки .cf',
    });
    return selected && selected.length > 0
      ? { previousCfPaths: selected.map((uri) => uri.fsPath) }
      : undefined;
  }
  if (picked.prevMode === 'xmlDirectories') {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: true,
      openLabel: 'Выбрать XML-каталог',
      title: 'Выберите XML-каталог(и) предыдущих версий',
    });
    return selected && selected.length > 0
      ? { previousXmlDirectories: selected.map((uri) => uri.fsPath) }
      : undefined;
  }

  const input = await vscode.window.showInputBox({
    title: 'Номера предыдущих версий (-v)',
    prompt: 'Введите версии через запятую (например, 1.0.0.1, 1.0.0.2)',
    ignoreFocusOut: true,
    validateInput: (value) => value.split(',').some((item) => item.trim().length > 0)
      ? undefined
      : 'Укажите хотя бы один номер версии.',
  });
  if (input === undefined) {
    return undefined;
  }
  const previousVersions = input
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return { previousVersions };
}

async function deriveDefaultBaseName(source: DistributionSource): Promise<string> {
  if (source.kind === 'xmlDirectory') {
    const inspected = await inspectConfigurationXmlMetadata(source.directoryPath);
    if (inspected.ok && inspected.metadata.name) {
      const name = sanitizeFilenamePart(inspected.metadata.name);
      const version = inspected.metadata.version ? `_${sanitizeFilenamePart(inspected.metadata.version)}` : '';
      return `${name}${version}`;
    }
    return sanitizeFilenamePart(path.basename(source.directoryPath)) || 'configuration';
  }
  return sanitizeFilenamePart(source.entry.name) || 'configuration';
}

async function reportBuildResult(result: DistributionBuildResult): Promise<void> {
  if (result.state === 'completed') {
    const outputs = [result.cfFilePath, result.cfuFilePath].filter((value): value is string => Boolean(value));
    const summary = `Файлы поставки сформированы: ${outputs.join(', ')}`;
    if (result.warning) {
      const action = await vscode.window.showWarningMessage(
        `${summary}. ${result.warning}`,
        'Показать в проводнике'
      );
      if (action === 'Показать в проводнике' && outputs[0]) {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(outputs[0]));
      }
      return;
    }
    const action = await vscode.window.showInformationMessage(summary, 'Показать в проводнике');
    if (action === 'Показать в проводнике' && outputs[0]) {
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(outputs[0]));
    }
    return;
  }
  void vscode.window.showErrorMessage(`Не удалось собрать файлы поставки: ${result.message}`);
}

function isInfobaseTreeEntry(value: unknown): value is InfobaseTreeEntry {
  return Boolean(
    value
      && typeof value === 'object'
      && 'kind' in value
      && (value as { kind?: unknown }).kind === 'entry'
      && 'entry' in value
  );
}

function isConfigurationTreeNode(value: unknown): value is TreeNode {
  return Boolean(
    value
      && typeof value === 'object'
      && 'type' in value
      && (value as { type?: unknown }).type === MetadataType.Configuration
  );
}

function resolveConfigDirFromNode(node: TreeNode, state: DistributionCommandsContext): string | undefined {
  if (node.filePath) {
    return path.basename(node.filePath).toLocaleLowerCase() === 'configuration.xml'
      ? path.dirname(node.filePath)
      : node.filePath;
  }
  return state.treeDataProvider.getConfigPath?.() ?? undefined;
}

function sanitizeFilenamePart(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*]+/g, '_');
}

function toStreamCancellation(token: vscode.CancellationToken): StreamCancellation {
  return {
    get isCancellationRequested() {
      return token.isCancellationRequested;
    },
    onCancellationRequested: (listener) => token.onCancellationRequested(() => listener()),
  };
}
