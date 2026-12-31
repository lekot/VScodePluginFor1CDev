import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM } from 'jsdom';
import '../helpers/vscodeStubRegister';
import * as vscode from 'vscode';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';
import {
  FORM_DIFF_CORE_SCRIPTS,
  FORM_DIFF_CORE_STYLES,
  isDataCompositionSchema,
  isFormXml,
} from '../../src/templateEditor/previewCoreHtml';
import {
  FORM_REVISION_SCHEME,
  registerFormDiffCommands,
  showFormDiff,
} from '../../src/formEditor/formDiffPanel';

const PREVIEW_CORE_DIR = path.resolve(__dirname, '../../../resources/preview-core');

const FORM_LEFT = `<?xml version="1.0" encoding="UTF-8"?>
<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
  <ChildItems>
    <InputField name="Наименование" id="1">
      <DataPath>Объект.Description</DataPath>
      <Title><v8:item><v8:lang>ru</v8:lang><v8:content>Наименование</v8:content></v8:item></Title>
    </InputField>
    <UsualGroup name="ГруппаСтарая" id="2">
      <ChildItems>
        <InputField name="Код" id="3">
          <DataPath>Объект.Code</DataPath>
        </InputField>
      </ChildItems>
    </UsualGroup>
    <Button name="КнопкаУдалить" id="4">
      <CommandName>Form.Command.Удалить</CommandName>
    </Button>
  </ChildItems>
  <Attributes>
    <Attribute name="Объект" id="1"/>
  </Attributes>
  <Commands>
    <Command name="Удалить" id="1">
      <Action>УдалитьВыполнить</Action>
    </Command>
  </Commands>
</Form>`;

const FORM_RIGHT = `<?xml version="1.0" encoding="UTF-8"?>
<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
  <ChildItems>
    <InputField name="Наименование" id="1">
      <DataPath>Объект.Description</DataPath>
      <Title><v8:item><v8:lang>ru</v8:lang><v8:content>Название</v8:content></v8:item></Title>
    </InputField>
    <UsualGroup name="ГруппаСтарая" id="2">
      <ChildItems/>
    </UsualGroup>
    <UsualGroup name="ГруппаНовая" id="10">
      <ChildItems>
        <InputField name="Код" id="3">
          <DataPath>Объект.Code</DataPath>
        </InputField>
        <InputField name="Комментарий" id="11">
          <DataPath>Объект.Комментарий</DataPath>
        </InputField>
      </ChildItems>
    </UsualGroup>
  </ChildItems>
  <Attributes>
    <Attribute name="Объект" id="1"/>
    <Attribute name="НовыйРеквизит" id="2"/>
  </Attributes>
  <Commands>
    <Command name="Сохранить" id="2">
      <Action>СохранитьВыполнить</Action>
    </Command>
  </Commands>
</Form>`;

const MODULE_LEFT = `&НаКлиенте
Процедура УдалитьВыполнить(Команда)
    Сообщить("Старая");
КонецПроцедуры`;

const MODULE_RIGHT = `&НаКлиенте
Процедура СохранитьВыполнить(Команда)
    Сообщить("Новая");
КонецПроцедуры`;

function loadPreviewCoreWindow(): { dom: JSDOM; win: Record<string, any> } {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="diff-panel"></div></body></html>', {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  });
  // jsdom does not implement canvas 2D text metrics used by FormPreview label equalization.
  dom.window.HTMLCanvasElement.prototype.getContext = (() => ({
    font: '',
    measureText: (text: string) => ({ width: text.length * 7 }),
  })) as never;
  for (const script of FORM_DIFF_CORE_SCRIPTS) {
    const filePath = path.join(PREVIEW_CORE_DIR, ...script.split('/'));
    const code = fs.readFileSync(filePath, 'utf8');
    dom.window.eval(code);
  }
  return { dom, win: dom.window as unknown as Record<string, any> };
}

suite('Form visual semantic diff (BslEdit preview-core)', () => {
  setup(() => {
    resetVscodeTestState();
  });

  test('isFormXml and isDataCompositionSchema recognize roots safely across BOM, prolog, comments and prefixes', () => {
    assert.strictEqual(isFormXml(FORM_LEFT), true);
    assert.strictEqual(isFormXml('\uFEFF<?xml version="1.0"?><!-- comment --><lf:Form xmlns:lf="http://v8.1c.ru/8.3/xcf/logform">'), true);
    assert.strictEqual(isFormXml('<Form>'), true);
    assert.strictEqual(isFormXml(''), false);
    assert.strictEqual(isFormXml('<!-- unclosed <Form>'), false);
    assert.strictEqual(isFormXml('<FormData/>'), false);
    assert.strictEqual(isFormXml('<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema">'), false);
    assert.strictEqual(isDataCompositionSchema('<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema">'), true);
    assert.strictEqual(isDataCompositionSchema(FORM_LEFT), false);
    assert.ok(FORM_DIFF_CORE_STYLES.includes('form-diff.css'));
    assert.ok(FORM_REVISION_SCHEME.length > 0);
  });

  test('vendored FormDiff and FormDiffView compute semantic diff and render previews, cards and module tab in jsdom', () => {
    const { dom, win } = loadPreviewCoreWindow();
    try {
      const diff = win.FormDiff.compareXml(FORM_LEFT, FORM_RIGHT, {
        moduleBefore: MODULE_LEFT,
        moduleAfter: MODULE_RIGHT,
      });
      assert.strictEqual(diff.error, undefined);
      assert.strictEqual(diff.equal, false);
      assert.ok(diff.summary.added > 0, 'expected added entries');
      assert.ok(diff.summary.removed > 0, 'expected removed entries');
      assert.ok(diff.summary.changed > 0, 'expected changed entries');
      assert.ok(diff.moduleChanges, 'expected moduleChanges');

      const leftModel = win.FormPreview.parse(FORM_LEFT).model;
      const rightModel = win.FormPreview.parse(FORM_RIGHT).model;
      const host = dom.window.document.getElementById('diff-panel')!;
      const view = win.FormDiffView.render(dom.window.document, host, {
        diff,
        left: { model: leftModel, label: 'Приёмник' },
        right: { model: rightModel, label: 'Источник' },
        module: {
          before: MODULE_LEFT,
          after: MODULE_RIGHT,
          changed: true,
          changes: diff.moduleChanges,
        },
        canRestore: () => false,
        onRestore: () => undefined,
        onShowXml: () => undefined,
      });

      assert.ok(host.querySelectorAll('.fpd-card').length > 0, 'expected semantic cards');
      assert.ok(host.querySelectorAll('.fpd-preview-pane').length === 2, 'expected side-by-side preview panes');
      assert.ok(host.querySelector('[data-tab="module"]'), 'expected module tab');
      assert.ok(view.text.includes('Наименование') || view.text.includes('НовыйРеквизит'));
      view.destroy();
    } finally {
      dom.window.close();
    }
  });

  test('showFormDiff posts left/right form and module payload on ready and dispatches vscode.diff on showXml', async () => {
    const vscodeApi = vscode as unknown as {
      window: { createWebviewPanel: unknown };
      commands: { executeCommand: unknown };
      Uri: {
        file: (p: string) => vscode.Uri;
        joinPath: (base: vscode.Uri, ...segments: string[]) => vscode.Uri;
      };
    };
    const origCreatePanel = vscodeApi.window.createWebviewPanel;
    const origExec = vscodeApi.commands.executeCommand;
    const origJoinPath = vscodeApi.Uri.joinPath;

    let receiveHandler: ((msg: unknown) => void) | undefined;
    const posted: unknown[] = [];
    const executed: Array<{ cmd: string; args: unknown[] }> = [];
    let html = '';

    vscodeApi.Uri.joinPath = (base: vscode.Uri, ...segments: string[]) => {
      const joinedPath = [base.path ?? '', ...segments].join('/');
      return {
        ...base,
        fsPath: path.join(base.fsPath ?? '', ...segments),
        path: joinedPath,
        toString: () => `vscode-webview://test${joinedPath}`,
      } as unknown as vscode.Uri;
    };

    vscodeApi.window.createWebviewPanel = () => ({
      webview: {
        cspSource: 'vscode-webview://test',
        asWebviewUri: (u: vscode.Uri) => u,
        get html() { return html; },
        set html(v: string) { html = v; },
        postMessage: async (m: unknown) => { posted.push(m); return true; },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          receiveHandler = cb;
          return { dispose: () => undefined };
        },
      },
      onDidDispose: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
    });
    vscodeApi.commands.executeCommand = async (cmd: string, ...args: unknown[]) => {
      executed.push({ cmd, args });
      return undefined;
    };

    try {
      const extUri = { scheme: 'file', fsPath: 'C:/ext', path: '/ext' } as unknown as vscode.Uri;
      const leftUri = { scheme: 'file', fsPath: 'C:/left/Form.xml', path: '/left/Form.xml' } as unknown as vscode.Uri;
      const rightUri = { scheme: 'file', fsPath: 'C:/right/Form.xml', path: '/right/Form.xml' } as unknown as vscode.Uri;

      showFormDiff(
        extUri,
        'Сравнение формы: Catalog.Goods.Form.ItemForm',
        { text: FORM_LEFT, label: 'Приёмник', uri: leftUri, moduleText: MODULE_LEFT },
        { text: FORM_RIGHT, label: 'Источник', uri: rightUri, moduleText: MODULE_RIGHT },
      );

      assert.ok(html.includes('form-diff.css'), 'expected form-diff.css stylesheet');
      assert.ok(html.includes('form-diff-view.js'), 'expected form-diff-view.js script');
      assert.ok(html.includes('host/form-diff.js'), 'expected host/form-diff.js script');
      const scriptSrc = /script-src\s+([^;"]+)/i.exec(html)?.[1] ?? '';
      assert.ok(scriptSrc.includes("'nonce-"), 'script-src must use nonce CSP');
      assert.ok(!scriptSrc.includes('unsafe-inline'), 'script-src must not permit unsafe-inline');
      assert.ok(receiveHandler);

      receiveHandler({ type: 'ready' });
      receiveHandler({ type: 'showXml' });
      await new Promise((resolve) => setImmediate(resolve));

      assert.strictEqual(posted.length, 1);
      const showMsg = posted[0] as {
        type: string;
        left: { text: string; label: string; moduleText?: string };
        right: { text: string; label: string; moduleText?: string };
      };
      assert.strictEqual(showMsg.type, 'show');
      assert.strictEqual(showMsg.left.text, FORM_LEFT);
      assert.strictEqual(showMsg.left.moduleText, MODULE_LEFT);
      assert.strictEqual(showMsg.right.text, FORM_RIGHT);
      assert.strictEqual(showMsg.right.moduleText, MODULE_RIGHT);

      assert.strictEqual(executed.length, 1);
      assert.strictEqual(executed[0].cmd, 'vscode.diff');
      assert.strictEqual(executed[0].args[0], leftUri);
      assert.strictEqual(executed[0].args[1], rightUri);
    } finally {
      vscodeApi.window.createWebviewPanel = origCreatePanel;
      vscodeApi.commands.executeCommand = origExec;
      vscodeApi.Uri.joinPath = origJoinPath;
    }
  });

  test('registerFormDiffCommands compares Form.xml and optional Module.bsl with HEAD, warns on invalid URI, and handles errors/cancel', async () => {
    const vscodeApi = require('vscode') as {
      window: { withProgress: unknown; tabGroups?: unknown };
      workspace: { registerTextDocumentContentProvider?: unknown };
      Uri: unknown;
    };
    const origWithProgress = vscodeApi.window.withProgress;
    const origTabGroups = vscodeApi.window.tabGroups;
    const origRegProvider = vscodeApi.workspace.registerTextDocumentContentProvider;
    const origUri = vscodeApi.Uri;

    class MockUri {
      constructor(readonly scheme: string, readonly fsPath: string) {}
      toString(): string { return `${this.scheme}://${this.fsPath}`; }
      static file(fsPath: string): MockUri { return new MockUri('file', fsPath); }
      static from(parts: { scheme: string; path: string }): MockUri { return new MockUri(parts.scheme, parts.path); }
    }

    let cancelled = false;
    Reflect.set(vscodeApi, 'Uri', MockUri);
    vscodeApi.workspace.registerTextDocumentContentProvider = () => ({ dispose: () => undefined });
    vscodeApi.window.tabGroups = { activeTabGroup: { activeTab: undefined } };
    vscodeApi.window.withProgress = async (
      _opts: unknown,
      task: (progress: unknown, token: { isCancellationRequested: boolean; onCancellationRequested: () => { dispose(): void } }) => Promise<void>,
    ) => {
      await task({}, {
        get isCancellationRequested() { return cancelled; },
        onCancellationRequested: () => ({ dispose: () => undefined }),
      });
    };

    const opened: Array<{ title: string; leftMod?: string; rightMod?: string }> = [];
    let readHeadImpl: (filePath: string) => Promise<string> = async () => FORM_LEFT;
    let readCurrentImpl: (uri: vscode.Uri) => Promise<string> = async () => FORM_RIGHT;

    const extUri = new MockUri('file', 'C:/ext') as unknown as vscode.Uri;
    const disposables = registerFormDiffCommands(extUri, {
      readGitHead: async (filePath: string) => readHeadImpl(filePath),
      readCurrent: async (uri: vscode.Uri) => readCurrentImpl(uri),
      showFormDiff: (_ext, title, left, right) => {
        opened.push({ title, leftMod: left.moduleText, rightMod: right.moduleText });
        return {} as vscode.WebviewPanel;
      },
    });

    try {
      const handler = vscodeTestState.registeredCommandHandlers.get('1c-form-editor.compareWithHead') as
        ((arg?: unknown) => Promise<void>);
      assert.strictEqual(typeof handler, 'function');

      // Missing URI -> warns
      await handler(undefined);
      assert.ok(vscodeTestState.warningLog.some((msg) => msg.includes('Form.xml')));

      // Non-file URI -> warns
      await handler(new MockUri('untitled', 'Form.xml'));
      assert.strictEqual(opened.length, 0);

      // Valid file URI with module
      const formUri = new MockUri('file', 'C:\\cfg\\Catalogs\\Goods\\Forms\\Main\\Ext\\Form.xml');
      readHeadImpl = async (p) => (p.endsWith('Module.bsl') ? MODULE_LEFT : FORM_LEFT);
      readCurrentImpl = async (u) => (u.fsPath.endsWith('Module.bsl') ? MODULE_RIGHT : FORM_RIGHT);
      await handler(formUri);
      assert.strictEqual(opened.length, 1);
      assert.strictEqual(opened[0].leftMod, MODULE_LEFT);
      assert.strictEqual(opened[0].rightMod, MODULE_RIGHT);

      // Missing optional module -> still opens diff without moduleText
      readHeadImpl = async (p) => {
        if (p.endsWith('Module.bsl')) { throw new Error('no module in HEAD'); }
        return FORM_LEFT;
      };
      readCurrentImpl = async (u) => {
        if (u.fsPath.endsWith('Module.bsl')) { throw new Error('no module on disk'); }
        return FORM_RIGHT;
      };
      await handler(formUri);
      assert.strictEqual(opened.length, 2);
      assert.strictEqual(opened[1].leftMod, undefined);
      assert.strictEqual(opened[1].rightMod, undefined);

      // Error when reading Form.xml -> logs error toast
      readHeadImpl = async () => { throw new Error('git boom'); };
      await handler(formUri);
      assert.ok(vscodeTestState.errorLog.some((msg) => msg.includes('git boom')));

      // Cancelled before opening -> no new diff opened, no extra error toast
      const errCount = vscodeTestState.errorLog.length;
      cancelled = true;
      await handler(formUri);
      assert.strictEqual(opened.length, 2);
      assert.strictEqual(vscodeTestState.errorLog.length, errCount);
    } finally {
      for (const d of disposables) { d.dispose(); }
      vscodeApi.window.withProgress = origWithProgress;
      vscodeApi.window.tabGroups = origTabGroups;
      vscodeApi.workspace.registerTextDocumentContentProvider = origRegProvider;
      Reflect.set(vscodeApi, 'Uri', origUri);
    }
  });
});
