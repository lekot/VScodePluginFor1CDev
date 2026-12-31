import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import '../helpers/vscodeStubRegister';
import * as vscode from 'vscode';
import { resetVscodeTestState } from '../helpers/vscodeModuleStub';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import {
  parseHttpServiceXml,
  serializeHttpServiceDesignerXml,
} from '../../src/httpServiceEditor/httpServiceXmlCodec';
import {
  buildEffectiveRoute,
  extractUrlTemplateParams,
  formatRoutesSummary,
  validateHttpServiceModel,
} from '../../src/httpServiceEditor/httpServiceValidator';
import {
  buildHttpServiceHandlerStub,
  inspectHttpServiceHandlers,
  openOrCreateHttpServiceHandler,
  resolveHttpServiceModulePath,
} from '../../src/httpServiceEditor/httpServiceModuleLink';
import { HttpServiceEditorProvider } from '../../src/httpServiceEditor/httpServiceEditorProvider';
import { setConfigurationMutationEngine } from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../../src/services/configurationSession/atomicFileStorage';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const SAMPLE_TELEGRAM = path.join(REPO_ROOT, 'FormatSamples', 'structure_samples', 'HTTPServices', 'ТелеграмВебхук.xml');
const SAMPLE_EDO = path.join(REPO_ROOT, 'FormatSamples', 'uh', 'HTTPServices', 'ЭДО.xml');
const FIXTURE_HTTP = path.join(REPO_ROOT, 'test', 'fixtures', 'metadata-properties', 'HTTPService.xml');

const RICH_DESIGNER_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r
\t<HTTPService uuid="11111111-1111-4111-8111-111111111111">\r
\t\t<InternalInfo><xr:GeneratedType name="HTTPService.Api" category="Object"/></InternalInfo>\r
\t\t<Properties>\r
\t\t\t<Name>Api</Name>\r
\t\t\t<Synonym>\r
\t\t\t\t<v8:item><v8:lang>ru</v8:lang><v8:content>API сервиса</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>en</v8:lang><v8:content>Service API</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>uk</v8:lang><v8:content>API сервісу</v8:content></v8:item>\r
\t\t\t</Synonym>\r
\t\t\t<Comment>Line &amp; &lt;note&gt;</Comment>\r
\t\t\t<RootURL>api/v1</RootURL>\r
\t\t\t<ReuseSessions>AutoUse</ReuseSessions>\r
\t\t\t<SessionMaxAge>20</SessionMaxAge>\r
\t\t\t<UnknownCustomProp>KeepMe</UnknownCustomProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<URLTemplate uuid="22222222-2222-4222-8222-222222222222">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Items</Name>\r
\t\t\t\t\t<Synonym>\r
\t\t\t\t\t\t<v8:item><v8:lang>ru</v8:lang><v8:content>Элементы</v8:content></v8:item>\r
\t\t\t\t\t\t<v8:item><v8:lang>en</v8:lang><v8:content>Items</v8:content></v8:item>\r
\t\t\t\t\t</Synonym>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Template>/items/{id}</Template>\r
\t\t\t\t\t<UnknownTplProp>KeepTpl</UnknownTplProp>\r
\t\t\t\t</Properties>\r
\t\t\t\t<ChildObjects>\r
\t\t\t\t\t<Method uuid="33333333-3333-4333-8333-333333333333">\r
\t\t\t\t\t\t<Properties>\r
\t\t\t\t\t\t\t<Name>GetItem</Name>\r
\t\t\t\t\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Получить</v8:content></v8:item></Synonym>\r
\t\t\t\t\t\t\t<Comment/>\r
\t\t\t\t\t\t\t<HTTPMethod>GET</HTTPMethod>\r
\t\t\t\t\t\t\t<Handler>ItemsGet</Handler>\r
\t\t\t\t\t\t\t<UnknownMethodProp>KeepMethod</UnknownMethodProp>\r
\t\t\t\t\t\t</Properties>\r
\t\t\t\t\t</Method>\r
\t\t\t\t</ChildObjects>\r
\t\t\t</URLTemplate>\r
\t\t\t<SomeFutureChild uuid="99999999-9999-4999-8999-999999999999"><Properties><Name>KeepChild</Name></Properties></SomeFutureChild>\r
\t\t</ChildObjects>\r
\t</HTTPService>\r
</MetaDataObject>\r
`;

const EDT_XMI_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:HTTPService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa">
  <name>EdtApi</name>
  <synonym><key>ru</key><value>EDT API</value></synonym>
  <comment>Readonly EDT</comment>
  <rootURL>edt-api</rootURL>
  <reuseSessions>DontUse</reuseSessions>
  <sessionMaxAge>30</sessionMaxAge>
  <urlTemplates uuid="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb">
    <name>Health</name>
    <synonym><key>ru</key><value>Здоровье</value></synonym>
    <template>/health/{env}</template>
    <methods uuid="cccccccc-cccc-4ccc-8ccc-cccccccccccc">
      <name>GetHealth</name>
      <httpMethod>GET</httpMethod>
      <handler>HealthGET</handler>
    </methods>
  </urlTemplates>
</mdclass:HTTPService>`;

const EDT_INLINE_MDO = `<HTTPService>
  <Properties>
    <Name>InlineApi</Name>
    <RootURL>inline</RootURL>
    <ReuseSessions>AutoUse</ReuseSessions>
    <SessionMaxAge>15</SessionMaxAge>
  </Properties>
  <ChildObjects>
    <URLTemplate>
      <Properties><Name>Ping</Name><Template>/ping</Template></Properties>
      <ChildObjects>
        <Method><Properties><Name>Get</Name><HTTPMethod>GET</HTTPMethod><Handler>PingGet</Handler></Properties></Method>
      </ChildObjects>
    </URLTemplate>
  </ChildObjects>
</HTTPService>`;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cdt-http-editor-'));
}

suite('HTTPService specialized editor (Issue #31)', () => {
  const tempDirs: string[] = [];

  setup(() => {
    resetVscodeTestState();
  });

  teardown(() => {
    setConfigurationMutationEngine(undefined as never);
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  test('parses real Designer fixtures and preserves BOM, CRLF, InternalInfo, unknown properties, languages and child nodes', () => {
    const fixtureXml = fs.readFileSync(FIXTURE_HTTP, 'utf8');
    const parsedFixture = parseHttpServiceXml(fixtureXml, FIXTURE_HTTP);
    assert.strictEqual(parsedFixture.mode, 'editable');
    assert.strictEqual(parsedFixture.name, 'Api');
    assert.strictEqual(parsedFixture.urlTemplates.length, 2);

    if (fs.existsSync(SAMPLE_TELEGRAM)) {
      const tg = parseHttpServiceXml(fs.readFileSync(SAMPLE_TELEGRAM, 'utf8'), SAMPLE_TELEGRAM);
      assert.strictEqual(tg.name, 'ТелеграмВебхук');
      assert.strictEqual(tg.urlTemplates[0].methods.length, 2);
      const tgOut = serializeHttpServiceDesignerXml(tg, fs.readFileSync(SAMPLE_TELEGRAM, 'utf8'));
      assert.ok(tgOut.includes('<Handler>ЛюбойPost</Handler>'));
      assert.ok(tgOut.includes('<Handler>ЛюбойGet</Handler>'));
    }

    if (fs.existsSync(SAMPLE_EDO)) {
      const edoRaw = fs.readFileSync(SAMPLE_EDO, 'utf8');
      const edo = parseHttpServiceXml(edoRaw, SAMPLE_EDO);
      assert.strictEqual(edo.name, 'ЭДО');
      assert.ok(edo.synonyms.some((s) => s.lang === 'en' && s.content === 'EDI'));
      const edoOut = serializeHttpServiceDesignerXml(edo, edoRaw);
      assert.ok(edoOut.includes('<v8:lang>en</v8:lang>'));
      assert.ok(edoOut.includes('<v8:content>EDI</v8:content>'));
    }

    // Mutate rich XML: edit root, reorder, add new template & method with special chars
    const rich = parseHttpServiceXml(RICH_DESIGNER_XML, 'C:/cfg/HTTPServices/Api.xml');
    assert.strictEqual(rich.comment, 'Line & <note>');
    assert.deepStrictEqual(rich.synonyms.map((s) => s.lang), ['ru', 'en', 'uk']);

    const mutated = {
      ...rich,
      comment: 'A & B <C> "D" \'E\'',
      rootURL: 'api/v2',
      urlTemplates: [
        {
          id: '',
          name: 'Orders',
          synonyms: [{ lang: 'ru', content: 'Заказы' }],
          comment: 'Orders route',
          template: '/orders/{orderId}',
          methods: [
            {
              id: '',
              name: 'CreateOrder',
              synonyms: [],
              comment: '',
              httpMethod: 'POST' as const,
              handler: 'OrdersCreate',
            },
          ],
        },
        {
          ...rich.urlTemplates[0],
          methods: [
            ...rich.urlTemplates[0].methods,
            {
              id: '',
              name: 'DeleteItem',
              synonyms: [],
              comment: '',
              httpMethod: 'DELETE' as const,
              handler: 'ItemsDelete',
            },
          ],
        },
      ],
    };

    const output = serializeHttpServiceDesignerXml(mutated, RICH_DESIGNER_XML);
    assert.strictEqual(output.charCodeAt(0), 0xfeff, 'BOM must be preserved');
    assert.ok(output.includes('\r\n'), 'CRLF must be preserved');
    assert.ok(output.includes('<InternalInfo>'), 'InternalInfo must be preserved');
    assert.ok(output.includes('<UnknownCustomProp>KeepMe</UnknownCustomProp>'));
    assert.ok(output.includes('<UnknownTplProp>KeepTpl</UnknownTplProp>'));
    assert.ok(output.includes('<UnknownMethodProp>KeepMethod</UnknownMethodProp>'));
    assert.ok(output.includes('<SomeFutureChild'), 'unknown sibling child must be preserved');
    assert.ok(output.includes('<v8:lang>uk</v8:lang>'), 'unknown language must be preserved');
    assert.ok(output.includes('A &amp; B &lt;C&gt;'));
    assert.ok(output.indexOf('<Name>Orders</Name>') < output.indexOf('<Name>Items</Name>'), 'template order must persist');

    // Re-parse guarantees valid round-trip and generated UUIDs
    const reparsed = parseHttpServiceXml(output, 'C:/cfg/HTTPServices/Api.xml');
    assert.strictEqual(reparsed.rootURL, 'api/v2');
    assert.strictEqual(reparsed.urlTemplates[0].name, 'Orders');
    assert.match(reparsed.urlTemplates[0].id, /^[0-9a-f-]{36}$/i);
    assert.strictEqual(reparsed.urlTemplates[1].id, '22222222-2222-4222-8222-222222222222');
    assert.strictEqual(reparsed.urlTemplates[1].methods[0].id, '33333333-3333-4333-8333-333333333333');
    assert.strictEqual(reparsed.urlTemplates[1].methods[1].httpMethod, 'DELETE');
  });

  test('parses EDT .mdo files (EMF XMI and inline MDClasses) as readonly and rejects malformed XML', () => {
    const xmi = parseHttpServiceXml(EDT_XMI_MDO, 'C:/edt/src/HTTPServices/EdtApi/EdtApi.mdo');
    assert.strictEqual(xmi.mode, 'readonly');
    assert.ok(xmi.readonlyReason && xmi.readonlyReason.includes('EDT'));
    assert.strictEqual(xmi.name, 'EdtApi');
    assert.strictEqual(xmi.rootURL, 'edt-api');
    assert.strictEqual(xmi.reuseSessions, 'DontUse');
    assert.strictEqual(xmi.sessionMaxAge, 30);
    assert.strictEqual(xmi.urlTemplates[0].name, 'Health');
    assert.strictEqual(xmi.urlTemplates[0].methods[0].handler, 'HealthGET');

    const inline = parseHttpServiceXml(EDT_INLINE_MDO, 'C:/edt/src/HTTPServices/InlineApi/HTTPService.mdo');
    assert.strictEqual(inline.mode, 'readonly');
    assert.strictEqual(inline.name, 'InlineApi');
    assert.strictEqual(inline.urlTemplates[0].methods[0].name, 'Get');

    assert.throws(() => parseHttpServiceXml('<Catalog><Properties><Name>Bad</Name></Properties></Catalog>'));
    assert.throws(() => parseHttpServiceXml('<not valid xml'));
  });

  test('validates names, duplicates, braces, handlers, numeric bounds, and builds routes/summaries', () => {
    assert.deepStrictEqual(extractUrlTemplateParams('/orders/{orderId}/items/{itemId}'), ['orderId', 'itemId']);
    assert.strictEqual(buildEffectiveRoute('api/v1/', 'items/{id}'), '/hs/api/v1/items/{id}');
    assert.strictEqual(buildEffectiveRoute('/api/', '/orders'), '/hs/api/orders');
    assert.strictEqual(buildEffectiveRoute('///api/v1///', '///items/{id}'), '/hs/api/v1/items/{id}');
    assert.strictEqual(buildEffectiveRoute('///', '///'), '/hs');
    assert.strictEqual(buildEffectiveRoute('', '/health'), '/hs/health');

    const badModel = {
      mode: 'editable' as const,
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Api',
      synonyms: [],
      comment: '',
      rootURL: '',
      reuseSessions: 'AutoUse' as const,
      sessionMaxAge: -5,
      urlTemplates: [
        {
          id: 't1',
          name: 'RouteA',
          synonyms: [],
          comment: '',
          template: 'bad/{unclosed',
          methods: [
            { id: 'm1', name: 'Get', synonyms: [], comment: '', httpMethod: 'GET' as const, handler: '123Invalid' },
            { id: 'm2', name: 'get', synonyms: [], comment: '', httpMethod: 'GET' as const, handler: '' },
          ],
        },
        {
          id: 't2',
          name: 'routea',
          synonyms: [],
          comment: '',
          template: '/dup',
          methods: [
            { id: 'm3', name: 'Run', synonyms: [], comment: '', httpMethod: 'POST' as const, handler: 'MissingHandler' },
          ],
        },
      ],
    };

    const knownHandlers = new Set(['existinghandler']);
    const diags = validateHttpServiceModel(badModel, knownHandlers);
    const messages = diags.map((d) => `${d.severity}:${d.code}`);
    assert.ok(messages.includes('error:EMPTY_ROOT_URL'));
    assert.ok(messages.includes('error:INVALID_SESSION_MAX_AGE'));
    assert.ok(messages.includes('error:DUPLICATE_TEMPLATE_NAME'));
    assert.ok(messages.includes('error:MALFORMED_TEMPLATE_PARAMS'));
    assert.ok(messages.includes('error:DUPLICATE_METHOD_NAME'));
    assert.ok(messages.includes('error:DUPLICATE_HTTP_METHOD'));
    assert.ok(messages.includes('error:INVALID_HANDLER_NAME'));
    assert.ok(messages.includes('warning:TEMPLATE_MISSING_SLASH'));
    assert.ok(messages.includes('warning:EMPTY_HANDLER'));
    assert.ok(messages.includes('warning:MISSING_BSL_HANDLER'));

    const summary = formatRoutesSummary(parseHttpServiceXml(RICH_DESIGNER_XML));
    assert.ok(summary.includes('GET'));
    assert.ok(summary.includes('/hs/api/v1/items/{id}'));
    assert.ok(summary.includes('ItemsGet'));

    // Route normalization edge cases: redundant/trailing slashes, case, placeholder names, adjacent params, unclosed '{'
    const dupRouteModel = {
      mode: 'editable' as const,
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Api',
      synonyms: [],
      comment: '',
      rootURL: 'api',
      reuseSessions: 'AutoUse' as const,
      sessionMaxAge: 20,
      urlTemplates: [
        { id: 't1', name: 'OrdersA', synonyms: [], comment: '', template: '//Orders///{orderId}/', methods: [] },
        { id: 't2', name: 'OrdersB', synonyms: [], comment: '', template: '/orders/{id}', methods: [] },
        { id: 't3', name: 'PairA', synonyms: [], comment: '', template: '/{a}{b}', methods: [] },
        { id: 't4', name: 'PairB', synonyms: [], comment: '', template: '/{x}{y}', methods: [] },
        { id: 't5', name: 'OpenA', synonyms: [], comment: '', template: '/open/{unclosed', methods: [] },
        { id: 't6', name: 'OpenB', synonyms: [], comment: '', template: '/open/{other', methods: [] },
        { id: 't7', name: 'EmptyBraces', synonyms: [], comment: '', template: '/empty/{}', methods: [] },
      ],
    };
    const dupDiags = validateHttpServiceModel(dupRouteModel);
    const dupPaths = dupDiags.filter((d) => d.code === 'DUPLICATE_TEMPLATE_PATH').map((d) => d.templateName);
    assert.deepStrictEqual(dupPaths, ['OrdersB', 'PairB']);
    const malformed = dupDiags.filter((d) => d.code === 'MALFORMED_TEMPLATE_PARAMS').map((d) => d.templateName);
    assert.deepStrictEqual(malformed, ['OpenA', 'OpenB', 'EmptyBraces']);
  });

  test('resolves Module.bsl paths, inspects Russian/Latin handlers, and generates valid BSL handler stub', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const designerXml = path.join(dir, 'HTTPServices', 'Api.xml');
    assert.strictEqual(
      resolveHttpServiceModulePath(designerXml, 'Api'),
      path.join(dir, 'HTTPServices', 'Api', 'Ext', 'Module.bsl'),
    );
    const edtMdo = path.join(dir, 'src', 'HTTPServices', 'Api', 'HTTPService.mdo');
    assert.strictEqual(
      resolveHttpServiceModulePath(edtMdo, 'Api'),
      path.join(dir, 'src', 'HTTPServices', 'Api', 'Module.bsl'),
    );

    const modulePath = resolveHttpServiceModulePath(designerXml, 'Api');
    fs.mkdirSync(path.dirname(modulePath), { recursive: true });
    fs.writeFileSync(
      modulePath,
      'Функция ПервыйМетод(Запрос)\r\n\tВозврат Новый HTTPСервисОтвет(200);\r\nКонецФункции\r\nFunction Ping(Req)\r\n\tReturn Undefined;\r\nEndFunction\r\n',
      'utf8',
    );
    const handlers = inspectHttpServiceHandlers(modulePath);
    assert.strictEqual(handlers.get('первыйметод')?.lineNo, 1);
    assert.strictEqual(handlers.get('ping')?.lineNo, 4);

    const stub = buildHttpServiceHandlerStub('OrdersCreate', '\r\n');
    assert.ok(stub.includes('Функция OrdersCreate(Запрос)\r\n'));
    assert.ok(stub.includes('HTTPСервисОтвет(200)'));
    assert.ok(stub.includes('КонецФункции'));

    // Empty/missing module and openOrCreateHttpServiceHandler (open existing, warn missing, create stub via WorkspaceEdit)
    assert.strictEqual(inspectHttpServiceHandlers(path.join(dir, 'nope.bsl')).size, 0);
    assert.strictEqual((await openOrCreateHttpServiceHandler(modulePath, '', false)).opened, false);
    assert.strictEqual((await openOrCreateHttpServiceHandler(path.join(dir, 'nope.bsl'), 'Foo', true)).opened, false);

    const vscodeApi = require('vscode') as {
      workspace: { openTextDocument: unknown; applyEdit: unknown };
      window: { showTextDocument: unknown };
      WorkspaceEdit: unknown;
      Selection: unknown;
      Range: unknown;
      Position: unknown;
    };
    const origOpenDoc = vscodeApi.workspace.openTextDocument;
    const origApply = vscodeApi.workspace.applyEdit;
    const origShowDoc = vscodeApi.window.showTextDocument;
    const origEdit = vscodeApi.WorkspaceEdit;
    const origSel = vscodeApi.Selection;
    const origRange = vscodeApi.Range;
    const origPos = vscodeApi.Position;

    let docText = fs.readFileSync(modulePath, 'utf8');
    let lastInserted = '';
    const mockDoc = {
      getText: () => docText,
      get lineCount() { return docText.split(/\r?\n/).length; },
      lineAt: (idx: number) => {
        const line = docText.split(/\r?\n/)[idx] ?? '';
        return { range: { end: { line: idx, character: line.length } } };
      },
    };
    class MockEdit {
      insert(_uri: unknown, _pos: unknown, text: string): void { lastInserted = text; }
    }
    class MockPos { constructor(readonly line: number, readonly character: number) {} }
    class MockRange { constructor(readonly start: unknown, readonly end: unknown) {} }
    class MockSel { constructor(readonly anchor: unknown, readonly active: unknown) {} }

    vscodeApi.workspace.openTextDocument = async () => mockDoc;
    vscodeApi.workspace.applyEdit = async () => { docText += lastInserted; return true; };
    vscodeApi.window.showTextDocument = async () => ({ selection: undefined, revealRange: () => undefined });
    Reflect.set(vscodeApi, 'WorkspaceEdit', MockEdit);
    Reflect.set(vscodeApi, 'Position', MockPos);
    Reflect.set(vscodeApi, 'Range', MockRange);
    Reflect.set(vscodeApi, 'Selection', MockSel);

    try {
      const openedExisting = await openOrCreateHttpServiceHandler(modulePath, 'ПервыйМетод', false);
      assert.deepStrictEqual(openedExisting, { opened: true, created: false });
      const missNoCreate = await openOrCreateHttpServiceHandler(modulePath, 'НовыйМетод', false);
      assert.strictEqual(missNoCreate.opened, false);
      const created = await openOrCreateHttpServiceHandler(modulePath, 'НовыйМетод', true);
      assert.deepStrictEqual(created, { opened: true, created: true });
      assert.ok(lastInserted.includes('Функция НовыйМетод(Запрос)'));
    } finally {
      vscodeApi.workspace.openTextDocument = origOpenDoc;
      vscodeApi.workspace.applyEdit = origApply;
      vscodeApi.window.showTextDocument = origShowDoc;
      Reflect.set(vscodeApi, 'WorkspaceEdit', origEdit);
      Reflect.set(vscodeApi, 'Position', origPos);
      Reflect.set(vscodeApi, 'Range', origRange);
      Reflect.set(vscodeApi, 'Selection', origSel);
    }
  });

  test('HttpServiceEditorProvider renders strict CSP HTML, saves via CAS mutationEngine, rejects readonly/stale saves, and handles actions', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const xmlPath = path.join(dir, 'HTTPServices', 'Api.xml');
    const modPath = path.join(dir, 'HTTPServices', 'Api', 'Ext', 'Module.bsl');
    fs.mkdirSync(path.dirname(modPath), { recursive: true });
    fs.writeFileSync(xmlPath, RICH_DESIGNER_XML, 'utf8');
    fs.writeFileSync(modPath, 'Функция ItemsGet(Запрос)\n\tВозврат Новый HTTPСервисОтвет(200);\nКонецФункции\n', 'utf8');

    const vscodeApi = require('vscode') as {
      window: { createWebviewPanel: unknown };
      commands: { executeCommand: unknown };
      env: { clipboard?: { writeText: (t: string) => Promise<void> } };
    };
    const origCreate = vscodeApi.window.createWebviewPanel;
    const origExec = vscodeApi.commands.executeCommand;
    const origClipboard = vscodeApi.env.clipboard;

    let receiveHandler: ((msg: unknown) => void) | undefined;
    let html = '';
    const posted: Array<Record<string, unknown>> = [];
    const copied: string[] = [];
    const executed: string[] = [];

    vscodeApi.window.createWebviewPanel = () => ({
      title: '',
      reveal: () => undefined,
      webview: {
        cspSource: 'vscode-webview://test',
        get html() { return html; },
        set html(v: string) { html = v; },
        postMessage: async (msg: unknown) => { posted.push(msg as Record<string, unknown>); return true; },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          receiveHandler = cb;
          return { dispose: () => undefined };
        },
      },
      onDidDispose: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
    });
    vscodeApi.commands.executeCommand = async (cmd: string) => { executed.push(cmd); return undefined; };
    vscodeApi.env.clipboard = { writeText: async (text: string) => { copied.push(text); } };

    let nextRevision = hashContent(RICH_DESIGNER_XML);
    const savedOutputs: string[] = [];
    let forceConflict = false;
    setConfigurationMutationEngine({
      transformFile: async (_targetPath: string, _meta: unknown, mutator: (fileState: { exists: boolean; content: string }) => Promise<{ content: string; result: unknown }>) => {
        if (forceConflict) {
          return { status: 'conflict', code: 'STALE_TARGET_REVISION', message: 'stale' };
        }
        const { content, result } = await mutator({ exists: true, content: RICH_DESIGNER_XML });
        savedOutputs.push(content);
        nextRevision = hashContent(content);
        return { status: 'committed', newRevision: nextRevision, result };
      },
    } as never);

    const extCtx = {
      extensionPath: REPO_ROOT,
      extensionUri: vscode.Uri.file(REPO_ROOT),
      subscriptions: [],
    } as unknown as vscode.ExtensionContext;

    const provider = new HttpServiceEditorProvider(extCtx);
    const node: TreeNode = {
      id: 'HTTPServices.Api',
      name: 'Api',
      type: MetadataType.HTTPService,
      filePath: xmlPath,
      properties: {},
      children: [],
    };

    try {
      await provider.show(node, 'Items');
      const scriptSrc = /script-src\s+([^;"]+)/i.exec(html)?.[1] ?? '';
      assert.ok(scriptSrc.includes("'nonce-"), 'script-src must use nonce CSP');
      assert.ok(!scriptSrc.includes('unsafe-inline'), 'script-src must forbid unsafe-inline');
      assert.ok(html.includes('window.__httpServiceData'));
      assert.ok(receiveHandler);

      // Copy routes, open XML/module, refresh handlers
      receiveHandler({ type: 'copyRoutes' });
      receiveHandler({ type: 'openXml' });
      receiveHandler({ type: 'openModule' });
      receiveHandler({ type: 'refreshHandlers' });
      receiveHandler({ type: 'invalidMessage' });
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(copied.length, 1);
      assert.ok(copied[0].includes('/hs/api/v1/items/{id}'));
      assert.ok(executed.includes('vscode.open'));
      assert.ok(posted.some((m) => m.type === 'handlersUpdated'));

      // Stale generation / wrong path ignored
      const currentModel = parseHttpServiceXml(RICH_DESIGNER_XML, xmlPath);
      receiveHandler({ type: 'save', model: currentModel, filePath: 'C:/other/Api.xml', generation: provider.sessionGeneration });
      receiveHandler({ type: 'save', model: currentModel, filePath: xmlPath, generation: provider.sessionGeneration + 99 });
      await new Promise((r) => setImmediate(r));
      assert.strictEqual((savedOutputs as string[]).length, 0);

      // Valid save commits via mutationEngine
      receiveHandler({
        type: 'save',
        model: { ...currentModel, rootURL: 'api/v9' },
        filePath: xmlPath,
        generation: provider.sessionGeneration,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(savedOutputs.length, 1);
      assert.ok(savedOutputs[0].includes('<RootURL>api/v9</RootURL>'));
      assert.ok(posted.some((m) => m.type === 'saveSuccess'));

      // Conflict surfaces saveError cleanly
      forceConflict = true;
      receiveHandler({
        type: 'save',
        model: { ...currentModel, rootURL: 'api/conflict' },
        filePath: xmlPath,
        generation: provider.sessionGeneration,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(posted.some((m) => m.type === 'saveError'));

      // Validation error blocks save
      forceConflict = false;
      receiveHandler({
        type: 'save',
        model: { ...currentModel, rootURL: '' },
        filePath: xmlPath,
        generation: provider.sessionGeneration,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(posted.filter((m) => m.type === 'saveError').length >= 2);

      // EDT readonly file refuses save
      const mdoPath = path.join(dir, 'src', 'HTTPServices', 'EdtApi', 'EdtApi.mdo');
      fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
      fs.writeFileSync(mdoPath, EDT_XMI_MDO, 'utf8');
      await provider.show({ ...node, name: 'EdtApi', filePath: mdoPath });
      receiveHandler({
        type: 'save',
        model: parseHttpServiceXml(EDT_XMI_MDO, mdoPath),
        filePath: mdoPath,
        generation: provider.sessionGeneration,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(posted.some((m) => m.type === 'saveError' && String(m.message ?? '').includes('чтени')));
    } finally {
      provider.dispose();
      vscodeApi.window.createWebviewPanel = origCreate;
      vscodeApi.commands.executeCommand = origExec;
      vscodeApi.env.clipboard = origClipboard;
    }
  });
});
