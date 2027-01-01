import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  TaskEditorProvider,
  formatTaskAddressingSummary,
  inspectTaskAddressingWorkspaceContext,
  loadTaskFromDisk,
  parseTaskXml,
  planAndCommitTask,
  serializeTaskDesignerXml,
  validateTaskModel,
  type TaskModel,
} from '../../src/taskEditor';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const UH_TASK_MAIN = path.join(REPO_ROOT, 'FormatSamples', 'uh', 'Tasks', 'ЗадачаИсполнителя.xml');
const UH_TASK_BUDGET = path.join(REPO_ROOT, 'FormatSamples', 'uh', 'Tasks', 'БюджетнаяЗадача.xml');

const TASK_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">\r
\t<Task uuid="11111111-1111-4111-8111-111111111111">\r
\t\t<InternalInfo/>\r
\t\t<Properties>\r
\t\t\t<Name>WorkTask</Name>\r
\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Рабочая задача</v8:content></v8:item></Synonym>\r
\t\t\t<Comment>OldTask</Comment>\r
\t\t\t<Addressing>InformationRegister.Assignees</Addressing>\r
\t\t\t<MainAddressingAttribute>Task.WorkTask.AddressingAttribute.Executor</MainAddressingAttribute>\r
\t\t\t<CurrentPerformer>SessionParameter.CurrentUser</CurrentPerformer>\r
\t\t\t<TaskNumberAutoPrefix>BusinessProcessNumber</TaskNumberAutoPrefix>\r
\t\t\t<CustomTaskProp>KeepTask</CustomTaskProp>\r
\t\t</Properties>\r
\t\t<ChildObjects>\r
\t\t\t<AddressingAttribute uuid="22222222-2222-4222-8222-222222222222">\r
\t\t\t\t<Properties>\r
\t\t\t\t\t<Name>Executor</Name>\r
\t\t\t\t\t<Synonym/>\r
\t\t\t\t\t<Comment/>\r
\t\t\t\t\t<Type><v8:Type>cfg:CatalogRef.Users</v8:Type></Type>\r
\t\t\t\t\t<FillChecking>DontCheck</FillChecking>\r
\t\t\t\t\t<Indexing>Index</Indexing>\r
\t\t\t\t\t<AddressingDimension>InformationRegister.Assignees.Dimension.Executor</AddressingDimension>\r
\t\t\t\t\t<FullTextSearch>Use</FullTextSearch>\r
\t\t\t\t\t<DataHistory>Use</DataHistory>\r
\t\t\t\t</Properties>\r
\t\t\t</AddressingAttribute>\r
\t\t\t<Attribute uuid="33333333-3333-4333-8333-333333333333">\r
\t\t\t\t<Properties><Name>KeepAttr</Name></Properties>\r
\t\t\t</Attribute>\r
\t\t</ChildObjects>\r
\t</Task>\r
</MetaDataObject>`;

const REGISTER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
  <InformationRegister uuid="44444444-4444-4444-8444-444444444444">
    <Properties><Name>Assignees</Name></Properties>
    <ChildObjects>
      <Dimension uuid="55555555-5555-4555-8555-555555555555">
        <Properties>
          <Name>Executor</Name>
          <Type><v8:Type>cfg:CatalogRef.Users</v8:Type></Type>
        </Properties>
      </Dimension>
      <Dimension uuid="66666666-6666-4666-8666-666666666666">
        <Properties>
          <Name>Role</Name>
          <Type><v8:Type>cfg:CatalogRef.Roles</v8:Type></Type>
        </Properties>
      </Dimension>
    </ChildObjects>
  </InformationRegister>
</MetaDataObject>`;

const SESSION_PARAM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
  <SessionParameter uuid="77777777-7777-4777-8777-777777777777">
    <Properties>
      <Name>CurrentUser</Name>
      <Type><v8:Type>cfg:CatalogRef.Users</v8:Type></Type>
    </Properties>
  </SessionParameter>
</MetaDataObject>`;

const EDT_TASK_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Task xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="88888888-8888-4888-8888-888888888888">
  <name>EdtTask</name>
  <synonym><key>ru</key><value>EDT Задача</value></synonym>
  <addressing>InformationRegister.Assignees</addressing>
  <mainAddressingAttribute>Task.EdtTask.AddressingAttribute.Executor</mainAddressingAttribute>
  <currentPerformer>SessionParameter.CurrentUser</currentPerformer>
  <addressingAttributes uuid="99999999-9999-4999-8999-999999999999">
    <name>Executor</name>
    <type><types>CatalogRef.Users</types></type>
    <addressingDimension>InformationRegister.Assignees.Dimension.Executor</addressingDimension>
  </addressingAttributes>
</mdclass:Task>`;

suite('Task addressing editor (Issue #31 Slice 6)', () => {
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

  function makeWorkspaceConfig(): { root: string; taskPath: string; regPath: string; spPath: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-task-'));
    tempDirs.push(root);
    fs.writeFileSync(
      path.join(root, 'Configuration.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name></Properties><ChildObjects/></Configuration></MetaDataObject>',
      'utf8',
    );
    const taskPath = path.join(root, 'Tasks', 'WorkTask.xml');
    const regPath = path.join(root, 'InformationRegisters', 'Assignees.xml');
    const spPath = path.join(root, 'SessionParameters', 'CurrentUser.xml');
    fs.mkdirSync(path.dirname(taskPath), { recursive: true });
    fs.mkdirSync(path.dirname(regPath), { recursive: true });
    fs.mkdirSync(path.dirname(spPath), { recursive: true });
    fs.writeFileSync(taskPath, TASK_XML, 'utf8');
    fs.writeFileSync(regPath, REGISTER_XML, 'utf8');
    fs.writeFileSync(spPath, SESSION_PARAM_XML, 'utf8');
    return { root, taskPath, regPath, spPath };
  }

  test('parses real UH Task fixtures (ЗадачаИсполнителя, БюджетнаяЗадача) and preserves TypeSet, StandardAttributes, and non-addressing children', () => {
    for (const fp of [UH_TASK_MAIN, UH_TASK_BUDGET]) {
      if (!fs.existsSync(fp)) {
        continue;
      }
      const raw = fs.readFileSync(fp, 'utf8');
      const model = parseTaskXml(raw, fp);
      assert.strictEqual(model.mode, 'editable');
      assert.ok(model.addressing.startsWith('InformationRegister.'));
      assert.ok(model.addressingAttributes.length >= 1);
      const out = serializeTaskDesignerXml(model, raw);
      if (raw.includes('<v8:TypeSet>')) {
        assert.ok(out.includes('<v8:TypeSet>'), 'must preserve TypeSet verbatim');
      }
      if (raw.includes('<StandardAttributes>')) {
        assert.ok(out.includes('<StandardAttributes>'), 'must preserve StandardAttributes');
      }
    }
  });

  test('validates all addressing rules including cross-object register dimension and session parameter checks', () => {
    const { taskPath } = makeWorkspaceConfig();
    const ctx = inspectTaskAddressingWorkspaceContext(taskPath);
    assert.strictEqual(ctx.registers.length, 1);
    assert.strictEqual(ctx.sessionParameters.length, 1);

    const ok = loadTaskFromDisk(taskPath);
    assert.deepStrictEqual(validateTaskModel(ok.model), []);

    const bad: TaskModel = {
      ...ok.model,
      addressing: 'Catalog.NotARegister',
      currentPerformer: 'BadParam',
      mainAddressingAttribute: '',
      addressingAttributes: [
        {
          id: '', name: '123bad', synonyms: [], comment: '', rawTypes: [],
          typeEditable: true, addressingDimension: 'InformationRegister.Other.Dimension.X',
          indexing: 'DontIndex', fillChecking: 'DontCheck', fullTextSearch: 'Use', dataHistory: 'Use',
        },
      ],
    };
    const codes1 = new Set(validateTaskModel(bad).map((d) => d.code));
    assert.ok(codes1.has('INVALID_ADDRESSING_REGISTER'));
    assert.ok(codes1.has('INVALID_CURRENT_PERFORMER'));
    assert.ok(codes1.has('CURRENT_PERFORMER_REQUIRES_MAIN_ATTR'));
    assert.ok(codes1.has('INVALID_ATTR_NAME'));
    assert.ok(codes1.has('EMPTY_ATTR_TYPE'));

    const crossBad: TaskModel = {
      ...ok.model,
      addressing: 'InformationRegister.Assignees',
      mainAddressingAttribute: 'Executor',
      currentPerformer: 'SessionParameter.CurrentUser',
      addressingAttributes: [
        {
          id: '', name: 'Executor', synonyms: [], comment: '', rawTypes: ['xs:string'],
          typeEditable: true, addressingDimension: 'InformationRegister.Assignees.Dimension.NoSuchDim',
          indexing: 'Index', fillChecking: 'DontCheck', fullTextSearch: 'Use', dataHistory: 'Use',
        },
        {
          id: '', name: 'Dup', synonyms: [], comment: '', rawTypes: ['xs:string'],
          typeEditable: true, addressingDimension: 'InformationRegister.Assignees.Dimension.NoSuchDim',
          indexing: 'DontIndex', fillChecking: 'DontCheck', fullTextSearch: 'Use', dataHistory: 'Use',
        },
        {
          id: '', name: 'Mismatch', synonyms: [], comment: '', rawTypes: ['xs:decimal'],
          typeEditable: true, addressingDimension: 'InformationRegister.Assignees.Dimension.Role',
          indexing: 'DontIndex', fillChecking: 'DontCheck', fullTextSearch: 'Use', dataHistory: 'Use',
        },
      ],
    };
    const codes2 = new Set(validateTaskModel(crossBad).map((d) => d.code));
    assert.ok(codes2.has('UNKNOWN_REGISTER_DIMENSION'));
    assert.ok(codes2.has('DUPLICATE_ADDRESSING_DIMENSION'));
    assert.ok(codes2.has('DIMENSION_TYPE_MISMATCH'));
    assert.ok(codes2.has('PERFORMER_TYPE_MISMATCH'));

    const missingRefs: TaskModel = {
      ...ok.model,
      addressing: 'InformationRegister.MissingReg',
      currentPerformer: 'SessionParameter.MissingParam',
      mainAddressingAttribute: 'MissingMain',
    };
    const codes3 = new Set(validateTaskModel(missingRefs).map((d) => d.code));
    assert.ok(codes3.has('MISSING_ADDRESSING_REGISTER'));
    assert.ok(codes3.has('MISSING_CURRENT_PERFORMER_PARAM'));
    assert.ok(codes3.has('MAIN_ATTR_UNKNOWN'));

    const summary = formatTaskAddressingSummary(ok.model);
    assert.ok(summary.includes('Task: WorkTask'));
    assert.ok(summary.includes('InformationRegister.Assignees'));
  });

  test('commits addressing changes losslessly via MutationPlan, handles dryRun/CAS conflicts, and rejects EDT readonly', async () => {
    const { root, taskPath } = makeWorkspaceConfig();
    const initial = loadTaskFromDisk(taskPath);
    const nextModel: TaskModel = {
      ...initial.model,
      comment: 'UpdatedTask',
      addressingAttributes: [
        ...initial.model.addressingAttributes,
        {
          id: '', name: 'RoleAttr', synonyms: [], comment: '', rawTypes: ['cfg:CatalogRef.Roles'],
          typeEditable: true, addressingDimension: 'InformationRegister.Assignees.Dimension.Role',
          indexing: 'Index', fillChecking: 'ShowError', fullTextSearch: 'Use', dataHistory: 'Use',
        },
      ],
    };
    const dry = await planAndCommitTask(taskPath, nextModel, { kind: 'test.task.dry', expectedRev: initial.rev, dryRun: true });
    assert.strictEqual(dry.status, 'dryRun');
    assert.strictEqual(dry.changed, true);
    assert.strictEqual(fs.readFileSync(taskPath, 'utf8'), initial.xml);

    const conflict = await planAndCommitTask(taskPath, nextModel, { kind: 'test.task.conflict', expectedRev: 'stale' });
    assert.strictEqual(conflict.status, 'conflict');

    const saved = await planAndCommitTask(taskPath, nextModel, { kind: 'test.task.save', expectedRev: initial.rev });
    assert.strictEqual(saved.status, 'committed');
    const disk = fs.readFileSync(taskPath, 'utf8');
    assert.strictEqual(disk.charCodeAt(0), 0xfeff);
    assert.ok(disk.includes('<CustomTaskProp>KeepTask</CustomTaskProp>'));
    assert.ok(disk.includes('<Name>KeepAttr</Name>'));
    assert.ok(disk.includes('<Name>RoleAttr</Name>'));
    assert.ok(disk.includes('InformationRegister.Assignees.Dimension.Role'));

    const mdoPath = path.join(root, 'src', 'Tasks', 'EdtTask', 'EdtTask.mdo');
    fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
    fs.writeFileSync(mdoPath, EDT_TASK_MDO, 'utf8');
    const ro = loadTaskFromDisk(mdoPath);
    assert.strictEqual(ro.model.mode, 'readonly');
    assert.strictEqual((await planAndCommitTask(mdoPath, ro.model, { kind: 'test.task.ro' })).code, 'READONLY_TARGET');
    assert.throws(() => parseTaskXml('<Wrong/>'));
  });

  test('TaskEditorProvider renders safe DOM HTML, handles save deterministically, stale guards, and custom actions', async () => {
    const { taskPath } = makeWorkspaceConfig();
    let listener: ((msg: unknown) => void) | undefined;
    let resolveSave: ((m: { type: string; ok: boolean }) => void) | undefined;
    const savePromise = new Promise<{ type: string; ok: boolean }>((resolve) => { resolveSave = resolve; });
    const opened: string[] = [];
    let clip = '';
    const origCreate = vscode.window.createWebviewPanel;
    const origExec = vscode.commands.executeCommand;
    const origClip = vscode.env.clipboard;

    (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = () => ({
      title: '', reveal: () => undefined, dispose: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: {
        html: '', cspSource: 'vscode-webview:',
        onDidReceiveMessage: (cb: (m: unknown) => void) => { listener = cb; return { dispose: () => undefined }; },
        postMessage: async (m: unknown) => {
          const rec = m as { type?: string; ok?: boolean };
          if (rec?.type === 'saveResult' && resolveSave) {
            resolveSave({ type: rec.type, ok: Boolean(rec.ok) });
          }
          return true;
        },
      },
    });
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (cmd: string, uri?: vscode.Uri) => {
      if (cmd === 'vscode.open' && uri) { opened.push(uri.fsPath); }
      return undefined;
    };
    (vscode.env as unknown as Record<string, unknown>).clipboard = {
      writeText: async (t: string) => { clip = t; }, readText: async () => clip,
    };

    try {
      const html = fs.readFileSync(path.join(REPO_ROOT, 'src', 'taskEditor', 'taskWebview.html'), 'utf8');
      assert.strictEqual(html.includes('innerHTML'), false);
      const provider = new TaskEditorProvider(createFakeExtensionContext());
      const node: TreeNode = { id: 't', name: 'WorkTask', type: MetadataType.Task, properties: { name: 'WorkTask' }, filePath: taskPath };
      await provider.show(node);
      const gen = provider.sessionGeneration;

      listener!({ type: 'openXml' });
      listener!({ type: 'openRegisterXml', ref: 'InformationRegister.Assignees' });
      listener!({ type: 'openSessionParamXml', ref: 'SessionParameter.CurrentUser' });
      listener!({ type: 'copyAddressing' });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(opened.some((p) => p.endsWith('WorkTask.xml')));
      assert.ok(opened.some((p) => p.endsWith('Assignees.xml')));
      assert.ok(opened.some((p) => p.endsWith('CurrentUser.xml')));
      assert.ok(clip.includes('WorkTask'));

      const snap = loadTaskFromDisk(taskPath);
      listener!({ type: 'save', model: snap.model, filePath: taskPath, generation: gen + 5 });
      listener!({ type: 'save', model: { ...snap.model, comment: 'SavedTask' }, filePath: taskPath, generation: gen });
      const res = await savePromise;
      assert.strictEqual(res.ok, true);
      assert.ok(fs.readFileSync(taskPath, 'utf8').includes('<Comment>SavedTask</Comment>'));
      provider.dispose();
    } finally {
      (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = origCreate;
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = origExec;
      (vscode.env as unknown as Record<string, unknown>).clipboard = origClip;
    }
  });
});
