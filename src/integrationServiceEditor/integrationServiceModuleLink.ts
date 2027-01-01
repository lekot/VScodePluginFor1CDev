import * as path from 'path';
import {
  inspectBslHandlers,
  openOrCreateBslHandler,
} from '../httpServiceEditor/httpServiceModuleLink';
import type { IntegrationServiceHandlerInfo } from './integrationServiceTypes';

/** Resolves Ext/Module.bsl (Designer) or Module.bsl (EDT) for an IntegrationService descriptor. */
export function resolveIntegrationServiceModulePath(metadataFilePath: string, serviceName: string): string {
  const normalized = metadataFilePath.toLocaleLowerCase('en-US');
  if (normalized.endsWith('.mdo')) {
    return path.join(path.dirname(metadataFilePath), 'Module.bsl');
  }
  const baseName = serviceName || path.basename(metadataFilePath, path.extname(metadataFilePath));
  return path.join(path.dirname(metadataFilePath), baseName, 'Ext', 'Module.bsl');
}

/** Reads Module.bsl and returns routines keyed by lowercase name for case-insensitive lookup. */
export function inspectIntegrationServiceHandlers(modulePath: string): Map<string, IntegrationServiceHandlerInfo> {
  return inspectBslHandlers(modulePath);
}

/** Generates a standard 1C IntegrationService channel receive handler procedure stub. */
export function buildIntegrationReceiveHandlerStub(handlerName: string, eol = '\r\n'): string {
  return [
    `Процедура ${handlerName}(Сообщение, Отказ)`,
    '\t',
    'КонецПроцедуры',
  ].join(eol);
}

/** Jumps to an existing handler in Module.bsl, optionally creating a stub via WorkspaceEdit. */
export async function openOrCreateIntegrationServiceHandler(
  modulePath: string,
  handlerName: string,
  createIfMissing: boolean,
): Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }> {
  return openOrCreateBslHandler({
    modulePath,
    handlerName,
    createIfMissing,
    missingModuleLabel: 'Модуль сервиса интеграции не найден',
    buildStub: buildIntegrationReceiveHandlerStub,
    focusLineOffset: 3,
  });
}
