import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  getBusinessProcessForAgent,
  getExternalDataSourceForAgent,
  getHttpServiceForAgent,
  getIntegrationServiceForAgent,
  getLocalizationForAgent,
  getObjectModelForAgent,
  getTaskForAgent,
  getWebServiceForAgent,
  updateBusinessProcessForAgent,
  updateExternalDataSourceForAgent,
  updateHttpServiceForAgent,
  updateIntegrationServiceForAgent,
  updateLocalizationForAgent,
  updateObjectModelForAgent,
  updateTaskForAgent,
  updateWebServiceForAgent,
} from '../../src/agent/agentServiceEditorOperations';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../../src/services/configurationSession/atomicFileStorage';

const HTTP_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r
\t<HTTPService uuid="11111111-1111-4111-8111-111111111111">\r
\t\t<Properties>\r
\t\t\t<Name>Api</Name>\r
\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>АПИ</v8:content></v8:item></Synonym>\r
\t\t\t<Comment>Old</Comment>\r
\t\t\t<RootURL>api</RootURL>\r
\t\t\t<ReuseSessions>DontUse</ReuseSessions>\r
\t\t\t<SessionMaxAge>20</SessionMaxAge>\r
\t\t\t<CustomProp>KeepHttp</CustomProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<URLTemplate uuid="22222222-2222-4222-8222-222222222222">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Ping</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Template>/ping</Template>\r
\t\t\t\t</Properties>\r
\t\t\t\t<ChildObjects>\r
\t\t\t\t\t<Method uuid="33333333-3333-4333-8333-333333333333">\r
\t\t\t\t\t\t<Properties>\r
\t\t\t\t\t\t\t<Name>Get</Name>\r
\t\t\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t\t\t<Comment/>\r
\t\t\t\t\t\t\t<HTTPMethod>GET</HTTPMethod>\r
\t\t\t\t\t\t\t<Handler>PingGET</Handler>\r
\t\t\t\t\t\t</Properties>\r
\t\t\t\t\t</Method>\r
\t\t\t\t</ChildObjects>\r
\t\t\t</URLTemplate>\r
\t\t</ChildObjects>\r
\t</HTTPService>\r
</MetaDataObject>`;

const WS_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r
\t<WebService uuid="44444444-4444-4444-8444-444444444444">\r
\t\t<Properties>\r
\t\t\t<Name>SoapApi</Name>\r
\t\t\t<Synonym/>\r
\t\t\t<Comment>OldWs</Comment>\r
\t\t\t<Namespace>http://example.org/soap</Namespace>\r
\t\t\t<DescriptorFileName>soap.1cws</DescriptorFileName>\r
\t\t\t<ReuseSessions>DontUse</ReuseSessions>\r
\t\t\t<SessionMaxAge>20</SessionMaxAge>\r
\t\t\t<CustomWsProp>KeepWs</CustomWsProp>\r
\t\t</Properties>\r
\t\t<ChildObjects/>\r
\t</WebService>\r
</MetaDataObject>`;

const WSREF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">
  <WSReference uuid="55555555-5555-4555-8555-555555555555">
    <Properties><Name>ExtRef</Name><LocationURL>https://example.org/ext?wsdl</LocationURL></Properties>
  </WSReference>
</MetaDataObject>`;

suite('Agent service editor operations (HTTPService + WebService)', () => {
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

  test('getHttpService and updateHttpService handle read, dryRun, ifRev conflict, validation error, and lossless CAS save', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-agent-svc-'));
    tempDirs.push(root);
    const httpPath = path.join(root, 'HTTPServices', 'Api.xml');
    fs.mkdirSync(path.dirname(httpPath), { recursive: true });
    fs.writeFileSync(httpPath, HTTP_XML, 'utf8');

    const badPath = await getHttpServiceForAgent(root, { path: 'Catalog.Goods' });
    assert.strictEqual(badPath.success, false);

    const got = await getHttpServiceForAgent(root, { path: 'HTTPService.Api' });
    assert.strictEqual(got.success, true);
    assert.strictEqual(got.data?.rev, hashContent(HTTP_XML));
    assert.strictEqual(got.data?.routes[0].route, '/hs/api/ping');

    const dry = await updateHttpServiceForAgent(root, {
      path: 'HTTPService.Api',
      rootURL: 'api/v2',
      dryRun: true,
    });
    assert.strictEqual(dry.success, true);
    assert.strictEqual(dry.data?.dryRun, true);
    assert.strictEqual(dry.data?.changed, true);
    assert.strictEqual(fs.readFileSync(httpPath, 'utf8'), HTTP_XML, 'dryRun must not write disk');

    const conflict = await updateHttpServiceForAgent(root, {
      path: 'HTTPService.Api',
      ifRev: 'stale-rev',
      rootURL: 'api/v3',
    });
    assert.strictEqual(conflict.success, false);
    assert.strictEqual(conflict.code, 'CONFLICT');

    const invalid = await updateHttpServiceForAgent(root, {
      path: 'HTTPService.Api',
      rootURL: '',
    });
    assert.strictEqual(invalid.success, false);
    assert.strictEqual(invalid.code, 'VALIDATION_ERROR');

    const updated = await updateHttpServiceForAgent(root, {
      path: 'HTTPService.Api',
      ifRev: got.data?.rev,
      rootURL: 'api/v2',
      comment: 'Updated',
    });
    assert.strictEqual(updated.success, true);
    assert.strictEqual(updated.data?.routes[0].route, '/hs/api/v2/ping');
    const disk = fs.readFileSync(httpPath, 'utf8');
    assert.strictEqual(disk.charCodeAt(0), 0xfeff);
    assert.ok(disk.includes('<CustomProp>KeepHttp</CustomProp>'));
    assert.ok(disk.includes('<Comment>Updated</Comment>'));
  });

  test('getWebService and updateWebService support SOAP edits, WSReference readonly read, and reject invalid/stale writes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-agent-ws-'));
    tempDirs.push(root);
    const wsPath = path.join(root, 'WebServices', 'SoapApi.xml');
    fs.mkdirSync(path.dirname(wsPath), { recursive: true });
    fs.writeFileSync(wsPath, WS_XML, 'utf8');

    const got = await getWebServiceForAgent(root, { path: 'WebService.SoapApi' });
    assert.strictEqual(got.success, true);
    assert.strictEqual(got.data?.endpoint?.endpoint, '/ws/soap.1cws');

    const invalid = await updateWebServiceForAgent(root, {
      path: 'WebService.SoapApi',
      namespace: '',
    });
    assert.strictEqual(invalid.success, false);
    assert.strictEqual(invalid.code, 'VALIDATION_ERROR');

    const dry = await updateWebServiceForAgent(root, {
      path: 'WebService.SoapApi',
      descriptorFileName: 'soap_v2.1cws',
      dryRun: true,
    });
    assert.strictEqual(dry.success, true);
    assert.strictEqual(dry.data?.endpoint.endpoint, '/ws/soap_v2.1cws');
    assert.strictEqual(fs.readFileSync(wsPath, 'utf8'), WS_XML);

    const updated = await updateWebServiceForAgent(root, {
      path: 'WebService.SoapApi',
      ifRev: got.data?.rev,
      comment: 'NewWs',
      operations: [
        {
          id: '',
          name: 'Ping',
          synonyms: [],
          comment: '',
          returnType: { typeName: 'xs:boolean' },
          nillable: false,
          transactioned: false,
          procedureName: 'Ping',
          dataLockControlMode: 'Managed',
          parameters: [],
        },
      ],
    });
    assert.strictEqual(updated.success, true);
    const disk = fs.readFileSync(wsPath, 'utf8');
    assert.strictEqual(disk.charCodeAt(0), 0xfeff);
    assert.ok(disk.includes('<CustomWsProp>KeepWs</CustomWsProp>'));
    assert.ok(disk.includes('<Name>Ping</Name>'));

    const conflict = await updateWebServiceForAgent(root, {
      path: 'WebService.SoapApi',
      ifRev: 'old-rev',
      comment: 'Fail',
    });
    assert.strictEqual(conflict.success, false);
    assert.strictEqual(conflict.code, 'CONFLICT');

    // WSReference: readable via getWebService, rejected via updateWebService
    const refPath = path.join(root, 'WSReferences', 'ExtRef.xml');
    fs.mkdirSync(path.dirname(refPath), { recursive: true });
    fs.writeFileSync(refPath, WSREF_XML, 'utf8');
    const refGot = await getWebServiceForAgent(root, { path: 'WSReference.ExtRef' });
    assert.strictEqual(refGot.success, true);
    assert.strictEqual(refGot.data?.document.kind, 'wsReference');
    const refWrite = await updateWebServiceForAgent(root, { path: 'WSReference.ExtRef' });
    assert.strictEqual(refWrite.success, false);
  });

  test('getIntegrationService and updateIntegrationService enforce platform limits and lossless CAS save', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-agent-is-'));
    tempDirs.push(root);
    const isXml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r\n\t<IntegrationService uuid="66666666-6666-4666-8666-666666666666">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties>\r\n\t\t\t<Name>Bus</Name>\r\n\t\t\t<Synonym/>\r\n\t\t\t<Comment>OldIs</Comment>\r\n\t\t\t<ExternalIntegrationServiceAddress>https://bus.test</ExternalIntegrationServiceAddress>\r\n\t\t\t<CustomIsProp>KeepIs</CustomIsProp>\r\n\t\t</Properties>\r\n\t\t<ChildObjects/>\r\n\t</IntegrationService>\r\n</MetaDataObject>`;
    const isPath = path.join(root, 'IntegrationServices', 'Bus.xml');
    fs.mkdirSync(path.dirname(isPath), { recursive: true });
    fs.writeFileSync(isPath, isXml, 'utf8');

    const badPath = await getIntegrationServiceForAgent(root, { path: 'HTTPService.Api' });
    assert.strictEqual(badPath.success, false);

    const got = await getIntegrationServiceForAgent(root, { path: 'IntegrationService.Bus' });
    assert.strictEqual(got.success, true);

    const invalidSend = await updateIntegrationServiceForAgent(root, {
      path: 'IntegrationService.Bus',
      channels: [{
        id: '', name: 'OutCh', synonyms: [], comment: '',
        externalChannelName: 'Main::Out', messageDirection: 'Send',
        receiveMessageProcessing: 'Forbidden', transactioned: false,
      }],
    });
    assert.strictEqual(invalidSend.success, false);
    assert.strictEqual(invalidSend.code, 'VALIDATION_ERROR');

    const updated = await updateIntegrationServiceForAgent(root, {
      path: 'IntegrationService.Bus',
      ifRev: got.data?.rev,
      comment: 'NewIs',
      channels: [{
        id: '', name: 'InCh', synonyms: [], comment: '',
        externalChannelName: 'Main::In', messageDirection: 'Receive',
        receiveMessageProcessing: 'HandleIn', transactioned: true,
      }],
    });
    assert.strictEqual(updated.success, true);
    const disk = fs.readFileSync(isPath, 'utf8');
    assert.strictEqual(disk.charCodeAt(0), 0xfeff);
    assert.ok(disk.includes('<CustomIsProp>KeepIs</CustomIsProp>'));
    assert.ok(disk.includes('IntegrationServiceChannelManager.Bus.InCh'));

    const conflict = await updateIntegrationServiceForAgent(root, {
      path: 'IntegrationService.Bus',
      ifRev: 'stale',
      comment: 'Nope',
    });
    assert.strictEqual(conflict.success, false);
    assert.strictEqual(conflict.code, 'CONFLICT');
  });

  test('unified objectModel.get and objectModel.update dispatch across HTTPService, WebService, WSReference, IntegrationService and enforce strict patch schemas', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-agent-om-'));
    tempDirs.push(root);
    const httpPath = path.join(root, 'HTTPServices', 'Api.xml');
    const wsPath = path.join(root, 'WebServices', 'SoapApi.xml');
    const refPath = path.join(root, 'WSReferences', 'ExtRef.xml');
    const isPath = path.join(root, 'IntegrationServices', 'Bus.xml');
    fs.mkdirSync(path.dirname(httpPath), { recursive: true });
    fs.mkdirSync(path.dirname(wsPath), { recursive: true });
    fs.mkdirSync(path.dirname(refPath), { recursive: true });
    fs.mkdirSync(path.dirname(isPath), { recursive: true });
    fs.writeFileSync(httpPath, HTTP_XML, 'utf8');
    fs.writeFileSync(wsPath, WS_XML, 'utf8');
    fs.writeFileSync(refPath, WSREF_XML, 'utf8');
    fs.writeFileSync(isPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r\n\t<IntegrationService uuid="66666666-6666-4666-8666-666666666666">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties><Name>Bus</Name><Synonym/><Comment/><ExternalIntegrationServiceAddress>https://bus.test</ExternalIntegrationServiceAddress></Properties>\r\n\t\t<ChildObjects/>\r\n\t</IntegrationService>\r\n</MetaDataObject>`, 'utf8');

    assert.strictEqual((await getObjectModelForAgent(root, { path: 'HTTPService.Api' })).success, true);
    assert.strictEqual((await getObjectModelForAgent(root, { path: 'WebService.SoapApi' })).success, true);
    assert.strictEqual((await getObjectModelForAgent(root, { path: 'WSReference.ExtRef' })).success, true);
    assert.strictEqual((await getObjectModelForAgent(root, { path: 'IntegrationService.Bus' })).success, true);
    assert.strictEqual((await getObjectModelForAgent(root, { path: 'Catalog.Goods' })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateObjectModelForAgent(root, { path: 'WSReference.ExtRef', patch: {} })).code, 'INVALID_ARGUMENTS');

    // Strict patch rejects unknown properties before writing disk
    const badPatch = await updateObjectModelForAgent(root, {
      path: 'HTTPService.Api',
      patch: { unknownField: true },
    });
    assert.strictEqual(badPatch.success, false);
    assert.strictEqual(badPatch.code, 'INVALID_ARGUMENTS');

    const okHttp = await updateObjectModelForAgent(root, {
      path: 'HTTPService.Api',
      dryRun: true,
      patch: { rootURL: 'api/v3' },
    });
    assert.strictEqual(okHttp.success, true);

    const okWs = await updateObjectModelForAgent(root, {
      path: 'WebService.SoapApi',
      dryRun: true,
      patch: { descriptorFileName: 'soap_v3.1cws' },
    });
    assert.strictEqual(okWs.success, true);

    const okIs = await updateObjectModelForAgent(root, {
      path: 'IntegrationService.Bus',
      dryRun: true,
      patch: { comment: 'Unified' },
    });
    assert.strictEqual(okIs.success, true);

    const edsPath = path.join(root, 'ExternalDataSources', 'ExtDb.xml');
    const edsTablePath = path.join(root, 'ExternalDataSources', 'ExtDb', 'Tables', 'Orders.xml');
    fs.mkdirSync(path.dirname(edsTablePath), { recursive: true });
    fs.writeFileSync(path.join(root, 'Configuration.xml'), '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name></Properties><ChildObjects/></Configuration></MetaDataObject>', 'utf8');
    fs.writeFileSync(edsPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r\n\t<ExternalDataSource uuid="77777777-7777-4777-8777-777777777777">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties><Name>ExtDb</Name><Synonym/><Comment>OldEds</Comment><DataLockControlMode>Automatic</DataLockControlMode></Properties>\r\n\t\t<ChildObjects><Table>Orders</Table></ChildObjects>\r\n\t</ExternalDataSource>\r\n</MetaDataObject>`, 'utf8');
    fs.writeFileSync(edsTablePath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r\n\t<Table uuid="88888888-8888-4888-8888-888888888888">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties><Name>Orders</Name><Synonym/><Comment/><TableType>Table</TableType><NameInDataSource>orders</NameInDataSource><ExpressionInDataSource/><TableDataType>NonobjectData</TableDataType><KeyFields/><PresentationField/><ParentField/><ReadOnly>false</ReadOnly><TransactionsIsolationLevel>Auto</TransactionsIsolationLevel><DataLockControlMode>Automatic</DataLockControlMode></Properties>\r\n\t\t<ChildObjects><Field uuid="99999999-9999-4999-8999-999999999999"><Properties><Name>Id</Name><Synonym/><Comment/><Type><v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>20</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers></Type><NameInDataSource>id</NameInDataSource><ReadOnly>true</ReadOnly><AllowNull>false</AllowNull></Properties></Field></ChildObjects>\r\n\t</Table>\r\n</MetaDataObject>`, 'utf8');

    const edsGot = await getObjectModelForAgent(root, { path: 'ExternalDataSource.ExtDb' });
    assert.strictEqual(edsGot.success, true);
    assert.strictEqual((await getExternalDataSourceForAgent(root, { path: 'Catalog.Goods' })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateObjectModelForAgent(root, { path: 'ExternalDataSource.ExtDb', patch: { badKey: 1 } })).code, 'INVALID_ARGUMENTS');
    const edsDry = await updateObjectModelForAgent(root, {
      path: 'ExternalDataSource.ExtDb',
      dryRun: true,
      patch: { comment: 'UpdatedEds' },
    });
    assert.strictEqual(edsDry.success, true);
    const edsConflict = await updateExternalDataSourceForAgent(root, {
      path: 'ExternalDataSource.ExtDb',
      ifRev: 'stale',
      comment: 'Fail',
    });
    assert.strictEqual(edsConflict.code, 'CONFLICT');
    const edsSaved = await updateObjectModelForAgent(root, {
      path: 'ExternalDataSource.ExtDb',
      ifRev: edsGot.data?.rev,
      patch: { comment: 'UpdatedEds', dataLockControlMode: 'Managed' },
    });
    assert.strictEqual(edsSaved.success, true);
    assert.ok(fs.readFileSync(edsPath, 'utf8').includes('<Comment>UpdatedEds</Comment>'));

    // Missing EDS, validation error, and EDT readonly rejection
    assert.strictEqual((await getExternalDataSourceForAgent(root, { path: 'ExternalDataSource.NoSuch' })).code, 'NOT_FOUND');
    assert.strictEqual((await updateExternalDataSourceForAgent(root, { path: 'ExternalDataSource.NoSuch' })).code, 'NOT_FOUND');
    assert.strictEqual(
      (await updateExternalDataSourceForAgent(root, {
        path: 'ExternalDataSource.ExtDb',
        tables: [{
          id: '', name: 'Bad Table', synonyms: [], comment: '', tableType: 'Table',
          nameInDataSource: '', expressionInDataSource: '', tableDataType: 'ObjectData',
          keyFields: [], presentationField: '', parentField: '', readOnly: false,
          transactionsIsolationLevel: 'Auto', dataLockControlMode: 'Automatic', fields: [],
        }],
      })).code,
      'VALIDATION_ERROR',
    );
    const mdoPath = path.join(root, 'src', 'ExternalDataSources', 'RoEds', 'RoEds.mdo');
    fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
    fs.writeFileSync(mdoPath, '<?xml version="1.0" encoding="UTF-8"?><mdclass:ExternalDataSource xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-4111-8111-111111111111"><name>RoEds</name></mdclass:ExternalDataSource>', 'utf8');
    assert.strictEqual((await getExternalDataSourceForAgent(root, { path: 'ExternalDataSource.RoEds' })).success, true);
    assert.strictEqual((await updateExternalDataSourceForAgent(root, { path: 'ExternalDataSource.RoEds', comment: 'x' })).code, 'READONLY_TARGET');

    // BusinessProcess unified MCP dispatch
    const bpPath = path.join(root, 'BusinessProcesses', 'Approval.xml');
    fs.mkdirSync(path.dirname(bpPath), { recursive: true });
    fs.writeFileSync(bpPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r\n\t<BusinessProcess uuid="11111111-1111-4111-8111-111111111111">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties><Name>Approval</Name><Synonym/><Comment>OldBp</Comment><Task>Task.MyTask</Task><CreateTaskInPrivilegedMode>false</CreateTaskInPrivilegedMode></Properties>\r\n\t\t<ChildObjects/>\r\n\t</BusinessProcess>\r\n</MetaDataObject>`, 'utf8');
    const bpGot = await getObjectModelForAgent(root, { path: 'BusinessProcess.Approval' });
    assert.strictEqual(bpGot.success, true);
    assert.strictEqual((await getBusinessProcessForAgent(root, { path: 'Catalog.Goods' })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateObjectModelForAgent(root, { path: 'BusinessProcess.Approval', patch: { unknownBp: 1 } })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateBusinessProcessForAgent(root, { path: 'BusinessProcess.Approval', ifRev: 'stale', comment: 'No' })).code, 'CONFLICT');
    const bpSaved = await updateObjectModelForAgent(root, {
      path: 'BusinessProcess.Approval',
      ifRev: bpGot.data?.rev,
      patch: {
        comment: 'UpdatedBp',
        routePoints: [
          { id: 1, uuid: '', kind: 'Start', name: 'Start', title: [], location: { top: 20, left: 200, bottom: 60, right: 320 }, events: [] },
          { id: 2, uuid: '', kind: 'Completion', name: 'End', title: [], location: { top: 140, left: 200, bottom: 180, right: 320 }, events: [] },
        ],
        links: [
          { id: 3, name: 'L1', title: [], fromItem: 'Start', fromPortIndex: 4, toItem: 'End', toPortIndex: 2, decorative: false, branchKind: 'default' },
        ],
      },
    });
    assert.strictEqual(bpSaved.success, true);
    assert.ok(fs.readFileSync(bpPath, 'utf8').includes('<Comment>UpdatedBp</Comment>'));
    assert.ok(fs.existsSync(path.join(root, 'BusinessProcesses', 'Approval', 'Ext', 'Flowchart.xml')));

    // Task unified MCP dispatch
    const taskPath = path.join(root, 'Tasks', 'MyTask.xml');
    fs.mkdirSync(path.dirname(taskPath), { recursive: true });
    fs.writeFileSync(taskPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Task uuid="22222222-2222-4222-8222-222222222222">\r\n\t\t<InternalInfo/>\r\n\t\t<Properties><Name>MyTask</Name><Synonym/><Comment>OldTask</Comment><Addressing/><MainAddressingAttribute/><CurrentPerformer/><TaskNumberAutoPrefix>DontUse</TaskNumberAutoPrefix></Properties>\r\n\t\t<ChildObjects/>\r\n\t</Task>\r\n</MetaDataObject>`, 'utf8');
    const taskGot = await getObjectModelForAgent(root, { path: 'Task.MyTask' });
    assert.strictEqual(taskGot.success, true);
    assert.strictEqual((await getTaskForAgent(root, { path: 'Catalog.Goods' })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateObjectModelForAgent(root, { path: 'Task.MyTask', patch: { unknownTask: 1 } })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateTaskForAgent(root, { path: 'Task.MyTask', ifRev: 'stale', comment: 'No' })).code, 'CONFLICT');
    const taskSaved = await updateObjectModelForAgent(root, {
      path: 'Task.MyTask',
      ifRev: taskGot.data?.rev,
      patch: { comment: 'UpdatedTask', taskNumberAutoPrefix: 'BusinessProcessNumber' },
    });
    assert.strictEqual(taskSaved.success, true);
    assert.ok(fs.readFileSync(taskPath, 'utf8').includes('<Comment>UpdatedTask</Comment>'));

    // Localization unified MCP dispatch (Language.* and arbitrary object with aspect="localization")
    const langDir = path.join(root, 'Languages');
    fs.mkdirSync(langDir, { recursive: true });
    const ruPath = path.join(langDir, 'Русский.xml');
    const enPath = path.join(langDir, 'Английский.xml');
    fs.writeFileSync(path.join(root, 'Configuration.xml'), '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name><DefaultLanguage>Language.Русский</DefaultLanguage></Properties><ChildObjects/></Configuration></MetaDataObject>', 'utf8');
    fs.writeFileSync(ruPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Language uuid="11111111-1111-4111-8111-111111111111"><Properties><Name>Русский</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Русский</v8:content></v8:item></Synonym><Comment/><LanguageCode>ru</LanguageCode></Properties></Language>\r\n</MetaDataObject>`, 'utf8');
    fs.writeFileSync(enPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Language uuid="22222222-2222-4222-8222-222222222222"><Properties><Name>Английский</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Английский</v8:content></v8:item></Synonym><Comment/><LanguageCode>en</LanguageCode></Properties></Language>\r\n</MetaDataObject>`, 'utf8');
    const catPath = path.join(root, 'Catalogs', 'Items.xml');
    fs.mkdirSync(path.dirname(catPath), { recursive: true });
    fs.writeFileSync(catPath, `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Catalog uuid="33333333-3333-4333-8333-333333333333"><Properties><Name>Items</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Номенклатура</v8:content></v8:item><v8:item><v8:lang>de</v8:lang><v8:content>Artikel</v8:content></v8:item></Synonym><Comment/></Properties><ChildObjects/></Catalog>\r\n</MetaDataObject>`, 'utf8');

    const langGot = await getObjectModelForAgent(root, { path: 'Language.Английский' });
    assert.strictEqual(langGot.success, true);
    assert.strictEqual((await updateObjectModelForAgent(root, { path: 'Language.Английский', patch: { bad: 1 } })).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await updateLocalizationForAgent(root, { path: 'Language.Английский', ifRev: 'stale', comment: 'No' })).code, 'CONFLICT');
    const langSaved = await updateObjectModelForAgent(root, {
      path: 'Language.Английский',
      ifRev: langGot.data?.rev,
      patch: { comment: 'EN updated' },
    });
    assert.strictEqual(langSaved.success, true);
    assert.ok(fs.readFileSync(enPath, 'utf8').includes('<Comment>EN updated</Comment>'));

    const catLocGot = await getObjectModelForAgent(root, { path: 'Catalog.Items', aspect: 'localization' });
    assert.strictEqual(catLocGot.success, true);
    assert.strictEqual((await getLocalizationForAgent(root, { path: 'Catalog.NoSuch' })).code, 'NOT_FOUND');
    assert.strictEqual(
      (await updateObjectModelForAgent(root, {
        path: 'Catalog.Items',
        aspect: 'localization',
        patch: { entries: [{ key: 'NoSuchSlot', values: [] }] },
      })).code,
      'INVALID_ARGUMENTS',
    );
    const catLocDry = await updateObjectModelForAgent(root, {
      path: 'Catalog.Items',
      aspect: 'localization',
      dryRun: true,
      patch: { entries: [{ key: 'Synonym', values: [{ lang: 'ru', content: 'Товары' }, { lang: 'en', content: 'Items' }] }] },
    });
    assert.strictEqual(catLocDry.success, true);
    const catLocSaved = await updateObjectModelForAgent(root, {
      path: 'Catalog.Items',
      aspect: 'localization',
      ifRev: catLocGot.data?.rev,
      patch: { entries: [{ key: 'Synonym', values: [{ lang: 'ru', content: 'Товары' }, { lang: 'en', content: 'Items' }] }] },
    });
    assert.strictEqual(catLocSaved.success, true);
    const catAfter = fs.readFileSync(catPath, 'utf8');
    assert.ok(catAfter.includes('<v8:content>Товары</v8:content>'));
    assert.ok(catAfter.includes('<v8:content>Items</v8:content>'));
    assert.ok(catAfter.includes('<v8:content>Artikel</v8:content>'), 'MCP partial update must preserve unknown language de');
  });
});
