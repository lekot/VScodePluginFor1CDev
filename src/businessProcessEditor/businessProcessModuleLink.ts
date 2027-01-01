import * as path from 'path';
import {
  inspectBslHandlers,
  openOrCreateBslHandler,
} from '../httpServiceEditor/httpServiceModuleLink';
import type { BusinessProcessHandlerInfo } from './businessProcessTypes';

/** Resolves `Ext/ObjectModule.bsl` (Designer) or `ObjectModule.bsl` (EDT) for a BusinessProcess. */
export function resolveBusinessProcessModulePath(metadataFilePath: string, bpName: string): string {
  const normalized = metadataFilePath.toLocaleLowerCase('en-US');
  if (normalized.endsWith('.mdo')) {
    return path.join(path.dirname(metadataFilePath), 'ObjectModule.bsl');
  }
  const baseName = bpName || path.basename(metadataFilePath, path.extname(metadataFilePath));
  return path.join(path.dirname(metadataFilePath), baseName, 'Ext', 'ObjectModule.bsl');
}

/** Reads `ObjectModule.bsl` and returns routines keyed by lowercase name. */
export function inspectBusinessProcessHandlers(modulePath: string): Map<string, BusinessProcessHandlerInfo> {
  return inspectBslHandlers(modulePath);
}

/** Generates a 1C BSL stub with the exact signature expected for a route point event. */
export function buildBusinessProcessHandlerStub(eventName: string, handlerName: string, eol = '\r\n'): string {
  let params = 'ТочкаМаршрутаБизнесПроцесса';
  switch (eventName) {
    case 'ConditionCheck':
      params = 'ТочкаМаршрутаБизнесПроцесса, Результат';
      break;
    case 'BeforeCreateTasks':
    case 'OnCreateTask':
      params = 'ТочкаМаршрутаБизнесПроцесса, ФормируемыеЗадачи, Отказ';
      break;
    case 'OnExecute':
      params = 'ТочкаМаршрутаБизнесПроцесса, Задача, Отказ';
      break;
    case 'BeforeStart':
    case 'BeforeExecute':
    case 'BeforeExecuteInteractively':
    case 'CheckExecutionProcessing':
    case 'InteractiveActivationProcessing':
      params = 'ТочкаМаршрутаБизнесПроцесса, Отказ';
      break;
    default:
      params = 'ТочкаМаршрутаБизнесПроцесса';
      break;
  }
  return [
    `Процедура ${handlerName}(${params})`,
    '\t',
    'КонецПроцедуры',
  ].join(eol);
}

/** Jumps to an existing route point event handler, optionally creating a stub via WorkspaceEdit. */
export async function openOrCreateBusinessProcessHandler(
  modulePath: string,
  handlerName: string,
  eventName: string,
  createIfMissing: boolean,
): Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }> {
  return openOrCreateBslHandler({
    modulePath,
    handlerName,
    createIfMissing,
    missingModuleLabel: 'Модуль объекта бизнес-процесса не найден',
    buildStub: (name, eol) => buildBusinessProcessHandlerStub(eventName, name, eol),
    focusLineOffset: 3,
  });
}
