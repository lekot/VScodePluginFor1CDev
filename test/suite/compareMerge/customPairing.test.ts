import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { buildConfigurationCompare } from '../../../src/compareMerge/configurationCompareService';
import { ConfigurationCompareWorkspace } from '../../../src/compareMerge/configurationCompareWorkspace';
import { matchMetadataIdentities } from '../../../src/compareMerge/metadata/metadataMatcher';
import { addCustomPairToList, removeCustomPairFromList, sameCustomPair } from '../../../src/compareMerge/customPairing';
import { fileObjectAdapter } from '../../../src/compareMerge/adapters/fileObjectAdapter';
import { validateSemanticXmlMerge } from '../../../src/compareMerge/adapters/semanticXml/semanticXmlValidator';
import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import type { MetadataIdentity } from '../../../src/compareMerge/domain/compareContracts';
import { buildCompareDisplayTree } from '../../../src/compareMerge/projection/compareDisplayTree';

const NS = 'xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

suite('Custom / arbitrary CF object pairing and merge', () => {
  test('enforces 1-to-1 bijection in custom pair list helpers', () => {
    let pairs = addCustomPairToList([], { leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' });
    assert.strictEqual(pairs.length, 1);
    assert.strictEqual(sameCustomPair(pairs[0]!, { leftQualifiedName: 'catalog.a', rightQualifiedName: 'CATALOG.B' }), true);

    pairs = addCustomPairToList(pairs, { leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.C' });
    assert.deepStrictEqual(pairs, [{ leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.C' }]);

    pairs = addCustomPairToList(pairs, { leftQualifiedName: 'Catalog.D', rightQualifiedName: 'Catalog.C' });
    assert.deepStrictEqual(pairs, [{ leftQualifiedName: 'Catalog.D', rightQualifiedName: 'Catalog.C' }]);

    pairs = removeCustomPairFromList(pairs, { leftQualifiedName: 'Catalog.D', rightQualifiedName: 'Catalog.C' });
    assert.deepStrictEqual(pairs, []);
  });

  test('matchMetadataIdentities resolves manual pairs, validates types/conflicts, and overrides auto-match', () => {
    const left = [
      identity('left', 'Catalog', 'Catalog.A', '10000000-0000-4000-8000-000000000001'),
      identity('left', 'Catalog', 'Catalog.Same', '10000000-0000-4000-8000-000000000002'),
      identity('left', 'InformationRegister', 'InformationRegister.RegA', '10000000-0000-4000-8000-000000000003'),
    ];
    const right = [
      identity('right', 'Catalog', 'Catalog.B', '20000000-0000-4000-8000-000000000001'),
      identity('right', 'Catalog', 'Catalog.Same', '10000000-0000-4000-8000-000000000002'),
      identity('right', 'InformationRegister', 'InformationRegister.RegB', '20000000-0000-4000-8000-000000000003'),
    ];

    const result = matchMetadataIdentities({
      left,
      right,
      customPairs: [
        { leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' },
        { leftQualifiedName: 'Catalog.Same', rightQualifiedName: 'InformationRegister.RegB' },
        { leftQualifiedName: 'Catalog.Missing', rightQualifiedName: 'Catalog.B' },
        { leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.Same' },
        { leftQualifiedName: 'InformationRegister.RegA', rightQualifiedName: 'InformationRegister.RegB' },
      ],
    });

    const manual = result.matches.filter((m) => m.matchKind === 'manual');
    assert.deepStrictEqual(
      manual.map((m) => [m.left.qualifiedName, m.right.qualifiedName]),
      [
        ['Catalog.A', 'Catalog.B'],
        ['InformationRegister.RegA', 'InformationRegister.RegB'],
      ]
    );
    assert.ok(result.diagnostics.some((d) => d.code === 'CUSTOM_PAIR_TYPE_MISMATCH'));
    assert.ok(result.diagnostics.some((d) => d.code === 'CUSTOM_PAIR_NOT_FOUND'));
    assert.ok(result.diagnostics.some((d) => d.code === 'CUSTOM_PAIR_CONFLICT'));
    assert.strictEqual(result.unmatchedLeft.length, 0);
    assert.ok(result.matches.some((m) => m.left.qualifiedName === 'Catalog.Same' && m.right.qualifiedName === 'Catalog.Same' && m.matchKind === 'uuid'));
  });

  test('fileObjectAdapter maps right-only sidecar files into left containerPath for manual pairs', async () => {
    const leftObject = {
      objectId: 'left-obj',
      qualifiedName: 'Catalog.TargetCat',
      metadataType: 'Catalog',
      uuid: '10000000-0000-4000-8000-000000000001',
      descriptorPath: path.join('left', 'Catalogs', 'TargetCat.xml'),
      containerPath: path.join('left', 'Catalogs', 'TargetCat'),
    };
    const rightObject = {
      objectId: 'right-obj',
      qualifiedName: 'Catalog.SourceCat',
      metadataType: 'Catalog',
      uuid: '20000000-0000-4000-8000-000000000001',
      descriptorPath: path.join('right', 'Catalogs', 'SourceCat.xml'),
      containerPath: path.join('right', 'Catalogs', 'SourceCat'),
    };
    const rightFilePath = path.join('right', 'Catalogs', 'SourceCat', 'Ext', 'Help.bin');
    const session = CompareSession.create({
      sessionId: 'manual-file-session',
      createdAt: '2026-12-21T10:00:00.000Z',
      sources: [
        { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'Left', rootUri: 'file:///left', writable: true },
        { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'Right', rootUri: 'file:///right', writable: false },
      ],
    });
    const res = await fileObjectAdapter.compare({
      strategy: 'right',
      leftInventory: { rootPath: 'left', objects: [leftObject], artifactsByObjectId: new Map() },
      rightInventory: {
        rootPath: 'right',
        objects: [rightObject],
        artifactsByObjectId: new Map([[rightObject.objectId, [{
          artifactId: 'art-1',
          ownerObjectId: rightObject.objectId,
          kind: 'binaryOrOpaqueFile',
          relativePath: 'Catalogs/SourceCat/Ext/Help.bin',
          filePath: rightFilePath,
          mergeMode: 'fileOperation',
          contentHash: 'sha256:abc123',
        }]]]),
      },
      match: {
        left: leftObject,
        right: rightObject,
        identity: {
          left: identity('left', 'Catalog', 'Catalog.TargetCat', leftObject.uuid),
          right: identity('right', 'Catalog', 'Catalog.SourceCat', rightObject.uuid),
          matchKind: 'manual',
          confidence: 'nameOnly',
        },
      },
      session,
      snapshots: { left: '', right: '' },
    });
    assert.strictEqual(res.nodes.length, 1);
    assert.strictEqual(
      res.nodes[0]?.mergeState?.targetFilePath,
      path.join('left', 'Catalogs', 'TargetCat', 'Ext', 'Help.bin')
    );
    session.dispose();
  });

  test('end-to-end manual merge across different registers, catalogs (3 of 5 + same-name attr), and BSL modules', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '1cviewer-custom-pair-'));
    try {
      const leftRoot = path.join(tempDir, 'left');
      const rightRoot = path.join(tempDir, 'right');
      const backupRoot = path.join(tempDir, 'backup');

      await writeConfigurationFixture(leftRoot, {
        name: 'TargetCF',
        registers: [
          {
            name: 'RegA',
            uuid: '11111111-1111-4111-8111-111111111111',
            childObjects: '<Attribute uuid="11111111-1111-4111-8111-000000000001"><Properties><Name>ExistingAttr</Name><Comment>Keep</Comment></Properties></Attribute>',
            recordSetBsl: 'Процедура ЦелеваяПроцедура()\nКонецПроцедуры\n',
          },
        ],
        catalogs: [
          {
            name: 'TargetCat',
            uuid: '33333333-3333-4333-8333-333333333333',
            childObjects: '<Attribute uuid="33333333-3333-4333-8333-000000000001"><Properties><Name>SharedAttr</Name><Comment>OldComment</Comment></Properties></Attribute>',
          },
        ],
        commonModules: [
          {
            name: 'ModA',
            uuid: '55555555-5555-4555-8555-555555555555',
            bsl: 'Процедура Существующая()\nКонецПроцедуры\n',
          },
        ],
      });

      const richToolTip = '<ToolTip><v8:item><v8:lang>ru</v8:lang><v8:content>Подсказка</v8:content></v8:item></ToolTip>';
      const richLink = '<ChoiceParameterLinks><xr:Link><xr:Name>Отбор.Владелец</xr:Name><xr:DataPath xsi:type="xs:string">Catalog.TargetCat.Owner</xr:DataPath><xr:ValueChange>Clear</xr:ValueChange></xr:Link></ChoiceParameterLinks>';

      await writeConfigurationFixture(rightRoot, {
        name: 'SourceCF',
        registers: [
          {
            name: 'RegB',
            uuid: '22222222-2222-4222-8222-222222222222',
            childObjects: [
              `<Attribute uuid="22222222-2222-4222-8222-000000000001"><Properties><Name>NewRichAttr</Name><Type><v8:Type>xs:string</v8:Type></Type>${richToolTip}${richLink}</Properties></Attribute>`,
              '<Dimension uuid="22222222-2222-4222-8222-000000000002"><Properties><Name>NewDim</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Dimension>',
            ].join(''),
            recordSetBsl: 'Процедура ЦелеваяПроцедура()\nКонецПроцедуры\n\nПроцедура ИзИсточника()\nКонецПроцедуры\n',
          },
        ],
        catalogs: [
          {
            name: 'SourceCat',
            uuid: '44444444-4444-4444-8444-444444444444',
            childObjects: [
              '<Attribute uuid="44444444-4444-4444-8444-000000000001"><Properties><Name>SharedAttr</Name><Comment>NewComment</Comment></Properties></Attribute>',
              '<Attribute uuid="44444444-4444-4444-8444-000000000002"><Properties><Name>Attr1</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>',
              '<Attribute uuid="44444444-4444-4444-8444-000000000003"><Properties><Name>Attr2</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>',
              '<Attribute uuid="44444444-4444-4444-8444-000000000004"><Properties><Name>Attr3</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>',
              '<Attribute uuid="44444444-4444-4444-8444-000000000005"><Properties><Name>Attr4</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>',
              '<Attribute uuid="44444444-4444-4444-8444-000000000006"><Properties><Name>Attr5</Name><Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>',
            ].join(''),
          },
        ],
        commonModules: [
          {
            name: 'ModB',
            uuid: '66666666-6666-4666-8666-666666666666',
            bsl: 'Процедура Существующая()\nКонецПроцедуры\n\nПроцедура ДобавленнаяИзModB()\n\tВозврат;\nКонецПроцедуры\n',
          },
        ],
      });

      const compare = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
      });
      const { workspace } = compare;

      assert.strictEqual((await workspace.addCustomPair({
        leftQualifiedName: 'InformationRegister.RegA',
        rightQualifiedName: 'InformationRegister.RegB',
      })).ok, true);
      assert.strictEqual((await workspace.addCustomPair({
        leftQualifiedName: 'Catalog.TargetCat',
        rightQualifiedName: 'Catalog.SourceCat',
      })).ok, true);
      assert.strictEqual((await workspace.addCustomPair({
        leftQualifiedName: 'CommonModule.ModA',
        rightQualifiedName: 'CommonModule.ModB',
      })).ok, true);

      assert.strictEqual(workspace.getCustomPairs().length, 3);
      const displayTree = buildCompareDisplayTree(workspace.payload.root);
      const displayNodes = collectDisplay(displayTree.root);
      assert.ok(displayNodes.some((n) => n.label === 'RegA ↔ RegB' && n.customPair));
      assert.ok(displayNodes.some((n) => n.label === 'TargetCat ↔ SourceCat' && n.customPair));
      assert.ok(displayNodes.some((n) => n.label === 'ModA ↔ ModB' && n.customPair));

      const diffModuleIds = workspace.payload.bslModuleDiffNodeIds ?? [];
      assert.ok(diffModuleIds.some((id) => id.includes('CommonModule.ModA')), `expected ModA in ${diffModuleIds.join(', ')}`);
      assert.ok(diffModuleIds.some((id) => id.includes('InformationRegister.RegA')), `expected RegA RecordSetModule in ${diffModuleIds.join(', ')}`);

      const allNodes = collectNodes(workspace.payload.root);
      const richAttrNode = requireSingle(allNodes, (n) => n.label === 'NewRichAttr' && n.mergeable === true);
      const newDimNode = requireSingle(allNodes, (n) => n.label === 'NewDim' && n.mergeable === true);
      const attr1Node = requireSingle(allNodes, (n) => n.label === 'Attr1' && n.mergeable === true);
      const attr2Node = requireSingle(allNodes, (n) => n.label === 'Attr2' && n.mergeable === true);
      const attr3Node = requireSingle(allNodes, (n) => n.label === 'Attr3' && n.mergeable === true);
      const sharedCommentNode = requireSingle(allNodes, (n) => n.label === 'Comment' && n.rightValue === 'NewComment' && n.mergeable === true);
      const modBRoutine = requireSingle(allNodes, (n) => n.kind === 'bslRoutine' && n.label === 'ДобавленнаяИзModB' && n.mergeable === true);
      const regBRoutine = requireSingle(allNodes, (n) => n.kind === 'bslRoutine' && n.label === 'ИзИсточника' && n.mergeable === true);

      const preview = await workspace.createPreviewForNodeIds([
        richAttrNode.id,
        newDimNode.id,
        attr1Node.id,
        attr2Node.id,
        attr3Node.id,
        sharedCommentNode.id,
        modBRoutine.id,
        regBRoutine.id,
      ]);
      assert.strictEqual(preview.ok, true, JSON.stringify(preview.diagnostics));
      assert.strictEqual(workspace.approvePreview(preview.preview.previewId).ok, true);
      const exec = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
      assert.strictEqual(exec.ok, true, JSON.stringify(exec.diagnostics));

      const regAXml = await fs.readFile(path.join(leftRoot, 'InformationRegisters', 'RegA.xml'), 'utf8');
      assert.match(regAXml, /uuid="11111111-1111-4111-8111-111111111111"/u);
      assert.match(regAXml, /<Name>RegA<\/Name>/u);
      assert.match(regAXml, /ExistingAttr/u);
      assert.match(regAXml, /NewRichAttr/u);
      assert.match(regAXml, /Подсказка/u);
      assert.match(regAXml, /<ChoiceParameterLinks>/u);
      assert.match(regAXml, /NewDim/u);
      assert.strictEqual(validateSemanticXmlMerge(regAXml, 'metadataXml').valid, true);

      const catXml = await fs.readFile(path.join(leftRoot, 'Catalogs', 'TargetCat.xml'), 'utf8');
      assert.match(catXml, /uuid="33333333-3333-4333-8333-333333333333"/u);
      assert.match(catXml, /uuid="33333333-3333-4333-8333-000000000001"/u);
      assert.match(catXml, /<Comment(?:\s[^>]*)?>NewComment<\/Comment>/u);
      assert.match(catXml, /Attr1/u);
      assert.match(catXml, /Attr2/u);
      assert.match(catXml, /Attr3/u);
      assert.doesNotMatch(catXml, /Attr4/u);
      assert.doesNotMatch(catXml, /Attr5/u);
      assert.strictEqual(validateSemanticXmlMerge(catXml, 'metadataXml').valid, true);

      const modABsl = await fs.readFile(path.join(leftRoot, 'CommonModules', 'ModA', 'Ext', 'Module.bsl'), 'utf8');
      assert.match(modABsl, /Существующая/u);
      assert.match(modABsl, /ДобавленнаяИзModB/u);

      const regABsl = await fs.readFile(path.join(leftRoot, 'InformationRegisters', 'RegA', 'Ext', 'RecordSetModule.bsl'), 'utf8');
      assert.match(regABsl, /ЦелеваяПроцедура/u);
      assert.match(regABsl, /ИзИсточника/u);

      // Removing a custom pair restores unmatched status cleanly.
      const removed = await workspace.removeCustomPair({
        leftQualifiedName: 'CommonModule.ModA',
        rightQualifiedName: 'CommonModule.ModB',
      });
      assert.strictEqual(removed.ok, true);
      assert.strictEqual(workspace.getCustomPairs().length, 2);

      workspace.dispose();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test('rejects addCustomPair and removeCustomPair in extension/CFE mode', async () => {
    const session = CompareSession.create({
      sessionId: 'ext-custom-pair',
      createdAt: '2026-12-21T10:00:00.000Z',
      sources: [
        { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'ExtA', rootUri: 'file:///a', writable: true },
        { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'ExtB', rootUri: 'file:///b', writable: false },
      ],
    });
    const workspace = new ConfigurationCompareWorkspace({
      session,
      projection: {
        root: { id: 'configCompare', label: 'Compare', kind: 'configCompare', status: 'equal', children: [] },
        stats: { total: 0, different: 0, mergeable: 0 },
      },
      candidateFactories: new Map(),
      leftRootPath: 'a',
      rightRootPath: 'b',
      backupRootPath: 'backup',
      comparisonInfo: { mode: 'extension', targetLabel: 'ExtA', sourceLabel: 'ExtB', limitations: [] },
    });
    const addRes = await workspace.addCustomPair({ leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' });
    assert.strictEqual(addRes.ok, false);
    assert.strictEqual(addRes.diagnostics[0]?.code, 'CONFIG_COMPARE_CUSTOM_PAIR_UNSUPPORTED');
    const remRes = await workspace.removeCustomPair({ leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' });
    assert.strictEqual(remRes.ok, false);
    assert.strictEqual(remRes.diagnostics[0]?.code, 'CONFIG_COMPARE_CUSTOM_PAIR_UNSUPPORTED');
    workspace.dispose();
  });
});

function identity(side: 'left' | 'right', metadataType: string, qualifiedName: string, uuid: string): MetadataIdentity {
  return {
    sourceId: `${side}-source`,
    side,
    metadataType,
    qualifiedName,
    uuid,
    filePath: `${side}/${metadataType}/${qualifiedName}.xml`,
    containerPath: `${side}/${metadataType}/${qualifiedName}`,
    objectPath: `${side}/${metadataType}/${qualifiedName}`,
    nameSource: 'xmlPropertiesName',
    uuidSource: 'xmlAttribute',
    confidence: 'strong',
  };
}

function collectNodes(node: CompareTreeNode): CompareTreeNode[] {
  return [node, ...node.children.flatMap(collectNodes)];
}

function collectDisplay(node: ReturnType<typeof buildCompareDisplayTree>['root']): ReturnType<typeof buildCompareDisplayTree>['root'][] {
  return [node, ...node.children.flatMap(collectDisplay)];
}

function requireSingle(nodes: readonly CompareTreeNode[], predicate: (node: CompareTreeNode) => boolean): CompareTreeNode {
  const matched = nodes.filter(predicate);
  assert.strictEqual(matched.length, 1, `Expected 1 node, got ${matched.length}: ${matched.map((n) => `${n.kind}:${n.label}:${n.id}`).join(', ')}`);
  return matched[0]!;
}

async function writeConfigurationFixture(
  root: string,
  spec: {
    name: string;
    registers: Array<{ name: string; uuid: string; childObjects: string; recordSetBsl?: string }>;
    catalogs: Array<{ name: string; uuid: string; childObjects: string }>;
    commonModules: Array<{ name: string; uuid: string; bsl: string }>;
  }
): Promise<void> {
  await fs.mkdir(path.join(root, 'InformationRegisters'), { recursive: true });
  await fs.mkdir(path.join(root, 'Catalogs'), { recursive: true });
  await fs.mkdir(path.join(root, 'CommonModules'), { recursive: true });

  const childObjects: string[] = [];
  for (const reg of spec.registers) {
    childObjects.push(`<InformationRegister>${reg.name}</InformationRegister>`);
    await fs.writeFile(
      path.join(root, 'InformationRegisters', `${reg.name}.xml`),
      `<MetaDataObject ${NS} version="2.20"><InformationRegister uuid="${reg.uuid}"><InternalInfo/><Properties><Name>${reg.name}</Name></Properties><ChildObjects>${reg.childObjects}</ChildObjects></InformationRegister></MetaDataObject>`,
      'utf8'
    );
    if (reg.recordSetBsl !== undefined) {
      const extDir = path.join(root, 'InformationRegisters', reg.name, 'Ext');
      await fs.mkdir(extDir, { recursive: true });
      await fs.writeFile(path.join(extDir, 'RecordSetModule.bsl'), reg.recordSetBsl, 'utf8');
    }
  }
  for (const cat of spec.catalogs) {
    childObjects.push(`<Catalog>${cat.name}</Catalog>`);
    await fs.writeFile(
      path.join(root, 'Catalogs', `${cat.name}.xml`),
      `<MetaDataObject ${NS} version="2.20"><Catalog uuid="${cat.uuid}"><InternalInfo/><Properties><Name>${cat.name}</Name></Properties><ChildObjects>${cat.childObjects}</ChildObjects></Catalog></MetaDataObject>`,
      'utf8'
    );
  }
  for (const mod of spec.commonModules) {
    childObjects.push(`<CommonModule>${mod.name}</CommonModule>`);
    await fs.writeFile(
      path.join(root, 'CommonModules', `${mod.name}.xml`),
      `<MetaDataObject ${NS} version="2.20"><CommonModule uuid="${mod.uuid}"><Properties><Name>${mod.name}</Name></Properties></CommonModule></MetaDataObject>`,
      'utf8'
    );
    const extDir = path.join(root, 'CommonModules', mod.name, 'Ext');
    await fs.mkdir(extDir, { recursive: true });
    await fs.writeFile(path.join(extDir, 'Module.bsl'), mod.bsl, 'utf8');
  }

  await fs.writeFile(
    path.join(root, 'Configuration.xml'),
    `<MetaDataObject ${NS} version="2.20"><Configuration uuid="00000000-0000-4000-8000-000000000001"><InternalInfo/><Properties><Name>${spec.name}</Name></Properties><ChildObjects>${childObjects.join('')}</ChildObjects></Configuration></MetaDataObject>`,
    'utf8'
  );
}
