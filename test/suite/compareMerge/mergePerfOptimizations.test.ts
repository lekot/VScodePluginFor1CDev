import * as assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

import { metadataXmlAdapter } from '../../../src/compareMerge/adapters/xmlMetadataAdapter';
import type { AdapterCompareInput, ConfigurationInventory } from '../../../src/compareMerge/adapters/mergeAdapter';
import { buildConfigurationCompare } from '../../../src/compareMerge/configurationCompareService';
import { summarizeCanonicalSelection } from '../../../src/compareMerge/configCompareTreePayload';
import { ConfigurationCompareWorkspace } from '../../../src/compareMerge/configurationCompareWorkspace';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import { exportMergeBackupArtifacts, MergeBackupArtifactExportError } from '../../../src/compareMerge/merge/mergeBackupArtifacts';
import { executeBslMergePreview } from '../../../src/compareMerge/merge/mergeExecutor';
import {
  createMergePreview,
  validateMergePreflight,
  type BackupPlan,
  type MergeCandidate,
} from '../../../src/compareMerge/merge/mergePlanner';
import type { MergePathSnapshot } from '../../../src/compareMerge/merge/mergeSnapshot';
import { applySelectedXmlPatches, findXmlPatchConflict } from '../../../src/compareMerge/merge/semanticXmlMerge';
import type { XmlPatchPayload } from '../../../src/compareMerge/xml/xmlPatch';
import { hashXmlText } from '../../../src/compareMerge/xml/xmlPatch';
import { hashText } from '../../../src/compareMerge/bsl/bslRoutineLogicalScanner';
import {
  assertNoRawSymlinkSegments,
  capturedFileWriteHash,
  createMergePathBoundaryContext,
  ensureSourceInsideRoot,
  ensureTargetInsideRootAllowMissing,
  resolveCapturedFileWriteOperation,
  resolveMergePathBoundary,
  validateCapturedFileWriteContract,
  verifyCapturedFileWriteWitnesses,
} from '../../../src/compareMerge/merge/capturedFileWrite';
import { captureMergePath } from '../../../src/compareMerge/merge/mergeSnapshot';
import { buildMergeMutationPlan } from '../../../src/compareMerge/merge/mergeMutationPlan';
import { cloneMergeOperation, MISSING_TARGET_HASH } from '../../../src/compareMerge/merge/mergePreview';
import {
  buildRootObjectConfigurationContent,
  buildRootObjectConfigurationContentBatch,
  type RootObjectConfigurationMutation,
} from '../../../src/services/configurationXmlUpdater';

function makePatch(overrides: Partial<XmlPatchPayload> & { filePath?: string; pointer: string }): XmlPatchPayload {
  return {
    kind: overrides.kind ?? 'replaceNode',
    target: {
      filePath: overrides.filePath ?? 'file:///left/Catalogs/Items.xml',
      pointer: overrides.pointer,
      displayPath: overrides.pointer,
    },
    expectedOldHash: overrides.expectedOldHash ?? 'a'.repeat(64),
    newHash: overrides.newHash ?? 'b'.repeat(64),
    replacementXml: overrides.replacementXml,
    semanticKind: overrides.semanticKind,
    destinationParent: overrides.destinationParent,
    insertBefore: overrides.insertBefore,
    insertPosition: overrides.insertPosition,
    insertOrder: overrides.insertOrder,
  };
}

function makeSession(leftRoot: string, rightRoot: string): CompareSession {
  const session = CompareSession.create({
    sessionId: 'merge-perf-test',
    createdAt: '2026-12-24T00:00:00.000Z',
    sources: [
      {
        sourceId: 'left-source',
        side: 'left',
        kind: 'workspace',
        displayName: 'left',
        rootUri: pathToFileURL(leftRoot).toString(),
        targetWorkspaceRoot: leftRoot,
        writable: true,
      },
      {
        sourceId: 'right-source',
        side: 'right',
        kind: 'file',
        displayName: 'right',
        rootUri: pathToFileURL(rightRoot).toString(),
        writable: false,
      },
    ],
  });
  session.registerSnapshot({
    snapshotId: 'snap-left',
    sourceId: 'left-source',
    snapshotRoot: pathToFileURL(leftRoot).toString(),
    origin: 'test',
    createdAt: '2026-12-24T00:00:00.000Z',
    retentionUntil: '2026-12-25T00:00:00.000Z',
    sourceRevision: 'rev-1',
    readOnly: false,
    cleanupPolicy: 'manual',
    contentHash: 'left-hash',
  });
  session.registerSnapshot({
    snapshotId: 'snap-1',
    sourceId: 'right-source',
    snapshotRoot: pathToFileURL(rightRoot).toString(),
    origin: 'test',
    createdAt: '2026-12-24T00:00:00.000Z',
    retentionUntil: '2026-12-25T00:00:00.000Z',
    sourceRevision: 'rev-1',
    readOnly: true,
    cleanupPolicy: 'manual',
    contentHash: 'right-hash',
  });
  return session;
}

function makeInventory(rootPath: string): ConfigurationInventory {
  return { rootPath, objects: [], artifactsByObjectId: new Map() };
}

function collectNodes(node: CompareTreeNode, out: CompareTreeNode[] = []): CompareTreeNode[] {
  out.push(node);
  for (const child of node.children) {
    collectNodes(child, out);
  }
  return out;
}

function buildCatalogXml(attrCount: number, tagSuffix: string, uuidPrefix: string): string {
  const attrs: string[] = [];
  for (let i = 0; i < attrCount; i += 1) {
    const id = String(i).padStart(4, '0');
    attrs.push([
      `      <Attribute uuid="${uuidPrefix}-0000-0000-0000-00000000${id}">`,
      '        <Properties>',
      `          <Name>Attr${i}</Name>`,
      '          <Synonym>',
      '            <v8:item>',
      '              <v8:lang>ru</v8:lang>',
      `              <v8:content>Синоним ${i} ${tagSuffix}</v8:content>`,
      '            </v8:item>',
      '          </Synonym>',
      '        </Properties>',
      '      </Attribute>',
    ].join('\n'));
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">',
    `  <Catalog uuid="${uuidPrefix}-1111-1111-1111-111111111111">`,
    '    <Properties>',
    '      <Name>Items</Name>',
    '    </Properties>',
    '    <ChildObjects>',
    ...attrs,
    '    </ChildObjects>',
    '  </Catalog>',
    '</MetaDataObject>',
  ].join('\n');
}

function buildMiniConfigXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">',
    '  <Configuration uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">',
    '    <Properties><Name>TestCfg</Name></Properties>',
    '    <ChildObjects>',
    '      <Catalog>Items</Catalog>',
    '      <Catalog>Other</Catalog>',
    '    </ChildObjects>',
    '  </Configuration>',
    '</MetaDataObject>',
  ].join('\n');
}

suite('Merge preview and execute perf optimizations (#426)', () => {
  const tempDirs: string[] = [];

  teardown(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  suite('findXmlPatchConflict', () => {
    test('detects exact duplicate pointer', () => {
      const conflict = findXmlPatchConflict([
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Name[0]' }),
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Name[0]' }),
      ]);
      assert.strictEqual(conflict?.code, 'MERGE_XML_DUPLICATE_PATCH_TARGET');
    });

    test('detects ancestor/descendant overlap', () => {
      const conflict = findXmlPatchConflict([
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/ChildObjects[0]' }),
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/ChildObjects[0]/Attribute[0]/Properties[0]' }),
      ]);
      assert.strictEqual(conflict?.code, 'MERGE_XML_OVERLAPPING_PATCH_TARGETS');
    });

    test('detects overlap across sibling prefix trap where "-" and "." sort before "/"', () => {
      const dashConflict = findXmlPatchConflict([
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/Item' }),
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/Item-2' }),
        makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]/Item/Child' }),
      ]);
      assert.strictEqual(dashConflict?.code, 'MERGE_XML_OVERLAPPING_PATCH_TARGETS');

      const dotConflict = findXmlPatchConflict([
        makePatch({ pointer: '/Root/Item' }),
        makePatch({ pointer: '/Root/Item.Extra' }),
        makePatch({ pointer: '/Root/Item/Child' }),
      ]);
      assert.strictEqual(dotConflict?.code, 'MERGE_XML_OVERLAPPING_PATCH_TARGETS');
    });

    test('allows moveNode with nested descendant replaceNode in either order', () => {
      const move = makePatch({ kind: 'moveNode', pointer: '/Form[0]/ChildItems[0]/Group[0]' });
      const replace = makePatch({ kind: 'replaceNode', pointer: '/Form[0]/ChildItems[0]/Group[0]/InputField[0]/Title[0]' });
      assert.strictEqual(findXmlPatchConflict([move, replace]), undefined);
      assert.strictEqual(findXmlPatchConflict([replace, move]), undefined);
    });

    test('rejects moveNode with nested descendant deleteNode', () => {
      const move = makePatch({ kind: 'moveNode', pointer: '/Form[0]/ChildItems[0]/Group[0]' });
      const del = makePatch({ kind: 'deleteNode', pointer: '/Form[0]/ChildItems[0]/Group[0]/InputField[0]' });
      assert.strictEqual(findXmlPatchConflict([move, del])?.code, 'MERGE_XML_OVERLAPPING_PATCH_TARGETS');
      assert.strictEqual(findXmlPatchConflict([del, move])?.code, 'MERGE_XML_OVERLAPPING_PATCH_TARGETS');
    });

    test('allows moveNode with nested descendant insertNode in either order and applies both cleanly', () => {
      const move = makePatch({ kind: 'moveNode', pointer: '/Form[0]/ChildItems[0]/PictureDecoration[id%3D13]' });
      const ins = makePatch({ kind: 'insertNode', pointer: '/Form[0]/ChildItems[0]/PictureDecoration[id%3D13]/Title[0]' });
      assert.strictEqual(findXmlPatchConflict([move, ins]), undefined);
      assert.strictEqual(findXmlPatchConflict([ins, move]), undefined);

      const source = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><ChildItems>' +
        '<PictureDecoration name="Pic" id="13"/><Button name="Btn" id="14"/></ChildItems></Form>';
      const expectedHash = hashXmlText(source);
      const res = applySelectedXmlPatches(source, [
        {
          kind: 'moveNode',
          target: { filePath: 'file:///left/Form.xml', pointer: '/Form[0]/ChildItems[0]/PictureDecoration[id%3D13]', displayPath: 'Pic' },
          destinationParent: { filePath: 'file:///left/Form.xml', pointer: '/Form[0]/ChildItems[0]', displayPath: 'ChildItems' },
          insertPosition: 'append',
          expectedOldHash: expectedHash,
          newHash: expectedHash,
          semanticKind: 'formXml',
        },
        {
          kind: 'insertNode',
          target: { filePath: 'file:///left/Form.xml', pointer: '/Form[0]/ChildItems[0]/PictureDecoration[id%3D13]/Title[0]', displayPath: 'Title' },
          replacementXml: '<Title>NewTitle</Title>',
          expectedOldHash: expectedHash,
          newHash: expectedHash,
          semanticKind: 'formXml',
        },
      ]);
      assert.strictEqual(res.ok, true, res.ok ? undefined : res.message);
      if (res.ok) {
        assert.match(res.source, /<Button[^>]*\/>.*<PictureDecoration[^>]*>.*<Title>NewTitle<\/Title>.*<\/PictureDecoration>/s);
      }
    });

    test('allows same pointer in two different files', () => {
      const conflict = findXmlPatchConflict([
        makePatch({ filePath: 'file:///left/Catalogs/A.xml', pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Name[0]' }),
        makePatch({ filePath: 'file:///left/Catalogs/B.xml', pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Name[0]' }),
      ]);
      assert.strictEqual(conflict, undefined);
    });

    test('handles 1000 non-overlapping patches across files cleanly', () => {
      const patches: XmlPatchPayload[] = [];
      for (let i = 0; i < 1000; i += 1) {
        const fileIdx = i % 5;
        patches.push(makePatch({
          filePath: `file:///left/Catalogs/Cat${fileIdx}.xml`,
          pointer: `/MetaDataObject[0]/Catalog[0]/ChildObjects[0]/Attribute[${i}]/Properties[0]/Synonym[0]`,
        }));
      }
      assert.strictEqual(findXmlPatchConflict(patches), undefined);
    });
  });

  suite('exportMergeBackupArtifacts deduplication and security invariants', () => {
    function fileSnapshot(content: string, relativePath = 'file.xml'): MergePathSnapshot {
      const bytes = Buffer.from(content, 'utf8');
      return {
        state: 'file',
        relativePath,
        type: 'file',
        hash: hashText(content),
        contentBase64: bytes.toString('base64'),
      };
    }

    test('rejects duplicate backupUri for different targetUris', async () => {
      const leftRoot = await makeTempDir('bkp-sec-left-');
      const rightRoot = await makeTempDir('bkp-sec-right-');
      const backupRoot = await makeTempDir('bkp-sec-out-');
      const sharedBackup = pathToFileURL(path.join(backupRoot, 'shared.bak')).toString();
      const backupPlan: BackupPlan = {
        previewId: 'p1',
        strategy: 'copyBeforeWrite',
        items: [
          { operationId: 'op-1', targetUri: pathToFileURL(path.join(leftRoot, 'a.xml')).toString(), backupUri: sharedBackup, expectedOldHash: 'a'.repeat(64) },
          { operationId: 'op-2', targetUri: pathToFileURL(path.join(leftRoot, 'b.xml')).toString(), backupUri: sharedBackup, expectedOldHash: 'a'.repeat(64) },
        ],
      };
      const snapshots = new Map<string, MergePathSnapshot>([
        ['op-1', fileSnapshot('<A/>')],
        ['op-2', fileSnapshot('<B/>')],
      ]);
      await assert.rejects(
        () => exportMergeBackupArtifacts({ backupPlan, leftRootPath: leftRoot, rightRootPath: rightRoot, snapshotsByOperationId: snapshots }),
        /Backup artifact destinations must be unique/,
      );
    });

    test('rejects duplicate backupUri for same targetUri with different expectedOldHash', async () => {
      const leftRoot = await makeTempDir('bkp-hash-left-');
      const rightRoot = await makeTempDir('bkp-hash-right-');
      const backupRoot = await makeTempDir('bkp-hash-out-');
      const sharedBackup = pathToFileURL(path.join(backupRoot, 'shared.bak')).toString();
      const targetUri = pathToFileURL(path.join(leftRoot, 'a.xml')).toString();
      const backupPlan: BackupPlan = {
        previewId: 'p1',
        strategy: 'copyBeforeWrite',
        items: [
          { operationId: 'op-1', targetUri, backupUri: sharedBackup, expectedOldHash: 'a'.repeat(64) },
          { operationId: 'op-2', targetUri, backupUri: sharedBackup, expectedOldHash: 'b'.repeat(64) },
        ],
      };
      const snapshots = new Map<string, MergePathSnapshot>([
        ['op-1', fileSnapshot('<A/>')],
        ['op-2', fileSnapshot('<A2/>')],
      ]);
      await assert.rejects(
        () => exportMergeBackupArtifacts({ backupPlan, leftRootPath: leftRoot, rightRootPath: rightRoot, snapshotsByOperationId: snapshots }),
        /Backup artifact destinations must be unique/,
      );
    });

    test('rejects nested parent/child backup destinations', async () => {
      const leftRoot = await makeTempDir('bkp-nest-left-');
      const rightRoot = await makeTempDir('bkp-nest-right-');
      const backupRoot = await makeTempDir('bkp-nest-out-');
      const parentBackup = path.join(backupRoot, 'dir');
      const childBackup = path.join(parentBackup, 'child.bak');
      const backupPlan: BackupPlan = {
        previewId: 'p1',
        strategy: 'copyBeforeWrite',
        items: [
          { operationId: 'op-1', targetUri: pathToFileURL(path.join(leftRoot, 'dir')).toString(), backupUri: pathToFileURL(parentBackup).toString(), expectedOldHash: 'a'.repeat(64) },
          { operationId: 'op-2', targetUri: pathToFileURL(path.join(leftRoot, 'file.xml')).toString(), backupUri: pathToFileURL(childBackup).toString(), expectedOldHash: 'b'.repeat(64) },
        ],
      };
      const snapshots = new Map<string, MergePathSnapshot>([
        ['op-1', fileSnapshot('<A/>')],
        ['op-2', fileSnapshot('<B/>')],
      ]);
      await assert.rejects(
        () => exportMergeBackupArtifacts({ backupPlan, leftRootPath: leftRoot, rightRootPath: rightRoot, snapshotsByOperationId: snapshots }),
        /Backup artifact destinations must be unique/,
      );
    });

    test('writes exactly 1 physical file when two operations share targetUri, expectedOldHash, and backupUri', async () => {
      const leftRoot = await makeTempDir('bkp-dedup-left-');
      const rightRoot = await makeTempDir('bkp-dedup-right-');
      const backupRoot = await makeTempDir('bkp-dedup-out-');
      const sharedBackup = path.join(backupRoot, 'p1', 'single.bak');
      const sharedBackupUri = pathToFileURL(sharedBackup).toString();
      const targetUri = pathToFileURL(path.join(leftRoot, 'a.xml')).toString();
      const hash = 'c'.repeat(64);
      const backupPlan: BackupPlan = {
        previewId: 'p1',
        strategy: 'copyBeforeWrite',
        items: [
          { operationId: 'op-1', targetUri, backupUri: sharedBackupUri, expectedOldHash: hash },
          { operationId: 'op-2', targetUri, backupUri: sharedBackupUri, expectedOldHash: hash },
        ],
      };
      const snapshots = new Map<string, MergePathSnapshot>([
        ['op-1', fileSnapshot('<Original/>')],
        ['op-2', fileSnapshot('<Original/>')],
      ]);
      const created = await exportMergeBackupArtifacts({
        backupPlan,
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        snapshotsByOperationId: snapshots,
      });
      assert.strictEqual(created.length, 2);
      assert.strictEqual(created[0]!.operationId, 'op-1');
      assert.strictEqual(created[1]!.operationId, 'op-2');
      assert.strictEqual(created[0]!.backupPath, created[1]!.backupPath);
      const files = await fs.readdir(path.join(backupRoot, 'p1'));
      assert.deepStrictEqual(files, ['single.bak']);
      assert.strictEqual(await fs.readFile(sharedBackup, 'utf8'), '<Original/>');
    });
  });

  suite('preview caching, CAS freshness, and workspace backup deduplication', () => {
    test('reads XML target snapshot once per preview call and invalidates cache on subsequent preview', async () => {
      const leftRoot = await makeTempDir('xml-cache-left-');
      const rightRoot = await makeTempDir('xml-cache-right-');
      const backupRoot = await makeTempDir('xml-cache-bkp-');
      const leftPath = path.join(leftRoot, 'Catalogs', 'Items.xml');
      const rightPath = path.join(rightRoot, 'Catalogs', 'Items.xml');
      const leftXml = buildCatalogXml(10, 'left', '11111111');
      const rightXml = buildCatalogXml(10, 'right', '11111111');
      await fs.mkdir(path.dirname(leftPath), { recursive: true });
      await fs.mkdir(path.dirname(rightPath), { recursive: true });
      await fs.writeFile(leftPath, leftXml, 'utf8');
      await fs.writeFile(rightPath, rightXml, 'utf8');

      let readCount = 0;
      let diskXml = leftXml;
      const input: AdapterCompareInput = {
        strategy: 'right',
        leftInventory: makeInventory(leftRoot),
        rightInventory: makeInventory(rightRoot),
        match: {
          left: { objectId: 'l1', qualifiedName: 'Catalog.Items', metadataType: 'Catalog', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: leftPath, containerPath: path.join(leftRoot, 'Catalogs', 'Items') },
          right: { objectId: 'r1', qualifiedName: 'Catalog.Items', metadataType: 'Catalog', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: rightPath, containerPath: path.join(rightRoot, 'Catalogs', 'Items') },
        },
        session: makeSession(leftRoot, rightRoot),
        artifactPaths: { left: leftPath, right: rightPath },
        snapshots: { left: leftXml, right: rightXml },
        readTargetSnapshot: async () => {
          readCount += 1;
          return diskXml;
        },
      };
      const adapted = await metadataXmlAdapter.compare(input);
      const mergeableNodes = collectNodes({ id: 'root', label: 'root', kind: 'root', status: 'changed', mergeable: false, children: adapted.nodes })
        .filter((node) => node.mergeable);
      assert.strictEqual(mergeableNodes.length, 10);

      const workspace = new ConfigurationCompareWorkspace({
        session: input.session,
        projection: {
          root: { id: 'root', label: 'root', kind: 'root', status: 'changed', mergeable: false, children: adapted.nodes },
          stats: { total: mergeableNodes.length + 1, different: mergeableNodes.length, mergeable: mergeableNodes.length },
        },
        candidateFactories: adapted.candidateFactories,
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });

      const firstPreview = await workspace.createPreviewForNodeIds(mergeableNodes.map((node) => node.id));
      assert.strictEqual(firstPreview.ok, true, JSON.stringify(firstPreview.ok ? [] : firstPreview.diagnostics));
      assert.strictEqual(readCount, 1, `expected 1 snapshot read for 10 XML nodes, got ${readCount}`);

      // Mutate file on disk and ensure a second preview rejects stale target (no cache leak)
      diskXml = leftXml.replace('Синоним 0 left', 'Синоним 0 external');
      const secondPreview = await workspace.createPreviewForNodeIds([mergeableNodes[0]!.id]);
      assert.strictEqual(secondPreview.ok, false);
      if (!secondPreview.ok) {
        assert.strictEqual(secondPreview.diagnostics[0]?.code, 'MERGE_PLAN_CONFLICT');
      }
      assert.strictEqual(readCount, 2);
    });

    test('deduplicates physical backups for 10 XML edits in 1 file while keeping 2 backups for 2 files', async () => {
      const leftRoot = await makeTempDir('bkp-e2e-left-');
      const rightRoot = await makeTempDir('bkp-e2e-right-');
      const backupRoot = await makeTempDir('bkp-e2e-bkp-');
      const leftCatItems = path.join(leftRoot, 'Catalogs', 'Items.xml');
      const rightCatItems = path.join(rightRoot, 'Catalogs', 'Items.xml');
      const leftCatOther = path.join(leftRoot, 'Catalogs', 'Other.xml');
      const rightCatOther = path.join(rightRoot, 'Catalogs', 'Other.xml');
      const leftXmlItems = buildCatalogXml(10, 'left', '11111111');
      const rightXmlItems = buildCatalogXml(10, 'right', '11111111');
      const leftXmlOther = buildCatalogXml(2, 'left', '22222222').replace(/Items/g, 'Other');
      const rightXmlOther = buildCatalogXml(2, 'right', '22222222').replace(/Items/g, 'Other');

      for (const root of [leftRoot, rightRoot]) {
        await fs.mkdir(path.join(root, 'Catalogs'), { recursive: true });
        await fs.writeFile(path.join(root, 'Configuration.xml'), buildMiniConfigXml(), 'utf8');
      }
      await fs.writeFile(leftCatItems, leftXmlItems, 'utf8');
      await fs.writeFile(rightCatItems, rightXmlItems, 'utf8');
      await fs.writeFile(leftCatOther, leftXmlOther, 'utf8');
      await fs.writeFile(rightCatOther, rightXmlOther, 'utf8');

      const cmp = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      const allNodes = collectNodes(cmp.projection.root);
      const itemsLeaves = allNodes.filter((n) => n.mergeable && n.children.length === 0 && decodeURIComponent(n.id).includes('Items.xml'));
      const otherLeaves = allNodes.filter((n) => n.mergeable && n.children.length === 0 && decodeURIComponent(n.id).includes('Other.xml'));
      assert.strictEqual(itemsLeaves.length, 10);
      assert.strictEqual(otherLeaves.length, 2);

      // Single file (10 edits) -> 1 physical backup
      const p1 = await cmp.workspace.createPreviewForNodeIds(itemsLeaves.map((n) => n.id));
      assert.strictEqual(p1.ok, true, JSON.stringify(p1.ok ? [] : p1.diagnostics));
      if (!p1.ok) { return; }
      assert.strictEqual(p1.preview.items.length, 10);
      cmp.workspace.approvePreview(p1.preview.previewId);
      const exec1 = await cmp.workspace.executeApprovedPreview(p1.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(exec1.ok, true, JSON.stringify(exec1.diagnostics));
      if (!exec1.ok || !exec1.result) { return; }
      assert.strictEqual(exec1.result.backupPaths.length, 1, `expected 1 backup path, got ${exec1.result.backupPaths.length}`);
      const bkpDir1 = path.dirname(exec1.result.backupPaths[0]!);
      assert.strictEqual((await fs.readdir(bkpDir1)).length, 1);
      assert.strictEqual(await fs.readFile(exec1.result.backupPaths[0]!, 'utf8'), leftXmlItems);
      const updatedItems = await fs.readFile(leftCatItems, 'utf8');
      for (let i = 0; i < 10; i += 1) {
        assert.ok(updatedItems.includes(`Синоним ${i} right`), `missing edit ${i}`);
      }

      // Restore Items.xml and test 2 files simultaneously -> 2 distinct physical backups
      await fs.writeFile(leftCatItems, leftXmlItems, 'utf8');
      const refreshed = await cmp.workspace.refresh();
      assert.strictEqual(refreshed.ok, true);
      const allAfter = collectNodes(refreshed.payload.root);
      const itemLeaf = allAfter.find((n) => n.mergeable && n.children.length === 0 && decodeURIComponent(n.id).includes('Items.xml'))!;
      const otherLeaf = allAfter.find((n) => n.mergeable && n.children.length === 0 && decodeURIComponent(n.id).includes('Other.xml'))!;
      assert.ok(itemLeaf && otherLeaf);

      const p2 = await cmp.workspace.createPreviewForNodeIds([itemLeaf.id, otherLeaf.id]);
      assert.strictEqual(p2.ok, true, JSON.stringify(p2.ok ? [] : p2.diagnostics));
      if (!p2.ok) { return; }
      cmp.workspace.approvePreview(p2.preview.previewId);
      const exec2 = await cmp.workspace.executeApprovedPreview(p2.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(exec2.ok, true, JSON.stringify(exec2.diagnostics));
      if (!exec2.ok || !exec2.result) { return; }
      assert.strictEqual(exec2.result.backupPaths.length, 2);
      const bkpDir2 = path.dirname(exec2.result.backupPaths[0]!);
      assert.strictEqual((await fs.readdir(bkpDir2)).length, 2);
    });

    test('multi-routine BSL preview and execute applies added, deleted, and logical inserts cleanly', async () => {
      const leftRoot = await makeTempDir('bsl-batch-left-');
      const rightRoot = await makeTempDir('bsl-batch-right-');
      const backupRoot = await makeTempDir('bsl-batch-bkp-');

      const configXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
        '  <Configuration uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">',
        '    <Properties><Name>TestCfg</Name></Properties>',
        '    <ChildObjects><CommonModule>Utils</CommonModule></ChildObjects>',
        '  </Configuration>',
        '</MetaDataObject>',
      ].join('\n');
      const modXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
        '  <CommonModule uuid="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb">',
        '    <Properties><Name>Utils</Name><Server>true</Server></Properties>',
        '  </CommonModule>',
        '</MetaDataObject>',
      ].join('\n');

      const leftRoutines = [
        'Процедура Лог1()\n\tЕсли А Тогда\n\t\tА = 1;\n\tКонецЕсли;\n\tЕсли Б Тогда\n\t\tБ = 2;\n\tКонецЕсли;\nКонецПроцедуры',
        'Процедура Лог2()\n\tЕсли В Тогда\n\t\tВ = 1;\n\tКонецЕсли;\n\tЕсли Г Тогда\n\t\tГ = 2;\n\tКонецЕсли;\nКонецПроцедуры',
        'Процедура Удал1()\n\tХ = 1;\nКонецПроцедуры',
        'Процедура Удал2()\n\tХ = 2;\nКонецПроцедуры',
        'Процедура Удал3()\n\tХ = 3;\nКонецПроцедуры',
      ];
      const addedRoutines = Array.from({ length: 10 }, (_, i) => `Процедура Новая${i}()\n\tР = ${i};\nКонецПроцедуры`);
      const rightRoutines = [
        'Процедура Лог1()\n\tЕсли А Тогда\n\t\tА = 1;\n\tКонецЕсли;\n\tПопытка\n\t\tАВставка = 10;\n\tИсключение\n\t\tАВставка = 0;\n\tКонецПопытки;\n\tЕсли Б Тогда\n\t\tБ = 2;\n\tКонецЕсли;\nКонецПроцедуры',
        'Процедура Лог2()\n\tЕсли В Тогда\n\t\tВ = 1;\n\tКонецЕсли;\n\tПопытка\n\t\tВВставка = 20;\n\tИсключение\n\t\tВВставка = 0;\n\tКонецПопытки;\n\tЕсли Г Тогда\n\t\tГ = 2;\n\tКонецЕсли;\nКонецПроцедуры',
        ...addedRoutines,
      ];

      for (const root of [leftRoot, rightRoot]) {
        await fs.mkdir(path.join(root, 'CommonModules', 'Utils', 'Ext'), { recursive: true });
        await fs.writeFile(path.join(root, 'Configuration.xml'), configXml, 'utf8');
        await fs.writeFile(path.join(root, 'CommonModules', 'Utils.xml'), modXml, 'utf8');
      }
      const leftBslPath = path.join(leftRoot, 'CommonModules', 'Utils', 'Ext', 'Module.bsl');
      await fs.writeFile(leftBslPath, leftRoutines.join('\n\n') + '\n', 'utf8');
      await fs.writeFile(path.join(rightRoot, 'CommonModules', 'Utils', 'Ext', 'Module.bsl'), rightRoutines.join('\n\n') + '\n', 'utf8');

      const cmp = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      const addedAndDeleted = collectNodes(cmp.projection.root)
        .filter((n) => n.mergeable && n.kind === 'bslRoutine' && (n.status === 'rightOnly' || n.status === 'leftOnly'));
      assert.strictEqual(addedAndDeleted.length, 13, `expected 10 added + 3 deleted, got ${addedAndDeleted.length}`);

      const preview = await cmp.workspace.createPreviewForNodeIds(addedAndDeleted.map((n) => n.id));
      assert.strictEqual(preview.ok, true, JSON.stringify(preview.ok ? [] : preview.diagnostics));
      if (!preview.ok) { return; }
      cmp.workspace.approvePreview(preview.preview.previewId);
      const exec = await cmp.workspace.executeApprovedPreview(preview.preview.previewId, {
        destructiveConfirmed: true,
        refreshAfterExecute: true,
      });
      assert.strictEqual(exec.ok, true, JSON.stringify(exec.diagnostics));

      const afterBsl = await fs.readFile(leftBslPath, 'utf8');
      for (let i = 0; i < 10; i += 1) {
        assert.ok(afterBsl.includes(`Процедура Новая${i}()`), `missing Новая${i}`);
      }
      for (let i = 1; i <= 3; i += 1) {
        assert.ok(!afterBsl.includes(`Процедура Удал${i}()`), `Удал${i} should be deleted`);
      }

      // Now merge the 2 logical insert routines together
      const logicalNodes = collectNodes(exec.ok ? exec.payload.root : cmp.projection.root)
        .filter((n) => n.mergeable && n.kind === 'bslRoutine' && n.status === 'changed');
      assert.strictEqual(logicalNodes.length, 2);
      const logPreview = await cmp.workspace.createPreviewForNodeIds(logicalNodes.map((n) => n.id));
      assert.strictEqual(logPreview.ok, true, JSON.stringify(logPreview.ok ? [] : logPreview.diagnostics));
      if (!logPreview.ok) { return; }
      cmp.workspace.approvePreview(logPreview.preview.previewId);
      const logExec = await cmp.workspace.executeApprovedPreview(logPreview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(logExec.ok, true, JSON.stringify(logExec.diagnostics));
      const finalBsl = await fs.readFile(leftBslPath, 'utf8');
      assert.ok(finalBsl.includes('АВставка = 10;'));
      assert.ok(finalBsl.includes('ВВставка = 20;'));
    });

    test('mergeExecutor fails invalid XML patch cleanly without touching disk and detects overlapping targets', async () => {
      const leftRoot = await makeTempDir('exec-xml-left-');
      const rightRoot = await makeTempDir('exec-xml-right-');
      const backupRoot = await makeTempDir('exec-xml-bkp-');
      const xmlPath = path.join(leftRoot, 'Catalogs', 'Items.xml');
      const originalXml = '<?xml version="1.0" encoding="UTF-8"?><Catalog><Name>Items</Name></Catalog>';
      await fs.mkdir(path.dirname(xmlPath), { recursive: true });
      await fs.writeFile(xmlPath, originalXml, 'utf8');

      const session = makeSession(leftRoot, rightRoot);
      const targetUri = pathToFileURL(xmlPath).toString();
      const oldHash = hashXmlText(originalXml);
      const backupUri = pathToFileURL(path.join(backupRoot, 'bad.bak')).toString();

      const badCandidate: MergeCandidate = {
        kind: 'xmlNodeReplace',
        sourceId: 'right-source',
        snapshotId: 'snap-1',
        nodeId: 'bad-node',
        targetUri,
        expectedOldHash: oldHash,
        newHash: 'f'.repeat(64),
        xmlPatch: {
          kind: 'replaceNode',
          target: { filePath: targetUri, pointer: '/Catalog[0]/DoesNotExist[0]', displayPath: '/Catalog[0]/DoesNotExist[0]' },
          expectedOldHash: oldHash,
          newHash: 'f'.repeat(64),
          replacementXml: '<Name>X</Name>',
        },
      };
      const prev = createMergePreview({
        session,
        previewId: 'bad-prev',
        targetSourceId: 'left-source',
        snapshotIds: { left: 'snap-left', right: 'snap-1' },
        createdAt: '2026-12-24T00:00:00.000Z',
        candidates: [badCandidate],
        currentTargetHashes: { [targetUri]: oldHash },
      });
      assert.strictEqual(prev.ok, true);
      if (!prev.ok) { return; }
      session.approvePreview('bad-prev');
      const opId = prev.preview.operations[0]!.operationId;
      const preflight = validateMergePreflight({
        session,
        previewId: 'bad-prev',
        approvedPreviewId: 'bad-prev',
        currentTargetHashes: { [targetUri]: oldHash },
        backupPlan: { previewId: 'bad-prev', strategy: 'copyBeforeWrite', items: [{ operationId: opId, targetUri, backupUri, expectedOldHash: oldHash }] },
        rollbackPlan: { previewId: 'bad-prev', strategy: 'restoreBackups', items: [{ operationId: opId, targetUri, backupUri, restoreHash: oldHash }] },
      });
      assert.strictEqual(preflight.ok, true);
      const exec = await executeBslMergePreview({ session, preflight });
      assert.strictEqual(exec.applied.length, 0);
      assert.strictEqual(exec.failed[0]?.code, 'MERGE_XML_PATCH_FAILED');
      assert.strictEqual(await fs.readFile(xmlPath, 'utf8'), originalXml);
    });

    test('redactPreview reflects refreshed node metadata via O(1) index', async () => {
      const leftRoot = await makeTempDir('redact-left-');
      const rightRoot = await makeTempDir('redact-right-');
      const backupRoot = await makeTempDir('redact-bkp-');
      const targetPath = path.join(leftRoot, 'Catalogs', 'Items.xml');
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const xml = '<Catalog><Name>A</Name></Catalog>';
      await fs.writeFile(targetPath, xml, 'utf8');
      const targetUri = pathToFileURL(targetPath).toString();
      const oldHash = hashXmlText(xml);

      const makeState = (label: string, destructive: boolean) => {
        const session = makeSession(leftRoot, rightRoot);
        const nodeId = 'xml:node:1';
        const root: CompareTreeNode = {
          id: 'root',
          label: 'Root',
          kind: 'root',
          status: 'changed',
          mergeable: false,
          children: [{ id: nodeId, label, kind: 'xmlProperty', status: destructive ? 'leftOnly' : 'changed', destructive, mergeable: true, children: [] }],
        };
        return {
          session,
          projection: { root, stats: { total: 2, different: 1, mergeable: 1 } },
          candidateFactories: new Map([[nodeId, async () => ({
            ok: true as const,
            candidate: {
              kind: 'xmlNodeReplace' as const,
              sourceId: 'right-source',
              snapshotId: 'snap-1',
              nodeId,
              targetUri,
              expectedOldHash: oldHash,
              newHash: hashXmlText('<Catalog><Name>B</Name></Catalog>'),
              xmlPatch: {
                kind: 'replaceNode' as const,
                target: { filePath: targetUri, pointer: '/Catalog[0]/Name[0]', displayPath: '/Catalog[0]/Name[0]' },
                expectedOldHash: oldHash,
                newHash: hashXmlText('<Catalog><Name>B</Name></Catalog>'),
                replacementXml: '<Name>B</Name>',
              },
            },
          })]]),
        };
      };

      const workspace = new ConfigurationCompareWorkspace({
        ...makeState('BeforeRefresh', false),
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        refreshWorkspace: async () => makeState('AfterRefresh', true),
      });

      const p1 = await workspace.createPreviewForNodeIds(['xml:node:1']);
      assert.strictEqual(p1.ok, true);
      if (p1.ok) {
        assert.strictEqual(p1.preview.items[0]?.label, 'BeforeRefresh');
        assert.strictEqual(p1.preview.destructiveCount, 0);
      }

      const refreshed = await workspace.refresh();
      assert.strictEqual(refreshed.ok, true);
      const p2 = await workspace.createPreviewForNodeIds(['xml:node:1']);
      assert.strictEqual(p2.ok, true);
      if (p2.ok) {
        assert.strictEqual(p2.preview.items[0]?.label, 'AfterRefresh');
        assert.strictEqual(p2.preview.destructiveCount, 1);
      }
    });
  });

  suite('deferred post-merge refresh (#426)', () => {
    function makeTwoNodeWorkspace(opts: {
      refreshCalls: { count: number };
      collapseIntoSingleOp?: boolean;
    }) {
      const session = makeSession(path.join(os.tmpdir(), 'def-left'), path.join(os.tmpdir(), 'def-right'));
      const nodeA = 'xml:node:a';
      const nodeB = 'xml:node:b';
      const targetUriA = pathToFileURL(path.join(os.tmpdir(), 'def-left', 'Catalogs', 'A.xml')).toString();
      const targetUriB = pathToFileURL(path.join(os.tmpdir(), 'def-left', 'Catalogs', 'B.xml')).toString();
      const oldHash = 'a'.repeat(64);
      const newHash = 'b'.repeat(64);
      const root: CompareTreeNode = {
        id: 'root',
        label: 'Root',
        kind: 'configCompare',
        status: 'equal',
        mergeable: false,
        children: [
          { id: nodeA, label: 'NodeA', kind: 'xmlProperty', status: 'changed', mergeable: true, children: [] },
          { id: nodeB, label: 'NodeB', kind: 'xmlProperty', status: 'changed', mergeable: true, children: [] },
        ],
      };
      const makeCandidate = (nodeId: string, targetUri: string): MergeCandidate => ({
        kind: 'xmlNodeReplace',
        sourceId: 'right-source',
        snapshotId: 'snap-1',
        nodeId,
        targetUri,
        expectedOldHash: oldHash,
        newHash,
        xmlPatch: {
          kind: 'replaceNode',
          target: { filePath: targetUri, pointer: '/Catalog[0]/Name[0]', displayPath: '/Catalog[0]/Name[0]' },
          expectedOldHash: oldHash,
          newHash,
          replacementXml: '<Name>X</Name>',
        },
      });
      const candidateFactories = new Map([
        [nodeA, async () => ({ ok: true as const, candidate: makeCandidate(nodeA, targetUriA) })],
        [nodeB, async () => ({ ok: true as const, candidate: makeCandidate(nodeB, targetUriB) })],
      ]);
      const workspace = new ConfigurationCompareWorkspace({
        session,
        projection: { root, stats: { total: 2, different: 2, mergeable: 2 } },
        candidateFactories,
        ...(opts.collapseIntoSingleOp
          ? {
              mergeableNodeIds: [nodeA, nodeB],
              materializeSelection: async () => ({
                ok: true as const,
                candidates: [makeCandidate(nodeA, targetUriA)],
              }),
            }
          : {}),
        leftRootPath: path.join(os.tmpdir(), 'def-left'),
        rightRootPath: path.join(os.tmpdir(), 'def-right'),
        backupRootPath: path.join(os.tmpdir(), 'def-bkp'),
        executeMerge: async (input) => ({
          previewId: input.preflight.previewId,
          approvedPreviewId: input.preflight.approvedPreviewId,
          applied: input.preflight.operations.map((op) => ({
            operationId: op.operationId,
            kind: op.kind,
            targetUri: op.targetUri,
          })),
          skipped: [],
          failed: [],
          backupPaths: [],
          diagnostics: [],
        }),
        refreshWorkspace: async () => {
          opts.refreshCalls.count += 1;
          return {
            session: makeSession(path.join(os.tmpdir(), 'def-left'), path.join(os.tmpdir(), 'def-right')),
            projection: {
              root: {
                id: 'root',
                label: 'RefreshedRoot',
                kind: 'configCompare',
                status: 'equal',
                mergeable: false,
                children: [],
              },
              stats: { total: 0, different: 0, mergeable: 0 },
            },
            candidateFactories: new Map(),
          };
        },
      });
      return { workspace, nodeA, nodeB };
    }

    test('skips automatic refresh by default and marks applied node locally while keeping others mergeable', async () => {
      const refreshCalls = { count: 0 };
      const { workspace, nodeA, nodeB } = makeTwoNodeWorkspace({ refreshCalls });

      const p1 = await workspace.createPreviewForNodeIds([nodeA]);
      assert.strictEqual(p1.ok, true);
      if (!p1.ok) { return; }
      workspace.approvePreview(p1.preview.previewId);

      const exec1 = await workspace.executeApprovedPreview(p1.preview.previewId);
      assert.strictEqual(exec1.ok, true);
      if (!exec1.ok) { return; }
      assert.strictEqual(exec1.locked, false);
      assert.strictEqual(exec1.refreshed, false);
      assert.strictEqual(refreshCalls.count, 0);

      const appliedNode = workspace.payload.root.children.find((n) => n.id === nodeA);
      const remainingNode = workspace.payload.root.children.find((n) => n.id === nodeB);
      assert.strictEqual(appliedNode?.status, 'equal');
      assert.strictEqual(appliedNode?.mergeable, false);
      assert.strictEqual(remainingNode?.status, 'changed');
      assert.strictEqual(remainingNode?.mergeable, true);
      assert.deepStrictEqual(workspace.listMergeableNodeIds(), [nodeB]);
      assert.strictEqual(workspace.payload.stats.mergeable, 1);
      assert.strictEqual(workspace.payload.stats.different, 1);

      const repeatPreview = await workspace.createPreviewForNodeIds([nodeA]);
      assert.strictEqual(repeatPreview.ok, false);
      if (!repeatPreview.ok) {
        assert.strictEqual(repeatPreview.diagnostics[0]?.code, 'CONFIG_COMPARE_UNKNOWN_SELECTION');
      }

      const p2 = await workspace.createPreviewForNodeIds([nodeB]);
      assert.strictEqual(p2.ok, true);
      if (!p2.ok) { return; }
      workspace.approvePreview(p2.preview.previewId);
      const exec2 = await workspace.executeApprovedPreview(p2.preview.previewId);
      assert.strictEqual(exec2.ok, true);
      assert.strictEqual(refreshCalls.count, 0);
      assert.deepStrictEqual(workspace.listMergeableNodeIds(), []);
      assert.strictEqual(workspace.payload.stats.mergeable, 0);
      assert.strictEqual(workspace.payload.stats.different, 0);
    });

    test('marks all selectedNodeIds applied when preview collapses multiple nodes into one operation', async () => {
      const refreshCalls = { count: 0 };
      const { workspace, nodeA, nodeB } = makeTwoNodeWorkspace({ refreshCalls, collapseIntoSingleOp: true });

      const preview = await workspace.createPreviewForNodeIds([nodeA, nodeB]);
      assert.strictEqual(preview.ok, true);
      if (!preview.ok) { return; }
      assert.strictEqual(preview.preview.operationCount, 1);
      workspace.approvePreview(preview.preview.previewId);

      const exec = await workspace.executeApprovedPreview(preview.preview.previewId);
      assert.strictEqual(exec.ok, true);
      assert.strictEqual(refreshCalls.count, 0);
      assert.deepStrictEqual(workspace.listMergeableNodeIds(), []);
      assert.strictEqual(workspace.payload.stats.mergeable, 0);
    });

    test('calls refreshWorkspace when refreshAfterExecute is explicitly true', async () => {
      const refreshCalls = { count: 0 };
      const { workspace, nodeA } = makeTwoNodeWorkspace({ refreshCalls });

      const preview = await workspace.createPreviewForNodeIds([nodeA]);
      assert.strictEqual(preview.ok, true);
      if (!preview.ok) { return; }
      workspace.approvePreview(preview.preview.previewId);

      const exec = await workspace.executeApprovedPreview(preview.preview.previewId, {
        refreshAfterExecute: true,
      });
      assert.strictEqual(exec.ok, true);
      if (!exec.ok) { return; }
      assert.strictEqual(exec.refreshed, true);
      assert.strictEqual(refreshCalls.count, 1);
      assert.strictEqual(workspace.payload.root.label, 'RefreshedRoot');
    });

    test('CAS guards block editing the same modified XML file twice without refresh, then succeed after refresh', async () => {
      const leftRoot = await makeTempDir('cas-defer-left-');
      const rightRoot = await makeTempDir('cas-defer-right-');
      const backupRoot = await makeTempDir('cas-defer-bkp-');
      const leftXml = buildCatalogXml(2, 'left', '11111111');
      const rightXml = buildCatalogXml(2, 'right', '11111111');
      const configXml = buildMiniConfigXml().replace('      <Catalog>Other</Catalog>\n', '');
      for (const root of [leftRoot, rightRoot]) {
        await fs.mkdir(path.join(root, 'Catalogs'), { recursive: true });
        await fs.writeFile(path.join(root, 'Configuration.xml'), configXml, 'utf8');
      }
      await fs.writeFile(path.join(leftRoot, 'Catalogs', 'Items.xml'), leftXml, 'utf8');
      await fs.writeFile(path.join(rightRoot, 'Catalogs', 'Items.xml'), rightXml, 'utf8');

      const cmp = await buildConfigurationCompare({ leftRootPath: leftRoot, rightRootPath: rightRoot, backupRootPath: backupRoot });
      const leaves = collectNodes(cmp.projection.root).filter((n) => n.mergeable && n.children.length === 0);
      assert.strictEqual(leaves.length, 2);

      const p1 = await cmp.workspace.createPreviewForNodeIds([leaves[0]!.id]);
      assert.strictEqual(p1.ok, true);
      if (!p1.ok) { return; }
      cmp.workspace.approvePreview(p1.preview.previewId);
      const exec1 = await cmp.workspace.executeApprovedPreview(p1.preview.previewId);
      assert.strictEqual(exec1.ok, true);
      if (!exec1.ok) { return; }
      assert.strictEqual(exec1.refreshed, false);

      // Second preview on the same modified XML file before refresh must fail CAS guard
      const stale = await cmp.workspace.createPreviewForNodeIds([leaves[1]!.id]);
      assert.strictEqual(stale.ok, false);
      if (!stale.ok) {
        assert.ok(
          stale.diagnostics[0]?.code === 'MERGE_PLAN_CONFLICT'
            || stale.diagnostics[0]?.code === 'MERGE_STALE_TARGET_HASH',
          `unexpected stale code: ${stale.diagnostics[0]?.code}`,
        );
      }

      // Explicit refresh allows merging the second edit cleanly
      const refreshed = await cmp.workspace.refresh();
      assert.strictEqual(refreshed.ok, true);
      const remaining = collectNodes(refreshed.payload.root).filter((n) => n.mergeable && n.children.length === 0);
      assert.strictEqual(remaining.length, 1);
      const p2 = await cmp.workspace.createPreviewForNodeIds([remaining[0]!.id]);
      assert.strictEqual(p2.ok, true);
      if (!p2.ok) { return; }
      cmp.workspace.approvePreview(p2.preview.previewId);
      const exec2 = await cmp.workspace.executeApprovedPreview(p2.preview.previewId);
      assert.strictEqual(exec2.ok, true);
    });
  });

  suite('Wave 1: large-merge performance optimizations', () => {
    test('buildRootObjectConfigurationContentBatch matches sequential mutations and handles add/rename/remove/empty', () => {
      const baseXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
        '  <Configuration uuid="11111111-1111-1111-1111-111111111111">',
        '    <Properties><Name>Test</Name></Properties>',
        '    <ChildObjects>',
        '      <Catalog>KeepMe</Catalog>',
        '      <Catalog>RenameMe</Catalog>',
        '      <Catalog>RemoveMe</Catalog>',
        '    </ChildObjects>',
        '  </Configuration>',
        '</MetaDataObject>',
      ].join('\n');

      const mutations: RootObjectConfigurationMutation[] = [
        ...Array.from({ length: 200 }, (_, i) => ({
          type: 'add' as const,
          rootTag: i % 2 === 0 ? 'Catalog' : 'Document',
          objectName: `Added_${i}`,
        })),
        { type: 'rename', rootTag: 'Catalog', objectName: 'RenameMe', newName: 'RenamedMe' },
        { type: 'remove', rootTag: 'Catalog', objectName: 'RemoveMe' },
      ];

      let sequential = baseXml;
      for (const m of mutations) {
        sequential = buildRootObjectConfigurationContent(sequential, m);
      }
      const batched = buildRootObjectConfigurationContentBatch(baseXml, mutations);
      assert.strictEqual(batched, sequential);

      // Removing last object removes ChildObjects; adding to XML without ChildObjects creates it
      const emptyBase = baseXml.replace(/    <ChildObjects>[\s\S]*?<\/ChildObjects>\n/, '');
      const addedToEmpty = buildRootObjectConfigurationContentBatch(emptyBase, [
        { type: 'add', rootTag: 'Catalog', objectName: 'First' },
      ]);
      assert.ok(addedToEmpty.includes('<Catalog>First</Catalog>'));
      const removedAll = buildRootObjectConfigurationContentBatch(addedToEmpty, [
        { type: 'remove', rootTag: 'Catalog', objectName: 'First' },
      ]);
      assert.ok(!removedAll.includes('<ChildObjects'));

      assert.throws(
        () => buildRootObjectConfigurationContentBatch('', [{ type: 'add', rootTag: 'Catalog', objectName: 'X' }]),
        /empty or invalid/,
      );
      assert.throws(
        () => buildRootObjectConfigurationContentBatch(emptyBase, [{ type: 'rename', rootTag: 'Catalog', objectName: 'Missing', newName: 'Y' }]),
        /not registered/,
      );
    });

    test('capturedFileWriteHash matches strict canonical base64 semantics across edge cases', () => {
      const sha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex');
      const buf = Buffer.from('Hello, Привет, 1C! \x00\xff\xfe', 'utf8');
      const canonical = buf.toString('base64');
      assert.strictEqual(capturedFileWriteHash(canonical), sha256(buf));
      assert.strictEqual(capturedFileWriteHash(''), sha256(Buffer.alloc(0)));
      // Non-empty valid 1-byte and 2-byte padding cases
      assert.strictEqual(capturedFileWriteHash(Buffer.from([0xab]).toString('base64')), sha256(Buffer.from([0xab])));
      assert.strictEqual(capturedFileWriteHash(Buffer.from([0xab, 0xcd]).toString('base64')), sha256(Buffer.from([0xab, 0xcd])));
      // Non-canonical trailing padding bits must be rejected
      assert.strictEqual(capturedFileWriteHash('AB=='), undefined); // 'B' has non-zero trailing bits for 2-char ==
      assert.strictEqual(capturedFileWriteHash('AAB='), undefined); // 'B' has non-zero trailing bits for 3-char =
      // Whitespace, missing padding, invalid chars
      assert.strictEqual(capturedFileWriteHash(` ${canonical}`), undefined);
      assert.strictEqual(capturedFileWriteHash(`${canonical}\n`), undefined);
      assert.strictEqual(capturedFileWriteHash(Buffer.from([0xab]).toString('base64').replace(/=+$/, '')), undefined);
      assert.strictEqual(capturedFileWriteHash('not!base64=='), undefined);
      assert.strictEqual(capturedFileWriteHash('AA='), undefined);
      assert.strictEqual(capturedFileWriteHash('A==='), undefined);
      assert.strictEqual(capturedFileWriteHash('===='), undefined);
      assert.strictEqual(capturedFileWriteHash('A=AA'), undefined);

      // Contract validation rejects mismatched newHash and accepts valid canonical payload
      const okContract = validateCapturedFileWriteContract({
        targetUri: 'file:///left/a.txt',
        expectedOldHash: 'a'.repeat(64),
        newHash: capturedFileWriteHash(canonical),
        previewPath: 'a.txt',
        previewEffect: 'replace',
        fileWrite: {
          contentBase64: canonical,
          witnesses: [{ sourceId: 'right-source', relativePath: 'a.txt', expectedHash: 'b'.repeat(64), kind: 'file' }],
        },
      }, new Set(['right-source']));
      assert.deepStrictEqual(okContract, []);

      const badPadding = validateCapturedFileWriteContract({
        targetUri: 'file:///left/a.txt',
        expectedOldHash: 'a'.repeat(64),
        newHash: 'b'.repeat(64),
        previewPath: 'a.txt',
        previewEffect: 'replace',
        fileWrite: {
          contentBase64: 'AB==',
          witnesses: [],
        },
      });
      assert.ok(badPadding.some((msg) => msg.includes('canonical base64')));
    });

    test('capturedFileWriteHash validates multi-MB base64 payloads without stack overflow', () => {
      const sha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex');
      const baseSize = 12 * 1024 * 1024;
      for (const extra of [0, 1, 2]) {
        const buf = Buffer.alloc(baseSize + extra, 0x5a);
        const encoded = buf.toString('base64');
        assert.strictEqual(capturedFileWriteHash(encoded), sha256(buf), `valid ${buf.length}-byte buffer failed`);
      }
      const valid16Mb = Buffer.alloc(baseSize, 0x5a).toString('base64');
      const mid = valid16Mb.length >> 1;
      for (const badChar of ['=', ' ', '\u0100']) {
        const corrupted = valid16Mb.slice(0, mid) + badChar + valid16Mb.slice(mid + 1);
        assert.strictEqual(capturedFileWriteHash(corrupted), undefined, `corrupted char ${JSON.stringify(badChar)} must fail`);
      }
      assert.strictEqual(capturedFileWriteHash(valid16Mb.slice(0, -4) + 'AB=='), undefined);
      assert.strictEqual(capturedFileWriteHash(valid16Mb.slice(0, -4) + 'AAB='), undefined);
      assert.strictEqual(capturedFileWriteHash(valid16Mb.slice(0, -4) + '===='), undefined);
      assert.strictEqual(capturedFileWriteHash(valid16Mb.slice(0, -4) + 'A==='), undefined);
      assert.strictEqual(capturedFileWriteHash(valid16Mb.slice(0, -4) + 'A=AA'), undefined);
    });

    test('cloneMergeOperation reuses frozen availableMetadataReferences without copying', () => {
      const refs = Object.freeze(Array.from({ length: 1000 }, (_, i) => `Catalog.Item${i}`));
      const op = {
        operationId: 'xml:1:node',
        kind: 'xmlNodeReplace' as const,
        sourceId: 'right-source',
        snapshotId: 'snap-1',
        nodeId: 'node-1',
        xmlPatch: makePatch({ pointer: '/MetaDataObject[0]/Catalog[0]' }),
      };
      (op.xmlPatch as XmlPatchPayload).semanticContext = { availableMetadataReferences: refs };
      const cloned = cloneMergeOperation(op);
      assert.strictEqual(cloned.xmlPatch?.semanticContext?.availableMetadataReferences, refs);
    });

    test('validateMergePreflight handles 2,000+ operations in linear time and catches mismatches', () => {
      const leftRoot = '/virtual/left';
      const rightRoot = '/virtual/right';
      const session = makeSession(leftRoot, rightRoot);
      const count = 2000;
      const candidates: MergeCandidate[] = Array.from({ length: count }, (_, i) => {
        const fileUri = pathToFileURL(path.resolve(leftRoot, `Catalogs/Obj${i}.xml`)).toString();
        const rightUri = pathToFileURL(path.resolve(rightRoot, `Catalogs/Obj${i}.xml`)).toString();
        return {
          kind: 'fileCopy' as const,
          sourceId: 'right-source',
          snapshotId: 'snap-1',
          nodeId: `node-${i}`,
          targetUri: fileUri,
          expectedOldHash: 'a'.repeat(64),
          newHash: 'b'.repeat(64),
          fileOperation: {
            kind: 'fileCopy' as const,
            sourcePath: rightUri,
            targetPath: fileUri,
            expectedOldHash: 'a'.repeat(64),
            sourceHash: 'b'.repeat(64),
            destructive: false,
          },
        };
      });
      const currentTargetHashes = Object.fromEntries(candidates.map((c) => [c.targetUri!, c.expectedOldHash!]));
      const prev = createMergePreview({
        session,
        previewId: 'bulk-preflight',
        targetSourceId: 'left-source',
        snapshotIds: { left: 'snap-left', right: 'snap-1' },
        createdAt: '2026-12-24T00:00:00.000Z',
        candidates,
        currentTargetHashes,
      });
      assert.strictEqual(prev.ok, true);
      if (!prev.ok) { return; }
      session.approvePreview('bulk-preflight');
      const backupPlan: BackupPlan = {
        previewId: 'bulk-preflight',
        strategy: 'copyBeforeWrite',
        items: prev.preview.operations.map((op, i) => ({
          operationId: op.operationId,
          targetUri: op.targetUri!,
          expectedOldHash: op.expectedOldHash!,
          backupUri: `file:///backups/${i}.bak`,
        })),
      };
      const rollbackPlan = {
        previewId: 'bulk-preflight',
        strategy: 'restoreBackups' as const,
        items: prev.preview.operations.map((op, i) => ({
          operationId: op.operationId,
          targetUri: op.targetUri!,
          backupUri: `file:///backups/${i}.bak`,
          restoreHash: op.expectedOldHash!,
        })),
      };
      const t0 = performance.now();
      const preflight = validateMergePreflight({
        session,
        previewId: 'bulk-preflight',
        approvedPreviewId: 'bulk-preflight',
        currentTargetHashes,
        backupPlan,
        rollbackPlan,
      });
      const dt = performance.now() - t0;
      assert.strictEqual(preflight.ok, true);
      assert.ok(dt < 500, `validateMergePreflight took ${dt.toFixed(1)}ms for ${count} ops (expected O(N) < 500ms)`);

      // Mismatch detection must still work
      const brokenBackup = {
        ...backupPlan,
        items: backupPlan.items.map((item, i) => (i === 1500 ? { ...item, expectedOldHash: 'f'.repeat(64) } : item)),
      };
      const bad = validateMergePreflight({
        session,
        previewId: 'bulk-preflight',
        approvedPreviewId: 'bulk-preflight',
        currentTargetHashes,
        backupPlan: brokenBackup,
        rollbackPlan,
      });
      assert.strictEqual(bad.ok, false);
      assert.ok(bad.diagnostics.some((d) => d.code === 'MERGE_BACKUP_PLAN_INCOMPLETE'));
    });

    test('verifyCapturedFileWriteWitnesses deduplicates shared witnesses across operations and catches contradictions', async () => {
      const leftRoot = await makeTempDir('wit-dedup-left-');
      const rightRoot = await makeTempDir('wit-dedup-right-');
      const session = makeSession(leftRoot, rightRoot);
      const sharedContent = '<Shared>ok</Shared>';
      await fs.writeFile(path.join(rightRoot, 'Configuration.xml'), sharedContent, 'utf8');
      const sharedHash = hashText(sharedContent);

      const operations = Array.from({ length: 40 }, (_, i) => ({
        operationId: `op-${i}`,
        kind: 'fileWrite' as const,
        sourceId: 'right-source',
        snapshotId: 'snap-1',
        nodeId: `node-${i}`,
        targetUri: pathToFileURL(path.join(leftRoot, `File${i}.xml`)).toString(),
        expectedOldHash: 'missing',
        newHash: capturedFileWriteHash(Buffer.from(`<F>${i}</F>`).toString('base64'))!,
        fileWrite: {
          contentBase64: Buffer.from(`<F>${i}</F>`).toString('base64'),
          witnesses: [{ sourceId: 'right-source', relativePath: 'Configuration.xml', expectedHash: sharedHash, kind: 'file' as const }],
        },
      }));

      let readCount = 0;
      const fsPromisesCjs = require('fs/promises') as typeof fs;
      const origOpen = fsPromisesCjs.open;
      const origReadFile = fsPromisesCjs.readFile;
      fsPromisesCjs.open = (async (p: any, ...args: any[]) => {
        if (typeof p === 'string' && p.endsWith('Configuration.xml')) { readCount += 1; }
        return (origOpen as any).call(fsPromisesCjs, p, ...args);
      }) as typeof fs.open;
      fsPromisesCjs.readFile = (async (p: any, ...args: any[]) => {
        if (typeof p === 'string' && p.endsWith('Configuration.xml')) { readCount += 1; }
        return (origReadFile as any).call(fsPromisesCjs, p, ...args);
      }) as typeof fs.readFile;
      try {
        const res = await verifyCapturedFileWriteWitnesses(operations, session, 'left-source');
        assert.strictEqual(res.failures.length, 0);
        assert.strictEqual(readCount, 1, `expected shared Configuration.xml witness to be read once, got ${readCount}`);
      } finally {
        fsPromisesCjs.open = origOpen;
        fsPromisesCjs.readFile = origReadFile;
      }

      // Contradictory witness across two different operations must fail closed
      const conflictingOps = [
        operations[0]!,
        {
          ...operations[1]!,
          fileWrite: {
            ...operations[1]!.fileWrite,
            witnesses: [{ sourceId: 'right-source', relativePath: 'Configuration.xml', expectedHash: '0'.repeat(64), kind: 'file' as const }],
          },
        },
      ];
      const conflictRes = await verifyCapturedFileWriteWitnesses(conflictingOps, session, 'left-source');
      assert.ok(conflictRes.failures.length > 0, 'contradictory witnesses across operations must fail');
    });

    test('buildMergeMutationPlan deduplicates nested ensureDirectory steps with Set lookup', () => {
      const rootPath = path.resolve('/virtual/root');
      const actions = Array.from({ length: 100 }, (_, i) => {
        const targetPath = path.join(rootPath, 'Catalogs', `Obj${i}`, 'Forms', 'Main', 'Ext', 'Form.xml');
        return {
          targetPath,
          targetUri: pathToFileURL(targetPath).toString(),
          operations: [{ operationId: `op-${i}`, kind: 'fileWrite' as const, sourceId: 'right-source', snapshotId: 'snap-1', nodeId: `n-${i}` }],
          before: { state: 'missing' as const },
          kind: 'writeFile' as const,
          contentBase64: Buffer.from('<Form/>').toString('base64'),
          backupPaths: [],
        };
      });
      const plan = buildMergeMutationPlan(rootPath, actions);
      const ensured = plan.steps.filter((s) => s.type === 'ensureDirectory').map((s) => s.targetPath.toLowerCase());
      assert.strictEqual(ensured.length, new Set(ensured).size, 'ensureDirectory steps must be deduplicated');
      // Shared Catalogs dir must appear exactly once
      assert.strictEqual(ensured.filter((d) => d === path.join(rootPath, 'Catalogs').toLowerCase()).length, 1);
    });

    test('PreviewStore preserves frozen primitive arrays while cloning mutable arrays and frozen object arrays', () => {
      const session = CompareSession.create({
        sessionId: 'preview-store-frozen-test',
        createdAt: '2026-12-25T10:00:00.000Z',
        sources: [
          { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'Left', rootUri: 'file:///left', writable: true },
          { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'Right', rootUri: 'file:///right', writable: false },
        ],
      });
      session.registerSnapshot({
        snapshotId: 'snap-left', sourceId: 'left-source', snapshotRoot: 'file:///left', origin: 'file:///left',
        createdAt: '2026-12-25T10:00:00.000Z', retentionUntil: '2026-12-25T12:00:00.000Z',
        sourceRevision: 'l', readOnly: false, cleanupPolicy: 'manual', contentHash: 'l',
      });
      session.registerSnapshot({
        snapshotId: 'snap-right', sourceId: 'right-source', snapshotRoot: 'file:///right', origin: 'file:///right',
        createdAt: '2026-12-25T10:00:00.000Z', retentionUntil: '2026-12-25T12:00:00.000Z',
        sourceRevision: 'r', readOnly: true, cleanupPolicy: 'manual', contentHash: 'r',
      });

      const frozenRefs = Object.freeze(['Catalog.A', 'Catalog.B', 1, true, null]);
      const frozenObjs = Object.freeze([{ mutable: 'orig' }]);
      const mutableArr = ['x', 'y'];

      const created = session.createPreview({
        previewId: 'prev-frozen',
        targetSourceId: 'left-source',
        snapshotIds: { left: 'snap-left', right: 'snap-right' },
        createdAt: '2026-12-25T10:00:00.000Z',
        summary: 'test',
        payload: { frozenRefs, frozenObjs, mutableArr },
      });

      const p1 = created.payload as { frozenRefs: readonly unknown[]; frozenObjs: Array<{ mutable: string }>; mutableArr: string[] };
      assert.strictEqual(p1.frozenRefs, frozenRefs, 'createPreview must reuse frozen primitive array reference');
      assert.strictEqual(Object.isFrozen(p1.frozenRefs), true);
      p1.frozenObjs[0]!.mutable = 'tampered';
      p1.mutableArr.push('z');

      const approved = session.approvePreview('prev-frozen');
      const p2 = approved.payload as typeof p1;
      assert.strictEqual(p2.frozenRefs, frozenRefs, 'approvePreview must reuse frozen primitive array reference');
      assert.strictEqual(p2.frozenObjs[0]!.mutable, 'orig', 'frozen array with mutable object must be deep-cloned');
      assert.deepStrictEqual(p2.mutableArr, ['x', 'y'], 'non-frozen array must be cloned');

      const execPreview = session.requireExecutablePreview('prev-frozen');
      assert.strictEqual((execPreview.payload as typeof p1).frozenRefs, frozenRefs);

      assert.strictEqual(session.canExecutePreview('prev-frozen'), true);
      assert.strictEqual(session.getPreviewTargetSourceId('prev-frozen'), 'left-source');
      assert.strictEqual(session.getPreviewTargetSourceId('missing-preview'), undefined);

      const executed = session.markPreviewExecuted('prev-frozen');
      assert.strictEqual((executed.payload as typeof p1).frozenRefs, frozenRefs);
    });

    test('createMergePreview + approvePreview + validateMergePreflight preserve frozen 25k availableMetadataReferences across 2,000 XML ops', () => {
      const session = CompareSession.create({
        sessionId: 'preflight-frozen-scale',
        createdAt: '2026-12-25T10:00:00.000Z',
        sources: [
          { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'Left', rootUri: 'file:///left', writable: true },
          { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'Right', rootUri: 'file:///right', writable: false },
        ],
      });
      session.registerSnapshot({
        snapshotId: 'snap-left', sourceId: 'left-source', snapshotRoot: 'file:///left', origin: 'file:///left',
        createdAt: '2026-12-25T10:00:00.000Z', retentionUntil: '2026-12-25T12:00:00.000Z',
        sourceRevision: 'l', readOnly: false, cleanupPolicy: 'manual', contentHash: 'l',
      });
      session.registerSnapshot({
        snapshotId: 'snap-right', sourceId: 'right-source', snapshotRoot: 'file:///right', origin: 'file:///right',
        createdAt: '2026-12-25T10:00:00.000Z', retentionUntil: '2026-12-25T12:00:00.000Z',
        sourceRevision: 'r', readOnly: true, cleanupPolicy: 'manual', contentHash: 'r',
      });
      const refs = Object.freeze(Array.from({ length: 25000 }, (_, i) => `Catalog.Obj${i}`));
      const oldHash = 'a'.repeat(64);
      const newHash = 'b'.repeat(64);
      const currentTargetHashes: Record<string, string> = {};
      const candidates: MergeCandidate[] = Array.from({ length: 2000 }, (_, i) => {
        const targetUri = `file:///left/Catalogs/Obj${i}.xml`;
        currentTargetHashes[targetUri] = oldHash;
        const xmlPatch = makePatch({
          filePath: targetUri,
          pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Comment[0]',
          expectedOldHash: oldHash,
          newHash,
          replacementXml: '<Comment>New</Comment>',
        });
        xmlPatch.semanticContext = { availableMetadataReferences: refs };
        return {
          kind: 'xmlNodeReplace',
          sourceId: 'right-source',
          snapshotId: 'snap-right',
          nodeId: `node-${i}`,
          targetUri,
          expectedOldHash: oldHash,
          newHash,
          xmlPatch,
        };
      });
      const previewRes = createMergePreview({
        session,
        previewId: 'prev-frozen-scale',
        targetSourceId: 'left-source',
        snapshotIds: { left: 'snap-left', right: 'snap-right' },
        createdAt: '2026-12-25T10:00:00.000Z',
        candidates,
        currentTargetHashes,
      });
      assert.strictEqual(previewRes.ok, true);
      if (!previewRes.ok) { return; }
      assert.strictEqual(previewRes.preview.operations[0]!.xmlPatch?.semanticContext?.availableMetadataReferences, refs);
      session.approvePreview('prev-frozen-scale');
      const backupPlan: BackupPlan = {
        previewId: 'prev-frozen-scale',
        strategy: 'copyBeforeWrite',
        items: previewRes.preview.operations.map((op) => ({
          operationId: op.operationId,
          targetUri: op.targetUri!,
          backupUri: `file:///backups/${encodeURIComponent(op.operationId)}.bak`,
          expectedOldHash: op.expectedOldHash!,
        })),
      };
      const rollbackPlan = {
        previewId: 'prev-frozen-scale',
        strategy: 'restoreBackups' as const,
        items: backupPlan.items.map((item) => ({
          operationId: item.operationId,
          targetUri: item.targetUri,
          backupUri: item.backupUri,
          restoreHash: item.expectedOldHash,
        })),
      };
      const preflight = validateMergePreflight({
        session,
        previewId: 'prev-frozen-scale',
        approvedPreviewId: 'prev-frozen-scale',
        currentTargetHashes,
        backupPlan,
        rollbackPlan,
      });
      assert.strictEqual(preflight.ok, true);
      assert.strictEqual(preflight.operations[0]!.xmlPatch?.semanticContext?.availableMetadataReferences, refs);
      assert.strictEqual(preflight.operations[1999]!.xmlPatch?.semanticContext?.availableMetadataReferences, refs);
    });

    test('validateMergePreflight and verifyCapturedFileWriteWitnesses never read session.state', async () => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-session-state-hotloop-'));
      try {
        const leftRoot = path.join(tmp, 'left');
        const rightRoot = path.join(tmp, 'right');
        await fs.mkdir(leftRoot, { recursive: true });
        await fs.mkdir(rightRoot, { recursive: true });
        const witnessBytes = Buffer.from('<MetaDataObject/>', 'utf8');
        const witnessHash = createHash('sha256').update(witnessBytes).digest('hex');
        await fs.writeFile(path.join(rightRoot, 'Configuration.xml'), witnessBytes);

        const session = makeSession(leftRoot, rightRoot);
        const xmlPayload = '<Comment>New</Comment>';
        const fileBytes = Buffer.from('hello world', 'utf8');
        const fileBase64 = fileBytes.toString('base64');
        const fileHash = createHash('sha256').update(fileBytes).digest('hex');
        const oldHash = 'a'.repeat(64);
        const newHash = 'b'.repeat(64);
        const currentTargetHashes: Record<string, string> = {};
        const candidates: MergeCandidate[] = [];

        for (let i = 0; i < 50; i += 1) {
          const xmlUri = pathToFileURL(path.join(leftRoot, `Cat${i}.xml`)).toString();
          currentTargetHashes[xmlUri] = oldHash;
          const xmlPatch = makePatch({
            filePath: xmlUri,
            pointer: '/MetaDataObject[0]/Catalog[0]/Properties[0]/Comment[0]',
            expectedOldHash: oldHash,
            newHash,
            replacementXml: xmlPayload,
            semanticKind: 'metadataXml',
          });
          xmlPatch.sourceWitnesses = [{ sourceId: 'right-source', relativePath: 'Configuration.xml', expectedHash: witnessHash, kind: 'file' }];
          candidates.push({
            kind: 'xmlNodeReplace',
            sourceId: 'right-source',
            snapshotId: 'snap-1',
            nodeId: `xml-${i}`,
            targetUri: xmlUri,
            expectedOldHash: oldHash,
            newHash,
            xmlPatch,
          });

          const fileUri = pathToFileURL(path.join(leftRoot, `File${i}.txt`)).toString();
          currentTargetHashes[fileUri] = MISSING_TARGET_HASH;
          candidates.push({
            kind: 'fileWrite',
            sourceId: 'right-source',
            snapshotId: 'snap-1',
            nodeId: `fw-${i}`,
            targetUri: fileUri,
            expectedOldHash: MISSING_TARGET_HASH,
            newHash: fileHash,
            previewPath: `File${i}.txt`,
            previewEffect: 'create',
            fileWrite: {
              contentBase64: fileBase64,
              witnesses: [{ sourceId: 'right-source', relativePath: 'Configuration.xml', expectedHash: witnessHash, kind: 'file' }],
            },
          });
        }

        const previewRes = createMergePreview({
          session,
          previewId: 'prev-no-state',
          targetSourceId: 'left-source',
          snapshotIds: { left: 'snap-left', right: 'snap-1' },
          createdAt: '2026-12-25T10:00:00.000Z',
          candidates,
          currentTargetHashes,
        });
        assert.strictEqual(previewRes.ok, true, JSON.stringify(!previewRes.ok ? previewRes.diagnostics : []));
        if (!previewRes.ok) { return; }
        session.approvePreview('prev-no-state');

        const backupPlan: BackupPlan = {
          previewId: 'prev-no-state',
          strategy: 'copyBeforeWrite',
          items: previewRes.preview.operations.map((op) => ({
            operationId: op.operationId,
            targetUri: op.targetUri!,
            backupUri: pathToFileURL(path.join(tmp, `${encodeURIComponent(op.operationId)}.bak`)).toString(),
            expectedOldHash: op.expectedOldHash!,
          })),
        };
        const rollbackPlan = {
          previewId: 'prev-no-state',
          strategy: 'restoreBackups' as const,
          items: backupPlan.items.map((item) => ({
            operationId: item.operationId,
            targetUri: item.targetUri,
            backupUri: item.backupUri,
            restoreHash: item.expectedOldHash,
          })),
        };

        // Spy on session.state getter — must NEVER be read by validateMergePreflight or verifyCapturedFileWriteWitnesses
        const origDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), 'state')!;
        let stateReads = 0;
        Object.defineProperty(session, 'state', {
          configurable: true,
          get() {
            stateReads += 1;
            return origDesc.get!.call(this);
          },
        });
        try {
          const preflight = validateMergePreflight({
            session,
            previewId: 'prev-no-state',
            approvedPreviewId: 'prev-no-state',
            currentTargetHashes,
            backupPlan,
            rollbackPlan,
          });
          assert.strictEqual(preflight.ok, true);
          assert.strictEqual(stateReads, 0, `validateMergePreflight must not read session.state (got ${stateReads})`);

          const witnessRes = await verifyCapturedFileWriteWitnesses(preflight.operations, session, 'left-source');
          assert.strictEqual(witnessRes.failures.length, 0);
          assert.strictEqual(stateReads, 0, `verifyCapturedFileWriteWitnesses must not read session.state (got ${stateReads})`);

          const sources = session.getSources();
          sources[0]!.displayName = 'tampered';
          assert.strictEqual(session.getSources()[0]!.displayName, 'left');
          const snapshots = session.getSnapshots();
          snapshots[0]!.contentHash = 'tampered';
          assert.strictEqual(session.getSnapshots()[0]!.contentHash, 'left-hash');
          const sourceIds = session.getSourceIds();
          sourceIds.add('injected');
          assert.strictEqual(session.getSourceIds().has('injected'), false);
          assert.strictEqual(stateReads, 0, 'lightweight accessors must not read session.state');
        } finally {
          delete (session as unknown as { state?: unknown }).state;
        }
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    });

    test('select-all merge copies rightOnly parent and nested Subsystems cleanly without MERGE_OVERLAPPING_TARGETS', async () => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-nested-subsystem-merge-'));
      try {
        const leftRoot = path.join(tmp, 'left');
        const rightRoot = path.join(tmp, 'right');
        const backupsRoot = path.join(tmp, 'backups');
        const writeXml = async (root: string, rel: string, content: string): Promise<void> => {
          const full = path.join(root, rel);
          await fs.mkdir(path.dirname(full), { recursive: true });
          await fs.writeFile(full, content, 'utf8');
        };
        const cfgXml = (subs: readonly string[]): string =>
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">' +
          '<Configuration uuid="11111111-1111-1111-1111-111111111111">' +
          '<Properties><Name>TestCfg</Name></Properties>' +
          `<ChildObjects>${subs.map((s) => `<Subsystem>${s}</Subsystem>`).join('')}</ChildObjects>` +
          '</Configuration></MetaDataObject>\n';
        const subXml = (name: string, uuid: string, children: readonly string[] = []): string =>
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">' +
          `<Subsystem uuid="${uuid}">` +
          `<Properties><Name>${name}</Name><Content/></Properties>` +
          `<ChildObjects>${children.map((c) => `<Subsystem>${c}</Subsystem>`).join('')}</ChildObjects>` +
          '</Subsystem></MetaDataObject>\n';

        await writeXml(leftRoot, 'Configuration.xml', cfgXml(['Shared']));
        await writeXml(leftRoot, 'Subsystems/Shared.xml', subXml('Shared', '22222222-2222-2222-2222-222222222222'));

        await writeXml(rightRoot, 'Configuration.xml', cfgXml(['Shared', 'Parent']));
        await writeXml(rightRoot, 'Subsystems/Shared.xml', subXml('Shared', '22222222-2222-2222-2222-222222222222', ['AddedChild']));
        await writeXml(rightRoot, 'Subsystems/Shared/Subsystems/AddedChild.xml', subXml('AddedChild', '33333333-3333-3333-3333-333333333333', ['AddedGrandChild']));
        await writeXml(rightRoot, 'Subsystems/Shared/Subsystems/AddedChild/Subsystems/AddedGrandChild.xml', subXml('AddedGrandChild', '44444444-4444-4444-4444-444444444444'));

        await writeXml(rightRoot, 'Subsystems/Parent.xml', subXml('Parent', '55555555-5555-5555-5555-555555555555', ['Child', 'Leaf']));
        await writeXml(rightRoot, 'Subsystems/Parent/Subsystems/Child.xml', subXml('Child', '66666666-6666-6666-6666-666666666666', ['GrandChild']));
        await writeXml(rightRoot, 'Subsystems/Parent/Subsystems/Child/Subsystems/GrandChild.xml', subXml('GrandChild', '77777777-7777-7777-7777-777777777777'));
        await writeXml(rightRoot, 'Subsystems/Parent/Subsystems/Leaf.xml', subXml('Leaf', '88888888-8888-8888-8888-888888888888'));

        const compare = await buildConfigurationCompare({
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          backupRootPath: backupsRoot,
        });
        const ws = compare.workspace;
        const execIds = ws.listMergeableNodeIds();
        const summary = summarizeCanonicalSelection(ws.payload.root, execIds);
        const del = new Set(summary.deletionNodeIds);
        const rep = new Set(summary.replacementNodeIds);
        const uiSelectAllIds = execIds.filter((id) => !del.has(id) && !rep.has(id));

        const previewRes = await ws.createPreviewForNodeIds(uiSelectAllIds);
        assert.strictEqual(previewRes.ok, true, JSON.stringify(!previewRes.ok ? previewRes.diagnostics : []));
        if (!previewRes.ok) { return; }

        const approveRes = ws.approvePreview(previewRes.preview.previewId);
        assert.strictEqual(approveRes.ok, true);

        const execRes = await ws.executeApprovedPreview(previewRes.preview.previewId, {
          destructiveConfirmed: true,
          refreshAfterExecute: false,
        });
        assert.strictEqual(execRes.ok, true, JSON.stringify(execRes.result?.failed ?? execRes.diagnostics));
        assert.strictEqual(execRes.result?.failed.length, 0);

        for (const rel of [
          'Subsystems/Parent.xml',
          'Subsystems/Parent/Subsystems/Child.xml',
          'Subsystems/Parent/Subsystems/Child/Subsystems/GrandChild.xml',
          'Subsystems/Parent/Subsystems/Leaf.xml',
          'Subsystems/Shared/Subsystems/AddedChild/Subsystems/AddedGrandChild.xml',
        ]) {
          await fs.access(path.join(leftRoot, rel));
        }
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    });
  });

  test('exportMergeBackupArtifacts exports 40+ nested backups cleanly and reports createdArtifacts on partial failure', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-export-backups-'));
    try {
      const leftRoot = path.join(tmp, 'left');
      const rightRoot = path.join(tmp, 'right');
      const backupRoot = path.join(tmp, 'backups');
      await fs.mkdir(leftRoot, { recursive: true });
      await fs.mkdir(rightRoot, { recursive: true });
      await fs.mkdir(backupRoot, { recursive: true });

      const count = 48;
      const items: BackupPlan['items'][number][] = [];
      const snapshots = new Map<string, MergePathSnapshot>();
      const expectedContent = new Map<string, string>();
      for (let i = 0; i < count; i++) {
        const sub = `Group${i % 6}`;
        const opId = `op-${i}`;
        const text = `backup-payload-${i}`;
        const bytes = Buffer.from(text, 'utf8');
        const hash = createHash('sha256').update(bytes).digest('hex');
        const targetPath = path.join(leftRoot, sub, `f${i}.xml`);
        const backupPath = path.join(backupRoot, sub, `f${i}.xml`);
        items.push({
          operationId: opId,
          targetUri: pathToFileURL(targetPath).toString(),
          backupUri: pathToFileURL(backupPath).toString(),
          expectedOldHash: hash,
        });
        snapshots.set(opId, {
          state: 'file',
          type: 'file',
          relativePath: `${sub}/f${i}.xml`,
          size: bytes.length,
          mtimeMs: 0,
          hash,
          mergeHash: hash,
          mutationFingerprint: hash,
          contentBase64: bytes.toString('base64'),
        } as MergePathSnapshot);
        expectedContent.set(backupPath, text);
      }

      const exported = await exportMergeBackupArtifacts({
        backupPlan: { previewId: 'p1', strategy: 'copyBeforeWrite', items },
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        snapshotsByOperationId: snapshots,
      });
      assert.strictEqual(exported.length, count);
      for (const [backupPath, text] of expectedContent.entries()) {
        assert.strictEqual(await fs.readFile(backupPath, 'utf8'), text);
      }

      // Partial failure reports MergeBackupArtifactExportError with createdArtifacts
      const failRoot = path.join(tmp, 'backups-fail');
      await fs.mkdir(failRoot, { recursive: true });
      const failItems = items.slice(0, 20).map((it, i) => ({
        ...it,
        backupUri: pathToFileURL(path.join(failRoot, `Group${i % 3}`, `f${i}.xml`)).toString(),
      }));
      const failSnapshots = new Map(snapshots);
      failSnapshots.set(failItems[10]!.operationId, {
        ...failSnapshots.get(failItems[10]!.operationId)!,
        contentBase64: undefined,
      } as unknown as MergePathSnapshot);
      await assert.rejects(
        exportMergeBackupArtifacts({
          backupPlan: { previewId: 'p2', strategy: 'copyBeforeWrite', items: failItems },
          leftRootPath: leftRoot,
          rightRootPath: rightRoot,
          snapshotsByOperationId: failSnapshots,
        }),
        (err: unknown) => err instanceof MergeBackupArtifactExportError && err.createdArtifacts.length > 0 && err.createdArtifacts.length < failItems.length,
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  test('resolveCapturedFileWriteOperation reuses verifiedFileWriteHashes and still rejects missing or mismatched hashes', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-fw-reuse-'));
    try {
      const leftRoot = path.join(tmp, 'left');
      await fs.mkdir(leftRoot, { recursive: true });
      const targetPath = path.join(leftRoot, 'item.xml');
      const oldBytes = Buffer.from('<Old/>', 'utf8');
      const newBytes = Buffer.from('<New/>', 'utf8');
      await fs.writeFile(targetPath, oldBytes);
      const oldHash = createHash('sha256').update(oldBytes).digest('hex');
      const newHash = createHash('sha256').update(newBytes).digest('hex');
      const targetUri = pathToFileURL(targetPath).toString();
      const backupUri = pathToFileURL(path.join(tmp, 'backups', 'item.xml')).toString();
      const op = {
        operationId: 'fw-1',
        nodeId: 'n1',
        kind: 'fileWrite' as const,
        sourceId: 'right',
        snapshotId: 'snap-1',
        targetUri,
        expectedOldHash: oldHash,
        newHash,
        previewPath: 'item.xml',
        previewEffect: 'replace' as const,
        fileWrite: {
          contentBase64: newBytes.toString('base64'),
          witnesses: [],
        },
      };
      const backupPlan: BackupPlan = {
        previewId: 'p-fw',
        strategy: 'copyBeforeWrite',
        items: [{ operationId: 'fw-1', targetUri, backupUri, expectedOldHash: oldHash }],
      };

      const reused = await resolveCapturedFileWriteOperation(
        op as Parameters<typeof resolveCapturedFileWriteOperation>[0],
        backupPlan,
        pathToFileURL(leftRoot).toString(),
        targetPath,
        undefined,
        new Map([['fw-1', newHash]]),
      );
      assert.ok('resolved' in reused, JSON.stringify(reused));

      const badHashOp = {
        ...op,
        fileWrite: { contentBase64: '!!!not-base64!!!', witnesses: [] },
      };
      const rejectedNoCache = await resolveCapturedFileWriteOperation(
        badHashOp as Parameters<typeof resolveCapturedFileWriteOperation>[0],
        backupPlan,
        pathToFileURL(leftRoot).toString(),
        targetPath,
      );
      assert.ok('failure' in rejectedNoCache);

      const rejectedMismatchCache = await resolveCapturedFileWriteOperation(
        badHashOp as Parameters<typeof resolveCapturedFileWriteOperation>[0],
        backupPlan,
        pathToFileURL(leftRoot).toString(),
        targetPath,
        undefined,
        new Map([['fw-1', '0'.repeat(64)]]),
      );
      assert.ok('failure' in rejectedMismatchCache);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  test('resolveMergePathBoundary with shared context caches ancestor dirs and still blocks symlink, journal, and escape paths', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-boundary-ctx-'));
    try {
      const root = path.join(tmp, 'cfg');
      const nested = path.join(root, 'Catalogs', 'Items', 'Ext');
      await fs.mkdir(nested, { recursive: true });
      const ctx = await createMergePathBoundaryContext(root);

      for (let i = 0; i < 40; i++) {
        const res = await resolveMergePathBoundary(root, path.join(nested, `file-${i}.xml`), false, ctx);
        assert.ok('canonicalTarget' in res, JSON.stringify(res));
      }

      const journalTarget = path.join(root, '.cdt-journal', 'op', 'journal.json');
      const journalRes = await resolveMergePathBoundary(root, journalTarget, false, ctx);
      assert.ok('failure' in journalRes && journalRes.failure.code === 'MERGE_JOURNAL_NAMESPACE_FORBIDDEN');

      const escapeTarget = path.join(root, '..', 'outside.xml');
      const escapeRes = await resolveMergePathBoundary(root, escapeTarget, false, ctx);
      assert.ok('failure' in escapeRes && escapeRes.failure.code === 'MERGE_TARGET_OUTSIDE_ROOT');

      const outsideDir = path.join(tmp, 'outside-dir');
      await fs.mkdir(outsideDir, { recursive: true });
      const linkDir = path.join(root, 'Catalogs', 'SymDir');
      await fs.symlink(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      const symRes = await resolveMergePathBoundary(root, path.join(linkDir, 'x.xml'), false, ctx);
      assert.ok('failure' in symRes);

      // Root target forbidden vs allowed (root overlaps .cdt-journal when allowRootTarget is true)
      const rootForbidden = await resolveMergePathBoundary(root, root, false, ctx);
      assert.ok('failure' in rootForbidden && rootForbidden.failure.code === 'MERGE_TARGET_ROOT_FORBIDDEN');
      const rootAllowed = await resolveMergePathBoundary(root, root, true, ctx);
      assert.ok('failure' in rootAllowed && rootAllowed.failure.code === 'MERGE_JOURNAL_NAMESPACE_FORBIDDEN');

      // Windows-alias fallback / non-directory parent / missing leaf in assertNoRawSymlinkSegments
      const fileAsParent = path.join(root, 'Catalogs', 'file.xml');
      await fs.writeFile(fileAsParent, '<F/>', 'utf8');
      await assert.rejects(
        assertNoRawSymlinkSegments(path.join(fileAsParent, 'child.xml'), ctx.verifiedNoSymlinkDirs),
        /non-directory parent/i,
      );
      await assertNoRawSymlinkSegments(path.join(nested, 'missing-dir', 'missing.xml'), ctx.verifiedNoSymlinkDirs);

      // ensureTargetInsideRootAllowMissing & ensureSourceInsideRoot with explicit context
      assert.strictEqual(
        await ensureTargetInsideRootAllowMissing(pathToFileURL(root).toString(), path.join(nested, 'ok.xml'), ctx),
        undefined,
      );
      assert.strictEqual(
        await ensureSourceInsideRoot(pathToFileURL(root).toString(), path.join(nested, 'ok.xml'), undefined, ctx),
        undefined,
      );
      const srcOutside = await ensureSourceInsideRoot(pathToFileURL(root).toString(), path.join(outsideDir, 'no.xml'), undefined, ctx);
      assert.ok(srcOutside?.code === 'MERGE_SOURCE_OUTSIDE_ROOT');
      const srcMissing = await ensureSourceInsideRoot(undefined, path.join(nested, 'ok.xml'), undefined);
      assert.ok(srcMissing?.code === 'MERGE_SOURCE_ROOT_MISSING');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  test('captureMergePath parallel directory capture matches deterministic sorted order and rejects nested symlinks', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-cap-par-'));
    try {
      const dir = path.join(tmp, 'tree');
      await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
      for (let i = 0; i < 30; i++) {
        const name = `f-${String(i).padStart(2, '0')}.xml`;
        await fs.writeFile(path.join(dir, i % 3 === 0 ? 'sub' : '', name), `<Item id="${i}"/>`, 'utf8');
      }
      const baseline = await captureMergePath(dir);
      const retained = await captureMergePath(dir, { retainContent: true, concurrency: 8 });
      const hashOnly = await captureMergePath(dir, { retainContent: false, concurrency: 8 });
      assert.strictEqual(baseline.state, 'directory');
      assert.strictEqual(retained.state, 'directory');
      assert.strictEqual(hashOnly.state, 'directory');
      if (baseline.state !== 'directory' || retained.state !== 'directory' || hashOnly.state !== 'directory') { return; }
      assert.strictEqual(retained.type, 'directory');
      assert.strictEqual(hashOnly.type, 'directory');
      assert.strictEqual(baseline.type, 'directory');
      if (retained.type !== 'directory' || hashOnly.type !== 'directory' || baseline.type !== 'directory') { return; }
      assert.strictEqual(retained.mergeHash, baseline.mergeHash);
      assert.strictEqual(retained.mutationFingerprint, baseline.mutationFingerprint);
      assert.strictEqual(retained.mergeHash, hashOnly.mergeHash);
      assert.strictEqual(retained.mutationFingerprint, hashOnly.mutationFingerprint);
      assert.deepStrictEqual(
        retained.children.map((c) => c.relativePath),
        baseline.children.map((c) => c.relativePath),
      );
      assert.deepStrictEqual(
        retained.children.map((c) => c.relativePath),
        hashOnly.children.map((c) => c.relativePath),
      );

      // Nested symlink must still be rejected
      const outside = path.join(tmp, 'ext');
      await fs.mkdir(outside, { recursive: true });
      await fs.symlink(outside, path.join(dir, 'sub', 'bad-link'), process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(
        captureMergePath(dir, { retainContent: true, concurrency: 8 }),
        /symbolic link/i,
      );
      await assert.rejects(
        captureMergePath(dir, { retainContent: false, concurrency: 8 }),
        /symbolic link/i,
      );
      // Root-level symlink hits top-level pre-scan in captureRetainedDirectoryEntries with concurrency: 8
      await fs.symlink(outside, path.join(dir, 'root-bad-link'), process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(
        captureMergePath(dir, { retainContent: true, concurrency: 8 }),
        /symbolic link/i,
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
