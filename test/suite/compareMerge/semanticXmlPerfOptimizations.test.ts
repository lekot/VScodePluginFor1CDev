import * as assert from 'assert';
import * as path from 'path';

import { captureXmlSubtree, parseXmlDocument } from '../../../src/compareMerge/xml/xmlDom';
import { areXmlSubtreesEquivalent } from '../../../src/compareMerge/xml/xmlSubtreeEquivalence';
import {
  validateSemanticXmlDocumentPair,
  validateSemanticXmlMerge,
} from '../../../src/compareMerge/adapters/semanticXml/semanticXmlValidator';
import { metadataXmlAdapter } from '../../../src/compareMerge/adapters/xmlMetadataAdapter';
import { roleRightsXmlAdapter } from '../../../src/compareMerge/adapters/roleRightsXmlAdapter';
import { formXmlAdapter } from '../../../src/compareMerge/adapters/formXmlAdapter';
import type { AdapterCompareInput, ConfigurationInventory } from '../../../src/compareMerge/adapters/mergeAdapter';
import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import { hashXmlText } from '../../../src/compareMerge/xml/xmlPatch';

function makeSession(): CompareSession {
  return CompareSession.create({
    sessionId: 'perf-opt-test',
    createdAt: '2026-12-23T00:00:00.000Z',
    sources: [
      { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'left', rootUri: 'file:///left', writable: true },
      { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'right', rootUri: 'file:///right', writable: false },
    ],
  });
}

function makeInventory(rootPath: string): ConfigurationInventory {
  return { rootPath, objects: [], artifactsByObjectId: new Map() };
}

function makeMetadataInput(leftXml: string, rightXml: string, readTargetSnapshot?: () => Promise<string>): AdapterCompareInput {
  const leftPath = path.join('C:\\left', 'Catalogs', 'Items.xml');
  const rightPath = path.join('C:\\right', 'Catalogs', 'Items.xml');
  return {
    strategy: 'right',
    leftInventory: makeInventory('C:\\left'),
    rightInventory: makeInventory('C:\\right'),
    match: {
      left: {
        objectId: 'left-1',
        qualifiedName: 'Catalog.Items',
        metadataType: 'Catalog',
        uuid: '11111111-1111-1111-1111-111111111111',
        descriptorPath: leftPath,
        containerPath: path.join('C:\\left', 'Catalogs', 'Items'),
      },
      right: {
        objectId: 'right-1',
        qualifiedName: 'Catalog.Items',
        metadataType: 'Catalog',
        uuid: '11111111-1111-1111-1111-111111111111',
        descriptorPath: rightPath,
        containerPath: path.join('C:\\right', 'Catalogs', 'Items'),
      },
    },
    session: makeSession(),
    artifactPaths: { left: leftPath, right: rightPath },
    snapshots: { left: leftXml, right: rightXml },
    ...(readTargetSnapshot ? { readTargetSnapshot } : {}),
  };
}

function collectMergeableIds(nodes: readonly { id: string; mergeable?: boolean; children: readonly { id: string; mergeable?: boolean; children: readonly unknown[] }[] }[]): string[] {
  const ids: string[] = [];
  const visit = (items: readonly any[]): void => {
    for (const item of items) {
      if (item.mergeable) {
        ids.push(item.id);
      }
      if (Array.isArray(item.children)) {
        visit(item.children);
      }
    }
  };
  visit(nodes);
  return ids;
}

function firstElement(xml: string, localName: string) {
  const root = parseXmlDocument(xml).root;
  const find = (el: typeof root): typeof root | undefined => {
    if (el.localName === localName) { return el; }
    for (const child of el.children) {
      if (child.kind === 'element') {
        const hit = find(child);
        if (hit) { return hit; }
      }
    }
    return undefined;
  };
  const found = find(root);
  assert.ok(found, `Element <${localName}> not found in XML`);
  return found!;
}

suite('Semantic XML perf optimizations (#426)', () => {
  suite('areXmlSubtreesEquivalent parity with captureXmlSubtree', () => {
    const pairs: Array<{ name: string; left: string; right: string; expected: boolean }> = [
      {
        name: 'identical nested elements, attributes, text, comments, CDATA, PI',
        left: '<root xmlns="urn:a" xmlns:v8="urn:v8"><target a="1" b="2"><!--c--><![CDATA[x<y]]>hi<?pi ok?><v8:item>val</v8:item></target></root>',
        right: '<root xmlns="urn:a" xmlns:v8="urn:v8"><target a="1" b="2"><!--c--><![CDATA[x<y]]>hi<?pi ok?><v8:item>val</v8:item></target></root>',
        expected: true,
      },
      {
        name: 'different tag name',
        left: '<root><target><a/></target></root>',
        right: '<root><target><b/></target></root>',
        expected: false,
      },
      {
        name: 'different text including CRLF normalized vs literal newline',
        left: '<root><target>line1\nline2</target></root>',
        right: '<root><target>line1\nline2</target></root>',
        expected: true,
      },
      {
        name: 'different text content',
        left: '<root><target>one</target></root>',
        right: '<root><target>two</target></root>',
        expected: false,
      },
      {
        name: 'different attribute value',
        left: '<root><target a="1"/></root>',
        right: '<root><target a="2"/></root>',
        expected: false,
      },
      {
        name: 'different attribute quote style',
        left: '<root><target a="1"/></root>',
        right: "<root><target a='1'/></root>",
        expected: false,
      },
      {
        name: 'different attribute order',
        left: '<root><target a="1" b="2"/></root>',
        right: '<root><target b="2" a="1"/></root>',
        expected: false,
      },
      {
        name: 'different child count',
        left: '<root><target><a/></target></root>',
        right: '<root><target><a/><b/></target></root>',
        expected: false,
      },
      {
        name: 'different inherited default xmlns URI',
        left: '<root xmlns="urn:one"><target>v</target></root>',
        right: '<root xmlns="urn:two"><target>v</target></root>',
        expected: false,
      },
      {
        name: 'shadowed inner prefix binding matches captureXmlSubtree',
        left: '<root xmlns:p="urn:outer"><mid xmlns:p="urn:inner"><target><p:x/></target></mid></root>',
        right: '<root xmlns:p="urn:inner"><target><p:x/></target></root>',
        expected: true,
      },
      {
        name: 'explicit xmlns on one side vs inherited on the other matches captureXmlSubtree',
        left: '<root xmlns="urn:a"><target>v</target></root>',
        right: '<root><target xmlns="urn:a">v</target></root>',
        expected: true,
      },
      {
        name: 'different extra inherited prefix binding matches captureXmlSubtree',
        left: '<root xmlns="urn:a" xmlns:x="urn:x"><target>v</target></root>',
        right: '<root xmlns="urn:a"><target>v</target></root>',
        expected: false,
      },
    ];

    for (const tc of pairs) {
      test(tc.name, () => {
        const left = firstElement(tc.left, 'target');
        const right = firstElement(tc.right, 'target');
        const expectedByCapture = captureXmlSubtree(left) === captureXmlSubtree(right);
        assert.strictEqual(expectedByCapture, tc.expected, 'Test expectation must match captureXmlSubtree');
        assert.strictEqual(areXmlSubtreesEquivalent(left, right), expectedByCapture);
      });
    }
  });

  suite('namespace validation and unescapeXml fast paths', () => {
    test('validates deeply nested XML with root xmlns, shadowed xmlns, and 0/1/2/3+ attributes', () => {
      const xml = [
        '<root xmlns="urn:base" xmlns:a="urn:a" xmlns:b="urn:b" xmlns:c="urn:c">',
        '  <zero/>',
        '  <one a:k="1">',
        '    <two a:k="1" b:k="2">',
        '      <three a:k="1" b:k="2" c:k="3" plain="ok">',
        '        <inner xmlns:a="urn:a2" a:k="shadowed">plain text without entities</inner>',
        '      </three>',
        '    </two>',
        '  </one>',
        '</root>',
      ].join('\n');
      const doc = parseXmlDocument(xml);
      assert.strictEqual(doc.root.localName, 'root');
    });

    test('rejects unbound prefixes, duplicate expanded attributes, and invalid xmlns declarations', () => {
      assert.throws(
        () => parseXmlDocument('<root><missing:el/></root>'),
        /Unbound XML namespace prefix: missing/,
      );
      assert.throws(
        () => parseXmlDocument('<root><el missing:attr="1"/></root>'),
        /Unbound XML namespace prefix: missing/,
      );
      assert.throws(
        () => parseXmlDocument('<root xmlns:a="urn:same" xmlns:b="urn:same"><el a:x="1" b:x="2"/></root>'),
        /Duplicate XML attribute by namespace/,
      );
      assert.throws(
        () => parseXmlDocument('<root xmlns:xml="urn:wrong"/>'),
        /Invalid XML namespace prefix binding for xml/,
      );
      assert.throws(
        () => parseXmlDocument('<root xmlns:xmlns="urn:bad"/>'),
        /Invalid XML namespace prefix declaration/,
      );
    });

    test('unescapeXml handles plain text, valid entities, and rejects invalid entities/codepoints', () => {
      const doc = parseXmlDocument('<root a="plain" b="&amp;&lt;&gt;&quot;&apos;&#65;&#x42;">hello world &amp; &#x43;</root>');
      assert.strictEqual(doc.root.attributes[0].value, 'plain');
      assert.strictEqual(doc.root.attributes[1].value, '&<>"\'AB');
      assert.strictEqual(doc.root.children[0].kind === 'text' ? doc.root.children[0].text : '', 'hello world & C');

      assert.throws(() => parseXmlDocument('<root>&unknown;</root>'), /Invalid XML entity reference/);
      assert.throws(() => parseXmlDocument('<root>&#x0;</root>'), /Invalid XML character reference/);
    });
  });

  suite('validateSemanticXmlDocumentPair parity with double validateSemanticXmlMerge', () => {
    test('matches diagnostics on version mismatch', () => {
      const left = '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17"><Catalog uuid="11111111-1111-1111-1111-111111111111"><Properties><Name>Items</Name></Properties></Catalog></MetaDataObject>';
      const right = left.replace('version="2.17"', 'version="2.20"');
      const expected = [
        ...validateSemanticXmlMerge(left, 'metadataXml', {}).diagnostics,
        ...validateSemanticXmlMerge(right, 'metadataXml', { baselineSource: left }).diagnostics,
      ];
      const actual = validateSemanticXmlDocumentPair({
        leftSource: left,
        leftRoot: parseXmlDocument(left).root,
        rightSource: right,
        rightRoot: parseXmlDocument(right).root,
        kind: 'metadataXml',
        context: {},
      });
      assert.deepStrictEqual(actual, expected);
      assert.ok(actual.some((d) => d.code === 'XML_FORMAT_VERSION_MISMATCH'));
    });

    test('suppresses pre-existing broken reference and reports newly introduced one', () => {
      const left = [
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">',
        '  <Catalog uuid="11111111-1111-1111-1111-111111111111">',
        '    <Properties><Name>Items</Name></Properties>',
        '    <ChildObjects>',
        '      <Attribute uuid="22222222-2222-2222-2222-222222222222">',
        '        <Properties><Name>OldRef</Name><Type><v8:Type>cfg:CatalogRef.MissingOld</v8:Type></Type></Properties>',
        '      </Attribute>',
        '    </ChildObjects>',
        '  </Catalog>',
        '</MetaDataObject>',
      ].join('\n');
      const right = [
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">',
        '  <Catalog uuid="11111111-1111-1111-1111-111111111111">',
        '    <Properties><Name>Items</Name></Properties>',
        '    <ChildObjects>',
        '      <Attribute uuid="22222222-2222-2222-2222-222222222222">',
        '        <Properties><Name>OldRef</Name><Type><v8:Type>cfg:CatalogRef.MissingOld</v8:Type></Type></Properties>',
        '      </Attribute>',
        '      <Attribute uuid="33333333-3333-3333-3333-333333333333">',
        '        <Properties><Name>NewRef</Name><Type><v8:Type>cfg:CatalogRef.MissingNew</v8:Type></Type></Properties>',
        '      </Attribute>',
        '    </ChildObjects>',
        '  </Catalog>',
        '</MetaDataObject>',
      ].join('\n');
      const context = { availableMetadataReferences: ['Catalog.Items'] };
      const expected = [
        ...validateSemanticXmlMerge(left, 'metadataXml', context).diagnostics,
        ...validateSemanticXmlMerge(right, 'metadataXml', { ...context, baselineSource: left }).diagnostics,
      ];
      const actual = validateSemanticXmlDocumentPair({
        leftSource: left,
        leftRoot: parseXmlDocument(left).root,
        rightSource: right,
        rightRoot: parseXmlDocument(right).root,
        kind: 'metadataXml',
        context,
      });
      assert.deepStrictEqual(actual, expected);
    });

    test('reports unsupported root/namespace errors on either side', () => {
      const badLeft = '<WrongRoot xmlns="urn:bad"/>';
      const goodRight = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="11111111-1111-1111-1111-111111111111"><Properties><Name>Items</Name></Properties></Catalog></MetaDataObject>';
      const expected = [
        ...validateSemanticXmlMerge(badLeft, 'metadataXml', {}).diagnostics,
        ...validateSemanticXmlMerge(goodRight, 'metadataXml', { baselineSource: badLeft }).diagnostics,
      ];
      const actual = validateSemanticXmlDocumentPair({
        leftSource: badLeft,
        leftRoot: parseXmlDocument(badLeft).root,
        rightSource: goodRight,
        rightRoot: parseXmlDocument(goodRight).root,
        kind: 'metadataXml',
        context: {},
      });
      assert.deepStrictEqual(actual, expected);
    });
  });

  suite('detached XML candidate factories and lazy readTargetSnapshot', () => {
    const leftMeta = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
      '  <Catalog uuid="11111111-1111-1111-1111-111111111111">',
      '    <Properties><Name>Items</Name><Comment>Old</Comment></Properties>',
      '    <ChildObjects/>',
      '  </Catalog>',
      '</MetaDataObject>',
    ].join('\n');
    const rightMeta = leftMeta.replace('<Comment>Old</Comment>', '<Comment>New</Comment>');

    test('metadataXmlAdapter reads target lazily only on factory call and matches in-memory result', async () => {
      let readCalls = 0;
      const inMemory = await metadataXmlAdapter.compare(makeMetadataInput(leftMeta, rightMeta));
      const lazy = await metadataXmlAdapter.compare(makeMetadataInput(leftMeta, rightMeta, async () => {
        readCalls += 1;
        return leftMeta;
      }));

      assert.strictEqual(readCalls, 0, 'readTargetSnapshot must not run during compare()');
      const ids = collectMergeableIds(lazy.nodes);
      assert.ok(ids.length > 0, 'Expected at least one mergeable XML node');

      const inMemResult = await inMemory.candidateFactories.get(ids[0])!();
      const lazyResult = await lazy.candidateFactories.get(ids[0])!();
      assert.strictEqual(readCalls, 1, 'readTargetSnapshot must run once when materializing candidate');
      assert.deepStrictEqual(lazyResult, inMemResult);
    });

    test('metadataXmlAdapter returns MERGE_PLAN_CONFLICT when target changed before preview', async () => {
      const lazy = await metadataXmlAdapter.compare(makeMetadataInput(
        leftMeta,
        rightMeta,
        async () => leftMeta.replace('<Comment>Old</Comment>', '<Comment>ChangedOnDisk</Comment>'),
      ));
      const ids = collectMergeableIds(lazy.nodes);
      assert.ok(ids.length > 0);
      const res = await lazy.candidateFactories.get(ids[0])!();
      assert.strictEqual(res.ok, false);
      if (!res.ok) {
        assert.strictEqual(res.diagnostics[0].code, 'MERGE_PLAN_CONFLICT');
      }
    });

    test('metadataXml ordered collection and enumValue order respect lazy readTargetSnapshot', async () => {
      const leftEnum = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
        '  <Enum uuid="11111111-1111-1111-1111-111111111111">',
        '    <Properties><Name>Colors</Name></Properties>',
        '    <ChildObjects>',
        '      <EnumValue uuid="22222222-2222-2222-2222-222222222222"><Properties><Name>Red</Name></Properties></EnumValue>',
        '      <EnumValue uuid="33333333-3333-3333-3333-333333333333"><Properties><Name>Blue</Name></Properties></EnumValue>',
        '    </ChildObjects>',
        '  </Enum>',
        '</MetaDataObject>',
      ].join('\n');
      const rightEnum = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">',
        '  <Enum uuid="11111111-1111-1111-1111-111111111111">',
        '    <Properties><Name>Colors</Name></Properties>',
        '    <ChildObjects>',
        '      <EnumValue uuid="33333333-3333-3333-3333-333333333333"><Properties><Name>Blue</Name></Properties></EnumValue>',
        '      <EnumValue uuid="22222222-2222-2222-2222-222222222222"><Properties><Name>Red</Name></Properties></EnumValue>',
        '    </ChildObjects>',
        '  </Enum>',
        '</MetaDataObject>',
      ].join('\n');
      const leftPath = path.join('C:\\left', 'Enums', 'Colors.xml');
      const rightPath = path.join('C:\\right', 'Enums', 'Colors.xml');
      let reads = 0;
      let diskXml = leftEnum;
      const result = await metadataXmlAdapter.compare({
        strategy: 'right',
        leftInventory: makeInventory('C:\\left'),
        rightInventory: makeInventory('C:\\right'),
        match: {
          left: { objectId: 'l', qualifiedName: 'Enum.Colors', metadataType: 'Enum', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: leftPath, containerPath: path.join('C:\\left', 'Enums', 'Colors') },
          right: { objectId: 'r', qualifiedName: 'Enum.Colors', metadataType: 'Enum', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: rightPath, containerPath: path.join('C:\\right', 'Enums', 'Colors') },
        },
        session: makeSession(),
        artifactPaths: { left: leftPath, right: rightPath },
        snapshots: { left: leftEnum, right: rightEnum },
        readTargetSnapshot: async () => { reads += 1; return diskXml; },
      });
      assert.strictEqual(reads, 0);
      const ids = collectMergeableIds(result.nodes);
      assert.ok(ids.length > 0);
      const okRes = await result.candidateFactories.get(ids[0])!();
      assert.strictEqual(okRes.ok, true);
      assert.strictEqual(reads, 1);

      diskXml = leftEnum.replace('<Name>Red</Name>', '<Name>Green</Name>');
      const conflictRes = await result.candidateFactories.get(ids[0])!();
      assert.strictEqual(conflictRes.ok, false);
      if (!conflictRes.ok) {
        assert.strictEqual(conflictRes.diagnostics[0].code, 'MERGE_PLAN_CONFLICT');
      }
    });

    test('formXmlAdapter respects lazy readTargetSnapshot on placement/property candidates', async () => {
      const leftForm = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20">',
        '  <ChildItems>',
        '    <InputField name="FieldA" id="1"/>',
        '    <InputField name="FieldB" id="2"/>',
        '  </ChildItems>',
        '</Form>',
      ].join('\n');
      const rightForm = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20">',
        '  <ChildItems>',
        '    <InputField name="FieldB" id="2"/>',
        '    <InputField name="FieldA" id="1"/>',
        '  </ChildItems>',
        '</Form>',
      ].join('\n');
      const leftPath = path.join('C:\\left', 'CommonForms', 'F1', 'Ext', 'Form.xml');
      const rightPath = path.join('C:\\right', 'CommonForms', 'F1', 'Ext', 'Form.xml');
      let reads = 0;
      let diskXml = leftForm;
      const result = await formXmlAdapter.compare({
        strategy: 'right',
        allowFormSectionOrder: true,
        leftInventory: makeInventory('C:\\left'),
        rightInventory: makeInventory('C:\\right'),
        match: {
          left: { objectId: 'l', qualifiedName: 'CommonForm.F1', metadataType: 'CommonForm', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: path.join('C:\\left', 'CommonForms', 'F1.xml'), containerPath: path.join('C:\\left', 'CommonForms', 'F1') },
          right: { objectId: 'r', qualifiedName: 'CommonForm.F1', metadataType: 'CommonForm', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: path.join('C:\\right', 'CommonForms', 'F1.xml'), containerPath: path.join('C:\\right', 'CommonForms', 'F1') },
        },
        session: makeSession(),
        artifactPaths: { left: leftPath, right: rightPath },
        snapshots: { left: leftForm, right: rightForm },
        readTargetSnapshot: async () => { reads += 1; return diskXml; },
      });
      assert.strictEqual(reads, 0);
      const ids = collectMergeableIds(result.nodes);
      assert.ok(ids.length > 0);
      const okRes = await result.candidateFactories.get(ids[0])!();
      assert.strictEqual(okRes.ok, true);
      if (okRes.ok) {
        assert.strictEqual(okRes.candidate.expectedOldHash, hashXmlText(leftForm));
      }
      assert.strictEqual(reads, 1);

      diskXml = leftForm.replace('id="2"', 'id="9"');
      const conflictRes = await result.candidateFactories.get(ids[0])!();
      assert.strictEqual(conflictRes.ok, false);
    });

    test('roleRightsXmlAdapter ignores stale parsedSnapshots.right when projection rewrites comparisonSourceXml', async () => {
      const leftRights = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Rights xmlns="http://v8.1c.ru/8.2/roles" version="2.20">',
        '  <setForNewObjects>false</setForNewObjects>',
        '  <independentRightsOfChildObjects>false</independentRightsOfChildObjects>',
        '  <object>',
        '    <name>Catalog.Items</name>',
        '    <right><name>Read</name><value>true</value></right>',
        '    <right><name>Update</name><value>false</value></right>',
        '  </object>',
        '</Rights>',
      ].join('\n');
      const rightRights = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Rights xmlns="http://v8.1c.ru/8.2/roles" version="2.20">',
        '  <setForNewObjects>true</setForNewObjects>',
        '  <independentRightsOfChildObjects>false</independentRightsOfChildObjects>',
        '  <object>',
        '    <name>Catalog.Items</name>',
        '    <right><name>Read</name><value>true</value></right>',
        '  </object>',
        '</Rights>',
      ].join('\n');
      const leftPath = path.join('C:\\left', 'Roles', 'R1', 'Ext', 'Rights.xml');
      const rightPath = path.join('C:\\right', 'Roles', 'R1', 'Ext', 'Rights.xml');
      const makeInput = (withParsed: boolean): AdapterCompareInput => ({
        strategy: 'right',
        leftInventory: makeInventory('C:\\left'),
        rightInventory: makeInventory('C:\\right'),
        match: {
          left: { objectId: 'l', qualifiedName: 'Role.R1', metadataType: 'Role', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: path.join('C:\\left', 'Roles', 'R1.xml'), containerPath: path.join('C:\\left', 'Roles', 'R1') },
          right: { objectId: 'r', qualifiedName: 'Role.R1', metadataType: 'Role', uuid: '11111111-1111-1111-1111-111111111111', descriptorPath: path.join('C:\\right', 'Roles', 'R1.xml'), containerPath: path.join('C:\\right', 'Roles', 'R1') },
        },
        session: makeSession(),
        artifactPaths: { left: leftPath, right: rightPath },
        snapshots: { left: leftRights, right: rightRights },
        ...(withParsed
          ? {
              parsedSnapshots: {
                left: parseXmlDocument(leftRights).root,
                right: parseXmlDocument(rightRights).root,
              },
            }
          : {}),
      });
      const withoutParsed = await roleRightsXmlAdapter.compare(makeInput(false));
      const withParsed = await roleRightsXmlAdapter.compare(makeInput(true));
      assert.deepStrictEqual(withParsed.nodes, withoutParsed.nodes);
      assert.deepStrictEqual(withParsed.diagnostics, withoutParsed.diagnostics);
    });
  });
});
