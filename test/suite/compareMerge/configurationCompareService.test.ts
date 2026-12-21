import * as assert from 'assert';
import * as fs from 'fs/promises';
import fsPromises = require('fs/promises');
import * as os from 'os';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { fileURLToPath, pathToFileURL } from 'url';

import { discoverConfigurationCompareManifest } from '../../../src/compareMerge/configurationCompareManifest';
import { captureConfigurationRootModules } from '../../../src/compareMerge/configurationRootModules';
import { captureLinkedRootConfiguration } from '../../../src/compareMerge/linkedDesignerRootConfiguration';
import { captureConfigurationRootPropertiesFromDom } from '../../../src/compareMerge/configurationRootPropertiesCapture';
import xmlDomRuntime = require('../../../src/compareMerge/xml/xmlDom');
import { logicalRoutineCompositionBlockReason } from '../../../src/compareMerge/linkedDesignerBslMaterializer';
import { hashText } from '../../../src/compareMerge/bsl/bslRoutineLogicalScanner';
import { trimTrailingBslLineBreaks } from '../../../src/compareMerge/bsl/bslLineEndings';
import metadataIndexerRuntime = require('../../../src/compareMerge/metadata/metadataIndexer');
import bslInventoryCollectionRuntime = require('../../../src/compareMerge/bsl/bslInventoryCollection');
import bslRoutineLogicalMergeRuntime = require('../../../src/compareMerge/bsl/bslRoutineLogicalMerge');
import {
  buildConfigurationCompare as buildConfigurationCompareWithoutMutationRuntime,
  type ConfigurationCompareInput,
} from '../../../src/compareMerge/configurationCompareService';
import type { MetadataIdentity } from '../../../src/compareMerge/domain/compareContracts';
import { toWebviewPayload } from '../../../src/compareMerge/configCompareProvider';
import type { CompareBuildProgress } from '../../../src/compareMerge/compareProgress';
import type { CompareDisplayNode } from '../../../src/compareMerge/projection/compareDisplayTree';
import { awaitAllSettled, createCompareProgressThrottle, mapLimit } from '../../../src/compareMerge/compareBuildPipeline';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import { createMergeMutationTestRuntime } from './mergeMutationTestSupport';
import bslModuleIndexerRuntime = require('../../../src/compareMerge/bsl/bslModuleIndexer');

const mutationCoordinators: Array<{ dispose(): Promise<void> }> = [];

type FutureConfigCompareWebviewPayloadDto = ReturnType<typeof toWebviewPayload> & {
  deletionNodeIds?: string[];
  unresolvedConflictCount?: number;
};

suite('ConfigurationCompareService', () => {
  suiteTeardown(async () => {
    await Promise.all(mutationCoordinators.splice(0).map((coordinator) => coordinator.dispose()));
  });

  test('trims only trailing BSL CR/LF code units without normalizing bytes', () => {
    const cases: ReadonlyArray<{ name: string; source: string; expected: string }> = [
      { name: 'LF', source: 'module\n\n', expected: 'module' },
      { name: 'CRLF', source: 'module\r\n\r\n', expected: 'module' },
      { name: 'CR', source: 'module\r\r', expected: 'module' },
      { name: 'mixed line endings', source: 'module\r\n\n\r', expected: 'module' },
      { name: 'all line break source', source: '\r\n\r\n', expected: '' },
      { name: 'no trailing EOL', source: 'module ☃ ', expected: 'module ☃ ' },
      { name: 'BOM and trailing spaces', source: '\uFEFFmodule ☃ \r\n', expected: '\uFEFFmodule ☃ ' },
      { name: 'blank lines before nonnewline suffix', source: 'module\r\n\r\nEndProcedure', expected: 'module\r\n\r\nEndProcedure' },
      { name: 'Unicode line separators', source: 'module\u2028\u2029\r\n', expected: 'module\u2028\u2029' },
      { name: 'empty source', source: '', expected: '' },
    ];
    for (const item of cases) {
      assert.strictEqual(trimTrailingBslLineBreaks(item.source), item.expected, item.name);
    }
  });

  test('cancellation before compare stops before filesystem work', async () => {
    await assert.rejects(
      buildConfigurationCompare({
        leftRootPath: path.join(os.tmpdir(), 'missing-left'),
        rightRootPath: path.join(os.tmpdir(), 'missing-right'),
        backupRootPath: path.join(os.tmpdir(), 'missing-backup'),
        cancellation: { isCancellationRequested: true },
      }),
      (error: unknown) =>
        (error as { code?: unknown }).code === 'CONFIGURATION_COMPARE_CANCELLED'
    );
  });

  test('buildConfigurationCompare reuses discovered non-Ext directories across metadata and manifest phases', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'compare-dedup-dirs-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backup');
    const originalReaddirDescriptor = Object.getOwnPropertyDescriptor(fsPromises, 'readdir')!;
    const originalReaddir = fsPromises.readdir;
    try {
      for (const root of [leftRoot, rightRoot]) {
        await writeFile(
          path.join(root, 'Configuration.xml'),
          '<MetaDataObject><Configuration uuid="00000000-0000-4000-8000-000000000001"><Properties><Name>Cfg</Name></Properties><ChildObjects><Catalog>Items</Catalog><Enum>Status</Enum></ChildObjects></Configuration></MetaDataObject>',
        );
        await writeFile(
          path.join(root, 'Catalogs', 'Items.xml'),
          '<MetaDataObject><Catalog uuid="00000000-0000-4000-8000-000000000002"><Properties><Name>Items</Name></Properties></Catalog></MetaDataObject>',
        );
        await writeFile(
          path.join(root, 'Catalogs', 'Items', 'Ext', 'ObjectModule.bsl'),
          'Procedure Test()\nEndProcedure\n',
        );
        await writeFile(
          path.join(root, 'Enums', 'Status.xml'),
          '<MetaDataObject><Enum uuid="00000000-0000-4000-8000-000000000003"><Properties><Name>Status</Name></Properties></Enum></MetaDataObject>',
        );
      }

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

      const state = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      state.session.dispose();

      for (const root of [leftRoot, rightRoot]) {
        assert.strictEqual(counts.get(keyFor(path.join(root, 'Catalogs', 'Items'))), 1, 'non-Ext container directory must be read only once');
        assert.strictEqual(counts.get(keyFor(path.join(root, 'Enums', 'Status'))) ?? 0, 0, 'missing container directory must not be probed');
      }
    } finally {
      Object.defineProperty(fsPromises, 'readdir', originalReaddirDescriptor);
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('compares and produces routine-level BSL candidates for DocumentJournal, SettingsStorage, FilterCriterion, and IntegrationService', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'compare-extra-std-modules-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backup');
    const targets = [
      { folder: 'DocumentJournals', tag: 'DocumentJournal', name: 'JournalOne', file: 'ManagerModule.bsl', uuid: '00000000-0000-4000-8000-000000000101' },
      { folder: 'SettingsStorages', tag: 'SettingsStorage', name: 'StorageOne', file: 'ManagerModule.bsl', uuid: '00000000-0000-4000-8000-000000000102' },
      { folder: 'FilterCriteria', tag: 'FilterCriterion', name: 'FilterOne', file: 'ManagerModule.bsl', uuid: '00000000-0000-4000-8000-000000000103' },
      { folder: 'IntegrationServices', tag: 'IntegrationService', name: 'ServiceOne', file: 'Module.bsl', uuid: '00000000-0000-4000-8000-000000000104' },
    ];
    try {
      const childObjects = targets.map((t) => `<${t.tag}>${t.name}</${t.tag}>`).join('');
      for (const [root, isRight] of [[leftRoot, false], [rightRoot, true]] as const) {
        await writeFile(
          path.join(root, 'Configuration.xml'),
          `<MetaDataObject><Configuration uuid="00000000-0000-4000-8000-000000000100"><Properties><Name>Cfg</Name></Properties><ChildObjects>${childObjects}</ChildObjects></Configuration></MetaDataObject>`,
        );
        for (const t of targets) {
          await writeFile(
            path.join(root, t.folder, `${t.name}.xml`),
            `<MetaDataObject><${t.tag} uuid="${t.uuid}"><Properties><Name>${t.name}</Name></Properties></${t.tag}></MetaDataObject>`,
          );
          const bsl = isRight
            ? 'Procedure Base()\nEndProcedure\n\nProcedure AddedFromRight()\nEndProcedure\n'
            : 'Procedure Base()\nEndProcedure\n';
          await writeFile(path.join(root, t.folder, t.name, 'Ext', t.file), bsl);
        }
      }

      const state = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      try {
        const routineNodes: CompareTreeNode[] = [];
        const walk = (node: CompareTreeNode): void => {
          if (node.kind === 'bslRoutine') {
            routineNodes.push(node);
          }
          for (const child of node.children) {
            walk(child);
          }
        };
        walk(state.projection.root);
        for (const t of targets) {
          const added = routineNodes.find(
            (node) => node.label.includes('AddedFromRight') && node.id.includes(t.name),
          );
          assert.ok(added, `expected routine-level BSL node for ${t.tag}.${t.name}; got ${routineNodes.map((n) => n.id).join(' | ')}`);
          assert.strictEqual(added?.mergeable, true, `AddedFromRight in ${t.tag}.${t.name} must be mergeable`);
        }
      } finally {
        state.session.dispose();
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('captures a detached CF root view without cloning discarded root subtrees', () => {
    const xml = [
      '<p:MetaDataObject xmlns:p="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
      '  <p:Configuration uuid="11111111-1111-4111-8111-111111111111">',
      '    <p:Properties><p:Name>Target</p:Name><p:Comment>  keep spaces  </p:Comment></p:Properties>',
      '    <p:ChildObjects><p:Catalog><p:Name>Ignored</p:Name><p:Nested><p:Deep/></p:Nested></p:Catalog></p:ChildObjects>',
      '    <p:InternalInfo><p:Nested><p:Deep/></p:Nested></p:InternalInfo>',
      '  </p:Configuration>',
      '</p:MetaDataObject>',
    ].join('');
    const root = xmlDomRuntime.parseXmlDocument(xml).root;
    const original = xmlDomRuntime.cloneXmlElement;
    const clonedDiscardedSubtrees: string[] = [];
    xmlDomRuntime.cloneXmlElement = (element) => {
      const pending = [element];
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (current.localName === 'ChildObjects' || current.localName === 'InternalInfo') {
          clonedDiscardedSubtrees.push(current.localName);
          break;
        }
        pending.push(...xmlDomRuntime.elementChildren(current));
      }
      return original(element);
    };
    try {
      const captured = captureConfigurationRootPropertiesFromDom({
        root,
        rawContent: Buffer.from(xml),
        rawHash: 'sha256:raw-cf-root',
        rootPath: 'C:/target',
        filePath: 'C:/target/Configuration.xml',
        sourceId: 'left-source',
        side: 'target',
        rootKind: 'cf',
      });
      assert.strictEqual(captured.propertiesValid, true);
      assert.strictEqual(captured.rawIdentity.name, 'Target');
      assert.strictEqual(captured.adapterViewXml.includes('ChildObjects'), false);
      assert.strictEqual(captured.adapterViewXml.includes('InternalInfo'), false);
      assert.deepStrictEqual(clonedDiscardedSubtrees, [], 'only the retained Properties subtree may be recursively cloned');
      assert.strictEqual(xmlDomRuntime.serializeXmlElement(root), xml);
    } finally {
      xmlDomRuntime.cloneXmlElement = original;
    }
  });

  test('accepts aliased MDClasses identity and rejects spoofed or duplicate root identity fields', () => {
    const valid = (children: string, attrs = 'version="2.17"', configAttrs = 'uuid="11111111-1111-4111-8111-111111111111"') =>
      `<m:MetaDataObject xmlns:m="http://v8.1c.ru/8.3/MDClasses" xmlns:e="urn:foreign" ${attrs}><m:Configuration ${configAttrs}><m:Properties>${children}</m:Properties></m:Configuration></m:MetaDataObject>`;
    const cases = [
      { name: 'same namespace alias', xml: valid('<m:Name>Target</m:Name>'), accepted: true },
      { name: 'foreign Name', xml: valid('<e:Name>Target</e:Name>'), accepted: false },
      { name: 'missing Name', xml: valid(''), accepted: false },
      { name: 'namespaced version and UUID', xml: valid('<m:Name>Target</m:Name>', 'e:version="2.17"', 'e:uuid="11111111-1111-4111-8111-111111111111"'), accepted: false },
      { name: 'duplicate Name', xml: valid('<m:Name>Target</m:Name><m:Name>Other</m:Name>'), accepted: false },
      { name: 'missing UUID', xml: valid('<m:Name>Target</m:Name>', 'version="2.17"', ''), accepted: false },
      { name: 'missing version', xml: valid('<m:Name>Target</m:Name>', '', 'uuid="11111111-1111-4111-8111-111111111111"'), accepted: false },
      { name: 'duplicate version', xml: valid('<m:Name>Target</m:Name>', 'version="2.17" e:version="2.18"'), accepted: false },
      { name: 'foreign CFE ObjectBelonging', xml: valid('<m:Name>Target</m:Name><e:ObjectBelonging>Adopted</e:ObjectBelonging>'), accepted: false, rootKind: 'cfe' as const },
    ];
    for (const item of cases) {
      const captured = captureConfigurationRootPropertiesFromDom({
        root: xmlDomRuntime.parseXmlDocument(item.xml).root,
        rawContent: Buffer.from(item.xml),
        rawHash: 'sha256:raw-cf-root',
        rootPath: 'C:/target',
        filePath: 'C:/target/Configuration.xml',
        sourceId: 'left-source',
        side: 'target',
        rootKind: item.rootKind ?? 'cf',
      });
      assert.strictEqual(captured.propertiesValid, item.accepted, item.name);
      if (item.accepted) {
        assert.strictEqual(captured.rawIdentity.name, 'Target', item.name);
        assert.strictEqual(captured.rawIdentity.uuid, '11111111-1111-4111-8111-111111111111', item.name);
        assert.strictEqual(captured.formatVersion, '2.17', item.name);
      }
    }
  });

  test('compares and executes a CF root Comment through one Configuration.xml write', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-root-properties-cf-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const targetUuid = '11111111-1111-4111-8111-111111111111';
    const sourceUuid = '22222222-2222-4222-8222-222222222222';
    const makeRoot = (uuid: string, comment: string, name: string): string => [
      '<p:MetaDataObject xmlns:p="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.17">',
      `  <p:Configuration uuid="${uuid}">`,
      `    <p:Properties><p:Name>${name}</p:Name><p:Comment>${comment}</p:Comment><p:Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>RU</v8:content></v8:item><v8:item><v8:lang>en</v8:lang><v8:content>EN</v8:content></v8:item></p:Synonym></p:Properties>`,
      '    <p:ChildObjects/>',
      '  </p:Configuration>',
      '</p:MetaDataObject>',
    ].join('\n');
    try {
      await writeFile(path.join(leftRoot, 'Configuration.xml'), makeRoot(targetUuid, '  target  ', 'Target'));
      await writeFile(path.join(rightRoot, 'Configuration.xml'), makeRoot(sourceUuid, 'source', 'Source'));
      const captured = await captureLinkedRootConfiguration(leftRoot, rightRoot);
      assert.strictEqual(captured.snapshot?.targetRootProperties?.propertiesValid, true, captured.snapshot?.targetRootProperties?.propertiesReason);
      assert.strictEqual(captured.snapshot?.sourceRootProperties?.propertiesValid, true, captured.snapshot?.sourceRootProperties?.propertiesReason);
      assert.ok(captured.snapshot?.targetRootProperties?.adapterViewXml.includes('Comment'), captured.snapshot?.targetRootProperties?.propertiesReason);
      const result = await buildConfigurationCompare({ leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath: backupRoot });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));
      const hostileRootSelection = await result.workspace.createPreviewForNodeIds(['configurationRootProperties:unknown']);
      assert.strictEqual(hostileRootSelection.ok, false, JSON.stringify(hostileRootSelection));
      assert.strictEqual(hostileRootSelection.ok ? undefined : hostileRootSelection.diagnostics[0]?.code, 'CONFIG_COMPARE_UNKNOWN_SELECTION');
      const commentCandidates = collectNodes(result.projection.root, (node) => (node.label === '\u041a\u043e\u043c\u043c\u0435\u043d\u0442\u0430\u0440\u0438\u0439' || node.label === 'Comment'));
      assert.ok(commentCandidates.length > 0, `root labels: ${collectNodes(result.projection.root, () => true).map((node) => node.label).join('|')}; messages=${JSON.stringify(result.session.state.messages)}`);
      const comment = requireSingleNode(result.projection.root, (node) => (node.label === '\u041a\u043e\u043c\u043c\u0435\u043d\u0442\u0430\u0440\u0438\u0439' || node.label === 'Comment') && node.mergeable === true);
      const preview = await result.workspace.createPreviewForNodeIds([comment.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      const approval = result.workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      const output = await fs.readFile(path.join(leftRoot, 'Configuration.xml'), 'utf8');
      assert.match(output, /<p:Comment(?: [^>]*)?>source<\/p:Comment>/u);
      assert.match(output, new RegExp(`uuid="${targetUuid}"`, 'u'));
      assert.match(output, /<p:Name>Target<\/p:Name>/u);
      assert.match(output, /<v8:lang>ru<\/v8:lang><v8:content>RU<\/v8:content>/u);
      assert.match(output, /<v8:lang>en<\/v8:lang><v8:content>EN<\/v8:content>/u);
      assert.deepStrictEqual(await fs.readFile(path.join(rightRoot, 'Configuration.xml'), 'utf8'), makeRoot(sourceUuid, 'source', 'Source'));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('requires a same-preview Role addition for CF DefaultRoles and composes one root write', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-root-properties-role-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const targetUuid = '11111111-1111-4111-8111-111111111111';
    const sourceUuid = '22222222-2222-4222-8222-222222222222';
    const roleXml = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17"><Role uuid="33333333-3333-4333-8333-333333333333"><Properties><Name>SourceRole</Name></Properties><ChildObjects/></Role></MetaDataObject>';
    const sourceRegistration = '<Role>SourceRole</Role>';
    const root = (uuid: string, name: string, defaults: string, registration: string): string => [
      '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.17">',
      `  <Configuration uuid="${uuid}"><Properties><Name>${name}</Name><DefaultRoles>${defaults}</DefaultRoles></Properties><ChildObjects>${registration}</ChildObjects></Configuration>`,
      '</MetaDataObject>',
    ].join('\n');
    const sourceRef = '<xr:Item xsi:type="xr:MDObjectRef">Role.SourceRole</xr:Item>';
    try {
      await writeFile(path.join(leftRoot, 'Configuration.xml'), root(targetUuid, 'Target', '', ''));
      const sourceConfiguration = root(sourceUuid, 'Source', sourceRef, sourceRegistration);
      await writeFile(path.join(rightRoot, 'Configuration.xml'), sourceConfiguration);
      await writeFile(path.join(rightRoot, 'Roles', 'SourceRole.xml'), roleXml);

      const compare = await buildConfigurationCompare({ leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath: backupRoot });
      try {
        const roleNodes = collectNodes(compare.projection.root, () => true).filter((node) => node.label.toLocaleLowerCase('en-US').includes('role'));
        assert.ok(roleNodes.length > 0, JSON.stringify(roleNodes.slice(0, 30).map((node) => ({ id: node.id, label: node.label, payloadRef: node.payloadRef, mergeable: node.mergeable }))));
        const roleReference = requireSingleNode(compare.projection.root, (node) => Boolean(node.id.startsWith('configurationRootProperties:') && node.label === 'Role.SourceRole' && node.payloadRef?.startsWith('xmlPatch:')));
        assert.strictEqual(roleReference.mergeable, true, JSON.stringify(roleReference.mergeState));
        const referenceOnly = await compare.workspace.createPreviewForNodeIds([roleReference.id]);
        assert.strictEqual(referenceOnly.ok, false, JSON.stringify(referenceOnly));

        const roleObject = requireSingleNode(compare.projection.root, (node) => !node.id.startsWith('configurationRootProperties:') && node.label === 'Role.SourceRole');
        assert.strictEqual(roleObject.mergeable, true, JSON.stringify(roleObject.mergeState));
        const preview = await compare.workspace.createPreviewForNodeIds([roleObject.id, roleReference.id]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        assert.strictEqual(preview.preview.items.filter((item) => item.previewPath === 'Configuration.xml').length, 1);
        const approval = compare.workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await compare.workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(execution.ok, true, JSON.stringify(execution));
        assert.strictEqual(await fs.readFile(path.join(rightRoot, 'Configuration.xml'), 'utf8'), root(sourceUuid, 'Source', sourceRef, '<Role>SourceRole</Role>'));
        assert.strictEqual(await fs.readFile(path.join(rightRoot, 'Configuration.xml'), 'utf8'), sourceConfiguration);
        const output = await fs.readFile(path.join(leftRoot, 'Configuration.xml'), 'utf8');
        const outputRoot = xmlDomRuntime.parseXmlDocument(output).root;
        const outputConfiguration = xmlDomRuntime.elementChildren(outputRoot).find((node) => node.localName === 'Configuration')!;
        const outputProperties = xmlDomRuntime.elementChildren(outputConfiguration).find((node) => node.localName === 'Properties')!;
        const outputDefaultRoles = xmlDomRuntime.elementChildren(outputProperties).find((node) => node.localName === 'DefaultRoles')!;
        assert.strictEqual(xmlDomRuntime.textContent(xmlDomRuntime.elementChildren(outputDefaultRoles)[0]!), 'Role.SourceRole');
        const outputChildObjects = xmlDomRuntime.elementChildren(outputConfiguration).find((node) => node.localName === 'ChildObjects')!;
        assert.ok(xmlDomRuntime.elementChildren(outputChildObjects).some((node) => node.localName === 'Role' && xmlDomRuntime.textContent(node) === 'SourceRole'));
        assert.strictEqual(await fs.readFile(path.join(rightRoot, 'Roles', 'SourceRole.xml'), 'utf8'), roleXml);
      } finally {
        compare.workspace.dispose();
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('manifest discovery treats only an explicitly allowed exact missing root as empty', async () => {
    const originalIndexMetadataFolder = metadataIndexerRuntime.indexMetadataFolder;
    const leftRoot = path.join(os.tmpdir(), 'configuration-compare-allowed-missing-left');
    const missingRootError = Object.assign(new Error('left root is missing'), {
      code: 'ENOENT',
      path: leftRoot,
    });

    metadataIndexerRuntime.indexMetadataFolder = async (input) => {
      if (input.side === 'left') {
        throw missingRootError;
      }
      return [];
    };

    try {
      const allowed = await discoverConfigurationCompareManifest({
        left: { sourceId: 'left-source', rootPath: leftRoot, allowMissingRoot: true },
        right: { sourceId: 'right-source', rootPath: path.join(os.tmpdir(), 'right-root') },
        metadataReadConcurrency: 2,
        directoryReadConcurrency: 2,
      });
      assert.deepStrictEqual(allowed.leftMetadata, []);

      await assert.rejects(
        discoverConfigurationCompareManifest({
          left: { sourceId: 'left-source', rootPath: leftRoot },
          right: { sourceId: 'right-source', rootPath: path.join(os.tmpdir(), 'right-root') },
          metadataReadConcurrency: 2,
          directoryReadConcurrency: 2,
        }),
        (error: unknown) => error === missingRootError
      );
    } finally {
      metadataIndexerRuntime.indexMetadataFolder = originalIndexMetadataFolder;
    }
  });

  test('manifest discovery rethrows non-root-missing errors unchanged when a root is optional', async () => {
    const originalIndexMetadataFolder = metadataIndexerRuntime.indexMetadataFolder;
    const leftRoot = path.join(os.tmpdir(), 'configuration-compare-optional-left');
    const errors = [
      Object.assign(new Error('nested folder is missing'), {
        code: 'ENOENT',
        path: path.join(leftRoot, 'Catalogs'),
      }),
      Object.assign(new Error('missing path is unspecified'), { code: 'ENOENT' }),
      Object.assign(new Error('access denied'), { code: 'EACCES', path: leftRoot }),
    ];

    try {
      for (const expectedError of errors) {
        metadataIndexerRuntime.indexMetadataFolder = async (input) => {
          if (input.side === 'left') {
            throw expectedError;
          }
          return [];
        };

        await assert.rejects(
          discoverConfigurationCompareManifest({
            left: { sourceId: 'left-source', rootPath: leftRoot, allowMissingRoot: true },
            right: { sourceId: 'right-source', rootPath: path.join(os.tmpdir(), 'right-root') },
            metadataReadConcurrency: 2,
            directoryReadConcurrency: 2,
          }),
          (error: unknown) => error === expectedError
        );
      }
    } finally {
      metadataIndexerRuntime.indexMetadataFolder = originalIndexMetadataFolder;
    }
  });

  test('manifest discovery drains the other side before propagating an indexing failure', async () => {
    const originalIndexMetadataFolder = metadataIndexerRuntime.indexMetadataFolder;
    const leftError = new Error('left metadata indexing failed');
    let rightStarted = false;
    let releaseRight!: (identities: MetadataIdentity[]) => void;
    let settled = false;
    const rightPending = new Promise<MetadataIdentity[]>((resolve) => {
      releaseRight = resolve;
    });

    metadataIndexerRuntime.indexMetadataFolder = async (input) => {
      if (input.side === 'left') {
        throw leftError;
      }
      rightStarted = true;
      return rightPending;
    };

    try {
      const discovery = discoverConfigurationCompareManifest({
        left: { sourceId: 'left-source', rootPath: path.join(os.tmpdir(), 'left-root') },
        right: { sourceId: 'right-source', rootPath: path.join(os.tmpdir(), 'right-root') },
        metadataReadConcurrency: 2,
        directoryReadConcurrency: 2,
      }).then(
        () => {
          settled = true;
          return undefined;
        },
        (error: unknown) => {
          settled = true;
          return error;
        }
      );

      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.strictEqual(rightStarted, true, 'both metadata sides should start before failure propagation');
      assert.strictEqual(settled, false, 'discovery must await the still-pending side');

      releaseRight([]);
      assert.strictEqual(await discovery, leftError);
      assert.strictEqual(settled, true);
    } finally {
      releaseRight([]);
      metadataIndexerRuntime.indexMetadataFolder = originalIndexMetadataFolder;
    }
  });

  test('throttles progress on a deterministic monotonic clock while keeping first and final results', () => {
    let now = 0;
    const shouldPublish = createCompareProgressThrottle(() => now);

    assert.strictEqual(shouldPublish(1, 100), true);
    assert.strictEqual(shouldPublish(2, 100), false);
    now = 99;
    assert.strictEqual(shouldPublish(50, 100), false);
    now = 100;
    assert.strictEqual(shouldPublish(51, 100), true);
    assert.strictEqual(shouldPublish(100, 100), true);
  });

  test('applies the minimum cooldown after publication completes', () => {
    let now = 0;
    const shouldPublish = createCompareProgressThrottle(() => now);

    assert.strictEqual(shouldPublish(1, 10), true);
    now = 5;
    shouldPublish.publicationFinished(0);
    now = 104;
    assert.strictEqual(shouldPublish(2, 10), false);
    now = 105;
    assert.strictEqual(shouldPublish(3, 10), true);
  });

  test('sets cooldown to publication end plus nine times its duration when longer', () => {
    let now = 0;
    const shouldPublish = createCompareProgressThrottle(() => now);

    assert.strictEqual(shouldPublish(1, 10), true);
    now = 20;
    shouldPublish.publicationFinished(0);
    now = 199;
    assert.strictEqual(shouldPublish(2, 10), false);
    now = 200;
    assert.strictEqual(shouldPublish(3, 10), true);
  });

  test('cools progress from publication completion when observers consume the interval', async () => {
    const originalNow = performance.now;
    const items = Array.from({ length: 1024 }, (_, index) => index);
    const publications: Array<{ completed: number; total: number; results: number[] }> = [];
    let now = 0;
    performance.now = () => now;

    try {
      const results = await mapLimit(
        items,
        4,
        async (item) => {
          await Promise.resolve();
          if (item % 7 === 0) {
            await Promise.resolve();
          }
          return item;
        },
        undefined,
        (completed, total, completedResults) => {
          publications.push({ completed, total, results: [...completedResults] });
          now += 1000;
        }
      );

      assert.deepStrictEqual(results, items);
      assert.deepStrictEqual(publications.map((publication) => publication.completed), [1, items.length]);
      assert.ok(publications.every((publication) => publication.results.length === publication.completed));
      assert.ok(publications.every((publication) =>
        publication.results.every((value, index, values) => index === 0 || values[index - 1]! < value)
      ));
      assert.ok(publications.every((publication) => publication.total === items.length));
    } finally {
      performance.now = originalNow;
    }
  });

  test('keeps observer exceptions advisory while still applying publication cooldown', async () => {
    const originalNow = performance.now;
    const items = Array.from({ length: 32 }, (_, index) => index);
    const publicationCounts: number[] = [];
    let now = 0;
    performance.now = () => now;

    try {
      const results = await mapLimit(items, 4, async (item) => item, undefined, (completed) => {
        publicationCounts.push(completed);
        now += 1000;
        throw new Error('advisory observer failure');
      });

      assert.deepStrictEqual(results, items);
      assert.deepStrictEqual(publicationCounts, [1, items.length]);
    } finally {
      performance.now = originalNow;
    }
  });

  test('does not read the progress clock when no observer is registered', async () => {
    const originalNow = performance.now;
    let clockReads = 0;
    performance.now = () => {
      clockReads += 1;
      return clockReads;
    };

    try {
      const items = Array.from({ length: 128 }, (_, index) => index);
      assert.deepStrictEqual(await mapLimit(items, 4, async (item) => item), items);
      assert.strictEqual(clockReads, 0);
    } finally {
      performance.now = originalNow;
    }
  });

  test('publishes read-only metadata presence before inventory and preserves it in later partial projections', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-early-metadata-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const progress: CompareBuildProgress[] = [];
    let result: Awaited<ReturnType<typeof buildConfigurationCompareWithoutMutationRuntime>> | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'same-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'same-products', 'Products');
      await writeCatalogDescriptor(leftRoot, 'Conflict', 'left-conflict', 'Conflict left');
      await writeCatalogDescriptor(rightRoot, 'Conflict', 'right-conflict', 'Conflict right');
      await writeCatalogDescriptor(leftRoot, 'LeftOnly', 'left-only', 'Left only');
      await writeCatalogDescriptor(rightRoot, 'RightOnly', 'right-only', 'Right only');

      result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategyResult = await result.workspace.setStrategy('full', {
        onProgress: (update) => progress.push(update),
      });
      assert.strictEqual(strategyResult.ok, true, JSON.stringify(strategyResult));

      const metadataIndex = progress.findIndex(
        (update) => update.phase === 'metadata' && update.projection !== undefined
      );
      const inventoryIndex = progress.findIndex((update) => update.phase === 'inventory');
      assert.ok(metadataIndex >= 0, 'expected a metadata projection before inventory starts');
      assert.ok(inventoryIndex > metadataIndex, 'metadata presence must be published before inventory');

      const metadataProjection = progress[metadataIndex]!.projection!;
      assertPartialMetadataProjection(metadataProjection);
      const metadataNodes = collectNodes(metadataProjection.root, () => true);
      assert.ok(metadataNodes.some((node) => node.kind === 'metadataObject' && node.label === 'Catalog.LeftOnly'));
      assert.ok(metadataNodes.some((node) => node.kind === 'metadataObject' && node.label === 'Catalog.RightOnly'));
      assert.ok(
        metadataNodes.some(
          (node) => node.kind === 'metadataConflict' && node.conflict?.kind === 'sameNameDifferentUuid'
        )
      );

      const bslProjection = progress.find(
        (update) => update.phase === 'bsl' && update.projection !== undefined
      )?.projection;
      assert.ok(bslProjection, 'expected a BSL partial projection');
      assertPartialMetadataProjection(bslProjection!);
      const comparingProjection = progress.find(
        (update) => update.phase === 'comparing' && update.projection !== undefined && (update.completed ?? 0) > 0
      )?.projection;
      assert.ok(comparingProjection, 'expected a partial adapter comparison projection');
      assertPartialMetadataProjection(comparingProjection!);

      const finalMetadataMatches = collectNodes(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataMatch'
      );
      assert.ok(finalMetadataMatches.length > 0, 'complete metadata matches belong in the final projection');
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('publishes cumulative read-only compare progress and scopes callbacks to each refresh', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-progress-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const progress: CompareBuildProgress[] = [];
    const refreshProgress: CompareBuildProgress[] = [];
    const partialMetadataObjectLabels: string[][] = [];
    let result: Awaited<ReturnType<typeof buildConfigurationCompareWithoutMutationRuntime>> | undefined;
    let mutatedSnapshotCount = 0;
    let mutatedPresentationCount = 0;

    try {
      for (let index = 0; index < 3; index += 1) {
        await writeCatalog(rightRoot, `Incoming${index}`, `incoming-${index}`);
      }

      result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        onProgress: (update) => {
          progress.push(update);
          if (update.phase === 'comparing' && update.projection && (update.completed ?? 0) > 0) {
            partialMetadataObjectLabels.push(
              collectNodes(update.projection.root, (node) => node.kind === 'metadataObject')
                .map((node) => node.label)
            );
          }
          if ((update.phase === 'comparing' || update.phase === 'projecting') && update.projection) {
            const firstObject = collectNodes(update.projection.root, (node) => node.kind === 'metadataObject')[0];
            if (firstObject) {
              firstObject.label = 'Tampered by progress consumer';
              const firstIdentity = firstObject.presentation?.identities?.[0];
              if (firstIdentity) {
                firstIdentity.qualifiedName = 'Tampered identity';
                mutatedPresentationCount += 1;
              }
              if (firstObject.presentation?.ownerAliases) {
                firstObject.presentation.ownerAliases[0] = 'Tampered alias';
              }
              mutatedSnapshotCount += 1;
            }
          }
        },
      });

      const partialUpdates = progress.filter(
        (update) => update.phase === 'comparing' && update.projection && (update.completed ?? 0) > 0
      );
      assert.ok(partialUpdates.length >= 2, 'expected a first partial result and a cumulative update');
      const firstProjection = partialUpdates[0].projection!;
      const finalCompareUpdate = partialUpdates.find((update) => update.completed === update.total)!;
      assert.ok(finalCompareUpdate);
      const firstObjectLabels = partialMetadataObjectLabels[0];
      const finalObjectLabels = collectNodes(result.projection.root, (node) => node.kind === 'metadataObject')
        .map((node) => node.label);
      assert.ok(firstObjectLabels.length > 0);
      assert.deepStrictEqual(
        firstObjectLabels,
        finalObjectLabels,
        'the first partial projection should already include all proven unmatched metadata rows'
      );
      assert.deepStrictEqual(
        partialMetadataObjectLabels[partialMetadataObjectLabels.length - 1],
        finalObjectLabels,
        'the cumulative partial should retain the proven unmatched metadata rows'
      );
      assert.ok(
        partialUpdates[0]!.completed! < finalCompareUpdate.completed!,
        'cumulative comparison progress should advance before its final update'
      );
      assert.ok(mutatedSnapshotCount >= 2);
      assert.ok(mutatedPresentationCount >= 1);
      assert.ok(!finalObjectLabels.includes('Tampered by progress consumer'));
      const canonicalMetadataObject = collectNodes(result.projection.root, (node) => node.kind === 'metadataObject')[0];
      assert.ok(canonicalMetadataObject);
      assert.ok(canonicalMetadataObject.presentation?.identities?.[0]);
      assert.strictEqual(
        canonicalMetadataObject.presentation.identities[0].qualifiedName,
        canonicalMetadataObject.label
      );
      assert.ok(canonicalMetadataObject.presentation.ownerAliases?.[0]?.includes(canonicalMetadataObject.label));
      assert.strictEqual(firstProjection.stats.mergeable, 0);
      assert.strictEqual(
        collectNodes(firstProjection.root, (node) => node.mergeable === true).length,
        0,
        'partial rows must not advertise executable merge candidates'
      );
      assert.strictEqual(result.projection.stats.mergeable, 3);
      assert.strictEqual(result.workspace.listMergeableNodeIds().length, 3);

      const initialCallbackCount = progress.length;
      const refreshed = await result.workspace.refresh({
        onProgress: (update) => refreshProgress.push(update),
      });
      assert.strictEqual(refreshed.ok, true);
      assert.ok(refreshProgress.length > 0);
      assert.strictEqual(progress.length, initialCallbackCount, 'refresh must not reuse the initial callback');
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('yields to the event loop while processing immediately resolving bounded work', async () => {
    const itemCount = 1024;
    const items = Array.from({ length: itemCount }, (_, index) => index);
    const cancellation = { isCancellationRequested: false };
    let completed = 0;
    const cancellationImmediate = setImmediate(() => {
      cancellation.isCancellationRequested = true;
    });

    try {
      await assert.rejects(
        mapLimit(items, 4, async () => ++completed, cancellation),
        (error: unknown) =>
          (error as { code?: unknown }).code === 'CONFIGURATION_COMPARE_CANCELLED'
      );
      assert.ok(completed < itemCount, `expected cancellation before all ${itemCount} items completed`);
    } finally {
      clearImmediate(cancellationImmediate);
    }
  });

  test('waits for every parallel build side to settle before propagating a failure', async () => {
    const failure = new Error('left side failed');
    let releaseRight!: () => void;
    let rightSettled = false;
    const right = new Promise<string>((resolve) => {
      releaseRight = () => {
        rightSettled = true;
        resolve('right complete');
      };
    });
    const result = awaitAllSettled([Promise.reject(failure), right]);
    let rejected = false;
    void result.catch(() => { rejected = true; });

    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(rejected, false);
    assert.strictEqual(rightSettled, false);
    releaseRight();
    await assert.rejects(result, (error: unknown) => error === failure);
    assert.strictEqual(rightSettled, true);
  });

  test('ignores progress callback exceptions', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-progress-callback-'));
    try {
      await fs.mkdir(path.join(tempRoot, 'left'), { recursive: true });
      await fs.mkdir(path.join(tempRoot, 'right'), { recursive: true });
      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: path.join(tempRoot, 'left'),
        rightRootPath: path.join(tempRoot, 'right'),
        backupRootPath: path.join(tempRoot, 'backups'),
        onProgress: () => {
          throw new Error('UI callback failed');
        },
      });
      result.workspace.dispose();
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('waits for in-flight compare reads to settle after cancellation', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-cancel-drain-'));
    const rightRoot = path.join(tempRoot, 'right');
    let cancellationRequested = false;
    let cancellationObservedResolve!: () => void;
    const cancellationObserved = new Promise<void>((resolve) => {
      cancellationObservedResolve = resolve;
    });
    const cancellation = {
      get isCancellationRequested(): boolean {
        if (cancellationRequested) {
          cancellationObservedResolve();
          return true;
        }
        return false;
      },
    };
    let secondReadStartedResolve!: () => void;
    const secondReadStarted = new Promise<void>((resolve) => {
      secondReadStartedResolve = resolve;
    });
    let releaseSecondRead!: () => void;
    const secondReadGate = new Promise<void>((resolve) => {
      releaseSecondRead = resolve;
    });
    let readCalls = 0;
    let settled = false;

    try {
      for (const name of ['First', 'Second']) {
        await writeCatalog(path.join(tempRoot, 'left'), name, `cancel-${name}`);
        await writeCatalog(rightRoot, name, `cancel-${name}`);
        await writeFile(
          path.join(rightRoot, 'Catalogs', name, 'Ext', 'ObjectModule.bsl'),
          `Procedure ${name}()\nEndProcedure`
        );
      }

      const compare = buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: path.join(tempRoot, 'left'),
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        cancellation,
        limits: { bslReadConcurrency: 2 },
        io: {
          readTextFile: async (filePath) => {
            readCalls += 1;
            if (readCalls === 1) {
              const content = await fs.readFile(filePath, 'utf-8');
              cancellationRequested = true;
              return content;
            }
            if (readCalls === 2) {
              secondReadStartedResolve();
              await secondReadGate;
            }
            return fs.readFile(filePath, 'utf-8');
          },
        },
      }).finally(() => {
        settled = true;
      });

      await secondReadStarted;
      await cancellationObserved;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.strictEqual(settled, false, 'compare must still own its in-flight read');
      releaseSecondRead();
      await assert.rejects(
        compare,
        (error: unknown) =>
          (error as { code?: unknown }).code === 'CONFIGURATION_COMPARE_CANCELLED'
      );
      assert.strictEqual(settled, true);
    } finally {
      releaseSecondRead?.();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('shows an explicit unsupported diagnostic for EDT roots instead of an empty Designer compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-edt-'));
    const leftRoot = path.join(tempRoot, 'edt-project');
    const rightRoot = path.join(tempRoot, 'edt-src-root');
    let result: Awaited<ReturnType<typeof buildConfigurationCompareWithoutMutationRuntime>> | undefined;
    try {
      await writeFile(path.join(leftRoot, 'src', 'Configuration', 'Configuration.mdo'), '<Configuration/>');
      await writeFile(path.join(rightRoot, 'Configuration', 'Configuration.mdo'), '<Configuration/>');
      result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });

      const diagnostics = collectNodes(result.projection.root, (node) =>
        node.kind === 'diagnostic' && node.label === 'CONFIG_COMPARE_EDT_UNSUPPORTED'
      );
      assert.strictEqual(diagnostics.length, 2);
      assert.strictEqual(result.session.state.messages.filter((message) => message.code === 'CONFIG_COMPARE_EDT_UNSUPPORTED').length, 2);
      assert.strictEqual(result.workspace.selectNodeIds([]).canCreatePreview, false);
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('bounds BSL reads by configured concurrency', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-bounded-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    let activeReads = 0;
    let peakReads = 0;
    let bslReads = 0;

    try {
      for (let index = 0; index < 6; index += 1) {
        const name = `Item${index}`;
        await writeCatalog(leftRoot, name, `catalog-${index}`);
        await writeCatalog(rightRoot, name, `catalog-${index}`);
        await writeFile(
          path.join(leftRoot, 'Catalogs', name, 'Ext', 'ObjectModule.bsl'),
          `Procedure Run${index}()\nEndProcedure`
        );
        await writeFile(
          path.join(rightRoot, 'Catalogs', name, 'Ext', 'ObjectModule.bsl'),
          `Procedure Run${index}()\nEndProcedure`
        );
      }

      await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        limits: { bslReadConcurrency: 2 },
        io: {
          readTextFile: async (filePath) => {
            activeReads += 1;
            bslReads += path.extname(filePath).toLowerCase() === '.bsl' ? 1 : 0;
            peakReads = Math.max(peakReads, activeReads);
            await new Promise((resolve) => setTimeout(resolve, 5));
            try {
              return await fs.readFile(filePath, 'utf-8');
            } finally {
              activeReads -= 1;
            }
          },
        },
      });

      assert.strictEqual(
        bslReads,
        12,
        'byte-identical paired BSL modules must not be reread in Pass 2',
      );
      assert.ok(peakReads <= 2, `Expected no more than 2 concurrent reads, got ${peakReads}`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('cancellation during bounded BSL reads aborts compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-cancel-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const cancellation = { isCancellationRequested: false };

    try {
      for (let index = 0; index < 4; index += 1) {
        const name = `Item${index}`;
        await writeCatalog(leftRoot, name, `catalog-${index}`);
        await writeCatalog(rightRoot, name, `catalog-${index}`);
        await writeFile(
          path.join(leftRoot, 'Catalogs', name, 'Ext', 'ObjectModule.bsl'),
          `Procedure Run${index}()\nEndProcedure`
        );
        await writeFile(
          path.join(rightRoot, 'Catalogs', name, 'Ext', 'ObjectModule.bsl'),
          `Procedure Run${index}()\nEndProcedure`
        );
      }

      let completedReads = 0;
      await assert.rejects(
        buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          cancellation,
          limits: { bslReadConcurrency: 2 },
          io: {
            readTextFile: async (filePath) => {
              const content = await fs.readFile(filePath, 'utf-8');
              completedReads += 1;
              if (completedReads === 1) {
                cancellation.isCancellationRequested = true;
              }
              return content;
            },
          },
        }),
        (error: unknown) =>
          (error as { code?: unknown }).code === 'CONFIGURATION_COMPARE_CANCELLED'
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('default right strategy discovers unrelated left descriptors without creating candidates', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    let result: Awaited<ReturnType<typeof buildConfigurationCompare>> | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(leftRoot, 'Unrelated', 'left-unrelated', 'Unrelated');

      result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      assert.strictEqual(result.projection.stats.total > 0, true);
      const unrelated = requireSingleNode(
        result.projection.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.Unrelated'
      );
      assert.strictEqual(unrelated.status, 'leftOnly');
      assert.strictEqual(unrelated.mergeable, false);
      assert.strictEqual(unrelated.mergeState?.state, 'blocked');
      assert.ok(!result.workspace.listMergeableNodeIds().includes(unrelated.id));
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('discovers the same metadata universe across right, left, and full strategies without changing candidate direction', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-metadata-strategies-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    let result: Awaited<ReturnType<typeof buildConfigurationCompare>> | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'shared-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'shared-products', 'Products');
      await writeCatalogDescriptor(leftRoot, 'LeftOnly', 'left-only', 'Left only');
      await writeCatalogDescriptor(rightRoot, 'RightOnly', 'right-only', 'Right only');

      result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      const expectedMetadataRows = [
        { qualifiedName: 'Catalog.LeftOnly', kind: 'metadataObject', status: 'leftOnly' },
        { qualifiedName: 'Catalog.Products', kind: 'metadataMatch', status: 'equal' },
        { qualifiedName: 'Catalog.RightOnly', kind: 'metadataObject', status: 'rightOnly' },
      ];
      const rightRows = metadataRows(result.workspace.payload.root);
      assert.deepStrictEqual(rightRows, expectedMetadataRows);

      const rightLeftOnly = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.LeftOnly'
      );
      const rightRightOnly = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.RightOnly'
      );
      const rightCandidates = result.workspace.listMergeableNodeIds();
      assert.strictEqual(rightLeftOnly.mergeable, false, 'default right strategy must not delete left-only metadata');
      assert.ok(!rightCandidates.includes(rightLeftOnly.id));
      assert.strictEqual(rightRightOnly.mergeable, true, 'default right strategy keeps right-only copy candidates');
      assert.ok(rightCandidates.includes(rightRightOnly.id));

      const leftStrategy = await result.workspace.setStrategy('left');
      assert.strictEqual(leftStrategy.ok, true, JSON.stringify(leftStrategy));
      assert.deepStrictEqual(metadataRows(result.workspace.payload.root), expectedMetadataRows);

      const leftLeftOnly = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.LeftOnly'
      );
      const leftRightOnly = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.RightOnly'
      );
      const leftCandidates = result.workspace.listMergeableNodeIds();
      assert.strictEqual(leftLeftOnly.mergeable, true, 'left strategy retains its existing left-only candidate direction');
      assert.ok(leftCandidates.includes(leftLeftOnly.id));
      assert.strictEqual(leftRightOnly.mergeable, false, 'left strategy must not copy right-only metadata');
      assert.ok(!leftCandidates.includes(leftRightOnly.id));

      const fullStrategy = await result.workspace.setStrategy('full');
      assert.strictEqual(fullStrategy.ok, true, JSON.stringify(fullStrategy));
      const fullRows = metadataRows(result.workspace.payload.root);
      assert.deepStrictEqual(fullRows, expectedMetadataRows);

      const reversed = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: rightRoot,
        rightRootPath: leftRoot,
        backupRootPath: path.join(tempRoot, 'reverse-backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      try {
        const reversedRows = metadataRows(reversed.workspace.payload.root);
        assert.deepStrictEqual(
          reversedRows.map((row) => row.qualifiedName),
          fullRows.map((row) => row.qualifiedName),
          'swapping roots must preserve the metadata qualified-name universe'
        );
        const reversedByName = new Map(reversedRows.map((row) => [row.qualifiedName, row]));
        for (const row of fullRows) {
          const mirroredStatus = row.status === 'leftOnly'
            ? 'rightOnly'
            : row.status === 'rightOnly'
              ? 'leftOnly'
              : row.status;
          assert.strictEqual(
            reversedByName.get(row.qualifiedName)?.status,
            mirroredStatus,
            `swapping roots must mirror the status for ${row.qualifiedName}`
          );
        }
      } finally {
        reversed.workspace.dispose();
      }
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('rejects a missing right root instead of treating all left metadata as unmatched', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-missing-right-root-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'left-products', 'Products');
      await assert.rejects(
        buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-05-30T10:00:00.000Z'),
        }),
        (error: unknown) => {
          const fsError = error as { code?: unknown; path?: string };
          return fsError.code === 'ENOENT' && path.resolve(fsError.path ?? '') === path.resolve(rightRoot);
        }
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('default right strategy preserves duplicate-UUID diagnostics in unrelated left metadata', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-unrelated-duplicate-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    let result: Awaited<ReturnType<typeof buildConfigurationCompare>> | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'DuplicateA', 'duplicate-left-uuid', 'Duplicate A');
      await writeCatalogDescriptor(leftRoot, 'DuplicateB', 'duplicate-left-uuid', 'Duplicate B');
      await writeCatalogDescriptor(rightRoot, 'Products', 'right-products', 'Products');

      result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      const duplicateConflict = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'metadataConflict' && node.conflict?.kind === 'duplicateUuid'
      );
      assert.strictEqual(duplicateConflict.mergeable, false);
      assert.strictEqual(duplicateConflict.conflict?.blocking, true);
      assert.deepStrictEqual(
        duplicateConflict.presentation?.identities?.map((identity) => identity.qualifiedName).sort(),
        ['Catalog.DuplicateA', 'Catalog.DuplicateB']
      );
    } finally {
      result?.workspace.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('default right strategy handles flat right-only descriptor without object folder', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      await writeCatalog(rightRoot, 'Products', 'catalog-products');

      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const node = collectNodes(
        result.projection.root,
        (candidate) =>
          candidate.kind === 'metadataObject' &&
          candidate.label === 'Catalog.Products' &&
          candidate.mergeState?.targetFilePath === path.join(leftRoot, 'Catalogs', 'Products.xml')
      )[0];

      assert.ok(node);
      assert.strictEqual(node.status, 'rightOnly');
      assert.strictEqual(node.mergeable, true);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('default right strategy preserves same-uuid different-name conflict with symmetric discovery', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');

    try {
      await writeCatalog(leftRoot, 'OldName', 'catalog-shared');
      await writeCatalog(rightRoot, 'NewName', 'catalog-shared');

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      const conflict = requireSingleNode(
        result.projection.root,
        (node) => node.kind === 'metadataConflict' && node.label.includes('catalog-shared')
      );

      assert.strictEqual(conflict.status, 'changed');
      assert.strictEqual(conflict.mergeable, false);
      assert.strictEqual(
        collectNodes(
          result.projection.root,
          (node) => node.kind === 'metadataObject' && node.label === 'Catalog.NewName'
        ).length,
        0
      );
      assert.strictEqual(
        collectNodes(
          result.projection.root,
          (node) => node.kind === 'fileArtifact' && node.label === 'NewName.xml'
        ).length,
        0
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('full strategy keeps same-uuid renamed metadata as a conflict without object copy candidates', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');

    try {
      await writeCatalog(leftRoot, 'OldName', 'catalog-shared');
      await writeCatalog(rightRoot, 'NewName', 'catalog-shared');

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));

      const conflict = requireSingleNode(
        result.workspace.payload.root,
        (node) =>
          node.kind === 'metadataConflict' &&
          node.conflict?.kind === 'sameUuidDifferentName'
      );
      const objectCopyCandidates = collectNodes(
        result.workspace.payload.root,
        (node) =>
          node.kind === 'metadataObject' &&
          (node.status === 'leftOnly' || node.status === 'rightOnly') &&
          node.mergeable === true
      );

      assert.strictEqual(conflict.mergeable, false);
      assert.deepStrictEqual(objectCopyCandidates, []);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace previews and executes right-only BSL routine insert from built compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const leftSource = ['Procedure Shared()', '  Value = 1;', 'EndProcedure'].join('\n');
    const rightSource = [
      leftSource,
      '',
      'Procedure AddedOnRight()',
      '  Value = 2;',
      'EndProcedure',
    ].join('\n');
    const expectedMergedSource = [
      leftSource,
      'Procedure AddedOnRight()',
      '  Value = 2;',
      'EndProcedure',
    ].join('\n');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, leftSource);
      await writeFile(rightModulePath, rightSource);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const nodeId = 'bsl:routine:Catalog.Products.Object:addedonright';

      assert.strictEqual(
        result.session.state.sources[0]?.rootUri,
        pathToFileURL(leftRoot).toString()
      );
      assert.strictEqual(
        result.session.state.sources[1]?.rootUri,
        pathToFileURL(rightRoot).toString()
      );

      const addedRoutine = requireNode(result.projection.root, nodeId);
      assert.strictEqual(addedRoutine.kind, 'bslRoutine');
      assert.strictEqual(addedRoutine.status, 'rightOnly');
      assert.strictEqual(addedRoutine.mergeable, true);
      assert.strictEqual(addedRoutine.mergeState?.state, 'ready');
      assert.ok(result.workspace, 'Expected build result to expose workspace for provider.');
      assert.deepStrictEqual(result.workspace.listMergeableNodeIds(), [nodeId]);

      const preview = await result.workspace.createPreviewForNodeIds([nodeId]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      assert.strictEqual(preview.preview.operationCount, 1);
      assert.deepStrictEqual(preview.preview.items, [
        {
          nodeId,
          label: 'AddedOnRight',
          kind: 'bslRoutine',
          status: 'rightOnly',
        },
      ]);

      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.strictEqual(await readText(leftModulePath), expectedMergedSource);
      assert.strictEqual(await readText(rightModulePath), rightSource);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace previews and executes left-only BSL routine delete from built compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const sharedRoutine = ['Procedure Shared()', '  Value = 1;', 'EndProcedure'].join('\n');
    const leftSource = [
      sharedRoutine,
      '',
      'Procedure RemovedOnLeft()',
      '  Value = 2;',
      'EndProcedure',
    ].join('\n');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, leftSource);
      await writeFile(rightModulePath, sharedRoutine);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const nodeId = 'bsl:routine:Catalog.Products.Object:removedonleft';
      const deletedRoutine = requireNode(result.projection.root, nodeId);

      assert.strictEqual(deletedRoutine.kind, 'bslRoutine');
      assert.strictEqual(deletedRoutine.status, 'leftOnly');
      assert.strictEqual(deletedRoutine.mergeable, true);
      assert.strictEqual(deletedRoutine.mergeState?.state, 'ready');
      assert.deepStrictEqual(result.workspace.listMergeableNodeIds(), [nodeId]);

      const preview = await result.workspace.createPreviewForNodeIds([nodeId]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      assert.strictEqual(preview.preview.operationCount, 1);
      assert.deepStrictEqual(preview.preview.items, [
        {
          nodeId,
          label: 'RemovedOnLeft',
          kind: 'bslRoutine',
          status: 'leftOnly',
          destructive: true,
        },
      ]);

      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.strictEqual(await readText(leftModulePath), `${sharedRoutine}\n`);
      assert.strictEqual(await readText(rightModulePath), sharedRoutine);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('projects right-only BSL module as visible difference', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(
        rightModulePath,
        ['Procedure AddedOnRight()', '  Value = 2;', 'EndProcedure'].join('\n')
      );

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });

      assert.ok(result.projection.stats.different > 0);

      const rightOnlyMessages = collectNodes(
        result.projection.root,
        (node) => node.kind === 'diagnostic' && node.label === 'BSL_MODULE_RIGHT_ONLY'
      );
      assert.strictEqual(rightOnlyMessages.length, 1);
      const rightOnlyMessage = rightOnlyMessages[0]!;
      assert.strictEqual(rightOnlyMessage.status, 'rightOnly');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('does not duplicate matched BSL module diagnostics in projection', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, duplicateRoutineSource());
      await writeFile(rightModulePath, `${duplicateRoutineSource()}\n// right side differs`);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });
      const duplicateDiagnostics = collectNodes(
        result.projection.root,
        (node) => node.kind === 'diagnostic' && node.label === 'BSL_MODULE_DUPLICATE_ROUTINE'
      );

      assert.strictEqual(duplicateDiagnostics.length, 2);
      assert.strictEqual(
        new Set(duplicateDiagnostics.map((node) => node.id)).size,
        duplicateDiagnostics.length
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace preview succeeds for changed routine with automatic logical insert plan', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, logicalBaseRoutine());
      await writeFile(rightModulePath, logicalIncomingRoutine());

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const nodeId = 'bsl:routine:Catalog.Products.Object:run';
      const changedRoutine = requireNode(result.projection.root, nodeId);

      assert.strictEqual(changedRoutine.mergeable, true);
      assert.deepStrictEqual(result.workspace.listMergeableNodeIds(), [nodeId]);

      const previewResult = await result.workspace.createPreviewForNodeIds([nodeId]);

      assert.strictEqual(previewResult.ok, true);
      assert.strictEqual(previewResult.preview.operationCount, 1);
      assert.deepStrictEqual(previewResult.preview.items, [
        {
          nodeId,
          label: 'Run',
          kind: 'bslRoutine',
          status: 'changed',
        },
      ]);
      assert.deepStrictEqual(previewResult.diagnostics, []);
      assert.strictEqual(JSON.stringify(previewResult.preview).includes(leftModulePath), false);
      assert.strictEqual(JSON.stringify(previewResult.preview).includes('expectedOldHash'), false);
      assert.strictEqual(JSON.stringify(previewResult.preview).includes('operations'), false);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace executes built compare with file rootUri and random exclusive backup path', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const deterministicBackupPath = path.join(backupRoot, 'preview-1', 'operation-0.bak');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, logicalBaseRoutine());
      await writeFile(rightModulePath, logicalIncomingRoutine());
      await writeFile(deterministicBackupPath, 'do-not-overwrite');

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const nodeId = 'bsl:routine:Catalog.Products.Object:run';
      const preview = await result.workspace.createPreviewForNodeIds([nodeId]);
      assert.strictEqual(preview.ok, true);
      const approval = result.workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true);

      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.strictEqual(await readText(leftModulePath), logicalIncomingRoutine());
      assert.strictEqual(await readText(deterministicBackupPath), 'do-not-overwrite');
      assert.strictEqual(execution.result.backupPaths.length, 1);
      const backupPath = execution.result.backupPaths[0]!;
      assert.notStrictEqual(backupPath, deterministicBackupPath);
      assert.strictEqual(
        path.dirname(backupPath),
        path.join(await fs.realpath(backupRoot), preview.preview.previewId)
      );
      assert.notStrictEqual(path.basename(backupPath), 'operation-0.bak');
      assert.strictEqual(await readText(backupPath), logicalBaseRoutine());
      assert.strictEqual(
        fileURLToPath(result.session.state.sources[0]!.rootUri),
        path.resolve(leftRoot)
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('single routine execution succeeds when module has another independent changed routine', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, `${logicalBaseRoutine()}\n\n${secondBaseRoutine()}`);
      await writeFile(rightModulePath, `${logicalIncomingRoutine()}\n\n${secondIncomingRoutine()}`);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      assert.deepStrictEqual(result.workspace.listMergeableNodeIds(), [
        'bsl:routine:Catalog.Products.Object:other',
        'bsl:routine:Catalog.Products.Object:run',
      ]);

      const preview = await result.workspace.createPreviewForNodeIds([
        'bsl:routine:Catalog.Products.Object:run',
      ]);
      assert.strictEqual(preview.ok, true);
      result.workspace.approvePreview(preview.preview.previewId);

      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.strictEqual(
        await readText(leftModulePath),
        `${logicalIncomingRoutine()}\n\n${secondBaseRoutine()}`
      );
      assert.strictEqual(
        await readText(rightModulePath),
        `${logicalIncomingRoutine()}\n\n${secondIncomingRoutine()}`
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('manual changed routine is visible but not advertised as executable', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, logicalBaseRoutine());
      await writeFile(rightModulePath, logicalManualRoutine());

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });
      const nodeId = 'bsl:routine:Catalog.Products.Object:run';
      const changedRoutine = requireNode(result.projection.root, nodeId);

      assert.strictEqual(changedRoutine.status, 'changed');
      assert.strictEqual(changedRoutine.mergeable, false);
      assert.deepStrictEqual(result.workspace.listMergeableNodeIds(), []);
      const preview = await result.workspace.createPreviewForNodeIds([nodeId]);
      assert.strictEqual(preview.ok, false);
      assert.strictEqual(preview.diagnostics[0]?.code, 'CONFIG_COMPARE_UNKNOWN_SELECTION');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('projects mergeable XML adapter differences from configuration inventory', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Old goods');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'New goods');
      await writeFile(
        path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'Form.xml'),
        formXml('Old title')
      );
      await writeFile(
        path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'Form.xml'),
        formXml('New title')
      );
      await writeFile(
        path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'Predefined.xml'),
        predefinedXml('Old main')
      );
      await writeFile(
        path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'Predefined.xml'),
        predefinedXml('New main')
      );
      await writeFile(path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.txt'), 'old-logo');
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.txt'), 'new-logo');

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      const synonym = requireNodeByLabel(
        result.projection.root,
        'Synonym',
        'Old goods',
        'New goods'
      );
      const title = requireNodeByLabel(result.projection.root, 'Title', 'Old title', 'New title');
      const presentation = requireNodeByLabel(
        result.projection.root,
        'Presentation',
        'Old main',
        'New main'
      );
      const logo = requireSingleNode(
        result.projection.root,
        (node) => node.kind === 'fileArtifact' && node.label === 'logo.txt'
      );

      assert.strictEqual(synonym.mergeable, true);
      assert.strictEqual(title.mergeable, true);
      assert.strictEqual(presentation.mergeable, true);
      assert.strictEqual(logo.mergeable, true);
      assert.ok(result.workspace.listMergeableNodeIds().includes(synonym.id));
      assert.ok(result.workspace.listMergeableNodeIds().includes(title.id));
      assert.ok(result.workspace.listMergeableNodeIds().includes(presentation.id));
      assert.ok(result.workspace.listMergeableNodeIds().includes(logo.id));

      const preview = await result.workspace.createPreviewForNodeIds([title.id]);
      const filePreview = await result.workspace.createPreviewForNodeIds([logo.id]);

      assert.strictEqual(preview.ok, true);
      assert.strictEqual(preview.preview.operationCount, 1);
      assert.deepStrictEqual(preview.preview.items, [
        {
          nodeId: title.id,
          label: 'Title',
          kind: 'xmlProperty',
          status: 'changed',
        },
      ]);
      assert.strictEqual(filePreview.ok, true);
      assert.strictEqual(filePreview.preview.operationCount, 1);
      assert.deepStrictEqual(filePreview.preview.items, [
        {
          nodeId: logo.id,
          label: 'logo.txt',
          kind: 'fileArtifact',
          status: 'changed',
        },
      ]);

      result.workspace.approvePreview(preview.preview.previewId);
      const xmlExecution = await result.workspace.executeApprovedPreview(preview.preview.previewId);
      assert.strictEqual(xmlExecution.ok, true, JSON.stringify(xmlExecution));
      assert.strictEqual(
        await readText(path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'Form.xml')),
        formXml('New title')
      );

      const refreshedLogo = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'fileArtifact' && node.label === 'logo.txt'
      );
      const refreshedFilePreview = await result.workspace.createPreviewForNodeIds([
        refreshedLogo.id,
      ]);
      assert.strictEqual(refreshedFilePreview.ok, true);
      result.workspace.approvePreview(refreshedFilePreview.preview.previewId);
      const fileExecution = await result.workspace.executeApprovedPreview(
        refreshedFilePreview.preview.previewId
      );
      assert.strictEqual(fileExecution.ok, true, JSON.stringify(fileExecution));
      assert.strictEqual(
        await readText(path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.txt')),
        'new-logo'
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('shows actual XML property and BSL changes beneath the matched metadata owner', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-display-owner-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Old goods');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'New goods');
      await writeFile(
        path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'),
        logicalBaseRoutine()
      );
      await writeFile(
        path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'),
        logicalIncomingRoutine()
      );

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
      });
      workspace = result.workspace;
      const payload = toWebviewPayload(
        result.workspace.payload,
        result.workspace.listMergeableNodeIds(),
        'Сравнение'
      );
      const displayNodes = collectDisplayNodes(payload.root);
      const catalogOwner = displayNodes.find((node) =>
        node.kind === 'metadataOwner' && node.qualifiedNames?.includes('Catalog.Products')
      );

      assert.ok(catalogOwner, 'the real metadata match should become a display owner');
      assert.strictEqual(catalogOwner.status, 'changed', 'descendant edits should aggregate into the owner status');
      assert.ok(
        collectDisplayNodes(catalogOwner).some((node) =>
          node.kind === 'xmlProperty' && node.status === 'changed'
        ),
        'the changed Synonym property should remain beneath the Catalog owner'
      );
      assert.ok(
        collectDisplayNodes(catalogOwner).some((node) =>
          node.kind === 'bslModule' &&
          node.key === 'bsl:module:Catalog.Products.Object' &&
          node.label === 'Модуль объекта'
        ),
        'the actual ObjectModule diff should remain beneath the Catalog owner with a distinct artifact label'
      );
      assert.ok(
        collectDisplayNodes(catalogOwner).some((node) =>
          node.kind === 'metadataXml' && node.label === 'Свойства'
        ),
        'the actual descriptor diff should remain beneath the Catalog owner with a distinct artifact label'
      );
      assert.ok(payload.executableNodeIds.includes('bsl:routine:Catalog.Products.Object:run'));
      assert.ok(!displayNodes.some((node) => node.label === 'Процедуры и функции'));
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('selecting every non-delete merge checkbox unions top-level and nested metadata attributes', async () => {
    for (const strategy of ['right', 'full'] as const) {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-union-${strategy}-`));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      const leftDescriptorPath = catalogDescriptorPath(leftRoot, UNION_CATALOG_NAME);
      const rightDescriptorPath = catalogDescriptorPath(rightRoot, UNION_CATALOG_NAME);
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

      try {
        await writeFile(leftDescriptorPath, unionCatalogDescriptor(true));
        await writeFile(rightDescriptorPath, unionCatalogDescriptor(false));
        const originalTargetXml = await readText(leftDescriptorPath);
        const originalIncomingXml = await readText(rightDescriptorPath);

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-11-22T10:00:00.000Z'),
        });
        workspace = result.workspace;
        if (strategy === 'full') {
          const strategyResult = await workspace.setStrategy('full');
          assert.strictEqual(strategyResult.ok, true, JSON.stringify(strategyResult));
        }

        const availableNodeIds = workspace.listMergeableNodeIds();
        const payload = toWebviewPayload(workspace.payload, availableNodeIds, 'Сравнение') as FutureConfigCompareWebviewPayloadDto;
        const deletionNodeIds = payload.deletionNodeIds ?? [];
        const deletionIdSet = new Set(deletionNodeIds);
        const selectedNodeIds = payload.executableNodeIds.filter((nodeId) => !deletionIdSet.has(nodeId));

        assert.ok(selectedNodeIds.length > 0, `${strategy}: expected incoming attributes to be selectable`);
        let targetOnlyDeletionNodes: CompareTreeNode[] = [];

        if (strategy === 'full') {
          targetOnlyDeletionNodes = collectNodes(
            workspace.payload.root,
            (node) => node.status === 'leftOnly' && node.destructive === true && node.mergeable === true
          );
          assert.strictEqual(targetOnlyDeletionNodes.length, 2, 'both target-only attributes should remain explicit delete candidates');
          assert.ok(
            targetOnlyDeletionNodes.every((node) => availableNodeIds.includes(node.id)),
            'the existing workspace API must keep explicit delete candidates available'
          );
          const explicitDeletePreview = await workspace.createPreviewForNodeIds([targetOnlyDeletionNodes[0]!.id]);
          assert.strictEqual(explicitDeletePreview.ok, true, JSON.stringify(explicitDeletePreview));
          assert.ok(explicitDeletePreview.preview.destructiveCount > 0, 'the explicit delete action should still produce a destructive preview');
        }

        const selection = workspace.selectNodeIds(selectedNodeIds);
        assert.strictEqual(selection.canCreatePreview, true, `${strategy}: all non-delete checkboxes should be executable`);
        const preview = await workspace.createPreviewForNodeIds(selectedNodeIds);
        assert.strictEqual(preview.ok, true, `${strategy}: ${JSON.stringify(preview)}`);
        assert.ok(preview.preview.operationCount > 0);

        const approval = workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
          destructiveConfirmed: true,
        });
        assert.strictEqual(execution.ok, true, `${strategy}: ${JSON.stringify(execution)}`);

        const mergedTargetXml = await readText(leftDescriptorPath);
        assert.notStrictEqual(mergedTargetXml, originalTargetXml, `${strategy}: incoming attribute definitions should change the target descriptor`);
        assert.strictEqual(countXmlUuid(mergedTargetXml, UNION_CATALOG_UUID), 1, `${strategy}: preserve the target catalog UUID exactly once`);
        assert.strictEqual(countXmlName(mergedTargetXml, UNION_CATALOG_NAME), 1, `${strategy}: preserve the target catalog name exactly once`);
        for (const [uuid, name] of UNION_ATTRIBUTE_IDENTITIES) {
          assert.strictEqual(countXmlUuid(mergedTargetXml, uuid), 1, `${strategy}: preserve ${name} UUID exactly once`);
          assert.strictEqual(countXmlName(mergedTargetXml, name), 1, `${strategy}: preserve ${name} name exactly once`);
        }
        assert.strictEqual(countXmlUuid(mergedTargetXml, UNION_TABULAR_SECTION_UUID), 1, `${strategy}: preserve the shared tabular section UUID exactly once`);
        assert.strictEqual(countXmlName(mergedTargetXml, UNION_TABULAR_SECTION_NAME), 1, `${strategy}: preserve the shared tabular section name exactly once`);
        assert.ok(mergedTargetXml.includes('<Synonym>Справка &amp; значение</Synonym>'), `${strategy}: preserve escaped target property text`);
        assert.strictEqual(await readText(rightDescriptorPath), originalIncomingXml, `${strategy}: the incoming source descriptor must stay unchanged`);

        if (strategy === 'full') {
          assert.deepStrictEqual(
            [...deletionNodeIds].sort(),
            targetOnlyDeletionNodes.map((node) => node.id).sort(),
            'the webview should mark both target-only attributes as delete actions for bulk-checkbox filtering'
          );
          assert.ok(
            preview.preview.items.every((item) => !deletionIdSet.has(item.nodeId)),
            'a bulk merge preview must omit every delete action'
          );
          assert.strictEqual(preview.preview.destructiveCount, 0, 'bulk merge should not contain destructive operations');
        }
      } finally {
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    }
  });

  test('deeply analyzes every paired ordinary BSL module, including unchanged pairs', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-paired-bsl-analysis-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedModules: Array<{ side: string; filePath: string; source: string }> = [];

    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      indexedModules.push({ side: input.identity.side, filePath: input.identity.filePath, source: input.source });
      return originalIndexer(input);
    };

    try {
      for (const objectName of ['Identical', 'Changed']) {
        await writeCatalogDescriptor(leftRoot, objectName, `catalog-${objectName}`, objectName);
        await writeCatalogDescriptor(rightRoot, objectName, `catalog-${objectName}`, objectName);
      }

      const identicalSource = [
        'Procedure Shared()',
        '  Value = 1;',
        'EndProcedure',
      ].join('\n');
      const changedLeftSource = [
        'Procedure ChangedValue()',
        '  Value = 1;',
        'EndProcedure',
      ].join('\n');
      const changedRightSource = [
        'Procedure ChangedValue()',
        '  Value = 2;',
        'EndProcedure',
      ].join('\n');
      const moduleSources = [
        { objectName: 'Identical', left: identicalSource, right: identicalSource },
        { objectName: 'Changed', left: changedLeftSource, right: changedRightSource },
      ];
      for (const item of moduleSources) {
        await writeFile(path.join(leftRoot, 'Catalogs', item.objectName, 'Ext', 'ObjectModule.bsl'), item.left);
        await writeFile(path.join(rightRoot, 'Catalogs', item.objectName, 'Ext', 'ObjectModule.bsl'), item.right);
      }

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-11-22T10:05:00.000Z'),
      });
      workspace = result.workspace;

      assert.strictEqual(
        indexedModules.length,
        2,
        'byte-identical paired modules must skip parsing while changed pairs parse both sides',
      );
      const identicalCalls = indexedModules.filter((entry) => entry.filePath.includes(path.join('Catalogs', 'Identical')));
      assert.strictEqual(identicalCalls.length, 0, 'Identical: clean byte-identical pair must skip routine parsing');
      const identicalNode = requireNode(result.projection.root, 'bsl:module:Catalog.Identical.Object');
      assert.strictEqual(identicalNode.status, 'equal');
      assert.strictEqual(identicalNode.children.length, 0, 'byte-identical paired module must not materialize equal routine leaves');
      const changedCalls = indexedModules.filter((entry) => entry.filePath.includes(path.join('Catalogs', 'Changed')));
      assert.strictEqual(changedCalls.length, 2, 'Changed: both paired sides should be parsed');
      assert.deepStrictEqual(new Set(changedCalls.map((entry) => entry.side)), new Set(['left', 'right']));
      assert.ok(changedCalls.every((entry) => entry.source.length > 0), 'Changed: parsed source should be captured');
      assert.ok(changedCalls.some((entry) => entry.source === changedLeftSource));
      assert.ok(changedCalls.some((entry) => entry.source === changedRightSource));
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('deeply compares all canonical standard modules and executes only healthy additions', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-standard-bsl-modules-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedModules: Array<{ moduleId: string; side: string; routineCount: number }> = [];
    const moduleCases = [
      {
        metadataType: 'InformationRegister',
        folder: 'InformationRegisters',
        name: 'Stock',
        fileName: 'RecordSetModule.bsl',
        moduleId: 'InformationRegister.Stock.RecordSet',
      },
      {
        metadataType: 'Constant',
        folder: 'Constants',
        name: 'ExchangeRate',
        fileName: 'ValueManagerModule.bsl',
        moduleId: 'Constant.ExchangeRate.ValueManager',
      },
      {
        metadataType: 'DataProcessor',
        folder: 'DataProcessors',
        name: 'ImportData',
        fileName: 'ObjectModule.bsl',
        moduleId: 'DataProcessor.ImportData.Object',
      },
      {
        metadataType: 'Report',
        folder: 'Reports',
        name: 'Revenue',
        fileName: 'ManagerModule.bsl',
        moduleId: 'Report.Revenue.Manager',
      },
    ] as const;

    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      const entry = originalIndexer(input);
      indexedModules.push({
        moduleId: input.identity.moduleId,
        side: input.identity.side,
        routineCount: entry.routines.length,
      });
      return entry;
    };

    try {
      for (const [index, moduleCase] of moduleCases.entries()) {
        const descriptorPath = (rootPath: string): string =>
          path.join(rootPath, moduleCase.folder, `${moduleCase.name}.xml`);
        const modulePath = (rootPath: string): string =>
          path.join(rootPath, moduleCase.folder, moduleCase.name, 'Ext', moduleCase.fileName);
        const descriptorXml = `<MetaDataObject><${moduleCase.metadataType} uuid="standard-module-${index}"><Properties><Name>${moduleCase.name}</Name></Properties></${moduleCase.metadataType}></MetaDataObject>`;
        const targetSource = [
          'Procedure ManualConflict()',
          '  Value = 1;',
          'EndProcedure',
        ].join('\n');
        const incomingSource = [
          'Procedure ManualConflict()',
          '  Value = 2;',
          'EndProcedure',
          '',
          'Procedure HealthyAddition()',
          '  Value = 3;',
          'EndProcedure',
        ].join('\n');
        await writeFile(descriptorPath(leftRoot), descriptorXml);
        await writeFile(descriptorPath(rightRoot), descriptorXml);
        await writeFile(modulePath(leftRoot), targetSource);
        await writeFile(modulePath(rightRoot), incomingSource);
      }

      const sourceModuleBytes = await Promise.all(moduleCases.map(async (moduleCase) => ({
        moduleId: moduleCase.moduleId,
        bytes: await fs.readFile(path.join(rightRoot, moduleCase.folder, moduleCase.name, 'Ext', moduleCase.fileName)),
      })));
      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-11-24T10:00:00.000Z'),
      });
      workspace = result.workspace;

      assert.strictEqual(indexedModules.length, moduleCases.length * 2,
        'each side of every matched standard module must be deeply parsed exactly once');
      for (const moduleCase of moduleCases) {
        const moduleCalls = indexedModules.filter((entry) => entry.moduleId === moduleCase.moduleId);
        assert.strictEqual(moduleCalls.length, 2, `${moduleCase.moduleId}: both paired sides must be parsed`);
        assert.deepStrictEqual(moduleCalls.map((entry) => entry.side).sort(), ['left', 'right']);
        assert.deepStrictEqual(moduleCalls.map((entry) => entry.routineCount).sort(), [1, 2]);
      }

      const healthyIds: string[] = [];
      for (const moduleCase of moduleCases) {
        const manual = requireNode(result.projection.root, `bsl:routine:${moduleCase.moduleId}:manualconflict`);
        const healthyId = `bsl:routine:${moduleCase.moduleId}:healthyaddition`;
        const healthy = requireNode(result.projection.root, healthyId);
        assert.strictEqual(manual.mergeable, false, `${moduleCase.moduleId}: the changed routine stays manual`);
        assert.strictEqual(manual.mergeState?.state, 'blocked');
        assert.strictEqual(manual.conflict?.blocking, true);
        assert.strictEqual(healthy.mergeable, true, `${moduleCase.moduleId}: the independent addition stays selectable`);
        healthyIds.push(healthyId);
      }

      const preview = await workspace.createPreviewForNodeIds(healthyIds);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      if (!preview.ok) { return; }
      assert.strictEqual(preview.preview.operationCount, moduleCases.length);
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));

      for (const [index, moduleCase] of moduleCases.entries()) {
        const mergedTarget = await readText(path.join(leftRoot, moduleCase.folder, moduleCase.name, 'Ext', moduleCase.fileName));
        assert.match(mergedTarget, /Procedure ManualConflict\(\)[\s\S]*Value = 1;/u);
        assert.doesNotMatch(mergedTarget, /Value = 2;/u);
        assert.match(mergedTarget, /Procedure HealthyAddition\(\)/u);
        assert.deepStrictEqual(
          await fs.readFile(path.join(rightRoot, moduleCase.folder, moduleCase.name, 'Ext', moduleCase.fileName)),
          sourceModuleBytes[index]!.bytes,
          `${moduleCase.moduleId}: incoming source bytes remain unchanged`
        );
      }
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('copies unpaired ordinary BSL as an exact fileArtifact without deep parsing', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-unpaired-bsl-copy-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    const leftModulePath = path.join(leftRoot, 'Catalogs', UNION_CATALOG_NAME, 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', UNION_CATALOG_NAME, 'Ext', 'ObjectModule.bsl');
    const moduleBytes = Buffer.from(['// source', 'Procedure Imported()', '  Value = 42;', 'EndProcedure', ''].join(String.fromCharCode(13, 10)), 'utf8');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedPaths: string[] = [];

    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      indexedPaths.push(input.identity.filePath);
      return originalIndexer(input);
    };

    try {
      await writeCatalogDescriptor(leftRoot, UNION_CATALOG_NAME, UNION_CATALOG_UUID, UNION_CATALOG_NAME);
      await writeCatalogDescriptor(rightRoot, UNION_CATALOG_NAME, UNION_CATALOG_UUID, UNION_CATALOG_NAME);
      await writeFileBytes(rightModulePath, moduleBytes);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-11-22T10:10:00.000Z'),
      });
      workspace = result.workspace;
      assert.deepStrictEqual(indexedPaths, [], 'an unpaired ordinary module should not invoke the BSL routine parser');

      const moduleNode = requireSingleNode(
        workspace.payload.root,
        (node) => node.kind === 'fileArtifact' && node.label === 'ObjectModule.bsl' && node.status === 'rightOnly'
      );
      assert.ok(workspace.listMergeableNodeIds().includes(moduleNode.id));
      const preview = await workspace.createPreviewForNodeIds([moduleNode.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      assert.strictEqual(preview.preview.operationCount, 1);
      assert.strictEqual(preview.preview.items[0]?.kind, 'fileArtifact', 'the unmatched module should use the fileArtifact copy action');
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.deepStrictEqual(await fs.readFile(leftModulePath), moduleBytes, 'the whole BSL file must be copied byte-for-byte');
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  suite('HTTPService and WebService BSL modules', () => {
    test('compares same-named service modules independently and composes paired insertions', async () => {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-service-modules-'));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      const cases = [
        { folder: 'HTTPServices', metadataType: 'HTTPService', moduleId: 'HTTPService.Shared' },
        { folder: 'WebServices', metadataType: 'WebService', moduleId: 'WebService.Shared' },
      ] as const;
      const targetText = logicalBaseRoutine();
      const incomingText = [
        logicalIncomingRoutine(),
        '',
        'Procedure AddedHandler()',
        '  Value = 42;',
        'EndProcedure',
      ].join('\n');
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

      try {
        for (const service of cases) {
          await writeServiceDescriptor(leftRoot, service.folder, service.metadataType, 'Shared', `${service.metadataType.toLowerCase()}-id`);
          await writeServiceDescriptor(rightRoot, service.folder, service.metadataType, 'Shared', `${service.metadataType.toLowerCase()}-id`);
          await writeFile(
            path.join(leftRoot, service.folder, 'Shared', 'Ext', 'Module.bsl'),
            targetText
          );
          await writeFile(
            path.join(rightRoot, service.folder, 'Shared', 'Ext', 'Module.bsl'),
            incomingText
          );
        }

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-12-06T10:00:00.000Z'),
        });
        workspace = result.workspace;

        const selectedIds = cases.flatMap((service) => [
          `bsl:routine:${service.moduleId}:run`,
          `bsl:routine:${service.moduleId}:addedhandler`,
        ]);
        for (const nodeId of selectedIds) {
          const node = requireNode(workspace.payload.root, nodeId);
          assert.strictEqual(node.kind, 'bslRoutine');
          assert.strictEqual(node.mergeable, true, `${nodeId} should remain independently selectable`);
        }

        const preview = await workspace.createPreviewForNodeIds(selectedIds);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        if (!preview.ok) {return;}
        assert.strictEqual(preview.preview.operationCount, cases.length, 'each owner module should produce one composed write');
        const approval = workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
          destructiveConfirmed: true,
        });
        assert.strictEqual(execution.ok, true, JSON.stringify(execution));

        for (const service of cases) {
          const target = await readText(path.join(leftRoot, service.folder, 'Shared', 'Ext', 'Module.bsl'));
          assert.match(target, /Try[\s\S]*C = 1;/u, `${service.moduleId}: logical insertion should be applied`);
          assert.match(target, /Procedure AddedHandler\(\)[\s\S]*Value = 42;/u, `${service.moduleId}: independent routine should be applied`);
          assert.strictEqual(
            await readText(path.join(rightRoot, service.folder, 'Shared', 'Ext', 'Module.bsl')),
            incomingText,
            `${service.moduleId}: incoming source remains unchanged`
          );
        }
      } finally {
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    });

    test('copies a service module under a paired owner byte-for-byte without parsing it', async () => {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-unpaired-service-module-'));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      const leftModulePath = path.join(leftRoot, 'HTTPServices', 'Shared', 'Ext', 'Module.bsl');
      const rightModulePath = path.join(rightRoot, 'HTTPServices', 'Shared', 'Ext', 'Module.bsl');
      const moduleBytes = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(['// exact source bytes', 'Procedure Imported()', '  Value = 42;', 'EndProcedure', ''].join('\r\n'), 'utf8'),
      ]);
      const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
      const indexedPaths: string[] = [];
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
      bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
        indexedPaths.push(input.identity.filePath);
        return originalIndexer(input);
      };

      try {
        await writeServiceDescriptor(leftRoot, 'HTTPServices', 'HTTPService', 'Shared', 'http-shared-id');
        await writeServiceDescriptor(rightRoot, 'HTTPServices', 'HTTPService', 'Shared', 'http-shared-id');
        await writeFileBytes(rightModulePath, moduleBytes);

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-12-06T10:10:00.000Z'),
        });
        workspace = result.workspace;
        assert.deepStrictEqual(indexedPaths, [], 'an unpaired service module should bypass the routine parser');

        const moduleNode = requireSingleNode(
          workspace.payload.root,
          (node) => node.kind === 'fileArtifact' && node.label === 'Module.bsl' && node.status === 'rightOnly'
        );
        const preview = await workspace.createPreviewForNodeIds([moduleNode.id]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        if (!preview.ok) {return;}
        const approval = workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
          destructiveConfirmed: true,
        });
        assert.strictEqual(execution.ok, true, JSON.stringify(execution));
        assert.deepStrictEqual(await fs.readFile(leftModulePath), moduleBytes, 'the copied target must preserve source bytes');
        assert.deepStrictEqual(await fs.readFile(rightModulePath), moduleBytes, 'the incoming source must remain unchanged');
      } finally {
        bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    });
  });

  test('exposes a blocking reason for paired BSL conflicts without blocking a healthy added routine', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-paired-bsl-conflict-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Conflicted', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Conflicted', 'Ext', 'ObjectModule.bsl');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Conflicted', 'conflicted-catalog', 'Conflicted');
      await writeCatalogDescriptor(rightRoot, 'Conflicted', 'conflicted-catalog', 'Conflicted');
      await writeFile(leftModulePath, logicalBaseRoutine());
      await writeFile(rightModulePath, [
        logicalManualRoutine(),
        '',
        'Procedure HealthyAddition()',
        '  Value = 42;',
        'EndProcedure',
      ].join('\n'));

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-11-22T10:15:00.000Z'),
      });
      workspace = result.workspace;

      const runNode = requireNode(workspace.payload.root, 'bsl:routine:Catalog.Conflicted.Object:run');
      const healthyRoutineId = 'bsl:routine:Catalog.Conflicted.Object:healthyaddition';
      const payload = toWebviewPayload(
        workspace.payload,
        workspace.listMergeableNodeIds(),
        'Сравнение'
      ) as FutureConfigCompareWebviewPayloadDto;

      assert.strictEqual(runNode.mergeable, false, 'the same-routine manual edit must not be auto-selected');
      assert.strictEqual(runNode.conflict?.blocking, true, 'the changed routine should expose an explicit blocking conflict');
      assert.ok(runNode.conflict?.message, 'the conflict should explain why automatic merge is blocked');
      assert.strictEqual(runNode.mergeState?.state, 'blocked');
      assert.ok(runNode.mergeState?.reason, 'the canonical node should retain its actionable block reason');
      assert.ok((payload.unresolvedConflictCount ?? 0) > 0, 'the webview payload should surface at least one unresolved routine conflict');
      assert.ok(payload.executableNodeIds.includes(healthyRoutineId), 'an independent right-only routine should stay selectable');
      assert.ok(!payload.executableNodeIds.includes(runNode.id), 'the conflicting routine must stay out of executable checkbox IDs');

      const healthyPreview = await workspace.createPreviewForNodeIds([healthyRoutineId]);
      assert.strictEqual(healthyPreview.ok, true, JSON.stringify(healthyPreview));
      assert.strictEqual(healthyPreview.preview.items[0]?.nodeId, healthyRoutineId);
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('pairs multiple nested Form.xml artifacts by owner-relative path and executes each file once', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-multiple-forms-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const formPaths = ['Forms/Edit', 'Forms/ReadOnly'];

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      for (const relativeFormPath of formPaths) {
        await writeFile(
          path.join(leftRoot, 'Catalogs', 'Products', relativeFormPath, 'Ext', 'Form.xml'),
          formXml(`${relativeFormPath} left`)
        );
        await writeFile(
          path.join(rightRoot, 'Catalogs', 'Products', relativeFormPath, 'Ext', 'Form.xml'),
          formXml(`${relativeFormPath} right`)
        );
      }

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      const formTitles = collectNodes(
        result.projection.root,
        (node) => node.kind === 'xmlProperty' && node.label === 'Title'
      );

      assert.strictEqual(formTitles.length, 2);
      assert.strictEqual(new Set(formTitles.map((node) => node.id)).size, 2);
      assert.deepStrictEqual(
        formTitles.map((node) => path.relative(leftRoot, node.mergeState?.targetFilePath ?? '')).sort(),
        formPaths.map((relativeFormPath) =>
          path.join('Catalogs', 'Products', relativeFormPath, 'Ext', 'Form.xml')
        ).sort()
      );

      const preview = await result.workspace.createPreviewForNodeIds(formTitles.map((node) => node.id));
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      assert.strictEqual(preview.preview.operationCount, 2);
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId);
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      for (const relativeFormPath of formPaths) {
        assert.strictEqual(
          await readText(path.join(leftRoot, 'Catalogs', 'Products', relativeFormPath, 'Ext', 'Form.xml')),
          formXml(`${relativeFormPath} right`)
        );
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('merges scalar descriptor properties across a same-name UUID conflict while preserving target identity', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const targetUuid = '11111111-1111-4111-8111-111111111111';
    const incomingUuid = '22222222-2222-4222-8222-222222222222';

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', targetUuid, 'Old goods');
      await writeCatalogDescriptor(rightRoot, 'Products', incomingUuid, 'New goods');

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const defaultConflict = requireSingleNode(
        result.projection.root,
        (node) =>
          node.kind === 'metadataConflict' &&
          node.label === 'Catalog.Products' &&
          node.conflict?.kind === 'sameNameDifferentUuid'
      );
      const defaultSynonym = requireNodeByLabel(result.projection.root, 'Synonym', 'Old goods', 'New goods');
      assert.strictEqual(defaultConflict.mergeable, false);
      assert.strictEqual(defaultSynonym.mergeable, true, 'a scalar property can merge without changing the target UUID');
      assert.ok(result.workspace.listMergeableNodeIds().includes(defaultSynonym.id));

      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));

      const identityConflict = requireSingleNode(
        result.workspace.payload.root,
        (node) =>
          node.kind === 'metadataConflict' &&
          node.label === 'Catalog.Products' &&
          node.conflict?.kind === 'sameNameDifferentUuid'
      );
      const synonym = requireNodeByLabel(result.workspace.payload.root, 'Synonym', 'Old goods', 'New goods');
      assert.strictEqual(identityConflict.mergeable, false);
      assert.strictEqual(synonym.mergeable, true, 'full strategy may merge scalar properties under the visible identity conflict');
      assert.ok(result.workspace.listMergeableNodeIds().includes(synonym.id));
      const preview = await result.workspace.createPreviewForNodeIds([synonym.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview.diagnostics));
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId);
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      const targetDescriptor = await readText(path.join(leftRoot, 'Catalogs', 'Products', 'Products.xml'));
      assert.match(targetDescriptor, new RegExp(`<Catalog uuid="${targetUuid}">`, 'u'));
      assert.match(targetDescriptor, /<Synonym>New goods<\/Synonym>/u);
      assert.doesNotMatch(targetDescriptor, new RegExp(incomingUuid, 'u'));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('projects merge nodes for representative non-catalog metadata types', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');

    try {
      for (const fixture of representativeMetadataFixtures()) {
        await writeMetadataDescriptor(
          leftRoot,
          fixture.relativePath,
          fixture.metadataType,
          fixture.name,
          fixture.uuid,
          'Old'
        );
        await writeMetadataDescriptor(
          rightRoot,
          fixture.relativePath,
          fixture.metadataType,
          fixture.name,
          fixture.uuid,
          'New'
        );
      }
      await writeFile(
        path.join(leftRoot, 'CommonForms', 'Chooser', 'Ext', 'Form.xml'),
        formXml('Old common form title')
      );
      await writeFile(
        path.join(rightRoot, 'CommonForms', 'Chooser', 'Ext', 'Form.xml'),
        formXml('New common form title')
      );
      await writeFile(
        path.join(leftRoot, 'ChartsOfCharacteristicTypes', 'Properties', 'Ext', 'Predefined.xml'),
        predefinedXml('Old predefined')
      );
      await writeFile(
        path.join(rightRoot, 'ChartsOfCharacteristicTypes', 'Properties', 'Ext', 'Predefined.xml'),
        predefinedXml('New predefined')
      );

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });

      const expectedDescriptorNodes = [
        'Document.Order',
        'Enum.Status',
        'Role.Admin',
        'InformationRegister.Stock.Dimension.Warehouse',
        'Document.Order.TabularSection.Goods',
      ];
      for (const qualifiedName of expectedDescriptorNodes) {
        const synonym = requireNodeByLabel(
          result.projection.root,
          'Synonym',
          `${qualifiedName} Old`,
          `${qualifiedName} New`
        );
        assert.strictEqual(synonym.mergeable, true, qualifiedName);
      }

      const commonFormTitle = requireNodeByLabel(
        result.projection.root,
        'Title',
        'Old common form title',
        'New common form title'
      );
      const predefinedPresentation = requireNodeByLabel(
        result.projection.root,
        'Presentation',
        'Old predefined',
        'New predefined'
      );

      assert.strictEqual(commonFormTitle.mergeable, true);
      assert.strictEqual(predefinedPresentation.mergeable, true);
      assert.ok(result.workspace.listMergeableNodeIds().includes(commonFormTitle.id));
      assert.ok(result.workspace.listMergeableNodeIds().includes(predefinedPresentation.id));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace executes right-only binary artifact copy preserving bytes', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftLogoPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const rightLogoPath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const rightBytes = Buffer.from([0x00, 0xff, 0x41, 0x80, 0x0a]);

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      await writeFileBytes(rightLogoPath, rightBytes);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));
      const logo = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'fileArtifact' && node.label === 'logo.bin'
      );

      const preview = await result.workspace.createPreviewForNodeIds([logo.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.deepStrictEqual(await fs.readFile(leftLogoPath), rightBytes);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace executes left-only binary artifact delete backing up bytes', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftLogoPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const leftBytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0xfe]);

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      await writeFileBytes(leftLogoPath, leftBytes);
      await fs.rm(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin'), {
        force: true,
      });

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));
      const logo = requireSingleNode(
        result.workspace.payload.root,
        (node) => node.kind === 'fileArtifact' && node.label === 'logo.bin'
      );

      const preview = await result.workspace.createPreviewForNodeIds([logo.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      await assert.rejects(fs.stat(leftLogoPath));
      assert.strictEqual(execution.result.backupPaths.length, 1);
      assert.deepStrictEqual(await fs.readFile(execution.result.backupPaths[0]!), leftBytes);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace executes right-only object folder copy with missing-target guard', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftCatalogPath = path.join(leftRoot, 'Catalogs', 'Products');
    const rightLogoPath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const rightBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef]);

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      await writeFile(
        path.join(leftRoot, 'Configuration.xml'),
        configurationXml('Target', '11111111-1111-1111-1111-111111111111', [])
      );
      await writeFileBytes(rightLogoPath, rightBytes);
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      await writeFile(
        path.join(rightRoot, 'Configuration.xml'),
        configurationXml('Source', '22222222-2222-2222-2222-222222222222', ['Products'])
      );

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const products = requireSingleNode(
        result.projection.root,
        (node) =>
          node.kind === 'metadataObject' &&
          node.label === 'Catalog.Products' &&
          node.id.startsWith('fileObject:rightOnly:') &&
          node.status === 'rightOnly'
      );

      const preview = await result.workspace.createPreviewForNodeIds([products.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.deepStrictEqual(
        await fs.readFile(path.join(leftCatalogPath, 'Ext', 'logo.bin')),
        rightBytes
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace copies a flat catalog descriptor and folder sidecars while preserving target registrations', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-flat-object-copy-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const leftDescriptorPath = path.join(leftRoot, 'Catalogs', 'Products.xml');
    const leftSidecarPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const descriptor = [
      '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
      '  <Catalog uuid="33333333-3333-3333-3333-333333333333">',
      '    <Properties><Name>Products</Name></Properties>',
      '    <ChildObjects/>',
      '  </Catalog>',
      '</MetaDataObject>',
    ].join('\n');
    const sidecarBytes = Buffer.from([1, 2, 3]);
    const targetConfiguration = [
      '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
      '  <Configuration uuid="11111111-1111-1111-1111-111111111111">',
      '    <Properties><Name>Target</Name></Properties>',
      '    <ChildObjects><Catalog>Existing</Catalog></ChildObjects>',
      '  </Configuration>',
      '</MetaDataObject>',
    ].join('\n');
    const incomingConfiguration = [
      '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
      '  <Configuration uuid="22222222-2222-2222-2222-222222222222">',
      '    <Properties><Name>Source</Name></Properties>',
      '    <ChildObjects><Catalog>Products</Catalog></ChildObjects>',
      '  </Configuration>',
      '</MetaDataObject>',
    ].join('\n');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await writeFile(leftConfigurationPath, targetConfiguration);
      await writeFile(path.join(rightRoot, 'Configuration.xml'), incomingConfiguration);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products.xml'), descriptor);
      await writeFileBytes(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin'), sidecarBytes);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      workspace = result.workspace;

      const objectId = workspace.listMergeableNodeIds().find(
        (id) => id === 'fileObject:rightOnly:Catalog.Products'
      );
      assert.ok(objectId, 'expected the unmatched catalog object to be selectable');

      const preview = await workspace.createPreviewForNodeIds([objectId]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));

      const descriptorCopied = await fs.readFile(leftDescriptorPath, 'utf-8').then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return false;
          }
          throw error;
        }
      );
      const sidecarCopied = await fs.readFile(leftSidecarPath).then(
        (bytes) => bytes.equals(sidecarBytes),
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return false;
          }
          throw error;
        }
      );
      const updatedConfiguration = await fs.readFile(leftConfigurationPath, 'utf-8');
      const catalogRegistrations = [...updatedConfiguration.matchAll(/<Catalog>([^<]+)<\/Catalog>/gu)]
        .map((match) => match[1])
        .sort();
      assert.deepStrictEqual(
        {
          descriptorCopied,
          sidecarCopied,
          rootRegistrationAdded: catalogRegistrations.includes('Products'),
          existingRegistrationPreserved: catalogRegistrations.includes('Existing'),
        },
        {
          descriptorCopied: true,
          sidecarCopied: true,
          rootRegistrationAdded: true,
          existingRegistrationPreserved: true,
        }
      );
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('copies incoming InformationRegister, DataProcessor and Role roots with descriptor, sidecar and root registration', async () => {
    const metadataCases = [
      { type: 'InformationRegister', folder: 'InformationRegisters', name: 'Stocks' },
      { type: 'DataProcessor', folder: 'DataProcessors', name: 'ImportData' },
      { type: 'Role', folder: 'Roles', name: 'Auditor' },
    ] as const;
    for (const metadataCase of metadataCases) {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-${metadataCase.type}-copy-`));
      const leftRoot = path.join(tempRoot, 'left');
      const rightRoot = path.join(tempRoot, 'right');
      const descriptorRelativePath = path.join(metadataCase.folder, `${metadataCase.name}.xml`);
      const targetDescriptorPath = path.join(leftRoot, descriptorRelativePath);
      const targetSidecarPath = path.join(leftRoot, metadataCase.folder, metadataCase.name, 'Ext', 'payload.bin');
      const expectedSidecar = Buffer.from(`${metadataCase.type} sidecar`);
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
      let runtime: Awaited<ReturnType<typeof createMergeMutationTestRuntime>> | undefined;
      try {
        const configuration = (name: string, includeObject: boolean): string => [
          '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses">',
          '  <Configuration uuid="01234567-89ab-cdef-0123-456789abcdef">',
          `    <Properties><Name>${name}</Name></Properties>`,
          `    <ChildObjects>${includeObject ? `<${metadataCase.type}>${metadataCase.name}</${metadataCase.type}>` : ''}</ChildObjects>`,
          '  </Configuration>',
          '</MetaDataObject>',
        ].join('\n');
        await writeFile(path.join(leftRoot, 'Configuration.xml'), configuration('Target', false));
        await writeFile(path.join(rightRoot, 'Configuration.xml'), configuration('Source', true));
        await writeFile(
          path.join(rightRoot, descriptorRelativePath),
          `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"><${metadataCase.type} uuid="11234567-89ab-cdef-0123-456789abcdef"><Properties><Name>${metadataCase.name}</Name></Properties></${metadataCase.type}></MetaDataObject>`
        );
        await writeFileBytes(path.join(rightRoot, metadataCase.folder, metadataCase.name, 'Ext', 'payload.bin'), expectedSidecar);
        runtime = await createMergeMutationTestRuntime(leftRoot);

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          mutationEngine: runtime.engine,
          configurationId: runtime.configurationId,
        });
        workspace = result.workspace;
        const nodeId = `fileObject:rightOnly:${metadataCase.type}.${metadataCase.name}`;
        assert.ok(workspace.listMergeableNodeIds().includes(nodeId), `${nodeId} should be selectable`);
        const preview = await workspace.createPreviewForNodeIds([nodeId]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        const approval = workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(execution.ok, true, JSON.stringify(execution));

        const registeredConfiguration = await fs.readFile(path.join(leftRoot, 'Configuration.xml'), 'utf8');
        assert.match(registeredConfiguration, new RegExp(`<${metadataCase.type}>${metadataCase.name}</${metadataCase.type}>`, 'u'));
        assert.strictEqual(await fs.readFile(targetDescriptorPath, 'utf8'),
          `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"><${metadataCase.type} uuid="11234567-89ab-cdef-0123-456789abcdef"><Properties><Name>${metadataCase.name}</Name></Properties></${metadataCase.type}></MetaDataObject>`);
        assert.deepStrictEqual(await fs.readFile(targetSidecarPath), expectedSidecar);
      } finally {
        workspace?.dispose();
        await runtime?.coordinator.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    }
  });

  test('refuses flat object copy when only the incoming Configuration.xml exists and leaves target untouched', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-mixed-root-copy-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const leftDescriptorPath = path.join(leftRoot, 'Catalogs', 'Products.xml');
    const leftSidecarPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const sidecarBytes = Buffer.from([4, 5, 6]);
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      await writeFile(path.join(rightRoot, 'Configuration.xml'), configurationXml('Source', '22222222-2222-2222-2222-222222222222', ['Products']));
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products.xml'), flatCatalogDescriptor());
      await writeFileBytes(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin'), sidecarBytes);

      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      workspace = result.workspace;
      const products = collectNodes(
        result.projection.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.Products' && node.status === 'rightOnly'
      );
      assert.ok(products.length > 0, 'incoming-only catalog remains visible in the compare');
      const mergeableIds = new Set(workspace.listMergeableNodeIds());
      assert.ok(products.every((product) => !mergeableIds.has(product.id)));
      const canonicalCopyId = 'fileObject:rightOnly:Catalog.Products';
      assert.ok(!mergeableIds.has(canonicalCopyId));
      const preview = await workspace.createPreviewForNodeIds([canonicalCopyId]);
      assert.strictEqual(preview.ok, false, JSON.stringify(preview));

      assert.deepStrictEqual(
        {
          descriptorPresent: await pathExists(leftDescriptorPath),
          sidecarPresent: await pathExists(leftSidecarPath),
          targetConfigurationPresent: await pathExists(leftConfigurationPath),
        },
        {
          descriptorPresent: false,
          sidecarPresent: false,
          targetConfigurationPresent: false,
        }
      );
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('blocks a loose flat package if a root Configuration.xml appears after approval', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-loose-flat-copy-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const leftDescriptorPath = path.join(leftRoot, 'Catalogs', 'Products.xml');
    const leftSidecarPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const descriptor = flatCatalogDescriptor();
    const sidecarBytes = Buffer.from([7, 8, 9]);
    let mutationRuntime: Awaited<ReturnType<typeof createMergeMutationTestRuntime>> | undefined;
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      mutationRuntime = await createMergeMutationTestRuntime(leftRoot);
      const configurationBeforeCompare = await fs.readFile(leftConfigurationPath);
      await fs.rm(leftConfigurationPath);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products.xml'), descriptor);
      await writeFileBytes(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin'), sidecarBytes);

      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        mutationEngine: mutationRuntime.engine,
        configurationId: mutationRuntime.configurationId,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      workspace = result.workspace;
      const objectId = workspace.listMergeableNodeIds().find(
        (id) => id === 'fileObject:rightOnly:Catalog.Products'
      );
      assert.ok(objectId, 'flat catalog should remain selectable without root Configuration.xml files');

      const preview = await workspace.createPreviewForNodeIds([objectId]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));

      await fs.writeFile(leftConfigurationPath, configurationBeforeCompare);
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId);
      assert.strictEqual(execution.ok, false, JSON.stringify(execution));
      assert.strictEqual(execution.result?.applied.length ?? 0, 0);

      assert.strictEqual(await pathExists(leftDescriptorPath), false);
      assert.strictEqual(await pathExists(leftSidecarPath), false);
      assert.deepStrictEqual(await fs.readFile(leftConfigurationPath), configurationBeforeCompare);
      assert.strictEqual(await pathExists(path.join(rightRoot, 'Configuration.xml')), false);
    } finally {
      workspace?.dispose();
      await mutationRuntime?.coordinator.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('blocks loose flat package preview when source Configuration.xml appears after compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-late-source-root-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const rightConfigurationPath = path.join(rightRoot, 'Configuration.xml');
    const leftDescriptorPath = path.join(leftRoot, 'Catalogs', 'Products.xml');
    const leftSidecarPath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const sidecarBytes = Buffer.from([10, 11, 12]);
    let mutationRuntime: Awaited<ReturnType<typeof createMergeMutationTestRuntime>> | undefined;
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      mutationRuntime = await createMergeMutationTestRuntime(leftRoot);
      await fs.rm(leftConfigurationPath);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products.xml'), flatCatalogDescriptor());
      await writeFileBytes(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin'), sidecarBytes);

      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        mutationEngine: mutationRuntime.engine,
        configurationId: mutationRuntime.configurationId,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      workspace = result.workspace;
      assert.strictEqual(await pathExists(leftConfigurationPath), false);
      assert.strictEqual(await pathExists(rightConfigurationPath), false);
      const objectId = workspace.listMergeableNodeIds().find(
        (id) => id === 'fileObject:rightOnly:Catalog.Products'
      );
      assert.ok(objectId, 'loose package should be selectable while both root files are absent');

      const sourceConfiguration = configurationXml('Source', '22222222-2222-2222-2222-222222222222', ['Products']);
      await writeFile(rightConfigurationPath, sourceConfiguration);
      const preview = await workspace.createPreviewForNodeIds([objectId]);

      assert.strictEqual(preview.ok, false, JSON.stringify(preview));
      assert.strictEqual(await pathExists(leftDescriptorPath), false);
      assert.strictEqual(await pathExists(leftSidecarPath), false);
      assert.strictEqual(await pathExists(leftConfigurationPath), false);
      assert.strictEqual(await fs.readFile(rightConfigurationPath, 'utf-8'), sourceConfiguration);
    } finally {
      workspace?.dispose();
      await mutationRuntime?.coordinator.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('full strategy keeps unmatched object copy selectable without indexing its internals', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const rightLogoPath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'logo.bin');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');

    try {
      await fs.mkdir(leftRoot, { recursive: true });
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      await writeFileBytes(rightLogoPath, Buffer.from([0xde, 0xad, 0xbe, 0xef]));
      await writeFile(rightModulePath, 'Procedure RightOnly()\nEndProcedure');

      const result = await buildConfigurationCompareWithoutMutationRuntime({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));
      const productsNodes = collectNodes(
        result.workspace.payload.root,
        (node) =>
          node.kind === 'metadataObject' &&
          node.label === 'Catalog.Products' &&
          node.status === 'rightOnly'
      );
      const rightOnlyBslDiagnostics = collectNodes(
        result.workspace.payload.root,
        (node) => node.kind === 'diagnostic' && node.label === 'BSL_MODULE_RIGHT_ONLY'
      );

      assert.strictEqual(productsNodes.length, 1);
      assert.strictEqual(productsNodes[0]!.mergeable, true);
      assert.strictEqual(productsNodes[0]!.mergeState?.state, 'ready');
      assert.strictEqual(rightOnlyBslDiagnostics.length, 0);
      assert.ok(result.workspace.listMergeableNodeIds().includes(productsNodes[0]!.id));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('workspace executes left-only object folder delete with directory hash guard', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftCatalogPath = path.join(leftRoot, 'Catalogs', 'Products');
    const leftBytes = Buffer.from([0xca, 0xfe, 0xba, 0xbe]);

    try {
      await writeFileBytes(path.join(leftCatalogPath, 'Ext', 'logo.bin'), leftBytes);
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await fs.mkdir(rightRoot, { recursive: true });

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      const strategy = await result.workspace.setStrategy('full');
      assert.strictEqual(strategy.ok, true, JSON.stringify(strategy));
      const products = requireSingleNode(
        result.workspace.payload.root,
        (node) =>
          node.kind === 'metadataObject' &&
          node.label === 'Catalog.Products' &&
          node.id.startsWith('fileObject:leftOnly:') &&
          node.status === 'leftOnly'
      );

      const preview = await result.workspace.createPreviewForNodeIds([products.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      result.workspace.approvePreview(preview.preview.previewId);
      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
      });

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      await assert.rejects(fs.stat(leftCatalogPath));
      assert.strictEqual(execution.result.backupPaths.length, 1);
      assert.deepStrictEqual(
        await fs.readFile(path.join(execution.result.backupPaths[0]!, 'Ext', 'logo.bin')),
        leftBytes
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('preview new hash is based on current target when unrelated text changed after compare', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backups');
    const leftModulePath = path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const rightModulePath = path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl');
    const currentLeft = `// local header after compare\n${logicalBaseRoutine()}`;

    try {
      await writeCatalog(leftRoot, 'Products', 'catalog-products');
      await writeCatalog(rightRoot, 'Products', 'catalog-products');
      await writeFile(leftModulePath, `// original header\n${logicalBaseRoutine()}`);
      await writeFile(rightModulePath, `// original header\n${logicalIncomingRoutine()}`);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        createdAt: new Date('2026-05-30T10:00:00.000Z'),
      });
      await writeFile(leftModulePath, currentLeft);

      const preview = await result.workspace.createPreviewForNodeIds([
        'bsl:routine:Catalog.Products.Object:run',
      ]);
      assert.strictEqual(preview.ok, true);
      result.workspace.approvePreview(preview.preview.previewId);

      const execution = await result.workspace.executeApprovedPreview(preview.preview.previewId);

      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.strictEqual(
        await readText(leftModulePath),
        `// local header after compare\n${logicalIncomingRoutine()}`
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  suite('BSL routine composer', () => {
    test('public preview rejects an invalid logical section anchor and leaves source modules unchanged', async () => {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-bsl-invalid-anchor-'));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      const leftModulePath = path.join(leftRoot, 'CommonModules', 'Shared', 'Ext', 'Module.bsl');
      const rightModulePath = path.join(rightRoot, 'CommonModules', 'Shared', 'Ext', 'Module.bsl');
      const leftSource = logicalBaseRoutine();
      const rightSource = logicalIncomingRoutine();
      const originalPlanFactory = bslRoutineLogicalMergeRuntime.createBslRoutineLogicalMergePlan;
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
      bslRoutineLogicalMergeRuntime.createBslRoutineLogicalMergePlan = (input) => {
        const plan = originalPlanFactory(input);
        if (plan.status !== 'auto' || plan.operations.length === 0) {return plan;}
        return {
          ...plan,
          operations: plan.operations.map((operation, index) => index === 0
            ? {
              ...operation,
              startAnchor: {
                kind: 'sentinel',
                parentPath: operation.startAnchor.parentPath,
                sectionId: 'routine/missing-section',
                sentinel: 'section-start',
              },
            }
            : operation),
        };
      };

      try {
        const descriptor = '<MetaDataObject><CommonModule uuid="common-shared"><Properties><Name>Shared</Name></Properties></CommonModule></MetaDataObject>';
        await writeFile(path.join(leftRoot, 'CommonModules', 'Shared.xml'), descriptor);
        await writeFile(path.join(rightRoot, 'CommonModules', 'Shared.xml'), descriptor);
        await writeFile(leftModulePath, leftSource);
        await writeFile(rightModulePath, rightSource);
        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
        });
        workspace = result.workspace;
        const nodeId = 'bsl:routine:CommonModule.Shared:run';
        assert.ok(workspace.listMergeableNodeIds().includes(nodeId), 'malformed anchor fixture must reach the public preview guard');
        const preview = await workspace.createPreviewForNodeIds([nodeId]);
        assert.strictEqual(preview.ok, false, JSON.stringify(preview));
        if (!preview.ok) {
          assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.code === 'MERGE_LOGICAL_GUARD_BLOCKED'));
        }
        assert.strictEqual(await readText(leftModulePath), leftSource);
        assert.strictEqual(await readText(rightModulePath), rightSource);
      } finally {
        bslRoutineLogicalMergeRuntime.createBslRoutineLogicalMergePlan = originalPlanFactory;
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    });

    test('rejects mixed routine candidates with collisions, stale snapshots or destructive operations', () => {
      const moduleId = 'CommonModule.Shared';
      const sourceId = 'incoming-source';
      const snapshotId = 'incoming-snapshot';
      const targetPath = path.join(os.tmpdir(), 'logical-routine-composition-policy', 'Module.bsl');
      const targetUri = pathToFileURL(targetPath).toString();
      const targetSource = `${logicalBaseRoutine()}\n\n${secondBaseRoutine()}`;
      const expectedOldHash = hashText(targetSource);
      const logicalCandidate = {
        kind: 'bslLogicalRoutineMerge',
        sourceId,
        snapshotId,
        nodeId: `bsl:routine:${moduleId}:run`,
        targetUri,
        expectedOldHash,
        logicalRoutine: {
          moduleId,
          current: { source: targetSource, routine: {} },
          plan: {
            kind: 'logicalRoutineMergePlan',
            status: 'auto',
            moduleId,
            routine: { normalizedName: 'run', kind: 'procedure', signatureHash: 'sig-run', directivesHash: 'directives-run', exported: false },
            eol: '\n',
            operations: [{ kind: 'insertBlock' }],
            diagnostics: [],
          },
        },
      } as unknown as import('../../../src/compareMerge/merge/mergePreview').MergeCandidate;
      const insertCandidate = (name: string) => ({
        kind: 'bslRoutineInsert',
        sourceId,
        snapshotId,
        nodeId: `bsl:routine:${moduleId}:${name.toLowerCase()}`,
        targetUri,
        expectedOldHash,
        bslRoutine: {
          kind: 'insertRoutine',
          targetPath: targetUri,
          expectedOldHash,
          newHash: 'new-hash',
          routine: { name, normalizedName: name.toLowerCase(), kind: 'procedure', exported: false },
          sourceText: `Procedure ${name}()\nEndProcedure`,
        },
      } as unknown as import('../../../src/compareMerge/merge/mergePreview').MergeCandidate);
      const validInsert = insertCandidate('Added');

      assert.strictEqual(logicalRoutineCompositionBlockReason([logicalCandidate, validInsert], moduleId, sourceId, snapshotId, targetPath), undefined);

      const collision = insertCandidate('Run');
      assert.match(logicalRoutineCompositionBlockReason([logicalCandidate, collision], moduleId, sourceId, snapshotId, targetPath) ?? '', /одну и ту же процедуру/u);

      const staleSnapshot = { ...validInsert, snapshotId: 'different-snapshot' };
      assert.match(logicalRoutineCompositionBlockReason([logicalCandidate, staleSnapshot], moduleId, sourceId, snapshotId, targetPath) ?? '', /разным снимкам источника/u);

      const staleHash = { ...validInsert, expectedOldHash: 'different-target-hash', bslRoutine: { ...validInsert.bslRoutine!, expectedOldHash: 'different-target-hash' } };
      assert.match(logicalRoutineCompositionBlockReason([logicalCandidate, staleHash], moduleId, sourceId, snapshotId, targetPath) ?? '', /разными версиями целевого файла/u);

      const deletion = {
        ...validInsert,
        kind: 'bslRoutineDelete',
        nodeId: `bsl:routine:${moduleId}:delete-me`,
        bslRoutine: { ...validInsert.bslRoutine!, kind: 'deleteRoutine' },
      } as unknown as import('../../../src/compareMerge/merge/mergePreview').MergeCandidate;
      assert.match(logicalRoutineCompositionBlockReason([logicalCandidate, deletion], moduleId, sourceId, snapshotId, targetPath) ?? '', /независимые вставки процедур/u);

      const replacement = { ...validInsert, kind: 'bslRoutineReplace' } as unknown as import('../../../src/compareMerge/merge/mergePreview').MergeCandidate;
      assert.match(logicalRoutineCompositionBlockReason([logicalCandidate, replacement], moduleId, sourceId, snapshotId, targetPath) ?? '', /независимые вставки процедур/u);
    });

    test('composes a logical routine merge and a distinct new routine in Common, Object, and Configuration modules', async () => {
      const moduleCases = [
        { moduleId: 'Catalog.Products.Object', relativePath: path.join('Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'), kind: 'object' },
        { moduleId: 'CommonModule.Shared', relativePath: path.join('CommonModules', 'Shared', 'Ext', 'Module.bsl'), kind: 'common' },
        { moduleId: 'Configuration.ManagedApplicationModule', relativePath: path.join('Ext', 'ManagedApplicationModule.bsl'), kind: 'configuration' },
      ] as const;

      for (const [index, moduleCase] of moduleCases.entries()) {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-bsl-composition-${moduleCase.kind}-`));
        const leftRoot = path.join(tempRoot, 'target');
        const rightRoot = path.join(tempRoot, 'incoming');
        const leftModulePath = path.join(leftRoot, moduleCase.relativePath);
        const rightModulePath = path.join(rightRoot, moduleCase.relativePath);
        const leftSource = `${logicalBaseRoutine()}\n\n${secondBaseRoutine()}`;
        const rightSource = `${logicalIncomingRoutine()}\n\n${secondBaseRoutine()}\n\nProcedure AddedOnRight()\n  Value = 2;\nEndProcedure`;
        const rightModuleBytes = Buffer.from(rightSource, 'utf8');
        const leftModuleBytes = Buffer.from(leftSource, 'utf8');
        let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

        try {
          if (moduleCase.kind === 'object') {
            await writeCatalog(leftRoot, 'Products', 'catalog-products');
            await writeCatalog(rightRoot, 'Products', 'catalog-products');
          } else if (moduleCase.kind === 'common') {
            const commonDescriptor = '<MetaDataObject><CommonModule uuid="common-shared"><Properties><Name>Shared</Name></Properties></CommonModule></MetaDataObject>';
            await writeFile(path.join(leftRoot, 'CommonModules', 'Shared.xml'), commonDescriptor);
            await writeFile(path.join(rightRoot, 'CommonModules', 'Shared.xml'), commonDescriptor);
          } else {
            await writeFile(path.join(leftRoot, 'Configuration.xml'), configurationXml('Target', '11111111-1111-4111-8111-111111111111', []));
            await writeFile(path.join(rightRoot, 'Configuration.xml'), configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []));
          }
          await writeFileBytes(leftModulePath, leftModuleBytes);
          await writeFileBytes(rightModulePath, rightModuleBytes);

          const result = await buildConfigurationCompare({
            leftRootPath: leftRoot,
            rightRootPath: rightRoot,
            backupRootPath: path.join(tempRoot, 'backups'),
            createdAt: new Date(`2026-12-06T15:00:0${index}.000Z`),
          });
          workspace = result.workspace;
          const logicalNodeId = `bsl:routine:${moduleCase.moduleId}:run`;
          const addedNodeId = `bsl:routine:${moduleCase.moduleId}:addedonright`;
          assert.ok(workspace.listMergeableNodeIds().includes(logicalNodeId), `${moduleCase.kind}: logical insertion remains selectable`);
          assert.ok(workspace.listMergeableNodeIds().includes(addedNodeId), `${moduleCase.kind}: independent routine insertion remains selectable`);

          const preview = await workspace.createPreviewForNodeIds([logicalNodeId, addedNodeId]);
          assert.strictEqual(preview.ok, true, `${moduleCase.kind}: all healthy module changes should compose: ${JSON.stringify(preview)}`);
          if (!preview.ok) {continue;}
          assert.strictEqual(preview.preview.operationCount, 1, `${moduleCase.kind}: same-file changes become one write`);
          assert.strictEqual(workspace.approvePreview(preview.preview.previewId).ok, true);
          const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(execution.ok, true, `${moduleCase.kind}: composed write should execute: ${JSON.stringify(execution)}`);

          const merged = await fs.readFile(leftModulePath, 'utf8');
          assert.match(merged, /Procedure Run\(\)/u);
          assert.match(merged, /Try/u);
          assert.match(merged, /Procedure Other\(\)/u, `${moduleCase.kind}: unrelated target routine remains`);
          assert.match(merged, /Procedure AddedOnRight\(\)/u);
          assert.deepStrictEqual(await fs.readFile(rightModulePath), rightModuleBytes, `${moduleCase.kind}: source module remains immutable`);
        } finally {
          workspace?.dispose();
          await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }
      }
    });
  });

  suite('Configuration root modules', () => {
  test('deeply compares exact Configuration root modules across distinct root names and UUIDs', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-root-modules-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const rightConfigurationPath = path.join(rightRoot, 'Configuration.xml');
    const moduleCases = [
      { kind: 'ManagedApplicationModule', fileName: 'ManagedApplicationModule.bsl', adds: true, conflicts: false, equal: false },
      { kind: 'OrdinaryApplicationModule', fileName: 'OrdinaryApplicationModule.bsl', adds: true, conflicts: true, equal: false },
      { kind: 'SessionModule', fileName: 'SessionModule.bsl', adds: false, conflicts: false, equal: true },
      { kind: 'ExternalConnectionModule', fileName: 'ExternalConnectionModule.bsl', adds: true, conflicts: false, equal: false },
    ] as const;
    const sourceBytes = new Map<string, Buffer>();
    const modulePaths = new Map<string, string>();
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexed: Array<{ moduleId: string; metadataType: string; objectName: string; moduleKind: string; side: string }> = [];
    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      const entry = originalIndexer(input);
      indexed.push({
        moduleId: input.identity.moduleId,
        metadataType: input.identity.metadataType,
        objectName: input.identity.objectName,
        moduleKind: input.identity.moduleKind,
        side: input.identity.side,
      });
      return entry;
    };

    try {
      const leftConfiguration = Buffer.from(configurationXml('TargetApplication', '11111111-1111-4111-8111-111111111111', []), 'utf8');
      const rightConfiguration = Buffer.from(configurationXml('IncomingApplication', '22222222-2222-4222-8222-222222222222', []), 'utf8');
      await writeFileBytes(leftConfigurationPath, leftConfiguration);
      await writeFileBytes(rightConfigurationPath, rightConfiguration);

      for (const moduleCase of moduleCases) {
        const leftPath = path.join(leftRoot, 'Ext', moduleCase.fileName);
        const rightPath = path.join(rightRoot, 'Ext', moduleCase.fileName);
        const suffix = moduleCase.kind.toLowerCase();
        const leftSource = moduleCase.equal
          ? '// identical comment-only module\n'
          : moduleCase.conflicts
            ? 'Procedure Stable()\n  Value = 1;\nEndProcedure\n'
            : moduleCase.kind === 'ManagedApplicationModule'
              ? ''
              : '// target comment-only module\n';
        const incomingBase = moduleCase.equal
          ? leftSource
          : moduleCase.conflicts
            ? 'Procedure Stable()\n  Value = 2;\nEndProcedure\n'
            : moduleCase.kind === 'ManagedApplicationModule'
              ? ''
              : leftSource;
        const rightSource = moduleCase.equal
          ? incomingBase
          : `${incomingBase}${moduleCase.adds ? `\nProcedure Added_${suffix}()\n  Value = 2;\nEndProcedure\n` : ''}${moduleCase.kind === 'ManagedApplicationModule' ? `\n${secondIncomingRoutine()}` : ''}`;
        const leftBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(leftSource, 'utf8')]);
        const rightBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(rightSource, 'utf8')]);
        await writeFileBytes(leftPath, leftBytes);
        await writeFileBytes(rightPath, rightBytes);
        sourceBytes.set(moduleCase.kind, rightBytes);
        modulePaths.set(moduleCase.kind, leftPath);
      }

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-05T10:00:00.000Z'),
      });
      workspace = result.workspace;

      assert.strictEqual(indexed.length, 8, 'each paired root module must be parsed once per selected Configuration side');
      for (const moduleCase of moduleCases) {
        const moduleId = `Configuration.${moduleCase.kind}`;
        const pair = indexed.filter((item) => item.moduleId === moduleId);
        assert.strictEqual(pair.length, 2, `${moduleId}: expected one indexed source per side`);
        assert.deepStrictEqual(pair.map((item) => item.side).sort(), ['left', 'right']);
        assert.ok(pair.every((item) => item.metadataType === 'Configuration'));
        assert.strictEqual(pair.find((item) => item.side === 'left')?.objectName, 'TargetApplication');
        assert.strictEqual(pair.find((item) => item.side === 'right')?.objectName, 'IncomingApplication');
        assert.ok(pair.every((item) => item.moduleKind === moduleCase.kind));

        if (moduleCase.adds) {
          const addedId = `bsl:routine:${moduleId}:added_${moduleCase.kind.toLowerCase()}`;
          const added = requireNode(workspace.payload.root, addedId);
          assert.strictEqual(added.mergeable, true, `${moduleId}: root role pairing must not depend on matching names or UUIDs`);
        }
        if (moduleCase.conflicts) {
          const conflict = requireNode(workspace.payload.root, `bsl:routine:${moduleId}:stable`);
          assert.strictEqual(conflict.mergeable, false, `${moduleId}: conflicting changes to the same routine stay manual`);
          assert.strictEqual(conflict.conflict?.blocking, true);
        }
      }

      const selectedId = 'bsl:routine:Configuration.ManagedApplicationModule:added_managedapplicationmodule';
      const secondSelectedId = 'bsl:routine:Configuration.ManagedApplicationModule:other';
      assert.strictEqual(requireNode(workspace.payload.root, secondSelectedId).mergeable, true);
      const preview = await workspace.createPreviewForNodeIds([selectedId, secondSelectedId]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      if (!preview.ok) { return; }
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));

      const mergedBytes = await fs.readFile(modulePaths.get('ManagedApplicationModule')!);
      assert.deepStrictEqual(mergedBytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]), 'merged root BSL retains UTF-8 BOM');
      assert.match(mergedBytes.toString('utf8'), /Procedure Added_managedapplicationmodule\(\)/u);
      assert.match(mergedBytes.toString('utf8'), /Procedure Other\(\)/u);
      assert.deepStrictEqual(await fs.readFile(rightConfigurationPath), rightConfiguration, 'incoming Configuration.xml remains byte-for-byte unchanged');
      assert.deepStrictEqual(await fs.readFile(leftConfigurationPath), leftConfiguration, 'target Configuration.xml remains byte-for-byte unchanged');
      for (const [kind, bytes] of sourceBytes) {
        const sourcePath = path.join(rightRoot, 'Ext', moduleCases.find((item) => item.kind === kind)!.fileName);
        assert.deepStrictEqual(await fs.readFile(sourcePath), bytes, `${kind}: source BSL remains byte-for-byte unchanged`);
      }
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('indexes literal empty paired root modules and inserts BOM-prefixed first-line routines without internal BOMs', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const existingRoutine = secondBaseRoutine();
    const firstAddedRoutine = 'Procedure AddedZeroByte()\n  Value = 1;\nEndProcedure';
    const secondAddedRoutine = 'Procedure AddedSecondZeroByte()\n  Value = 2;\nEndProcedure';
    const existingBody = `// target comment\n${existingRoutine}`;
    const cases = [
      {
        name: 'empty target',
        targetBytes: Buffer.alloc(0),
        sourceBody: `${firstAddedRoutine}\n\n${secondAddedRoutine}`,
        expectedBomCount: undefined,
      },
      {
        name: 'target with BOM',
        targetBytes: Buffer.concat([bom, Buffer.from(existingBody, 'utf8')]),
        sourceBody: `${existingBody}\n\n${firstAddedRoutine}\n\n${secondAddedRoutine}`,
        expectedBomCount: 1,
      },
      {
        name: 'target without BOM',
        targetBytes: Buffer.from(existingBody, 'utf8'),
        sourceBody: `${existingBody}\n\n${firstAddedRoutine}\n\n${secondAddedRoutine}`,
        expectedBomCount: 0,
      },
    ] as const;
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedSides: string[] = [];

    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      indexedSides.push(input.identity.side);
      return originalIndexer(input);
    };

    try {
      for (const [index, testCase] of cases.entries()) {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-root-zero-byte-${index}-`));
        const leftRoot = path.join(tempRoot, 'target');
        const rightRoot = path.join(tempRoot, 'incoming');
        const leftConfiguration = Buffer.from(configurationXml('Target', '11111111-1111-4111-8111-111111111111', []), 'utf8');
        const rightConfiguration = Buffer.from(configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []), 'utf8');
        const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
        const rightConfigurationPath = path.join(rightRoot, 'Configuration.xml');
        const leftModulePath = path.join(leftRoot, 'Ext', 'ManagedApplicationModule.bsl');
        const rightModulePath = path.join(rightRoot, 'Ext', 'ManagedApplicationModule.bsl');
        const sourceBytes = Buffer.concat([bom, Buffer.from(testCase.sourceBody, 'utf8')]);
        let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

        try {
          indexedSides.length = 0;
          await writeFileBytes(leftConfigurationPath, leftConfiguration);
          await writeFileBytes(rightConfigurationPath, rightConfiguration);
          await writeFileBytes(leftModulePath, testCase.targetBytes);
          await writeFileBytes(rightModulePath, sourceBytes);
          const result = await buildConfigurationCompare({
            leftRootPath: leftRoot,
            rightRootPath: rightRoot,
            backupRootPath: path.join(tempRoot, 'backups'),
            createdAt: new Date(`2026-12-05T13:10:0${index}.000Z`),
          });
          const currentWorkspace = result.workspace;
          workspace = currentWorkspace;

          assert.deepStrictEqual(indexedSides.sort(), ['left', 'right'], `${testCase.name}: empty source text still gets indexed as a present paired module`);
          const routineIds = [
            'bsl:routine:Configuration.ManagedApplicationModule:addedzerobyte',
            'bsl:routine:Configuration.ManagedApplicationModule:addedsecondzerobyte',
          ];
          assert.ok(routineIds.every((nodeId) => currentWorkspace.listMergeableNodeIds().includes(nodeId)), testCase.name);
          const preview = await currentWorkspace.createPreviewForNodeIds(routineIds);
          assert.strictEqual(preview.ok, true, `${testCase.name}: ${JSON.stringify(preview)}`);
          if (!preview.ok) {continue;}
          assert.strictEqual(preview.preview.operationCount, 1);
          assert.strictEqual(currentWorkspace.approvePreview(preview.preview.previewId).ok, true);
          const execution = await currentWorkspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(execution.ok, true, `${testCase.name}: ${JSON.stringify(execution)}`);

          const merged = await fs.readFile(leftModulePath, 'utf8');
          assert.match(merged, /Procedure AddedZeroByte\(\)/u);
          assert.match(merged, /Procedure AddedSecondZeroByte\(\)/u);
          const bomOffsets = [...merged.matchAll(/\uFEFF/gu)].map((match) => match.index);
          assert.ok(bomOffsets.every((offset) => offset === 0), `${testCase.name}: BOM is only allowed at the beginning of the file`);
          if (testCase.expectedBomCount !== undefined) {
            assert.strictEqual(bomOffsets.length, testCase.expectedBomCount, `${testCase.name}: preserve target encoding without importing a second BOM`);
          } else {
            assert.ok(bomOffsets.length <= 1, 'a zero-byte target may keep no BOM or one leading BOM');
          }
          assert.deepStrictEqual(await fs.readFile(rightModulePath), sourceBytes, `${testCase.name}: source module remains byte-exact`);
          assert.deepStrictEqual(await fs.readFile(leftConfigurationPath), leftConfiguration);
          assert.deepStrictEqual(await fs.readFile(rightConfigurationPath), rightConfiguration);
        } finally {
          workspace?.dispose();
          await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }
      }
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
    }
  });

  test('releases original ordinary BSL collection containers before XML adapter comparison', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-root-module-release-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    const originalCollect = bslInventoryCollectionRuntime.collectBslInventorySources;
    const collections: Array<{ side: string; sources: Map<string, string>; modules: unknown[] }> = [];
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    bslInventoryCollectionRuntime.collectBslInventorySources = async (input) => {
      const collection = await originalCollect(input);
      const side = input.resolution.files[0]?.identity?.side ?? 'unknown';
      collections.push({ side, sources: collection.sources, modules: collection.index.modules });
      return collection;
    };

    try {
      await writeFile(leftRoot + path.sep + 'Configuration.xml', configurationXml('Target', '11111111-1111-4111-8111-111111111111', []));
      await writeFile(rightRoot + path.sep + 'Configuration.xml', configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []));
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Products');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Products');
      const ordinaryModule = logicalBaseRoutine();
      await writeFile(path.join(leftRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'), ordinaryModule);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products', 'Ext', 'ObjectModule.bsl'), ordinaryModule);
      await writeFile(path.join(leftRoot, 'Ext', 'ManagedApplicationModule.bsl'), ordinaryModule);
      await writeFile(path.join(rightRoot, 'Ext', 'ManagedApplicationModule.bsl'), ordinaryModule);

      const progressAtAdapterPhase: Array<{ side: string; sourceCount: number; moduleCount: number }> = [];
      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-05T11:00:00.000Z'),
        onProgress: (progress) => {
          if (progress.phase === 'comparing' && progressAtAdapterPhase.length === 0) {
            for (const collection of collections) {
              progressAtAdapterPhase.push({
                side: collection.side,
                sourceCount: collection.sources.size,
                moduleCount: collection.modules.length,
              });
            }
          }
        },
      });
      workspace = result.workspace;

      assert.deepStrictEqual(progressAtAdapterPhase.map((entry) => entry.side).sort(), ['left', 'right']);
      assert.ok(progressAtAdapterPhase.every((entry) => entry.sourceCount === 0 && entry.moduleCount === 0),
        'the existing service release point must empty the original BSL collection maps and index arrays');
    } finally {
      bslInventoryCollectionRuntime.collectBslInventorySources = originalCollect;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('copies an unpaired Configuration root module byte-exact without parsing it', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-root-module-copy-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    const leftConfiguration = Buffer.from(configurationXml('Target', '11111111-1111-4111-8111-111111111111', []), 'utf8');
    const rightConfiguration = Buffer.from(configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []), 'utf8');
    const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
    const rightConfigurationPath = path.join(rightRoot, 'Configuration.xml');
    const relativePath = path.join('Ext', 'ExternalConnectionModule.bsl');
    const leftModulePath = path.join(leftRoot, relativePath);
    const rightModulePath = path.join(rightRoot, relativePath);
    const moduleBytes = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0x00, 0x0d, 0x0a, 0x41, 0x42]);
    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedPaths: string[] = [];
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      indexedPaths.push(input.identity.filePath);
      return originalIndexer(input);
    };

    try {
      await writeFileBytes(leftConfigurationPath, leftConfiguration);
      await writeFileBytes(rightConfigurationPath, rightConfiguration);
      await writeFileBytes(rightModulePath, moduleBytes);
      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-05T12:00:00.000Z'),
      });
      workspace = result.workspace;

      assert.deepStrictEqual(indexedPaths, [], 'an unpaired root module must remain a whole-file artifact');
      const node = requireSingleNode(
        workspace.payload.root,
        (candidate) => candidate.kind === 'fileArtifact'
          && candidate.label === 'ExternalConnectionModule.bsl'
          && candidate.status === 'rightOnly'
      );
      assert.ok(workspace.listMergeableNodeIds().includes(node.id));
      await writeFileBytes(rightConfigurationPath, Buffer.concat([rightConfiguration, Buffer.from('\n', 'utf8')]));
      const driftedPreview = await workspace.createPreviewForNodeIds([node.id]);
      assert.strictEqual(driftedPreview.ok, false, 'unpaired root file operations must be guarded by the incoming root descriptor witness');
      if (!driftedPreview.ok) {
        assert.ok(driftedPreview.diagnostics.some((diagnostic) => diagnostic.code === 'CONFIGURATION_ROOT_DESCRIPTOR_DRIFT'));
      }
      await writeFileBytes(rightConfigurationPath, rightConfiguration);
      const preview = await workspace.createPreviewForNodeIds([node.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      if (!preview.ok) {return;}
      assert.strictEqual(preview.preview.items[0]?.kind, 'fileArtifact');
      const approval = workspace.approvePreview(preview.preview.previewId);
      assert.strictEqual(approval.ok, true, JSON.stringify(approval));
      const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(execution.ok, true, JSON.stringify(execution));
      assert.deepStrictEqual(await fs.readFile(leftModulePath), moduleBytes);
      assert.deepStrictEqual(await fs.readFile(rightModulePath), moduleBytes);
      assert.deepStrictEqual(await fs.readFile(leftConfigurationPath), leftConfiguration);
      assert.deepStrictEqual(await fs.readFile(rightConfigurationPath), rightConfiguration);
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('blocks root modules with invalid Configuration descriptors while ordinary metadata still compares', async () => {
    const validTarget = configurationXml('Target', '11111111-1111-4111-8111-111111111111', []);
    const invalidCases = [
      {
        name: 'foreign-root-namespace',
        xml: validTarget.replace('http://v8.1c.ru/8.3/MDClasses', 'urn:foreign'),
      },
      {
        name: 'foreign-name-namespace',
        xml: validTarget
          .replace('version="2.17"', 'version="2.17" xmlns:foreign="urn:foreign"')
          .replace('<Name>Target</Name>', '<foreign:Name>Target</foreign:Name>'),
      },
      {
        name: 'missing-name',
        xml: validTarget.replace('<Properties><Name>Target</Name></Properties>', '<Properties/>'),
      },
      {
        name: 'invalid-uuid',
        xml: validTarget.replace('11111111-1111-4111-8111-111111111111', 'not-a-uuid'),
      },
      {
        name: 'malformed-xml',
        xml: '<MetaDataObject><Configuration uuid="11111111-1111-4111-8111-111111111111"><Properties>',
      },
      {
        name: 'missing-descriptor',
        xml: undefined,
      },
    ] as const;

    for (const invalidCase of invalidCases) {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-root-module-${invalidCase.name}-`));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

      try {
        if (invalidCase.xml !== undefined) {
          await writeFile(path.join(leftRoot, 'Configuration.xml'), invalidCase.xml);
        }
        await writeFile(path.join(rightRoot, 'Configuration.xml'), configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []));
        await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Target');
        await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Incoming');
        await writeFile(path.join(leftRoot, 'Ext', 'ManagedApplicationModule.bsl'), logicalBaseRoutine());
        await writeFile(path.join(rightRoot, 'Ext', 'ManagedApplicationModule.bsl'), logicalIncomingRoutine());

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-12-05T13:00:00.000Z'),
        });
        workspace = result.workspace;
        const diagnostic = result.session.state.messages.find((message) => message.code === 'CONFIGURATION_ROOT_OWNER_INVALID');
        assert.ok(diagnostic, `${invalidCase.name}: root ownership proof should be rejected`);
        assert.strictEqual(diagnostic!.blocking, false, `${invalidCase.name}: ordinary compare should remain nonblocking`);
        assert.strictEqual(
          collectNodes(workspace.payload.root, (node) => node.id.startsWith('bsl:routine:Configuration.')).length,
          0,
          `${invalidCase.name}: invalid root proof cannot admit root BSL modules`
        );
        const synonym = requireNodeByLabel(workspace.payload.root, 'Synonym', 'Target', 'Incoming');
        assert.strictEqual(synonym.mergeable, true, `${invalidCase.name}: changed Catalog property remains mergeable`);
        assert.ok(workspace.listMergeableNodeIds().includes(synonym.id), `${invalidCase.name}: Catalog property remains a normal candidate`);
        if (invalidCase.name === 'foreign-root-namespace') {
          const preview = await workspace.createPreviewForNodeIds([synonym.id]);
          assert.strictEqual(preview.ok, true, `${invalidCase.name}: root proof warning must not block ordinary Catalog preview`);
          if (preview.ok) {
            assert.strictEqual(workspace.approvePreview(preview.preview.previewId).ok, true);
            assert.strictEqual((await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true })).ok, true);
          }
        }
      } finally {
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    }
  });

  test('rejects a CFE descriptor as a Configuration root module owner proof', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-root-module-cfe-proof-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');

    try {
      const leftCfeConfiguration = configurationXml('TargetExtension', '11111111-1111-4111-8111-111111111111', [])
        .replace('<Properties>', '<Properties><ConfigurationExtensionPurpose>Patch</ConfigurationExtensionPurpose>');
      await writeFile(path.join(leftRoot, 'Configuration.xml'), leftCfeConfiguration);
      await writeFile(path.join(rightRoot, 'Configuration.xml'), configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []));
      await writeFile(path.join(leftRoot, 'Ext', 'ManagedApplicationModule.bsl'), logicalBaseRoutine());

      const rootConfiguration = await captureLinkedRootConfiguration(leftRoot, rightRoot);
      const context = await captureConfigurationRootModules({ leftRootPath: leftRoot, rightRootPath: rightRoot, rootConfiguration });

      assert.strictEqual(context.state, 'blocked');
      assert.ok(context.diagnostics.some((diagnostic) => diagnostic.code === 'CONFIGURATION_ROOT_OWNER_INVALID'));
      assert.deepStrictEqual(context.leftModules, []);
      assert.deepStrictEqual(context.rightModules, []);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('keeps ordinary comparisons quiet when Configuration.xml and exact root module files are absent', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-root-modules-absent-'));
    const leftRoot = path.join(tempRoot, 'target');
    const rightRoot = path.join(tempRoot, 'incoming');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await writeCatalogDescriptor(leftRoot, 'Products', 'catalog-products', 'Target');
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Incoming');
      await writeFile(path.join(leftRoot, 'Ext', 'UnregisteredRootModule.bsl'), logicalBaseRoutine());
      await writeFile(path.join(rightRoot, 'Ext', 'Nested', 'ManagedApplicationModule.bsl'), logicalIncomingRoutine());
      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-05T13:30:00.000Z'),
      });
      workspace = result.workspace;

      assert.strictEqual(result.session.state.messages.some((message) => message.code.startsWith('CONFIGURATION_ROOT_')), false);
      assert.strictEqual(collectNodes(workspace.payload.root, (node) => node.id.startsWith('bsl:routine:Configuration.')).length, 0);
      const synonym = requireNodeByLabel(workspace.payload.root, 'Synonym', 'Target', 'Incoming');
      assert.strictEqual(synonym.mergeable, true, 'ordinary Catalog property comparison remains active without root files');
      const preview = await workspace.createPreviewForNodeIds([synonym.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      if (preview.ok) {
        assert.strictEqual(workspace.approvePreview(preview.preview.previewId).ok, true);
        assert.strictEqual((await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true })).ok, true);
      }
      assert.match(await readText(path.join(leftRoot, 'Catalogs', 'Products', 'Products.xml')), /<Synonym>Incoming<\/Synonym>/u);
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('keeps a completely missing target root quiet when no exact Configuration root module exists', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-missing-target-root-'));
    const leftRoot = path.join(tempRoot, 'missing-target');
    const rightRoot = path.join(tempRoot, 'incoming');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    try {
      await writeCatalogDescriptor(rightRoot, 'Products', 'catalog-products', 'Incoming');
      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-05T13:40:00.000Z'),
      });
      workspace = result.workspace;

      assert.strictEqual(await pathExists(leftRoot), false, 'the target root must remain absent throughout compare');
      assert.strictEqual(result.session.state.messages.some((message) => message.code.startsWith('CONFIGURATION_ROOT_')), false);
      const rightOnly = requireSingleNode(
        workspace.payload.root,
        (node) => node.kind === 'metadataObject' && node.label === 'Catalog.Products' && node.status === 'rightOnly'
      );
      assert.strictEqual(rightOnly.mergeable, true);
      assert.ok(workspace.listMergeableNodeIds().includes(rightOnly.id));
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('fails closed on root Ext junctions and exact root module file links', async function (this: Mocha.Context) {
    for (const linkCase of ['inside-junction', 'outside-junction', 'exact-file-link'] as const) {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-root-link-${linkCase}-`));
      const leftRoot = path.join(tempRoot, 'target');
      const rightRoot = path.join(tempRoot, 'incoming');
      const linkedPath = path.join(rightRoot, 'Ext');
      let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

      try {
        await writeFile(path.join(leftRoot, 'Configuration.xml'), configurationXml('Target', '11111111-1111-4111-8111-111111111111', []));
        await writeFile(path.join(rightRoot, 'Configuration.xml'), configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []));
        if (linkCase === 'exact-file-link') {
          const otherFile = path.join(rightRoot, 'OtherModule.bsl');
          await writeFile(otherFile, logicalIncomingRoutine());
          await fs.mkdir(linkedPath, { recursive: true });
          await fs.symlink(otherFile, path.join(linkedPath, 'ManagedApplicationModule.bsl'), 'file');
        } else {
          const targetDirectory = linkCase === 'inside-junction'
            ? path.join(rightRoot, 'ExtStorage')
            : path.join(tempRoot, 'outside-Ext');
          await writeFile(path.join(targetDirectory, 'ManagedApplicationModule.bsl'), logicalIncomingRoutine());
          await fs.symlink(targetDirectory, linkedPath, 'junction');
        }

        const result = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: path.join(tempRoot, 'backups'),
          createdAt: new Date('2026-12-05T13:45:00.000Z'),
        });
        workspace = result.workspace;
        assert.ok(result.session.state.messages.some((message) => message.code === 'CONFIGURATION_ROOT_MODULE_PATH_INVALID'));
        assert.strictEqual(
          collectNodes(workspace.payload.root, (node) => node.id.startsWith('bsl:routine:Configuration.')).length,
          0,
          `${linkCase}: root BSL bytes behind a link must not be parsed or projected`
        );
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'ENOTSUP' || code === 'UNKNOWN') {
          this.skip();
          return;
        }
        throw error;
      } finally {
        workspace?.dispose();
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    }
  });

  test('guards both root Configuration descriptors at preview and execute for root BSL candidates', async () => {
    for (const side of ['left', 'right'] as const) {
      for (const stage of ['before-preview', 'after-preview'] as const) {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `configuration-compare-root-descriptor-${side}-${stage}-`));
        const leftRoot = path.join(tempRoot, 'target');
        const rightRoot = path.join(tempRoot, 'incoming');
        const leftConfigurationPath = path.join(leftRoot, 'Configuration.xml');
        const rightConfigurationPath = path.join(rightRoot, 'Configuration.xml');
        const leftConfiguration = Buffer.from(configurationXml('Target', '11111111-1111-4111-8111-111111111111', []), 'utf8');
        const rightConfiguration = Buffer.from(configurationXml('Incoming', '22222222-2222-4222-8222-222222222222', []), 'utf8');
        const leftModulePath = path.join(leftRoot, 'Ext', 'ManagedApplicationModule.bsl');
        const rightModulePath = path.join(rightRoot, 'Ext', 'ManagedApplicationModule.bsl');
        const leftModule = Buffer.from(`\uFEFF${logicalBaseRoutine()}\n\n${secondBaseRoutine()}`, 'utf8');
        const rightModule = Buffer.from(`\uFEFF${logicalIncomingRoutine()}\n\n${secondBaseRoutine()}\n\nProcedure AddedDuringDrift()\n  Value = 1;\nEndProcedure\n`, 'utf8');
        let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

        try {
          await writeFileBytes(leftConfigurationPath, leftConfiguration);
          await writeFileBytes(rightConfigurationPath, rightConfiguration);
          await writeFileBytes(leftModulePath, leftModule);
          await writeFileBytes(rightModulePath, rightModule);
          const result = await buildConfigurationCompare({
            leftRootPath: leftRoot,
            rightRootPath: rightRoot,
            backupRootPath: path.join(tempRoot, 'backups'),
            createdAt: new Date('2026-12-05T14:00:00.000Z'),
          });
          workspace = result.workspace;
          const nodeId = 'bsl:routine:Configuration.ManagedApplicationModule:run';
          const addedNodeId = 'bsl:routine:Configuration.ManagedApplicationModule:addedduringdrift';
          if (stage === 'before-preview') {
            const descriptorPath = side === 'left' ? leftConfigurationPath : rightConfigurationPath;
            const originalDescriptor = side === 'left' ? leftConfiguration : rightConfiguration;
            await writeFileBytes(descriptorPath, Buffer.concat([originalDescriptor, Buffer.from('\n', 'utf8')]));
            const preview = await workspace.createPreviewForNodeIds([nodeId, addedNodeId]);
            assert.strictEqual(preview.ok, false, `${side} root descriptor drift must reject preview`);
            if (!preview.ok) {
              assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.code === 'CONFIGURATION_ROOT_DESCRIPTOR_DRIFT'));
            }
          } else {
            const preview = await workspace.createPreviewForNodeIds([nodeId, addedNodeId]);
            assert.strictEqual(preview.ok, true, JSON.stringify(preview));
            if (!preview.ok) {continue;}
            const approval = workspace.approvePreview(preview.preview.previewId);
            assert.strictEqual(approval.ok, true, JSON.stringify(approval));
            const descriptorPath = side === 'left' ? leftConfigurationPath : rightConfigurationPath;
            const originalDescriptor = side === 'left' ? leftConfiguration : rightConfiguration;
            await writeFileBytes(descriptorPath, Buffer.concat([originalDescriptor, Buffer.from('\n', 'utf8')]));
            const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
            assert.strictEqual(execution.ok, false, `${side} root descriptor witness must reject execution`);
          }
          assert.deepStrictEqual(await fs.readFile(leftModulePath), leftModule, `${side}/${stage}: rejected mutation leaves target root module unchanged`);
          assert.deepStrictEqual(await fs.readFile(rightModulePath), rightModule, `${side}/${stage}: source root module remains unchanged`);
        } finally {
          workspace?.dispose();
          await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }
      }
    }
  });

  test('streams paired BSL modules in batches without retaining paired sources in collectBslInventorySources', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-bsl-stream-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const originalCollect = bslInventoryCollectionRuntime.collectBslInventorySources;
    const retainedBySide = new Map<string, string[]>();
    const analysisBySide = new Map<string, string[]>();
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;

    const originalIndexer = bslModuleIndexerRuntime.indexBslModuleSource;
    const indexedPaths: string[] = [];
    bslModuleIndexerRuntime.indexBslModuleSource = (input) => {
      indexedPaths.push(input.identity.filePath);
      return originalIndexer(input);
    };
    bslInventoryCollectionRuntime.collectBslInventorySources = async (input) => {
      const side = input.resolution.files[0]?.identity?.side ?? 'unknown';
      retainedBySide.set(side, [...input.retainedPaths]);
      analysisBySide.set(side, [...(input.analysisPaths ?? [])]);
      return originalCollect(input);
    };

    try {
      await writeCatalog(leftRoot, 'Same', 'catalog-same');
      await writeCatalog(rightRoot, 'Same', 'catalog-same');
      await writeCatalog(leftRoot, 'Changed', 'catalog-changed');
      await writeCatalog(rightRoot, 'Changed', 'catalog-changed');
      await writeCatalog(leftRoot, 'Dup', 'catalog-dup');
      await writeCatalog(rightRoot, 'Dup', 'catalog-dup');

      const sameSource = logicalBaseRoutine();
      await writeFile(path.join(leftRoot, 'Catalogs', 'Same', 'Ext', 'ObjectModule.bsl'), sameSource);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Same', 'Ext', 'ObjectModule.bsl'), sameSource);

      await writeFile(path.join(leftRoot, 'Catalogs', 'Changed', 'Ext', 'ObjectModule.bsl'), logicalBaseRoutine());
      await writeFile(path.join(rightRoot, 'Catalogs', 'Changed', 'Ext', 'ObjectModule.bsl'), logicalIncomingRoutine());

      const dupSource = duplicateRoutineSource();
      await writeFile(path.join(leftRoot, 'Catalogs', 'Dup', 'Ext', 'ObjectModule.bsl'), dupSource);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Dup', 'Ext', 'ObjectModule.bsl'), `${dupSource}\n// right side differs`);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-20T12:00:00.000Z'),
      });
      workspace = result.workspace;

      assert.deepStrictEqual(retainedBySide.get('left'), [], 'left paired BSL modules must not be retained during Pass 1');
      assert.deepStrictEqual(analysisBySide.get('left'), [], 'left paired BSL modules must not be parsed during Pass 1');
      assert.deepStrictEqual(retainedBySide.get('right'), [], 'right paired BSL modules must not be retained during Pass 1');
      assert.deepStrictEqual(analysisBySide.get('right'), [], 'right paired BSL modules must not be parsed during Pass 1');
      assert.ok(
        !indexedPaths.some((filePath) => filePath.includes(path.join('Catalogs', 'Same'))),
        'byte-identical paired module Same must not be parsed',
      );
      assert.ok(indexedPaths.some((filePath) => filePath.includes(path.join('Catalogs', 'Changed'))));
      assert.ok(indexedPaths.some((filePath) => filePath.includes(path.join('Catalogs', 'Dup'))));

      assert.ok(workspace.listMergeableNodeIds().includes('bsl:routine:Catalog.Changed.Object:run'));
      const duplicateDiagnostics = collectNodes(
        result.projection.root,
        (node) => node.kind === 'diagnostic' && node.label === 'BSL_MODULE_DUPLICATE_ROUTINE',
      );
      assert.strictEqual(duplicateDiagnostics.length, 2, 'differing paired modules with parse/duplicate diagnostics must emit both sides');
      const bslComparisonNodeIds = workspace.listBslModuleComparisonNodeIds();
      assert.ok(bslComparisonNodeIds.includes('bsl:module:Catalog.Changed.Object'));
      assert.ok(bslComparisonNodeIds.includes('bsl:module:Catalog.Dup.Object'));
      const changedComparison = await workspace.resolveBslModuleComparison('bsl:module:Catalog.Changed.Object');
      assert.strictEqual(changedComparison.ok, true);
      const sameComparison = await workspace.resolveBslModuleComparison('bsl:module:Catalog.Same.Object');
      if (bslComparisonNodeIds.includes('bsl:module:Catalog.Same.Object')) {
        assert.strictEqual(sameComparison.ok, true);
      }
    } finally {
      bslModuleIndexerRuntime.indexBslModuleSource = originalIndexer;
      bslInventoryCollectionRuntime.collectBslInventorySources = originalCollect;
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('resolves existing handler in a byte-identical FormModule when Form.xml adds an Event', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'configuration-compare-identical-form-module-event-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
    try {
      const formUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const catUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const configXml = configurationXml('TestCfg', '11111111-1111-4111-8111-111111111111', []);
      const catalogXml = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="${catUuid}"><Properties><Name>Products</Name></Properties><ChildObjects><Form>Main</Form></ChildObjects></Catalog></MetaDataObject>`;
      const formDescriptorXml = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Main</Name><FormType>Managed</FormType></Properties></Form></MetaDataObject>`;
      const leftFormXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><ChildItems><InputField name="Field" id="1"/></ChildItems></Form>';
      const rightFormXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><ChildItems><InputField name="Field" id="1"><Events><Event name="OnChange">FieldOnChange</Event></Events></InputField></ChildItems></Form>';
      const identicalModule = '&AtClient\nProcedure FieldOnChange(Item)\n  Value = 1;\nEndProcedure\n';

      for (const root of [leftRoot, rightRoot]) {
        await writeFile(path.join(root, 'Configuration.xml'), configXml);
        await writeFile(path.join(root, 'Catalogs', 'Products.xml'), catalogXml);
        await writeFile(path.join(root, 'Catalogs', 'Products', 'Forms', 'Main.xml'), formDescriptorXml);
        await writeFile(path.join(root, 'Catalogs', 'Products', 'Forms', 'Main', 'Ext', 'Form', 'Module.bsl'), identicalModule);
      }
      await writeFile(path.join(leftRoot, 'Catalogs', 'Products', 'Forms', 'Main', 'Ext', 'Form.xml'), leftFormXml);
      await writeFile(path.join(rightRoot, 'Catalogs', 'Products', 'Forms', 'Main', 'Ext', 'Form.xml'), rightFormXml);

      const result = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: path.join(tempRoot, 'backups'),
        createdAt: new Date('2026-12-20T12:05:00.000Z'),
      });
      workspace = result.workspace;
      const eventNode = collectNodes(
        result.projection.root,
        (node) => Boolean(node.mergeable) && /OnChange|FieldOnChange/iu.test(`${node.label} ${node.rightValue ?? ''} ${node.payloadRef ?? ''}`),
      )[0];
      assert.ok(eventNode, 'Event change referencing an existing handler in byte-identical FormModule must be mergeable');
      const preview = await workspace.createPreviewForNodeIds([eventNode.id]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview));
      const formModuleNode = requireNode(result.projection.root, 'bsl:module:Catalog.Products.Form.Main.FormModule');
      assert.strictEqual(formModuleNode.status, 'equal');
      assert.strictEqual(formModuleNode.children.length, 0);
    } finally {
      workspace?.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
  });
});

async function buildConfigurationCompare(input: ConfigurationCompareInput) {
  if (input.cancellation?.isCancellationRequested || input.mutationEngine) {
    return buildConfigurationCompareWithoutMutationRuntime(input);
  }

  try {
    await fs.realpath(input.leftRootPath);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return buildConfigurationCompareWithoutMutationRuntime(input);
    }
    throw error;
  }

  const runtime = await createMergeMutationTestRuntime(input.leftRootPath);
  mutationCoordinators.push(runtime.coordinator);
  return buildConfigurationCompareWithoutMutationRuntime({
    ...input,
    mutationEngine: runtime.engine,
    configurationId: input.configurationId ?? runtime.configurationId,
  });
}

const UNION_CATALOG_NAME = 'Спр1';
const UNION_CATALOG_UUID = '11111111-1111-4111-8111-111111111111';
const UNION_TABULAR_SECTION_NAME = 'Строки';
const UNION_TABULAR_SECTION_UUID = '22222222-2222-4222-8222-222222222222';
const UNION_ATTRIBUTE_IDENTITIES = [
  ['33333333-3333-4333-8333-333333333333', 'Рекв1'],
  ['44444444-4444-4444-8444-444444444444', 'Рекв2'],
  ['55555555-5555-4555-8555-555555555555', 'РеквСтроки1'],
  ['66666666-6666-4666-8666-666666666666', 'РеквСтроки2'],
] as const;

function catalogDescriptorPath(root: string, name: string): string {
  return path.join(root, 'Catalogs', name, `${name}.xml`);
}

function unionCatalogDescriptor(isTarget: boolean): string {
  const targetAttribute = metadataAttributeXml(
    UNION_ATTRIBUTE_IDENTITIES[0][0],
    UNION_ATTRIBUTE_IDENTITIES[0][1]
  );
  const incomingAttribute = metadataAttributeXml(
    UNION_ATTRIBUTE_IDENTITIES[1][0],
    UNION_ATTRIBUTE_IDENTITIES[1][1]
  );
  const nestedTargetAttribute = metadataAttributeXml(
    UNION_ATTRIBUTE_IDENTITIES[2][0],
    UNION_ATTRIBUTE_IDENTITIES[2][1]
  );
  const nestedIncomingAttribute = metadataAttributeXml(
    UNION_ATTRIBUTE_IDENTITIES[3][0],
    UNION_ATTRIBUTE_IDENTITIES[3][1]
  );
  const topAttributeXml = isTarget ? targetAttribute : incomingAttribute;
  const nestedAttributeXml = isTarget ? nestedTargetAttribute : nestedIncomingAttribute;

  return [
    '<MetaDataObject>',
    `  <Catalog uuid="${UNION_CATALOG_UUID}">`,
    '    <Properties>',
    `      <Name>${UNION_CATALOG_NAME}</Name>`,
    '      <Synonym>Справка &amp; значение</Synonym>',
    '    </Properties>',
    '    <ChildObjects>',
    `      ${topAttributeXml}`,
    `      <TabularSection uuid="${UNION_TABULAR_SECTION_UUID}">`,
    '        <Properties>',
    `          <Name>${UNION_TABULAR_SECTION_NAME}</Name>`,
    '        </Properties>',
    '        <ChildObjects>',
    `          ${nestedAttributeXml}`,
    '        </ChildObjects>',
    '      </TabularSection>',
    '    </ChildObjects>',
    '  </Catalog>',
    '</MetaDataObject>',
  ].join('\n');
}

function metadataAttributeXml(uuid: string, name: string): string {
  return `<Attribute uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Attribute>`;
}

function countXmlUuid(xml: string, uuid: string): number {
  return xml.split(`uuid="${uuid}"`).length - 1;
}

function countXmlName(xml: string, name: string): number {
  return xml.split(`<Name>${name}</Name>`).length - 1;
}

function configurationXml(name: string, uuid: string, catalogNames: readonly string[]): string {
  return [
    '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
    `  <Configuration uuid="${uuid}">`,
    `    <Properties><Name>${name}</Name></Properties>`,
    `    <ChildObjects>${catalogNames.map((catalog) => `<Catalog>${catalog}</Catalog>`).join('')}</ChildObjects>`,
    '  </Configuration>',
    '</MetaDataObject>',
  ].join('\n');
}

function flatCatalogDescriptor(): string {
  return [
    '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
    '  <Catalog uuid="33333333-3333-3333-3333-333333333333">',
    '    <Properties><Name>Products</Name></Properties>',
    '    <ChildObjects/>',
    '  </Catalog>',
    '</MetaDataObject>',
  ].join('\n');
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function writeCatalog(root: string, name: string, uuid: string): Promise<void> {
  await writeFile(
    path.join(root, 'Catalogs', `${name}.xml`),
    `<MetaDataObject><Catalog uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Catalog></MetaDataObject>`
  );
}

async function writeCatalogDescriptor(
  root: string,
  name: string,
  uuid: string,
  synonym: string
): Promise<void> {
  await writeFile(
    path.join(root, 'Catalogs', name, `${name}.xml`),
    [
      '<MetaDataObject>',
      `  <Catalog uuid="${uuid}">`,
      '    <Properties>',
      `      <Name>${name}</Name>`,
      `      <Synonym>${synonym}</Synonym>`,
      '    </Properties>',
      '  </Catalog>',
      '</MetaDataObject>',
    ].join('\n')
  );
}

async function writeMetadataDescriptor(
  root: string,
  relativePath: string,
  metadataType: string,
  name: string,
  uuid: string,
  synonymSuffix: string
): Promise<void> {
  const qualifiedName = qualifiedNameForFixture(relativePath);
  await writeFile(
    path.join(root, relativePath),
    [
      '<MetaDataObject>',
      `  <${metadataType} uuid="${uuid}">`,
      '    <Properties>',
      `      <Name>${name}</Name>`,
      `      <Synonym>${qualifiedName} ${synonymSuffix}</Synonym>`,
      '    </Properties>',
      `  </${metadataType}>`,
      '</MetaDataObject>',
    ].join('\n')
  );
}

async function writeServiceDescriptor(
  root: string,
  folder: string,
  metadataType: string,
  name: string,
  uuid: string
): Promise<void> {
  await writeFile(
    path.join(root, folder, name, `${name}.xml`),
    [
      '<MetaDataObject>',
      `  <${metadataType} uuid="${uuid}">`,
      '    <Properties>',
      `      <Name>${name}</Name>`,
      `      <Synonym>${name}</Synonym>`,
      '    </Properties>',
      `  </${metadataType}>`,
      '</MetaDataObject>',
    ].join('\n')
  );
}

function representativeMetadataFixtures(): Array<{
  relativePath: string;
  metadataType: string;
  name: string;
  uuid: string;
}> {
  return [
    {
      relativePath: path.join('Documents', 'Order', 'Order.xml'),
      metadataType: 'Document',
      name: 'Order',
      uuid: 'document-order',
    },
    {
      relativePath: path.join('Enums', 'Status', 'Status.xml'),
      metadataType: 'Enum',
      name: 'Status',
      uuid: 'enum-status',
    },
    {
      relativePath: path.join('Roles', 'Admin', 'Admin.xml'),
      metadataType: 'Role',
      name: 'Admin',
      uuid: 'role-admin',
    },
    {
      relativePath: path.join('CommonForms', 'Chooser', 'Chooser.xml'),
      metadataType: 'CommonForm',
      name: 'Chooser',
      uuid: 'common-form-chooser',
    },
    {
      relativePath: path.join('InformationRegisters', 'Stock', 'Dimensions', 'Warehouse.xml'),
      metadataType: 'Dimension',
      name: 'Warehouse',
      uuid: 'dimension-warehouse',
    },
    {
      relativePath: path.join('Documents', 'Order', 'TabularSections', 'Goods.xml'),
      metadataType: 'TabularSection',
      name: 'Goods',
      uuid: 'tabular-section-goods',
    },
    {
      relativePath: path.join('ChartsOfCharacteristicTypes', 'Properties', 'Properties.xml'),
      metadataType: 'ChartOfCharacteristicTypes',
      name: 'Properties',
      uuid: 'cct-properties',
    },
  ];
}

function qualifiedNameForFixture(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized === 'Documents/Order/Order.xml') {
    return 'Document.Order';
  }
  if (normalized === 'Enums/Status/Status.xml') {
    return 'Enum.Status';
  }
  if (normalized === 'Roles/Admin/Admin.xml') {
    return 'Role.Admin';
  }
  if (normalized === 'CommonForms/Chooser/Chooser.xml') {
    return 'CommonForm.Chooser';
  }
  if (normalized === 'InformationRegisters/Stock/Dimensions/Warehouse.xml') {
    return 'InformationRegister.Stock.Dimension.Warehouse';
  }
  if (normalized === 'Documents/Order/TabularSections/Goods.xml') {
    return 'Document.Order.TabularSection.Goods';
  }
  if (normalized === 'ChartsOfCharacteristicTypes/Properties/Properties.xml') {
    return 'ChartOfCharacteristicTypes.Properties';
  }
  throw new Error(`Unknown fixture path ${relativePath}`);
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
}

async function writeFileBytes(filePath: string, content: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

async function readText(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8');
}

function requireNode(root: CompareTreeNode, id: string): CompareTreeNode {
  const found = findNode(root, id);
  assert.ok(found, `Expected node ${id} to exist.`);
  return found;
}

function findNode(node: CompareTreeNode, id: string): CompareTreeNode | undefined {
  if (node.id === id) {
    return node;
  }
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function collectNodes(
  root: CompareTreeNode,
  predicate: (node: CompareTreeNode) => boolean
): CompareTreeNode[] {
  const found: CompareTreeNode[] = [];
  visit(root, (node) => {
    if (predicate(node)) {
      found.push(node);
    }
  });
  return found;
}

function metadataRows(root: CompareTreeNode): Array<{
  qualifiedName: string;
  kind: string;
  status: CompareTreeNode['status'];
}> {
  const metadataGroup = root.children.find((node) => node.kind === 'metadataGroup');
  assert.ok(metadataGroup, 'expected metadata projection group');
  return metadataGroup.children
    .filter(
      (node) =>
        node.kind === 'metadataMatch' ||
        node.kind === 'metadataConflict' ||
        node.kind === 'metadataObject'
    )
    .map((node) => ({
      qualifiedName: node.presentation?.qualifiedName ?? node.label,
      kind: node.kind,
      status: node.status,
    }))
    .sort((left, right) => left.qualifiedName.localeCompare(right.qualifiedName));
}

function assertPartialMetadataProjection(
  projection: NonNullable<CompareBuildProgress['projection']>
): void {
  const nodes = collectNodes(projection.root, () => true);
  assert.strictEqual(projection.stats.mergeable, 0);
  assert.ok(nodes.every((node) => node.mergeable !== true));
  assert.strictEqual(
    nodes.filter((node) => node.kind === 'metadataMatch').length,
    0,
    'equal or matched metadata rows must wait for the complete inventory-backed projection'
  );
}

function collectDisplayNodes(root: CompareDisplayNode): CompareDisplayNode[] {
  return [root, ...root.children.flatMap((child) => collectDisplayNodes(child))];
}

function requireNodeByLabel(
  root: CompareTreeNode,
  label: string,
  leftValue: string,
  rightValue: string
): CompareTreeNode {
  const matches = collectNodes(
    root,
    (node) => node.label === label && node.leftValue === leftValue && node.rightValue === rightValue
  );
  assert.strictEqual(
    matches.length,
    1,
    `Expected exactly one node ${label} with ${leftValue} -> ${rightValue}.`
  );
  return matches[0]!;
}

function requireSingleNode(
  root: CompareTreeNode,
  predicate: (node: CompareTreeNode) => boolean
): CompareTreeNode {
  const matches = collectNodes(root, predicate);
  assert.strictEqual(matches.length, 1, 'Expected exactly one matching compare node.');
  return matches[0]!;
}

function visit(node: CompareTreeNode, callback: (node: CompareTreeNode) => void): void {
  callback(node);
  for (const child of node.children) {
    visit(child, callback);
  }
}

function duplicateRoutineSource(): string {
  return ['Procedure Save()', 'EndProcedure', '', 'Procedure Save()', 'EndProcedure'].join('\n');
}

function logicalBaseRoutine(): string {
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

function logicalIncomingRoutine(): string {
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

function logicalManualRoutine(): string {
  return [
    'Procedure Run()',
    '  If A Then',
    '    A = 2;',
    '  EndIf;',
    '  If B Then',
    '    B = 1;',
    '  EndIf;',
    'EndProcedure',
  ].join('\n');
}

function secondBaseRoutine(): string {
  return [
    'Procedure Other()',
    '  If X Then',
    '    X = 1;',
    '  EndIf;',
    '  If Y Then',
    '    Y = 1;',
    '  EndIf;',
    'EndProcedure',
  ].join('\n');
}

function secondIncomingRoutine(): string {
  return [
    'Procedure Other()',
    '  If X Then',
    '    X = 1;',
    '  EndIf;',
    '  Try',
    '    Z = 1;',
    '  Except',
    '    Z = 0;',
    '  EndTry;',
    '  If Y Then',
    '    Y = 1;',
    '  EndIf;',
    'EndProcedure',
  ].join('\n');
}

function formXml(title: string): string {
  return [
    '<Form>',
    '  <ChildItems>',
    '    <Item>',
    '      <Name>ItemsTable</Name>',
    `      <Title>${title}</Title>`,
    '    </Item>',
    '  </ChildItems>',
    '</Form>',
  ].join('\n');
}

function predefinedXml(presentation: string): string {
  return [
    '<PredefinedData>',
    '  <Item id="main">',
    '    <Name>Main</Name>',
    `    <Presentation>${presentation}</Presentation>`,
    '  </Item>',
    '</PredefinedData>',
  ].join('\n');
}
