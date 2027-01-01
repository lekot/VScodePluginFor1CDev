import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BundleModelEditorProvider } from '../utils/serviceEditor/bundleModelEditorProvider';
import type { TaskAffectedFile, TaskDiagnostic, TaskModel } from './taskTypes';
import { formatTaskAddressingSummary, validateTaskModel } from './taskValidator';
import { resolveTaskConfigRoot } from './taskWorkspaceContext';
import { loadTaskFromDisk, planAndCommitTask } from './taskStorage';

/** Specialized visual editor for 1C Task addressing rules and cross-object platform validation. */
export class TaskEditorProvider extends BundleModelEditorProvider<TaskModel, TaskDiagnostic, TaskAffectedFile> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'taskAddressingEditor',
      logLabel: 'Task',
      titlePrefix: 'Адресация задачи',
      labelGenitive: 'задачи',
      mutationKind: 'taskEditor.save',
      webviewSubdir: 'taskEditor',
      webviewFileName: 'taskWebview.html',
      dataPlaceholder: '// __TASK_DATA_PLACEHOLDER__',
      dataGlobalName: '__TASK_DATA__',
      readonlyError: 'Формат EDT (.mdo) доступен только для чтения.',
      saveErrorFallback: 'Не удалось сохранить задачу.',
      loadFromDisk: loadTaskFromDisk,
      commit: planAndCommitTask,
      validate: validateTaskModel,
      isValidCustomMessage: (m) => {
        if (m.type === 'openRegisterXml' || m.type === 'openSessionParamXml') {
          return typeof m.ref === 'string' && m.ref.trim().length > 0;
        }
        if (m.type === 'copyAddressing') {
          return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
        }
        return false;
      },
      handleCustomMessage: async ({ msg, filePath, currentModel }) => {
        const configRoot = resolveTaskConfigRoot(filePath);
        if (msg.type === 'openRegisterXml' || msg.type === 'openSessionParamXml') {
          const isReg = msg.type === 'openRegisterXml';
          const prefix = isReg ? 'InformationRegister.' : 'SessionParameter.';
          const folder = isReg ? 'InformationRegisters' : 'SessionParameters';
          const ref = String(msg.ref).trim();
          const objName = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
          const targetPath = path.join(configRoot, folder, `${objName}.xml`);
          if (!fs.existsSync(targetPath)) {
            void vscode.window.showWarningMessage(`Файл не найден: ${targetPath}`);
            return;
          }
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(targetPath));
          return;
        }
        if (msg.type === 'copyAddressing') {
          const model = (msg.model as TaskModel | undefined) ?? currentModel;
          if (model) {
            await vscode.env.clipboard.writeText(formatTaskAddressingSummary(model));
            void vscode.window.showInformationMessage('Правила адресации задачи скопированы в буфер обмена.');
          }
        }
      },
    });
  }
}
