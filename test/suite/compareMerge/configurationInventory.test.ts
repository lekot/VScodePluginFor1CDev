import * as assert from 'assert';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import fsPromises = require('fs/promises');
import * as os from 'os';
import * as path from 'path';

import {
  appendHashedBslArtifacts,
  buildConfigurationInventory,
} from '../../../src/compareMerge/inventory/configurationInventory';
import { createArtifactUnit, hashFile } from '../../../src/compareMerge/inventory/configurationArtifacts';
import { indexMetadataFolder } from '../../../src/compareMerge/metadata/metadataIndexer';
import { buildConfigurationFileManifest } from '../../../src/compareMerge/inventory/configurationFileManifest';
import { appendCanonicalDirectoryEntryPath } from '../../../src/compareMerge/inventory/canonicalPathAppend';
import { createManifestRelativePathProjector } from '../../../src/compareMerge/inventory/manifestRelativePath';
import { buildSubtreePathCountViews } from '../../../src/compareMerge/inventory/subtreePathCountViews';
import { hydrateConfigurationInventoryFromManifest } from '../../../src/compareMerge/inventory/configurationInventory';
import {
  findInventoryObjectByDescriptor,
  metadataDescriptorPathKey,
  metadataManifestRelativePathKey,
} from '../../../src/compareMerge/metadataObjectLookup';
import type { MetadataIdentity } from '../../../src/compareMerge/domain/compareContracts';

suite('ConfigurationInventory', () => {
  test('appends canonical directory entries with exact path semantics for supported path flavors', () => {
    const cases: Array<{ api: typeof path.posix; parent: string; name: string } | { api: typeof path.win32; parent: string; name: string }> = [
      { api: path.posix, parent: '/', name: 'Пакеты\\Модуль.xml' },
      { api: path.posix, parent: '/tmp/MiXeD/Пакеты', name: 'Файл.xml' },
      { api: path.posix, parent: '.', name: 'Файл.xml' },
      { api: path.posix, parent: './', name: 'Файл.xml' },
      { api: path.win32, parent: 'C:\\', name: 'Пакеты.xml' },
      { api: path.win32, parent: 'C:\\MiXeD\\Пакеты', name: 'Файл.xml' },
      { api: path.win32, parent: '.', name: 'Файл.xml' },
      { api: path.win32, parent: '.\\', name: 'Файл.xml' },
      { api: path.win32, parent: 'C:.', name: 'Файл.xml' },
      { api: path.win32, parent: '\\\\server\\share\\', name: 'Файл.xml' },
    ];
    for (const { api, parent, name } of cases) {
      assert.strictEqual(appendCanonicalDirectoryEntryPath(parent, name, api), api.join(parent, name));
    }
    assert.strictEqual(appendCanonicalDirectoryEntryPath('/tmp/MiXeD', 'File\\Segment.xml', path.posix), '/tmp/MiXeD/File\\Segment.xml');
  });

  test('projects manifest relative paths byte-for-byte with platform-compatible fast-path and fallback behavior', () => {
    type RelativePathApi = Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'>;
    type ProjectionCase = { readonly name: string; readonly targetPath: string; readonly fastPath: boolean };
    const verify = (
      api: RelativePathApi,
      normalizedRootPath: string,
      cases: readonly ProjectionCase[],
    ): void => {
      let fallbackCalls = 0;
      const projector = createManifestRelativePathProjector(normalizedRootPath, {
        isAbsolute: (candidatePath) => api.isAbsolute(candidatePath),
        relative: (from, to) => {
          fallbackCalls += 1;
          return api.relative(from, to);
        },
        sep: api.sep,
      });

      for (const projectionCase of cases) {
        const fallbackCallsBefore = fallbackCalls;
        const actual = projector(projectionCase.targetPath);
        const expected = api.relative(normalizedRootPath, projectionCase.targetPath);
        assert.deepStrictEqual(
          Buffer.from(actual, 'utf8'),
          Buffer.from(expected, 'utf8'),
          `${projectionCase.name}: projected bytes must match the Node path flavor`,
        );
        assert.strictEqual(
          fallbackCalls - fallbackCallsBefore,
          projectionCase.fastPath ? 0 : 1,
          `${projectionCase.name}: unexpected path.relative fallback count`,
        );
      }
    };

    verify(path.posix, '/', [
      { name: 'POSIX root itself', targetPath: '/', fastPath: false },
      { name: 'POSIX root child', targetPath: '/Папка/Файл.xml', fastPath: true },
      { name: 'POSIX trailing-separator child', targetPath: '/Папка/Файл.xml/', fastPath: false },
    ]);

    const posixRoot = '/tmp/MiXeD/Мета/Root';
    verify(path.posix, posixRoot, [
      { name: 'POSIX nested root itself', targetPath: posixRoot, fastPath: false },
      { name: 'POSIX root self with trailing separator', targetPath: `${posixRoot}/`, fastPath: false },
      { name: 'POSIX exact descendant', targetPath: `${posixRoot}/Каталоги/Файл.xml`, fastPath: true },
      { name: 'POSIX descendant with trailing separator', targetPath: `${posixRoot}/Каталоги/Файл.xml/`, fastPath: false },
      { name: 'POSIX separator-boundary sibling', targetPath: `${posixRoot}-sibling/Файл.xml`, fastPath: false },
      { name: 'POSIX normalized outside alias', targetPath: path.posix.normalize(`${posixRoot}/../Outside/Файл.xml`), fastPath: false },
      { name: 'POSIX case mismatch', targetPath: path.posix.normalize('/tmp/mixed/мета/root/Каталоги/Файл.xml'), fastPath: false },
      { name: 'POSIX relative target', targetPath: 'Каталоги/Файл.xml', fastPath: false },
      { name: 'POSIX embedded backslash basename', targetPath: `${posixRoot}/Пакеты\\Файл.xml`, fastPath: true },
    ]);

    const posixTrailingRoot = path.posix.normalize(`${posixRoot}/`);
    verify(path.posix, posixTrailingRoot, [
      { name: 'POSIX root stored with trailing separator', targetPath: posixTrailingRoot, fastPath: false },
      { name: 'POSIX descendant of trailing-separator root', targetPath: `${posixTrailingRoot}Child.xml`, fastPath: true },
    ]);

    const posixRelativeRoot = path.posix.normalize('../Мета/./Root');
    verify(path.posix, posixRelativeRoot, [
      { name: 'POSIX normalized relative root child', targetPath: path.posix.normalize(`${posixRelativeRoot}/Каталоги/Файл.xml`), fastPath: false },
      { name: 'POSIX relative root with absolute target', targetPath: '/absolute/Файл.xml', fastPath: false },
    ]);

    verify(path.win32, 'C:\\', [
      { name: 'Windows drive root itself', targetPath: 'C:\\', fastPath: false },
      { name: 'Windows drive root child', targetPath: 'C:\\Папка\\Файл.xml', fastPath: true },
      { name: 'Windows drive root child with trailing separator', targetPath: 'C:\\Папка\\Файл.xml\\', fastPath: false },
    ]);

    const winRoot = 'C:\\Work\\Мета\\Root';
    verify(path.win32, winRoot, [
      { name: 'Windows nested root itself', targetPath: winRoot, fastPath: false },
      { name: 'Windows exact descendant', targetPath: `${winRoot}\\Каталоги\\Файл.xml`, fastPath: true },
      { name: 'Windows descendant with trailing separator', targetPath: `${winRoot}\\Каталоги\\Файл.xml\\`, fastPath: false },
      { name: 'Windows separator-boundary sibling', targetPath: 'C:\\Work\\Мета\\Rooted\\Файл.xml', fastPath: false },
      { name: 'Windows normalized outside alias', targetPath: path.win32.normalize(`${winRoot}\\..\\Outside\\Файл.xml`), fastPath: false },
      { name: 'Windows case mismatch', targetPath: path.win32.normalize('c:\\work\\мета\\root\\Каталоги\\Файл.xml'), fastPath: false },
      { name: 'Windows other drive', targetPath: 'D:\\Outside\\Файл.xml', fastPath: false },
      { name: 'Windows drive-current-relative target', targetPath: 'C:Work\\Мета\\Root\\Файл.xml', fastPath: false },
    ]);

    const winTrailingRoot = path.win32.normalize(`${winRoot}\\`);
    verify(path.win32, winTrailingRoot, [
      { name: 'Windows root stored with trailing separator', targetPath: winTrailingRoot, fastPath: false },
      { name: 'Windows descendant of trailing-separator root', targetPath: `${winTrailingRoot}Child.xml`, fastPath: true },
    ]);

    const uncRoot = '\\\\server\\share\\';
    verify(path.win32, uncRoot, [
      { name: 'UNC share root itself', targetPath: uncRoot, fastPath: false },
      { name: 'UNC share descendant', targetPath: `${uncRoot}Пакет\\Файл.xml`, fastPath: true },
      { name: 'UNC share descendant with trailing separator', targetPath: `${uncRoot}Пакет\\Файл.xml\\`, fastPath: false },
    ]);

    const uncNestedRoot = '\\\\server\\share\\Root';
    verify(path.win32, uncNestedRoot, [
      { name: 'UNC nested descendant', targetPath: `${uncNestedRoot}\\Пакет\\Файл.xml`, fastPath: true },
      { name: 'UNC same-share outside path', targetPath: '\\\\server\\share\\Other\\Файл.xml', fastPath: false },
      { name: 'UNC other share', targetPath: '\\\\server\\other\\Root\\Файл.xml', fastPath: false },
      { name: 'UNC case mismatch', targetPath: '\\\\SERVER\\SHARE\\root\\Пакет\\Файл.xml', fastPath: false },
    ]);

    const winDriveRelativeRoot = path.win32.normalize('C:Relative\\.\\Root');
    verify(path.win32, winDriveRelativeRoot, [
      { name: 'Windows drive-relative root child', targetPath: 'C:Relative\\Root\\Файл.xml', fastPath: false },
      { name: 'Windows drive-relative root with absolute target', targetPath: 'C:\\Relative\\Root\\Файл.xml', fastPath: false },
    ]);
  });

  test('rejects non-basename directory entries for the selected path flavor', () => {
    for (const name of ['', '.', '..', '/absolute', 'nested/child']) {
      assert.throws(() => appendCanonicalDirectoryEntryPath('/tmp/Parent', name, path.posix), /valid basename/u);
    }
    for (const name of ['', '.', '..', '/absolute', '\\\\server\\share\\file.xml', 'nested/child', 'nested\\child']) {
      assert.throws(() => appendCanonicalDirectoryEntryPath('C:\\Parent', name, path.win32), /valid basename/u);
    }
  });

  test('defers native manifest membership population until each property is first accessed', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-lazy-membership-'));
    const descriptorPath = path.join(tempRoot, 'Catalogs', 'Products.xml');
    const containerPath = path.join(tempRoot, 'Catalogs', 'Products');
    const logoPath = path.join(containerPath, 'Ext', 'logo.bin');
    const fixtureFileKeys = [
      metadataManifestRelativePathKey(path.relative(tempRoot, descriptorPath)),
      metadataManifestRelativePathKey(path.relative(tempRoot, logoPath)),
    ];
    const fixtureDirectoryKeys = [
      metadataManifestRelativePathKey(path.relative(tempRoot, containerPath)),
      metadataManifestRelativePathKey(path.relative(tempRoot, path.dirname(logoPath))),
    ];
    const filePopulationKeys: string[] = [];
    const directoryPopulationKeys: string[] = [];
    const mapSetDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, 'set')!;
    const setAddDescriptor = Object.getOwnPropertyDescriptor(Set.prototype, 'add')!;
    const originalMapSet = Map.prototype.set;
    const originalSetAdd = Set.prototype.add;

    const isManifestEntryArray = (value: unknown): boolean => Array.isArray(value)
      && value.length > 0
      && value.every((entry) => entry !== null
        && typeof entry === 'object'
        && typeof (entry as { filePath?: unknown }).filePath === 'string'
        && typeof (entry as { relativePath?: unknown }).relativePath === 'string'
        && typeof (entry as { ownerObjectId?: unknown }).ownerObjectId === 'string'
        && typeof (entry as { isDescriptor?: unknown }).isDescriptor === 'boolean');
    const mapSetSpy = function(this: Map<unknown, unknown>, key: unknown, value: unknown): Map<unknown, unknown> {
      if (typeof key === 'string' && fixtureFileKeys.includes(key) && isManifestEntryArray(value)) {
        filePopulationKeys.push(key);
      }
      return Reflect.apply(originalMapSet, this, [key, value]) as Map<unknown, unknown>;
    };
    const setAddSpy = function(this: Set<unknown>, value: unknown): Set<unknown> {
      if (typeof value === 'string' && fixtureDirectoryKeys.includes(value)) {
        directoryPopulationKeys.push(value);
      }
      return Reflect.apply(originalSetAdd, this, [value]) as Set<unknown>;
    };

    try {
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="products" /></MetaDataObject>');
      await writeFile(logoPath, 'logo');
      Object.defineProperty(Map.prototype, 'set', { ...mapSetDescriptor, value: mapSetSpy });
      Object.defineProperty(Set.prototype, 'add', { ...setAddDescriptor, value: setAddSpy });

      const manifest = await buildConfigurationFileManifest(tempRoot, {
        identities: [inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Products', descriptorPath, 'products')],
      });

      assert.deepStrictEqual(filePopulationKeys, [], 'manifest build must not populate the relative-path Map');
      assert.deepStrictEqual(directoryPopulationKeys, [], 'manifest build must not populate the directory Set');

      const fileMap = manifest.entriesByRelativePath;
      assert.ok(fileMap instanceof Map, 'the file index remains a native Map');
      assert.strictEqual(filePopulationKeys.length, fixtureFileKeys.length);
      assert.deepStrictEqual(filePopulationKeys.slice().sort(), fixtureFileKeys.slice().sort());
      assert.deepStrictEqual(directoryPopulationKeys, [], 'accessing only the file Map must leave the directory Set lazy');
      const firstFilePopulationCount = filePopulationKeys.length;
      assert.strictEqual(manifest.entriesByRelativePath, fileMap, 'repeated access returns the same Map instance');
      assert.strictEqual(filePopulationKeys.length, firstFilePopulationCount, 'repeated access must not repopulate the Map');

      const directorySet = manifest.directoryPathsByRelativePath;
      assert.ok(directorySet instanceof Set, 'the directory index remains a native Set');
      assert.strictEqual(directoryPopulationKeys.length, fixtureDirectoryKeys.length);
      assert.deepStrictEqual(directoryPopulationKeys.slice().sort(), fixtureDirectoryKeys.slice().sort());
      const firstDirectoryPopulationCount = directoryPopulationKeys.length;
      assert.strictEqual(manifest.directoryPathsByRelativePath, directorySet, 'repeated access returns the same Set instance');
      assert.strictEqual(directoryPopulationKeys.length, firstDirectoryPopulationCount, 'repeated access must not repopulate the Set');
    } finally {
      Object.defineProperty(Map.prototype, 'set', mapSetDescriptor);
      Object.defineProperty(Set.prototype, 'add', setAddDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('lazy membership helper defers dependencies and preserves native Map/Set query behavior', () => {
    type PathEntry = { readonly relativePath: string; readonly id: string };
    type PathDirectory = { readonly relativePath: string; readonly id: string };
    type LazyMembershipModule = {
      createLazyManifestMembershipIndexes<Entry extends PathEntry, Directory extends PathDirectory>(
        entries: readonly Entry[],
        directoriesByOwnerObjectId: ReadonlyMap<string, readonly Directory[]>
      ): {
        readonly entriesByRelativePath: ReadonlyMap<string, readonly Entry[]>;
        readonly directoryPathsByRelativePath: ReadonlySet<string>;
      };
    };
    let lazyModule: LazyMembershipModule;
    try {
      lazyModule = require('../../../src/compareMerge/inventory/lazyManifestMembershipIndexes') as LazyMembershipModule;
    } catch (error) {
      assert.fail(`the lazy manifest membership helper must be implemented: ${String(error)}`);
    }

    const firstEntry = { relativePath: 'Catalogs\\Products\\Forms\\Main.xml', id: 'first' };
    const duplicateEntry = { relativePath: 'catalogs/products/forms/main.xml/', id: 'duplicate' };
    const otherEntry = { relativePath: 'Catalogs/Products.xml', id: 'catalog' };
    const entries = [firstEntry, duplicateEntry, otherEntry];
    let entryIterations = 0;
    const countedEntries = {
      [Symbol.iterator]: function* (): Iterator<PathEntry> {
        entryIterations += 1;
        yield* entries;
      },
    } as unknown as readonly PathEntry[];
    const directories = [
      { relativePath: 'Catalogs\\Products\\Forms/', id: 'form-dir' },
      { relativePath: 'catalogs/products/forms', id: 'duplicate-form-dir' },
      { relativePath: 'Catalogs/Products', id: 'catalog-dir' },
    ];
    let directoryValueReads = 0;
    const countedDirectoryMap = {
      values: function* (): IterableIterator<readonly PathDirectory[]> {
        directoryValueReads += 1;
        yield directories;
      },
    } as unknown as ReadonlyMap<string, readonly PathDirectory[]>;

    const indexes = lazyModule!.createLazyManifestMembershipIndexes(countedEntries, countedDirectoryMap);
    assert.strictEqual(entryIterations, 0, 'creating the lazy holder must not iterate the entry source');
    assert.strictEqual(directoryValueReads, 0, 'creating the lazy holder must not read directory values');

    const directorySet = indexes.directoryPathsByRelativePath;
    assert.ok(directorySet instanceof Set);
    assert.strictEqual(directoryValueReads, 1, 'the directory source is read once on first Set access');
    assert.strictEqual(entryIterations, 0, 'the directory Set does not enumerate file dependencies');
    assert.deepStrictEqual([...directorySet], ['catalogs/products/forms', 'catalogs/products']);
    assert.strictEqual(directorySet.has('catalogs/products/forms'), true);
    assert.strictEqual(directorySet.has('Catalogs/Products/Forms'), false, 'native Set lookup stays exact');
    assert.strictEqual(indexes.directoryPathsByRelativePath, directorySet);
    assert.strictEqual(directoryValueReads, 1, 'repeated Set access does not rebuild the index');

    const fileMap = indexes.entriesByRelativePath;
    assert.ok(fileMap instanceof Map);
    assert.strictEqual(entryIterations, 1, 'the file source is read once on first Map access');
    assert.strictEqual(directoryValueReads, 1, 'the file Map does not reread directory dependencies');
    assert.deepStrictEqual([...fileMap.keys()], ['catalogs/products/forms/main.xml', 'catalogs/products.xml']);
    const duplicateKey = metadataManifestRelativePathKey('CATALOGS\\PRODUCTS\\FORMS\\MAIN.XML///');
    const duplicateValues = fileMap.get(duplicateKey)! as readonly PathEntry[];
    assert.deepStrictEqual(duplicateValues.map((entry) => entry.id), ['first', 'duplicate']);
    assert.strictEqual(fileMap.get(duplicateKey), duplicateValues, 'the ordered duplicate array is stable');
    assert.strictEqual(fileMap.get('Catalogs/Products.xml'), undefined, 'native Map lookup stays exact');
    assert.strictEqual(indexes.entriesByRelativePath, fileMap);
    assert.strictEqual(entryIterations, 1, 'repeated Map access does not rebuild the index');
  });

  test('preserves subtree count order and ReadonlyMap behavior over a shared path index', () => {
    const backslash = String.fromCharCode(92);
    const entries = [
      'Catalogs/MiXeD/Пакеты/Файл.xml',
      'catalogs//mixed//пакеты//Вложенная/Файл.xml',
      'Catalogs' + backslash + 'MiXeD' + backslash + 'Пакеты' + backslash + 'Другой.xml',
      '/Leading///Dir/file.xml',
      'a/./../B/file.xml',
      'a/папка/ß.xml',
      'RootFile.xml',
      '',
      '/',
    ].map((relativePath) => ({ relativePath }));
    const directories = [
      'Catalogs/MiXeD/Пакеты',
      'catalogs//mixed//пакеты/Подпапка/',
      '/Leading/dir///',
      'One',
      'a/./../B',
      'a' + backslash + 'папка',
      'a/папка/ß',
      '',
      '/',
    ].map((relativePath) => ({ relativePath }));
    const views = buildSubtreePathCountViews(entries, directories);
    const expectedFileCounts = referenceSubtreePathCounts(entries, false);
    const expectedDirectoryCounts = referenceSubtreePathCounts(directories, true);

    assertReadonlyCountMapMatches(views.subtreeFileCountsByDirectory, expectedFileCounts);
    assertReadonlyCountMapMatches(views.subtreeDirectoryCountsByDirectory, expectedDirectoryCounts);
    assert.strictEqual(views.subtreeFileCountsByDirectory.get('catalogs/mixed/пакеты'), 3);
    assert.strictEqual(views.subtreeDirectoryCountsByDirectory.get('catalogs/mixed/пакеты'), 2);
    assert.strictEqual(views.subtreeDirectoryCountsByDirectory.get('one'), 1);
    assert.strictEqual(views.subtreeFileCountsByDirectory.get(''), undefined, 'the synthetic root is excluded');
    assert.strictEqual(views.subtreeDirectoryCountsByDirectory.get(''), undefined, 'the synthetic root is excluded');
    assert.strictEqual(
      views.subtreeFileCountsByDirectory.get('Catalogs/mixed/пакеты'),
      undefined,
      'get remains case-sensitive',
    );
    assert.strictEqual(
      views.subtreeFileCountsByDirectory.get('catalogs//mixed/пакеты'),
      undefined,
      'get does not normalize repeated separators',
    );
    assert.strictEqual(
      views.subtreeFileCountsByDirectory.get('catalogs/mixed/пакеты/'),
      undefined,
      'get does not trim trailing separators',
    );
    assert.strictEqual(
      views.subtreeFileCountsByDirectory.get('catalogs' + backslash + 'mixed'),
      undefined,
      'get does not normalize backslashes',
    );
    assert.strictEqual(
      views.subtreeFileCountsByDirectory.get(12 as unknown as string),
      undefined,
      'non-string keys are absent',
    );
    assert.strictEqual(views.subtreeFileCountsByDirectory.has('catalogs/mixed/пакеты'), true);
    assert.strictEqual(views.subtreeFileCountsByDirectory.has('Catalogs/mixed/пакеты'), false);
    assert.strictEqual(
      JSON.stringify(views.subtreeFileCountsByDirectory),
      '{}',
      'the private backing store is not serialized',
    );
    assert.deepStrictEqual(Object.keys(views.subtreeFileCountsByDirectory), []);
    assert.strictEqual(Object.prototype.toString.call(views.subtreeFileCountsByDirectory), '[object Map]');
  });

  test('reduces retained path memory for many names sharing one canonical parent', () => {
    const helperPath = require.resolve('../../../src/compareMerge/inventory/canonicalPathAppend');
    const script = `
      const path = require('path');
      const { appendCanonicalDirectoryEntryPath } = require(${JSON.stringify(helperPath)});
      const count = 50000;
      const parent = path.resolve('shared', 'MiXeD-Пакеты', 'Forms');
      const names = Array.from({ length: count }, (_, index) => 'File-' + String(index).padStart(6, '0') + '-Абвгдежз.xml');
      function retain(createPath) {
        global.gc();
        const before = process.memoryUsage().heapUsed;
        const values = new Array(count);
        for (let index = 0; index < count; index += 1) { values[index] = createPath(parent, names[index]); }
        global.gc();
        return { bytes: process.memoryUsage().heapUsed - before, values };
      }
      const joined = retain((directoryPath, name) => path.join(directoryPath, name));
      const joinedBytes = joined.bytes;
      joined.values = null;
      global.gc();
      const appended = retain(appendCanonicalDirectoryEntryPath);
      process.stdout.write(JSON.stringify({ joinedBytes, appendedBytes: appended.bytes }));
    `;
    const child = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=192', '-e', script], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: 15_000,
      windowsHide: true,
    });
    assert.ifError(child.error);
    assert.strictEqual(child.status, 0, child.stderr || child.stdout);
    const measurement = JSON.parse(child.stdout) as { joinedBytes: number; appendedBytes: number };
    assert.ok(measurement.joinedBytes > 10 * 1024 * 1024, `expected a bounded but meaningful path.join baseline: ${measurement.joinedBytes}`);
    assert.ok(
      measurement.appendedBytes < measurement.joinedBytes * 0.5,
      `expected shared-parent paths below half the joined-string memory: ${measurement.appendedBytes}/${measurement.joinedBytes}`,
    );
  });

  test('appends only explicitly hashed BSL paths and keeps the default all-path contract strict', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-bsl-hash-scope-'));
    const descriptorPath = path.join(tempRoot, 'Catalogs', 'Products.xml');
    const bslPath = path.join(tempRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const bslBytes = Buffer.from('Procedure ObjectModule()\nEndProcedure');
    try {
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="products" /></MetaDataObject>');
      await fs.mkdir(path.dirname(bslPath), { recursive: true });
      await fs.writeFile(bslPath, bslBytes);
      const manifest = await buildConfigurationFileManifest(tempRoot, {
        identities: [inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Products', descriptorPath, 'products')],
      });
      const ownerId = manifest.objects[0]!.objectId;
      const inventory = await hydrateConfigurationInventoryFromManifest({
        manifest,
        matchedOwnerObjectIds: new Set(),
      });
      const rawHash = `sha256:${createHash('sha256').update(bslBytes).digest('hex')}`;
      const selected = appendHashedBslArtifacts({
        inventory,
        manifest,
        rawFileHashes: new Map([[bslPath, rawHash]]),
        includedPaths: new Set([bslPath]),
      });
      assert.strictEqual(selected.artifactsByObjectId.get(ownerId)?.filter((artifact) => artifact.kind === 'bslModule').length, 1);

      const deferred = appendHashedBslArtifacts({
        inventory,
        manifest,
        rawFileHashes: new Map(),
        includedPaths: new Set(),
      });
      assert.strictEqual(deferred.artifactsByObjectId.get(ownerId)?.some((artifact) => artifact.kind === 'bslModule'), false);
      assert.throws(() => appendHashedBslArtifacts({ inventory, manifest, rawFileHashes: new Map() }), /Raw BSL file hash was not collected/u);
      assert.throws(() => appendHashedBslArtifacts({
        inventory,
        manifest,
        rawFileHashes: new Map(),
        includedPaths: new Set([path.join(tempRoot, 'Catalogs', 'Products', 'Ext', 'Missing.bsl')]),
      }), /not present in the configuration manifest/u);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('keeps manifest and inventory descriptor lookups consistent with Linux path casing', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-descriptor-key-portability-'));
    const descriptorPath = path.join(tempRoot, 'Catalogs', 'Products.xml');
    const identity = inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Products', descriptorPath, 'products');
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    assert.ok(originalPlatform?.configurable, 'process.platform must be restorable for this isolated path lookup test');
    try {
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="products" /></MetaDataObject>');
      const [manifest, inventory] = await Promise.all([
        buildConfigurationFileManifest(tempRoot, { identities: [identity] }),
        buildConfigurationInventory(tempRoot, { identities: [identity] }),
      ]);

      Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'linux' });
      const lookupPath = metadataDescriptorPathKey(descriptorPath);
      assert.ok(manifest.objectsByDescriptorPath.get(lookupPath), 'manifest consumer lookup should resolve the producer entry');
      assert.ok(inventory.objectsByDescriptorPath.get(lookupPath), 'inventory consumer lookup should resolve the producer entry');
      assert.ok(findInventoryObjectByDescriptor(inventory, descriptorPath), 'the existing inventory lookup API remains available');
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('builds a symmetric path-only manifest and hydrates descriptors plus matched-owner non-BSL files only', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-file-manifest-'));
    const catalogDescriptor = path.join(tempRoot, 'Catalogs', 'Products.xml');
    const logoPath = path.join(tempRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const formDescriptor = path.join(tempRoot, 'Catalogs', 'Products', 'Forms', 'Main.xml');
    const formXml = path.join(tempRoot, 'Catalogs', 'Products', 'Forms', 'Main', 'Ext', 'Form.xml');
    const formModule = path.join(tempRoot, 'Catalogs', 'Products', 'Forms', 'Main', 'Ext', 'Form', 'Module.bsl');
    const unrelatedPath = path.join(tempRoot, '.git', 'objects', 'large.dat');
    try {
      await writeFile(catalogDescriptor, '<MetaDataObject><Catalog uuid="products" /></MetaDataObject>');
      await writeFile(logoPath, 'logo');
      await writeFile(formDescriptor, '<MetaDataObject><Form uuid="main" /></MetaDataObject>');
      await writeFile(formXml, '<Form/>');
      await writeFile(formModule, 'Procedure Main()\nEndProcedure');
      await writeFile(unrelatedPath, 'must not be traversed');
      await writeFile(path.join(tempRoot, 'Logs', 'viewer.log'), 'must not be traversed');

      const identities = [
        inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Products', catalogDescriptor, 'products'),
        inventoryIdentity(tempRoot, 'Form', 'Catalog.Products.Form.Main', formDescriptor, 'main'),
      ];
      const mutableFs = fsPromises;
      const originalReaddir = mutableFs.readdir;
      const enumerated = new Set<string>();
      const instrumentedReaddir = (async (...args: Parameters<typeof originalReaddir>) => {
        if (typeof args[0] === 'string') {enumerated.add(path.resolve(args[0]).toLowerCase());}
        return Reflect.apply(originalReaddir, mutableFs, args);
      }) as typeof originalReaddir;
      Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: instrumentedReaddir });
      let manifest: Awaited<ReturnType<typeof buildConfigurationFileManifest>>;
      try {
        manifest = await buildConfigurationFileManifest(tempRoot, { identities });
      } finally {
        Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: originalReaddir });
      }

      assert.strictEqual(enumerated.has(path.join(tempRoot, '.git').toLowerCase()), false);
      assert.strictEqual(enumerated.has(path.join(tempRoot, 'Logs').toLowerCase()), false);
      assert.ok(manifest.entries.some((entry) => entry.filePath === formXml));
      assert.ok(manifest.entries.some((entry) => entry.filePath === formModule));
      assert.ok(manifest.subtreeFileCountsByDirectory.get(path.join('Catalogs', 'Products').toLowerCase().replace(/\\/gu, '/'))! >= 4);

      const matchedCatalogId = manifest.objects.find((object) => object.qualifiedName === 'Catalog.Products')!.objectId;
      const hydrated = await hydrateConfigurationInventoryFromManifest({
        manifest,
        matchedOwnerObjectIds: new Set([matchedCatalogId]),
      });
      const catalog = hydrated.objects.find((object) => object.qualifiedName === 'Catalog.Products')!;
      const form = hydrated.objects.find((object) => object.qualifiedName === 'Catalog.Products.Form.Main')!;
      assert.deepStrictEqual(
        (hydrated.artifactsByObjectId.get(catalog.objectId) ?? []).map((artifact) => path.basename(artifact.filePath)).sort(),
        ['Products.xml', 'logo.bin'],
      );
      assert.deepStrictEqual(
        (hydrated.artifactsByObjectId.get(form.objectId) ?? []).map((artifact) => path.basename(artifact.filePath)),
        ['Main.xml'],
        'all descriptors remain available while an unmatched Form sidecar is not hydrated',
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('preserves manifest paths and indexes for an owned descriptor outside the root', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-outside-'));
    const tempRoot = path.join(fixtureRoot, 'root');
    const insideDescriptor = path.join(tempRoot, 'Catalogs', 'Products.xml');
    const sidecarPath = path.join(tempRoot, 'Catalogs', 'Products', 'Ext', 'Logo.bin');
    const outsideDescriptor = path.join(fixtureRoot, 'outside', 'Catalogs', 'External.xml');
    try {
      await writeFile(insideDescriptor, '<MetaDataObject><Catalog uuid="products" /></MetaDataObject>');
      await writeFile(sidecarPath, 'logo');
      await writeFile(outsideDescriptor, '<MetaDataObject><Catalog uuid="external" /></MetaDataObject>');

      const manifest = await buildConfigurationFileManifest(tempRoot, {
        identities: [
          inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Products', insideDescriptor, 'products'),
          inventoryIdentity(tempRoot, 'Catalog', 'Catalog.External', outsideDescriptor, 'external'),
        ],
      });
      const insideObject = manifest.objects.find((object) => object.qualifiedName === 'Catalog.Products')!;
      const outsideObject = manifest.objects.find((object) => object.qualifiedName === 'Catalog.External')!;
      const outsideRelativePath = path.relative(tempRoot, outsideDescriptor);
      assert.ok(outsideRelativePath.startsWith(`..${path.sep}`), 'the injected descriptor remains outside the configured root');

      const expectedEntries = [
        {
          filePath: path.normalize(insideDescriptor),
          relativePath: path.relative(tempRoot, insideDescriptor),
          ownerObjectId: insideObject.objectId,
          isDescriptor: true,
          artifactKindHint: 'metadataXml',
        },
        {
          filePath: path.normalize(sidecarPath),
          relativePath: path.relative(tempRoot, sidecarPath),
          ownerObjectId: insideObject.objectId,
          isDescriptor: false,
          artifactKindHint: 'binaryOrOpaqueFile',
        },
        {
          filePath: path.normalize(outsideDescriptor),
          relativePath: outsideRelativePath,
          ownerObjectId: outsideObject.objectId,
          isDescriptor: true,
          artifactKindHint: 'metadataXml',
        },
      ].sort((left, right) => left.filePath.localeCompare(right.filePath));
      assert.deepStrictEqual(manifest.entries, expectedEntries);

      const expectedDirectories = [
        path.join(tempRoot, 'Catalogs', 'Products'),
        path.join(tempRoot, 'Catalogs', 'Products', 'Ext'),
      ].map((filePath) => ({
        filePath: path.normalize(filePath),
        relativePath: path.relative(tempRoot, filePath),
        ownerObjectId: insideObject.objectId,
      })).sort((left, right) => left.relativePath.localeCompare(right.relativePath));
      assert.deepStrictEqual(manifest.directoriesByOwnerObjectId.get(insideObject.objectId), expectedDirectories);
      assert.strictEqual(manifest.directoriesByOwnerObjectId.get(outsideObject.objectId), undefined);

      assert.strictEqual(
        manifest.objectsByDescriptorPath.get(metadataDescriptorPathKey(outsideDescriptor))?.objectId,
        outsideObject.objectId,
      );
      assert.deepStrictEqual(
        manifest.entriesByOwnerObjectId.get(outsideObject.objectId),
        [expectedEntries.find((entry) => entry.ownerObjectId === outsideObject.objectId)],
      );
      assert.deepStrictEqual(
        manifest.entriesByRelativePath.get(metadataManifestRelativePathKey(outsideRelativePath)),
        [expectedEntries.find((entry) => entry.ownerObjectId === outsideObject.objectId)],
      );
      assert.ok(manifest.directoryPathsByRelativePath.has(metadataManifestRelativePathKey(path.relative(tempRoot, expectedDirectories[0]!.filePath))));
      assert.strictEqual(manifest.subtreeFileCountsByDirectory.get('catalogs'), 2);
      assert.strictEqual(manifest.subtreeFileCountsByDirectory.get(metadataManifestRelativePathKey(path.dirname(outsideRelativePath))), 1);
      assert.strictEqual(manifest.subtreeDirectoryCountsByDirectory.get('catalogs'), 2);
      assert.strictEqual(manifest.subtreeDirectoryCountsByDirectory.get('catalogs/products'), 2);
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('preserves nested mixed-case Unicode owners and direct-sidecar paths in the manifest', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-unicode-paths-'));
    const parentDescriptor = path.join(tempRoot, 'Catalogs', 'MiXeD', 'Пакеты', 'Пакеты.xml');
    const directSidecar = path.join(path.dirname(parentDescriptor), 'Ext', 'ObjectModule.bsl');
    const childDescriptor = path.join(path.dirname(parentDescriptor), 'TabularSections', 'Строки.xml');
    const childSidecar = path.join(path.dirname(childDescriptor), 'Строки', 'Ext', 'Описание.xml');
    try {
      await writeFile(parentDescriptor, '<MetaDataObject><Catalog uuid="package" /></MetaDataObject>');
      await writeFile(directSidecar, 'Procedure ObjectModule()\nEndProcedure');
      await writeFile(childDescriptor, '<MetaDataObject><TabularSection uuid="rows" /></MetaDataObject>');
      await writeFile(childSidecar, '<Description/>');

      const manifest = await buildConfigurationFileManifest(tempRoot, {
        identities: [
          inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Пакеты', parentDescriptor, 'package'),
          inventoryIdentity(tempRoot, 'TabularSection', 'Catalog.Пакеты.TabularSection.Строки', childDescriptor, 'rows'),
        ],
      });
      const parent = manifest.objects.find((object) => object.qualifiedName === 'Catalog.Пакеты')!;
      const child = manifest.objects.find((object) => object.qualifiedName === 'Catalog.Пакеты.TabularSection.Строки')!;
      const parentEntries = manifest.entriesByOwnerObjectId.get(parent.objectId) ?? [];
      const childEntries = manifest.entriesByOwnerObjectId.get(child.objectId) ?? [];

      assert.deepStrictEqual(
        parentEntries.map((entry) => entry.filePath).sort(),
        [parentDescriptor, directSidecar].map((filePath) => path.normalize(filePath)).sort(),
      );
      assert.deepStrictEqual(
        childEntries.map((entry) => entry.filePath).sort(),
        [childDescriptor, childSidecar].map((filePath) => path.normalize(filePath)).sort(),
      );
      assert.ok(manifest.directoriesByOwnerObjectId.get(child.objectId)?.some((directory) => directory.filePath === path.dirname(childSidecar)));
      assert.ok(manifest.entriesByRelativePath.get(path.join('catalogs', 'mixed', 'пакеты', 'tabularsections', 'строки', 'ext', 'описание.xml').replace(/\\/gu, '/'))
        ?.some((entry) => entry.ownerObjectId === child.objectId));
      assert.ok(manifest.subtreeFileCountsByDirectory.get('catalogs/mixed/пакеты')! >= 4);
      assert.ok(manifest.subtreeDirectoryCountsByDirectory.get('catalogs/mixed/пакеты')! > 0);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('scans overlapping selected object containers once and preserves selected artifact ownership', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-overlap-'));
    try {
      const parentDescriptor = path.join(tempRoot, 'Catalogs', 'Parent', 'Parent.xml');
      const childDescriptor = path.join(tempRoot, 'Catalogs', 'Parent', 'TabularSections', 'Items.xml');
      const siblingDescriptor = path.join(tempRoot, 'Catalogs', 'Parent', 'TabularSections', 'Other.xml');
      const parentBsl = path.join(tempRoot, 'Catalogs', 'Parent', 'Ext', 'ObjectModule.bsl');
      const childBsl = path.join(tempRoot, 'Catalogs', 'Parent', 'TabularSections', 'Items', 'Ext', 'Module.bsl');
      const siblingBsl = path.join(tempRoot, 'Catalogs', 'Parent', 'TabularSections', 'Other', 'Ext', 'Module.bsl');
      await writeFile(parentDescriptor, '<MetaDataObject><Catalog uuid="parent" /></MetaDataObject>');
      await writeFile(childDescriptor, '<MetaDataObject><TabularSection uuid="items" /></MetaDataObject>');
      await writeFile(siblingDescriptor, '<MetaDataObject><TabularSection uuid="other" /></MetaDataObject>');
      await writeFile(parentBsl, 'Procedure Parent()\nEndProcedure');
      await writeFile(childBsl, 'Procedure Child()\nEndProcedure');
      await writeFile(siblingBsl, 'Procedure Sibling()\nEndProcedure');

      const identities = [
        inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Parent', parentDescriptor, 'parent'),
        inventoryIdentity(tempRoot, 'TabularSection', 'TabularSection.Items', childDescriptor, 'items'),
        inventoryIdentity(tempRoot, 'TabularSection', 'TabularSection.Other', siblingDescriptor, 'other'),
      ];
      const mutableFs = fsPromises;
      const originalReaddir = mutableFs.readdir;
      const readdirCounts = new Map<string, number>();
      let activeReaddirs = 0;
      let maximumActiveReaddirs = 0;
      const instrumentedReaddir = (async (...args: Parameters<typeof originalReaddir>) => {
        const requestedPath = args[0];
        if (typeof requestedPath === 'string') {
          const key = path.resolve(requestedPath).toLowerCase();
          readdirCounts.set(key, (readdirCounts.get(key) ?? 0) + 1);
        }
        activeReaddirs += 1;
        maximumActiveReaddirs = Math.max(maximumActiveReaddirs, activeReaddirs);
        try {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return await Reflect.apply(originalReaddir, mutableFs, args);
        } finally {
          activeReaddirs -= 1;
        }
      }) as typeof originalReaddir;
      Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: instrumentedReaddir });
      let inventory: Awaited<ReturnType<typeof buildConfigurationInventory>>;
      try {
        inventory = await buildConfigurationInventory(tempRoot, {
          identities,
          includeDescriptorPaths: new Set([parentDescriptor, childDescriptor]),
        });
      } finally {
        Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: originalReaddir });
      }

      assert.ok([...readdirCounts.values()].every((count) => count === 1), 'every overlapping physical directory should be enumerated once');
      assert.ok(maximumActiveReaddirs > 1, 'independent directory reads should run concurrently');
      assert.ok(maximumActiveReaddirs <= 8, 'directory reads must respect the bounded worker pool');
      const parentKey = path.resolve(path.dirname(parentDescriptor)).toLowerCase();
      const childSidecarKey = path.resolve(path.dirname(childBsl)).toLowerCase();
      assert.strictEqual(readdirCounts.get(parentKey), 1);
      assert.strictEqual(readdirCounts.get(childSidecarKey), 1);
      const parent = inventory.objects.find((object) => object.qualifiedName === 'Catalog.Parent');
      const child = inventory.objects.find((object) => object.qualifiedName === 'TabularSection.Items');
      assert.ok(parent);
      assert.ok(child);
      const ownedArtifacts = [...inventory.artifactsByObjectId.entries()].flatMap(([ownerId, artifacts]) =>
        artifacts.map((artifact) => [ownerId, path.relative(tempRoot, artifact.filePath).replace(/\\/gu, '/')]),
      );
      assert.deepStrictEqual(ownedArtifacts.sort((left, right) => String(left[1]).localeCompare(String(right[1]))), [
        [parent.objectId, 'Catalogs/Parent/Ext/ObjectModule.bsl'],
        [parent.objectId, 'Catalogs/Parent/Parent.xml'],
        [child.objectId, 'Catalogs/Parent/TabularSections/Items.xml'],
        [child.objectId, 'Catalogs/Parent/TabularSections/Items/Ext/Module.bsl'],
      ].sort((left, right) => String(left[1]).localeCompare(String(right[1]))));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('cancels selected-directory traversal without scheduling child reads or leaving reads active', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-cancel-dir-'));
    try {
      const descriptorPath = path.join(tempRoot, 'Catalogs', 'Parent', 'Parent.xml');
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="parent" /></MetaDataObject>');
      for (let index = 0; index < 20; index += 1) {
        await writeFile(path.join(tempRoot, 'Catalogs', 'Parent', `Nested${index}`, 'Ext', 'Module.bsl'), 'Procedure Test()\nEndProcedure');
      }
      const identity = inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Parent', descriptorPath, 'parent');
      const mutableFs = fsPromises;
      const originalReaddir = mutableFs.readdir;
      let cancelled = false;
      let reads = 0;
      let activeReads = 0;
      const instrumentedReaddir = (async (...args: Parameters<typeof originalReaddir>) => {
        reads += 1;
        activeReads += 1;
        try {
          const entries = await Reflect.apply(originalReaddir, mutableFs, args);
          cancelled = true;
          return entries;
        } finally {
          activeReads -= 1;
        }
      }) as typeof originalReaddir;
      Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: instrumentedReaddir });
      try {
        await assert.rejects(
          buildConfigurationInventory(tempRoot, {
            identities: [identity],
            includeDescriptorPaths: new Set([descriptorPath]),
            cancellation: { get isCancellationRequested() { return cancelled; } },
          }),
          (error: unknown) => (error as { code?: string }).code === 'CONFIGURATION_COMPARE_CANCELLED',
        );
        assert.strictEqual(reads, 1, 'cancellation after the current directory read must prevent queueing its child directories');
        assert.strictEqual(activeReads, 0, 'the traversal must await the in-flight directory read before rejecting');
      } finally {
        Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: originalReaddir });
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('drains in-flight artifact reads after cancellation and does not start more work', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-cancel-artifacts-'));
    try {
      const descriptorPath = path.join(tempRoot, 'Catalogs', 'Parent', 'Parent.xml');
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="parent" /></MetaDataObject>');
      for (let index = 0; index < 8; index += 1) {
        await writeFile(path.join(tempRoot, 'Catalogs', 'Parent', 'Ext', `Module${index}.bsl`), 'Procedure Test()\nEndProcedure');
      }
      const identity = inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Parent', descriptorPath, 'parent');
      const mutableFs = fsPromises;
      const originalOpen = mutableFs.open;
      let cancelled = false;
      let openCount = 0;
      let activeOpenCalls = 0;
      let releaseBarrier: (() => void) | undefined;
      const barrier = new Promise<void>((resolve) => {releaseBarrier = resolve;});
      const instrumentedOpen = (async (...args: Parameters<typeof originalOpen>) => {
        const handle = await Reflect.apply(originalOpen, mutableFs, args);
        const callIndex = ++openCount;
        activeOpenCalls += 1;
        if (callIndex === 3) {
          cancelled = true;
          releaseBarrier?.();
        }
        await barrier;
        if (callIndex > 1) {await new Promise((resolve) => setTimeout(resolve, 75));}
        activeOpenCalls -= 1;
        return handle;
      }) as typeof originalOpen;
      Object.defineProperty(mutableFs, 'open', { configurable: true, value: instrumentedOpen });
      try {
        const build = buildConfigurationInventory(tempRoot, {
          identities: [identity],
          includeDescriptorPaths: new Set([descriptorPath]),
          artifactConcurrency: 3,
          cancellation: { get isCancellationRequested() { return cancelled; } },
        });
        await assert.rejects(build, (error: unknown) => (error as { code?: string }).code === 'CONFIGURATION_COMPARE_CANCELLED');
        const activeAtBuildRejection = activeOpenCalls;
        const waitForDrain = async (): Promise<void> => {
          while (activeOpenCalls > 0) {await new Promise((resolve) => setTimeout(resolve, 5));}
        };
        await waitForDrain();
        assert.strictEqual(activeAtBuildRejection, 0, 'the inventory promise must not reject before active artifact opens drain');
        assert.strictEqual(openCount, 3, 'cancellation must stop scheduling additional artifact reads');
      } finally {
        Object.defineProperty(mutableFs, 'open', { configurable: true, value: originalOpen });
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('preserves full-root ENOENT failures while ignoring a missing selected object container', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-missing-'));
    try {
      const descriptorPath = path.join(tempRoot, 'Catalogs', 'Parent.xml');
      await writeFile(descriptorPath, '<MetaDataObject><Catalog uuid="parent" /></MetaDataObject>');
      const identity = inventoryIdentity(tempRoot, 'Catalog', 'Catalog.Parent', descriptorPath, 'parent');
      const mutableFs = fsPromises;
      const originalReaddir = mutableFs.readdir;
      const missingDirectory = path.join(tempRoot, 'Catalogs');
      const missingError = Object.assign(new Error('simulated directory disappearance'), { code: 'ENOENT' });
      const instrumentedReaddir = (async (...args: Parameters<typeof originalReaddir>) => {
        if (typeof args[0] === 'string' && path.resolve(args[0]) === path.resolve(missingDirectory)) {throw missingError;}
        return Reflect.apply(originalReaddir, mutableFs, args);
      }) as typeof originalReaddir;
      Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: instrumentedReaddir });
      try {
        await assert.rejects(
          buildConfigurationInventory(tempRoot, { identities: [identity] }),
          (error: unknown) => error === missingError,
        );
      } finally {
        Object.defineProperty(mutableFs, 'readdir', { configurable: true, value: originalReaddir });
      }

      const selected = await buildConfigurationInventory(tempRoot, {
        identities: [identity],
        includeDescriptorPaths: new Set([descriptorPath]),
      });
      const object = selected.objects[0];
      assert.ok(object);
      assert.deepStrictEqual(
        (selected.artifactsByObjectId.get(object.objectId) ?? []).map((artifact) => artifact.relativePath),
        [path.relative(tempRoot, descriptorPath)],
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('indexes metadata descriptor with Ext XML, BSL module and opaque artifacts', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-'));
    const catalogRoot = path.join(tempRoot, 'Catalogs', 'Products');
    const descriptorPath = path.join(catalogRoot, 'Products.xml');
    await writeFile(
      descriptorPath,
      '<MetaDataObject><Catalog uuid="catalog-products"><Properties><Name>Products</Name></Properties></Catalog></MetaDataObject>'
    );
    await writeFile(path.join(catalogRoot, 'Ext', 'Form.xml'), '<Form><Attributes /></Form>');
    await writeFile(path.join(catalogRoot, 'Ext', 'ObjectModule.bsl'), 'Procedure Test()\nEndProcedure');
    await writeFile(path.join(catalogRoot, 'Ext', 'logo.bin'), 'opaque');

    const inventory = await buildConfigurationInventory(tempRoot);
    const object = inventory.objects.find((candidate) => candidate.qualifiedName === 'Catalog.Products');

    assert.ok(object);
    assert.strictEqual(object.metadataType, 'Catalog');
    assert.strictEqual(object.uuid, 'catalog-products');
    assert.strictEqual(object.descriptorPath, descriptorPath);
    assert.strictEqual(object.containerPath, catalogRoot);

    const artifacts = inventory.artifactsByObjectId.get(object.objectId) ?? [];
    assert.deepStrictEqual(
      artifacts.map((artifact) => [artifact.kind, artifact.mergeMode, artifact.relativePath]).sort(),
      [
        ['binaryOrOpaqueFile', 'fileOperation', path.join('Catalogs', 'Products', 'Ext', 'logo.bin')],
        ['bslModule', 'bslRoutine', path.join('Catalogs', 'Products', 'Ext', 'ObjectModule.bsl')],
        ['formXml', 'xmlPatch', path.join('Catalogs', 'Products', 'Ext', 'Form.xml')],
        ['metadataXml', 'xmlPatch', path.join('Catalogs', 'Products', 'Products.xml')],
      ]
    );
    assert.ok(artifacts.every((artifact) => artifact.ownerObjectId === object.objectId));
    assert.ok(artifacts.every((artifact) => artifact.contentHash.startsWith('sha256:')));
  });

  test('indexes representative metadata object types and owns their merge artifacts', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-inventory-'));
    try {
      for (const fixture of representativeMetadataFixtures()) {
        await writeDescriptor(tempRoot, fixture.relativePath, fixture.metadataType, fixture.name, fixture.uuid);
      }
      await writeFile(path.join(tempRoot, 'CommonForms', 'Chooser', 'Ext', 'Form.xml'), '<Form />');
      await writeFile(
        path.join(tempRoot, 'ChartsOfCharacteristicTypes', 'Properties', 'Ext', 'Predefined.xml'),
        '<PredefinedData />'
      );

      const inventory = await buildConfigurationInventory(tempRoot);
      const objectsByName = new Map(inventory.objects.map((object) => [object.qualifiedName, object]));

      for (const fixture of representativeMetadataFixtures()) {
        const object = objectsByName.get(fixture.qualifiedName);
        assert.ok(object, `Expected ${fixture.qualifiedName} to be indexed.`);
        assert.strictEqual(object.metadataType, fixture.metadataType);
        assert.strictEqual(object.uuid, fixture.uuid);
      }

      const commonForm = objectsByName.get('CommonForm.Chooser');
      assert.ok(commonForm);
      assert.ok(
        (inventory.artifactsByObjectId.get(commonForm.objectId) ?? []).some(
          (artifact) =>
            artifact.kind === 'formXml' &&
            artifact.mergeMode === 'xmlPatch' &&
            artifact.relativePath === path.join('CommonForms', 'Chooser', 'Ext', 'Form.xml')
        )
      );

      const chart = objectsByName.get('ChartOfCharacteristicTypes.Properties');
      assert.ok(chart);
      assert.ok(
        (inventory.artifactsByObjectId.get(chart.objectId) ?? []).some(
          (artifact) =>
            artifact.kind === 'predefinedXml' &&
            artifact.mergeMode === 'xmlPatch' &&
            artifact.relativePath === path.join(
              'ChartsOfCharacteristicTypes',
              'Properties',
              'Ext',
              'Predefined.xml'
            )
        )
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('classifies Rights and DCS Template XML only by the exact expanded root name', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-artifact-roots-'));
    try {
      const rightsPath = path.join(tempRoot, 'Roles', 'Admin', 'Ext', 'Rights.xml');
      const wrongRightsPath = path.join(tempRoot, 'Roles', 'Other', 'Ext', 'Rights.xml');
      const dcsPath = path.join(tempRoot, 'DataProcessors', 'Report', 'Templates', 'Main', 'Template.xml');
      const opaquePath = path.join(tempRoot, 'DataProcessors', 'Report', 'Templates', 'Spreadsheet', 'Template.xml');
      await writeFile(rightsPath,
        '<?xml version="1.0"?><!----><?generated by test?><Rights xmlns="http://v8.1c.ru/8.2/roles" />');
      await writeFile(wrongRightsPath, '<Rights xmlns="urn:foreign" />');
      await writeFile(dcsPath,
        '<cfg:DataCompositionSchema xmlns:cfg="http://v8.1c.ru/8.1/data-composition-system/schema" />');
      await writeFile(opaquePath,
        '<document xmlns="urn:spreadsheet"><![CDATA[This may be a large opaque workbook payload.]]></document>');

      const create = (filePath: string) => createArtifactUnit({ rootPath: tempRoot, filePath });
      const [rights, wrongRights, dcs, opaque] = await Promise.all([
        create(rightsPath), create(wrongRightsPath), create(dcsPath), create(opaquePath),
      ]);
      assert.strictEqual(rights.kind, 'roleRightsXml');
      assert.strictEqual(rights.mergeMode, 'xmlPatch');
      assert.strictEqual(wrongRights.kind, 'binaryOrOpaqueFile');
      assert.strictEqual(dcs.kind, 'dcsXml');
      assert.strictEqual(dcs.mergeMode, 'xmlPatch');
      assert.strictEqual(opaque.kind, 'binaryOrOpaqueFile');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('hashes the full captured stream while probing only the bounded Template.xml root', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-artifact-stream-'));
    try {
      const templatePath = path.join(tempRoot, 'DataProcessors', 'Report', 'Templates', 'Spreadsheet', 'Template.xml');
      const content = Buffer.concat([
        Buffer.from('<document xmlns="urn:spreadsheet">', 'utf8'),
        Buffer.alloc(128 * 1024, 0x61),
        Buffer.from('</document>', 'utf8'),
      ]);
      await fs.mkdir(path.dirname(templatePath), { recursive: true });
      await fs.writeFile(templatePath, content);

      const artifact = await createArtifactUnit({ rootPath: tempRoot, filePath: templatePath });
      assert.strictEqual(artifact.kind, 'binaryOrOpaqueFile');
      assert.strictEqual(artifact.contentHash, `sha256:${createHash('sha256').update(content).digest('hex')}`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('reuses single-pass descriptor raw hashes during manifest hydration without rereading files', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-descriptor-single-pass-'));
    const originalOpenDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'open')!;
    const originalReadFileDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'readFile')!;
    const originalOpen = fsPromises.open;
    const originalReadFile = fsPromises.readFile;
    const counts = new Map<string, number>();
    const bump = (filePath: unknown): void => {
      if (typeof filePath !== 'string') {return;}
      const key = path.resolve(filePath).toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    };

    try {
      const smallPath = path.join(tempRoot, 'Catalogs', 'Small.xml');
      const largePath = path.join(tempRoot, 'Catalogs', 'Large.xml');
      const fallbackPath = path.join(tempRoot, 'Catalogs', 'Fallback.xml');
      await fs.mkdir(path.dirname(smallPath), { recursive: true });
      const smallXml = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="11111111-1111-4111-8111-111111111111"><Properties><Name>Small</Name></Properties></Catalog></MetaDataObject>';
      const largeXml = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="22222222-2222-4222-8222-222222222222"><Properties><Name>Large</Name><Comment>${'x'.repeat(130 * 1024)}</Comment></Properties></Catalog></MetaDataObject>`;
      const fallbackXml = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="33333333-3333-4333-8333-333333333333"><Properties><Name>Fallback</Name></Properties></Catalog></MetaDataObject>';
      await fs.writeFile(smallPath, smallXml, 'utf8');
      await fs.writeFile(largePath, largeXml, 'utf8');
      await fs.writeFile(fallbackPath, fallbackXml, 'utf8');

      const expectedSmall = await hashFile(smallPath);
      const expectedLarge = await hashFile(largePath);
      const expectedFallback = await hashFile(fallbackPath);

      const descriptorRawHashes = new Map<string, string>();
      const identities = await indexMetadataFolder({
        sourceId: 'left-source',
        side: 'left',
        folderPath: tempRoot,
        descriptorRawHashes,
      });
      assert.strictEqual(descriptorRawHashes.get(path.normalize(smallPath)), expectedSmall);
      assert.strictEqual(descriptorRawHashes.get(path.normalize(largePath)), expectedLarge);

      // Force fallback path on invalid hash entry.
      descriptorRawHashes.set(path.normalize(fallbackPath), 'sha256:bad');

      const manifest = await buildConfigurationFileManifest(tempRoot, { identities });
      Object.defineProperty(fsPromises, 'open', {
        ...originalOpenDescriptor,
        value: ((...args: Parameters<typeof originalOpen>) => {
          bump(args[0]);
          return Reflect.apply(originalOpen, fsPromises, args);
        }) as typeof originalOpen,
      });
      Object.defineProperty(fsPromises, 'readFile', {
        ...originalReadFileDescriptor,
        value: ((...args: Parameters<typeof originalReadFile>) => {
          bump(args[0]);
          return Reflect.apply(originalReadFile, fsPromises, args);
        }) as typeof originalReadFile,
      });

      const hydrated = await hydrateConfigurationInventoryFromManifest({
        manifest,
        matchedOwnerObjectIds: new Set(),
        descriptorRawHashes,
      });

      assert.strictEqual(counts.get(path.resolve(smallPath).toLowerCase()) ?? 0, 0, 'small descriptor must not be reread during hydration');
      assert.strictEqual(counts.get(path.resolve(largePath).toLowerCase()) ?? 0, 0, 'large multi-chunk descriptor must not be reread during hydration');
      assert.ok((counts.get(path.resolve(fallbackPath).toLowerCase()) ?? 0) >= 1, 'invalid cached hash must fall back to reading the descriptor');

      const allArtifacts = [...hydrated.artifactsByObjectId.values()].flat();
      assert.strictEqual(allArtifacts.find((item) => item.filePath === smallPath)?.contentHash, expectedSmall);
      assert.strictEqual(allArtifacts.find((item) => item.filePath === largePath)?.contentHash, expectedLarge);
      assert.strictEqual(allArtifacts.find((item) => item.filePath === fallbackPath)?.contentHash, expectedFallback);
    } finally {
      Object.defineProperty(fsPromises, 'open', originalOpenDescriptor);
      Object.defineProperty(fsPromises, 'readFile', originalReadFileDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('reuses prefetched directory entries in buildConfigurationFileManifest with identical output and zero redundant readdir calls', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-prefetch-'));
    const originalReaddirDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'readdir')!;
    const originalReaddir = fsPromises.readdir;
    try {
      await writeDescriptor(tempRoot, path.join('Catalogs', 'Items.xml'), 'Catalog', 'Items', 'catalog-items');
      await writeFile(path.join(tempRoot, 'Catalogs', 'Items', 'Ext', 'ObjectModule.bsl'), 'Procedure Test() EndProcedure\n');
      await writeDescriptor(tempRoot, path.join('Catalogs', 'Items', 'Forms', 'ItemForm.xml'), 'Form', 'ItemForm', 'form-item');
      await writeFile(path.join(tempRoot, 'Catalogs', 'Items', 'Forms', 'ItemForm', 'Ext', 'Form.xml'), '<Form/>');
      await writeFile(path.join(tempRoot, 'Catalogs', 'Items', 'Forms', 'ItemForm', 'Ext', 'Form', 'Module.bsl'), 'Procedure Init() EndProcedure\n');
      await writeDescriptor(tempRoot, path.join('Enums', 'Status.xml'), 'Enum', 'Status', 'enum-status');

      const discoveredDirectoryEntries = new Map<string, readonly { readonly name: string; readonly isDirectory: boolean; readonly isFile: boolean }[]>();
      const identities = await indexMetadataFolder({
        sourceId: 'prefetch-test',
        side: 'left',
        folderPath: tempRoot,
        discoveredDirectoryEntries,
      });

      const keyFor = (dirPath: string): string => {
        const abs = path.resolve(dirPath);
        return process.platform === 'win32' ? abs.toLowerCase() : abs;
      };
      assert.ok(discoveredDirectoryEntries.has(keyFor(tempRoot)));
      assert.ok(discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Catalogs'))));
      assert.ok(discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Catalogs', 'Items'))));
      assert.ok(discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Forms'))));
      assert.ok(discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Enums'))));
      assert.ok(!discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Ext'))));
      assert.ok(!discoveredDirectoryEntries.has(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Forms', 'ItemForm', 'Ext'))));

      const baselineManifest = await buildConfigurationFileManifest(tempRoot, { identities });

      const readdirCalls: string[] = [];
      Object.defineProperty(fsPromises, 'readdir', {
        ...originalReaddirDescriptor,
        value: ((...args: Parameters<typeof originalReaddir>) => {
          readdirCalls.push(keyFor(String(args[0])));
          return Reflect.apply(originalReaddir, fsPromises, args);
        }) as typeof originalReaddir,
      });

      const prefetchedManifest = await buildConfigurationFileManifest(tempRoot, {
        identities,
        prefetchedDirectoryEntries: discoveredDirectoryEntries,
      });

      assert.deepStrictEqual(prefetchedManifest.entries, baselineManifest.entries);
      assert.deepStrictEqual(
        Array.from(prefetchedManifest.directoriesByOwnerObjectId.entries()),
        Array.from(baselineManifest.directoriesByOwnerObjectId.entries()),
      );
      assert.deepStrictEqual(
        Array.from(prefetchedManifest.subtreeFileCountsByDirectory.entries()),
        Array.from(baselineManifest.subtreeFileCountsByDirectory.entries()),
      );
      assert.deepStrictEqual(
        Array.from(prefetchedManifest.subtreeDirectoryCountsByDirectory.entries()),
        Array.from(baselineManifest.subtreeDirectoryCountsByDirectory.entries()),
      );
      assert.deepStrictEqual(
        Array.from(prefetchedManifest.entriesByRelativePath.entries()),
        Array.from(baselineManifest.entriesByRelativePath.entries()),
      );
      assert.deepStrictEqual(
        Array.from(prefetchedManifest.directoryPathsByRelativePath.values()),
        Array.from(baselineManifest.directoryPathsByRelativePath.values()),
      );

      for (const cachedDirKey of discoveredDirectoryEntries.keys()) {
        assert.ok(!readdirCalls.includes(cachedDirKey), `prefetched non-Ext dir must not be reread: ${cachedDirKey}`);
      }
      const missingEnumContainerKey = keyFor(path.join(tempRoot, 'Enums', 'Status'));
      assert.ok(!readdirCalls.includes(missingEnumContainerKey), 'missing initial container with prefetched parent must not trigger ENOENT readdir');
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Ext'))));
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Forms', 'ItemForm', 'Ext'))));
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Forms', 'ItemForm', 'Ext', 'Form'))));
    } finally {
      Object.defineProperty(fsPromises, 'readdir', originalReaddirDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('standalone buildConfigurationFileManifest reuses directory entries discovered during internal indexing', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-standalone-prefetch-'));
    const originalReaddirDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'readdir')!;
    const originalReaddir = fsPromises.readdir;
    try {
      await writeDescriptor(tempRoot, path.join('Catalogs', 'Items.xml'), 'Catalog', 'Items', 'catalog-items');
      await writeFile(path.join(tempRoot, 'Catalogs', 'Items', 'Ext', 'ObjectModule.bsl'), 'Procedure Test() EndProcedure\n');
      await writeDescriptor(tempRoot, path.join('Enums', 'Status.xml'), 'Enum', 'Status', 'enum-status');

      const keyFor = (dirPath: string): string => {
        const abs = path.resolve(dirPath);
        return process.platform === 'win32' ? abs.toLowerCase() : abs;
      };
      const counts = new Map<string, number>();
      Object.defineProperty(fsPromises, 'readdir', {
        ...originalReaddirDescriptor,
        value: ((...args: Parameters<typeof originalReaddir>) => {
          const key = keyFor(String(args[0]));
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return Reflect.apply(originalReaddir, fsPromises, args);
        }) as typeof originalReaddir,
      });

      const manifest = await buildConfigurationFileManifest(tempRoot);
      assert.ok(manifest.entries.some((entry) => entry.relativePath === path.join('Catalogs', 'Items', 'Ext', 'ObjectModule.bsl')));
      assert.strictEqual(counts.get(keyFor(path.join(tempRoot, 'Catalogs', 'Items'))), 1, 'container dir must be read only once');
      assert.strictEqual(counts.get(keyFor(path.join(tempRoot, 'Enums', 'Status'))) ?? 0, 0, 'missing container must not be probed');
      assert.strictEqual(counts.get(keyFor(path.join(tempRoot, 'Catalogs', 'Items', 'Ext'))), 1);
    } finally {
      Object.defineProperty(fsPromises, 'readdir', originalReaddirDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('falls back to fs.readdir when prefetched parent is absent or matching entry exists in parent', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-manifest-prefetch-fallback-'));
    const originalReaddirDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'readdir')!;
    const originalReaddir = fsPromises.readdir;
    try {
      await writeDescriptor(tempRoot, path.join('Catalogs', 'Items.xml'), 'Catalog', 'Items', 'catalog-items');
      await writeFile(path.join(tempRoot, 'Catalogs', 'Items', 'Ext', 'ObjectModule.bsl'), 'Procedure Test() EndProcedure\n');
      await writeDescriptor(tempRoot, path.join('Enums', 'Status.xml'), 'Enum', 'Status', 'enum-status');

      const keyFor = (dirPath: string): string => {
        const abs = path.resolve(dirPath);
        return process.platform === 'win32' ? abs.toLowerCase() : abs;
      };
      const identities = await indexMetadataFolder({
        sourceId: 'fallback-test',
        side: 'left',
        folderPath: tempRoot,
      });

      const readdirCalls: string[] = [];
      Object.defineProperty(fsPromises, 'readdir', {
        ...originalReaddirDescriptor,
        value: ((...args: Parameters<typeof originalReaddir>) => {
          readdirCalls.push(keyFor(String(args[0])));
          return Reflect.apply(originalReaddir, fsPromises, args);
        }) as typeof originalReaddir,
      });

      // Empty map: parent is not prefetched, so fallback must read Catalogs/Items and ignore ENOENT on Enums/Status.
      const emptyPrefetchManifest = await buildConfigurationFileManifest(tempRoot, {
        identities,
        prefetchedDirectoryEntries: new Map(),
      });
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Catalogs', 'Items'))));
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Enums', 'Status'))));
      assert.ok(emptyPrefetchManifest.entries.some((entry) => entry.relativePath === path.join('Catalogs', 'Items', 'Ext', 'ObjectModule.bsl')));

      // Parent prefetched WITH a matching entry, while container itself is NOT in prefetch map: must fall back to fs.readdir.
      readdirCalls.length = 0;
      const partialPrefetch = new Map([
        [keyFor(path.join(tempRoot, 'Catalogs')), [
          { name: 'Items.xml', isDirectory: false, isFile: true },
          { name: 'Items', isDirectory: true, isFile: false },
        ]],
      ]);
      const partialManifest = await buildConfigurationFileManifest(tempRoot, {
        identities,
        prefetchedDirectoryEntries: partialPrefetch,
      });
      assert.ok(readdirCalls.includes(keyFor(path.join(tempRoot, 'Catalogs', 'Items'))));
      assert.ok(partialManifest.entries.some((entry) => entry.relativePath === path.join('Catalogs', 'Items', 'Ext', 'ObjectModule.bsl')));
    } finally {
      Object.defineProperty(fsPromises, 'readdir', originalReaddirDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

interface MetadataFixture {
  qualifiedName: string;
  relativePath: string;
  metadataType: string;
  name: string;
  uuid: string;
}

function referenceSubtreePathCounts(
  items: readonly { readonly relativePath: string }[],
  includeSelf: boolean,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const segments = metadataManifestRelativePathKey(item.relativePath).split('/').filter(Boolean);
    const lastExclusive = includeSelf ? segments.length : segments.length - 1;
    for (let length = lastExclusive; length > 0; length -= 1) {
      const key = segments.slice(0, length).join('/');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function assertReadonlyCountMapMatches(actual: ReadonlyMap<string, number>, expected: ReadonlyMap<string, number>): void {
  assert.strictEqual(actual.size, expected.size);
  assert.deepStrictEqual(
    Array.from(actual),
    Array.from(expected),
    'entry values and insertion order should match the Map reference',
  );
  assert.deepStrictEqual(Array.from(actual.keys()), Array.from(expected.keys()));
  assert.deepStrictEqual(Array.from(actual.values()), Array.from(expected.values()));
  assert.deepStrictEqual(Array.from(actual.entries()), Array.from(expected.entries()));

  const forEachEntries: Array<[string, number]> = [];
  const thisArg = { marker: true };
  actual.forEach(function (this: typeof thisArg, value, key, map) {
    assert.strictEqual(this, thisArg);
    assert.strictEqual(map, actual, 'forEach receives this view as its third argument');
    forEachEntries.push([key, value]);
  }, thisArg);
  assert.deepStrictEqual(forEachEntries, Array.from(expected.entries()));
}

function representativeMetadataFixtures(): MetadataFixture[] {
  return [
    {
      qualifiedName: 'Document.Order',
      relativePath: path.join('Documents', 'Order', 'Order.xml'),
      metadataType: 'Document',
      name: 'Order',
      uuid: 'document-order',
    },
    {
      qualifiedName: 'Enum.Status',
      relativePath: path.join('Enums', 'Status', 'Status.xml'),
      metadataType: 'Enum',
      name: 'Status',
      uuid: 'enum-status',
    },
    {
      qualifiedName: 'Role.Admin',
      relativePath: path.join('Roles', 'Admin', 'Admin.xml'),
      metadataType: 'Role',
      name: 'Admin',
      uuid: 'role-admin',
    },
    {
      qualifiedName: 'CommonForm.Chooser',
      relativePath: path.join('CommonForms', 'Chooser', 'Chooser.xml'),
      metadataType: 'CommonForm',
      name: 'Chooser',
      uuid: 'common-form-chooser',
    },
    {
      qualifiedName: 'InformationRegister.Stock.Dimension.Warehouse',
      relativePath: path.join('InformationRegisters', 'Stock', 'Dimensions', 'Warehouse.xml'),
      metadataType: 'Dimension',
      name: 'Warehouse',
      uuid: 'dimension-warehouse',
    },
    {
      qualifiedName: 'Document.Order.TabularSection.Goods',
      relativePath: path.join('Documents', 'Order', 'TabularSections', 'Goods.xml'),
      metadataType: 'TabularSection',
      name: 'Goods',
      uuid: 'tabular-section-goods',
    },
    {
      qualifiedName: 'ChartOfCharacteristicTypes.Properties',
      relativePath: path.join('ChartsOfCharacteristicTypes', 'Properties', 'Properties.xml'),
      metadataType: 'ChartOfCharacteristicTypes',
      name: 'Properties',
      uuid: 'cct-properties',
    },
  ];
}

async function writeDescriptor(
  root: string,
  relativePath: string,
  metadataType: string,
  name: string,
  uuid: string
): Promise<void> {
  await writeFile(
    path.join(root, relativePath),
    `<MetaDataObject><${metadataType} uuid="${uuid}"><Properties><Name>${name}</Name></Properties></${metadataType}></MetaDataObject>`
  );
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
}

function inventoryIdentity(
  rootPath: string,
  metadataType: string,
  qualifiedName: string,
  filePath: string,
  uuid: string,
): MetadataIdentity {
  const normalizedPath = path.normalize(filePath);
  return {
    sourceId: 'inventory-test',
    side: 'left',
    metadataType,
    qualifiedName,
    uuid,
    filePath: normalizedPath,
    containerPath: path.dirname(normalizedPath),
    objectPath: path.relative(rootPath, normalizedPath),
    nameSource: 'fileName',
    uuidSource: 'xmlAttribute',
    confidence: 'strong',
  };
}
