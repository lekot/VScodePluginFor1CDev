import * as vscode from 'vscode';
import type { EditorCommandsContext } from '../extension/extensionFeatureContexts';
import { MetadataType, type TreeNode } from '../models/treeNode';
import { getSelectedNode } from '../helpers/commandHelpers';
import { Logger } from '../utils/logger';

/** Registers commands opening specialized #31 metadata object editors (services & external data sources). */
export function registerSpecializedEditorCommands(state: EditorCommandsContext): vscode.Disposable[] {
  const editHttpServiceCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editHttpService',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите HTTP-сервис в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      let initialTemplateName: string | undefined;
      while (cursor && cursor.type !== MetadataType.HTTPService) {
        if (cursor.type === MetadataType.URLTemplate && !initialTemplateName) {
          initialTemplateName = cursor.name;
        }
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите HTTP-сервис, шаблон URL или метод в дереве метаданных.');
        return;
      }
      try {
        await state.httpServiceEditorProvider.show(cursor, initialTemplateName);
      } catch (err) {
        Logger.error('Failed to open HTTPService editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора HTTP-сервиса: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editWebServiceCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editWebService',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите Web-сервис или WS-ссылку в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      let initialOperationName: string | undefined;
      while (cursor && cursor.type !== MetadataType.WebService && cursor.type !== MetadataType.WSReference) {
        if (cursor.type === MetadataType.Operation && !initialOperationName) {
          initialOperationName = cursor.name;
        }
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите Web-сервис, операцию, параметр или WS-ссылку в дереве метаданных.');
        return;
      }
      try {
        await state.webServiceEditorProvider.show(cursor, initialOperationName);
      } catch (err) {
        Logger.error('Failed to open WebService editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора Web-сервиса: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editIntegrationServiceCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editIntegrationService',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите сервис интеграции в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      let initialChannelName: string | undefined;
      while (cursor && cursor.type !== MetadataType.IntegrationService) {
        if (cursor.type === MetadataType.IntegrationServiceChannel && !initialChannelName) {
          initialChannelName = cursor.name;
        }
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите сервис интеграции или канал в дереве метаданных.');
        return;
      }
      try {
        await state.integrationServiceEditorProvider.show(cursor, initialChannelName);
      } catch (err) {
        Logger.error('Failed to open IntegrationService editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора сервиса интеграции: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editExternalDataSourceCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editExternalDataSource',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите внешний источник данных в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      let initialTableName: string | undefined;
      while (cursor && cursor.type !== MetadataType.ExternalDataSource) {
        if (cursor.type === MetadataType.Table && !initialTableName) {
          initialTableName = cursor.name;
        }
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите внешний источник данных, таблицу, поле или функцию в дереве метаданных.');
        return;
      }
      try {
        await state.externalDataSourceEditorProvider.show(cursor, initialTableName);
      } catch (err) {
        Logger.error('Failed to open ExternalDataSource editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора внешнего источника данных: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editBusinessProcessCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editBusinessProcess',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите бизнес-процесс в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      while (cursor && cursor.type !== MetadataType.BusinessProcess) {
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите бизнес-процесс в дереве метаданных.');
        return;
      }
      try {
        await state.businessProcessEditorProvider.show(cursor);
      } catch (err) {
        Logger.error('Failed to open BusinessProcess editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия карты маршрута бизнес-процесса: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editTaskAddressingCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editTaskAddressing',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите задачу в дереве метаданных.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      while (cursor && cursor.type !== MetadataType.Task) {
        cursor = cursor.parent;
      }
      if (!cursor?.filePath) {
        vscode.window.showWarningMessage('Выберите задачу или реквизит адресации в дереве метаданных.');
        return;
      }
      try {
        await state.taskEditorProvider.show(cursor);
      } catch (err) {
        Logger.error('Failed to open Task addressing editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора адресации задачи: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  const editLocalizationCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.editLocalization',
    async (node?: TreeNode) => {
      const selected = getSelectedNode(state, node);
      if (!selected) {
        vscode.window.showWarningMessage('Выберите объект метаданных или язык в дереве.');
        return;
      }
      let cursor: TreeNode | undefined = selected;
      let initialFilter: string | undefined;
      while (cursor && !cursor.filePath) {
        if (!initialFilter && cursor.name) {
          initialFilter = cursor.name;
        }
        cursor = cursor.parent;
      }
      if (!cursor?.filePath || (!cursor.filePath.toLocaleLowerCase('en-US').endsWith('.xml') && !cursor.filePath.toLocaleLowerCase('en-US').endsWith('.mdo'))) {
        vscode.window.showWarningMessage('Выберите объект метаданных или язык с XML/MDO-файлом в дереве.');
        return;
      }
      try {
        await state.localizationEditorProvider.show(cursor, initialFilter);
      } catch (err) {
        Logger.error('Failed to open Localization editor', err);
        vscode.window.showErrorMessage(
          `CDT 41: ошибка открытия редактора локализации: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  return [
    editHttpServiceCommand,
    editWebServiceCommand,
    editIntegrationServiceCommand,
    editExternalDataSourceCommand,
    editBusinessProcessCommand,
    editTaskAddressingCommand,
    editLocalizationCommand,
  ];
}
