import * as fs from 'fs';
import * as vscode from 'vscode';
import { BundleModelEditorProvider } from '../utils/serviceEditor/bundleModelEditorProvider';
import type { LocalizationAffectedFile, LocalizationDiagnostic, LocalizationModel } from './localizationTypes';
import { formatLocalizationSummary, validateLocalizationModel } from './localizationValidator';
import { loadLocalizationFromDisk, planAndCommitLocalization } from './localizationStorage';

/** Specialized visual editor for multilingual synonyms and interface values across 1C metadata objects. */
export class LocalizationEditorProvider extends BundleModelEditorProvider<
  LocalizationModel,
  LocalizationDiagnostic,
  LocalizationAffectedFile
> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'localizationEditor',
      logLabel: 'Localization',
      titlePrefix: 'Локализация',
      labelGenitive: 'объекта метаданных',
      mutationKind: 'localizationEditor.save',
      webviewSubdir: 'localizationEditor',
      webviewFileName: 'localizationWebview.html',
      dataPlaceholder: '// __LOCALIZATION_DATA_PLACEHOLDER__',
      dataGlobalName: '__LOCALIZATION_DATA__',
      readonlyError: 'Формат EDT (.mdo) доступен только для чтения.',
      saveErrorFallback: 'Не удалось сохранить локализацию.',
      loadFromDisk: loadLocalizationFromDisk,
      commit: planAndCommitLocalization,
      validate: validateLocalizationModel,
      buildInitialExtra: (_model, initialFilter) => (initialFilter ? { initialFilter } : {}),
      isValidCustomMessage: (m) => {
        if (m.type === 'openLanguageXml') {
          return typeof m.name === 'string' && m.name.trim().length > 0;
        }
        if (m.type === 'copyLocalization') {
          return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
        }
        return false;
      },
      handleCustomMessage: async ({ msg, currentModel }) => {
        if (msg.type === 'openLanguageXml') {
          const langName = String(msg.name).trim();
          const info = currentModel?.workspaceContext.languages.find((l) => l.name === langName);
          if (!info?.filePath || !fs.existsSync(info.filePath)) {
            void vscode.window.showWarningMessage(`Файл языка не найден: ${langName}`);
            return;
          }
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(info.filePath));
          return;
        }
        if (msg.type === 'copyLocalization') {
          const model = (msg.model as LocalizationModel | undefined) ?? currentModel;
          if (model) {
            await vscode.env.clipboard.writeText(formatLocalizationSummary(model));
            void vscode.window.showInformationMessage('Таблица локализации скопирована в буфер обмена.');
          }
        }
      },
    });
  }
}
