import * as path from 'path';
import {
  inspectBslHandlers,
  openOrCreateBslHandler,
} from '../httpServiceEditor/httpServiceModuleLink';
import type { WebServiceHandlerInfo } from './webServiceTypes';

/** Resolves Ext/Module.bsl (Designer) or Module.bsl (EDT) for a WebService descriptor. */
export function resolveWebServiceModulePath(metadataFilePath: string, serviceName: string): string {
  const normalized = metadataFilePath.toLocaleLowerCase('en-US');
  if (normalized.endsWith('.mdo')) {
    return path.join(path.dirname(metadataFilePath), 'Module.bsl');
  }
  const baseName = serviceName || path.basename(metadataFilePath, path.extname(metadataFilePath));
  return path.join(path.dirname(metadataFilePath), baseName, 'Ext', 'Module.bsl');
}

/** Resolves Ext/WSDefinition.xml for a Designer WSReference descriptor. */
export function resolveWsReferenceWsdlPath(metadataFilePath: string, refName: string): string {
  const baseName = refName || path.basename(metadataFilePath, path.extname(metadataFilePath));
  return path.join(path.dirname(metadataFilePath), baseName, 'Ext', 'WSDefinition.xml');
}

/** Reads Module.bsl and returns routines keyed by lowercase name for case-insensitive lookup. */
export function inspectWebServiceHandlers(modulePath: string): Map<string, WebServiceHandlerInfo> {
  return inspectBslHandlers(modulePath);
}

/** Generates a 1C WebService handler stub (Function if returning a value, Procedure otherwise). */
export function buildWebServiceHandlerStub(
  procedureName: string,
  parameterNames: readonly string[],
  hasReturnValue: boolean,
  eol = '\r\n',
): string {
  const args = parameterNames.map((name) => name.trim()).filter(Boolean).join(', ');
  if (hasReturnValue) {
    return [
      `Функция ${procedureName}(${args})`,
      '\tВозврат Неопределено;',
      'КонецФункции',
    ].join(eol);
  }
  return [
    `Процедура ${procedureName}(${args})`,
    '\t',
    'КонецПроцедуры',
  ].join(eol);
}

/** Jumps to an existing handler in Module.bsl, optionally creating a stub via WorkspaceEdit. */
export async function openOrCreateWebServiceHandler(
  modulePath: string,
  procedureName: string,
  parameterNames: readonly string[],
  hasReturnValue: boolean,
  createIfMissing: boolean,
): Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }> {
  return openOrCreateBslHandler({
    modulePath,
    handlerName: procedureName,
    createIfMissing,
    missingModuleLabel: 'Модуль Web-сервиса не найден',
    buildStub: (name, eol) => buildWebServiceHandlerStub(name, parameterNames, hasReturnValue, eol),
    focusLineOffset: 3,
  });
}
