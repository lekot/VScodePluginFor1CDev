import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { performance } from 'perf_hooks';

import {
  buildBslModuleIndex,
  indexBslModuleFile,
  resolveSupportedBslModuleIdentity,
  type BslModuleLocationResolver,
  type BslModuleFileInput,
} from '../../../src/compareMerge/bsl/bslModuleIndexer';
import { locateMetadataFileWithinRoot } from '../../../src/services/metadataFileLocator';

suite('BslModuleIndexerCooperative', () => {
  test('uses one supplied location resolver without filesystem fallback', () => {
    const input = createInputs(1)[0]!;
    let resolverCalls = 0;
    const originalRealpath = fs.realpathSync.native;
    let realpathCalls = 0;
    Reflect.set(fs.realpathSync, 'native', new Proxy(originalRealpath, {
      apply(target, thisArg, args) {
        realpathCalls += 1;
        return Reflect.apply(target, thisArg, args);
      },
    }));

    try {
      const resolver: BslModuleLocationResolver = (filePath, configRoots) => {
        resolverCalls += 1;
        assert.strictEqual(filePath, input.filePath);
        assert.deepStrictEqual(configRoots, input.configRoots);
        return locateMetadataFileWithinRoot(filePath, configRoots[0]!);
      };
      const result = resolveSupportedBslModuleIdentity(input, resolver);

      assert.strictEqual(resolverCalls, 1);
      assert.strictEqual(realpathCalls, 0);
      assert.strictEqual(result.identity?.moduleId, 'CommonModule.Module0');
    } finally {
      Reflect.set(fs.realpathSync, 'native', originalRealpath);
    }
  });

  test('keeps the filesystem-aware resolver as the default', () => {
    const input = createInputs(1)[0]!;
    const originalRealpath = fs.realpathSync.native;
    let realpathCalls = 0;
    Reflect.set(fs.realpathSync, 'native', new Proxy(originalRealpath, {
      apply(target, thisArg, args) {
        realpathCalls += 1;
        return Reflect.apply(target, thisArg, args);
      },
    }));

    try {
      const result = resolveSupportedBslModuleIdentity(input);
      assert.strictEqual(result.identity?.moduleId, 'CommonModule.Module0');
      assert.ok(realpathCalls > 0);
    } finally {
      Reflect.set(fs.realpathSync, 'native', originalRealpath);
    }
  });

  test('assigns distinct identities to same-named CommonModule, HTTPService and WebService modules', () => {
    const root = path.join(os.tmpdir(), 'bsl-indexer-cooperative');
    const owners = [
      {
        folder: 'CommonModules',
        metadataType: 'CommonModule',
        expectedModuleId: 'CommonModule.Shared',
      },
      {
        folder: 'HTTPServices',
        metadataType: 'HTTPService',
        expectedModuleId: 'HTTPService.Shared',
      },
      {
        folder: 'WebServices',
        metadataType: 'WebService',
        expectedModuleId: 'WebService.Shared',
      },
    ];

    const identities = owners.map((owner) => {
      const input: BslModuleFileInput = {
        sourceId: 'left-source',
        side: 'left',
        filePath: path.join(root, owner.folder, 'Shared', 'Ext', 'Module.bsl'),
        configRoots: [root],
        source: 'Procedure Work()\nEndProcedure',
      };
      const result = resolveSupportedBslModuleIdentity(
        input,
        (filePath, configRoots) => locateMetadataFileWithinRoot(filePath, configRoots[0]!)
      );
      assert.ok(result.identity, `${owner.metadataType} should resolve its registered Module.bsl`);
      assert.strictEqual(result.identity!.metadataType, owner.metadataType);
      assert.strictEqual(result.identity!.objectName, 'Shared');
      assert.strictEqual(result.identity!.moduleId, owner.expectedModuleId);
      assert.strictEqual(result.identity!.moduleKind, 'CommonModule');
      return result.identity!.moduleId;
    });

    assert.strictEqual(new Set(identities).size, owners.length, 'owner types must not collide by name');
  });

  test('yields to cancellation after the module batch limit', async () => {
    const originalNow = performance.now;
    const cancellation = { isCancellationRequested: false };
    performance.now = () => 0;
    const cancellationImmediate = setImmediate(() => {
      cancellation.isCancellationRequested = true;
    });

    try {
      await assert.rejects(
        buildBslModuleIndex(createInputs(1024), cancellation),
        isCompareCancelled
      );
    } finally {
      performance.now = originalNow;
      clearImmediate(cancellationImmediate);
    }
  });

  test('yields after the time budget before reaching the module batch limit', async () => {
    const originalNow = performance.now;
    const cancellation = { isCancellationRequested: false };
    let nowCalls = 0;
    performance.now = () => nowCalls++ === 0 ? 0 : 8;
    const cancellationImmediate = setImmediate(() => {
      cancellation.isCancellationRequested = true;
    });

    try {
      await assert.rejects(
        buildBslModuleIndex(createInputs(1), cancellation),
        isCompareCancelled
      );
      assert.strictEqual(nowCalls, 2);
    } finally {
      performance.now = originalNow;
      clearImmediate(cancellationImmediate);
    }
  });

  test('preserves module and diagnostic order across cooperative batches', async () => {
    const inputs = createInputs(130).map((input, index) => {
      if (index % 4 === 1) {
        return { ...input, source: [
          'Procedure Duplicate()',
          'EndProcedure',
          'Procedure Duplicate()',
          'EndProcedure',
        ].join('\n') };
      }
      if (index % 4 === 2) {
        return { ...input, source: 'Procedure Broken(' };
      }
      if (index % 4 === 3) {
        return {
          ...input,
          filePath: path.join(os.tmpdir(), 'bsl-indexer-cooperative', 'Constants', `Constant${index}`, 'Ext', 'ValueManagerModule.bsl'),
        };
      }
      if (index === 0) {
        return {
          ...input,
          filePath: path.join(os.tmpdir(), 'bsl-indexer-cooperative', 'Unrecognized', `Module${index}.bsl`),
        };
      }
      return input;
    });
    const expectedModules = [];
    const expectedDiagnostics = [];
    for (const input of inputs) {
      const result = await indexBslModuleFile(input);
      expectedModules.push(...result.modules);
      expectedDiagnostics.push(...result.diagnostics);
    }

    const actual = await buildBslModuleIndex(inputs);

    assert.deepStrictEqual(actual, {
      modules: expectedModules,
      diagnostics: expectedDiagnostics,
    });
  });

  test('rejects a pre-cancelled nonempty batch before indexing', async () => {
    await assert.rejects(
      buildBslModuleIndex(createInputs(1), { isCancellationRequested: true }),
      isCompareCancelled
    );
  });

  test('returns an empty result for an empty pre-cancelled batch without yielding', async () => {
    const cancellation = { isCancellationRequested: true };
    let immediateRan = false;
    const immediate = setImmediate(() => {
      immediateRan = true;
    });

    try {
      const actual = await buildBslModuleIndex([], cancellation);
      assert.deepStrictEqual(actual, { modules: [], diagnostics: [] });
      assert.strictEqual(immediateRan, false);
    } finally {
      clearImmediate(immediate);
    }
  });
});

function createInputs(count: number): BslModuleFileInput[] {
  const root = path.join(os.tmpdir(), 'bsl-indexer-cooperative');
  return Array.from({ length: count }, (_, index) => ({
    sourceId: 'left-source',
    side: 'left',
    filePath: path.join(root, 'CommonModules', `Module${index}`, 'Ext', 'Module.bsl'),
    configRoots: [root],
    source: 'Procedure Work()\nEndProcedure',
  }));
}

function isCompareCancelled(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 'CONFIGURATION_COMPARE_CANCELLED';
}
