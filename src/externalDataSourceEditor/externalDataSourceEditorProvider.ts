import * as fs from 'fs';
import * as vscode from 'vscode';
import { BundleModelEditorProvider } from '../utils/serviceEditor/bundleModelEditorProvider';
import type {
  ExternalDataSourceAffectedFile,
  ExternalDataSourceDiagnostic,
  ExternalDataSourceModel,
} from './externalDataSourceTypes';
import {
  formatExternalDataSourceSummary,
  validateExternalDataSourceModel,
} from './externalDataSourceValidator';
import {
  loadExternalDataSourceFromDisk,
  planAndCommitExternalDataSource,
  resolveExternalDataSourceTableFilePath,
} from './externalDataSourceStorage';

/** Specialized visual editor for 1C ExternalDataSource (tables, fields, functions, Designer↔EDT mapping). */
export class ExternalDataSourceEditorProvider extends BundleModelEditorProvider<
  ExternalDataSourceModel,
  ExternalDataSourceDiagnostic,
  ExternalDataSourceAffectedFile
> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'externalDataSourceEditor',
      logLabel: 'ExternalDataSource',
      titlePrefix: 'Внешний источник',
      labelGenitive: 'внешнего источника данных',
      mutationKind: 'externalDataSourceEditor.save',
      webviewSubdir: 'externalDataSourceEditor',
      webviewFileName: 'externalDataSourceWebview.html',
      dataPlaceholder: '// __EXTERNAL_DATA_SOURCE_DATA_PLACEHOLDER__',
      dataGlobalName: '__EXTERNAL_DATA_SOURCE_DATA__',
      readonlyError: 'Формат EDT (.mdo) доступен только для чтения.',
      saveErrorFallback: 'Не удалось сохранить внешний источник данных.',
      loadFromDisk: loadExternalDataSourceFromDisk,
      commit: planAndCommitExternalDataSource,
      validate: validateExternalDataSourceModel,
      buildInitialExtra: (model, initialTableName) => ({
        initialTableIdx: initialTableName
          ? Math.max(
            0,
            model.tables.findIndex(
              (t) => t.name.toLocaleLowerCase('ru-RU') === initialTableName.toLocaleLowerCase('ru-RU'),
            ),
          )
          : 0,
      }),
      isValidCustomMessage: (m) => {
        if (m.type === 'openTableXml') {
          return typeof m.tableName === 'string' && m.tableName.trim().length > 0;
        }
        if (m.type === 'copySchema') {
          return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
        }
        return false;
      },
      handleCustomMessage: async ({ msg, filePath, name, currentModel }) => {
        if (msg.type === 'openTableXml') {
          try {
            const tablePath = resolveExternalDataSourceTableFilePath(filePath, name, String(msg.tableName));
            if (!fs.existsSync(tablePath)) {
              void vscode.window.showWarningMessage(`Файл таблицы не найден: ${tablePath}`);
              return;
            }
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(tablePath));
          } catch (err) {
            void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
          }
          return;
        }
        if (msg.type === 'copySchema') {
          const model = (msg.model as ExternalDataSourceModel | undefined) ?? currentModel;
          if (model) {
            await vscode.env.clipboard.writeText(formatExternalDataSourceSummary(model));
            void vscode.window.showInformationMessage('Схема внешнего источника данных скопирована в буфер обмена.');
          }
        }
      },
    });
  }
}
