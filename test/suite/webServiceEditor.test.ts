import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  parseWebServiceXml,
  serializeWebServiceDesignerXml,
} from '../../src/webServiceEditor/webServiceXmlCodec';
import {
  buildSoapEndpointPreview,
  formatWebServiceSummary,
  validateWebServiceModel,
} from '../../src/webServiceEditor/webServiceValidator';
import {
  buildWebServiceHandlerStub,
  inspectWebServiceHandlers,
  openOrCreateWebServiceHandler,
  resolveWebServiceModulePath,
  resolveWsReferenceWsdlPath,
} from '../../src/webServiceEditor/webServiceModuleLink';
import { WebServiceEditorProvider } from '../../src/webServiceEditor/webServiceEditorProvider';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../../src/services/configurationSession/atomicFileStorage';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const RICH_WS_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">\r
\t<WebService uuid="11111111-1111-4111-8111-111111111111">\r
\t\t<InternalInfo>\r
\t\t\t<xr:GeneratedType name="WebServiceManager.Api" category="Manager">\r
\t\t\t\t<xr:TypeId>aaaa1111-1111-4111-8111-111111111111</xr:TypeId>\r
\t\t\t\t<xr:ValueId>bbbb1111-1111-4111-8111-111111111111</xr:ValueId>\r
\t\t\t</xr:GeneratedType>\r
\t\t</InternalInfo>\r
\t\t<Properties>\r
\t\t\t<Name>Api</Name>\r
\t\t\t<Synonym>\r
\t\t\t\t<v8:item><v8:lang>ru</v8:lang><v8:content>АПИ</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>en</v8:lang><v8:content>API</v8:content></v8:item>\r
\t\t\t\t<v8:item><v8:lang>uk</v8:lang><v8:content>АПІ</v8:content></v8:item>\r
\t\t\t</Synonym>\r
\t\t\t<Comment>Line &amp; &lt;note&gt;</Comment>\r
\t\t\t<Namespace>http://example.org/api</Namespace>\r
\t\t\t<XDTOPackages>\r
\t\t\t\t<xr:Item>\r
\t\t\t\t\t<xr:Presentation/>\r
\t\t\t\t\t<xr:CheckState>0</xr:CheckState>\r
\t\t\t\t\t<xr:Value xsi:type="xr:MDObjectRef">XDTOPackage.Orders</xr:Value>\r
\t\t\t\t</xr:Item>\r
\t\t\t\t<xr:Item>\r
\t\t\t\t\t<xr:Presentation/>\r
\t\t\t\t\t<xr:CheckState>0</xr:CheckState>\r
\t\t\t\t\t<xr:Value xsi:type="xs:string">http://v8.1c.ru/8.1/data/core</xr:Value>\r
\t\t\t\t</xr:Item>\r
\t\t\t</XDTOPackages>\r
\t\t\t<DescriptorFileName>api.1cws</DescriptorFileName>\r
\t\t\t<ReuseSessions>AutoUse</ReuseSessions>\r
\t\t\t<SessionMaxAge>45</SessionMaxAge>\r
\t\t\t<UnknownCustomProp>KeepMe</UnknownCustomProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<SomeFutureChild name="KeepChild"/>\r
\t\t\t<Operation uuid="22222222-2222-4222-8222-222222222222">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>GetOrder</Name>\r
\t\t\t\t\t<Synonym>\r
\t\t\t\t\t\t<v8:item><v8:lang>ru</v8:lang><v8:content>Получить заказ</v8:content></v8:item>\r
\t\t\t\t\t</Synonym>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<XDTOReturningValueType xmlns:d6p1="http://example.org/orders">d6p1:OrderDTO</XDTOReturningValueType>\r
\t\t\t\t\t<Nillable>true</Nillable>\r
\t\t\t\t\t<Transactioned>false</Transactioned>\r
\t\t\t\t\t<ProcedureName>GetOrder</ProcedureName>\r
\t\t\t\t\t<DataLockControlMode>Managed</DataLockControlMode>\r
\t\t\t\t\t<UnknownOpProp>KeepOp</UnknownOpProp>\r
\t\t\t\t</Properties>\r
\t\t\t\t<ChildObjects>\r
\t\t\t\t\t<Parameter uuid="33333333-3333-4333-8333-333333333333">\r
\t\t\t\t\t\t<Properties>\r
\t\t\t\t\t\t\t<Name>OrderId</Name>\r
\t\t\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t\t\t<Comment/>\r
\t\t\t\t\t\t\t<XDTOValueType xmlns:d8p1="http://example.org/ids">d8p1:StringID</XDTOValueType>\r
\t\t\t\t\t\t\t<Nillable>false</Nillable>\r
\t\t\t\t\t\t\t<TransferDirection>In</TransferDirection>\r
\t\t\t\t\t\t\t<UnknownParamProp>KeepParam</UnknownParamProp>\r
\t\t\t\t\t\t</Properties>\r
\t\t\t\t\t</Parameter>\r
\t\t\t\t</ChildObjects>\r
\t\t\t</Operation>\r
\t\t</ChildObjects>\r
\t</WebService>\r
</MetaDataObject>`;

const EDT_XMI_WS_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:WebService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="44444444-4444-4444-8444-444444444444">
  <name>EdtSoap</name>
  <synonym><key>ru</key><value>EDT SOAP</value></synonym>
  <namespace>http://example.org/edt</namespace>
  <descriptorFileName>edt.1cws</descriptorFileName>
  <reuseSessions>DontUse</reuseSessions>
  <sessionMaxAge>15</sessionMaxAge>
  <xdtoPackages>XDTOPackage.Common</xdtoPackages>
  <xdtoPackages>http://v8.1c.ru/8.1/data/core</xdtoPackages>
  <operations uuid="55555555-5555-4555-8555-555555555555">
    <name>Ping</name>
    <xdtoReturningValueType>xs:string</xdtoReturningValueType>
    <procedureName>Ping</procedureName>
    <dataLockControlMode>Automatic</dataLockControlMode>
    <parameters uuid="66666666-6666-4666-8666-666666666666">
      <name>Echo</name>
      <xdtoValueType>xs:string</xdtoValueType>
      <transferDirection>InOut</transferDirection>
    </parameters>
  </operations>
</mdclass:WebService>`;

const EDT_INLINE_WS_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<WebService uuid="77777777-7777-4777-8777-777777777777">
  <Properties>
    <Name>InlineSoap</Name>
    <Namespace>http://example.org/inline</Namespace>
    <DescriptorFileName>inline.1cws</DescriptorFileName>
  </Properties>
  <ChildObjects/>
</WebService>`;

const WSREF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
  <WSReference uuid="88888888-8888-4888-8888-888888888888">
    <Properties>
      <Name>ExternalSoap</Name>
      <Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Внешний SOAP</v8:content></v8:item></Synonym>
      <Comment>Ref</Comment>
      <LocationURL>https://example.org/soap?wsdl</LocationURL>
    </Properties>
  </WSReference>
</MetaDataObject>`;

const WSDL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://schemas.xmlsoap.org/wsdl/"
  xmlns:soapbind="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:soap12bind="http://schemas.xmlsoap.org/wsdl/soap12/"
  xmlns:tns="http://example.org/ext"
  targetNamespace="http://example.org/ext">
  <portType name="ExternalPortType">
    <operation name="CheckStatus">
      <input name="CheckStatus" message="tns:CheckStatusRequest"/>
      <output name="CheckStatusResponse" message="tns:CheckStatusResponse"/>
      <fault name="AuthFault" message="tns:AuthFault"/>
    </operation>
  </portType>
  <service name="ExternalService">
    <port name="SoapPort" binding="tns:SoapBinding">
      <soapbind:address location="https://example.org/soap"/>
    </port>
    <port name="Soap12Port" binding="tns:Soap12Binding">
      <soap12bind:address location="https://example.org/soap12"/>
    </port>
  </service>
</definitions>`;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), '1cv-ws-editor-'));
}

suite('WebService & WSReference specialized editor (Issue #31)', () => {
  const tempDirs: string[] = [];
  let prevEngine: ConfigurationMutationEngine;

  setup(() => {
    prevEngine = getConfigurationMutationEngine();
    setConfigurationMutationEngine(new ConfigurationMutationEngine());
  });

  teardown(() => {
    setConfigurationMutationEngine(prevEngine);
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('round-trips Designer XML losslessly preserving BOM, CRLF, InternalInfo, unknown props, languages, and inline xmlns', () => {
    const repoFixture = path.resolve('test/fixtures/metadata-properties/WebService.xml');
    if (fs.existsSync(repoFixture)) {
      const raw = fs.readFileSync(repoFixture, 'utf8');
      const parsed = parseWebServiceXml(raw, repoFixture);
      assert.strictEqual(parsed.kind, 'webService');
      assert.strictEqual(parsed.name, 'PublicApi');
      const out = serializeWebServiceDesignerXml(parsed, raw);
      assert.ok(out.includes('FirstOperation'));
    }

    const rich = parseWebServiceXml(RICH_WS_XML, 'C:/cfg/WebServices/Api.xml');
    assert.strictEqual(rich.kind, 'webService');
    assert.strictEqual(rich.mode, 'editable');
    assert.strictEqual(rich.comment, 'Line & <note>');
    assert.deepStrictEqual(rich.synonyms.map((s) => s.lang), ['ru', 'en', 'uk']);
    assert.strictEqual(rich.xdtoPackages.length, 2);
    assert.strictEqual(rich.xdtoPackages[0].kind, 'mdObjectRef');
    assert.strictEqual(rich.xdtoPackages[1].kind, 'uri');
    assert.strictEqual(rich.operations[0].returnType.xmlnsPrefix, 'd6p1');
    assert.strictEqual(rich.operations[0].returnType.xmlnsUri, 'http://example.org/orders');
    assert.strictEqual(rich.operations[0].parameters[0].valueType.xmlnsPrefix, 'd8p1');

    const mutated = {
      ...rich,
      comment: 'A & B <C>',
      descriptorFileName: 'api_v2.1cws',
      operations: [
        {
          id: '',
          name: 'CreateOrder',
          synonyms: [{ lang: 'ru', content: 'Создать заказ' }],
          comment: '',
          returnType: { typeName: '' },
          nillable: false,
          transactioned: true,
          procedureName: 'CreateOrder',
          dataLockControlMode: 'Automatic' as const,
          parameters: [
            {
              id: '',
              name: 'Payload',
              synonyms: [],
              comment: '',
              valueType: { typeName: 'xs:string' },
              nillable: false,
              transferDirection: 'InOut' as const,
            },
          ],
        },
        ...rich.operations,
      ],
    };

    const output = serializeWebServiceDesignerXml(mutated, RICH_WS_XML);
    assert.strictEqual(output.charCodeAt(0), 0xfeff, 'BOM must be preserved');
    assert.ok(output.includes('\r\n'), 'CRLF must be preserved');
    assert.ok(output.includes('<InternalInfo>'));
    assert.ok(output.includes('<UnknownCustomProp>KeepMe</UnknownCustomProp>'));
    assert.ok(output.includes('<UnknownOpProp>KeepOp</UnknownOpProp>'));
    assert.ok(output.includes('<UnknownParamProp>KeepParam</UnknownParamProp>'));
    assert.ok(output.includes('<SomeFutureChild'));
    assert.ok(output.includes('<v8:lang>uk</v8:lang>'));
    assert.ok(output.includes('xmlns:d6p1="http://example.org/orders"'));
    assert.ok(output.includes('xmlns:d8p1="http://example.org/ids"'));
    assert.ok(output.includes('A &amp; B &lt;C&gt;'));
    assert.ok(output.indexOf('<Name>CreateOrder</Name>') < output.indexOf('<Name>GetOrder</Name>'));

    const reparsed = parseWebServiceXml(output, 'C:/cfg/WebServices/Api.xml');
    assert.strictEqual(reparsed.kind, 'webService');
    assert.strictEqual(reparsed.descriptorFileName, 'api_v2.1cws');
    assert.match(reparsed.operations[0].id, /^[0-9a-f-]{36}$/i);
    assert.strictEqual(reparsed.operations[0].parameters[0].transferDirection, 'InOut');
    assert.strictEqual(reparsed.operations[1].id, '22222222-2222-4222-8222-222222222222');
    assert.strictEqual(reparsed.operations[1].returnType.typeName, 'd6p1:OrderDTO');
  });

  test('parses EDT .mdo (XMI/inline) and WSReference + WSDL as readonly and rejects invalid XML', () => {
    const xmi = parseWebServiceXml(EDT_XMI_WS_MDO, 'C:/edt/src/WebServices/EdtSoap/EdtSoap.mdo');
    assert.strictEqual(xmi.kind, 'webService');
    assert.strictEqual(xmi.mode, 'readonly');
    assert.strictEqual(xmi.name, 'EdtSoap');
    assert.strictEqual(xmi.xdtoPackages.length, 2);
    assert.strictEqual(xmi.operations[0].parameters[0].transferDirection, 'InOut');

    const inline = parseWebServiceXml(EDT_INLINE_WS_MDO, 'C:/edt/src/WebServices/InlineSoap/WebService.mdo');
    assert.strictEqual(inline.kind, 'webService');
    assert.strictEqual(inline.mode, 'readonly');
    assert.strictEqual(inline.name, 'InlineSoap');

    const wsRef = parseWebServiceXml(WSREF_XML, 'C:/cfg/WSReferences/ExternalSoap.xml', WSDL_XML, 'C:/cfg/WSReferences/ExternalSoap/Ext/WSDefinition.xml');
    assert.strictEqual(wsRef.kind, 'wsReference');
    assert.strictEqual(wsRef.mode, 'readonly');
    assert.strictEqual(wsRef.targetNamespace, 'http://example.org/ext');
    assert.strictEqual(wsRef.ports.length, 2);
    assert.strictEqual(wsRef.ports[0].soapVersion, '1.1');
    assert.strictEqual(wsRef.ports[1].soapVersion, '1.2');
    assert.strictEqual(wsRef.operations[0].name, 'CheckStatus');
    assert.deepStrictEqual(wsRef.operations[0].faults, ['AuthFault']);

    const wsRefNoWsdl = parseWebServiceXml(WSREF_XML, 'C:/cfg/WSReferences/ExternalSoap.xml', '<broken');
    assert.strictEqual(wsRefNoWsdl.kind, 'wsReference');
    assert.strictEqual(wsRefNoWsdl.ports.length, 0);

    assert.throws(() => parseWebServiceXml('<Catalog><Properties><Name>Bad</Name></Properties></Catalog>'));
    assert.throws(() => parseWebServiceXml('<MetaDataObject><Catalog/></MetaDataObject>'));
    assert.throws(() => parseWebServiceXml('<not valid xml'));
  });

  test('validates namespace, descriptor, packages, operations, parameters, QNames, and builds summaries', () => {
    const preview = buildSoapEndpointPreview('///api.1cws///', 'OrdersApi');
    assert.strictEqual(preview.endpoint, '/ws/api.1cws');
    assert.strictEqual(preview.wsdl, '/ws/api.1cws?wsdl');
    assert.strictEqual(preview.soap11Port, 'OrdersApiSoap');
    assert.strictEqual(preview.soap12Port, 'OrdersApiSoap12');

    const bad = {
      kind: 'webService' as const,
      mode: 'editable' as const,
      format: 'designer' as const,
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Api',
      synonyms: [],
      comment: '',
      namespace: 'http://bad space',
      descriptorFileName: 'api.xml',
      reuseSessions: 'AutoUse' as const,
      sessionMaxAge: -1,
      xdtoPackages: [
        { kind: 'uri' as const, value: '' },
        { kind: 'uri' as const, value: 'urn:dup' },
        { kind: 'uri' as const, value: 'urn:dup' },
      ],
      operations: [
        {
          id: 'o1',
          name: 'Op1',
          synonyms: [],
          comment: '',
          returnType: { typeName: 'p1:CustomType' },
          nillable: false,
          transactioned: false,
          procedureName: 'ProcA',
          dataLockControlMode: 'Managed' as const,
          parameters: [
            { id: 'p1', name: 'P', synonyms: [], comment: '', valueType: { typeName: '' }, nillable: false, transferDirection: 'In' as const },
            { id: 'p2', name: 'p', synonyms: [], comment: '', valueType: { typeName: 'bad:type:extra' }, nillable: false, transferDirection: 'In' as const },
          ],
        },
        {
          id: 'o2',
          name: 'op1',
          synonyms: [],
          comment: '',
          returnType: { typeName: 'xs:bad type' },
          nillable: false,
          transactioned: false,
          procedureName: 'ProcA',
          dataLockControlMode: 'Invalid' as never,
          parameters: [],
        },
      ],
    };

    const diags = validateWebServiceModel(bad, new Set(['otherhandler']));
    const codes = diags.map((d) => `${d.severity}:${d.code}`);
    assert.ok(codes.includes('error:INVALID_NAMESPACE_WHITESPACE'));
    assert.ok(codes.includes('warning:DESCRIPTOR_EXTENSION'));
    assert.ok(codes.includes('error:INVALID_SESSION_MAX_AGE'));
    assert.ok(codes.includes('error:EMPTY_XDTO_PACKAGE'));
    assert.ok(codes.includes('warning:DUPLICATE_XDTO_PACKAGE'));
    assert.ok(codes.includes('warning:UNBOUND_TYPE_PREFIX'));
    assert.ok(codes.includes('error:EMPTY_PARAMETER_TYPE'));
    assert.ok(codes.includes('error:DUPLICATE_PARAMETER_NAME'));
    assert.ok(codes.includes('error:INVALID_PARAMETER_TYPE'));
    assert.ok(codes.includes('error:DUPLICATE_OPERATION_NAME'));
    assert.ok(codes.includes('error:INVALID_RETURN_TYPE'));
    assert.ok(codes.includes('error:INVALID_DATA_LOCK_MODE'));
    assert.ok(codes.includes('warning:DUPLICATE_PROCEDURE_NAME'));
    assert.ok(codes.includes('warning:MISSING_BSL_HANDLER'));

    const wsSummary = formatWebServiceSummary(parseWebServiceXml(RICH_WS_XML));
    assert.ok(wsSummary.includes('/ws/api.1cws'));
    assert.ok(wsSummary.includes('GetOrder'));

    const refSummary = formatWebServiceSummary(parseWebServiceXml(WSREF_XML, undefined, WSDL_XML));
    assert.ok(refSummary.includes('SOAP') || refSummary.includes('1.1'));
    assert.ok(refSummary.includes('CheckStatus'));
  });

  test('resolves Module.bsl & WSDefinition.xml, inspects handlers, builds stubs, and opens/creates handlers via WorkspaceEdit', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const wsXml = path.join(dir, 'WebServices', 'Api.xml');
    const modPath = resolveWebServiceModulePath(wsXml, 'Api');
    assert.strictEqual(modPath, path.join(dir, 'WebServices', 'Api', 'Ext', 'Module.bsl'));
    assert.strictEqual(
      resolveWebServiceModulePath(path.join(dir, 'src', 'WebServices', 'Api', 'Api.mdo'), 'Api'),
      path.join(dir, 'src', 'WebServices', 'Api', 'Module.bsl'),
    );
    assert.strictEqual(
      resolveWsReferenceWsdlPath(path.join(dir, 'WSReferences', 'Ref.xml'), 'Ref'),
      path.join(dir, 'WSReferences', 'Ref', 'Ext', 'WSDefinition.xml'),
    );

    const missing = await openOrCreateWebServiceHandler(modPath, 'Ping', [], false, false);
    assert.strictEqual(missing.opened, false);

    fs.mkdirSync(path.dirname(modPath), { recursive: true });
    let docText = 'Функция ПолучитьЗаказ(Ид)\r\n\tВозврат Неопределено;\r\nКонецФункции\r\n';
    fs.writeFileSync(modPath, docText, 'utf8');
    const handlers = inspectWebServiceHandlers(modPath);
    assert.strictEqual(handlers.get('получитьзаказ')?.lineNo, 1);

    assert.ok(buildWebServiceHandlerStub('GetItem', ['Id', 'Mode'], true, '\n').startsWith('Функция GetItem(Id, Mode)\n'));
    assert.ok(buildWebServiceHandlerStub('Notify', ['Event'], false, '\n').startsWith('Процедура Notify(Event)\n'));

    const vscodeApi = require('vscode') as {
      WorkspaceEdit: unknown;
      workspace: { openTextDocument: unknown; applyEdit: unknown };
      window: { showTextDocument: unknown };
    };
    const origOpenDoc = vscodeApi.workspace.openTextDocument;
    const origApplyEdit = vscodeApi.workspace.applyEdit;
    const origShowDoc = vscodeApi.window.showTextDocument;
    const origEdit = vscodeApi.WorkspaceEdit;
    let appliedInsert = '';
    const fakeDoc = {
      getText: () => docText,
      lineCount: 3,
      lineAt: (n: number) => ({ range: { end: new vscode.Position(n, 0) } }),
    };
    class MockEdit {
      insert(_uri: unknown, _pos: unknown, text: string): void { appliedInsert += text; }
    }
    Reflect.set(vscodeApi, 'WorkspaceEdit', MockEdit);
    vscodeApi.workspace.openTextDocument = async () => fakeDoc;
    vscodeApi.workspace.applyEdit = async () => {
      docText += appliedInsert;
      return true;
    };
    vscodeApi.window.showTextDocument = async () => ({
      selection: undefined,
      revealRange: () => undefined,
    });
    try {
      const emptyName = await openOrCreateWebServiceHandler(modPath, '   ', [], true, true);
      assert.strictEqual(emptyName.opened, false);
      const found = await openOrCreateWebServiceHandler(modPath, 'получитьзаказ', ['Ид'], true, false);
      assert.strictEqual(found.opened, true);
      assert.strictEqual(found.created, false);
      const notFound = await openOrCreateWebServiceHandler(modPath, 'MissingOp', [], true, false);
      assert.strictEqual(notFound.opened, false);
      const created = await openOrCreateWebServiceHandler(modPath, 'NotifyOp', ['Event'], false, true);
      assert.strictEqual(created.opened, true);
      assert.strictEqual(created.created, true);
      assert.ok(appliedInsert.includes('Процедура NotifyOp(Event)'));
    } finally {
      Reflect.set(vscodeApi, 'WorkspaceEdit', origEdit);
      vscodeApi.workspace.openTextDocument = origOpenDoc;
      vscodeApi.workspace.applyEdit = origApplyEdit;
      vscodeApi.window.showTextDocument = origShowDoc;
    }
  });

  test('WebServiceEditorProvider renders strict CSP HTML, saves via CAS mutationEngine, rejects readonly/stale saves, and opens WSReference', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const wsPath = path.join(dir, 'WebServices', 'Api.xml');
    fs.mkdirSync(path.dirname(wsPath), { recursive: true });
    fs.writeFileSync(wsPath, RICH_WS_XML, 'utf8');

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
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          receiveHandler = cb;
          return { dispose: () => undefined };
        },
      },
    };
    const origCreate = vscode.window.createWebviewPanel;
    const origExec = vscode.commands.executeCommand;
    const vscodeEnv = (vscode as unknown as { env: { clipboard?: { writeText: (t: string) => Promise<void> } } }).env;
    const origClipboard = vscodeEnv.clipboard;
    const executed: string[] = [];
    let copied = '';
    (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = () => fakePanel;
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (cmd: string) => { executed.push(cmd); };
    vscodeEnv.clipboard = { writeText: async (txt: string) => { copied = txt; } };

    const provider = new WebServiceEditorProvider(createFakeExtensionContext());
    try {
      const node = { name: 'Api', type: MetadataType.WebService, filePath: wsPath } as TreeNode;
      await provider.show(node, 'GetOrder');
      assert.ok(fakePanel.webview.html.includes('Content-Security-Policy'));
      assert.ok(!fakePanel.webview.html.includes('__WEB_SERVICE_DATA_PLACEHOLDER__'));

      const parsed = parseWebServiceXml(RICH_WS_XML, wsPath);
      assert.strictEqual(parsed.kind, 'webService');
      const updated = { ...parsed, comment: 'Saved via provider' };

      // Stale path & generation are ignored cleanly
      receiveHandler?.({ type: 'save', model: updated, filePath: 'C:/other/Api.xml' });
      receiveHandler?.({ type: 'save', model: updated, generation: provider.sessionGeneration + 99 });
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(posted.length, 0);

      // Valid CAS save commits
      const validSave = waitForNextSave();
      receiveHandler?.({ type: 'save', model: updated, filePath: wsPath, generation: provider.sessionGeneration });
      const validRes = await validSave;
      assert.strictEqual(validRes.type, 'saveResult');
      assert.strictEqual(validRes.ok, true);
      assert.ok(fs.readFileSync(wsPath, 'utf8').includes('<Comment>Saved via provider</Comment>'));

      // External conflict detected via CAS expectedRevision
      fs.writeFileSync(wsPath, RICH_WS_XML.replace('Line &amp; &lt;note&gt;', 'External'), 'utf8');
      assert.notStrictEqual(hashContent(fs.readFileSync(wsPath, 'utf8')), '');
      const conflictSave = waitForNextSave();
      receiveHandler?.({ type: 'save', model: { ...updated, comment: 'Conflict' } });
      const conflictRes = await conflictSave;
      assert.strictEqual(conflictRes.ok, false);

      // Auxiliary messages
      receiveHandler?.({ type: 'copyContract', document: updated });
      receiveHandler?.({ type: 'openXml' });
      receiveHandler?.({ type: 'openModule' });
      receiveHandler?.({ type: 'refreshHandlers' });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(copied.includes('Web-сервис: Api'));
      assert.ok(executed.includes('vscode.open'));

      // WSReference opens readonly and rejects save
      const refPath = path.join(dir, 'WSReferences', 'ExternalSoap.xml');
      const wsdlPath = path.join(dir, 'WSReferences', 'ExternalSoap', 'Ext', 'WSDefinition.xml');
      fs.mkdirSync(path.dirname(wsdlPath), { recursive: true });
      fs.writeFileSync(refPath, WSREF_XML, 'utf8');
      fs.writeFileSync(wsdlPath, WSDL_XML, 'utf8');
      await provider.show({ name: 'ExternalSoap', type: MetadataType.WSReference, filePath: refPath } as TreeNode);
      const roSave = waitForNextSave();
      receiveHandler?.({ type: 'save', model: updated });
      receiveHandler?.({ type: 'openWsdl' });
      const roRes = await roSave;
      assert.strictEqual(roRes.ok, false);
    } finally {
      provider.dispose();
      (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = origCreate;
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = origExec;
      vscodeEnv.clipboard = origClipboard;
    }
  });
});
