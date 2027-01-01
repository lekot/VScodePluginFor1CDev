import * as fs from 'fs';
import * as vscode from 'vscode';
import { BundleModelEditorProvider } from '../utils/serviceEditor/bundleModelEditorProvider';
import type {
  BusinessProcessAffectedFile,
  BusinessProcessDiagnostic,
  BusinessProcessModel,
} from './businessProcessTypes';
import { formatBusinessProcessSummary, validateBusinessProcessModel } from './businessProcessValidator';
import {
  inspectBusinessProcessHandlers,
  openOrCreateBusinessProcessHandler,
  resolveBusinessProcessModulePath,
} from './businessProcessModuleLink';
import {
  loadBusinessProcessFromDisk,
  planAndCommitBusinessProcess,
  resolveBusinessProcessFlowchartPath,
} from './businessProcessStorage';

/** Specialized visual route map editor for 1C BusinessProcess (`Ext/Flowchart.xml`). */
export class BusinessProcessEditorProvider extends BundleModelEditorProvider<
  BusinessProcessModel,
  BusinessProcessDiagnostic,
  BusinessProcessAffectedFile
> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'businessProcessEditor',
      logLabel: 'BusinessProcess',
      titlePrefix: 'Карта маршрута',
      labelGenitive: 'бизнес-процесса',
      mutationKind: 'businessProcessEditor.save',
      webviewSubdir: 'businessProcessEditor',
      webviewFileName: 'businessProcessWebview.html',
      dataPlaceholder: '// __BUSINESS_PROCESS_DATA_PLACEHOLDER__',
      dataGlobalName: '__BUSINESS_PROCESS_DATA__',
      readonlyError: 'Формат EDT (.mdo) доступен только для чтения.',
      saveErrorFallback: 'Не удалось сохранить бизнес-процесс.',
      loadFromDisk: loadBusinessProcessFromDisk,
      commit: planAndCommitBusinessProcess,
      validate: validateBusinessProcessModel,
      inspectHandlers: (filePath, name) => {
        const handlerMap = inspectBusinessProcessHandlers(resolveBusinessProcessModulePath(filePath, name));
        return { handlers: Object.fromEntries(handlerMap.entries()), handlerKeys: new Set(handlerMap.keys()) };
      },
      isValidCustomMessage: (m) => {
        switch (m.type) {
          case 'openHandler':
          case 'createHandler':
            return typeof m.handler === 'string' && typeof m.eventName === 'string';
          case 'openFlowchartXml':
          case 'openModule':
          case 'refreshHandlers':
            return true;
          case 'copyRouteMap':
            return m.model === undefined || (typeof m.model === 'object' && m.model !== null);
          default:
            return false;
        }
      },
      handleCustomMessage: async ({ msg, filePath, name, currentModel, postHandlersUpdated }) => {
        const modulePath = resolveBusinessProcessModulePath(filePath, name);
        switch (msg.type) {
          case 'openFlowchartXml': {
            const flowPath = resolveBusinessProcessFlowchartPath(filePath, name);
            if (!fs.existsSync(flowPath)) {
              void vscode.window.showWarningMessage(`Файл карты маршрута не найден: ${flowPath}`);
              return;
            }
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(flowPath));
            return;
          }
          case 'openModule':
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(modulePath));
            return;
          case 'openHandler':
          case 'createHandler': {
            const res = await openOrCreateBusinessProcessHandler(
              modulePath,
              String(msg.handler),
              String(msg.eventName),
              msg.type === 'createHandler',
            );
            if (!res.opened && res.message) {
              void vscode.window.showWarningMessage(res.message);
            } else if (res.created) {
              postHandlersUpdated();
            }
            return;
          }
          case 'refreshHandlers':
            postHandlersUpdated();
            return;
          case 'copyRouteMap': {
            const model = (msg.model as BusinessProcessModel | undefined) ?? currentModel;
            if (model) {
              await vscode.env.clipboard.writeText(formatBusinessProcessSummary(model));
              void vscode.window.showInformationMessage('Описание карты маршрута скопировано в буфер обмена.');
            }
          }
        }
      },
    });
  }
}
