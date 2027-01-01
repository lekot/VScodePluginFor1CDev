import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  parseIntegrationServiceXml,
  serializeIntegrationServiceDesignerXml,
} from '../../src/integrationServiceEditor/integrationServiceXmlCodec';
import {
  formatIntegrationServiceSummary,
  validateIntegrationServiceModel,
} from '../../src/integrationServiceEditor/integrationServiceValidator';
import {
  buildIntegrationReceiveHandlerStub,
  inspectIntegrationServiceHandlers,
  openOrCreateIntegrationServiceHandler,
  resolveIntegrationServiceModulePath,
} from '../../src/integrationServiceEditor/integrationServiceModuleLink';
import { IntegrationServiceEditorProvider } from '../../src/integrationServiceEditor/integrationServiceEditorProvider';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const RICH_IS_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">\r
\t<IntegrationService uuid="11111111-1111-4111-8111-111111111111">\r
\t\t<InternalInfo>\r
\t\t\t<xr:GeneratedType name="IntegrationServiceManager.Bus" category="Manager">\r
\t\t\t\t<xr:TypeId>aaaa1111-1111-4111-8111-111111111111</xr:TypeId>\r
\t\t\t\t<xr:ValueId>bbbb1111-1111-4111-8111-111111111111</xr:ValueId>\r
\t\t\t</xr:GeneratedType>\r
\t\t</InternalInfo>\r
\t\t<Properties>\r
\t\t\t<Name>Bus</Name>\r
\t\t\t<Synonym>\r
\t\t\t\t<v8:item><v8:lang>ru</v8:lang><v8:content>Шина</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>en</v8:lang><v8:content>Bus</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>uk</v8:lang><v8:content>Шина UK</v8:content></v8:item>\r
\t\t\t</Synonym>\r
\t\t\t<Comment>Old &amp; note</Comment>\r
\t\t\t<ExternalIntegrationServiceAddress>https://bus.example.org/app</ExternalIntegrationServiceAddress>\r
\t\t\t<UnknownBusProp>KeepBus</UnknownBusProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<SomeFutureChild name="KeepChild"/>\r
\t\t\t<IntegrationServiceChannel uuid="22222222-2222-4222-8222-222222222222">\r
\t\t\t\t<InternalInfo>\r
\t\t\t\t\t<xr:GeneratedType name="IntegrationServiceChannelManager.Bus.Inbound" category="Manager">\r
\t\t\t\t\t\t<xr:TypeId>cccc1111-1111-4111-8111-111111111111</xr:TypeId>\r
\t\t\t\t\t\t<xr:ValueId>dddd1111-1111-4111-8111-111111111111</xr:ValueId>\r
\t\t\t\t\t</xr:GeneratedType>\r
\t\t\t\t</InternalInfo>\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Inbound</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<ExternalIntegrationServiceChannelName>Main::Orders.In</ExternalIntegrationServiceChannelName>\r
\t\t\t\t\t<MessageDirection>Receive</MessageDirection>\r
\t\t\t\t\t<ReceiveMessageProcessing>HandleOrder</ReceiveMessageProcessing>\r
\t\t\t\t\t<Transactioned>true</Transactioned>\r
\t\t\t\t\t<UnknownChProp>KeepCh</UnknownChProp>\r
\t\t\t\t</Properties>\r
\t\t\t</IntegrationServiceChannel>\r
\t\t</ChildObjects>\r
\t</IntegrationService>\r
</MetaDataObject>`;

const EDT_XMI_IS_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:IntegrationService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="33333333-3333-4333-8333-333333333333">
  <name>EdtBus</name>
  <synonym><key>ru</key><value>EDT Шина</value></synonym>
  <externalIntegrationServiceAddress>https://edt-bus.example.org</externalIntegrationServiceAddress>
  <integrationServiceChannels uuid="44444444-4444-4444-8444-444444444444">
    <name>OutCh</name>
    <externalIntegrationServiceChannelName>Main::Out</externalIntegrationServiceChannelName>
    <messageDirection>Send</messageDirection>
    <transactioned>false</transactioned>
  </integrationServiceChannels>
</mdclass:IntegrationService>`;

const EDT_INLINE_IS_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<IntegrationService uuid="55555555-5555-4555-8555-555555555555">
  <Properties>
    <Name>InlineBus</Name>
    <ExternalIntegrationServiceAddress>https://inline.example.org</ExternalIntegrationServiceAddress>
  </Properties>
  <ChildObjects/>
</IntegrationService>`;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), '1cv-is-editor-'));
}

suite('IntegrationService specialized editor (Issue #31)', () => {
  const tempDirs: string[] = [];
  let prevEngine: ConfigurationMutationEngine;

  setup(() => {
    prevEngine = getConfigurationMutationEngine();
    setConfigurationMutationEngine(new ConfigurationMutationEngine());
  });

  teardown(() => {
    setConfigurationMutationEngine(prevEngine);
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  test('round-trips Designer XML losslessly and generates GeneratedType UUIDs for new channels', () => {
    const repoFixture = path.resolve('test/fixtures/metadata-properties/IntegrationService.xml');
    if (fs.existsSync(repoFixture)) {
      const raw = fs.readFileSync(repoFixture, 'utf8');
      const parsed = parseIntegrationServiceXml(raw, repoFixture);
      assert.strictEqual(parsed.name, 'Service');
      const out = serializeIntegrationServiceDesignerXml(parsed, raw);
      assert.ok(out.includes('IntegrationServiceChannelManager.Service.Inbound'));
    }

    const rich = parseIntegrationServiceXml(RICH_IS_XML, 'C:/cfg/IntegrationServices/Bus.xml');
    assert.strictEqual(rich.mode, 'editable');
    assert.deepStrictEqual(rich.synonyms.map((s) => s.lang), ['ru', 'en', 'uk']);
    assert.strictEqual(rich.channels[0].externalChannelName, 'Main::Orders.In');

    const mutated = {
      ...rich,
      comment: 'Updated & <ok>',
      channels: [
        {
          id: '',
          name: 'Outbound',
          synonyms: [{ lang: 'ru', content: 'Исходящий' }],
          comment: '',
          externalChannelName: 'Main::Orders.Out',
          messageDirection: 'Send' as const,
          receiveMessageProcessing: '',
          transactioned: true,
        },
        {
          ...rich.channels[0],
          name: 'InboundRenamed',
        },
      ],
    };

    const out = serializeIntegrationServiceDesignerXml(mutated, RICH_IS_XML);
    assert.strictEqual(out.charCodeAt(0), 0xfeff);
    assert.ok(out.includes('\r\n'));
    assert.ok(out.includes('<UnknownBusProp>KeepBus</UnknownBusProp>'));
    assert.ok(out.includes('<UnknownChProp>KeepCh</UnknownChProp>'));
    assert.ok(out.includes('<SomeFutureChild'));
    assert.ok(out.includes('<v8:lang>uk</v8:lang>'));
    assert.ok(out.includes('IntegrationServiceChannelManager.Bus.Outbound'));
    assert.ok(out.includes('IntegrationServiceChannelManager.Bus.InboundRenamed'));
    assert.ok(out.includes('cccc1111-1111-4111-8111-111111111111'), 'existing TypeId preserved');
    assert.ok(out.indexOf('<Name>Outbound</Name>') < out.indexOf('<Name>InboundRenamed</Name>'));

    const reparsed = parseIntegrationServiceXml(out, 'C:/cfg/IntegrationServices/Bus.xml');
    assert.match(reparsed.channels[0].id, /^[0-9a-f-]{36}$/i);
    assert.strictEqual(reparsed.channels[1].id, '22222222-2222-4222-8222-222222222222');
  });

  test('parses EDT .mdo (XMI and inline) as readonly and rejects malformed XML', () => {
    const xmi = parseIntegrationServiceXml(EDT_XMI_IS_MDO, 'C:/edt/src/IntegrationServices/EdtBus/EdtBus.mdo');
    assert.strictEqual(xmi.mode, 'readonly');
    assert.strictEqual(xmi.name, 'EdtBus');
    assert.strictEqual(xmi.channels[0].messageDirection, 'Send');

    const inline = parseIntegrationServiceXml(EDT_INLINE_IS_MDO, 'C:/edt/src/IntegrationServices/InlineBus/IntegrationService.mdo');
    assert.strictEqual(inline.mode, 'readonly');
    assert.strictEqual(inline.name, 'InlineBus');

    assert.throws(() => parseIntegrationServiceXml('<Catalog/>'));
    assert.throws(() => parseIntegrationServiceXml('<MetaDataObject><Catalog/></MetaDataObject>'));
    assert.throws(() => parseIntegrationServiceXml('<broken'));
  });

  test('validates address, duplicates, direction, SEND_CHANNEL_WITH_HANDLER limit, and builds summary', () => {
    const bad = {
      mode: 'editable' as const,
      format: 'designer' as const,
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Bus',
      synonyms: [],
      comment: '',
      externalIntegrationServiceAddress: 'ftp://bus.local',
      channels: [
        {
          id: 'c1', name: 'InA', synonyms: [], comment: '',
          externalChannelName: 'Main::Same', messageDirection: 'Receive' as const,
          receiveMessageProcessing: 'MissingHandler', transactioned: false,
        },
        {
          id: 'c2', name: 'ina', synonyms: [], comment: '',
          externalChannelName: 'Main::Same', messageDirection: 'Receive' as const,
          receiveMessageProcessing: '', transactioned: false,
        },
        {
          id: 'c3', name: 'OutBad', synonyms: [], comment: '',
          externalChannelName: '', messageDirection: 'Send' as const,
          receiveMessageProcessing: 'ForbiddenHandler', transactioned: true,
        },
        {
          id: 'c4', name: '123Bad', synonyms: [], comment: '',
          externalChannelName: 'x', messageDirection: 'Invalid' as never,
          receiveMessageProcessing: '999Bad', transactioned: false,
        },
      ],
    };
    const codes = validateIntegrationServiceModel(bad, new Set(['other'])).map((d) => `${d.severity}:${d.code}`);
    assert.ok(codes.includes('warning:NON_HTTP_SERVICE_ADDRESS'));
    assert.ok(codes.includes('error:DUPLICATE_CHANNEL_NAME'));
    assert.ok(codes.includes('warning:DUPLICATE_EXTERNAL_CHANNEL_NAME'));
    assert.ok(codes.includes('warning:MISSING_BSL_HANDLER'));
    assert.ok(codes.includes('warning:EMPTY_RECEIVE_HANDLER'));
    assert.ok(codes.includes('warning:EMPTY_EXTERNAL_CHANNEL_NAME'));
    assert.ok(codes.includes('error:SEND_CHANNEL_WITH_HANDLER'));
    assert.ok(codes.includes('error:INVALID_CHANNEL_NAME'));
    assert.ok(codes.includes('error:INVALID_MESSAGE_DIRECTION'));
    assert.ok(codes.includes('error:INVALID_RECEIVE_HANDLER_NAME'));

    const wsErr = validateIntegrationServiceModel({ ...bad, externalIntegrationServiceAddress: 'https://bad url', channels: [] });
    assert.ok(wsErr.some((d) => d.code === 'INVALID_SERVICE_ADDRESS_WHITESPACE'));

    const summary = formatIntegrationServiceSummary(parseIntegrationServiceXml(RICH_IS_XML));
    assert.ok(summary.includes('Inbound'));
    assert.ok(summary.includes('Main::Orders.In'));
  });

  test('resolves Module.bsl, inspects handlers, builds (Сообщение, Отказ) stub, and inserts via WorkspaceEdit', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const isXml = path.join(dir, 'IntegrationServices', 'Bus.xml');
    const modPath = resolveIntegrationServiceModulePath(isXml, 'Bus');
    assert.strictEqual(modPath, path.join(dir, 'IntegrationServices', 'Bus', 'Ext', 'Module.bsl'));
    assert.strictEqual(
      resolveIntegrationServiceModulePath(path.join(dir, 'src', 'IntegrationServices', 'Bus', 'Bus.mdo'), 'Bus'),
      path.join(dir, 'src', 'IntegrationServices', 'Bus', 'Module.bsl'),
    );

    fs.mkdirSync(path.dirname(modPath), { recursive: true });
    let docText = 'Процедура HandleOrder(Сообщение, Отказ)\r\nКонецПроцедуры\r\n';
    fs.writeFileSync(modPath, docText, 'utf8');
    assert.strictEqual(inspectIntegrationServiceHandlers(modPath).get('handleorder')?.lineNo, 1);
    assert.ok(buildIntegrationReceiveHandlerStub('OnMsg', '\n').startsWith('Процедура OnMsg(Сообщение, Отказ)\n'));

    const vscodeApi = require('vscode') as {
      WorkspaceEdit: unknown;
      workspace: { openTextDocument: unknown; applyEdit: unknown };
      window: { showTextDocument: unknown };
    };
    const origOpen = vscodeApi.workspace.openTextDocument;
    const origApply = vscodeApi.workspace.applyEdit;
    const origShow = vscodeApi.window.showTextDocument;
    const origEdit = vscodeApi.WorkspaceEdit;
    let inserted = '';
    class MockEdit {
      insert(_u: unknown, _p: unknown, text: string): void { inserted += text; }
    }
    Reflect.set(vscodeApi, 'WorkspaceEdit', MockEdit);
    vscodeApi.workspace.openTextDocument = async () => ({
      getText: () => docText,
      lineCount: 2,
      lineAt: (n: number) => ({ range: { end: new vscode.Position(n, 0) } }),
    });
    vscodeApi.workspace.applyEdit = async () => { docText += inserted; return true; };
    vscodeApi.window.showTextDocument = async () => ({ selection: undefined, revealRange: () => undefined });
    try {
      const created = await openOrCreateIntegrationServiceHandler(modPath, 'OnNewMsg', true);
      assert.strictEqual(created.opened, true);
      assert.strictEqual(created.created, true);
      assert.ok(inserted.includes('Процедура OnNewMsg(Сообщение, Отказ)'));
    } finally {
      Reflect.set(vscodeApi, 'WorkspaceEdit', origEdit);
      vscodeApi.workspace.openTextDocument = origOpen;
      vscodeApi.workspace.applyEdit = origApply;
      vscodeApi.window.showTextDocument = origShow;
    }
  });

  test('IntegrationServiceEditorProvider renders strict CSP HTML, saves via CAS, and rejects stale/readonly/platform-invalid saves', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const isPath = path.join(dir, 'IntegrationServices', 'Bus.xml');
    fs.mkdirSync(path.dirname(isPath), { recursive: true });
    fs.writeFileSync(isPath, RICH_IS_XML, 'utf8');

    const posted: Array<Record<string, unknown>> = [];
    const saveWaiters: Array<(m: Record<string, unknown>) => void> = [];
    const waitForNextSave = (): Promise<Record<string, unknown>> =>
      new Promise((resolve) => { saveWaiters.push(resolve); });
    let receiveHandler: ((msg: unknown) => void) | undefined;
    const fakePanel = {
      title: '',
      reveal: () => undefined,
      dispose: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: {
        html: '',
        cspSource: 'vscode-webview://test',
        asWebviewUri: (u: vscode.Uri) => u,
        postMessage: async (m: Record<string, unknown>) => {
          posted.push(m);
          if (m?.type === 'saveResult' && saveWaiters.length > 0) {
            const resolve = saveWaiters.shift()!;
            setImmediate(() => resolve(m));
          }
          return true;
        },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => { receiveHandler = cb; return { dispose: () => undefined }; },
      },
    };
    const origCreate = vscode.window.createWebviewPanel;
    const origExec = vscode.commands.executeCommand;
    const vscodeEnv = (vscode as unknown as { env: { clipboard?: { writeText: (t: string) => Promise<void> } } }).env;
    const origClipboard = vscodeEnv.clipboard;
    let copied = '';
    const executed: string[] = [];
    (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = () => fakePanel;
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (cmd: string) => { executed.push(cmd); };
    vscodeEnv.clipboard = { writeText: async (t: string) => { copied = t; } };

    const provider = new IntegrationServiceEditorProvider(createFakeExtensionContext());
    try {
      await provider.show({ name: 'Bus', type: MetadataType.IntegrationService, filePath: isPath } as TreeNode, 'Inbound');
      assert.ok(fakePanel.webview.html.includes('Content-Security-Policy'));
      assert.ok(!fakePanel.webview.html.includes('__INTEGRATION_SERVICE_DATA_PLACEHOLDER__'));

      const parsed = parseIntegrationServiceXml(RICH_IS_XML, isPath);
      receiveHandler?.({ type: 'save', model: parsed, filePath: 'C:/other/Bus.xml' });
      receiveHandler?.({ type: 'save', model: parsed, generation: provider.sessionGeneration + 99 });
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(posted.length, 0);

      // Platform limit rejects Send with ReceiveMessageProcessing
      const invalidSave = waitForNextSave();
      receiveHandler?.({
        type: 'save',
        model: {
          ...parsed,
          channels: [{ ...parsed.channels[0], messageDirection: 'Send', receiveMessageProcessing: 'BadHandler' }],
        },
      });
      assert.strictEqual((await invalidSave)?.ok, false);

      // Valid save succeeds
      const updated = { ...parsed, comment: 'Saved Bus' };
      const validSave = waitForNextSave();
      receiveHandler?.({ type: 'save', model: updated, filePath: isPath, generation: provider.sessionGeneration });
      assert.strictEqual((await validSave)?.ok, true);
      assert.ok(fs.readFileSync(isPath, 'utf8').includes('<Comment>Saved Bus</Comment>'));

      // External modification triggers CAS conflict
      fs.writeFileSync(isPath, RICH_IS_XML.replace('Old &amp; note', 'External'), 'utf8');
      const conflictSave = waitForNextSave();
      receiveHandler?.({ type: 'save', model: { ...updated, comment: 'Conflict' } });
      assert.strictEqual((await conflictSave)?.ok, false);

      // Auxiliary messages
      receiveHandler?.({ type: 'copyContract', model: updated });
      receiveHandler?.({ type: 'openXml' });
      receiveHandler?.({ type: 'openModule' });
      receiveHandler?.({ type: 'refreshHandlers' });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(copied.includes('Сервис интеграции: Bus'));
      assert.ok(executed.includes('vscode.open'));
    } finally {
      provider.dispose();
      (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = origCreate;
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = origExec;
      vscodeEnv.clipboard = origClipboard;
    }
  });
});
