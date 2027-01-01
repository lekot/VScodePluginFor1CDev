import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  BusinessProcessEditorProvider,
  analyzeBusinessProcessBranches,
  buildBusinessProcessHandlerStub,
  formatBusinessProcessSummary,
  inspectBusinessProcessHandlers,
  loadBusinessProcessFromDisk,
  openOrCreateBusinessProcessHandler,
  parseBusinessProcessBundle,
  parseFlowchartXml,
  planAndCommitBusinessProcess,
  resolveBusinessProcessModulePath,
  serializeBusinessProcessRootDesignerXml,
  serializeFlowchartDesignerXml,
  validateBusinessProcessModel,
  type BusinessProcessModel,
} from '../../src/businessProcessEditor';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const UH_BP_DIR = path.join(REPO_ROOT, 'FormatSamples', 'uh', 'BusinessProcesses');

const MINIMAL_BP_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20">\r
\t<BusinessProcess uuid="aaaaaaaa-1111-4111-8111-111111111111">\r
\t\t<InternalInfo/>\r
\t\t<Properties>\r
\t\t\t<Name>Approval</Name>\r
\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Согласование</v8:content></v8:item></Synonym>\r
\t\t\t<Comment>Initial</Comment>\r
\t\t\t<Task>Task.ApprovalTask</Task>\r
\t\t\t<CreateTaskInPrivilegedMode>true</CreateTaskInPrivilegedMode>\r
\t\t\t<CustomBpProp>KeepBp</CustomBpProp>\r
\t\t</Properties>\r
\t\t<ChildObjects/>\r
\t</BusinessProcess>\r
</MetaDataObject>`;

const EDT_BP_MDO = `<?xml version="1.0" encoding="UTF-8"?>
<mdclass:BusinessProcess xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="bbbbbbbb-2222-4222-8222-222222222222">
  <name>EdtFlow</name>
  <synonym><key>ru</key><value>EDT Процесс</value></synonym>
  <comment>Readonly EDT</comment>
  <task>Task.EdtTask</task>
  <routePoints uuid="cccccccc-3333-4333-8333-333333333333"><name>Review</name></routePoints>
</mdclass:BusinessProcess>`;

function makeSimpleModel(): BusinessProcessModel {
  return {
    mode: 'editable',
    format: 'designer',
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    name: 'Approval',
    synonyms: [{ lang: 'ru', content: 'Согласование' }],
    comment: 'Initial',
    taskRef: 'Task.ApprovalTask',
    createTaskInPrivilegedMode: true,
    hasFlowchartFile: true,
    routePoints: [
      { id: 1, uuid: '', kind: 'Start', name: 'Start', title: [], location: { top: 20, left: 260, bottom: 60, right: 380 }, events: [{ name: 'BeforeStart', handler: '' }] },
      { id: 2, uuid: '', kind: 'Activity', name: 'Approve', title: [], location: { top: 100, left: 240, bottom: 160, right: 400 }, taskDescription: 'Approve', explanation: 'Manager', group: false, events: [{ name: 'OnExecute', handler: 'ApproveOnExecute' }] },
      { id: 3, uuid: '', kind: 'Condition', name: 'IsOk', title: [], location: { top: 200, left: 240, bottom: 260, right: 400 }, truePortIndex: 3, falsePortIndex: 1, events: [{ name: 'ConditionCheck', handler: 'IsOkCheck' }] },
      { id: 4, uuid: '', kind: 'Processing', name: 'Apply', title: [], location: { top: 200, left: 460, bottom: 260, right: 600 }, events: [{ name: 'Processing', handler: '' }] },
      { id: 5, uuid: '', kind: 'Completion', name: 'Done', title: [], location: { top: 320, left: 260, bottom: 360, right: 380 }, events: [{ name: 'OnComplete', handler: '' }] },
    ],
    links: [
      { id: 6, name: 'L1', title: [], fromItem: 'Start', fromPortIndex: 4, toItem: 'Approve', toPortIndex: 2, decorative: false, branchKind: 'default' },
      { id: 7, name: 'L2', title: [], fromItem: 'Approve', fromPortIndex: 4, toItem: 'IsOk', toPortIndex: 2, decorative: false, branchKind: 'default' },
      { id: 8, name: 'LTrue', title: [{ lang: 'ru', content: 'Да' }], fromItem: 'IsOk', fromPortIndex: 3, toItem: 'Apply', toPortIndex: 1, decorative: false, branchKind: 'true' },
      { id: 9, name: 'LApply', title: [], fromItem: 'Apply', fromPortIndex: 4, toItem: 'Done', toPortIndex: 3, decorative: false, branchKind: 'default' },
      { id: 10, name: 'LFalse', title: [{ lang: 'ru', content: 'Нет' }], fromItem: 'IsOk', fromPortIndex: 1, toItem: 'Done', toPortIndex: 1, decorative: false, branchKind: 'false' },
    ],
    preservedItemCount: 0,
    unresolvedBranches: [],
  };
}

suite('BusinessProcess route map editor (Issue #31 Slice 5)', () => {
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1cv-bp-'));
    fs.writeFileSync(
      path.join(dir, 'Configuration.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name></Properties><ChildObjects/></Configuration></MetaDataObject>',
      'utf8',
    );
    tempDirs.push(dir);
    return dir;
  }

  test('parses real UH Flowchart.xml fixtures (Задание, ТиповаяПродажа, СогласованиеЗакупки) and preserves Decorations and AddressingAttributes', () => {
    for (const bpName of ['Задание', 'ТиповаяПродажа', 'СогласованиеЗакупки']) {
      const flowPath = path.join(UH_BP_DIR, bpName, 'Ext', 'Flowchart.xml');
      if (!fs.existsSync(flowPath)) {
        continue;
      }
      const rawXml = fs.readFileSync(flowPath, 'utf8');
      const parsed = parseFlowchartXml(rawXml);
      assert.ok(parsed.routePoints.some((p) => p.kind === 'Start'), `${bpName} must have Start`);
      assert.ok(parsed.routePoints.some((p) => p.kind === 'Completion'), `${bpName} must have Completion`);
      assert.ok(parsed.links.length > 0, `${bpName} must have links`);

      const roundTripped = serializeFlowchartDesignerXml(parsed.routePoints, parsed.links, rawXml);
      if (rawXml.includes('<AddressingAttributes>')) {
        assert.ok(roundTripped.includes('<AddressingAttributes>'), `${bpName} must preserve AddressingAttributes`);
      }
      if (rawXml.includes('<Decoration ')) {
        assert.ok(roundTripped.includes('<Decoration '), `${bpName} must preserve Decoration`);
        assert.ok(parsed.preservedItemCount > 0);
      }
      if (rawXml.includes('<ManualyMovedSegments>')) {
        assert.ok(roundTripped.includes('<ManualyMovedSegments>'));
      }
    }
  });

  test('detects unresolved branches, dangling links, unreachable points, dead ends, self-loops, and port mismatches', () => {
    const model: BusinessProcessModel = {
      ...makeSimpleModel(),
      taskRef: '',
      routePoints: [
        { id: 1, uuid: '', kind: 'Start', name: 'Start', title: [], location: { top: 0, left: 0, bottom: 40, right: 80 }, events: [] },
        { id: 2, uuid: '', kind: 'Condition', name: 'Cond', title: [], location: { top: 80, left: 0, bottom: 120, right: 80 }, truePortIndex: 3, falsePortIndex: 1, events: [] },
        { id: 3, uuid: '', kind: 'Activity', name: 'Orphan', title: [], location: { top: 160, left: 0, bottom: 200, right: 80 }, events: [{ name: 'OnExecute', handler: 'MissingProc' }] },
      ],
      links: [
        { id: 4, name: 'L1', title: [], fromItem: 'Start', fromPortIndex: 4, toItem: 'Cond', toPortIndex: 2, decorative: false, branchKind: 'default' },
        { id: 5, name: 'LBadPort', title: [], fromItem: 'Cond', fromPortIndex: 4, toItem: 'NoSuchPoint', toPortIndex: 2, decorative: false, branchKind: 'unresolved' },
        { id: 6, name: 'LWrongPort', title: [], fromItem: 'Cond', fromPortIndex: 2, toItem: 'Orphan', toPortIndex: 2, decorative: false, branchKind: 'unresolved' },
        { id: 7, name: 'LSelf', title: [], fromItem: 'Orphan', fromPortIndex: 3, toItem: 'Orphan', toPortIndex: 1, decorative: false, branchKind: 'default' },
        { id: 8, name: 'LToStart', title: [], fromItem: 'Orphan', fromPortIndex: 2, toItem: 'Start', toPortIndex: 4, decorative: false, branchKind: 'default' },
      ],
    };
    const branches = analyzeBusinessProcessBranches(model.routePoints, model.links);
    const branchKinds = new Set(branches.map((b) => b.kind));
    assert.ok(branchKinds.has('missing-completion'));
    assert.ok(branchKinds.has('missing-true-branch'));
    assert.ok(branchKinds.has('missing-false-branch'));
    assert.ok(branchKinds.has('dangling-link'));
    assert.ok(branchKinds.has('unmatched-condition-port'));

    const diags = validateBusinessProcessModel(model, new Set());
    const codes = new Set(diags.map((d) => d.code));
    assert.ok(codes.has('DANGLING_LINK'));
    assert.ok(codes.has('SELF_LOOP_LINK'));
    assert.ok(codes.has('INCOMING_TO_START'));
    assert.ok(codes.has('MISSING_TASK_REFERENCE'));
    assert.ok(codes.has('MISSING_BSL_HANDLER'));
    assert.ok(codes.has('CONDITION_UNRESOLVED_TRUE_BRANCH'));
    assert.ok(codes.has('CONDITION_UNRESOLVED_FALSE_BRANCH'));

    const summary = formatBusinessProcessSummary({ ...model, unresolvedBranches: branches });
    assert.ok(summary.includes('BusinessProcess: Approval'));
    assert.ok(summary.includes('Unresolved branches'));
  });

  test('commits multi-file edits (create Flowchart.xml, update root & flowchart, dryRun, CAS conflict, EDT readonly)', async () => {
    const root = makeRootDir();
    const bpPath = path.join(root, 'BusinessProcesses', 'Approval.xml');
    fs.mkdirSync(path.dirname(bpPath), { recursive: true });
    fs.writeFileSync(bpPath, MINIMAL_BP_XML, 'utf8');

    const initial = loadBusinessProcessFromDisk(bpPath);
    assert.strictEqual(initial.model.hasFlowchartFile, false);
    const nextModel: BusinessProcessModel = { ...makeSimpleModel(), comment: 'WithFlow' };

    const dry = await planAndCommitBusinessProcess(bpPath, nextModel, { kind: 'test.bp.dry', expectedRev: initial.rev, dryRun: true });
    assert.strictEqual(dry.status, 'dryRun');
    assert.strictEqual(fs.existsSync(initial.flowchartPath), false);

    const conflict = await planAndCommitBusinessProcess(bpPath, nextModel, { kind: 'test.bp.conflict', expectedRev: 'bad' });
    assert.strictEqual(conflict.status, 'conflict');

    const committed = await planAndCommitBusinessProcess(bpPath, nextModel, { kind: 'test.bp.create', expectedRev: initial.rev });
    assert.strictEqual(committed.status, 'committed');
    assert.ok(fs.existsSync(initial.flowchartPath));
    const rootDisk = fs.readFileSync(bpPath, 'utf8');
    assert.strictEqual(rootDisk.charCodeAt(0), 0xfeff);
    assert.ok(rootDisk.includes('<CustomBpProp>KeepBp</CustomBpProp>'));
    assert.ok(rootDisk.includes('<Comment>WithFlow</Comment>'));
    const flowDisk = fs.readFileSync(initial.flowchartPath, 'utf8');
    assert.ok(flowDisk.includes('<GraphicalSchema'));
    assert.ok(flowDisk.includes('<TruePortIndex>3</TruePortIndex>'));

    // Second save updates existing Flowchart.xml cleanly
    const updated = await planAndCommitBusinessProcess(bpPath, { ...committed.model!, comment: 'UpdatedAgain' }, { kind: 'test.bp.upd', expectedRev: committed.rev });
    assert.strictEqual(updated.status, 'committed');
    assert.ok(serializeBusinessProcessRootDesignerXml(updated.model!, rootDisk).includes('<Comment>UpdatedAgain</Comment>'));

    // EDT .mdo is readonly
    const mdoPath = path.join(root, 'src', 'BusinessProcesses', 'EdtFlow', 'EdtFlow.mdo');
    fs.mkdirSync(path.dirname(mdoPath), { recursive: true });
    fs.writeFileSync(mdoPath, EDT_BP_MDO, 'utf8');
    const edtSnap = loadBusinessProcessFromDisk(mdoPath);
    assert.strictEqual(edtSnap.model.mode, 'readonly');
    assert.strictEqual(edtSnap.model.routePoints.length, 1);
    assert.strictEqual((await planAndCommitBusinessProcess(mdoPath, edtSnap.model, { kind: 'test.bp.ro' })).code, 'READONLY_TARGET');
    assert.throws(() => parseBusinessProcessBundle('<Wrong/>', undefined));
    assert.throws(() => parseFlowchartXml('<NotSchema/>'));
  });

  test('BSL module link resolves ObjectModule.bsl, inspects handlers, builds stubs, and inserts via WorkspaceEdit', async () => {
    const root = makeRootDir();
    const bpPath = path.join(root, 'BusinessProcesses', 'Approval.xml');
    const modPath = resolveBusinessProcessModulePath(bpPath, 'Approval');
    assert.ok(modPath.endsWith(path.join('Approval', 'Ext', 'ObjectModule.bsl')));
    assert.ok(buildBusinessProcessHandlerStub('ConditionCheck', 'Check').includes('Результат'));
    assert.ok(buildBusinessProcessHandlerStub('OnCreateTask', 'Create').includes('ФормируемыеЗадачи'));
    assert.ok(buildBusinessProcessHandlerStub('OnExecute', 'Exec').includes('Задача, Отказ'));
    assert.ok(buildBusinessProcessHandlerStub('BeforeStart', 'Start').includes('Отказ'));

    fs.mkdirSync(path.dirname(modPath), { recursive: true });
    fs.writeFileSync(modPath, 'Процедура Existing(ТочкаМаршрутаБизнесПроцесса)\r\nКонецПроцедуры\r\n', 'utf8');
    assert.strictEqual(inspectBusinessProcessHandlers(modPath).has('existing'), true);

    const vscodeApi = require('vscode') as Record<string, unknown>;
    const origEdit = vscodeApi.WorkspaceEdit;
    const origApply = vscode.workspace.applyEdit;
    const origOpen = vscode.workspace.openTextDocument;
    const origShow = vscode.window.showTextDocument;
    const inserts: string[] = [];
    class MockEdit {
      insert(_u: vscode.Uri, _p: vscode.Position, text: string) { inserts.push(text); }
    }
    Reflect.set(vscodeApi, 'WorkspaceEdit', MockEdit);
    (vscode.workspace as unknown as Record<string, unknown>).applyEdit = async () => true;
    (vscode.workspace as unknown as Record<string, unknown>).openTextDocument = async (u: vscode.Uri) => ({
      uri: u,
      lineCount: 2,
      lineAt: () => ({ text: '', range: { end: new vscode.Position(0, 0) } }),
      getText: () => fs.readFileSync(u.fsPath, 'utf8'),
    });
    (vscode.window as unknown as Record<string, unknown>).showTextDocument = async () => ({
      selection: undefined,
      revealRange: () => undefined,
    });
    try {
      const res = await openOrCreateBusinessProcessHandler(modPath, 'IsOkCheck', 'ConditionCheck', true);
      assert.strictEqual(res.created, true);
      assert.ok(inserts[0].includes('Процедура IsOkCheck(ТочкаМаршрутаБизнесПроцесса, Результат)'));
    } finally {
      Reflect.set(vscodeApi, 'WorkspaceEdit', origEdit);
      (vscode.workspace as unknown as Record<string, unknown>).applyEdit = origApply;
      (vscode.workspace as unknown as Record<string, unknown>).openTextDocument = origOpen;
      (vscode.window as unknown as Record<string, unknown>).showTextDocument = origShow;
    }
  });

  test('BusinessProcessEditorProvider renders safe SVG/DOM HTML, saves via MutationPlan, guards stale saves, and handles actions', async () => {
    const root = makeRootDir();
    const bpPath = path.join(root, 'BusinessProcesses', 'Approval.xml');
    fs.mkdirSync(path.dirname(bpPath), { recursive: true });
    fs.writeFileSync(bpPath, MINIMAL_BP_XML, 'utf8');

    let listener: ((msg: unknown) => void) | undefined;
    const posted: unknown[] = [];
    let waitForSaveResolve: ((m: { type: string; ok: boolean }) => void) | undefined;
    const saveResultPromise = new Promise<{ type: string; ok: boolean }>((resolve) => {
      waitForSaveResolve = resolve;
    });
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
          posted.push(m);
          const rec = m as { type?: string; ok?: boolean };
          if (rec?.type === 'saveResult' && waitForSaveResolve) {
            waitForSaveResolve({ type: rec.type, ok: Boolean(rec.ok) });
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
      const html = fs.readFileSync(path.join(REPO_ROOT, 'src', 'businessProcessEditor', 'businessProcessWebview.html'), 'utf8');
      assert.strictEqual(html.includes('innerHTML'), false);

      const provider = new BusinessProcessEditorProvider(createFakeExtensionContext());
      const node: TreeNode = { id: 'bp', name: 'Approval', type: MetadataType.BusinessProcess, properties: { name: 'Approval' }, filePath: bpPath };
      await provider.show(node);
      const gen = provider.sessionGeneration;

      listener!({ type: 'openXml' });
      listener!({ type: 'openFlowchartXml' });
      listener!({ type: 'openModule' });
      listener!({ type: 'copyRouteMap' });
      listener!({ type: 'refreshHandlers' });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(opened.some((p) => p.endsWith('Approval.xml')));
      assert.ok(clip.includes('BusinessProcess: Approval'));

      listener!({ type: 'save', model: makeSimpleModel(), filePath: bpPath, generation: gen + 9 });
      listener!({ type: 'save', model: makeSimpleModel(), filePath: 'C:/other.xml', generation: gen });
      listener!({ type: 'save', model: makeSimpleModel(), filePath: bpPath, generation: gen });
      const last = await saveResultPromise;
      assert.strictEqual(last?.type, 'saveResult');
      assert.strictEqual(last?.ok, true);
      assert.ok(posted.some((m) => (m as { type?: string }).type === 'saveResult'));
      provider.dispose();
    } finally {
      (vscode.window as unknown as Record<string, unknown>).createWebviewPanel = origCreate;
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = origExec;
      (vscode.env as unknown as Record<string, unknown>).clipboard = origClip;
    }
  });
});
