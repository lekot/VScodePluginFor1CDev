import type * as vscode from 'vscode';
import { MetadataModelEditorProvider } from '../utils/serviceEditor/metadataModelEditorProvider';
import type {
  IntegrationServiceDiagnostic,
  IntegrationServiceHandlerInfo,
  IntegrationServiceModel,
} from './integrationServiceTypes';
import {
  parseIntegrationServiceXml,
  serializeIntegrationServiceDesignerXml,
} from './integrationServiceXmlCodec';
import {
  formatIntegrationServiceSummary,
  validateIntegrationServiceModel,
} from './integrationServiceValidator';
import {
  inspectIntegrationServiceHandlers,
  openOrCreateIntegrationServiceHandler,
  resolveIntegrationServiceModulePath,
} from './integrationServiceModuleLink';

/** Specialized visual editor for 1C IntegrationService channels, directions, and BSL handlers. */
export class IntegrationServiceEditorProvider extends MetadataModelEditorProvider<
  IntegrationServiceModel,
  IntegrationServiceDiagnostic,
  IntegrationServiceHandlerInfo
> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'integrationServiceEditor',
      logLabel: 'IntegrationService',
      label: 'Сервис интеграции',
      labelGenitive: 'сервиса интеграции',
      mutationKind: 'integrationServiceEditor.save',
      webviewSubdir: 'integrationServiceEditor',
      webviewFileName: 'integrationServiceWebview.html',
      dataPlaceholder: '// __INTEGRATION_SERVICE_DATA_PLACEHOLDER__',
      dataGlobalName: '__INTEGRATION_SERVICE_DATA__',
      copyMessageType: 'copyContract',
      copiedToast: 'Контракт сервиса интеграции скопирован в буфер обмена.',
      saveProtocol: 'unified',
      parseXml: parseIntegrationServiceXml,
      serializeXml: serializeIntegrationServiceDesignerXml,
      validate: validateIntegrationServiceModel,
      resolveModulePath: resolveIntegrationServiceModulePath,
      inspectHandlers: inspectIntegrationServiceHandlers,
      openOrCreateHandler: openOrCreateIntegrationServiceHandler,
      formatSummary: formatIntegrationServiceSummary,
      buildInitialExtra: (model, initialChannelName) => ({
        initialChannelIdx: initialChannelName
          ? model.channels.findIndex(
            (ch) => ch.name.toLocaleLowerCase('ru-RU') === initialChannelName.toLocaleLowerCase('ru-RU'),
          )
          : 0,
      }),
    });
  }
}
