import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseBslRoutines } from '../bsl/routineRangeProvider';
import type { HttpServiceHandlerInfo } from './httpServiceTypes';

/** Resolves Ext/Module.bsl (Designer) or Module.bsl (EDT) for an HTTPService descriptor. */
export function resolveHttpServiceModulePath(metadataFilePath: string, serviceName: string): string {
  const normalized = metadataFilePath.toLocaleLowerCase('en-US');
  if (normalized.endsWith('.mdo')) {
    return path.join(path.dirname(metadataFilePath), 'Module.bsl');
  }
  const baseName = serviceName || path.basename(metadataFilePath, path.extname(metadataFilePath));
  return path.join(path.dirname(metadataFilePath), baseName, 'Ext', 'Module.bsl');
}

/** Reads Module.bsl and returns routines keyed by lowercase name for case-insensitive lookup. */
export function inspectBslHandlers(modulePath: string): Map<string, HttpServiceHandlerInfo> {
  const result = new Map<string, HttpServiceHandlerInfo>();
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

/** Reads Module.bsl and returns HTTPService routines keyed by lowercase name. */
export function inspectHttpServiceHandlers(modulePath: string): Map<string, HttpServiceHandlerInfo> {
  return inspectBslHandlers(modulePath);
}

/** Generates a standard 1C HTTP service handler function stub. */
export function buildHttpServiceHandlerStub(handlerName: string, eol = '\r\n'): string {
  return [
    `Функция ${handlerName}(Запрос)`,
    '\tОтвет = Новый HTTPСервисОтвет(200);',
    '\tВозврат Ответ;',
    'КонецФункции',
  ].join(eol);
}

/** Jumps to an existing handler in Module.bsl, optionally inserting a stub via WorkspaceEdit. */
export async function openOrCreateBslHandler(options: {
  modulePath: string;
  handlerName: string;
  createIfMissing: boolean;
  missingModuleLabel: string;
  buildStub: (name: string, eol: string) => string;
  focusLineOffset?: number;
}): Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }> {
  const cleanName = options.handlerName.trim();
  if (!cleanName) {
    return { opened: false, created: false, message: 'Укажите имя обработчика.' };
  }
  if (!fs.existsSync(options.modulePath)) {
    return { opened: false, created: false, message: `${options.missingModuleLabel}: ${options.modulePath}` };
  }

  const uri = vscode.Uri.file(options.modulePath);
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

  if (!options.createIfMissing) {
    return { opened: false, created: false, message: `Обработчик «${cleanName}» не найден в Module.bsl.` };
  }

  const text = doc.getText();
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const stub = options.buildStub(cleanName, eol);
  const prefix = text.length === 0 ? '' : text.endsWith(eol + eol) ? '' : text.endsWith(eol) ? eol : eol + eol;
  const endPos = doc.lineAt(Math.max(0, doc.lineCount - 1)).range.end;
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, endPos, `${prefix}${stub}${eol}`);
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    return { opened: false, created: false, message: 'Не удалось вставить шаблон обработчика в Module.bsl.' };
  }

  const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
  const targetLine = Math.max(0, doc.lineCount - (options.focusLineOffset ?? 4));
  const pos = new vscode.Position(targetLine, 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  return { opened: true, created: true };
}

/** Jumps to an existing HTTPService handler in Module.bsl, optionally creating a stub via WorkspaceEdit. */
export async function openOrCreateHttpServiceHandler(
  modulePath: string,
  handlerName: string,
  createIfMissing: boolean,
): Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }> {
  return openOrCreateBslHandler({
    modulePath,
    handlerName,
    createIfMissing,
    missingModuleLabel: 'Модуль HTTP-сервиса не найден',
    buildStub: buildHttpServiceHandlerStub,
    focusLineOffset: 4,
  });
}
