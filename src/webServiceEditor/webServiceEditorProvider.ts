import * as fs from 'fs';
import * as vscode from 'vscode';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { MetadataModelEditorProvider } from '../utils/serviceEditor/metadataModelEditorProvider';
import type {
  WebServiceDiagnostic,
  WebServiceEditorDocument,
  WebServiceHandlerInfo,
  WebServiceModel,
} from './webServiceTypes';
import { parseWebServiceXml, serializeWebServiceDesignerXml } from './webServiceXmlCodec';
import { formatWebServiceSummary, validateWebServiceModel } from './webServiceValidator';
import {
  inspectWebServiceHandlers,
  openOrCreateWebServiceHandler,
  resolveWebServiceModulePath,
  resolveWsReferenceWsdlPath,
} from './webServiceModuleLink';

/** Specialized visual editor for 1C WebService (SOAP) and WSReference (WSDL readonly). */
export class WebServiceEditorProvider extends MetadataModelEditorProvider<
  WebServiceEditorDocument,
  WebServiceDiagnostic,
  WebServiceHandlerInfo
> {
  constructor(context: vscode.ExtensionContext) {
    let currentWsdlPath: string | undefined;
    super(context, {
      viewType: 'webServiceEditor',
      logLabel: 'WebService',
      label: 'Web-сервис',
      labelGenitive: 'Web-сервиса',
      mutationKind: 'webServiceEditor.save',
      webviewSubdir: 'webServiceEditor',
      webviewFileName: 'webServiceWebview.html',
      dataPlaceholder: '// __WEB_SERVICE_DATA_PLACEHOLDER__',
      dataGlobalName: '__WEB_SERVICE_DATA__',
      modelKey: 'document',
      copyMessageType: 'copyContract',
      copiedToast: 'Контракт Web-сервиса скопирован в буфер обмена.',
      saveProtocol: 'unified',
      readonlyError: 'Объект открыт только для чтения.',
      getTitle: (doc, fallbackName) =>
        doc.kind === 'wsReference'
          ? `WS-ссылка: ${doc.name || fallbackName}`
          : `Web-сервис: ${doc.name || fallbackName}`,
      loadFromDisk: (filePath, nodeName) => {
        const xmlText = fs.readFileSync(filePath, 'utf8');
        const candidateWsdlPath = resolveWsReferenceWsdlPath(filePath, nodeName);
        let wsdlText: string | undefined;
        let resolvedWsdlPath: string | undefined;
        if (fs.existsSync(candidateWsdlPath)) {
          try {
            wsdlText = fs.readFileSync(candidateWsdlPath, 'utf8');
            resolvedWsdlPath = candidateWsdlPath;
          } catch {
            // Unreadable WSDL keeps metadata properties visible without failing.
          }
        }
        const document = parseWebServiceXml(xmlText, filePath, wsdlText, resolvedWsdlPath);
        currentWsdlPath = document.kind === 'wsReference' ? document.wsdlPath : undefined;
        return { model: document, rev: hashContent(xmlText) };
      },
      parseXml: (xml, filePath) => parseWebServiceXml(xml, filePath),
      serializeXml: (doc, originalXml) => {
        if (doc.kind !== 'webService') {
          throw new Error('Объект открыт только для чтения.');
        }
        return serializeWebServiceDesignerXml(doc as WebServiceModel, originalXml);
      },
      validate: (doc, handlerKeys) =>
        doc.kind === 'webService' ? validateWebServiceModel(doc, handlerKeys) : [],
      resolveModulePath: resolveWebServiceModulePath,
      inspectHandlers: inspectWebServiceHandlers,
      openOrCreateHandler: async (modulePath, handlerName, createIfMissing) =>
        openOrCreateWebServiceHandler(modulePath, handlerName, [], false, createIfMissing),
      formatSummary: formatWebServiceSummary,
      isValidExtraMessage: (m) => {
        if (m.type === 'openHandler' || m.type === 'createHandler') {
          return typeof m.procedureName === 'string';
        }
        if (m.type === 'openWsdl') {
          return true;
        }
        return m.type === 'copyContract'
          && (m.document === undefined || (typeof m.document === 'object' && m.document !== null));
      },
      handleExtraMessage: async ({ msg, filePath, name, currentModel, postHandlersUpdated }) => {
        if (msg.type === 'openHandler' || msg.type === 'createHandler') {
          const modulePath = resolveWebServiceModulePath(filePath, name);
          const res = await openOrCreateWebServiceHandler(
            modulePath,
            msg.procedureName as string,
            Array.isArray(msg.parameterNames) ? (msg.parameterNames as string[]) : [],
            Boolean(msg.hasReturnValue),
            msg.type === 'createHandler',
          );
          if (!res.opened && res.message) {
            void vscode.window.showWarningMessage(res.message);
          } else if (res.created) {
            postHandlersUpdated();
          }
          return true;
        }
        if (msg.type === 'openWsdl') {
          if (currentWsdlPath) {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(currentWsdlPath));
          }
          return true;
        }
        if (msg.type === 'copyContract') {
          const doc = (msg.document as WebServiceEditorDocument | undefined) ?? currentModel;
          if (doc) {
            await vscode.env.clipboard.writeText(formatWebServiceSummary(doc));
            void vscode.window.showInformationMessage('Контракт Web-сервиса скопирован в буфер обмена.');
          }
          return true;
        }
        return false;
      },
      buildInitialExtra: (doc, initialOperationName) => ({
        initialOperationIdx: doc.kind === 'webService' && initialOperationName
          ? doc.operations.findIndex(
            (op) => op.name.toLocaleLowerCase('ru-RU') === initialOperationName.toLocaleLowerCase('ru-RU'),
          )
          : -1,
      }),
    });
  }
}
