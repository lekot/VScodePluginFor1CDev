import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import '../helpers/vscodeStubRegister';
import * as vscode from 'vscode';
import { resetVscodeTestState } from '../helpers/vscodeModuleStub';
import { parseWebviewMessage } from '../../src/compareMerge/configCompareMessageParser';
import {
  collectVisualArtifactComparisons,
  listVisualArtifactDiffKinds,
  resolveVisualArtifactComparison,
  type VisualArtifactComparisonReference,
} from '../../src/compareMerge/visualArtifactComparison';
import { createVisualArtifactDiffController } from '../../src/compareMerge/configCompareVisualDiff';
import { renderConfigCompareWebviewHtml } from '../../src/compareMerge/configCompareProvider';
import type { CompareTreeNode } from '../../src/compareMerge/compareTreeTypes';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cdt-visual-diff-'));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

suite('Compare/Merge visual artifact diffs', () => {
  const tempDirs: string[] = [];

  setup(() => {
    resetVscodeTestState();
  });

  teardown(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parseWebviewMessage accepts valid openVisualDiff and rejects empty/extra fields', () => {
    assert.deepStrictEqual(
      parseWebviewMessage({ type: 'openVisualDiff', nodeId: 'formXml:Catalog.Goods.Form.ItemForm' }),
      { type: 'openVisualDiff', nodeId: 'formXml:Catalog.Goods.Form.ItemForm' },
    );
    assert.strictEqual(parseWebviewMessage({ type: 'openVisualDiff', nodeId: '' }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'openVisualDiff', nodeId: 123 }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'openVisualDiff', nodeId: 'x', extra: true }), undefined);
  });

  test('collectVisualArtifactComparisons and listVisualArtifactDiffKinds map forms, DCS, and spreadsheet templates', () => {
    const leftRoot = makeTempDir();
    const rightRoot = makeTempDir();
    tempDirs.push(leftRoot, rightRoot);

    const leftForm = path.join(leftRoot, 'Catalogs', 'Goods', 'Forms', 'Main', 'Ext', 'Form.xml');
    const rightForm = path.join(rightRoot, 'Catalogs', 'Goods', 'Forms', 'Main', 'Ext', 'Form.xml');
    const leftFormMod = path.join(leftRoot, 'Catalogs', 'Goods', 'Forms', 'Main', 'Ext', 'Form', 'Module.bsl');
    const rightFormMod = path.join(rightRoot, 'Catalogs', 'Goods', 'Forms', 'Main', 'Ext', 'Form', 'Module.bsl');
    writeFile(leftForm, '<Form/>');
    writeFile(rightForm, '<Form/>');
    writeFile(leftFormMod, '// left');
    writeFile(rightFormMod, '// right');

    const leftDcs = path.join(leftRoot, 'Reports', 'Sales', 'Templates', 'Main', 'Ext', 'Template.xml');
    const rightDcs = path.join(rightRoot, 'Reports', 'Sales', 'Templates', 'Main', 'Ext', 'Template.xml');
    writeFile(leftDcs, '<DataCompositionSchema/>');
    writeFile(rightDcs, '<DataCompositionSchema/>');

    const leftTpl = path.join(leftRoot, 'CommonTemplates', 'PrintForm', 'Ext', 'Template.xml');
    const rightTpl = path.join(rightRoot, 'CommonTemplates', 'PrintForm', 'Ext', 'Template.xml');
    writeFile(leftTpl, '<document/>');
    writeFile(rightTpl, '<document/>');

    const formNode: CompareTreeNode = {
      id: 'formXml:Catalog.Goods.Form.Main',
      label: 'Описание формы',
      kind: 'formXml',
      status: 'changed',
      mergeState: { state: 'ready', targetFilePath: leftForm },
      presentation: {
        identities: [
          { side: 'left', qualifiedName: 'Catalog.Goods.Form.Main', filePath: leftForm },
          { side: 'right', qualifiedName: 'Catalog.Goods.Form.Main', filePath: rightForm },
        ],
      },
      children: [],
    };
    const dcsNode: CompareTreeNode = {
      id: 'dcsXml:Report.Sales.Template.Main',
      label: 'Схема компоновки данных',
      kind: 'dcsXml',
      status: 'changed',
      mergeState: { state: 'ready', targetFilePath: leftDcs },
      presentation: {
        identities: [
          { side: 'left', qualifiedName: 'Report.Sales.Template.Main', filePath: leftDcs },
          { side: 'right', qualifiedName: 'Report.Sales.Template.Main', filePath: rightDcs },
        ],
      },
      children: [],
    };
    const tplNode: CompareTreeNode = {
      id: 'fileArtifact:changed:CommonTemplates%2FPrintForm%2FExt%2FTemplate.xml',
      label: 'Template.xml',
      kind: 'fileArtifact',
      status: 'changed',
      mergeState: { state: 'ready', targetFilePath: leftTpl },
      payloadRef: 'fileOperation:CommonTemplates/PrintForm/Ext/Template.xml',
      children: [],
    };
    const root: CompareTreeNode = {
      id: 'root',
      label: 'Root',
      kind: 'configCompare',
      status: 'changed',
      children: [
        {
          id: 'owner:Catalog.Goods.Form.Main',
          label: 'Catalog.Goods.Form.Main',
          kind: 'metadataOwner',
          status: 'changed',
          presentation: { metadataType: 'Form', qualifiedName: 'Catalog.Goods.Form.Main' },
          children: [formNode],
        },
        {
          id: 'owner:Report.Sales.Template.Main',
          label: 'Report.Sales.Template.Main',
          kind: 'metadataOwner',
          status: 'changed',
          presentation: { metadataType: 'Template', qualifiedName: 'Report.Sales.Template.Main' },
          children: [dcsNode],
        },
        {
          id: 'owner:CommonTemplate.PrintForm',
          label: 'CommonTemplate.PrintForm',
          kind: 'metadataOwner',
          status: 'changed',
          presentation: { metadataType: 'CommonTemplate', qualifiedName: 'CommonTemplate.PrintForm' },
          children: [tplNode],
        },
      ],
    };

    const refs = collectVisualArtifactComparisons({
      root,
      leftRootPath: leftRoot,
      rightRootPath: rightRoot,
    });
    const kinds = listVisualArtifactDiffKinds(root, refs);

    assert.strictEqual(kinds[formNode.id], 'form');
    assert.strictEqual(kinds['owner:Catalog.Goods.Form.Main'], 'form');
    assert.strictEqual(kinds[dcsNode.id], 'dcs');
    assert.strictEqual(kinds['owner:Report.Sales.Template.Main'], 'dcs');
    assert.strictEqual(kinds[tplNode.id], 'template');
    assert.strictEqual(kinds['owner:CommonTemplate.PrintForm'], 'template');

    const formRef = refs.get(formNode.id)!;
    assert.strictEqual(formRef.leftModulePath, leftFormMod);
    assert.strictEqual(formRef.rightModulePath, rightFormMod);
  });

  test('resolveVisualArtifactComparison reads UTF-8 (strips BOM), upgrades DCS template, handles one-sided files, and blocks traversal', async () => {
    const leftRoot = makeTempDir();
    const rightRoot = makeTempDir();
    const outsideDir = makeTempDir();
    tempDirs.push(leftRoot, rightRoot, outsideDir);

    const leftForm = path.join(leftRoot, 'Forms', 'Main', 'Ext', 'Form.xml');
    const rightForm = path.join(rightRoot, 'Forms', 'Main', 'Ext', 'Form.xml');
    const rightMod = path.join(rightRoot, 'Forms', 'Main', 'Ext', 'Form', 'Module.bsl');
    const outsideFile = path.join(outsideDir, 'secret.xml');
    writeFile(leftForm, '\uFEFF<Form id="left"/>');
    writeFile(rightForm, '<Form id="right"/>');
    writeFile(rightMod, '\uFEFF// right module');
    writeFile(outsideFile, '<Form id="evil"/>');

    const formRes = await resolveVisualArtifactComparison({
      nodeId: 'form-1',
      reference: {
        nodeId: 'form-1',
        kind: 'form',
        label: 'Main',
        leftFilePath: leftForm,
        rightFilePath: rightForm,
        rightModulePath: rightMod,
      },
      leftRootPath: leftRoot,
      rightRootPath: rightRoot,
    });
    assert.strictEqual(formRes.ok, true);
    if (formRes.ok) {
      assert.strictEqual(formRes.snapshot.kind, 'form');
      assert.strictEqual(formRes.snapshot.leftText, '<Form id="left"/>');
      assert.strictEqual(formRes.snapshot.rightText, '<Form id="right"/>');
      assert.strictEqual(formRes.snapshot.leftModuleText, '');
      assert.strictEqual(formRes.snapshot.rightModuleText, '// right module');
    }

    // One-sided DCS auto-detected even if reference said template
    const rightDcs = path.join(rightRoot, 'Templates', 'Dcs', 'Ext', 'Template.xml');
    writeFile(rightDcs, '<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema"/>');
    const dcsRes = await resolveVisualArtifactComparison({
      nodeId: 'tpl-1',
      reference: {
        nodeId: 'tpl-1',
        kind: 'template',
        label: 'Dcs',
        rightFilePath: rightDcs,
      },
      leftRootPath: leftRoot,
      rightRootPath: rightRoot,
    });
    assert.strictEqual(dcsRes.ok, true);
    if (dcsRes.ok) {
      assert.strictEqual(dcsRes.snapshot.kind, 'dcs');
      assert.strictEqual(dcsRes.snapshot.leftText, '');
      assert.ok(dcsRes.snapshot.rightText.includes('DataCompositionSchema'));
    }

    // Traversal blocked
    const evilRef: VisualArtifactComparisonReference = {
      nodeId: 'evil-1',
      kind: 'form',
      label: 'Evil',
      leftFilePath: outsideFile,
    };
    const evilRes = await resolveVisualArtifactComparison({
      nodeId: 'evil-1',
      reference: evilRef,
      leftRootPath: leftRoot,
      rightRootPath: rightRoot,
    });
    assert.strictEqual(evilRes.ok, false);
  });

  test('createVisualArtifactDiffController dispatches form vs template/dcs and handles missing uri/busy/errors', async () => {
    const vscodeApi = vscode as unknown as {
      workspace: { registerTextDocumentContentProvider?: unknown };
    };
    const origReg = vscodeApi.workspace.registerTextDocumentContentProvider;
    vscodeApi.workspace.registerTextDocumentContentProvider = () => ({ dispose: () => undefined });

    const openedForms: string[] = [];
    const openedTemplates: string[] = [];
    const errors: string[] = [];
    const state = { busy: false };
    const extUri = { scheme: 'file', fsPath: 'C:/ext', path: '/ext' } as unknown as vscode.Uri;

    try {
      const noExt = createVisualArtifactDiffController(undefined);
      await noExt.open({
        webview: { postMessage: async () => true },
        workspace: { payload: { locked: false, visualDiffNodes: { f1: 'form' } } },
        title: 'Compare',
        state,
        nodeId: 'f1',
        isDisposed: () => false,
        postState: async () => undefined,
        postError: async (msg) => { errors.push(msg); },
      });
      assert.strictEqual(errors.length, 1);
      assert.strictEqual(state.busy, false);
      noExt.dispose();

      const controller = createVisualArtifactDiffController(extUri, {
        showFormDiff: (_uri, title) => { openedForms.push(title); },
        showTemplateDiff: (_uri, title) => { openedTemplates.push(title); },
      });

      const workspace = {
        payload: { locked: false, visualDiffNodes: { f1: 'form' as const, d1: 'dcs' as const } },
        resolveVisualArtifactComparison: async (nodeId: string) => {
          if (nodeId === 'f1') {
            return {
              ok: true as const,
              snapshot: {
                kind: 'form' as const,
                label: 'MainForm',
                leftText: '<Form/>',
                rightText: '<Form/>',
                leftModuleText: '// a',
                rightModuleText: '// b',
              },
            };
          }
          return {
            ok: true as const,
            snapshot: {
              kind: 'dcs' as const,
              label: 'MainDcs',
              leftText: '<DataCompositionSchema/>',
              rightText: '<DataCompositionSchema/>',
            },
          };
        },
      };

      await controller.open({
        webview: { postMessage: async () => true },
        workspace,
        title: 'Compare',
        state,
        nodeId: 'f1',
        isDisposed: () => false,
        postState: async () => undefined,
        postError: async (msg) => { errors.push(msg); },
      });
      await controller.open({
        webview: { postMessage: async () => true },
        workspace,
        title: 'Compare',
        state,
        nodeId: 'd1',
        isDisposed: () => false,
        postState: async () => undefined,
        postError: async (msg) => { errors.push(msg); },
      });
      assert.strictEqual(openedForms.length, 1);
      assert.strictEqual(openedTemplates.length, 1);
      assert.strictEqual(state.busy, false);
      controller.dispose();
    } finally {
      vscodeApi.workspace.registerTextDocumentContentProvider = origReg;
    }
  });

  test('renderConfigCompareWebviewHtml serializes visualDiffNodes and contains openVisualDiff action', () => {
    const html = renderConfigCompareWebviewHtml({
      webview: { cspSource: 'vscode-webview://test' },
      payload: {
        root: { id: 'root', label: 'Root', kind: 'configCompare', status: 'changed', children: [] },
        stats: { total: 1, different: 1, mergeable: 0 },
        sourceRoots: { left: 'C:/left', right: 'C:/right' },
        locked: false,
        visualDiffNodes: { 'formXml:Catalog.Goods.Form.Main': 'form' },
      },
      executableNodeIds: [],
      title: 'Compare',
      nonce: 'test-nonce',
    });
    assert.ok(html.includes('visualDiffNodes'));
    assert.ok(html.includes('openVisualDiff'));
    assert.ok(html.includes('formXml:Catalog.Goods.Form.Main'));
  });
});
