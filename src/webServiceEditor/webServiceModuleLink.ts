import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseBslRoutines } from '../bsl/routineRangeProvider';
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
  const result = new Map<string, WebServiceHandlerInfo>();
  if (!fs.existsSync(modulePath)) {
    return result;
  }
  try {
    const source = fs.readFileSync(modulePath, 'utf8');
    const parsed = parseBslRoutines(source);
    for (const routine of parsed.routines) {
      const key = routine.name.toLocaleLowerCase('ru-RU');
      result.set(key, {
        name: routine.name,
        lineNo: routine.range.startLine,
        kind: routine.kind,
      });
    }
  } catch {
    // Missing or unreadable module returns empty map cleanly.
  }
  return result;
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
  const cleanName = procedureName.trim();
  if (!cleanName) {
    return { opened: false, created: false, message: 'Укажите имя обработчика.' };
  }
  if (!fs.existsSync(modulePath)) {
    return { opened: false, created: false, message: `Модуль Web-сервиса не найден: ${modulePath}` };
  }

  const uri = vscode.Uri.file(modulePath);
  const doc = await vscode.workspace.openTextDocument(uri);
  const parsed = parseBslRoutines(doc.getText());
  const existing = parsed.routines.find(
    (routine) => routine.name.toLocaleLowerCase('ru-RU') === cleanName.toLocaleLowerCase('ru-RU'),
  );

  if (existing) {
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
    const lineIndex = Math.max(0, existing.range.startLine - 1);
    const pos = new vscode.Position(lineIndex, 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    return { opened: true, created: false };
  }

  if (!createIfMissing) {
    return { opened: false, created: false, message: `Обработчик «${cleanName}» не найден в Module.bsl.` };
  }

  const text = doc.getText();
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const stub = buildWebServiceHandlerStub(cleanName, parameterNames, hasReturnValue, eol);
  const prefix = text.length === 0 ? '' : text.endsWith(eol + eol) ? '' : text.endsWith(eol) ? eol : eol + eol;
  const endPos = doc.lineAt(Math.max(0, doc.lineCount - 1)).range.end;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, endPos, `${prefix}${stub}${eol}`);
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    return { opened: false, created: false, message: 'Не удалось вставить шаблон обработчика в Module.bsl.' };
  }

  const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
  const targetLine = Math.max(0, doc.lineCount - 3);
  const pos = new vscode.Position(targetLine, 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  return { opened: true, created: true };
}
