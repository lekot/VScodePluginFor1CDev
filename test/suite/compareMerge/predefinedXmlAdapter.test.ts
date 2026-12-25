import * as assert from 'assert';
import * as path from 'path';

import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import { predefinedXmlAdapter } from '../../../src/compareMerge/adapters/predefinedXmlAdapter';
import type { AdapterCompareInput } from '../../../src/compareMerge/adapters/mergeAdapter';
import { applyXmlPatch } from '../../../src/compareMerge/xml/xmlPatch';

suite('Predefined XML merge adapter', () => {
  test('matches predefined items by id then name and diffs item properties', async () => {
    const result = await predefinedXmlAdapter.compare(
      makeInput({
        left: [
          '<PredefinedData>',
          '  <Item id="main">',
          '    <Name>Main</Name>',
          '    <Presentation>Old main</Presentation>',
          '  </Item>',
          '  <Item id="by-name">',
          '    <Name>ByName</Name>',
          '    <Presentation>Old named</Presentation>',
          '  </Item>',
          '</PredefinedData>',
        ].join('\n'),
        right: [
          '<PredefinedData>',
          '  <Item id="main">',
          '    <Name>Main</Name>',
          '    <Presentation>New main</Presentation>',
          '  </Item>',
          '  <Item id="by-name">',
          '    <Name>ByName</Name>',
          '    <Presentation>New named</Presentation>',
          '  </Item>',
          '</PredefinedData>',
        ].join('\n'),
      })
    );

    const main = requireNodeByLabel(result.nodes, 'Main');
    const mainPresentation = requireNodeByLabel(main.children, 'Presentation');
    const byName = requireNodeByLabel(result.nodes, 'ByName');
    const byNamePresentation = requireNodeByLabel(byName.children, 'Presentation');

    assert.strictEqual(main.kind, 'predefinedItem');
    assert.strictEqual(mainPresentation.leftValue, 'Old main');
    assert.strictEqual(mainPresentation.rightValue, 'New main');
    assert.strictEqual(byNamePresentation.leftValue, 'Old named');
    assert.strictEqual(byNamePresentation.rightValue, 'New named');
    assert.strictEqual(mainPresentation.mergeable, true);
    assert.strictEqual(byNamePresentation.mergeable, true);
    assert.ok(result.candidateFactories.has(mainPresentation.id));
    assert.ok(result.candidateFactories.has(byNamePresentation.id));
  });

  test('builds executable left-only predefined item subtree candidate', async () => {
    const left = [
      '<PredefinedData>',
      '  <Item id="old">',
      '    <Name>OldItem</Name>',
      '    <Presentation>Removed</Presentation>',
      '  </Item>',
      '</PredefinedData>',
    ].join('\n');
    const result = await predefinedXmlAdapter.compare(
      makeInput({
        left,
        right: '<PredefinedData></PredefinedData>',
      })
    );

    const item = requireNodeByLabel(result.nodes, 'OldItem');

    assert.strictEqual(item.kind, 'predefinedItem');
    assert.strictEqual(item.status, 'leftOnly');
    assert.strictEqual(item.mergeable, true);
    assert.strictEqual(item.destructive, true);
    assert.ok(result.candidateFactories.has(item.id));

    const candidateResult = await result.candidateFactories.get(item.id)!();
    assert.strictEqual(candidateResult.ok, true);
    const applied = applyXmlPatch(left, candidateResult.candidate.xmlPatch!);
    assert.doesNotMatch(applied, /<Item id="old">/);
  });

  test('marks rightOnly Item colliding by Name with existing target Item under different UUID as readOnly', async () => {
    const left = [
      '<PredefinedData xmlns="http://v8.1c.ru/8.3/xcf/predef" version="2.20">',
      '  <Item id="11111111-1111-1111-1111-111111111111">',
      '    <Name>SharedName</Name>',
      '    <Code>001</Code>',
      '  </Item>',
      '  <Item id="66666666-6666-6666-6666-666666666666">',
      '    <Name>SharedChild</Name>',
      '    <Code>003</Code>',
      '  </Item>',
      '</PredefinedData>',
    ].join('\n');
    const right = [
      '<PredefinedData xmlns="http://v8.1c.ru/8.3/xcf/predef" version="2.20">',
      '  <Item id="22222222-2222-2222-2222-222222222222">',
      '    <Name>SharedName</Name>',
      '    <Code>002</Code>',
      '  </Item>',
      '  <Item id="33333333-3333-3333-3333-333333333333">',
      '    <Name>FolderWithDupChild</Name>',
      '    <ChildItems>',
      '      <Item id="44444444-4444-4444-4444-444444444444">',
      '        <Name>sharedchild</Name>',
      '      </Item>',
      '    </ChildItems>',
      '  </Item>',
      '  <Item id="55555555-5555-5555-5555-555555555555">',
      '    <Name>UniqueItem</Name>',
      '  </Item>',
      '</PredefinedData>',
    ].join('\n');
    const result = await predefinedXmlAdapter.compare(makeInput({ left, right }));
    const all = collectNodes(result.nodes, () => true);
    const dup = all.find((n) => n.label === 'SharedName' && n.status === 'rightOnly')!;
    const folderDup = all.find((n) => n.label === 'FolderWithDupChild' && n.status === 'rightOnly')!;
    const unique = all.find((n) => n.label === 'UniqueItem' && n.status === 'rightOnly')!;
    assert.ok(dup, 'expected rightOnly SharedName node');
    assert.ok(folderDup, 'expected rightOnly FolderWithDupChild node');
    assert.ok(unique, 'expected rightOnly UniqueItem node');

    assert.strictEqual(dup.mergeable, false);
    assert.strictEqual(dup.mergeState?.state, 'readOnly');
    assert.strictEqual(result.candidateFactories.has(dup.id), false);

    assert.strictEqual(folderDup.mergeable, false);
    assert.strictEqual(folderDup.mergeState?.state, 'readOnly');
    assert.strictEqual(result.candidateFactories.has(folderDup.id), false);

    assert.strictEqual(unique.mergeable, true);
    assert.ok(result.candidateFactories.has(unique.id));
  });
});

function makeInput(snapshots: { left: string; right: string }): AdapterCompareInput {
  return {
    strategy: 'full',
    leftInventory: { rootPath: 'left', objects: [], artifactsByObjectId: new Map() },
    rightInventory: { rootPath: 'right', objects: [], artifactsByObjectId: new Map() },
    match: {
      left: metadataObject('left-object', path.join('left', 'Catalogs', 'Products.xml'), 'left'),
      right: metadataObject('right-object', path.join('right', 'Catalogs', 'Products.xml'), 'right'),
    },
    session: makeSession(),
    snapshots,
  };
}

function metadataObject(objectId: string, descriptorPath: string, containerPath: string) {
  return {
    objectId,
    qualifiedName: 'Catalog.Products',
    metadataType: 'Catalog',
    descriptorPath,
    containerPath,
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
        displayName: 'Left',
        rootUri: 'file:///left',
        writable: true,
      },
      {
        sourceId: 'right-source',
        side: 'right',
        kind: 'file',
        displayName: 'Right',
        rootUri: 'file:///right',
        writable: false,
      },
    ],
  });
  session.registerSnapshot(snapshot('left-source', 'left'));
  session.registerSnapshot(snapshot('right-source', 'right'));
  return session;
}

function snapshot(sourceId: string, side: 'left' | 'right') {
  return {
    snapshotId: `snapshot-${side}`,
    sourceId,
    snapshotRoot: `file:///${side}`,
    origin: `file:///${side}`,
    createdAt: '2026-05-30T10:00:00.000Z',
    retentionUntil: '2026-05-30T12:00:00.000Z',
    sourceRevision: side,
    readOnly: side === 'right',
    cleanupPolicy: 'manual' as const,
    contentHash: side,
  };
}

function requireNodeByLabel(nodes: readonly CompareTreeNode[], label: string): CompareTreeNode {
  const found = collectNodes(nodes, (node) => node.label === label);
  assert.strictEqual(found.length, 1, `Expected exactly one node with label ${label}.`);
  return found[0]!;
}

function collectNodes(
  nodes: readonly CompareTreeNode[],
  predicate: (node: CompareTreeNode) => boolean
): CompareTreeNode[] {
  const found: CompareTreeNode[] = [];
  for (const node of nodes) {
    visit(node, predicate, found);
  }
  return found;
}

function visit(
  node: CompareTreeNode,
  predicate: (node: CompareTreeNode) => boolean,
  found: CompareTreeNode[]
): void {
  if (predicate(node)) {
    found.push(node);
  }
  for (const child of node.children) {
    visit(child, predicate, found);
  }
}
