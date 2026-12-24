import * as assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { indexBslModuleSource, type BslModuleIdentity } from '../../../src/compareMerge/bsl/bslModuleIndexer';
import { createBslRoutineLogicalMergePlan } from '../../../src/compareMerge/bsl/bslRoutineLogicalMerge';
import type { BslRoutineLogicalMergePlan } from '../../../src/compareMerge/bsl/bslRoutineMergePlanTypes';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import {
  ConfigurationCompareWorkspace,
  type ConfigurationCompareWorkspaceState,
  type ExecutableCandidateFactory,
} from '../../../src/compareMerge/configurationCompareWorkspace';
import type { CompareBuildOptions } from '../../../src/compareMerge/compareProgress';
import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import type { CompareMessage } from '../../../src/compareMerge/domain/compareContracts';
import type { MergeCandidate } from '../../../src/compareMerge/merge/mergePlanner';
import { createBslModuleComparisonReference, createBslModuleComparisonReferences } from '../../../src/compareMerge/bsl/bslModuleComparison';
import { trimTrailingPathSeparators } from '../../../src/compareMerge/normalizedFilePath';
import { hashXmlText } from '../../../src/compareMerge/xml/xmlPatch';

suite('ConfigurationCompareWorkspace', () => {
  test('trims only trailing path separators and preserves other path characters', () => {
    const cases: Array<[string, string]> = [
      ['', ''],
      ['/', ''],
      ['\\', ''],
      ['/\\//\\', ''],
      ['C:\\', 'C:'],
      ['alpha////\\\\', 'alpha'],
      ['a///b\\\\c', 'a///b\\\\c'],
      ['Данные/目录\\\\', 'Данные/目录'],
      [`${'x'.repeat(100_000)}${'/'.repeat(100_000)}z`, `${'x'.repeat(100_000)}${'/'.repeat(100_000)}z`],
      [`${'/\\'.repeat(50_000)}`, ''],
    ];

    for (const [input, expected] of cases) {
      assert.strictEqual(trimTrailingPathSeparators(input), expected);
    }
  });

  test('resolves only host-side registered node ids and rejects forged webview input', async () => {
    const workspace = makeWorkspace();

    const preview = await workspace.createPreviewForNodeIds(['file:///forged/ObjectModule.bsl']);

    assert.strictEqual(preview.ok, false);
    assert.deepStrictEqual(
      preview.diagnostics.map((diagnostic) => diagnostic.code),
      ['CONFIG_COMPARE_UNKNOWN_SELECTION']
    );
    assert.deepStrictEqual(workspace.listMergeableNodeIds(), ['bsl:routine:Catalog.Products.Object:run']);
  });

  test('resolves only current paired module snapshots and rejects source or target drift and outside paths', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'compare-workspace-bsl-module-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'source');
    const outsideRoot = path.join(tempRoot, 'outside');
    const moduleId = 'bsl:module:Form:Catalog.Products.Edit';
    const leftFile = path.join(leftRoot, 'Catalogs', 'Products', 'Forms', 'Edit', 'Form', 'Module.bsl');
    const rightFile = path.join(rightRoot, 'Catalogs', 'Products', 'Forms', 'Edit', 'Form', 'Module.bsl');
    const outsideFile = path.join(outsideRoot, 'Module.bsl');
    const leftText = 'Procedure OnOpen()\n    Message("target");\nEndProcedure';
    const rightText = 'Procedure OnOpen()\n    Message("source");\nEndProcedure';

    try {
      await fs.mkdir(path.dirname(leftFile), { recursive: true });
      await fs.mkdir(path.dirname(rightFile), { recursive: true });
      await fs.mkdir(outsideRoot, { recursive: true });
      await fs.writeFile(leftFile, leftText, 'utf8');
      await fs.writeFile(rightFile, rightText, 'utf8');
      await fs.writeFile(outsideFile, leftText, 'utf8');
      const reference = createBslModuleComparisonReference({
        nodeId: moduleId,
        moduleLabel: 'Форма: Catalog.Products.Edit',
        leftFilePath: leftFile,
        rightFilePath: rightFile,
        leftText,
        rightText,
      });
      const workspace = new ConfigurationCompareWorkspace({
        session: makeSession(),
        projection: {
          root: {
            id: 'configCompare', label: 'Compare', kind: 'configCompare', status: 'changed',
            children: [{ id: moduleId, label: 'Edit', kind: 'bslModule', status: 'changed', children: [] }],
          },
          stats: { total: 1, different: 1, mergeable: 0 },
        },
        candidateFactories: new Map(),
        mergeableNodeIds: [],
        bslModuleComparisons: new Map([[moduleId, reference]]),
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });

      assert.deepStrictEqual(workspace.listBslModuleComparisonNodeIds(), [moduleId]);
      const resolved = await workspace.resolveBslModuleComparison(moduleId);
      assert.strictEqual(resolved.ok, true, resolved.ok ? '' : resolved.message);
      if (resolved.ok) {
        assert.strictEqual(resolved.snapshot.sourceSnapshotText, rightText);
        assert.strictEqual(resolved.snapshot.targetFilePath, await fs.realpath(leftFile));
        assert.strictEqual('leftFilePath' in resolved.snapshot, false, 'the workspace returns a host-only text snapshot and target path');
      }
      assert.strictEqual((await workspace.resolveBslModuleComparison('file:///forged.bsl')).ok, false);

      await fs.writeFile(leftFile, `${leftText}\n// drift`, 'utf8');
      assert.strictEqual((await workspace.resolveBslModuleComparison(moduleId)).ok, false, 'target text drift must invalidate the native diff');
      await fs.writeFile(leftFile, leftText, 'utf8');
      await fs.writeFile(rightFile, `${rightText}\n// drift`, 'utf8');
      assert.strictEqual((await workspace.resolveBslModuleComparison(moduleId)).ok, false, 'source text drift must invalidate the native diff');
      workspace.dispose();

      const outsideReference = createBslModuleComparisonReference({
        nodeId: moduleId,
        moduleLabel: 'Форма: Catalog.Products.Edit',
        leftFilePath: outsideFile,
        rightFilePath: rightFile,
        leftText,
        rightText: `${rightText}\n// drift`,
      });
      const outsideWorkspace = new ConfigurationCompareWorkspace({
        session: makeSession(),
        projection: {
          root: {
            id: 'configCompare', label: 'Compare', kind: 'configCompare', status: 'changed',
            children: [{ id: moduleId, label: 'Edit', kind: 'bslModule', status: 'changed', children: [] }],
          },
          stats: { total: 1, different: 1, mergeable: 0 },
        },
        candidateFactories: new Map(),
        mergeableNodeIds: [],
        bslModuleComparisons: new Map([[moduleId, outsideReference]]),
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups-outside'),
      });
      assert.strictEqual((await outsideWorkspace.resolveBslModuleComparison(moduleId)).ok, false,
        'a captured reference outside its side root must never fall back to a live file diff');
      outsideWorkspace.dispose();
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('indexes a large canonical module tree once and excludes stale or mismatched reference IDs', () => {
    const moduleCount = 2048;
    const nodes: CompareTreeNode[] = Array.from({ length: moduleCount }, (_unused, index) => ({
      id: `bsl:module:Form:Catalog.Item${String(index).padStart(4, '0')}`,
      label: `Module ${index}`,
      kind: 'bslModule',
      status: 'changed',
      children: [],
    }));
    const references = new Map(nodes.map((node) => [node.id, {
      nodeId: node.id,
      moduleLabel: node.label,
      leftFilePath: path.resolve('target', `${node.id}.bsl`),
      rightFilePath: path.resolve('source', `${node.id}.bsl`),
      leftTextHash: 'left-hash',
      rightTextHash: 'right-hash',
    }] as const));
    references.set('bsl:module:Form:stale', {
      nodeId: 'bsl:module:Form:stale', moduleLabel: 'stale',
      leftFilePath: 'target/stale.bsl', rightFilePath: 'source/stale.bsl',
      leftTextHash: 'left-hash', rightTextHash: 'right-hash',
    });
    references.set('bsl:module:Form:mismatched-key', {
      nodeId: 'bsl:module:Form:mismatched', moduleLabel: 'mismatched',
      leftFilePath: 'target/mismatched.bsl', rightFilePath: 'source/mismatched.bsl',
      leftTextHash: 'left-hash', rightTextHash: 'right-hash',
    });
    const workspace = new ConfigurationCompareWorkspace({
      session: makeSession(),
      projection: {
        root: { id: 'configCompare', label: 'Compare', kind: 'configCompare', status: 'changed', children: nodes },
        stats: { total: moduleCount, different: moduleCount, mergeable: 0 },
      },
      candidateFactories: new Map(),
      mergeableNodeIds: [],
      bslModuleComparisons: references,
      leftRootPath: path.resolve('target'),
      rightRootPath: path.resolve('source'),
      backupRootPath: path.resolve('backups'),
    });

    const ids = workspace.listBslModuleComparisonNodeIds();

    assert.strictEqual(ids.length, moduleCount);
    assert.ok(ids[0]?.endsWith('Item0000'));
    assert.ok(ids[ids.length - 1]?.endsWith(`Item${String(moduleCount - 1).padStart(4, '0')}`));
    workspace.dispose();
  });

  test('captures file-diff references only for unique paired modules with exact decoded-text hashes', () => {
    const leftText = 'Procedure Same()\r\nEndProcedure';
    const rightText = 'Procedure Same()\nEndProcedure';
    const entry = (moduleId: string, filePath: string, displayName: string) => ({
      identity: { ...makeIdentity(), moduleId, filePath, displayName },
      routines: [],
      diagnostics: [],
    });
    const leftModules = [
      entry('Catalog.Products.Object', 'left/ObjectModule.bsl', 'Приёмник: Products'),
      entry('Catalog.Ambiguous.Object', 'left/AmbiguousA.bsl', 'Ambiguous A'),
      entry('Catalog.Ambiguous.Object', 'left/AmbiguousB.bsl', 'Ambiguous B'),
      entry('Catalog.LeftOnly.Object', 'left/LeftOnly.bsl', 'Left only'),
    ];
    const rightModules = [
      entry('Catalog.Products.Object', 'right/ObjectModule.bsl', 'Источник: Products'),
      entry('Catalog.Ambiguous.Object', 'right/Ambiguous.bsl', 'Ambiguous'),
      entry('Catalog.RightOnly.Object', 'right/RightOnly.bsl', 'Right only'),
    ];
    const leftSources = new Map([
      ['left/ObjectModule.bsl', leftText],
      ['left/AmbiguousA.bsl', leftText],
      ['left/AmbiguousB.bsl', leftText],
      ['left/LeftOnly.bsl', leftText],
    ]);
    const rightSources = new Map([
      ['right/ObjectModule.bsl', rightText],
      ['right/Ambiguous.bsl', rightText],
      ['right/RightOnly.bsl', rightText],
    ]);

    const references = createBslModuleComparisonReferences({
      leftModules,
      rightModules,
      leftSources,
      rightSources,
    });

    assert.deepStrictEqual([...references.keys()], ['bsl:module:Catalog.Products.Object']);
    const reference = references.get('bsl:module:Catalog.Products.Object');
    assert.strictEqual(reference?.moduleLabel, 'Источник: Products');
    assert.strictEqual(reference?.leftFilePath, 'left/ObjectModule.bsl');
    assert.strictEqual(reference?.rightFilePath, 'right/ObjectModule.bsl');
    assert.strictEqual(reference?.leftTextHash, createHash('sha256').update(Buffer.from(leftText, 'utf8')).digest('hex'));
    assert.strictEqual(reference?.rightTextHash, createHash('sha256').update(Buffer.from(rightText, 'utf8')).digest('hex'));
  });

  test('requires at least one executable selected node for preview and accepts bulk selection', async () => {
    const workspace = makeWorkspace({ includeAddedCandidate: true });

    const empty = await workspace.createPreviewForNodeIds([]);
    const multiple = await workspace.createPreviewForNodeIds([
      'bsl:routine:Catalog.Products.Object:run',
      'bsl:routine:Catalog.Products.Object:added',
    ]);

    assert.strictEqual(empty.ok, false);
    assert.strictEqual(empty.diagnostics[0]?.code, 'CONFIG_COMPARE_SINGLE_EXECUTABLE_REQUIRED');
    assert.strictEqual(multiple.ok, true);
    assert.strictEqual(multiple.preview.operationCount, 2);
  });

  test('keeps added deleted and reordered routines non-executable while changed routine previews', async () => {
    const workspace = makeWorkspace();

    assert.deepStrictEqual(workspace.listMergeableNodeIds(), ['bsl:routine:Catalog.Products.Object:run']);

    const added = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:added']);
    const changed = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);

    assert.strictEqual(added.ok, false);
    assert.strictEqual(added.diagnostics[0]?.code, 'CONFIG_COMPARE_UNKNOWN_SELECTION');
    assert.strictEqual(changed.ok, true);
    assert.strictEqual(changed.preview.operationCount, 1);
    assert.strictEqual(JSON.stringify(changed.preview).includes('targetUri'), false);
    assert.strictEqual(JSON.stringify(changed.preview).includes('backup'), false);
    assert.strictEqual(JSON.stringify(changed.preview).includes('sha256'), false);
  });

  test('manual logical plan diagnostics create no approved executable preview', async () => {
    let executeCalls = 0;
    const workspace = makeWorkspace({
      candidate: manualCandidate(),
      executeMerge: async () => {
        executeCalls += 1;
        return emptyExecutionResult('unexpected');
      },
    });

    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);

    assert.strictEqual(preview.ok, false);
    assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.code === 'MERGE_LOGICAL_GUARD_BLOCKED'));
    assert.deepStrictEqual(workspace.approvePreview('preview-1').diagnostics.map((item) => item.code), [
      'CONFIG_COMPARE_PREVIEW_NOT_FOUND',
    ]);
    assert.strictEqual(executeCalls, 0);
  });

  test('rejects semantically invalid selected XML before creating or approving preview', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'compare-workspace-semantic-xml-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const targetPath = path.join(leftRoot, 'Catalogs', 'Products', 'Forms', 'Edit', 'Ext', 'Form.xml');
    const sourcePath = path.join(rightRoot, 'Catalogs', 'Products', 'Forms', 'Edit', 'Ext', 'Form.xml');
    const backupRootPath = path.join(tempRoot, 'backups');
    const baseline = '<Form><ChildItems><InputField name="A" id="1"/><InputField name="B" id="2"/></ChildItems><Attributes/><Commands/></Form>';
    const invalidFinal = '<Form><ChildItems><InputField name="A" id="1"/><InputField name="B" id="1"/></ChildItems><Attributes/><Commands/></Form>';
    const incoming = baseline.replace('id="2"', 'id="1"');
    const targetUri = pathToFileURL(targetPath).toString();
    const rightRootUri = pathToFileURL(rightRoot).toString();

    try {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.mkdir(path.dirname(sourcePath), { recursive: true });
      await fs.writeFile(targetPath, baseline, 'utf8');
      await fs.writeFile(sourcePath, incoming, 'utf8');

      const session = CompareSession.create({
        sessionId: 'semantic-workspace-session',
        createdAt: '2026-05-30T10:00:00.000Z',
        sources: [
          { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'Left', rootUri: pathToFileURL(leftRoot).toString(), writable: true },
          { sourceId: 'right-source', side: 'right', kind: 'snapshot', displayName: 'Right', rootUri: rightRootUri, writable: false },
        ],
      });
      session.registerSnapshot({
        snapshotId: 'snapshot-left-1', sourceId: 'left-source', snapshotRoot: pathToFileURL(leftRoot).toString(),
        origin: pathToFileURL(leftRoot).toString(), createdAt: '2026-05-30T10:00:00.000Z',
        retentionUntil: '2026-05-30T12:00:00.000Z', sourceRevision: 'left', readOnly: false,
        cleanupPolicy: 'manual', contentHash: 'left',
      });
      session.registerSnapshot({
        snapshotId: 'snapshot-right-1', sourceId: 'right-source', snapshotRoot: rightRootUri,
        origin: rightRootUri, createdAt: '2026-05-30T10:00:00.000Z',
        retentionUntil: '2026-05-30T12:00:00.000Z', sourceRevision: 'right', readOnly: true,
        cleanupPolicy: 'manual', contentHash: 'right',
      });

      const nodeId = 'xml:form:duplicate-id';
      const candidate: MergeCandidate = {
        kind: 'xmlNodeReplace', sourceId: 'right-source', snapshotId: 'snapshot-right-1', nodeId,
        targetUri, expectedOldHash: hashXmlText(baseline), newHash: hashXmlText(invalidFinal),
        xmlPatch: {
          kind: 'replaceNode',
          target: { filePath: targetUri, pointer: '/Form/ChildItems/InputField[1]', displayPath: 'Form/ChildItems/InputField[1]' },
          expectedOldHash: hashXmlText(baseline), newHash: hashXmlText(invalidFinal),
          replacementXml: '<InputField name="B" id="1"/>', semanticKind: 'formXml',
          sourceWitnesses: [{ sourceId: 'right-source', relativePath: path.relative(rightRoot, sourcePath), expectedHash: createHash('sha256').update(Buffer.from(incoming, 'utf8')).digest('hex'), kind: 'file' }],
        },
      };
      const node: CompareTreeNode = {
        id: nodeId, label: 'InputField B', kind: 'formItem', status: 'changed', mergeable: true,
        mergeState: { state: 'ready', targetFilePath: targetPath }, children: [],
      };
      const workspace = new ConfigurationCompareWorkspace({
        session,
        projection: { root: { id: 'root', label: 'Compare', kind: 'configCompare', status: 'changed', children: [node] }, stats: { total: 1, different: 1, mergeable: 1 } },
        candidateFactories: new Map([[nodeId, async () => ({ ok: true, candidate })]]),
        leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath,
      });

      const preview = await workspace.createPreviewForNodeIds([nodeId]);

      assert.strictEqual(preview.ok, false);
      assert.ok(preview.diagnostics.some((item) => item.code === 'XML_FORM_DUPLICATE_ID'));
      assert.strictEqual(workspace.approvePreview('preview-1').ok, false);
      assert.strictEqual(await fs.readFile(targetPath, 'utf8'), baseline);

      const legacyNodeId = 'xml:form:legacy-patch';
      const legacyFinal = baseline.replace('name="A"', 'name="A2"');
      const legacyCandidate: MergeCandidate = {
        ...candidate,
        nodeId: legacyNodeId,
        newHash: hashXmlText(legacyFinal),
        xmlPatch: {
          kind: 'replaceNode',
          target: { filePath: targetUri, pointer: '/Form/ChildItems/InputField[1]', displayPath: 'Form/ChildItems/InputField[1]' },
          expectedOldHash: hashXmlText(baseline), newHash: hashXmlText(legacyFinal),
          replacementXml: '<InputField name="A2" id="1"/>',
        },
      };
      const combinedWorkspace = new ConfigurationCompareWorkspace({
        session,
        projection: {
          root: {
            id: 'root', label: 'Compare', kind: 'configCompare', status: 'changed', children: [
              node,
              { ...node, id: legacyNodeId, label: 'Legacy XML edit' },
            ],
          },
          stats: { total: 2, different: 2, mergeable: 2 },
        },
        candidateFactories: new Map([
          [nodeId, async () => ({ ok: true, candidate })],
          [legacyNodeId, async () => ({ ok: true, candidate: legacyCandidate })],
        ]),
        leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath,
      });
      const mixedPreview = await combinedWorkspace.createPreviewForNodeIds([nodeId, legacyNodeId]);
      assert.strictEqual(mixedPreview.ok, false);
      assert.ok(mixedPreview.diagnostics.some((item) => item.code === 'MERGE_XML_SEMANTIC_KIND_MISMATCH'));

      const unsupportedNodeId = 'xml:form:unsupported-kind';
      const unsupportedCandidate = {
        ...candidate,
        nodeId: unsupportedNodeId,
        xmlPatch: { ...candidate.xmlPatch!, semanticKind: 'futureXml' },
      } as unknown as MergeCandidate;
      const unsupportedWorkspace = new ConfigurationCompareWorkspace({
        session,
        projection: {
          root: {
            id: 'root', label: 'Compare', kind: 'configCompare', status: 'changed',
            children: [{ ...node, id: unsupportedNodeId }],
          },
          stats: { total: 1, different: 1, mergeable: 1 },
        },
        candidateFactories: new Map([[unsupportedNodeId, async () => ({ ok: true, candidate: unsupportedCandidate })]]),
        leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath,
      });
      const unsupportedPreview = await unsupportedWorkspace.createPreviewForNodeIds([unsupportedNodeId]);
      assert.strictEqual(unsupportedPreview.ok, false);
      assert.ok(unsupportedPreview.diagnostics.some((item) => item.code === 'MERGE_XML_SEMANTIC_KIND_UNSUPPORTED'));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('redacts candidate diagnostics before returning preview errors', async () => {
    const leakedTargetPath = 'C:/secret/config/Catalogs/Products/Ext/ObjectModule.bsl';
    const workspace = makeWorkspace({
      candidateResult: {
        ok: false,
        diagnostics: [
          {
            severity: 'error',
            code: 'MERGE_LOGICAL_GUARD_BLOCKED',
            phase: 'preview',
            sourceId: 'right-source',
            nodeId: 'bsl:routine:Catalog.Products.Object:run',
            path: leakedTargetPath,
            blocking: true,
            suggestedAction: `Refresh ${leakedTargetPath} before retrying.`,
          },
        ],
      },
    });

    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);

    assert.strictEqual(preview.ok, false);
    assert.strictEqual(JSON.stringify(preview.diagnostics).includes(leakedTargetPath), false);
  });

  test('generates random backup basenames under backup root and preview id', async () => {
    const preflights: Parameters<NonNullable<WorkspaceOptions['executeMerge']>>[0]['preflight'][] = [];
    const workspace = makeWorkspace({
      executeMerge: async (input) => {
        preflights.push(input.preflight);
        return failedExecutionResult(input.preflight.previewId);
      },
    });

    const first = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    const second = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(first.ok, true);
    assert.strictEqual(second.ok, true);
    workspace.approvePreview(first.preview.previewId);
    workspace.approvePreview(second.preview.previewId);

    await workspace.executeApprovedPreview(first.preview.previewId);
    await workspace.executeApprovedPreview(second.preview.previewId);

    const backupPaths = preflights.map((preflight) =>
      fileURLToPath(preflight.backupPlan.items[0]!.backupUri)
    );
    assert.strictEqual(backupPaths.length, 2);
    assert.notStrictEqual(path.basename(backupPaths[0]!), 'operation-0.bak');
    assert.notStrictEqual(path.basename(backupPaths[1]!), 'operation-0.bak');
    assert.notStrictEqual(path.basename(backupPaths[0]!), path.basename(backupPaths[1]!));
    assert.strictEqual(path.basename(path.dirname(backupPaths[0]!)), first.preview.previewId);
    assert.strictEqual(path.basename(path.dirname(backupPaths[1]!)), second.preview.previewId);
  });

  test('rejects execute before approve and wrong preview id', async () => {
    const workspace = makeWorkspace();
    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(preview.ok, true);

    const beforeApprove = await workspace.executeApprovedPreview(preview.preview.previewId);
    workspace.approvePreview(preview.preview.previewId);
    const wrongPreview = await workspace.executeApprovedPreview('preview-forged');

    assert.strictEqual(beforeApprove.ok, false);
    assert.strictEqual(beforeApprove.diagnostics[0]?.code, 'CONFIG_COMPARE_PREVIEW_NOT_APPROVED');
    assert.strictEqual(wrongPreview.ok, false);
    assert.strictEqual(wrongPreview.diagnostics[0]?.code, 'CONFIG_COMPARE_PREVIEW_NOT_FOUND');
  });

  test('requires workspace-level confirmation for destructive approved preview', async () => {
    let executeCalls = 0;
    const workspace = makeWorkspace({
      candidate: fileDeleteCandidate(),
      executeMerge: async (input) => {
        executeCalls += 1;
        return emptyExecutionResult(input.preflight.previewId);
      },
    });
    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(preview.ok, true);
    workspace.approvePreview(preview.preview.previewId);

    const withoutConfirmation = await workspace.executeApprovedPreview(preview.preview.previewId);
    const withConfirmation = await workspace.executeApprovedPreview(preview.preview.previewId, {
      destructiveConfirmed: true,
    });

    assert.strictEqual(withoutConfirmation.ok, false);
    assert.strictEqual(
      withoutConfirmation.diagnostics[0]?.code,
      'CONFIG_COMPARE_DESTRUCTIVE_CONFIRMATION_REQUIRED'
    );
    assert.strictEqual(withConfirmation.ok, true);
    assert.strictEqual(executeCalls, 1);
  });

  test('treats a noncommitted receipt as failure even when legacy failures are empty', async () => {
    let refreshCalls = 0;
    const workspace = makeWorkspace({
      executeMerge: async (input) => ({
        ...emptyExecutionResult(input.preflight.previewId),
        receipt: {
          status: 'recoveryRequired',
          code: 'RECOVERY_REQUIRED',
          message: 'Injected recovery uncertainty.',
          kind: 'configuration-compare-merge',
          resourcePath: path.join('repo', 'left'),
        },
      }),
      refreshWorkspace: async () => {
        refreshCalls += 1;
        return {
          session: makeSession(),
          projection: makeProjection(),
          candidateFactories: makeCandidateFactories(),
        };
      },
    });
    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(preview.ok, true);
    workspace.approvePreview(preview.preview.previewId);

    const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
      refreshAfterExecute: true,
    });
    const afterRecovery = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    const strategyAfterRecovery = await workspace.setStrategy('full');

    assert.strictEqual(execution.ok, false);
    assert.strictEqual(execution.locked, true);
    assert.strictEqual(execution.result?.failed.length, 0);
    assert.strictEqual(execution.result?.receipt?.status, 'recoveryRequired');
    assert.strictEqual(afterRecovery.ok, false);
    assert.strictEqual(afterRecovery.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');
    assert.strictEqual(strategyAfterRecovery.ok, false);
    assert.strictEqual(strategyAfterRecovery.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');
    assert.strictEqual(refreshCalls, 0);
  });

  test('refresh and dispose invalidate stale previews safely', async () => {
    const workspace = makeWorkspace();
    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(preview.ok, true);
    workspace.approvePreview(preview.preview.previewId);

    await workspace.refresh();
    const afterRefresh = await workspace.executeApprovedPreview(preview.preview.previewId);
    workspace.dispose();
    const afterDispose = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);

    assert.strictEqual(afterRefresh.ok, false);
    assert.strictEqual(afterRefresh.diagnostics[0]?.code, 'CONFIG_COMPARE_PREVIEW_NOT_FOUND');
    assert.strictEqual(afterDispose.ok, false);
    assert.strictEqual(afterDispose.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_DISPOSED');
    assert.deepStrictEqual(workspace.listMergeableNodeIds(), []);
  });

  test('refresh disposes the replaced session and workspace close disposes the current session once', async () => {
    const initialSession = makeSession();
    const refreshedSession = makeSession();
    let initialDisposals = 0;
    let refreshedDisposals = 0;
    const disposeInitial = initialSession.dispose.bind(initialSession);
    const disposeRefreshed = refreshedSession.dispose.bind(refreshedSession);
    initialSession.dispose = () => { initialDisposals += 1; disposeInitial(); };
    refreshedSession.dispose = () => { refreshedDisposals += 1; disposeRefreshed(); };
    const workspace = new ConfigurationCompareWorkspace({
      session: initialSession,
      projection: makeProjection(),
      leftRootPath: path.join('repo', 'left'),
      rightRootPath: path.join('repo', 'right'),
      candidateFactories: makeCandidateFactories({}),
      backupRootPath: path.join('repo', 'backups'),
      refreshWorkspace: async () => ({
        session: refreshedSession,
        projection: makeProjection(),
        candidateFactories: makeCandidateFactories({}),
      }),
    });

    await workspace.refresh();
    workspace.dispose();
    workspace.dispose();

    assert.strictEqual(initialDisposals, 1);
    assert.strictEqual(refreshedDisposals, 1);
  });

  test('disposes a refresh result that arrives after the workspace closes', async () => {
    const lateSession = makeSession();
    let lateDisposals = 0;
    const disposeLate = lateSession.dispose.bind(lateSession);
    lateSession.dispose = () => {
      lateDisposals += 1;
      disposeLate();
    };
    let resolveRefresh!: (state: ConfigurationCompareWorkspaceState) => void;
    const refreshTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveRefresh = resolve;
    });
    const workspace = makeWorkspace({ refreshWorkspace: () => refreshTask });

    const resultPromise = workspace.refresh();
    workspace.dispose();
    resolveRefresh({
      session: lateSession,
      projection: makeProjection(),
      candidateFactories: makeCandidateFactories(),
    });
    const result = await resultPromise;

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.locked, true);
    assert.strictEqual(result.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_DISPOSED');
    assert.strictEqual(lateDisposals, 1);
    assert.strictEqual(workspace.payload.locked, true);
  });

  test('disposes a late refresh result when its cancellation token was set before publication', async () => {
    const lateSession = makeSession();
    let lateDisposals = 0;
    const disposeLate = lateSession.dispose.bind(lateSession);
    lateSession.dispose = () => {
      lateDisposals += 1;
      disposeLate();
    };
    let resolveRefresh!: (state: ConfigurationCompareWorkspaceState) => void;
    const refreshTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveRefresh = resolve;
    });
    const cancellation = { isCancellationRequested: false };
    const workspace = makeWorkspace({ refreshWorkspace: () => refreshTask });
    const originalRoot = workspace.payload.root;

    const resultPromise = workspace.refresh({ cancellation });
    cancellation.isCancellationRequested = true;
    resolveRefresh({
      session: lateSession,
      projection: makeProjectionForStrategy('full'),
      candidateFactories: makeCandidateFactories(),
    });
    const result = await resultPromise;

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.locked, true);
    assert.strictEqual(result.diagnostics[0]?.code, 'CONFIGURATION_COMPARE_CANCELLED');
    assert.strictEqual(lateDisposals, 1);
    assert.strictEqual(workspace.payload.root, originalRoot);
    assert.strictEqual(workspace.payload.locked, true);
    workspace.dispose();
  });

  test('restores the selected strategy when its late refresh result is cancelled', async () => {
    let resolveRefresh!: (state: ConfigurationCompareWorkspaceState) => void;
    const refreshTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveRefresh = resolve;
    });
    const cancellation = { isCancellationRequested: false };
    const workspace = makeWorkspace({ refreshWorkspace: () => refreshTask });
    const originalRoot = workspace.payload.root;
    const resultPromise = workspace.setStrategy('full', { cancellation });

    cancellation.isCancellationRequested = true;
    resolveRefresh({
      session: makeSession(),
      projection: makeProjectionForStrategy('full'),
      candidateFactories: makeCandidateFactoriesForStrategy('full'),
    });
    const result = await resultPromise;

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.diagnostics[0]?.code, 'CONFIGURATION_COMPARE_CANCELLED');
    assert.strictEqual(result.payload.strategy, 'right');
    assert.strictEqual(result.payload.root, originalRoot);
    assert.strictEqual(workspace.payload.strategy, 'right');
    workspace.dispose();
  });

  test('allows retrying a strategy after its compare refresh fails while keeping the old snapshot locked', async () => {
    let refreshCount = 0;
    const workspace = makeWorkspace({
      refreshWorkspace: async (strategy) => {
        refreshCount += 1;
        if (refreshCount === 1) {
          throw new Error('temporary compare failure');
        }
        return {
          session: makeSession(),
          projection: makeProjectionForStrategy(strategy),
          candidateFactories: makeCandidateFactoriesForStrategy(strategy),
        };
      },
    });
    const originalRoot = workspace.payload.root;

    const failed = await workspace.setStrategy('full');

    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.diagnostics[0]?.code, 'CONFIG_COMPARE_REFRESH_FAILED');
    assert.strictEqual(workspace.payload.strategy, 'right');
    assert.strictEqual(workspace.payload.root, originalRoot);
    assert.strictEqual(workspace.payload.locked, true);
    const previewWhileLocked = await workspace.createPreviewForNodeIds([
      'bsl:routine:Catalog.Products.Object:run',
    ]);
    assert.strictEqual(previewWhileLocked.ok, false);
    assert.strictEqual(previewWhileLocked.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');

    const retried = await workspace.setStrategy('full');

    assert.strictEqual(retried.ok, true);
    assert.strictEqual(refreshCount, 2);
    assert.strictEqual(retried.payload.strategy, 'full');
    assert.strictEqual(retried.payload.root.id, 'configCompare:full');
    assert.strictEqual(retried.payload.locked, false);
    workspace.dispose();
  });

  test('allows retrying a cancelled strategy refresh after preserving the committed snapshot', async () => {
    let resolveFirstRefresh!: (state: ConfigurationCompareWorkspaceState) => void;
    let refreshCount = 0;
    const cancellation = { isCancellationRequested: false };
    const workspace = makeWorkspace({
      refreshWorkspace: async (strategy) => {
        refreshCount += 1;
        if (refreshCount === 1) {
          return new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
            resolveFirstRefresh = resolve;
          });
        }
        return {
          session: makeSession(),
          projection: makeProjectionForStrategy(strategy),
          candidateFactories: makeCandidateFactoriesForStrategy(strategy),
        };
      },
    });
    const originalRoot = workspace.payload.root;
    const cancelledStrategy = workspace.setStrategy('full', { cancellation });
    const cancelledSession = makeSession();

    cancellation.isCancellationRequested = true;
    resolveFirstRefresh({
      session: cancelledSession,
      projection: makeProjectionForStrategy('full'),
      candidateFactories: makeCandidateFactoriesForStrategy('full'),
    });
    const cancelled = await cancelledStrategy;

    assert.strictEqual(cancelled.ok, false);
    assert.strictEqual(cancelled.diagnostics[0]?.code, 'CONFIGURATION_COMPARE_CANCELLED');
    assert.strictEqual(workspace.payload.strategy, 'right');
    assert.strictEqual(workspace.payload.root, originalRoot);
    assert.strictEqual(workspace.payload.locked, true);
    const previewWhileLocked = await workspace.createPreviewForNodeIds([
      'bsl:routine:Catalog.Products.Object:run',
    ]);
    assert.strictEqual(previewWhileLocked.ok, false);
    assert.strictEqual(previewWhileLocked.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');

    const retried = await workspace.setStrategy('full');

    assert.strictEqual(retried.ok, true);
    assert.strictEqual(refreshCount, 2);
    assert.strictEqual(retried.payload.strategy, 'full');
    assert.strictEqual(retried.payload.root.id, 'configCompare:full');
    assert.strictEqual(retried.payload.locked, false);
    workspace.dispose();
  });

  test('does not let a stale in-flight refresh bypass a recovery lock', async () => {
    let resolveOldRefresh!: (state: ConfigurationCompareWorkspaceState) => void;
    let refreshCalls = 0;
    const oldRefreshState = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveOldRefresh = resolve;
    });
    const workspace = makeWorkspace({
      executeMerge: async (input) => ({
        ...emptyExecutionResult(input.preflight.previewId),
        receipt: {
          status: 'recoveryRequired',
          code: 'RECOVERY_REQUIRED',
          message: 'Injected recovery uncertainty.',
          kind: 'configuration-compare-merge',
          resourcePath: path.join('repo', 'left'),
        },
      }),
      refreshWorkspace: async (strategy) => {
        refreshCalls += 1;
        if (refreshCalls === 1) {
          return oldRefreshState;
        }
        return {
          session: makeSession(),
          projection: makeProjectionForStrategy(strategy),
          candidateFactories: makeCandidateFactoriesForStrategy(strategy),
        };
      },
    });

    const staleRefresh = workspace.refresh();
    const currentRefresh = await workspace.refresh();
    assert.strictEqual(currentRefresh.ok, true);
    assert.strictEqual(workspace.payload.locked, false);

    const preview = await workspace.createPreviewForNodeIds([
      'bsl:routine:Catalog.Products.Object:run',
    ]);
    assert.strictEqual(preview.ok, true);
    workspace.approvePreview(preview.preview.previewId);
    const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
      refreshAfterExecute: true,
    });
    assert.strictEqual(execution.ok, false);
    assert.strictEqual(execution.locked, true);

    const strategyAfterRecovery = await workspace.setStrategy('left');
    assert.strictEqual(strategyAfterRecovery.ok, false);
    assert.strictEqual(strategyAfterRecovery.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');
    assert.strictEqual(refreshCalls, 2, 'recovery lock must prevent a third compare refresh');

    resolveOldRefresh({
      session: makeSession(),
      projection: makeProjection(),
      candidateFactories: makeCandidateFactories(),
    });
    const staleResult = await staleRefresh;
    assert.strictEqual(staleResult.ok, false);
    assert.strictEqual(workspace.payload.locked, true);
    assert.strictEqual(refreshCalls, 2);
    workspace.dispose();
  });

  test('a stale strategy change cannot roll back the latest committed strategy', async () => {
    let resolveEarlier!: (state: ConfigurationCompareWorkspaceState) => void;
    let resolveLater!: (state: ConfigurationCompareWorkspaceState) => void;
    const earlierTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveEarlier = resolve;
    });
    const laterTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveLater = resolve;
    });
    const laterCancellation = { isCancellationRequested: false };
    let refreshCount = 0;
    const workspace = makeWorkspace({
      refreshWorkspace: () => (++refreshCount === 1 ? earlierTask : laterTask),
    });
    const originalRoot = workspace.payload.root;

    const earlierStrategy = workspace.setStrategy('full');
    const laterStrategy = workspace.setStrategy('left', { cancellation: laterCancellation });
    laterCancellation.isCancellationRequested = true;
    resolveLater({
      session: makeSession(),
      projection: makeProjectionForStrategy('left'),
      candidateFactories: makeCandidateFactoriesForStrategy('left'),
    });
    const laterResult = await laterStrategy;
    resolveEarlier({
      session: makeSession(),
      projection: makeProjectionForStrategy('full'),
      candidateFactories: makeCandidateFactoriesForStrategy('full'),
    });
    const earlierResult = await earlierStrategy;

    assert.strictEqual(laterResult.ok, false);
    assert.strictEqual(earlierResult.ok, false);
    assert.strictEqual(workspace.payload.strategy, 'right');
    assert.strictEqual(workspace.payload.root, originalRoot);
    assert.strictEqual(workspace.payload.locked, true);
    workspace.dispose();
  });

  test('a cancelled older refresh cannot replace or relock a newer result', async () => {
    let resolveOlder!: (state: ConfigurationCompareWorkspaceState) => void;
    const olderTask = new Promise<ConfigurationCompareWorkspaceState>((resolve) => {
      resolveOlder = resolve;
    });
    const olderSession = makeSession();
    let olderDisposals = 0;
    const disposeOlder = olderSession.dispose.bind(olderSession);
    olderSession.dispose = () => {
      olderDisposals += 1;
      disposeOlder();
    };
    const newerState: ConfigurationCompareWorkspaceState = {
      session: makeSession(),
      projection: makeProjectionForStrategy('full'),
      candidateFactories: makeCandidateFactoriesForStrategy('full'),
    };
    const newerRoot = newerState.projection.root;
    let refreshCount = 0;
    const workspace = makeWorkspace({
      refreshWorkspace: () => (++refreshCount === 1 ? olderTask : Promise.resolve(newerState)),
    });
    const cancellation = { isCancellationRequested: false };

    const olderResultPromise = workspace.refresh({ cancellation });
    const newerResult = await workspace.refresh();
    cancellation.isCancellationRequested = true;
    resolveOlder({
      session: olderSession,
      projection: makeProjectionForStrategy('right'),
      candidateFactories: makeCandidateFactories(),
    });
    const olderResult = await olderResultPromise;

    assert.strictEqual(newerResult.ok, true);
    assert.strictEqual(olderResult.ok, false);
    assert.strictEqual(olderResult.locked, false);
    assert.strictEqual(olderDisposals, 1);
    assert.strictEqual(workspace.payload.root, newerRoot);
    assert.strictEqual(workspace.payload.locked, false);
    workspace.dispose();
  });

  test('successful execute reports and locks refresh failure diagnostics', async () => {
    const workspace = makeWorkspace({
      refreshWorkspace: async () => {
        throw new Error('refresh denied');
      },
    });
    const preview = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);
    assert.strictEqual(preview.ok, true);
    workspace.approvePreview(preview.preview.previewId);

    const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
      refreshAfterExecute: true,
    });
    const afterFailure = await workspace.createPreviewForNodeIds(['bsl:routine:Catalog.Products.Object:run']);

    assert.strictEqual(execution.ok, true);
    assert.strictEqual(execution.locked, true);
    assert.ok(
      execution.diagnostics.some((diagnostic) => diagnostic.code === 'CONFIG_COMPARE_REFRESH_FAILED')
    );
    assert.strictEqual(afterFailure.ok, false);
    assert.strictEqual(afterFailure.diagnostics[0]?.code, 'CONFIG_COMPARE_WORKSPACE_LOCKED');
  });

  test('setStrategy refreshes projection stats and executable node ids for selected strategy', async () => {
    const refreshStrategies: string[] = [];
    const options: CompareBuildOptions = {
      cancellation: { isCancellationRequested: false },
      onProgress: () => undefined,
    };
    let receivedOptions: CompareBuildOptions | undefined;
    const workspace = makeWorkspace({
      refreshWorkspace: async (strategy, refreshOptions) => {
        refreshStrategies.push(strategy);
        receivedOptions = refreshOptions;
        return {
          session: makeSession(),
          projection: makeProjectionForStrategy(strategy),
          candidateFactories: makeCandidateFactoriesForStrategy(strategy),
        };
      },
    });

    const result = await workspace.setStrategy('full', options);

    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(refreshStrategies, ['full']);
    assert.strictEqual(result.payload.strategy, 'full');
    assert.strictEqual(result.payload.root.id, 'configCompare:full');
    assert.strictEqual(receivedOptions, options);
    assert.deepStrictEqual(result.payload.stats, { total: 3, different: 3, mergeable: 2 });
    assert.deepStrictEqual(workspace.listMergeableNodeIds(), [
      'bsl:routine:Catalog.Products.Object:added',
      'bsl:routine:Catalog.Products.Object:run',
    ]);
  });
});

interface WorkspaceOptions {
  candidate?: MergeCandidate;
  candidateResult?: Awaited<ReturnType<ExecutableCandidateFactory>>;
  includeAddedCandidate?: boolean;
  executeMerge?: ConstructorParameters<typeof ConfigurationCompareWorkspace>[0]['executeMerge'];
  refreshWorkspace?: ConstructorParameters<typeof ConfigurationCompareWorkspace>[0]['refreshWorkspace'];
}

function makeWorkspace(options: WorkspaceOptions = {}): ConfigurationCompareWorkspace {
  const session = makeSession();
  return new ConfigurationCompareWorkspace({
    session,
    projection: makeProjection(),
    leftRootPath: path.join('repo', 'left'),
    rightRootPath: path.join('repo', 'right'),
    candidateFactories: makeCandidateFactories(options),
    createdAt: new Date('2026-05-30T10:10:00.000Z'),
    backupRootPath: path.join('repo', 'backups'),
    executeMerge: options.executeMerge ?? (async (input) => emptyExecutionResult(input.preflight.previewId)),
    refreshWorkspace:
      options.refreshWorkspace ??
      (async () => ({
        session: makeSession(),
        projection: makeProjection(),
        candidateFactories: new Map(),
      })),
  });
}

function makeCandidateFactories(
  options: Pick<WorkspaceOptions, 'candidate' | 'candidateResult' | 'includeAddedCandidate'> = {}
): Map<string, ExecutableCandidateFactory> {
  const candidateFactories = new Map<string, ExecutableCandidateFactory>([
    [
      'bsl:routine:Catalog.Products.Object:run',
      async () => ({
        ...(options.candidateResult ?? {
          ok: true,
          candidate: options.candidate ?? logicalCandidate(createAutoLogicalPlan(), 'run'),
        }),
      }),
    ],
  ]);
  if (options.includeAddedCandidate) {
    candidateFactories.set(
      'bsl:routine:Catalog.Products.Object:added',
      async () => ({
        ok: true,
        candidate: logicalCandidate(createAutoLogicalPlan(), 'added'),
      })
    );
  }

  return candidateFactories;
}

function makeCandidateFactoriesForStrategy(strategy: 'left' | 'right' | 'full'): Map<string, ExecutableCandidateFactory> {
  if (strategy === 'full') {
    return makeCandidateFactories({ includeAddedCandidate: true });
  }

  return new Map([
    ['bsl:routine:Catalog.Products.Object:run', makeCandidateFactories().get('bsl:routine:Catalog.Products.Object:run')!],
  ]);
}

function makeProjection() {
  const root: CompareTreeNode = {
    id: 'configCompare',
    label: 'Configuration compare',
    kind: 'configCompare',
    status: 'changed',
    children: [
      branch('bsl', 'BSL routines', [
        branch('bsl:module:Catalog.Products.Object', 'Catalog.Products.Object', [
          routineNode('run', 'Run', 'changed', true),
          routineNode('added', 'Added', 'rightOnly', false),
          routineNode('deleted', 'Deleted', 'leftOnly', false),
          routineNode('save', 'Save', 'changed', false),
        ]),
      ]),
    ],
  };

  return {
    root,
    stats: { total: 6, different: 4, mergeable: 2 },
  };
}

function makeProjectionForStrategy(strategy: 'left' | 'right' | 'full') {
  const projection = makeProjection();
  if (strategy !== 'full') {
    return projection;
  }

  return {
    root: {
      ...projection.root,
      id: 'configCompare:full',
    },
    stats: { total: 3, different: 3, mergeable: 2 },
  };
}

function branch(id: string, label: string, children: CompareTreeNode[]): CompareTreeNode {
  return {
    id,
    label,
    kind: id.startsWith('bsl:module') ? 'bslModule' : 'bslGroup',
    status: 'changed',
    children,
  };
}

function routineNode(
  suffix: string,
  label: string,
  status: CompareTreeNode['status'],
  mergeable: boolean
): CompareTreeNode {
  return {
    id: `bsl:routine:Catalog.Products.Object:${suffix}`,
    label,
    kind: 'bslRoutine',
    status,
    mergeable,
    mergeState: mergeable ? { state: 'ready', targetFilePath: 'ObjectModule.bsl' } : { state: 'readOnly' },
    children: [],
  };
}

function logicalCandidate(plan: BslRoutineLogicalMergePlan, suffix = 'run'): MergeCandidate {
  return {
    kind: 'bslLogicalRoutineMerge',
    sourceId: 'right-source',
    snapshotId: 'snapshot-right-1',
    nodeId: `bsl:routine:Catalog.Products.Object:${suffix}`,
    targetUri: 'file:///repo/Catalogs/Products/Ext/ObjectModule.bsl',
    expectedOldHash: 'sha256:old',
    newHash: 'sha256:new',
    logicalRoutine: {
      moduleId: 'Catalog.Products.Object',
      current: snapshot(defaultBaseRoutine()),
      plan,
    },
  };
}

function manualCandidate(): MergeCandidate {
  return logicalCandidate({
    ...createAutoLogicalPlan(),
    status: 'manual',
    operations: [],
    diagnostics: [
      {
        reason: 'changed-existing-node',
        message: 'Existing routine logic changed.',
      },
    ],
  });
}

function fileDeleteCandidate(): MergeCandidate {
  return {
    kind: 'fileDelete',
    sourceId: 'right-source',
    snapshotId: 'snapshot-right-1',
    nodeId: 'bsl:routine:Catalog.Products.Object:run',
    targetUri: 'file:///repo/Catalogs/Products/Ext/ObjectModule.bsl',
    expectedOldHash: 'sha256:old',
    fileOperation: {
      kind: 'fileDelete',
      targetPath: 'file:///repo/Catalogs/Products/Ext/ObjectModule.bsl',
      expectedOldHash: 'sha256:old',
      destructive: true,
    },
  };
}

function createAutoLogicalPlan(): BslRoutineLogicalMergePlan {
  const base = snapshot(defaultBaseRoutine());
  return createBslRoutineLogicalMergePlan({
    moduleId: 'Catalog.Products.Object',
    base,
    current: base,
    incoming: snapshot(defaultIncomingRoutine()),
  });
}

function snapshot(source: string) {
  const module = indexBslModuleSource({
    identity: makeIdentity(),
    source,
  });
  return {
    source,
    routine: module.routines[0],
  };
}

function makeIdentity(): BslModuleIdentity {
  return {
    sourceId: 'left-source',
    side: 'left',
    filePath: path.join('repo', 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'),
    configRoot: 'repo',
    metadataType: 'Catalog',
    objectName: 'Products',
    moduleKind: 'Object',
    moduleId: 'Catalog.Products.Object',
    displayName: 'Catalog.Products.Object',
  };
}

function makeSession(): CompareSession {
  const session = CompareSession.create({
    sessionId: 'session-1',
    createdAt: '2026-05-30T10:00:00.000Z',
    sources: [
      {
        sourceId: 'left-source',
        side: 'left',
        kind: 'workspace',
        displayName: 'Current workspace',
        rootUri: 'file:///repo',
        writable: true,
      },
      {
        sourceId: 'right-source',
        side: 'right',
        kind: 'file',
        displayName: 'Incoming files',
        rootUri: 'file:///right',
        writable: false,
      },
    ],
  });

  session.registerSnapshot(snapshotContract('snapshot-left-1', 'left-source', 'left'));
  session.registerSnapshot(snapshotContract('snapshot-right-1', 'right-source', 'right'));
  return session;
}

function snapshotContract(snapshotId: string, sourceId: string, side: string) {
  return {
    snapshotId,
    sourceId,
    snapshotRoot: `file:///snapshot/${side}`,
    origin: `file:///${side}`,
    createdAt: '2026-05-30T10:00:00.000Z',
    retentionUntil: '2026-05-30T12:00:00.000Z',
    sourceRevision: `test:${side}`,
    readOnly: side === 'right',
    cleanupPolicy: 'deleteOnSessionClose' as const,
    contentHash: `sha256:${side}`,
  };
}

function defaultBaseRoutine(): string {
  return [
    'Procedure Run()',
    '  If A Then',
    '    A = 1;',
    '  EndIf;',
    '  If B Then',
    '    B = 1;',
    '  EndIf;',
    'EndProcedure',
  ].join('\n');
}

function defaultIncomingRoutine(): string {
  return [
    'Procedure Run()',
    '  If A Then',
    '    A = 1;',
    '  EndIf;',
    '  Try',
    '    C = 1;',
    '  Except',
    '    C = 0;',
    '  EndTry;',
    '  If B Then',
    '    B = 1;',
    '  EndIf;',
    'EndProcedure',
  ].join('\n');
}

function emptyExecutionResult(previewId: string) {
  return {
    previewId,
    approvedPreviewId: previewId,
    applied: [],
    skipped: [],
    failed: [],
    backupPaths: [],
    diagnostics: [] as CompareMessage[],
  };
}

function failedExecutionResult(previewId: string) {
  return {
    ...emptyExecutionResult(previewId),
    failed: [
      {
        operationId: previewId,
        kind: 'bslLogicalRoutineMerge' as const,
        code: 'TEST_STOP_AFTER_PREFLIGHT',
        message: 'Test captured preflight.',
      },
    ],
  };
}
