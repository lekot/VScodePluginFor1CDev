import type * as vscode from 'vscode';
import { MetadataModelEditorProvider } from '../utils/serviceEditor/metadataModelEditorProvider';
import type { HttpServiceDiagnostic, HttpServiceHandlerInfo, HttpServiceModel } from './httpServiceTypes';
import { parseHttpServiceXml, serializeHttpServiceDesignerXml } from './httpServiceXmlCodec';
import { formatRoutesSummary, validateHttpServiceModel } from './httpServiceValidator';
import {
  inspectHttpServiceHandlers,
  openOrCreateHttpServiceHandler,
  resolveHttpServiceModulePath,
} from './httpServiceModuleLink';

/** Specialized visual editor for 1C HTTPService URL templates, methods, and BSL handlers. */
export class HttpServiceEditorProvider extends MetadataModelEditorProvider<
  HttpServiceModel,
  HttpServiceDiagnostic,
  HttpServiceHandlerInfo
> {
  constructor(context: vscode.ExtensionContext) {
    super(context, {
      viewType: 'httpServiceEditor',
      logLabel: 'HTTPService',
      label: 'HTTP-сервис',
      labelGenitive: 'HTTP-сервиса',
      mutationKind: 'httpServiceEditor.save',
      webviewSubdir: 'httpServiceEditor',
      webviewFileName: 'httpServiceWebview.html',
      dataPlaceholder: '// __HTTP_SERVICE_DATA_PLACEHOLDER__',
      dataGlobalName: '__httpServiceData',
      copyMessageType: 'copyRoutes',
      copiedToast: 'Маршруты HTTP-сервиса скопированы в буфер обмена.',
      saveProtocol: 'split',
      parseXml: parseHttpServiceXml,
      serializeXml: serializeHttpServiceDesignerXml,
      validate: validateHttpServiceModel,
      resolveModulePath: resolveHttpServiceModulePath,
      inspectHandlers: inspectHttpServiceHandlers,
      openOrCreateHandler: openOrCreateHttpServiceHandler,
      formatSummary: formatRoutesSummary,
      buildInitialExtra: (_model, initialTemplateName) =>
        (initialTemplateName ? { initialTemplateName } : {}),
    });
  }
}
