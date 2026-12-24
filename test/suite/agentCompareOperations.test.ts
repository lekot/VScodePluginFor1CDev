import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import {
  AgentCompareOperations,
  AgentCompareSessionRegistry,
} from '../../src/agent/agentCompareOperations';
import type { AgentCompareExecuteData, AgentCompareStartData } from '../../src/agent/agentCompareTypes';
import { DebugSessionRegistry } from '../../src/agent/debugSessionRegistry';
import { createEmptyWorkspaceRegistryProvider, registerAgentCommands } from '../helpers/agentCommandRegistration';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';

const NS = 'xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

suite('Agent Compare & Merge operations (MCP)', () => {
  test('validates paths, runs full start -> list -> pair -> preview -> execute -> close lifecycle, and enforces destructive confirmation', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '1cviewer-agent-cmp-'));
    const registry = new AgentCompareSessionRegistry();
    const ops = new AgentCompareOperations(registry);
    try {
      const leftRoot = path.join(tempDir, 'left');
      const rightRoot = path.join(tempDir, 'right');
      const backupRoot = path.join(tempDir, 'backups');

      const missing = await ops.start(
        { targetPath: path.join(tempDir, 'missing'), sourcePath: rightRoot },
        { resolveConfigurationRoot: async () => ({ rootPath: leftRoot }), backupBasePath: backupRoot }
      );
      assert.strictEqual(missing.success, false);
      assert.strictEqual(missing.code, 'INVALID_PATH');

      await writeFixture(leftRoot, {
        name: 'TargetCF',
        registers: [{
          name: 'RegA',
          uuid: '11111111-1111-4111-8111-111111111111',
          children: [
            '<Attribute uuid="11111111-1111-4111-8111-000000000001"><Properties><Name>Existing</Name><Comment>Old</Comment></Properties></Attribute>',
            '<Attribute uuid="11111111-1111-4111-8111-000000000009"><Properties><Name>OnlyLeft</Name><Comment>DeleteMe</Comment></Properties></Attribute>',
          ].join(''),
          bsl: 'Процедура Целевая()\nКонецПроцедуры\n',
        }],
      });
      await writeFixture(rightRoot, {
        name: 'SourceCF',
        registers: [{
          name: 'RegB',
          uuid: '22222222-2222-4222-8222-222222222222',
          children: [
            '<Attribute uuid="22222222-2222-4222-8222-000000000001"><Properties><Name>Existing</Name><Comment>NewFromRegB</Comment></Properties></Attribute>',
            `<Attribute uuid="22222222-2222-4222-8222-000000000002"><Properties><Name>LongField</Name><Comment>${'x'.repeat(700)}</Comment><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>`,
          ].join(''),
          bsl: 'Процедура Целевая()\nКонецПроцедуры\n\nПроцедура ИзRegB()\nКонецПроцедуры\n',
        }],
      });

      const started = await ops.start(
        { targetPath: leftRoot, sourcePath: rightRoot, strategy: 'full' },
        {
          resolveConfigurationRoot: async () => ({ rootPath: leftRoot }),
          resolveExtensionBaseRoots: async () => ({}),
          backupBasePath: backupRoot,
        }
      );
      assert.strictEqual(started.success, true, started.error);
      const sessionId = started.data!.sessionId;
      assert.strictEqual(started.data!.mode, 'configuration');
      assert.strictEqual(started.data!.strategy, 'full');

      const candidates = await ops.pair({ sessionId, action: 'candidates', metadataType: 'InformationRegister' });
      assert.strictEqual(candidates.success, true);
      assert.deepStrictEqual(candidates.data!.candidates!.left.map((c) => c.qualifiedName), ['InformationRegister.RegA']);
      assert.deepStrictEqual(candidates.data!.candidates!.right.map((c) => c.qualifiedName), ['InformationRegister.RegB']);

      const addedPair = await ops.pair({
        sessionId,
        action: 'add',
        leftQualifiedName: 'InformationRegister.RegA',
        rightQualifiedName: 'InformationRegister.RegB',
      });
      assert.strictEqual(addedPair.success, true, addedPair.error);
      assert.strictEqual(addedPair.data!.customPairs.length, 1);

      const listAll = ops.list({ sessionId, mergeableOnly: true, limit: 100 });
      assert.strictEqual(listAll.success, true);
      assert.ok(listAll.data!.totalMatched >= 4);
      assert.strictEqual(listAll.data!.hasMore, false);
      // Root <Properties> must pair cleanly instead of exposing destructive RegA delete / RegB insert.
      assert.ok(!listAll.data!.items.some((item) => item.kind === 'xmlElement' && (item.label === 'RegA' || item.label === 'RegB')));

      const paged = ops.list({ sessionId, mergeableOnly: true, limit: 1, offset: 0 });
      assert.strictEqual(paged.success, true);
      assert.strictEqual(paged.data!.returned, 1);
      assert.strictEqual(paged.data!.hasMore, true);

      const longField = ops.list({ sessionId, query: 'LongField', mergeableOnly: true });
      assert.strictEqual(longField.success, true);
      const longItem = longField.data!.items.find((item) => item.label === 'LongField');
      assert.ok(longItem, 'expected LongField mergeable item');
      if (longItem!.rightValue) {
        assert.ok(longItem!.rightValue.length <= 501, 'values must be truncated for agent context');
      }

      const commentItem = listAll.data!.items.find((item) => item.label === 'Comment' && item.rightValue === 'NewFromRegB');
      const onlyLeftItem = listAll.data!.items.find((item) => item.label === 'OnlyLeft' && item.status === 'leftOnly');
      const routineItem = listAll.data!.items.find((item) => item.kind === 'bslRoutine' && item.label === 'ИзRegB');
      assert.ok(commentItem, 'expected Comment diff on same-name attribute');
      assert.ok(onlyLeftItem, 'expected leftOnly OnlyLeft deletion item');
      assert.ok(routineItem, 'expected BSL routine diff on paired Register');

      const preview = await ops.preview({
        sessionId,
        nodeIds: [longItem!.nodeId, commentItem!.nodeId, onlyLeftItem!.nodeId, routineItem!.nodeId],
      });
      assert.strictEqual(preview.success, true, preview.error);
      assert.ok(preview.data!.destructiveCount > 0, 'deleting OnlyLeft should be destructive');

      // Refuses destructive execution without explicit destructiveConfirmed: true
      const denied = await ops.execute({ sessionId, previewId: preview.data!.previewId });
      assert.strictEqual(denied.success, false);
      assert.strictEqual(denied.code, 'DESTRUCTIVE_CONFIRMATION_REQUIRED');

      // Executes cleanly with confirmation (skips automatic full refresh by default)
      const executed = await ops.execute({
        sessionId,
        previewId: preview.data!.previewId,
        destructiveConfirmed: true,
      });
      assert.strictEqual(executed.success, true, executed.error);
      assert.strictEqual(executed.data!.refreshed, false);
      assert.ok(executed.data!.appliedCount >= 2);
      assert.ok(executed.data!.backupPaths.length > 0);

      const regAXml = await fs.readFile(path.join(leftRoot, 'InformationRegisters', 'RegA.xml'), 'utf8');
      assert.match(regAXml, /uuid="11111111-1111-4111-8111-111111111111"/u);
      assert.match(regAXml, /<Name>RegA<\/Name>/u);
      assert.match(regAXml, /<Comment(?:\s[^>]*)?>NewFromRegB<\/Comment>/u);
      assert.match(regAXml, /LongField/u);
      assert.doesNotMatch(regAXml, /OnlyLeft/u);

      const regABsl = await fs.readFile(path.join(leftRoot, 'InformationRegisters', 'RegA', 'Ext', 'RecordSetModule.bsl'), 'utf8');
      assert.match(regABsl, /Целевая/u);
      assert.match(regABsl, /ИзRegB/u);

      const removed = await ops.pair({
        sessionId,
        action: 'remove',
        leftQualifiedName: 'InformationRegister.RegA',
        rightQualifiedName: 'InformationRegister.RegB',
      });
      assert.strictEqual(removed.success, true);
      assert.deepStrictEqual(removed.data!.customPairs, []);

      const closed = ops.close({ sessionId });
      assert.deepStrictEqual(closed, { success: true, data: { sessionId, closed: true } });
      assert.deepStrictEqual(ops.close({ sessionId }), { success: true, data: { sessionId, closed: false } });
      assert.strictEqual(ops.list({ sessionId }).code, 'COMPARE_SESSION_NOT_FOUND');
    } finally {
      registry.dispose();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test('evicts least-recently-used compare session when registry exceeds capacity', () => {
    const registry = new AgentCompareSessionRegistry(2);
    const disposed: string[] = [];
    const make = (id: string) => ({
      sessionId: id,
      workspace: { dispose: () => { disposed.push(id); } } as never,
      targetRootPath: id,
      sourceRootPath: id,
    });
    registry.register(make('s1'));
    registry.register(make('s2'));
    assert.ok(registry.get('s1')); // touch s1 so s2 becomes LRU
    registry.register(make('s3'));
    assert.deepStrictEqual(disposed, ['s2']);
    assert.strictEqual(registry.size, 2);
    registry.dispose();
    assert.deepStrictEqual(disposed, ['s2', 's1', 's3']);
  });

  test('supports registered VS Code commands including background start task', async () => {
    resetVscodeTestState();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '1cviewer-agent-cmp-cmd-'));
    const context = {
      subscriptions: [] as Array<{ dispose(): void }>,
      globalStorageUri: { fsPath: path.join(tempDir, 'storage') },
    };
    try {
      const leftRoot = path.join(tempDir, 'left');
      const rightRoot = path.join(tempDir, 'right');
      await writeFixture(leftRoot, { name: 'A', registers: [] });
      await writeFixture(rightRoot, { name: 'B', registers: [] });

      const { taskManager } = registerAgentCommands(
        context as never,
        () => null,
        createEmptyWorkspaceRegistryProvider(),
        new DebugSessionRegistry()
      );
      const startHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.compare.start')!;
      const closeHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.compare.close')!;
      const bg = await startHandler({ targetPath: leftRoot, sourcePath: rightRoot, background: true }) as {
        success: boolean;
        data?: { taskId: string };
      };
      assert.strictEqual(bg.success, true);
      const taskId = bg.data!.taskId;
      let result: { success: boolean; data?: AgentCompareStartData } | undefined;
      for (let i = 0; i < 80; i += 1) {
        const snapshot = taskManager.result(taskId);
        if (snapshot.success && snapshot.data && snapshot.data.status !== 'running') {
          result = snapshot.data.result as { success: boolean; data?: AgentCompareStartData } | undefined;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(result?.success, `expected completed background compare task: ${JSON.stringify(result)}`);
      const closed = await closeHandler({ sessionId: result!.data!.sessionId }) as {
        success: boolean;
        data?: AgentCompareExecuteData | { closed: boolean };
      };
      assert.strictEqual(closed.success, true);
    } finally {
      for (const sub of context.subscriptions) {
        sub.dispose();
      }
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});

async function writeFixture(
  root: string,
  spec: {
    name: string;
    registers: Array<{ name: string; uuid: string; children: string; bsl?: string }>;
  }
): Promise<void> {
  await fs.mkdir(path.join(root, 'InformationRegisters'), { recursive: true });
  const childObjects: string[] = [];
  for (const reg of spec.registers) {
    childObjects.push(`<InformationRegister>${reg.name}</InformationRegister>`);
    await fs.writeFile(
      path.join(root, 'InformationRegisters', `${reg.name}.xml`),
      `<MetaDataObject ${NS} version="2.20"><InformationRegister uuid="${reg.uuid}"><InternalInfo/><Properties><Name>${reg.name}</Name></Properties><ChildObjects>${reg.children}</ChildObjects></InformationRegister></MetaDataObject>`,
      'utf8'
    );
    if (reg.bsl) {
      const extDir = path.join(root, 'InformationRegisters', reg.name, 'Ext');
      await fs.mkdir(extDir, { recursive: true });
      await fs.writeFile(path.join(extDir, 'RecordSetModule.bsl'), reg.bsl, 'utf8');
    }
  }
  await fs.writeFile(
    path.join(root, 'Configuration.xml'),
    `<MetaDataObject ${NS} version="2.20"><Configuration uuid="00000000-0000-4000-8000-000000000001"><InternalInfo/><Properties><Name>${spec.name}</Name></Properties><ChildObjects>${childObjects.join('')}</ChildObjects></Configuration></MetaDataObject>`,
    'utf8'
  );
}
