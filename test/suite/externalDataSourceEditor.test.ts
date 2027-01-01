import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  ExternalDataSourceEditorProvider,
  formatExternalDataSourceSummary,
  loadExternalDataSourceFromDisk,
  parseExternalDataSourceBundle,
  planAndCommitExternalDataSource,
  resolveExternalDataSourceTableFilePath,
  serializeExternalDataSourceRootDesignerXml,
  serializeExternalDataSourceTableDesignerXml,
  validateExternalDataSourceModel,
  type ExternalDataSourceModel,
} from '../../src/externalDataSourceEditor';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const WMS_SKRFID_XML_PATH = path.join(REPO_ROOT, 'FormatSamples', 'wms', 'ExternalDataSources', 'skRFID.xml');
const WMS_DATAMATRIX_XML_PATH = path.join(
  REPO_ROOT,
  'FormatSamples',
  'wms',
  'ExternalDataSources',
  'skRFID',
  'Tables',
  'wms_datamatrix.xml',
);

const ROOT_WITH_CUBE_AND_CUSTOM_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">\r
\t<ExternalDataSource uuid="eb306f9b-0fe9-4f4d-88f8-a74bce7366c6">\r
\t\t<InternalInfo/>\r
\t\t<Properties>\r
\t\t\t<Name>WarehouseDb</Name>\r
\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>БД Склада</v8:content></v8:item><v8:item><v8:lang>en</v8:lang><v8:content>Warehouse DB</v8:content></v8:item></Synonym>\r
\t\t\t<Comment>Initial</Comment>\r
\t\t\t<DataLockControlMode>Automatic</DataLockControlMode>\r
\t\t\t<CustomEdsProp>KeepMe</CustomEdsProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<Table>Items</Table>\r
\t\t\t<Table>MissingRef</Table>\r
\t\t\t<Function uuid="f1111111-1111-4111-8111-111111111111">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>CalcTotal</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<ExpressionInDataSource>fn_calc_total()</ExpressionInDataSource>\r
\t\t\t\t</Properties>\r
\t\t\t</Function>\r
\t\t\t<Cube>SalesCube</Cube>\r
\t\t</ChildObjects>\r
\t</ExternalDataSource>\r
</MetaDataObject>`;

const TABLE_WITH_OPAQUE_FIELD_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">\r
\t<Table uuid="134ae379-94a1-4964-aafb-9861a6b45209">\r
\t\t<InternalInfo/>\r
\t\t<Properties>\r
\t\t\t<Name>Items</Name>\r
\t\t\t<Synonym/>\r
\t\t\t<Comment/>\r
\t\t\t<TableType>Table</TableType>\r
\t\t\t<NameInDataSource>dbo.items</NameInDataSource>\r
\t\t\t<ExpressionInDataSource/>\r
\t\t\t<TableDataType>ObjectData</TableDataType>\r
\t\t\t<KeyFields>\r
\t\t\t\t<xr:Field>ExternalDataSource.WarehouseDb.Table.Items.Field.Code</xr:Field>\r
\t\t\t</KeyFields>\r
\t\t\t<PresentationField>ExternalDataSource.WarehouseDb.Table.Items.Field.Title</PresentationField>\r
\t\t\t<ParentField/>\r
\t\t\t<Characteristics><xr:Characteristic><xr:CharacteristicTypes/></xr:Characteristic></Characteristics>\r
\t\t\t<CustomTableProp>KeepTable</CustomTableProp>\r
\t\t\t<ReadOnly>false</ReadOnly>\r
\t\t\t<TransactionsIsolationLevel>Auto</TransactionsIsolationLevel>\r
\t\t\t<DataLockControlMode>Automatic</DataLockControlMode>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<Field uuid="aaaa1111-1111-4111-8111-111111111111">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Code</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Type><v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>32</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers></Type>\r
\t\t\t\t\t<NameInDataSource>code</NameInDataSource>\r
\t\t\t\t\t<ReadOnly>true</ReadOnly>\r
\t\t\t\t\t<AllowNull>false</AllowNull>\r
\t\t\t\t</Properties>\r
\t\t\t</Field>\r
\t\t\t<Field uuid="bbbb2222-2222-4222-8222-222222222222">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Title</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Type><v8:Type>xs:string</v8:Type><v8:Type>cfg:CatalogRef.Goods</v8:Type></Type>\r
\t\t\t\t\t<NameInDataSource>title</NameInDataSource>\r
\t\t\t\t\t<ReadOnly>false</ReadOnly>\r
\t\t\t\t\t<AllowNull>true</AllowNull>\r
\t\t\t\t</Properties>\r
\t\t\t</Field>\r
\t\t\t<Field uuid="cccc3333-3333-4333-8333-333333333333">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Qty</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Type><v8:Type>xs:decimal</v8:Type><v8:NumberQualifiers><v8:Digits>12</v8:Digits><v8:FractionDigits>3</v8:FractionDigits><v8:AllowedSign>Nonnegative</v8:AllowedSign></v8:NumberQualifiers></Type>\r
\t\t\t\t\t<NameInDataSource>qty</NameInDataSource>\r
\t\t\t\t\t<ReadOnly>false</ReadOnly>\r
\t\t\t\t\t<AllowNull>false</AllowNull>\r
\t\t\t\t</Properties>\r
\t\t\t</Field>\r
\t\t\t<Field uuid="dddd4444-4444-4444-8444-444444444444">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>UpdatedAt</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Type><v8:Type>xs:dateTime</v8:Type><v8:DateQualifiers><v8:DateFractions>DateTime</v8:DateFractions></v8:DateQualifiers></Type>\r
\t\t\t\t\t<NameInDataSource>updated_at</NameInDataSource>\r
\t\t\t\t\t<ReadOnly>false</ReadOnly>\r
\t\t\t\t\t<AllowNull>true</AllowNull>\r
\t\t\t\t</Properties>\r
\t\t\t</Field>\r
\t\t</ChildObjects>\r
\t</Table>\r
</MetaDataObject>`;

const EDT_MDO_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:ExternalDataSource xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="99999999-9999-4999-8999-999999999999">
  <name>EdtSource</name>
  <synonym><key>ru</key><value>EDT Источник</value></synonym>
  <comment>From EDT</comment>
  <dataLockControlMode>Managed</dataLockControlMode>
  <tables uuid="88888888-8888-4888-8888-888888888888">
    <name>Orders</name>
    <tableType>Table</tableType>
    <nameInDataSource>orders</nameInDataSource>
    <tableDataType>ObjectData</tableDataType>
    <keyFields>ExternalDataSource.EdtSource.Table.Orders.Field.Id</keyFields>
    <fields uuid="77777777-7777-4777-8777-777777777777">
      <name>Id</name>
      <nameInDataSource>id</nameInDataSource>
      <type><types>xs:string</types></type>
    </fields>
    <fields uuid="66666666-6666-4666-8666-666666666666">
      <name>RefField</name>
      <nameInDataSource>ref_id</nameInDataSource>
      <type><types>CatalogRef.Partners</types></type>
    </fields>
  </tables>
  <functions uuid="55555555-5555-4555-8555-555555555555">
    <name>GetVersion</name>
    <expressionInDataSource>db_version()</expressionInDataSource>
  </functions>
  <cubes uuid="44444444-4444-4444-8444-444444444444">
    <name>SalesCube</name>
  </cubes>
</mdclass:ExternalDataSource>`;

suite('ExternalDataSource editor (Issue #31 Slice 4)', () => {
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

  function makeRootDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-eds-'));
    fs.writeFileSync(
      path.join(dir, 'Configuration.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name></Properties><ChildObjects/></Configuration></MetaDataObject>',
      'utf8',
    );
    tempDirs.push(dir);
    return dir;
  }

  test('parses real WMS FormatSamples skRFID.xml + wms_datamatrix.xml and round-trips losslessly', () => {
    if (!fs.existsSync(WMS_SKRFID_XML_PATH) || !fs.existsSync(WMS_DATAMATRIX_XML_PATH)) {
      return;
    }
    const snapshot = loadExternalDataSourceFromDisk(WMS_SKRFID_XML_PATH);
    assert.strictEqual(snapshot.model.mode, 'editable');
    assert.strictEqual(snapshot.model.format, 'designer');
    assert.strictEqual(snapshot.model.name, 'skRFID');
    assert.strictEqual(snapshot.model.tables.length, 1);
    const tbl = snapshot.model.tables[0];
    assert.strictEqual(tbl.name, 'wms_datamatrix');
    assert.deepStrictEqual(tbl.keyFields, ['epc']);
    assert.strictEqual(tbl.fields.length, 6);
    assert.strictEqual(tbl.fields[0].type.kind, 'simple');
    assert.strictEqual(tbl.fields[0].type.primitiveType, 'xs:decimal');
    assert.strictEqual(validateExternalDataSourceModel(snapshot.model).filter((d) => d.severity === 'error').length, 0);

    const nextRoot = serializeExternalDataSourceRootDesignerXml(snapshot.model, snapshot.rootXml);
    const nextTable = serializeExternalDataSourceTableDesignerXml(
      snapshot.model.name,
      tbl,
      snapshot.tableXmlByName.get(tbl.name),
    );
    assert.ok(nextRoot.includes('ExternalDataSourceManager.skRFID'));
    assert.ok(nextRoot.includes('<Table>wms_datamatrix</Table>'));
    assert.ok(nextTable.includes('ExternalDataSourceTableRecordManager.skRFID.wms_datamatrix'));
    assert.ok(nextTable.includes('<InputByString>'));
  });

  test('preserves Cube, unknown properties, unrepresentable composite types, BOM/EOL, and flags missing table files', () => {
    const model = parseExternalDataSourceBundle(
      ROOT_WITH_CUBE_AND_CUSTOM_XML,
      new Map([['Items', TABLE_WITH_OPAQUE_FIELD_XML]]),
      'C:/cfg/ExternalDataSources/WarehouseDb.xml',
    );
    assert.strictEqual(model.tables.length, 2);
    assert.strictEqual(model.tables[1].missingFile, true);
    assert.strictEqual(model.functions.length, 1);
    assert.ok(model.unrepresentableItems.some((i) => i.xmlTag === 'Cube'));
    assert.ok(model.unrepresentableItems.some((i) => i.xmlTag === 'Characteristics'));
    assert.ok(model.unrepresentableItems.some((i) => i.location === 'Table.Items.Field.Title'));
    assert.ok(model.unrepresentableItems.some((i) => i.location === 'Table.MissingRef'));

    const updated: ExternalDataSourceModel = {
      ...model,
      comment: 'Updated comment',
      tables: model.tables.map((t) =>
        t.name === 'Items' ? { ...t, comment: 'Table updated' } : t,
      ),
    };
    const nextRoot = serializeExternalDataSourceRootDesignerXml(updated, ROOT_WITH_CUBE_AND_CUSTOM_XML);
    const nextTable = serializeExternalDataSourceTableDesignerXml('WarehouseDb', updated.tables[0], TABLE_WITH_OPAQUE_FIELD_XML);
    assert.strictEqual(nextRoot.charCodeAt(0), 0xfeff);
    assert.ok(nextRoot.includes('<CustomEdsProp>KeepMe</CustomEdsProp>'));
    assert.ok(nextRoot.includes('<Cube>SalesCube</Cube>'));
    assert.ok(nextRoot.includes('<v8:lang>en</v8:lang>'));
    assert.ok(nextRoot.includes('<Comment>Updated comment</Comment>'));
    assert.strictEqual(nextTable.charCodeAt(0), 0xfeff);
    assert.ok(nextTable.includes('<CustomTableProp>KeepTable</CustomTableProp>'));
    assert.ok(nextTable.includes('<v8:Type>cfg:CatalogRef.Goods</v8:Type>'), 'unrepresentable field type must survive verbatim');
    assert.ok(nextTable.includes('<Characteristics>'));
  });

  test('commits multi-file edits atomically (create table, update field, delete table), supports dryRun and CAS conflicts', async () => {
    const root = makeRootDir();
    const edsPath = path.join(root, 'ExternalDataSources', 'WarehouseDb.xml');
    const itemsPath = path.join(root, 'ExternalDataSources', 'WarehouseDb', 'Tables', 'Items.xml');
    fs.mkdirSync(path.dirname(itemsPath), { recursive: true });
    fs.writeFileSync(edsPath, ROOT_WITH_CUBE_AND_CUSTOM_XML.replace('\t\t\t<Table>MissingRef</Table>\r\n', ''), 'utf8');
    fs.writeFileSync(itemsPath, TABLE_WITH_OPAQUE_FIELD_XML, 'utf8');

    const initial = loadExternalDataSourceFromDisk(edsPath);
    const withNewTable: ExternalDataSourceModel = {
      ...initial.model,
      tables: [
        ...initial.model.tables,
        {
          id: '',
          name: 'Events',
          synonyms: [],
          comment: 'New table',
          tableType: 'Expression',
          nameInDataSource: '',
          expressionInDataSource: 'SELECT id, ok FROM events',
          tableDataType: 'NonobjectData',
          keyFields: [],
          presentationField: '',
          parentField: '',
          readOnly: true,
          transactionsIsolationLevel: 'ReadCommitted',
          dataLockControlMode: 'Managed',
          fields: [
            {
              id: '', name: 'Id', synonyms: [], comment: '', nameInDataSource: 'id',
              readOnly: true, allowNull: false,
              type: { kind: 'simple', rawTypes: ['xs:decimal'], primitiveType: 'xs:decimal', numberDigits: 10, numberFractionDigits: 0, numberAllowedSign: 'Nonnegative' },
            },
            {
              id: '', name: 'Ok', synonyms: [], comment: '', nameInDataSource: 'ok',
              readOnly: false, allowNull: false,
              type: { kind: 'simple', rawTypes: ['xs:boolean'], primitiveType: 'xs:boolean' },
            },
          ],
        },
      ],
    };

    const dry = await planAndCommitExternalDataSource(edsPath, withNewTable, {
      kind: 'test.eds.dry',
      expectedRev: initial.rev,
      dryRun: true,
    });
    assert.strictEqual(dry.status, 'dryRun');
    assert.strictEqual(dry.changed, true);
    const eventsPath = resolveExternalDataSourceTableFilePath(edsPath, 'WarehouseDb', 'Events');
    assert.strictEqual(fs.existsSync(eventsPath), false, 'dryRun must not create Events.xml');

    const conflict = await planAndCommitExternalDataSource(edsPath, withNewTable, {
      kind: 'test.eds.conflict',
      expectedRev: 'wrong-rev',
    });
    assert.strictEqual(conflict.status, 'conflict');

    const committed = await planAndCommitExternalDataSource(edsPath, withNewTable, {
      kind: 'test.eds.create',
      expectedRev: initial.rev,
    });
    assert.strictEqual(committed.status, 'committed');
    assert.ok(fs.existsSync(eventsPath));
    const eventsXml = fs.readFileSync(eventsPath, 'utf8');
    assert.ok(eventsXml.includes('ExternalDataSourceTableManager.WarehouseDb.Events'));
    assert.ok(eventsXml.includes('ExternalDataSourceTableRecordManager.WarehouseDb.Events'));
    assert.ok(eventsXml.includes('<TableType>Expression</TableType>'));

    // Now delete Items table — file should be removed and root ref cleared
    const withoutItems: ExternalDataSourceModel = {
      ...committed.model!,
      tables: committed.model!.tables.filter((t) => t.name === 'Events'),
    };
    const deleted = await planAndCommitExternalDataSource(edsPath, withoutItems, {
      kind: 'test.eds.delete',
      expectedRev: committed.rev,
    });
    assert.strictEqual(deleted.status, 'committed');
    assert.strictEqual(fs.existsSync(itemsPath), false);
    assert.strictEqual(fs.readFileSync(edsPath, 'utf8').includes('<Table>Items</Table>'), false);

    // Path traversal protection
    assert.throws(() => resolveExternalDataSourceTableFilePath(edsPath, 'WarehouseDb', '../evil'));
  });

  test('parses EDT .mdo as readonly with Designer↔EDT mapping and rejects writes', async () => {
    const root = makeRootDir();
    const mdoPath = path.join(root, 'src', 'ExternalDataSources', 'EdtSource', 'EdtSource.mdo');
    fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
    fs.writeFileSync(mdoPath, EDT_MDO_SAMPLE, 'utf8');

    const snap = loadExternalDataSourceFromDisk(mdoPath);
    assert.strictEqual(snap.model.mode, 'readonly');
    assert.strictEqual(snap.model.format, 'edt-xmi');
    assert.strictEqual(snap.model.formatMapping.storageLayout, 'inline-mdo');
    assert.ok(snap.model.unrepresentableItems.some((i) => i.xmlTag === 'cubes'));
    assert.ok(snap.model.unrepresentableItems.some((i) => i.location === 'Table.Orders.Field.RefField'));
    assert.ok(snap.model.formatMapping.entries.some((e) => e.designerPath.includes('Tables/Orders.xml')));

    const saveAttempt = await planAndCommitExternalDataSource(mdoPath, snap.model, { kind: 'test.eds.ro' });
    assert.strictEqual(saveAttempt.status, 'error');
    assert.strictEqual(saveAttempt.code, 'READONLY_TARGET');
  });

  test('validator covers invalid names, missing targets, key fields, decimal/string bounds, and summary formatting', () => {
    const base = parseExternalDataSourceBundle(
      ROOT_WITH_CUBE_AND_CUSTOM_XML,
      new Map([['Items', TABLE_WITH_OPAQUE_FIELD_XML]]),
    );
    const bad: ExternalDataSourceModel = {
      ...base,
      name: '123-bad',
      tables: [
        {
          id: '', name: 'Bad Table', synonyms: [], comment: '', tableType: 'Table',
          nameInDataSource: '', expressionInDataSource: 'SELECT 1', tableDataType: 'ObjectData',
          keyFields: ['NoSuchKey'], presentationField: 'NoPres', parentField: 'NoParent',
          readOnly: false, transactionsIsolationLevel: 'Auto', dataLockControlMode: 'Automatic',
          fields: [
            {
              id: '', name: 'S', synonyms: [], comment: '', nameInDataSource: '',
              readOnly: false, allowNull: false,
              type: { kind: 'simple', rawTypes: ['xs:string'], primitiveType: 'xs:string', stringLength: -1 },
            },
            {
              id: '', name: 'N', synonyms: [], comment: '', nameInDataSource: 'dup',
              readOnly: false, allowNull: false,
              type: { kind: 'simple', rawTypes: ['xs:decimal'], primitiveType: 'xs:decimal', numberDigits: 40, numberFractionDigits: 50 },
            },
            {
              id: '', name: 'N2', synonyms: [], comment: '', nameInDataSource: 'dup',
              readOnly: false, allowNull: false,
              type: { kind: 'simple', rawTypes: ['xs:boolean'], primitiveType: 'xs:boolean' },
            },
          ],
        },
        {
          id: '', name: 'ExprEmpty', synonyms: [], comment: '', tableType: 'Expression',
          nameInDataSource: '', expressionInDataSource: '', tableDataType: 'NonobjectData',
          keyFields: [], presentationField: '', parentField: '',
          readOnly: false, transactionsIsolationLevel: 'Auto', dataLockControlMode: 'Automatic',
          fields: [],
        },
      ],
      functions: [
        { id: '', name: 'Fn1', synonyms: [], comment: '', expressionInDataSource: '' },
        { id: '', name: 'fn1', synonyms: [], comment: '', expressionInDataSource: 'x()' },
      ],
    };
    const diags = validateExternalDataSourceModel(bad);
    const codes = new Set(diags.map((d) => d.code));
    assert.ok(codes.has('INVALID_SOURCE_NAME'));
    assert.ok(codes.has('INVALID_TABLE_NAME'));
    assert.ok(codes.has('TABLE_NAME_IN_SOURCE_REQUIRED'));
    assert.ok(codes.has('TABLE_EXPRESSION_UNUSED'));
    assert.ok(codes.has('TABLE_EXPRESSION_REQUIRED'));
    assert.ok(codes.has('UNKNOWN_KEY_FIELD'));
    assert.ok(codes.has('UNKNOWN_PRESENTATION_FIELD'));
    assert.ok(codes.has('UNKNOWN_PARENT_FIELD'));
    assert.ok(codes.has('FIELD_NAME_IN_SOURCE_REQUIRED'));
    assert.ok(codes.has('INVALID_STRING_LENGTH'));
    assert.ok(codes.has('INVALID_NUMBER_DIGITS'));
    assert.ok(codes.has('INVALID_NUMBER_FRACTION'));
    assert.ok(codes.has('DUPLICATE_FIELD_SOURCE_NAME'));
    assert.ok(codes.has('FUNCTION_TARGET_EMPTY'));
    assert.ok(codes.has('DUPLICATE_FUNCTION_NAME'));

    const summary = formatExternalDataSourceSummary(base);
    assert.ok(summary.includes('ExternalDataSource: WarehouseDb'));
    assert.ok(summary.includes('Unrepresentable/Preserved'));
  });

  test('ExternalDataSourceEditorProvider renders safe DOM HTML, handles save, stale generation, openXml, openTableXml, and copySchema', async () => {
    const root = makeRootDir();
    const edsPath = path.join(root, 'ExternalDataSources', 'WarehouseDb.xml');
    const itemsPath = path.join(root, 'ExternalDataSources', 'WarehouseDb', 'Tables', 'Items.xml');
    fs.mkdirSync(path.dirname(itemsPath), { recursive: true });
    fs.writeFileSync(edsPath, ROOT_WITH_CUBE_AND_CUSTOM_XML.replace('\t\t\t<Table>MissingRef</Table>\r\n', ''), 'utf8');
    fs.writeFileSync(itemsPath, TABLE_WITH_OPAQUE_FIELD_XML, 'utf8');

    let messageListener: ((msg: unknown) => void) | undefined;
    const posted: unknown[] = [];
    const saveWaiters: Array<(m: { type: string; ok: boolean }) => void> = [];
    const waitForNextSave = (): Promise<{ type: string; ok: boolean }> =>
      new Promise((resolve) => { saveWaiters.push(resolve); });
    const openedUris: string[] = [];
    let clipboardText = '';
    const origCreatePanel = vscode.window.createWebviewPanel;
    const origExecuteCommand = vscode.commands.executeCommand;
    const origClipboard = vscode.env.clipboard;

    (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = () => ({
      title: '',
      reveal: () => undefined,
      dispose: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: {
        html: '',
        cspSource: 'vscode-webview:',
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          messageListener = cb;
          return { dispose: () => undefined };
        },
        postMessage: async (m: unknown) => {
          posted.push(m);
          const rec = m as { type?: string; ok?: boolean };
          if (rec?.type === 'saveResult' && saveWaiters.length > 0) {
            saveWaiters.shift()!({ type: rec.type, ok: Boolean(rec.ok) });
          }
          return true;
        },
      },
    });
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (cmd: string, uri?: vscode.Uri) => {
      if (cmd === 'vscode.open' && uri) {
        openedUris.push(uri.fsPath);
      }
      return undefined;
    };
    (vscode.env as unknown as Record<string, unknown>).clipboard = {
      writeText: async (text: string) => { clipboardText = text; },
      readText: async () => clipboardText,
    };

    try {
      const htmlPath = path.join(REPO_ROOT, 'src', 'externalDataSourceEditor', 'externalDataSourceWebview.html');
      const rawHtml = fs.readFileSync(htmlPath, 'utf8');
      assert.strictEqual(rawHtml.includes('innerHTML'), false, 'webview HTML must never use innerHTML');

      const provider = new ExternalDataSourceEditorProvider(createFakeExtensionContext());
      const node: TreeNode = {
        id: 'eds', name: 'WarehouseDb', type: MetadataType.ExternalDataSource, properties: { name: 'WarehouseDb' }, filePath: edsPath,
      };
      await provider.show(node, 'Items');
      const gen = provider.sessionGeneration;
      assert.ok(messageListener);

      messageListener!({ type: 'openXml' });
      messageListener!({ type: 'openTableXml', tableName: 'Items' });
      messageListener!({ type: 'openTableXml', tableName: 'DoesNotExist' });
      messageListener!({ type: 'copySchema' });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(openedUris.some((p) => p.endsWith('WarehouseDb.xml')));
      assert.ok(openedUris.some((p) => p.endsWith('Items.xml')));
      assert.ok(clipboardText.includes('WarehouseDb'));

      const snap = loadExternalDataSourceFromDisk(edsPath);
      // Stale generation and stale path ignored
      messageListener!({ type: 'save', model: snap.model, filePath: edsPath, generation: gen + 99 });
      messageListener!({ type: 'save', model: snap.model, filePath: 'C:/other/WarehouseDb.xml', generation: gen });
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(posted.length, 0);

      // Validation error save rejected cleanly
      const invalidWait = waitForNextSave();
      messageListener!({
        type: 'save',
        model: { ...snap.model, name: '123-bad' },
        filePath: edsPath,
        generation: gen,
      });
      const invalidRes = await invalidWait;
      assert.strictEqual(invalidRes.ok, false);

      // Valid save commits via MutationPlanExecutor
      const validWait = waitForNextSave();
      messageListener!({
        type: 'save',
        model: { ...snap.model, comment: 'SavedFromUi' },
        filePath: edsPath,
        generation: gen,
      });
      const last = await validWait;
      assert.strictEqual(last.type, 'saveResult');
      assert.strictEqual(last.ok, true);
      assert.ok(fs.readFileSync(edsPath, 'utf8').includes('<Comment>SavedFromUi</Comment>'));

      // Re-opening on readonly EDT .mdo rejects save
      const mdoPath = path.join(root, 'src', 'ExternalDataSources', 'EdtSource', 'EdtSource.mdo');
      fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
      fs.writeFileSync(mdoPath, EDT_MDO_SAMPLE, 'utf8');
      await provider.show({
        id: 'edt', name: 'EdtSource', type: MetadataType.ExternalDataSource, properties: { name: 'EdtSource' }, filePath: mdoPath,
      });
      const roGen = provider.sessionGeneration;
      const roSnap = loadExternalDataSourceFromDisk(mdoPath);
      const roWait = waitForNextSave();
      messageListener!({ type: 'save', model: roSnap.model, filePath: mdoPath, generation: roGen });
      const roRes = await roWait;
      assert.strictEqual(roRes.ok, false);

      provider.dispose();
    } finally {
      (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = origCreatePanel;
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = origExecuteCommand;
      (vscode.env as unknown as Record<string, unknown>).clipboard = origClipboard;
    }
  });
});
