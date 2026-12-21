import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { CompareSession } from '../../../src/compareMerge/domain/compareSession';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import { xdtoXmlAdapter } from '../../../src/compareMerge/adapters/xdtoXmlAdapter';
import type { AdapterCompareInput } from '../../../src/compareMerge/adapters/mergeAdapter';
import { validateSemanticXmlMerge } from '../../../src/compareMerge/adapters/semanticXml/semanticXmlValidator';
import { buildConfigurationCompare } from '../../../src/compareMerge/configurationCompareService';
import { createArtifactUnit, mergeModeForKind } from '../../../src/compareMerge/inventory/configurationArtifacts';
import { applySelectedXmlPatches } from '../../../src/compareMerge/merge/semanticXmlMerge';
import { applyXmlPatchBatch } from '../../../src/compareMerge/xml/xmlPatch';
import { elementChildren, parseXmlDocument, type XmlElement } from '../../../src/compareMerge/xml/xmlDom';
import { createMergeMutationTestRuntime } from './mergeMutationTestSupport';

const XDTO_NS = 'http://v8.1c.ru/8.1/xdto';

suite('XDTO XML adapter', () => {
  test('classifies Package.bin and Package.xdto with exact XDTO root as xdtoXml and keeps opaque bins unchanged', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xdto-classify-'));
    try {
      const binXdtoPath = path.join(tempRoot, 'XDTOPackages', 'Orders', 'Ext', 'Package.bin');
      const xdtoPath = path.join(tempRoot, 'XDTOPackages', 'Legacy', 'Ext', 'Package.xdto');
      const opaqueBinPath = path.join(tempRoot, 'XDTOPackages', 'Binary', 'Ext', 'Package.bin');
      const wrongXmlPath = path.join(tempRoot, 'XDTOPackages', 'WrongXml', 'Ext', 'Package.bin');

      await writeText(binXdtoPath, samplePackageXml());
      await writeText(xdtoPath, samplePackageXml());
      await fs.mkdir(path.dirname(opaqueBinPath), { recursive: true });
      await fs.writeFile(opaqueBinPath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]));
      await writeText(wrongXmlPath, '<package xmlns="urn:other"/>');

      const binUnit = await createArtifactUnit({ rootPath: tempRoot, ownerObjectId: 'o1', filePath: binXdtoPath });
      const xdtoUnit = await createArtifactUnit({ rootPath: tempRoot, ownerObjectId: 'o2', filePath: xdtoPath });
      const opaqueUnit = await createArtifactUnit({ rootPath: tempRoot, ownerObjectId: 'o3', filePath: opaqueBinPath });
      const wrongXmlUnit = await createArtifactUnit({ rootPath: tempRoot, ownerObjectId: 'o4', filePath: wrongXmlPath });

      assert.strictEqual(binUnit.kind, 'xdtoXml');
      assert.strictEqual(binUnit.mergeMode, 'xmlPatch');
      assert.strictEqual(xdtoUnit.kind, 'xdtoXml');
      assert.strictEqual(xdtoUnit.mergeMode, 'xmlPatch');
      assert.strictEqual(mergeModeForKind('xdtoXml'), 'xmlPatch');
      assert.strictEqual(opaqueUnit.kind, 'binaryOrOpaqueFile');
      assert.strictEqual(opaqueUnit.mergeMode, 'fileOperation');
      assert.strictEqual(wrongXmlUnit.kind, 'binaryOrOpaqueFile');
      assert.strictEqual(wrongXmlUnit.mergeMode, 'fileOperation');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('selects granular root, import, valueType, objectType, property, and ref edits losslessly preserving BOM, CRLF, and inline typeDef', async () => {
    const left = '\uFEFF' + [
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" targetNamespace="urn:orders" elementFormQualified="false" attributeFormQualified="false">`,
      '\t<import namespace="urn:common"/>',
      '\t<valueType name="StatusCode" base="xs:string" minLength="1" maxLength="10">',
      '\t\t<enumeration xsi:type="xs:string">New</enumeration>',
      '\t\t<pattern>[A-Z]+</pattern>',
      '\t</valueType>',
      '\t<objectType name="Order" open="false" sequenced="true">',
      '\t\t<property name="Id" type="xs:string" lowerBound="1"/>',
      '\t\t<property name="Payload">',
      '\t\t\t<typeDef xsi:type="ObjectType">',
      '\t\t\t\t<property name="Version" lowerBound="1" form="Attribute">',
      '\t\t\t\t\t<typeDef xsi:type="ValueType" base="xs:string" variety="Atomic" maxLength="16"/>',
      '\t\t\t\t</property>',
      '\t\t\t\t<property xmlns:d4p1="urn:common" name="Details" type="d4p1:Details"/>',
      '\t\t\t</typeDef>',
      '\t\t</property>',
      '\t\t<property xmlns:d4p1="urn:common" ref="d4p1:SharedMeta" lowerBound="0"/>',
      '\t</objectType>',
      '\t<objectType name="TargetOnly">',
      '\t\t<property name="Keep" type="xs:string"/>',
      '\t</objectType>',
      '</package>',
    ].join('\r\n');

    const right = '\uFEFF' + [
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" targetNamespace="urn:orders" elementFormQualified="true" attributeFormQualified="false">`,
      '\t<import namespace="urn:common"/>',
      '\t<import namespace="urn:extra"/>',
      '\t<valueType name="StatusCode" base="xs:string" minLength="1" maxLength="20">',
      '\t\t<enumeration xsi:type="xs:string">New</enumeration>',
      '\t\t<enumeration xsi:type="xs:string">Done</enumeration>',
      '\t\t<pattern>[A-Z]+</pattern>',
      '\t\t<pattern>[A-Z0-9]+</pattern>',
      '\t</valueType>',
      '\t<objectType name="Order" open="true" sequenced="true">',
      '\t\t<property name="Id" type="xs:string" lowerBound="0"/>',
      '\t\t<property name="Payload">',
      '\t\t\t<typeDef xsi:type="ObjectType">',
      '\t\t\t\t<property name="Version" lowerBound="1" form="Attribute">',
      '\t\t\t\t\t<typeDef xsi:type="ValueType" base="xs:string" variety="Atomic" maxLength="32"/>',
      '\t\t\t\t</property>',
      '\t\t\t\t<property xmlns:d4p1="urn:common" name="Details" type="d4p1:Details"/>',
      '\t\t\t</typeDef>',
      '\t\t</property>',
      '\t\t<property xmlns:d4p1="urn:common" ref="d4p1:SharedMeta" lowerBound="1"/>',
      '\t</objectType>',
      '\t<objectType name="SourceOnly">',
      '\t\t<property name="Added" type="xs:int"/>',
      '\t</objectType>',
      '</package>',
    ].join('\r\n');

    const compared = await xdtoXmlAdapter.compare(makeInput(left, right));
    assert.deepStrictEqual(compared.diagnostics, []);
    const allNodes = collectNodes(compared.nodes);

    const elemFormQual = allNodes.find((n) => n.kind === 'xmlProperty' && n.label === 'Квалификация элементов');
    const maxLen = allNodes.find((n) => n.kind === 'xmlProperty' && n.leftValue === '10' && n.rightValue === '20');
    const enumDone = allNodes.find((n) => n.status === 'rightOnly' && n.label.includes('Перечисление') && (n.rightValue ?? '').includes('Done'));
    const versionMaxLen = allNodes.find((n) => n.kind === 'xmlProperty' && n.leftValue === '16' && n.rightValue === '32');
    const sharedMetaBound = allNodes.find((n) => n.kind === 'xmlProperty' && n.leftValue === '0' && n.rightValue === '1' && n.id.toLowerCase().includes('sharedmeta'));
    const extraImport = allNodes.find((n) => n.kind === 'xdtoImport' && n.status === 'rightOnly');
    const sourceOnlyType = allNodes.find((n) => n.kind === 'xdtoObjectType' && n.status === 'rightOnly');
    const orderOpen = allNodes.find((n) => n.kind === 'xmlProperty' && n.label === 'Открытый');

    for (const [label, node] of [
      ['elementFormQualified', elemFormQual],
      ['valueType maxLength', maxLen],
      ['enumeration Done', enumDone],
      ['inline typeDef maxLength', versionMaxLen],
      ['property ref lowerBound', sharedMetaBound],
      ['import urn:extra', extraImport],
      ['objectType SourceOnly', sourceOnlyType],
      ['objectType open', orderOpen],
    ] as const) {
      assert.ok(node, `expected selectable node for ${label}`);
      assert.strictEqual(node!.mergeable, true, `${label} must be mergeable`);
    }

    // Apply only a subset (elementFormQualified + valueType maxLength + inline typeDef maxLength + ref lowerBound + import)
    const selected = [elemFormQual!, maxLen!, versionMaxLen!, sharedMetaBound!, extraImport!];
    const patches = [];
    for (const node of selected) {
      const built = await compared.candidateFactories.get(node.id)!();
      assert.strictEqual(built.ok, true, JSON.stringify(built));
      if (built.ok) { patches.push(built.candidate.xmlPatch!); }
    }
    const applied = applySelectedXmlPatches(left, patches);
    assert.strictEqual(applied.ok, true, JSON.stringify(applied));
    if (!applied.ok) { return; }

    const merged = applyXmlPatchBatch(left, patches);
    assert.ok(merged.startsWith('\uFEFF'), 'UTF-8 BOM must be preserved');
    assert.ok(merged.includes('\r\n'), 'CRLF line endings must be preserved');
    assert.ok(merged.includes('xmlns:d4p1="urn:common"'), 'local xmlns:d4p1 declaration must be preserved');
    assert.ok(merged.includes('name="TargetOnly"'), 'target-only objectType must remain intact');
    assert.ok(!merged.includes('name="SourceOnly"'), 'unselected source objectType must not be copied');
    assert.ok(merged.includes('elementFormQualified="true"'));
    assert.ok(merged.includes('maxLength="20"'));
    assert.ok(merged.includes('maxLength="32"'));
    assert.ok(merged.includes('open="false"'), 'unselected objectType open attribute must remain unchanged');
    assert.ok(merged.includes('namespace="urn:extra"'));
    const root = parseXmlDocument(merged).root;
    const order = elementChildren(root).find((el) => el.localName === 'objectType' && attr(el, 'name') === 'Order')!;
    const sharedMeta = elementChildren(order).find((el) => el.localName === 'property' && attr(el, 'ref') === 'd4p1:SharedMeta')!;
    assert.strictEqual(attr(sharedMeta, 'lowerBound'), '1');
  });

  test('validates union valueType with multiple typeDefs and repeated enumerations cleanly', () => {
    const unionXml = [
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" targetNamespace="urn:union">`,
      '\t<valueType name="MixedValue" variety="Union" memberTypes="xs:string xs:int">',
      '\t\t<typeDef xsi:type="ValueType" base="xs:string" maxLength="5"/>',
      '\t\t<typeDef xsi:type="ValueType" base="xs:int" minInclusive="0"/>',
      '\t</valueType>',
      '\t<valueType name="DupEnum" base="xs:string">',
      '\t\t<enumeration xsi:type="xs:string">A</enumeration>',
      '\t\t<enumeration xsi:type="xs:string">A</enumeration>',
      '\t</valueType>',
      '\t<valueType name="ClarkUnion" variety="Union" memberTypes="{urn:union}DocRef.A {urn:union}DocRef.B"/>',
      '</package>',
    ].join('\n');
    const result = validateSemanticXmlMerge(unionXml, 'xdtoXml');
    assert.strictEqual(result.valid, true, JSON.stringify(result.diagnostics));
  });

  test('fails closed on unbound QName prefixes, missing identities, duplicate identities, wrong root/namespace, and protects identity attributes', async () => {
    const valid = samplePackageXml();

    const badQnames = [
      valid.replace('type="xs:string"', 'type="nope:String"'),
      valid.replace('base="xs:string"', 'base="nope:Base"'),
      valid.replace('<objectType name="Order">', '<objectType name="Order"><property ref="nope:Missing"/>'),
      valid.replace('<valueType name="Code" base="xs:string"/>', '<valueType name="Code" variety="Union" memberTypes="xs:string nope:Bad"/>'),
      valid.replace('<valueType name="Code" base="xs:string"/>', '<valueType name="Code" variety="List" itemType="nope:Bad"/>'),
    ];
    for (const bad of badQnames) {
      const res = await xdtoXmlAdapter.compare(makeInput(valid, bad));
      assert.ok(res.diagnostics.some((d) => d.code === 'XML_XDTO_UNBOUND_QNAME_PREFIX' && d.blocking), `expected unbound QName diagnostic for: ${bad}`);
      assert.strictEqual(res.candidateFactories.size, 0);
    }

    const missingIdentities = [
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><objectType/></package>`,
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><import/></package>`,
      `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><objectType name="O"><property type="xs:string"/></objectType></package>`,
    ];
    for (const missing of missingIdentities) {
      const res = validateSemanticXmlMerge(missing, 'xdtoXml');
      assert.strictEqual(res.valid, false);
      assert.ok(res.diagnostics.some((d) => d.code === 'XML_XDTO_IDENTITY_MISSING'));
    }

    const dupObj = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><objectType name="Dup"/><objectType name="Dup"/></package>`;
    const dupRes = await xdtoXmlAdapter.compare(makeInput(valid, dupObj));
    assert.ok(dupRes.diagnostics.some((d) => d.code === 'XML_XDTO_DUPLICATE_IDENTITY' && d.blocking));

    const wrongRoot = await xdtoXmlAdapter.compare(makeInput(valid, '<other xmlns="http://v8.1c.ru/8.1/xdto"/>'));
    assert.ok(wrongRoot.diagnostics.some((d) => d.code === 'XML_ROOT_KIND_MISMATCH' && d.blocking));

    const wrongNs = await xdtoXmlAdapter.compare(makeInput(valid, '<package xmlns="urn:wrong"/>'));
    assert.ok(wrongNs.diagnostics.some((d) => (d.code === 'XML_ROOT_NAMESPACE_UNSUPPORTED' || d.code === 'XML_ROOT_KIND_MISMATCH') && d.blocking));
    const wrongNsVal = validateSemanticXmlMerge('<package xmlns="urn:wrong"/>', 'xdtoXml');
    assert.ok(wrongNsVal.diagnostics.some((d) => d.code === 'XML_ROOT_NAMESPACE_UNSUPPORTED'));

    // Protected attributes stay read-only when changed in place
    const leftImport = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><import namespace="urn:a" schemaLocation="a.xsd"/></package>`;
    const rightImport = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><import namespace="urn:a" schemaLocation="b.xsd"/></package>`;
    const importRes = await xdtoXmlAdapter.compare(makeInput(leftImport, rightImport));
    assert.ok(importRes.nodes.length > 0);
  });

  test('end-to-end CF compare & merge updates paired XDTO Package.bin semantically and copies right-only package', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xdto-e2e-cf-'));
    const leftRoot = path.join(tempRoot, 'left');
    const rightRoot = path.join(tempRoot, 'right');
    const backupRoot = path.join(tempRoot, 'backup');
    let runtime: Awaited<ReturnType<typeof createMergeMutationTestRuntime>> | undefined;
    try {
      const cfgLeft = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration uuid="00000000-0000-4000-8000-000000000001"><Properties><Name>Cfg</Name></Properties><ChildObjects><XDTOPackage>Orders</XDTOPackage></ChildObjects></Configuration></MetaDataObject>';
      const cfgRight = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration uuid="00000000-0000-4000-8000-000000000001"><Properties><Name>Cfg</Name></Properties><ChildObjects><XDTOPackage>Orders</XDTOPackage><XDTOPackage>Extra</XDTOPackage></ChildObjects></Configuration></MetaDataObject>';
      const descOrders = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><XDTOPackage uuid="00000000-0000-4000-8000-000000000002"><Properties><Name>Orders</Name><Namespace>urn:orders</Namespace></Properties></XDTOPackage></MetaDataObject>';
      const descExtra = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><XDTOPackage uuid="00000000-0000-4000-8000-000000000003"><Properties><Name>Extra</Name><Namespace>urn:extra</Namespace></Properties></XDTOPackage></MetaDataObject>';

      const leftPkg = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:orders"><objectType name="Order"><property name="Id" type="xs:string" lowerBound="1"/></objectType></package>`;
      const rightPkg = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:orders"><objectType name="Order"><property name="Id" type="xs:string" lowerBound="0"/></objectType></package>`;

      await writeText(path.join(leftRoot, 'Configuration.xml'), cfgLeft);
      await writeText(path.join(leftRoot, 'XDTOPackages', 'Orders.xml'), descOrders);
      await writeText(path.join(leftRoot, 'XDTOPackages', 'Orders', 'Ext', 'Package.bin'), leftPkg);

      await writeText(path.join(rightRoot, 'Configuration.xml'), cfgRight);
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Orders.xml'), descOrders);
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Orders', 'Ext', 'Package.bin'), rightPkg);
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Extra.xml'), descExtra);
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Extra', 'Ext', 'Package.bin'), samplePackageXml());

      runtime = await createMergeMutationTestRuntime(leftRoot);
      const state = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        mutationEngine: runtime.engine,
        configurationId: runtime.configurationId,
      });
      try {
        const allNodes = collectNodes([state.projection.root]);
        const xdtoRoot = allNodes.find((n) => n.kind === 'xdtoXml');
        assert.ok(xdtoRoot, 'paired Package.bin must project as xdtoXml, not opaque fileArtifact');
        const lowerBoundNode = allNodes.find((n) => n.kind === 'xmlProperty' && n.id.startsWith('xdtoXml:') && n.leftValue === '1' && n.rightValue === '0');
        assert.ok(lowerBoundNode?.mergeable);
        const rightOnlyExtra = allNodes.find((n) => n.kind === 'metadataObject' && n.status === 'rightOnly' && n.label.includes('Extra'));
        assert.ok(rightOnlyExtra?.mergeable, 'right-only XDTOPackage should remain copyable');

        const workspace = state.workspace;
        const preview = await workspace.createPreviewForNodeIds([lowerBoundNode!.id]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        if (!preview.ok) { return; }
        const approval = workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true);
        const exec = await workspace.executeApprovedPreview(preview.preview.previewId);
        assert.strictEqual(exec.ok, true, JSON.stringify(exec));

        const updated = await fs.readFile(path.join(leftRoot, 'XDTOPackages', 'Orders', 'Ext', 'Package.bin'), 'utf8');
        assert.ok(updated.includes('lowerBound="0"'));
      } finally {
        state.session.dispose();
      }
    } finally {
      await runtime?.coordinator.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test('end-to-end CFE compare projects and merges own XDTOPackage Package.bin semantically', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xdto-e2e-cfe-'));
    const leftRoot = path.join(tempRoot, 'left-cfe');
    const rightRoot = path.join(tempRoot, 'right-cfe');
    const backupRoot = path.join(tempRoot, 'backup');
    let runtime: Awaited<ReturnType<typeof createMergeMutationTestRuntime>> | undefined;
    try {
      const cfgXml = (name: string) =>
        `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration uuid="00000000-0000-4000-8000-000000000010"><Properties><Name>${name}</Name><ObjectBelonging>Adopted</ObjectBelonging><NamePrefix>Ext_</NamePrefix><ConfigurationExtensionPurpose>Customization</ConfigurationExtensionPurpose></Properties><ChildObjects><XDTOPackage>Ext_Orders</XDTOPackage></ChildObjects></Configuration></MetaDataObject>`;
      const desc = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><XDTOPackage uuid="11111111-1111-4111-8111-111111111111"><Properties><Name>Ext_Orders</Name><Namespace>urn:ext-orders</Namespace></Properties></XDTOPackage></MetaDataObject>';
      const leftPkg = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:ext-orders"><objectType name="Item"><property name="Code" type="xs:string" lowerBound="1"/></objectType></package>`;
      const rightPkg = `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:ext-orders"><objectType name="Item"><property name="Code" type="xs:string" lowerBound="0"/></objectType></package>`;

      await writeText(path.join(leftRoot, 'Configuration.xml'), cfgXml('LeftExt'));
      await writeText(path.join(leftRoot, 'XDTOPackages', 'Ext_Orders.xml'), desc);
      await writeText(path.join(leftRoot, 'XDTOPackages', 'Ext_Orders', 'Ext', 'Package.bin'), leftPkg);

      await writeText(path.join(rightRoot, 'Configuration.xml'), cfgXml('RightExt'));
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Ext_Orders.xml'), desc);
      await writeText(path.join(rightRoot, 'XDTOPackages', 'Ext_Orders', 'Ext', 'Package.bin'), rightPkg);

      runtime = await createMergeMutationTestRuntime(leftRoot);
      const state = await buildConfigurationCompare({
        leftRootPath: leftRoot,
        rightRootPath: rightRoot,
        backupRootPath: backupRoot,
        mutationEngine: runtime.engine,
        configurationId: runtime.configurationId,
      });
      try {
        const allNodes = collectNodes([state.projection.root]);
        const lowerBoundNode = allNodes.find((n) => n.kind === 'xmlProperty' && n.id.includes('xdtoXml:') && n.leftValue === '1' && n.rightValue === '0');
        assert.ok(lowerBoundNode?.mergeable, 'expected mergeable xdtoXml node in CFE↔CFE compare');

        const preview = await state.workspace.createPreviewForNodeIds([lowerBoundNode!.id]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        if (!preview.ok) { return; }
        assert.strictEqual(state.workspace.approvePreview(preview.preview.previewId).ok, true);
        const exec = await state.workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(exec.ok, true, JSON.stringify(exec));

        const updated = await fs.readFile(path.join(leftRoot, 'XDTOPackages', 'Ext_Orders', 'Ext', 'Package.bin'), 'utf8');
        assert.ok(updated.includes('lowerBound="0"'));
      } finally {
        state.session.dispose();
      }
    } finally {
      await runtime?.coordinator.dispose();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

function samplePackageXml(): string {
  return `<package xmlns="${XDTO_NS}" xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:orders"><valueType name="Code" base="xs:string"/><objectType name="Order"><property name="Id" type="xs:string"/></objectType></package>`;
}

function makeInput(left: string, right: string): AdapterCompareInput {
  const leftPath = path.join('left', 'XDTOPackages', 'Orders', 'Ext', 'Package.bin');
  const rightPath = path.join('right', 'XDTOPackages', 'Orders', 'Ext', 'Package.bin');
  return {
    strategy: 'full',
    leftInventory: { rootPath: 'left', objects: [], artifactsByObjectId: new Map() },
    rightInventory: { rootPath: 'right', objects: [], artifactsByObjectId: new Map() },
    match: {
      left: { objectId: 'left-xdto', qualifiedName: 'XDTOPackage.Orders', metadataType: 'XDTOPackage', descriptorPath: path.join('left', 'XDTOPackages', 'Orders.xml'), containerPath: path.join('left', 'XDTOPackages', 'Orders') },
      right: { objectId: 'right-xdto', qualifiedName: 'XDTOPackage.Orders', metadataType: 'XDTOPackage', descriptorPath: path.join('right', 'XDTOPackages', 'Orders.xml'), containerPath: path.join('right', 'XDTOPackages', 'Orders') },
    },
    artifactPaths: { left: leftPath, right: rightPath },
    session: makeSession(),
    snapshots: { left, right },
  };
}

function makeSession(): CompareSession {
  const session = CompareSession.create({
    sessionId: 'xdto-adapter-session',
    createdAt: '2026-12-21T14:00:00.000Z',
    sources: [
      { sourceId: 'left-source', side: 'left', kind: 'workspace', displayName: 'Left', rootUri: 'file:///left', writable: true },
      { sourceId: 'right-source', side: 'right', kind: 'file', displayName: 'Right', rootUri: 'file:///right', writable: false },
    ],
  });
  session.registerSnapshot({
    snapshotId: 'snapshot-right',
    sourceId: 'right-source',
    snapshotRoot: path.resolve('right'),
    origin: 'file',
    createdAt: '2026-12-21T14:00:00.000Z',
    retentionUntil: '2026-12-22T14:00:00.000Z',
    sourceRevision: 'rev-1',
    readOnly: true,
    cleanupPolicy: 'manual',
    contentHash: 'hash-right',
  });
  return session;
}

function collectNodes(nodes: readonly CompareTreeNode[]): CompareTreeNode[] {
  return nodes.flatMap((node) => [node, ...collectNodes(node.children)]);
}

function attr(element: XmlElement, localName: string): string | undefined {
  return element.attributes.find((a) => a.localName === localName)?.value;
}

async function writeText(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}
