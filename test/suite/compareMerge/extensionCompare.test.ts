import * as assert from 'assert';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
  buildConfigurationCompare,
  type ConfigurationCompareInput,
  type ConfigurationCompareResult,
} from '../../../src/compareMerge/configurationCompareService';
import { toWebviewPayload } from '../../../src/compareMerge/configCompareProvider';
import { pairedXmlSidecars } from '../../../src/compareMerge/extensions/extensionSemanticProjection';
import { indexExtensionMetadataRoot, type ExtensionIndexedObject, type ExtensionMetadataIndex } from '../../../src/compareMerge/extensions/extensionMetadataIndex';
import { createExtensionBslBaseOwnerLookupContext } from '../../../src/compareMerge/extensions/extensionBslBaseOwnerLookup';
import { analyzeExtensionTransfers, type ExtensionTransferRow } from '../../../src/compareMerge/extensions/extensionTransfer';
import { projectExtensionStandardBslModules } from '../../../src/compareMerge/extensions/extensionBslModules';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import type { CompareBuildProgress } from '../../../src/compareMerge/compareProgress';
import type { CompareDisplayNode } from '../../../src/compareMerge/projection/compareDisplayTree';
import { elementChildren, parseXmlDocument, textContent, type XmlElement } from '../../../src/compareMerge/xml/xmlDom';
import { namespaceUriForName } from '../../../src/compareMerge/adapters/semanticXml/semanticXmlIdentity';
import { getMetadataTypeDescriptorByRootTag, METADATA_TYPE_DESCRIPTORS } from '../../../src/constants/metadataTypeDescriptors';
import { createMergeMutationTestRuntime } from './mergeMutationTestSupport';
import {
  createExtensionCompareTempRoot,
  metadataObjectXml,
  pathExists,
  readUtf8,
  writeCompareBytes,
  writeDesignerConfiguration,
  writeMetadataObject,
  type ExtensionCompareConfigurationFixture,
  type ExtensionCompareObjectFixture,
  type ExtensionCompareRootType,
} from '../../helpers/extensionCompareFixtures';

const FORMATS = ['2.17', '2.18', '2.19', '2.20', '2.21'] as const;
const ROOT_TYPES: readonly ExtensionCompareRootType[] = METADATA_TYPE_DESCRIPTORS.map(({ designerRootTag }) => designerRootTag);
const REGISTER_ROOT_TYPES = [
  'InformationRegister',
  'AccumulationRegister',
  'AccountingRegister',
  'CalculationRegister',
] as const satisfies readonly ExtensionCompareRootType[];

const UUID = {
  targetConfiguration: '11111111-1111-4111-8111-111111111111',
  sourceConfiguration: '22222222-2222-4222-8222-222222222222',
  catalog: '33333333-3333-4333-8333-333333333333',
  catalogLocal: '44444444-4444-4444-8444-444444444444',
  catalogOther: '55555555-5555-4555-8555-555555555555',
  commonModule: '66666666-6666-4666-8666-666666666666',
  commonModuleLocal: '77777777-7777-4777-8777-777777777777',
  secondCatalog: '88888888-8888-4888-8888-888888888888',
} as const;

const CASEFOLD_UUID = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const BASE_ANCHOR_UUID = 'a1020304-5060-4708-90ab-cdef01234567';
const TARGET_LOCAL_UUID = 'b1020304-5060-4708-90ab-cdef01234567';
const OTHER_LOCAL_UUID = 'c1020304-5060-4708-90ab-cdef01234567';

suite('Extension-aware configuration compare', () => {
  test('indexes adopted base owners once per compare, preserves ambiguity, and does not reuse stale indexes', () => {
    const countedRoot = (objects: ExtensionIndexedObject[]) => {
      const root = semanticIndex('same-base-path', 'left', 'cf', objects);
      let iterations = 0;
      Object.defineProperty(root, 'objects', { value: new Proxy(objects, {
        get(target, property, receiver) {
          if (property === Symbol.iterator || property === 'filter') {iterations += 1;}
          return Reflect.get(target, property, receiver) as unknown;
        },
      }) });
      return { root, iterations: () => iterations };
    };
    const ownerUuid = (index: number): string => `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`;
    const owners = Array.from({ length: 12 }, (_, index) => semanticIndexedObject({
      sourceId: 'same-base-source', side: 'left', ownership: 'own', uuid: ownerUuid(index + 1),
      descriptorRelativePath: `Catalogs/Owner${index + 1}.xml`,
    }));
    owners.push(semanticIndexedObject({
      sourceId: 'same-base-source', side: 'left', ownership: 'own', uuid: ownerUuid(1),
      descriptorRelativePath: 'Catalogs/Duplicate.xml',
    }));
    const initial = countedRoot(owners);
    const initialLookup = createExtensionBslBaseOwnerLookupContext();
    for (let index = 2; index <= 12; index += 1) {
      const uuid = index === 2 ? ownerUuid(index).toUpperCase() : ownerUuid(index);
      assert.strictEqual(initialLookup.lookup(initial.root, 'Catalog', uuid).state, 'found');
    }
    assert.strictEqual(initialLookup.lookup(initial.root, 'Catalog', ownerUuid(1)).state, 'ambiguous');
    assert.strictEqual(initialLookup.lookup(initial.root, 'catalog', ownerUuid(2)).state, 'missing', 'metadata type equality remains exact');
    assert.strictEqual(initial.iterations(), 1, 'many adopted owner lookups share one root traversal');

    const fresh = countedRoot([semanticIndexedObject({
      sourceId: 'same-base-source', side: 'left', ownership: 'own', uuid: ownerUuid(99),
      descriptorRelativePath: 'Catalogs/Owner99.xml',
    })]);
    const nextCompareLookup = createExtensionBslBaseOwnerLookupContext();
    assert.strictEqual(nextCompareLookup.lookup(fresh.root, 'Catalog', ownerUuid(99)).state, 'found');
    assert.strictEqual(nextCompareLookup.lookup(fresh.root, 'Catalog', ownerUuid(1)).state, 'missing');
    assert.strictEqual(fresh.iterations(), 1, 'a later compare indexes the fresh base snapshot');
  });

  test('pairs normalized owner-relative Form and Predefined sidecars without collapsing Linux case-distinct forms', async () => {
    const sidecarFiles = [
      'Forms/Main/Ext/Form.xml',
      'Forms/main/Ext/Form.xml',
      'Forms/Secondary/Ext/Form.xml',
      'Ext/Predefined.xml',
    ].map((relativePath, index) => ({ relativePath: `Catalogs/Owner/${relativePath}`, hash: String(index).padStart(64, '0') }));
    const target = indexedSidecarOwner('left-source', 'left', sidecarFiles);
    const incoming = indexedSidecarOwner('right-source', 'right', sidecarFiles);
    const result = await withPlatform('linux', async () => pairedXmlSidecars(target, incoming));

    assert.deepStrictEqual(result.duplicatePaths, []);
    assert.deepStrictEqual(result.pairs.map((pair) => pair.relativePath).sort(), [
      'Ext/Predefined.xml',
      'Forms/Main/Ext/Form.xml',
      'Forms/Secondary/Ext/Form.xml',
      'Forms/main/Ext/Form.xml',
    ]);
    assert.strictEqual(result.pairs.filter((pair) => pair.kind === 'formXml').length, 3);
    assert.strictEqual(result.pairs.filter((pair) => pair.kind === 'predefinedXml').length, 1);
  });

  test('uses and leases the exact nested Template descriptor version for its DCS sidecar', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Template>PrintTemplate</Template>',
      };
      const writeRoots = async (targetTemplateVersion: string, sourceTemplateVersion: string) => {
        await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [mdClassesFixture(owner)] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [mdClassesFixture(owner)] });
        const descriptor = (version: string) =>
          `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="${version}"><Template uuid="99999999-9999-4999-8999-999999999999"><Properties><Name>PrintTemplate</Name></Properties></Template></MetaDataObject>`;
        await writeCompareBytes(target, 'Catalogs/Products/Templates/PrintTemplate.xml', descriptor(targetTemplateVersion));
        await writeCompareBytes(source, 'Catalogs/Products/Templates/PrintTemplate.xml', descriptor(sourceTemplateVersion));
        await writeCompareBytes(target, 'Catalogs/Products/Templates/PrintTemplate/Ext/Template.xml', extensionDcsXml('SELECT 1'));
        await writeCompareBytes(source, 'Catalogs/Products/Templates/PrintTemplate/Ext/Template.xml', extensionDcsXml('SELECT 2'));
      };

      await writeRoots('2.20', '2.22');
      const unsupportedVersionCompare = await openCompare(tempRoot, target, source);
      try {
        const unsupported = unsupportedVersionCompare.result.session.state.messages.find((message) =>
          message.code === 'XML_DCS_OWNER_VERSION_UNSUPPORTED',
        );
        assert.ok(unsupported, `the nested 2.22 Template must block DCS despite a 2.20 parent Catalog: ${JSON.stringify(unsupportedVersionCompare.result.session.state.messages)}`);
        assert.match(unsupported!.suggestedAction ?? '', /исходного дескриптора «2\.22»/u);
      } finally {
        await unsupportedVersionCompare.dispose();
      }

      await fs.rm(target, { recursive: true, force: true });
      await fs.rm(source, { recursive: true, force: true });
      await writeRoots('2.20', '2.20');
      const leaseCompare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const query = collectNodes(leaseCompare.result.projection.root).find((node) =>
          node.kind === 'xmlProperty' && node.payloadRef?.includes('query') && node.rightValue?.includes('SELECT 2'),
        );
        assert.ok(query, `a selected DCS query change should be available: ${JSON.stringify(collectNodes(leaseCompare.result.projection.root).map((node) => ({label: node.label, kind: node.kind, state: node.mergeState})))}`);
        const preview = await leaseCompare.result.workspace.createPreviewForNodeIds([query!.id]);
        assert.strictEqual(preview.ok, true, JSON.stringify(preview));
        if (!preview.ok) {return;}
        await fs.writeFile(path.join(source, 'Catalogs/Products/Templates/PrintTemplate.xml'),
          (await readUtf8(source, 'Catalogs/Products/Templates/PrintTemplate.xml')).replace('version="2.20"', 'version="2.21"'),
          'utf8');
        const approval = leaseCompare.result.workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await leaseCompare.result.workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(execution.ok, false, JSON.stringify(execution));
        assert.ok(execution.result?.failed.some((operation) => operation.code === 'MERGE_WITNESS_MISMATCH'), JSON.stringify(execution));
        assert.strictEqual(await readUtf8(target, 'Catalogs/Products/Templates/PrintTemplate/Ext/Template.xml'), extensionDcsXml('SELECT 1'));
      } finally {
        await leaseCompare.dispose();
      }
    });
  });

  test('copies a nested Form registration with its captured package while preserving target-only siblings', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cf');
      const owner = (childObjectsXml: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture)
            .replace('<MetaDataObject', '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"'),
        };
      };
      await writeDesignerConfiguration(target, { objects: [owner('')] });
      await writeDesignerConfiguration(source, { objects: [owner('<Form>Editor</Form>')] });
      const nestedDescriptor = (synonym: string): string =>
        `<?xml version="1.0"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="99999999-9999-4999-8999-999999999999"><Properties><Name>Editor</Name><Synonym>${synonym}</Synonym></Properties></Form></MetaDataObject>`;
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Editor.xml', nestedDescriptor('source editor'));
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Editor/Ext/Form.xml', '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Events/><ChildItems/></Form>');
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Editor/Ext/Form.bin', Buffer.from([0, 255, 17]));
      await writeCompareBytes(target, 'Catalogs/Products/Forms/Existing/Ext/Form.xml', '<Form version="2.20"><WindowTitle>keep sibling</WindowTitle></Form>');
      const siblingBefore = await fs.readFile(path.join(target, 'Catalogs/Products/Forms/Existing/Ext/Form.xml'));

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const packageRegistration = collectNodes(compare.result.projection.root).find((node) =>
          node.mergeable && node.kind === 'xmlElement' && node.label.includes('Форма') && node.rightValue?.includes('Editor'));
        assert.ok(packageRegistration, 'new nested Form registration should be selectable as a linked package');
        const preview = await createPreview(compare.result, [packageRegistration!.id]);
        await execute(compare.result, preview.previewId);

        assertMdClassesElementText(await readUtf8(target, 'Catalogs/Products.xml'), 'Form', 'Editor');
        assert.match(await readUtf8(target, 'Catalogs/Products/Forms/Editor.xml'), /source editor/u);
        assert.match(await readUtf8(target, 'Catalogs/Products/Forms/Editor/Ext/Form.xml'), /<Events\s*\/>/u);
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products/Forms/Editor/Ext/Form.bin')), Buffer.from([0, 255, 17]));
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products/Forms/Existing/Ext/Form.xml')), siblingBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('publishes completed CFE semantic rows read-only and preserves authoritative projection parity', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const objects: ExtensionCompareObjectFixture[] = [
        { type: 'Catalog', name: 'First', uuid: UUID.catalog },
        { type: 'Catalog', name: 'Second', uuid: UUID.secondCatalog },
        { type: 'CommonModule', name: 'Shared', uuid: UUID.commonModule },
      ];
      const incomingObjects: ExtensionCompareObjectFixture[] = [
        { ...objects[0]!, propertiesXml: '<Comment>incoming</Comment>' },
        ...objects.slice(1),
      ];
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: incomingObjects });

      const progress: CompareBuildProgress[] = [];
      const input: ConfigurationCompareInput = {
        leftRootPath: target,
        rightRootPath: source,
        backupRootPath: path.join(tempRoot, 'backups'),
        onProgress: (update) => progress.push(update),
      };
      const observed = await buildConfigurationCompare(input);
      try {
        const unobserved = await buildConfigurationCompare({ ...input, onProgress: undefined });
        try {
          const semanticSnapshots = progress.filter((update) => update.phase === 'projecting'
            && update.completed !== undefined && update.completed > 0 && update.projection);
          assert.ok(semanticSnapshots.length > 0,
            `expected completed semantic row snapshots: ${JSON.stringify(progress.map(({ phase, completed, total }) => ({ phase, completed, total })))}`);
          let previousCompleted = 0;
          for (const update of semanticSnapshots) {
            assert.ok(update.completed! >= previousCompleted, 'completed row count must not move backwards');
            previousCompleted = update.completed!;
            const objectGroup = update.projection!.root.children.find((node) => node.kind === 'extensionObjectGroup');
            const completedRows = objectGroup?.children ?? [];
            assert.strictEqual(completedRows.length, update.completed, 'partial projections contain only completed semantic rows');
            assert.strictEqual(update.projection!.stats.mergeable, 0, 'partial snapshots must not expose executable rows');
            assert.ok(collectNodes(update.projection!.root).every((node) => node.mergeable !== true), 'every partial node must be read-only');
          }

          assert.deepStrictEqual(observed.projection, unobserved.projection,
            'observing progress must not change the final authoritative projection');
          assert.deepStrictEqual(observed.workspace.listMergeableNodeIds(), unobserved.workspace.listMergeableNodeIds(),
            'observing progress must not change final canonical candidate IDs');
        } finally {
          unobserved.workspace.dispose();
        }
      } finally {
        observed.workspace.dispose();
      }

      const cancellation = { isCancellationRequested: false };
      let cancelledAfterFirstSemanticRow = false;
      await assert.rejects(buildConfigurationCompare({
        ...input,
        onProgress: (update) => {
          if (update.phase === 'projecting' && update.completed === 1 && update.projection) {
            cancelledAfterFirstSemanticRow = true;
            cancellation.isCancellationRequested = true;
          }
        },
        cancellation,
      }), (error: unknown) => (error as { code?: unknown } | undefined)?.code === 'CONFIGURATION_COMPARE_CANCELLED');
      assert.strictEqual(cancelledAfterFirstSemanticRow, true, 'cancellation is exercised after the first completed semantic row');
    });
  });

  test('admits the supported root types across Designer XML 2.17–2.21', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      for (const version of FORMATS) {
        for (const type of ROOT_TYPES) {
          const caseRoot = path.join(tempRoot, `${version.replace('.', '-')}-${type}`);
          const target = path.join(caseRoot, 'target-cf');
          const source = path.join(caseRoot, 'source-cfe');
          const object: ExtensionCompareObjectFixture = {
            type,
            name: `Ext_${type}_${version.replace('.', '')}`,
            uuid: UUID.catalog,
            belonging: 'Own',
          };
          await writeDesignerConfiguration(target, { version });
          await writeDesignerConfiguration(source, {
            version,
            purpose: 'Customization',
            namePrefix: 'Ext_',
            objects: [object],
          });

          const compare = await openCompare(tempRoot, target, source);
          try {
            assert.strictEqual(compare.result.workspace.listMergeableNodeIds().length, 1,
              `${type} ${version} should be a selectable own-object transfer`);
            assert.strictEqual(compare.result.workspace.payload.comparisonInfo?.mode, 'extension');
          } finally {
            await compare.dispose();
          }
        }
      }
    });
  });

  test('copies all registry root types and nested artifacts in every own-transfer direction', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      const directions = [
        { id: 'cf-to-cfe', leftCfe: true, rightCfe: false },
        { id: 'cfe-to-cf', leftCfe: false, rightCfe: true },
        { id: 'cfe-to-cfe', leftCfe: true, rightCfe: true },
      ] as const;

      for (const direction of directions) {
        const caseRoot = path.join(tempRoot, direction.id);
        const base = direction.id === 'cf-to-cfe' ? path.join(caseRoot, 'unrelated-base-cf') : undefined;
        const target = path.join(caseRoot, 'target');
        const source = path.join(caseRoot, 'source');
        const incomingObjects = createOwnTransferRegistryObjects(1, 'source');
        const targetObjects = direction.id === 'cfe-to-cfe'
          ? incomingObjects.map((object) => ({ ...object, propertiesXml: '<Comment>target version</Comment>' }))
          : [];
        await writeDesignerConfiguration(target, {
          ...(direction.leftCfe ? { purpose: 'Customization', namePrefix: 'Ext_' } : {}),
          objects: targetObjects,
        });
        await writeDesignerConfiguration(source, {
          ...(direction.rightCfe ? { purpose: 'Customization', namePrefix: 'Ext_' } : {}),
          objects: incomingObjects,
        });
        if (base) {
          await writeDesignerConfiguration(base);
        }
        if (targetObjects.length > 0) {
          await writeRegistrySidecars(target, targetObjects, 'target');
        }
        await writeRegistrySidecars(source, incomingObjects, 'source');
        const sourceBinarySnapshots = await snapshotBinaryRegistrySidecars(source, incomingObjects);

        const compare = await openCompare(tempRoot, target, source, {
          withRuntime: true,
          ...(base ? { extensionBaseRoots: { left: base } } : {}),
        });
        try {
          const nodeIds = mergeableTransferRowIds(compare.result);
          assert.strictEqual(nodeIds.length, ROOT_TYPES.length,
            `${direction.id}: every registered metadata root should be mergeable`);
          const preview = await createPreview(compare.result, nodeIds);
          await execute(compare.result, preview.previewId);

          for (const object of incomingObjects) {
            const descriptor = registryDescriptor(object.type);
            const descriptorXml = await readUtf8(target, `${descriptor.designerFolder}/${object.name}.xml`);
            assert.match(descriptorXml, new RegExp(`<${descriptor.designerRootTag} uuid="${object.uuid}"`, 'u'),
              `${direction.id}: ${object.type} descriptor should retain its UUID`);
            const markerPath = path.join(
              target,
              descriptor.designerFolder,
              object.name,
              'Ext',
              'Issue336',
              'marker.bin',
            );
            if (isBinaryRegistryRoot(object.type)) {
              assert.deepStrictEqual(await fs.readFile(markerPath), binaryRegistryMarker(),
                `${direction.id}: ${object.type} binary sidecar should preserve bytes`);
            } else {
              const copiedMarker = await fs.readFile(markerPath, 'utf8');
              assert.strictEqual(copiedMarker, `source:${object.type}:${object.name}`,
                `${direction.id}: ${object.type} nested sidecar should be copied`);
            }
            const registrations = await readUtf8(target, 'Configuration.xml');
            assert.strictEqual((registrations.match(new RegExp(`<${descriptor.designerRootTag}>${object.name}<\\/${descriptor.designerRootTag}>`, 'gu')) ?? []).length, 1,
              `${direction.id}: ${object.type} should have exactly one canonical root registration`);
          }
          for (const snapshot of sourceBinarySnapshots) {
            assert.strictEqual(sha256(await fs.readFile(snapshot.path)), snapshot.hash,
              `${direction.id}: source binary sidecars should remain unchanged`);
          }

          for (let index = 0; index < REGISTER_ROOT_TYPES.length; index += 1) {
            const registerType = REGISTER_ROOT_TYPES[index]!;
            const register = incomingObjects.find((object) => object.type === registerType);
            assert.ok(register, `${registerType} fixture should be present in the registry`);
            const folder = registryDescriptor(register.type).designerFolder;
            const children = registerChildFixtures(register, 1, index);
            const descriptorXml = await readUtf8(target, `${folder}/${register.name}.xml`);
            assert.match(descriptorXml, new RegExp(`<Dimension uuid="${children.dimensionUuid}"[^>]*>[\\s\\S]*?<Name>${children.dimensionName}</Name>[\\s\\S]*?<v8:Type>xs:string</v8:Type>[\\s\\S]*?</Dimension>`, 'u'),
              `${registerType}: copied inline Dimension should retain UUID, name and primitive type`);
            assert.match(descriptorXml, new RegExp(`<Resource uuid="${children.resourceUuid}"[^>]*>[\\s\\S]*?<Name>${children.resourceName}</Name>[\\s\\S]*?<v8:Type>xs:decimal</v8:Type>[\\s\\S]*?</Resource>`, 'u'),
              `${registerType}: copied inline Resource should retain UUID, name and primitive type`);
            assert.strictEqual(await fs.readFile(path.join(target, folder, register.name, 'Ext', 'RecordSetModule.bsl'), 'utf8'), `source:${registerType}:record-set-module`);
            assert.strictEqual(await fs.readFile(path.join(target, folder, register.name, 'Ext', 'ManagerModule.bsl'), 'utf8'), `source:${registerType}:manager-module`);
          }

          const role = incomingObjects.find((object) => object.type === 'Role');
          assert.ok(role);
          assert.match(await readUtf8(target, `Roles/${role.name}/Ext/Rights.xml`), /<name>Catalog\.Ext_Catalog<\/name>/u);
          const commonForm = incomingObjects.find((object) => object.type === 'CommonForm');
          assert.ok(commonForm);
          assert.deepStrictEqual(
            await fs.readFile(path.join(target, 'CommonForms', commonForm.name, 'Ext', 'Form.bin')),
            binaryRegistryMarker(),
          );
          assert.match(await readUtf8(target, `CommonForms/${commonForm.name}/Ext/Form.xml`), /<Form>/u);
          const subsystem = incomingObjects.find((object) => object.type === 'Subsystem');
          assert.ok(subsystem);
          assert.strictEqual(
            await fs.readFile(path.join(target, 'Subsystems', subsystem.name, 'Ext', 'Nested', 'Content.bin'), 'utf8'),
            `source:${subsystem.type}:nested`,
          );
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('copies adopted CFE objects for all registry root types and preserves target-local UUIDs', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObjects = createRegistryObjects(1, 'base');
      const targetObjects = baseObjects.map((object, index) => adoptedRegistryObject(object, 2, index, 'target'));
      const sourceObjects = baseObjects.map((object, index) => adoptedRegistryObject(object, 3, index, 'source'));
      await writeDesignerConfiguration(base, { objects: baseObjects });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: targetObjects });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: sourceObjects });
      // Adopted Role Rights are separately guarded; this whole-row fixture
      // covers descriptors and ordinary package files only.
      await writeRegistrySidecars(target, targetObjects, 'target', false);
      await writeRegistrySidecars(source, sourceObjects, 'source', false);

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const nodeIds = mergeableTransferRowIds(compare.result);
        assert.strictEqual(nodeIds.length, ROOT_TYPES.length, 'all adopted registry roots without Rights.xml should pass the existing guards');
        const preview = await createPreview(compare.result, nodeIds);
        await execute(compare.result, preview.previewId);

        for (let index = 0; index < sourceObjects.length; index += 1) {
          const sourceObject = sourceObjects[index]!;
          const targetObject = targetObjects[index]!;
          const descriptor = registryDescriptor(sourceObject.type);
          const xml = await readUtf8(target, `${descriptor.designerFolder}/${sourceObject.name}.xml`);
          assert.match(xml, new RegExp(`<${descriptor.designerRootTag} uuid="${targetObject.uuid}"`, 'u'),
            `${sourceObject.type} should retain the target-local UUID`);
          assert.match(xml, new RegExp(`<ExtendedConfigurationObject>${baseObjects[index]!.uuid}<\\/ExtendedConfigurationObject>`, 'u'),
            `${sourceObject.type} should keep the shared base anchor`);
          if (sourceObject.type === 'Role') {
            assert.strictEqual(await pathExists(path.join(target, descriptor.designerFolder, sourceObject.name, 'Ext', 'Rights.xml')), false,
              'the adopted Role Rights sidecar is intentionally outside this whole-row fixture');
          }
          const copiedMarker = await fs.readFile(path.join(
            target,
            descriptor.designerFolder,
            sourceObject.name,
            'Ext',
            'Issue336',
            'marker.bin',
          ));
          if (isBinaryRegistryRoot(sourceObject.type)) {
            assert.deepStrictEqual(copiedMarker, binaryRegistryMarker(),
              `${sourceObject.type} should preserve its binary marker bytes`);
          } else {
            assert.strictEqual(copiedMarker.toString('utf8'), `source:${sourceObject.type}:${sourceObject.name}`);
          }
        }
      } finally {
        await compare.dispose();
      }
    });
  });

  test('copies inline register Dimensions and Resources in adopted CFE transfers', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObjects = REGISTER_ROOT_TYPES.map((type, index) => {
        const root: ExtensionCompareObjectFixture = {
          type,
          name: `Ext_${type}`,
          uuid: issue336Uuid(11, index),
          belonging: 'Own',
        };
        return { ...root, childObjectsXml: registerChildFixtures(root, 11, index).xml };
      });
      const targetObjects = baseObjects.map((baseObject, index) => {
        const root = adoptedRegistryObject(baseObject, 12, index, 'target');
        return { ...root, childObjectsXml: registerChildFixtures(baseObject, 12, index, 'adopted').xml };
      });
      const sourceObjects = baseObjects.map((baseObject, index) => {
        const root = adoptedRegistryObject(baseObject, 13, index, 'source');
        return { ...root, childObjectsXml: registerChildFixtures(baseObject, 13, index, 'source-dimension-own-resource').xml };
      });
      await writeDesignerConfiguration(base, { objects: baseObjects });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: targetObjects });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: sourceObjects });
      await writeRegistrySidecars(target, targetObjects, 'target');
      await writeRegistrySidecars(source, sourceObjects, 'source');

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const nodeIds = mergeableTransferRowIds(compare.result);
        assert.strictEqual(nodeIds.length, REGISTER_ROOT_TYPES.length,
          'all four adopted register roots should remain selectable with inline children');
        const preview = await createPreview(compare.result, nodeIds);
        await execute(compare.result, preview.previewId);

        for (let index = 0; index < REGISTER_ROOT_TYPES.length; index += 1) {
          const type = REGISTER_ROOT_TYPES[index]!;
          const baseObject = baseObjects[index]!;
          const targetObject = targetObjects[index]!;
          const sourceObject = sourceObjects[index]!;
          const baseChildren = registerChildFixtures(baseObject, 11, index);
          const sourceChildren = registerChildFixtures(baseObject, 13, index, 'source-dimension-own-resource');
          const descriptor = registryDescriptor(type);
          const xml = await readUtf8(target, `${descriptor.designerFolder}/${sourceObject.name}.xml`);
          assert.match(xml, new RegExp(`<${descriptor.designerRootTag} uuid="${targetObject.uuid}"`, 'u'),
            `${type}: transfer should keep the target-local root UUID`);
          assert.match(xml, new RegExp(`<ExtendedConfigurationObject>${baseObject.uuid}</ExtendedConfigurationObject>`, 'u'),
            `${type}: transfer should preserve the common root anchor`);
          assert.match(xml, new RegExp(`<Dimension uuid="${sourceChildren.dimensionUuid}"[^>]*>[\\s\\S]*?<ObjectBelonging>Adopted</ObjectBelonging>[\\s\\S]*?<ExtendedConfigurationObject>${baseChildren.dimensionUuid}</ExtendedConfigurationObject>[\\s\\S]*?<Name>${sourceChildren.dimensionName}</Name>[\\s\\S]*?</Dimension>`, 'u'),
            `${type}: adopted Dimension should keep the source local UUID and base-child anchor`);
          assert.match(xml, new RegExp(`<Resource uuid="${sourceChildren.resourceUuid}"[^>]*>[\\s\\S]*?<Name>${sourceChildren.resourceName}</Name>[\\s\\S]*?<v8:Type>xs:decimal</v8:Type>[\\s\\S]*?</Resource>`, 'u'),
            `${type}: own Resource should copy its source UUID, name and primitive type`);
          const resourceMatch = xml.match(/<Resource uuid="[^"]+">([\s\S]*?)<\/Resource>/u);
          assert.ok(resourceMatch);
          assert.doesNotMatch(resourceMatch[1]!, /<ObjectBelonging>|<ExtendedConfigurationObject>/u,
            `${type}: source-own Resource must not inherit adopted markers`);
        }
      } finally {
        await compare.dispose();
      }
    });
  });

  test('executes an own Role whose structured Rights.xml references the target Configuration name', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const role: ExtensionCompareObjectFixture = {
        type: 'Role',
        name: 'Ext_Role',
        uuid: UUID.catalog,
        belonging: 'Own',
      };
      await writeDesignerConfiguration(target, { name: 'TargetName' });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [role],
      });
      await writeCompareBytes(source, 'Roles/Ext_Role/Ext/Rights.xml',
        '<rights><object><name>Configuration.TargetName</name></object></rights>');

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);

        assert.strictEqual(await readUtf8(target, 'Roles/Ext_Role/Ext/Rights.xml'),
          '<rights><object><name>Configuration.TargetName</name></object></rights>');
        assert.match(await readUtf8(target, 'Configuration.xml'), /<Role>Ext_Role<\/Role>/u,
          'successful Rights dependency resolution should permit the target registration update');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('rejects execution if a proven base Configuration root changes after preview', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const role: ExtensionCompareObjectFixture = {
        type: 'Role',
        name: 'Ext_Role',
        uuid: UUID.catalog,
        belonging: 'Own',
      };
      await writeDesignerConfiguration(base, { name: 'BaseName' });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        name: 'TargetName',
        namePrefix: 'Ext_',
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        name: 'SourceName',
        namePrefix: 'Ext_',
        objects: [role],
      });
      await writeCompareBytes(source, 'Roles/Ext_Role/Ext/Rights.xml',
        '<rights><object><name>Configuration.BaseName</name></object></rights>');

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        const targetBefore = await snapshotFiles(target);
        const baseConfiguration = (await readUtf8(base, 'Configuration.xml')).replace('<Name>BaseName</Name>', '<Name>ChangedBaseName</Name>');
        await writeCompareBytes(base, 'Configuration.xml', baseConfiguration);

        const approved = compare.result.workspace.approvePreview(preview.previewId);
        assert.strictEqual(approved.ok, true, 'dependency drift is checked when the approved preview executes');
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, false, 'a changed witnessed Configuration root must invalidate the preview');
        assert.deepStrictEqual(await snapshotFiles(target), targetBefore,
          'dependency drift must leave the target configuration unchanged');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('applies the existing adopted property overlay to every registry root type', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObjects = createRegistryObjects(1, 'base').map((object) => ({
        ...object,
        propertiesXml: `<Synonym>base ${object.type}</Synonym><Comment>preserve ${object.type}</Comment>`,
      }));
      const adoptedObjects = baseObjects.map((object, index) => ({
        ...adoptedRegistryObject(object, 2, index, 'source'),
        propertiesXml: `<Synonym>updated ${object.type}</Synonym>`,
      }));
      await writeDesignerConfiguration(target, { objects: baseObjects });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: adoptedObjects });

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { right: target },
      });
      try {
        const nodeIds = mergeableTransferRowIds(compare.result);
        assert.strictEqual(nodeIds.length, ROOT_TYPES.length, 'all registry roots should retain the existing overlay eligibility');
        const preview = await createPreview(compare.result, nodeIds);
        await execute(compare.result, preview.previewId);
        for (const object of baseObjects) {
          const descriptor = registryDescriptor(object.type);
          const xml = await readUtf8(target, `${descriptor.designerFolder}/${object.name}.xml`);
          assert.match(xml, new RegExp(`<Synonym>updated ${object.type}<\\/Synonym>`, 'u'));
          assert.match(xml, new RegExp(`<Comment>preserve ${object.type}<\\/Comment>`, 'u'));
          assert.match(xml, new RegExp(`<${descriptor.designerRootTag} uuid="${object.uuid}"`, 'u'));
        }
      } finally {
        await compare.dispose();
      }
    });
  });

  test('canonicalizes the FilterCriteria registration alias and detects duplicate canonical names', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'FilterCriterion',
        name: 'Ext_Filter',
        uuid: UUID.catalog,
        belonging: 'Own',
      };
      await writeDesignerConfiguration(target);
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [object],
        registrations: [
          { type: 'FilterCriterion', name: object.name, rootTag: 'FilterCriteria' },
          { type: 'FilterCriterion', name: object.name },
        ],
      });
      const duplicate = await openCompare(tempRoot, target, source);
      try {
        assertBlocked(duplicate.result, 'alias and canonical registrations share one qualified identity');
      } finally {
        await duplicate.dispose();
      }

      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [object],
        registrations: [{ type: 'FilterCriterion', name: object.name, rootTag: 'FilterCriteria' }],
      });
      const aliasOnly = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(aliasOnly.result);
        const preview = await createPreview(aliasOnly.result, [nodeId]);
        await execute(aliasOnly.result, preview.previewId);
        assert.strictEqual(await pathExists(path.join(target, 'FilterCriteria/Ext_Filter.xml')), true);
        assert.match(await readUtf8(target, 'Configuration.xml'), /<FilterCriterion>Ext_Filter<\/FilterCriterion>/u);
      } finally {
        await aliasOnly.dispose();
      }

      const descriptorAliasTarget = path.join(tempRoot, 'descriptor-alias-target-cf');
      const descriptorAliasSource = path.join(tempRoot, 'descriptor-alias-source-cfe');
      const descriptorAliasObject: ExtensionCompareObjectFixture = {
        ...object,
        name: 'Ext_FilterDescriptorAlias',
        uuid: UUID.catalogOther,
        descriptorRootTag: 'FilterCriteria',
      };
      await writeDesignerConfiguration(descriptorAliasTarget);
      await writeDesignerConfiguration(descriptorAliasSource, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [descriptorAliasObject],
        registrations: [{ type: 'FilterCriterion', name: descriptorAliasObject.name }],
      });
      const descriptorAliasCopy = await openCompare(tempRoot, descriptorAliasTarget, descriptorAliasSource, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(descriptorAliasCopy.result);
        const preview = await createPreview(descriptorAliasCopy.result, [nodeId]);
        await execute(descriptorAliasCopy.result, preview.previewId);
        assert.match(
          await readUtf8(descriptorAliasTarget, 'FilterCriteria/Ext_FilterDescriptorAlias.xml'),
          /<FilterCriteria uuid=/u,
          'full copy preserves the registered descriptor alias bytes',
        );
      } finally {
        await descriptorAliasCopy.dispose();
      }

      const base = path.join(tempRoot, 'adopted-alias-base-cf');
      const targetCfe = path.join(tempRoot, 'adopted-alias-target-cfe');
      const sourceCfe = path.join(tempRoot, 'adopted-alias-source-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'FilterCriterion',
        name: 'Base_Filter',
        uuid: UUID.commonModule,
      };
      const targetAdopted: ExtensionCompareObjectFixture = {
        ...baseObject,
        uuid: UUID.commonModuleLocal,
        belonging: 'Adopted',
        anchorUuid: baseObject.uuid,
      };
      const sourceAdopted: ExtensionCompareObjectFixture = {
        ...targetAdopted,
        uuid: UUID.secondCatalog,
        descriptorRootTag: 'FilterCriteria',
        propertiesXml: '<Synonym>source alias</Synonym>',
      };
      await writeDesignerConfiguration(base, { objects: [baseObject] });
      await writeDesignerConfiguration(targetCfe, { purpose: 'Customization', objects: [targetAdopted] });
      await writeDesignerConfiguration(sourceCfe, { purpose: 'Customization', objects: [sourceAdopted] });
      const unsafeAliasAdoptedCopy = await openCompare(tempRoot, targetCfe, sourceCfe, {
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const row = collectNodes(unsafeAliasAdoptedCopy.result.projection.root)
          .find((node) => node.label === 'FilterCriterion.Base_Filter');
        assert.ok(row, 'the canonical identity should remain visible for the alias descriptor');
        assert.strictEqual(row.mergeable, false, 'analysis must block alias UUID rebinding before materialization');
        assert.ok(row.mergeState?.reason, 'the unsupported descriptor shape must have an analysis reason');
      } finally {
        await unsafeAliasAdoptedCopy.dispose();
      }

      const overlaySource = path.join(tempRoot, 'adopted-alias-overlay-cfe');
      await writeDesignerConfiguration(overlaySource, { purpose: 'Customization', objects: [sourceAdopted] });
      const unsafeAliasOverlay = await openCompare(tempRoot, base, overlaySource, {
        extensionBaseRoots: { right: base },
      });
      try {
        const row = collectNodes(unsafeAliasOverlay.result.projection.root)
          .find((node) => node.label === 'FilterCriterion.Base_Filter');
        assert.ok(row, 'the canonical identity should remain visible for the alias overlay descriptor');
        assert.strictEqual(row.mergeable, false, 'the existing property overlay must not claim an alias-root descriptor is mergeable');
        assert.ok(row.mergeState?.reason, 'the alias overlay should explain why it is blocked');
      } finally {
        await unsafeAliasOverlay.dispose();
      }
    });
  });

  test('rejects a borrowed source without InternalInfo during analysis', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const extension = path.join(tempRoot, 'extension-cfe');
      const baseReport: ExtensionCompareObjectFixture = {
        type: 'Report',
        name: 'BaseReport',
        uuid: UUID.catalog,
        descriptorXml: `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject version="2.20"><Report uuid="${UUID.catalog}"><Properties><Name>BaseReport</Name></Properties><ChildObjects/></Report></MetaDataObject>`,
      };
      await writeDesignerConfiguration(base, {
        objects: [baseReport],
      });
      await writeDesignerConfiguration(extension, { purpose: 'Customization' });

      const compare = await openCompare(tempRoot, extension, base, {
        extensionBaseRoots: { left: base },
      });
      try {
        const row = collectNodes(compare.result.projection.root).find((node) => node.label === 'Report.BaseReport');
        assert.ok(row, 'the base object should remain visible in extension analysis');
        assert.strictEqual(row.mergeable, false, 'an invalid source descriptor must not be shown as executable');
        assert.ok(row.mergeState?.reason?.includes('InternalInfo'), 'analysis should explain the invalid generated type source shape');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('an ordinary CF with an empty NamePrefix stays on the legacy BSL compare path', async () => {
    await withTempRoot(async (tempRoot) => {
      const left = path.join(tempRoot, 'left-cf');
      const right = path.join(tempRoot, 'right-cf');
      const object: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Products',
        uuid: UUID.catalog,
      };
      await writeDesignerConfiguration(left, { rootPropertiesXml: '<NamePrefix></NamePrefix>', objects: [object] });
      await writeDesignerConfiguration(right, { rootPropertiesXml: '<NamePrefix/>', objects: [object] });
      await writeCompareBytes(left, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure Run()\n    Return 1;\nEndProcedure');
      await writeCompareBytes(right, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure Run()\n    Return 2;\nEndProcedure');

      const compare = await openCompare(tempRoot, left, right);
      try {
        assert.strictEqual(compare.result.workspace.payload.comparisonInfo, undefined);
        const bslRoutine = collectNodes(compare.result.projection.root).find((node) => (
          node.kind.toLowerCase().includes('bsl') && node.label.includes('Run')
        ));
        assert.ok(bslRoutine, 'legacy BSL routine diff should remain visible for CF↔CF');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CF→CFE creates a source-derived borrowed shell while omitting base children and modules', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const extension = path.join(tempRoot, 'ConfigurationExtensions', 'Borrowed');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Products',
        uuid: UUID.catalog,
        propertiesXml: '<Comment>base-only comment</Comment>',
        childObjectsXml: '<Attribute>PrivateBaseAttribute</Attribute>',
      };
      await writeDesignerConfiguration(base, { objects: [baseObject] });
      await writeCompareBytes(base, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure BaseOnly()\nEndProcedure');
      await writeDesignerConfiguration(extension, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
      });

      const compare = await openCompare(tempRoot, extension, base, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        assert.ok(preview.items.some((item) => item.previewEffect === 'create'));
        assert.ok(!JSON.stringify(preview).includes('contentBase64'));
        await execute(compare.result, preview.previewId);

        const targetDescriptor = await readUtf8(extension, 'Catalogs/Products.xml');
        const targetConfiguration = await readUtf8(extension, 'Configuration.xml');
        assert.match(targetDescriptor, /<ObjectBelonging>Adopted<\/ObjectBelonging>/u);
        assert.match(targetDescriptor, new RegExp(`<ExtendedConfigurationObject>${UUID.catalog}<\/ExtendedConfigurationObject>`, 'u'));
        assert.match(targetDescriptor, /<Comment>base-only comment<\/Comment>/u,
          'the shell should retain the source common Comment property');
        assert.doesNotMatch(targetDescriptor, /PrivateBaseAttribute/u,
          'the source base child body should not be copied into the adopted shell');
        assert.match(targetDescriptor, /<ChildObjects\s*\/>/u);
        assert.match(targetConfiguration, /<Catalog>Products<\/Catalog>/u);
        assert.strictEqual(await pathExists(path.join(extension, 'Catalogs/Products/Ext/ObjectModule.bsl')), false);
        assert.strictEqual(await pathExists(path.join(base, 'Catalogs/Products/Ext/ObjectModule.bsl')), true);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CF→CFE adopted overlay updates only the supported properties and retains local identity', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const extension = path.join(tempRoot, 'extension-cfe');
      const incoming: ExtensionCompareObjectFixture = {
        type: 'CommonModule',
        name: 'Shared',
        uuid: UUID.commonModule,
        propertiesXml: '<Synonym>Updated synonym</Synonym><Comment>Updated comment</Comment><Global>true</Global><ServerCall>true</ServerCall>',
      };
      const adopted: ExtensionCompareObjectFixture = {
        type: 'CommonModule',
        name: 'Shared',
        uuid: UUID.commonModuleLocal,
        belonging: 'Adopted',
        anchorUuid: UUID.commonModule,
        propertiesXml: '<Synonym>Old synonym</Synonym><Comment>Old comment</Comment><Global>false</Global><ServerCall>false</ServerCall><ExternalConnection>true</ExternalConnection>',
      };
      await writeDesignerConfiguration(base, { objects: [incoming] });
      await writeDesignerConfiguration(extension, {
        purpose: 'Customization',
        objects: [adopted],
      });

      const compare = await openCompare(tempRoot, extension, base, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const webviewPayload = toWebviewPayload(
          compare.result.workspace.payload,
          compare.result.workspace.listMergeableNodeIds(),
          'Сравнение расширений'
        );
        const canonicalRows = collectNodes(compare.result.workspace.payload.root)
          .filter((node) => node.kind === 'extensionMetadataObject');
        const displayNodes = collectDisplayNodes(webviewPayload.root);
        const canonicalDisplayCounts = new Map<string, number>();
        for (const node of displayNodes) {
          for (const canonicalId of node.canonicalNodeIds) {
            canonicalDisplayCounts.set(canonicalId, (canonicalDisplayCounts.get(canonicalId) ?? 0) + 1);
          }
        }
        assert.ok(canonicalRows.length > 0, 'the real CFE service projection should contain metadata object rows');
        for (const row of canonicalRows) {
          assert.strictEqual(canonicalDisplayCounts.get(row.id), 1, `${row.id} should appear exactly once in the display tree`);
        }
        const adoptedDisplayRow = displayNodes.find((node) =>
          node.canonicalNodeIds.some((id) => canonicalRows.some((row) => row.id === id && row.label === 'CommonModule.Shared'))
        );
        assert.ok(adoptedDisplayRow, 'the actual adopted CommonModule should remain visible');
        assert.ok(adoptedDisplayRow.identities.some((identity) =>
          identity.side === 'left' && identity.ownership === 'adopted'
          && identity.uuid === UUID.commonModuleLocal && identity.sourceUuid === UUID.commonModule
        ), 'the display details should retain the target-local UUID, base UUID and ownership');

        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);

        const xml = await readUtf8(extension, 'CommonModules/Shared.xml');
        assert.match(xml, new RegExp(`<CommonModule uuid="${UUID.commonModuleLocal}"`, 'u'));
        assert.match(xml, new RegExp(`<ExtendedConfigurationObject>${UUID.commonModule}<\/ExtendedConfigurationObject>`, 'u'));
        assert.match(xml, /<Synonym>Updated synonym<\/Synonym>/u);
        assert.match(xml, /<Comment>Updated comment<\/Comment>/u);
        assert.match(xml, /<Global>true<\/Global>/u);
        assert.match(xml, /<ServerCall>true<\/ServerCall>/u);
        assert.match(xml, /<ExternalConnection>true<\/ExternalConnection>/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CF→CFE accepts an updated export against the target extension’s older proven base', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        propertiesXml: '<Synonym>base synonym</Synonym><Comment>base comment</Comment>',
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject,
        propertiesXml: '<Synonym>updated from current CF</Synonym><Comment>base comment</Comment>',
      };
      const adoptedObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        propertiesXml: '<Synonym>base synonym</Synonym><Comment>local extension note</Comment>',
      };
      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeDesignerConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(sourceObject)] });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [mdClassesFixture(adoptedObject)] });
      const baseBefore = await fs.readFile(path.join(base, 'Catalogs/Products.xml'));
      const sourceBefore = await fs.readFile(path.join(source, 'Catalogs/Products.xml'));

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const row = collectNodes(compare.result.projection.root)
          .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(row, 'the proven adopted object should remain visible');
        assert.strictEqual(row!.mergeable, false, 'the old whole-row transfer gate must remain closed for a stale base snapshot');
        const synonym = collectNodes(row!).find((node) => node.rightValue?.includes('updated from current CF')
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products.xml'));
        assert.ok(synonym, `the changed inherited property should be projected as a granular child: ${JSON.stringify(collectNodes(row!).map((node) => ({ label: node.label, rightValue: node.rightValue, mergeable: node.mergeable, state: node.mergeState, conflict: node.conflict })))}`);
        assert.strictEqual(synonym!.mergeable, true, synonym!.mergeState?.reason ?? synonym!.conflict?.message);
        const preview = await createPreview(compare.result, [synonym!.id]);
        await execute(compare.result, preview.previewId);

        const output = await readUtf8(target, 'Catalogs/Products.xml');
        assert.match(output, new RegExp(`<Catalog uuid="${UUID.catalogLocal}"`, 'u'));
        assert.match(output, new RegExp(`<ExtendedConfigurationObject>${UUID.catalog}</ExtendedConfigurationObject>`, 'u'));
        assertMdClassesElementText(output, 'Synonym', 'updated from current CF');
        assert.match(output, /<Comment>local extension note<\/Comment>/u,
          'the selected base update must preserve the extension’s unrelated local property');
        assert.deepStrictEqual(await fs.readFile(path.join(source, 'Catalogs/Products.xml')), sourceBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(base, 'Catalogs/Products.xml')), baseBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps adopted TemplateType and body transitions read-only while allowing an unrelated property in both directions', async () => {
    for (const direction of ['cf-to-cfe', 'cfe-to-cf', 'cfe-cfe-adopted'] as const) {
      await withTempRoot(async (tempRoot) => {
        const base = path.join(tempRoot, 'old-base-cf');
        const target = path.join(tempRoot, direction === 'cf-to-cfe' || direction === 'cfe-cfe-adopted' ? 'target-cfe' : 'current-target-cf');
        const incoming = path.join(tempRoot, direction === 'cf-to-cfe' ? 'updated-source-cf' : 'incoming-cfe');
        const oldTemplate: ExtensionCompareObjectFixture = {
          type: 'CommonTemplate', name: 'Print', uuid: UUID.catalog,
          propertiesXml: '<TemplateType>SpreadsheetDocument</TemplateType><Synonym>Base</Synonym>',
        };
        const updatedTemplate: ExtensionCompareObjectFixture = {
          ...oldTemplate,
          propertiesXml: '<TemplateType>HTMLDocument</TemplateType><Synonym>Selected synonym</Synonym>',
        };
        const adoptedTemplate: ExtensionCompareObjectFixture = {
          ...oldTemplate,
          uuid: UUID.catalogLocal,
          belonging: 'Adopted',
          anchorUuid: UUID.catalog,
          propertiesXml: '<TemplateType>SpreadsheetDocument</TemplateType><Synonym>Target-only synonym</Synonym>',
        };
        await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(oldTemplate)] });
        if (direction === 'cf-to-cfe') {
          await writeDesignerConfiguration(target, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(adoptedTemplate)] });
          await writeDesignerConfiguration(incoming, { name: 'Shared configuration', objects: [mdClassesFixture(updatedTemplate)] });
          await writeCompareBytes(target, 'CommonTemplates/Print/Ext/Template.xml', '<spreadsheet>target old body</spreadsheet>');
          await writeCompareBytes(incoming, 'CommonTemplates/Print/Ext/Template.html', '<html>incoming new body</html>');
        } else if (direction === 'cfe-cfe-adopted') {
          const updatedAdoptedTemplate = { ...adoptedTemplate, propertiesXml: '<TemplateType>HTMLDocument</TemplateType><Synonym>Selected synonym</Synonym>' };
          await writeDesignerConfiguration(target, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(adoptedTemplate)] });
          await writeDesignerConfiguration(incoming, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(updatedAdoptedTemplate)] });
          await writeCompareBytes(target, 'CommonTemplates/Print/Ext/Template.xml', '<spreadsheet>target old body</spreadsheet>');
          await writeCompareBytes(incoming, 'CommonTemplates/Print/Ext/Template.html', '<html>incoming new body</html>');
        } else {
          await writeDesignerConfiguration(target, { name: 'Shared configuration', objects: [mdClassesFixture(oldTemplate)] });
          await writeDesignerConfiguration(incoming, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture({ ...adoptedTemplate, propertiesXml: '<TemplateType>HTMLDocument</TemplateType><Synonym>Selected synonym</Synonym>' })] });
          await writeCompareBytes(target, 'CommonTemplates/Print/Ext/Template.xml', '<spreadsheet>target old body</spreadsheet>');
          await writeCompareBytes(incoming, 'CommonTemplates/Print/Ext/Template.html', '<html>incoming new body</html>');
        }

        const compare = await openCompare(tempRoot, target, incoming, {
          extensionBaseRoots: direction === 'cf-to-cfe' ? { left: base }
            : direction === 'cfe-to-cf' ? { right: base } : { left: base, right: base },
        });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          const templateType = nodes.find((node) => node.kind === 'xmlProperty' && node.label === 'TemplateType'
            && node.rightValue === 'HTMLDocument'
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('CommonTemplates/Print.xml'));
          assert.ok(templateType, `${direction}: changed TemplateType should remain visible in the adopted descriptor`);
          assert.strictEqual(templateType!.mergeable, false,
            `${direction}: TemplateType must not be independently selected without a captured body bundle`);
          const synonym = nodes.find((node) => node.kind === 'xmlProperty' && node.label === 'Synonym'
            && node.rightValue === 'Selected synonym'
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('CommonTemplates/Print.xml'));
          assert.ok(synonym, `${direction}: the unrelated Synonym change should remain visible`);
          assert.strictEqual(synonym!.mergeable, true,
            `${direction}: a scoped TemplateType blocker must not disable unrelated supported properties`);
          const templateTransitions = nodes.filter((node) => node.kind === 'linkedTemplateTypeTransition'
            && (node.label.includes('SpreadsheetDocument') || node.label.includes('HTMLDocument')));
          assert.ok(templateTransitions.every((node) => node.mergeable !== true),
            `${direction}: an adopted transition must not borrow an unproven stale body bundle`);
          const bodyNodes = nodes.filter((node) => node.kind === 'fileArtifact'
            && ['Template.xml', 'Template.html'].some((name) => (node.mergeState?.targetFilePath ?? '').endsWith(name)));
          assert.ok(bodyNodes.every((node) => node.mergeable !== true),
            `${direction}: body-only changes must not bypass the blocked TemplateType transition`);
        } finally {
          await compare.dispose();
        }
      });
    }
  });

  test('applies a selected inherited metadata child reorder in CF→CFE', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const attributeUuid = new Map([
        ['First', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
        ['Second', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      ]);
      const attributes = (names: readonly string[]): string => names.map((name) =>
        `<Attribute uuid="${attributeUuid.get(name)}"><Properties><Name>${name}</Name></Properties></Attribute>`,
      ).join('');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        childObjectsXml: attributes(['First', 'Second']),
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject,
        childObjectsXml: attributes(['Second', 'First']),
      };
      const adoptedObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '',
      };
      await writeAdoptedProjectionConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(sourceObject)] });
      await writeAdoptedProjectionConfiguration(target, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(adoptedObject)] });
      const baseDescriptorBefore = await fs.readFile(path.join(base, 'Catalogs/Products.xml'));
      const sourceDescriptorBefore = await fs.readFile(path.join(source, 'Catalogs/Products.xml'));

      const compare = await openCompare(tempRoot, target, source, { extensionBaseRoots: { left: base }, withRuntime: true });
      try {
        const ordered = collectNodes(compare.result.projection.root).filter((node) =>
          node.kind === 'metadataOrderMove' && node.mergeable === true
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products.xml'),
        );
        assert.ok(ordered.length > 0,
          `the inherited reorder should be selectable: ${JSON.stringify(collectNodes(compare.result.projection.root).map((node) => ({ label: node.label, kind: node.kind, target: node.mergeState?.targetFilePath, mergeable: node.mergeable })))}`);
        const targetDescriptorBefore = await fs.readFile(path.join(target, 'Catalogs/Products.xml'));
        const preview = await createPreview(compare.result, ordered.map((node) => node.id));
        assert.ok(preview.items.some((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('Catalogs/Products.xml')),
          `the selected order must produce a target descriptor write: ${JSON.stringify(preview.items)}`);
        const approved = compare.result.workspace.approvePreview(preview.previewId);
        assert.strictEqual(approved.ok, true, JSON.stringify(approved));
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, true, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));

        const output = await readUtf8(target, 'Catalogs/Products.xml');
        const snapshot = metadataChildSnapshot(output, 'Catalog');
        assert.deepStrictEqual(snapshot.children.map((child) => child.name), ['Second', 'First']);
        assert.strictEqual(snapshot.uuid, UUID.catalogLocal, 'the adopted owner keeps its target-local UUID');
        assert.strictEqual(snapshot.belonging, 'Adopted');
        assert.strictEqual(snapshot.anchorUuid, UUID.catalog, 'the adopted owner keeps its base anchor');
        assert.deepStrictEqual(snapshot.children.map((child) => child.belonging), ['Adopted', 'Adopted']);
        assert.deepStrictEqual(snapshot.children.map((child) => child.anchorUuid), [attributeUuid.get('Second'), attributeUuid.get('First')]);
        assert.ok(snapshot.children.every((child) => child.uuid !== attributeUuid.get(child.name)),
          'materialized borrowed children have local UUIDs distinct from their base anchors');
        assert.deepStrictEqual(await fs.readFile(path.join(base, 'Catalogs/Products.xml')), baseDescriptorBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(source, 'Catalogs/Products.xml')), sourceDescriptorBefore);
        assert.notDeepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products.xml')), targetDescriptorBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('applies a selected inherited EnumValue reorder in CF→CFE', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const values = new Map([
        ['First', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
        ['Second', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      ]);
      const enumValues = (names: readonly string[]): string => names.map((name) =>
        `<EnumValue uuid="${values.get(name)}"><Properties><Name>${name}</Name></Properties></EnumValue>`,
      ).join('');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Enum', name: 'Statuses', uuid: UUID.catalog,
        childObjectsXml: enumValues(['First', 'Second']),
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject,
        childObjectsXml: enumValues(['Second', 'First']),
      };
      const adoptedObject: ExtensionCompareObjectFixture = {
        type: 'Enum', name: 'Statuses', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '',
      };
      await writeAdoptedProjectionConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(sourceObject)] });
      await writeAdoptedProjectionConfiguration(target, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(adoptedObject)] });
      const baseDescriptorBefore = await fs.readFile(path.join(base, 'Enums/Statuses.xml'));
      const sourceDescriptorBefore = await fs.readFile(path.join(source, 'Enums/Statuses.xml'));

      const compare = await openCompare(tempRoot, target, source, { extensionBaseRoots: { left: base }, withRuntime: true });
      try {
        const ordered = collectNodes(compare.result.projection.root).filter((node) =>
          node.kind === 'metadataOrderMove' && node.mergeable === true
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Enums/Statuses.xml'),
        );
        assert.ok(ordered.length > 0,
          `the inherited EnumValue reorder should be selectable: ${JSON.stringify(collectNodes(compare.result.projection.root).map((node) => ({ label: node.label, kind: node.kind, target: node.mergeState?.targetFilePath, mergeable: node.mergeable })))}`);
        const targetDescriptorBefore = await fs.readFile(path.join(target, 'Enums/Statuses.xml'));
        const preview = await createPreview(compare.result, ordered.map((node) => node.id));
        assert.ok(preview.items.some((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('Enums/Statuses.xml')),
          `the selected EnumValue order must produce a target descriptor write: ${JSON.stringify(preview.items)}`);
        const approved = compare.result.workspace.approvePreview(preview.previewId);
        assert.strictEqual(approved.ok, true, JSON.stringify(approved));
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, true, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));

        const output = await readUtf8(target, 'Enums/Statuses.xml');
        const snapshot = metadataChildSnapshot(output, 'Enum');
        assert.deepStrictEqual(snapshot.children.map((child) => child.name), ['Second', 'First']);
        assert.strictEqual(snapshot.uuid, UUID.catalogLocal, 'the adopted Enum keeps its target-local UUID');
        assert.strictEqual(snapshot.belonging, 'Adopted');
        assert.strictEqual(snapshot.anchorUuid, UUID.catalog, 'the adopted Enum keeps its base anchor');
        assert.deepStrictEqual(snapshot.children.map((child) => child.belonging), ['Adopted', 'Adopted']);
        assert.deepStrictEqual(snapshot.children.map((child) => child.anchorUuid), [values.get('Second'), values.get('First')]);
        assert.ok(snapshot.children.every((child) => child.uuid !== values.get(child.name)),
          'materialized EnumValues have local UUIDs distinct from their base anchors');
        assert.deepStrictEqual(await fs.readFile(path.join(base, 'Enums/Statuses.xml')), baseDescriptorBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(source, 'Enums/Statuses.xml')), sourceDescriptorBefore);
        assert.notDeepStrictEqual(await fs.readFile(path.join(target, 'Enums/Statuses.xml')), targetDescriptorBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps reordered borrowed Form sections read-only in CF→CFE semantic projection', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const formUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const localFormUuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const owner = (uuid: string, belonging?: 'Adopted', anchorUuid?: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog', name: 'Products', uuid, belonging, anchorUuid,
        childObjectsXml: '<Form>Editor</Form>',
      });
      const formDescriptor = (uuid: string, belonging?: 'Adopted', anchorUuid?: string): string => {
        const ownership = belonging ? `<ObjectBelonging>${belonging}</ObjectBelonging>` : '';
        const anchor = anchorUuid ? `<ExtendedConfigurationObject>${anchorUuid}</ExtendedConfigurationObject>` : '';
        return `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${uuid}"><Properties>${ownership}<Name>Editor</Name>${anchor}</Properties></Form></MetaDataObject>`;
      };
      const formIds = new Map([['First', 1], ['Second', 2]]);
      const formXml = (names: readonly string[]): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="Auto" id="-1"/><ChildItems/><Attributes>${names.map((name) => `<Attribute name="${name}" id="${formIds.get(name)}"/>`).join('')}</Attributes><Commands/><Parameters/></Form>`;
      const writeFormPackage = async (root: string, descriptor: string, attributes: readonly string[]): Promise<void> => {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Editor.xml', descriptor);
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Editor/Ext/Form.xml', formXml(attributes));
      };

      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(owner(UUID.catalog))] });
      await writeDesignerConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(owner(UUID.catalog))] });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [mdClassesFixture(owner(UUID.catalogLocal, 'Adopted', UUID.catalog))] });
      await writeFormPackage(base, formDescriptor(formUuid), ['First', 'Second']);
      await writeFormPackage(source, formDescriptor(formUuid), ['Second', 'First']);
      await writeCompareBytes(target, 'Catalogs/Products/Forms/Editor.xml', formDescriptor(localFormUuid, 'Adopted', formUuid));

      const compare = await openCompare(tempRoot, target, source, { extensionBaseRoots: { left: base } });
      try {
        const projected = collectNodes(compare.result.projection.root);
        const attributes = projected.find((node) => node.kind === 'formGroup' && node.label === 'Attributes');
        assert.deepStrictEqual(attributes?.children.map((node) => node.label), ['Second', 'First'],
          'the borrowed Form projection must compare the captured source sequence using stable element IDs');
        const mergeableMoves = projected.filter((node) => node.kind === 'metadataOrderMove' && node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products/Forms/Editor/Ext/Form.xml'));
        assert.strictEqual(mergeableMoves.length, 0,
          'the adopted Form route must not offer a reorder operation that its encoder cannot preserve');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CF applies selected adopted changes against the source extension’s older base', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const target = path.join(tempRoot, 'current-target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        propertiesXml: '<Synonym>old base</Synonym><Comment>old base comment</Comment>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject,
        propertiesXml: '<Synonym>current target</Synonym><Comment>target-only detail</Comment>',
      };
      const adoptedObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        propertiesXml: '<Synonym>extension selection</Synonym>',
      };
      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeDesignerConfiguration(target, { name: 'Shared configuration', objects: [mdClassesFixture(targetObject)] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [mdClassesFixture(adoptedObject)] });
      const baseBefore = await fs.readFile(path.join(base, 'Catalogs/Products.xml'));
      const sourceBefore = await fs.readFile(path.join(source, 'Catalogs/Products.xml'));

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { right: base },
      });
      try {
        const row = collectNodes(compare.result.projection.root)
          .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(row, 'the exact target owner should remain visible');
        assert.strictEqual(row!.mergeable, false, 'the whole-row action must retain its exact-base gate');
        const synonym = collectNodes(row!).find((node) => node.rightValue?.includes('extension selection')
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products.xml'));
        assert.ok(synonym, `the adopted overlay should be compared over the captured old base: ${JSON.stringify(collectNodes(row!).map((node) => ({ label: node.label, rightValue: node.rightValue, mergeable: node.mergeable, state: node.mergeState, conflict: node.conflict })))}`);
        assert.strictEqual(synonym!.mergeable, true, synonym!.mergeState?.reason ?? synonym!.conflict?.message);
        const preview = await createPreview(compare.result, [synonym!.id]);
        await execute(compare.result, preview.previewId);

        const output = await readUtf8(target, 'Catalogs/Products.xml');
        assert.match(output, new RegExp(`<Catalog uuid="${UUID.catalog}"`, 'u'));
        assert.doesNotMatch(output, /ObjectBelonging|ExtendedConfigurationObject/u);
        assertMdClassesElementText(output, 'Synonym', 'extension selection');
        assert.match(output, /<Comment>target-only detail<\/Comment>/u,
          'the current target CF is the logical target; old base bytes must not replace its unselected properties');
        assert.deepStrictEqual(await fs.readFile(path.join(base, 'Catalogs/Products.xml')), baseBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(source, 'Catalogs/Products.xml')), sourceBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('semantic-only adopted projection rejects different CF configuration identity, wrong anchor, and ambiguous base owner', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { id: 'configuration UUID', baseUuid: UUID.targetConfiguration, sourceUuid: UUID.sourceConfiguration },
        { id: 'configuration name', baseName: 'Older name', sourceName: 'Current name' },
        { id: 'adopted anchor', anchorUuid: UUID.catalogOther },
        { id: 'ambiguous base owner', duplicate: true },
      ];
      for (const [index, item] of cases.entries()) {
        const caseRoot = path.join(tempRoot, `proof-${index}`);
        const base = path.join(caseRoot, 'base');
        const source = path.join(caseRoot, 'source');
        const target = path.join(caseRoot, 'target');
        const baseObject: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid: UUID.catalog,
          propertiesXml: '<Synonym>base</Synonym>',
        };
        const duplicate = item.duplicate ? {
          type: 'Catalog' as const, name: 'Other', uuid: UUID.catalog,
        } : undefined;
        await writeDesignerConfiguration(base, {
          uuid: item.baseUuid,
          name: item.baseName ?? 'Shared configuration',
          objects: duplicate ? [mdClassesFixture(baseObject), mdClassesFixture(duplicate)] : [mdClassesFixture(baseObject)],
        });
        await writeDesignerConfiguration(source, {
          uuid: item.sourceUuid,
          name: item.sourceName ?? 'Shared configuration',
          objects: [mdClassesFixture({ ...baseObject, propertiesXml: '<Synonym>current</Synonym>' })],
        });
        await writeDesignerConfiguration(target, {
          purpose: 'Customization',
          objects: [mdClassesFixture({
            type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
            belonging: 'Adopted', anchorUuid: item.anchorUuid ?? UUID.catalog,
            propertiesXml: '<Synonym>base</Synonym>',
          })],
        });
        const compare = await openCompare(tempRoot, target, source, { extensionBaseRoots: { left: base } });
        try {
          const row = collectNodes(compare.result.projection.root)
            .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
          assert.ok(row, `${item.id}: the row remains visible for diagnosis`);
          assert.strictEqual(row!.mergeable, false, `${item.id}: whole-row transfer stays blocked`);
          assert.strictEqual(collectNodes(row!).some((node) => node.id !== row!.id && node.mergeable), false,
            `${item.id}: no semantic child may bypass a failed proof`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('keeps a borrowed Role Rights sidecar read-only without an unambiguous Extended marker', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'rights-old-base');
      const current = path.join(tempRoot, 'rights-current-cf');
      const extension = path.join(tempRoot, 'rights-cfe');
      const baseRole = mdClassesFixture({
        type: 'Role', name: 'Sales', uuid: UUID.catalog,
        propertiesXml: '<Comment>base role</Comment>',
      });
      const currentRole = mdClassesFixture({
        type: 'Role', name: 'Sales', uuid: UUID.catalog,
        propertiesXml: '<Comment>current role</Comment>',
      });
      const adoptedRole = mdClassesFixture({
        type: 'Role', name: 'Sales', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        propertiesXml: '<Comment>extension role</Comment>',
      });
      await writeAdoptedProjectionConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseRole)] });
      await writeAdoptedProjectionConfiguration(current, { name: 'Shared configuration', objects: [mdClassesFixture(currentRole)] });
      await writeAdoptedProjectionConfiguration(extension, { purpose: 'Customization', name: 'Shared configuration', objects: [mdClassesFixture(adoptedRole)] });
      await writeCompareBytes(base, 'Roles/Sales/Ext/Rights.xml', extensionRoleRightsXml('false'));
      await writeCompareBytes(current, 'Roles/Sales/Ext/Rights.xml', extensionRoleRightsXml('true'));
      await writeCompareBytes(extension, 'Roles/Sales/Ext/Rights.xml', extensionRoleRightsXml('false'));

      const cfToCfe = await openCompare(tempRoot, extension, current, {
        extensionBaseRoots: { left: base },
      });
      try {
        const row = collectNodes(cfToCfe.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Role.Sales',
        );
        assert.ok(row, 'the borrowed Role row is visible');
        const blockers = collectNodes(row!).filter((node) => node.kind === 'roleRightsProjectionBlocker');
        assert.strictEqual(blockers.length, 1, 'the changed Rights sidecar is represented by a scoped blocker');
        assert.strictEqual(blockers[0]!.mergeable, false);
        assert.strictEqual(blockers[0]!.mergeState?.reason,
          'target adopted Rights.xml присутствует без однозначного Rights=Extended PropertyState.');
        assert.strictEqual(collectNodes(row!).some((node) => node.kind === 'xmlProperty'
          && node.payloadRef?.includes('rights-right') && node.mergeable), false,
        'the raw Role Rights adapter never emits executable right patches for a borrowed owner');
        assert.strictEqual(collectNodes(row!).some((node) => node.id !== row!.id && node.mergeable), true,
          'the independent descriptor projection remains available');
      } finally {
        await cfToCfe.dispose();
      }

      const cfeToCf = await openCompare(tempRoot, current, extension, {
        extensionBaseRoots: { right: base },
      });
      try {
        const row = collectNodes(cfeToCf.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Role.Sales',
        );
        assert.ok(row, 'the reverse borrowed Role row is visible');
        const blockers = collectNodes(row!).filter((node) => node.kind === 'roleRightsProjectionBlocker');
        assert.strictEqual(blockers.length, 1);
        assert.strictEqual(blockers[0]!.mergeable, false);
        assert.strictEqual(blockers[0]!.mergeState?.reason,
          'source adopted Rights.xml присутствует без однозначного Rights=Extended PropertyState.');
        assert.strictEqual(collectNodes(row!).some((node) => node.kind === 'xmlProperty'
          && node.payloadRef?.includes('rights-right') && node.mergeable), false);
      } finally {
        await cfeToCf.dispose();
      }
    });
  });

  test('semantic-only proof rejects unsupported selected owners and duplicate qualified base identities', async () => {
    const baseObject = semanticIndexedObject({
      sourceId: 'base-cf', side: 'left', ownership: 'own', uuid: UUID.catalog,
      descriptorRelativePath: 'Catalogs/Products.xml',
    });
    const currentObject = semanticIndexedObject({
      sourceId: 'current-cf', side: 'right', ownership: 'own', uuid: UUID.catalog,
      descriptorRelativePath: 'Catalogs/Products.xml',
    });
    const targetObject = semanticIndexedObject({
      sourceId: 'target-cfe', side: 'left', ownership: 'adopted', uuid: UUID.catalogLocal,
      anchorUuid: UUID.catalog, descriptorRelativePath: 'Catalogs/Products.xml',
    });
    const incomingObject = semanticIndexedObject({
      sourceId: 'current-cf', side: 'right', ownership: 'own', uuid: UUID.catalog,
      descriptorRelativePath: 'Catalogs/Products.xml',
    });
    const baseRoot = semanticIndex('base-cf', 'left', 'cf', [baseObject]);
    const currentRoot = semanticIndex('current-cf', 'right', 'cf', [currentObject]);
    const targetRoot = semanticIndex('target-cfe', 'left', 'cfe', [targetObject]);
    const incomingRoot = semanticIndex('current-cf', 'right', 'cf', [incomingObject]);

    const unsupportedTargetRoot = semanticIndex('target-cfe', 'left', 'cfe', [
      { ...targetObject, unsupportedReason: 'Unsupported selected target descriptor shape.' },
    ]);
    const unsupportedAnalysis = await analyzeExtensionTransfers({
      target: unsupportedTargetRoot,
      incoming: incomingRoot,
      targetBase: baseRoot,
      targetBaseIsIncoming: false,
      incomingBaseIsTarget: false,
    });
    assert.strictEqual(unsupportedAnalysis.rows[0]!.semanticAction, undefined,
      'an otherwise valid target with an unsupported descriptor must not receive the semantic-only capability');

    const duplicateBaseObject = semanticIndexedObject({
      sourceId: 'base-cf', side: 'left', ownership: 'own', uuid: UUID.catalogOther,
      descriptorRelativePath: 'Catalogs/ProductsDuplicate.xml',
    });
    const duplicateBaseRoot = semanticIndex('base-cf', 'left', 'cf', [baseObject, duplicateBaseObject]);
    const duplicateAnalysis = await analyzeExtensionTransfers({
      target: targetRoot,
      incoming: incomingRoot,
      targetBase: duplicateBaseRoot,
      targetBaseIsIncoming: false,
      incomingBaseIsTarget: false,
    });
    assert.strictEqual(duplicateAnalysis.rows[0]!.semanticAction, undefined,
      'a second own descriptor with the same qualified name but another UUID makes the selected base identity ambiguous');
  });

  test('an unselected source-only object cannot satisfy an adopted Type reference in the target', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'current-cf');
      const baseDimensionUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const targetDimensionUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const baseProduct: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Products',
        uuid: UUID.catalog,
        childObjectsXml: `<Dimension uuid="${baseDimensionUuid}"><Properties><Name>Length</Name><Type xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema"><v8:Type>xs:string</v8:Type></Type></Properties></Dimension>`,
      };
      const sourceProduct: ExtensionCompareObjectFixture = {
        ...baseProduct,
        childObjectsXml: `<Dimension uuid="${baseDimensionUuid}"><Properties><Name>Length</Name><Type xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config"><v8:Type>cfg:CatalogRef.SourceOnly</v8:Type></Type></Properties></Dimension>`,
      };
      const targetProduct: ExtensionCompareObjectFixture = {
        ...baseProduct,
        uuid: UUID.catalogLocal,
        belonging: 'Adopted',
        anchorUuid: UUID.catalog,
        childObjectsXml: `<Dimension uuid="${targetDimensionUuid}"><Properties><ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${baseDimensionUuid}</ExtendedConfigurationObject><Name>Length</Name><Type xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema"><v8:Type>xs:string</v8:Type></Type></Properties></Dimension>`,
      };
      await writeDesignerConfiguration(base, { objects: [mdClassesFixture(baseProduct)] });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [mdClassesFixture(targetProduct)] });
      await writeDesignerConfiguration(source, {
        objects: [
          mdClassesFixture(sourceProduct),
          mdClassesFixture({ type: 'Catalog', name: 'SourceOnly', uuid: UUID.catalogOther }),
        ],
      });

      const compare = await openCompare(tempRoot, target, source, { extensionBaseRoots: { left: base } });
      try {
        const row = collectNodes(compare.result.projection.root)
          .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(row, 'the adopted owner remains visible');
        const matchingType = collectNodes(row!).filter((node) => node.rightValue?.includes('CatalogRef.SourceOnly'));
        assert.strictEqual(matchingType.some((node) => node.mergeable), false,
          'the incoming-only Catalog.SourceOnly registration is not present in the target or its captured base');
        const blockedFile = collectNodes(row!).find((node) => node.kind === 'extensionSemanticFile'
          && node.mergeState?.state === 'blocked');
        assert.ok(blockedFile, 'the descriptor-level reference error should remain visible as a blocking file diagnostic');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('cross-boundary adopted Rights materialize CF omission as an explicit CFE deny', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'current-cf');
      const roleUuid = UUID.commonModule;
      const roleLocalUuid = UUID.commonModuleLocal;
      const baseCatalog: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
      };
      const targetCatalog: ExtensionCompareObjectFixture = {
        ...baseCatalog, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const baseRole: ExtensionCompareObjectFixture = {
        type: 'Role', name: 'Ext_Role', uuid: roleUuid, propertiesXml: '<Comment>base</Comment>',
      };
      const targetRole: ExtensionCompareObjectFixture = {
        ...baseRole,
        uuid: roleLocalUuid,
        belonging: 'Adopted',
        anchorUuid: roleUuid,
        descriptorXml: `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Role uuid="${roleLocalUuid}"><InternalInfo><xr:GeneratedType name="RoleRef" uuid="${roleUuid}"/><xr:PropertyState><xr:Property>Rights</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo><Properties><Name>Ext_Role</Name><ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${roleUuid}</ExtendedConfigurationObject></Properties><ChildObjects/></Role></MetaDataObject>`,
      };
      const sourceRole: ExtensionCompareObjectFixture = {
        ...baseRole,
        propertiesXml: '<Comment>current</Comment>',
      };
      const rightsXml = (right?: string) => `<Rights xmlns="http://v8.1c.ru/8.2/roles" version="2.20"><setForNewObjects>false</setForNewObjects><setForAttributesByDefault>true</setForAttributesByDefault><independentRightsOfChildObjects>false</independentRightsOfChildObjects><object><name>Catalog.Products</name>${right ?? ''}</object></Rights>`;
      const readRight = '<right><name>Read</name><value>true</value></right>';

      await writeAdoptedProjectionConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseCatalog), mdClassesFixture(baseRole)] });
      await writeAdoptedProjectionConfiguration(target, { purpose: 'Customization', name: 'Shared configuration', namePrefix: 'Ext_', objects: [mdClassesFixture(targetCatalog), mdClassesFixture(targetRole)] });
      await writeAdoptedProjectionConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(baseCatalog), mdClassesFixture(sourceRole)] });
      await writeCompareBytes(base, 'Roles/Ext_Role/Ext/Rights.xml', rightsXml(readRight));
      await writeCompareBytes(target, 'Roles/Ext_Role/Ext/Rights.xml', rightsXml(readRight));
      // In Rights.xml 2.20, omission resolves to setForNewObjects=false. A raw delete in the CFE overlay would instead inherit the proven base's true value.
      await writeCompareBytes(source, 'Roles/Ext_Role/Ext/Rights.xml', rightsXml());

      const sourceRights = rightsXml();
      const compare = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: base },
        withRuntime: true,
      });
      try {
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Role.Ext_Role');
        assert.ok(owner, 'the Role row remains visible');
        assert.ok(collectNodes(owner!).some((node) => node.kind === 'xmlProperty' && node.label === 'Comment' && node.mergeable === true),
          `the valid adopted descriptor delta remains independently selectable: ${JSON.stringify(collectNodes(owner!).map((node) => ({ id: node.id, label: node.label, kind: node.kind, mergeable: node.mergeable, mergeState: node.mergeState, conflict: node.conflict })))}`);
        const right = collectNodes(owner!).find((node) => (node.kind === 'xmlProperty' || node.kind === 'roleRight')
          && node.payloadRef && decodeURIComponent(node.payloadRef).toLowerCase().includes('rights-object=catalog.products')
          && decodeURIComponent(node.payloadRef).toLowerCase().includes('rights-right=read'));
        assert.ok(right?.mergeable, `CF omission is projected as the effective deny and remains selectable: ${JSON.stringify(collectNodes(owner!).map((node) => ({ id: node.id, label: node.label, kind: node.kind, mergeable: node.mergeable, mergeState: node.mergeState, conflict: node.conflict, payloadRef: node.payloadRef })))}`);
        const preview = await createPreview(compare.result, [right!.id]);
        assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, true, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));
        assert.match(await readUtf8(target, 'Roles/Ext_Role/Ext/Rights.xml'), /<right><name>Read<\/name><value>false<\/value><\/right>/u,
          'the deny remains explicit in the CFE overlay instead of deleting the override');
        const materializedRoleDescriptor = await readUtf8(target, 'Roles/Ext_Role.xml');
        assert.doesNotMatch(materializedRoleDescriptor, /<Comment>current<\/Comment>/u,
          'the unselected source Comment is not materialized into the CFE overlay');
        assert.match(await readUtf8(base, 'Roles/Ext_Role.xml'), /<Comment>base<\/Comment>/u,
          'the target continues to inherit its unchanged base Comment');
        assert.match(await readUtf8(target, 'Roles/Ext_Role.xml'), /<xr:Property>Rights<\/xr:Property><xr:State>Extended<\/xr:State>/u);
        assert.strictEqual(await readUtf8(source, 'Roles/Ext_Role/Ext/Rights.xml'), sourceRights,
          'the source CF Rights file is only read and remains byte-for-byte unchanged');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('an older captured CF base changing after preview invalidates adopted semantic execution', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        propertiesXml: '<Synonym>base</Synonym>',
      };
      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeDesignerConfiguration(source, {
        name: 'Shared configuration',
        objects: [mdClassesFixture({ ...baseObject, propertiesXml: '<Synonym>updated source</Synonym>' })],
      });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        objects: [mdClassesFixture({
          type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
          belonging: 'Adopted', anchorUuid: UUID.catalog,
          propertiesXml: '<Synonym>base</Synonym>',
        })],
      });
      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const row = collectNodes(compare.result.projection.root)
          .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(row);
        const synonym = collectNodes(row!).find((node) => node.rightValue?.includes('updated source')
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products.xml'));
        assert.ok(synonym, 'the supported property should be available before dependency drift');
        const preview = await createPreview(compare.result, [synonym!.id]);
        const targetBefore = await fs.readFile(path.join(target, 'Catalogs/Products.xml'));
        await writeCompareBytes(base, 'Catalogs/Products.xml', (await readUtf8(base, 'Catalogs/Products.xml')).replace('>base<', '>edited after preview<'));

        const approved = compare.result.workspace.approvePreview(preview.previewId);
        assert.strictEqual(approved.ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, false);
        assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
          JSON.stringify(executed.result?.failed));
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products.xml')), targetBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('an older CF Configuration.xml witness is rechecked before adopted semantic execution', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'older-base-cf');
      const source = path.join(tempRoot, 'updated-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        propertiesXml: '<Synonym>base</Synonym>',
      };
      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeDesignerConfiguration(source, {
        name: 'Shared configuration',
        objects: [mdClassesFixture({ ...baseObject, propertiesXml: '<Synonym>current source</Synonym>' })],
      });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        objects: [mdClassesFixture({
          type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
          belonging: 'Adopted', anchorUuid: UUID.catalog,
          propertiesXml: '<Synonym>base</Synonym>',
        })],
      });
      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const row = collectNodes(compare.result.projection.root)
          .find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(row);
        const synonym = collectNodes(row!).find((node) => node.rightValue?.includes('current source')
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products.xml'));
        assert.ok(synonym, 'the source update should be selectable before configuration drift');
        const preview = await createPreview(compare.result, [synonym!.id]);
        const targetBefore = await fs.readFile(path.join(target, 'Catalogs/Products.xml'));
        const config = await readUtf8(base, 'Configuration.xml');
        await writeCompareBytes(base, 'Configuration.xml', config.replace('Shared configuration', 'Changed after preview'));

        assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, false);
        assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
          JSON.stringify(executed.result?.failed));
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products.xml')), targetBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CF adds or replaces an own object with source bytes and exactly one root registration', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const replace of [false, true]) {
        const caseRoot = path.join(tempRoot, replace ? 'replace' : 'add');
        const target = path.join(caseRoot, 'target-cf');
        const extension = path.join(caseRoot, 'source-cfe');
        const own: ExtensionCompareObjectFixture = {
          type: 'Catalog',
          name: 'Ext_Orders',
          uuid: UUID.catalog,
          belonging: 'Own',
          propertiesXml: '<Comment>incoming source descriptor</Comment>',
        };
        await writeDesignerConfiguration(target, {
          objects: replace
            ? [{ ...own, belonging: undefined, propertiesXml: '<Comment>target before</Comment>' }]
            : [],
        });
        await writeDesignerConfiguration(extension, {
          purpose: 'Customization',
          namePrefix: 'Ext_',
          objects: [own],
        });
        const descriptor = path.join(extension, 'Catalogs/Ext_Orders.xml');
        const xmlBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(metadataObjectXml(own), 'utf8')]);
        await fs.writeFile(descriptor, xmlBytes);
        const sidecarBytes = Buffer.from([0x00, 0x7f, 0x80, 0xff, 0x0a]);
        await writeCompareBytes(extension, 'Catalogs/Ext_Orders/Ext/opaque.bin', sidecarBytes);

        const compare = await openCompare(tempRoot, target, extension, { withRuntime: true });
        try {
          const nodeId = onlyMergeableNodeId(compare.result);
          const preview = await createPreview(compare.result, [nodeId]);
          assert.ok(preview.items.some((item) => item.previewPath === 'Catalogs/Ext_Orders.xml'));
          await execute(compare.result, preview.previewId);

          const writtenDescriptor = await fs.readFile(path.join(target, 'Catalogs/Ext_Orders.xml'));
          const writtenSidecar = await fs.readFile(path.join(target, 'Catalogs/Ext_Orders/Ext/opaque.bin'));
          const configurationXml = await readUtf8(target, 'Configuration.xml');
          assert.deepStrictEqual(writtenDescriptor, xmlBytes);
          assert.deepStrictEqual(writtenSidecar, sidecarBytes);
          assert.strictEqual((configurationXml.match(/<Catalog>Ext_Orders<\/Catalog>/gu) ?? []).length, 1);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('CFE→CFE adopted transfer keeps the shared base anchor, target-local UUID, state and intercept bytes', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(base, {
        objects: [{ type: 'CommonModule', name: 'Shared', uuid: UUID.commonModule }],
      });
      const targetAdopted: ExtensionCompareObjectFixture = {
        type: 'CommonModule',
        name: 'Shared',
        uuid: UUID.commonModuleLocal,
        belonging: 'Adopted',
        anchorUuid: UUID.commonModule,
        propertiesXml: '<xr:Properties><xr:Property>Module</xr:Property><xr:State>Extended</xr:State></xr:Properties>',
      };
      const sourceAdopted: ExtensionCompareObjectFixture = {
        ...targetAdopted,
        uuid: UUID.catalogOther,
        propertiesXml: '<Synonym>from source</Synonym><xr:Properties><xr:Property>Module</xr:Property><xr:State>Extended</xr:State></xr:Properties>',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [targetAdopted] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [sourceAdopted] });
      const interceptBytes = Buffer.from([
        '&НаСервере\r\n&Перед("ПриЗаписи")\r\nПроцедура Ext_Before()\r\nКонецПроцедуры\r\n',
        '&После("ПриЗаписи")\r\nПроцедура Ext_After()\r\nКонецПроцедуры\r\n',
        '&Вместо("ПриЗаписи")\r\nПроцедура Ext_Instead()\r\nКонецПроцедуры\r\n',
      ].join(''));
      await writeCompareBytes(source, 'CommonModules/Shared/Ext/Module.bsl', interceptBytes);

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);

        const xml = await readUtf8(target, 'CommonModules/Shared.xml');
        const writtenModule = await fs.readFile(path.join(target, 'CommonModules/Shared/Ext/Module.bsl'));
        assert.match(xml, new RegExp(`<CommonModule uuid="${UUID.commonModuleLocal}"`, 'u'));
        assert.match(xml, new RegExp(`<ExtendedConfigurationObject>${UUID.commonModule}<\/ExtendedConfigurationObject>`, 'u'));
        assert.match(xml, /<xr:State>Extended<\/xr:State>/u);
        assert.deepStrictEqual(writtenModule, interceptBytes);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CFE adopted granular merge preserves target-only properties and rejects stale source, target, or second base', async () => {
    await withTempRoot(async (tempRoot) => {
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        propertiesXml: '<Comment>Base comment</Comment><Synonym>Base synonym</Synonym>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        propertiesXml: '<Comment>Target comment</Comment><Synonym>Target-only synonym</Synonym>',
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogOther,
        belonging: 'Adopted', anchorUuid: UUID.catalog,
        propertiesXml: '<Comment>Source comment</Comment>',
      };
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const writeFixture = async (): Promise<void> => {
        await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
        await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      };
      await writeFixture();
      await fs.copyFile(
        path.join(paths.targetBase, 'Configuration.xml'),
        path.join(paths.sourceBase, 'Configuration.xml'),
      );
      await fs.copyFile(
        path.join(paths.targetBase, 'Catalogs/Products.xml'),
        path.join(paths.sourceBase, 'Catalogs/Products.xml'),
      );
      const [targetIndex, sourceIndex, targetBaseIndex, sourceBaseIndex] = await Promise.all([
        indexExtensionMetadataRoot({ rootPath: paths.target, sourceId: 'left-source', side: 'left' }),
        indexExtensionMetadataRoot({ rootPath: paths.source, sourceId: 'right-source', side: 'right' }),
        indexExtensionMetadataRoot({ rootPath: paths.targetBase, sourceId: 'left-base', side: 'left' }),
        indexExtensionMetadataRoot({ rootPath: paths.sourceBase, sourceId: 'right-base', side: 'right' }),
      ]);
      const transfer = await analyzeExtensionTransfers({
        target: targetIndex,
        incoming: sourceIndex,
        targetBase: targetBaseIndex,
        incomingBase: sourceBaseIndex,
        targetBaseIsIncoming: false,
        incomingBaseIsTarget: false,
      });
      const analyzedRow = transfer.rows.find((row) => row.qualifiedName === 'Catalog.Products');
      assert.strictEqual(analyzedRow?.sameProvenBase, true, `the fixture has separately captured exact common bases: ${JSON.stringify({ configuration: [targetBaseIndex.configurationUuid, sourceBaseIndex.configurationUuid, targetBaseIndex.configurationHash, sourceBaseIndex.configurationHash], format: [targetBaseIndex.formatVersion, sourceBaseIndex.formatVersion], owner: [targetBaseIndex.objects[0]?.descriptorHash, sourceBaseIndex.objects[0]?.descriptorHash], row: { semanticAction: analyzedRow?.semanticAction, reason: analyzedRow?.reason } })}`);

      const targetBaseBefore = await fs.readFile(path.join(paths.targetBase, 'Catalogs/Products.xml'));
      const sourceBaseBefore = await fs.readFile(path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      const sourceBefore = await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml'));
      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(owner, 'the adopted row is matched across CFE roots');
        const comment = owner && collectNodes(owner).find((node) => node.kind === 'xmlProperty'
          && node.label === 'Comment' && node.mergeable && node.rightValue?.includes('Source comment'));
        assert.ok(comment, `the separately proven host projection exposes the source Comment as a granular leaf; children=${JSON.stringify(owner && collectNodes(owner).map((node) => ({ kind: node.kind, label: node.label, status: node.status, mergeable: node.mergeable, conflict: node.conflict, mergeState: node.mergeState, rightValue: node.rightValue })))}`);
        if (!comment) { return; }
        const preview = await createPreview(compare.result, [comment.id]);
        await execute(compare.result, preview.previewId);

        const targetXml = await readUtf8(paths.target, 'Catalogs/Products.xml');
        assert.match(targetXml, new RegExp(`<Catalog uuid="${UUID.catalogLocal}"`, 'u'));
        assert.match(targetXml, new RegExp(`<ExtendedConfigurationObject>${UUID.catalog}</ExtendedConfigurationObject>`, 'u'));
        assertMdClassesElementText(targetXml, 'Comment', 'Source comment');
        assertMdClassesElementText(targetXml, 'Synonym', 'Target-only synonym');
        assert.deepStrictEqual(await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml')), sourceBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(paths.targetBase, 'Catalogs/Products.xml')), targetBaseBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(paths.sourceBase, 'Catalogs/Products.xml')), sourceBaseBefore);
      } finally {
        await compare.dispose();
      }

      for (const staleSide of ['source', 'target', 'sourceBase'] as const) {
        const caseRoot = path.join(tempRoot, `stale-${staleSide}`);
        const casePaths = {
          target: path.join(caseRoot, 'target-cfe'),
          source: path.join(caseRoot, 'source-cfe'),
          targetBase: path.join(caseRoot, 'target-base-cf'),
          sourceBase: path.join(caseRoot, 'source-base-cf'),
        };
        await writeAdoptedProjectionConfiguration(casePaths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(casePaths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await fs.copyFile(
          path.join(casePaths.targetBase, 'Configuration.xml'),
          path.join(casePaths.sourceBase, 'Configuration.xml'),
        );
        await fs.copyFile(
          path.join(casePaths.targetBase, 'Catalogs/Products.xml'),
          path.join(casePaths.sourceBase, 'Catalogs/Products.xml'),
        );
        await writeAdoptedProjectionConfiguration(casePaths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
        await writeAdoptedProjectionConfiguration(casePaths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
        const staleCompare = await openCompare(tempRoot, casePaths.target, casePaths.source, {
          withRuntime: true,
          extensionBaseRoots: { left: casePaths.targetBase, right: casePaths.sourceBase },
        });
        try {
          const owner = collectNodes(staleCompare.result.projection.root).find((node) =>
            node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
          const comment = owner && collectNodes(owner).find((node) => node.kind === 'xmlProperty'
            && node.label === 'Comment' && node.mergeable && node.rightValue?.includes('Source comment'));
          assert.ok(comment, `${staleSide}: semantic Comment should be available before drift`);
          if (!comment) { continue; }
          const preview = await createPreview(staleCompare.result, [comment.id]);
          const targetBefore = await fs.readFile(path.join(casePaths.target, 'Catalogs/Products.xml'));
          const driftRoot = casePaths[staleSide];
          const staleText = staleSide === 'target' ? 'Target comment' : staleSide === 'source' ? 'Source comment' : 'Base comment';
          const driftedPath = await writeCompareBytes(driftRoot, 'Catalogs/Products.xml',
            (await readUtf8(driftRoot, 'Catalogs/Products.xml')).replace(staleText, 'drift after preview'));
          const driftedBytes = await fs.readFile(driftedPath);
          assert.strictEqual(staleCompare.result.workspace.approvePreview(preview.previewId).ok, true);
          const executed = await staleCompare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(executed.ok, false, `${staleSide} drift must invalidate the approved semantic operation`);
          assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
            `${staleSide}: ${JSON.stringify(executed.result?.failed)}`);
          assert.deepStrictEqual(await fs.readFile(path.join(casePaths.target, 'Catalogs/Products.xml')),
            staleSide === 'target' ? driftedBytes : targetBefore,
            `${staleSide} drift must not be overwritten by a partial semantic write`);
        } finally {
          await staleCompare.dispose();
        }
      }
    });
  });

  test('CFE→CFE selected Form execution rejects drift in the second captured base body', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formBaseUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const formTargetUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const formSourceUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      const targetModule = 'Procedure Existing()\n    Value = 1;\nEndProcedure\n';
      const sourceModule = 'Procedure Existing()\n    Value = 1;\nEndProcedure\n\nProcedure Added()\n    Value = 3;\nEndProcedure\n';
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', targetModule);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', sourceModule);

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(owner);
        const form = owner && collectNodes(owner).find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products/Forms/Main/Ext/Form.xml')
          && node.rightValue?.includes('Source form'));
        assert.ok(form, `the proven source Form body is available as a granular artifact; nodes=${JSON.stringify(owner && collectNodes(owner).map((node) => ({ kind: node.kind, label: node.label, mergeable: node.mergeable, conflict: node.conflict, mergeState: node.mergeState, rightValue: node.rightValue })))}`);
        if (!form) { return; }
        const moduleNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        assert.ok(moduleNode, 'a proven borrowed Form pair must expose its captured BSL module');
        const routine = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        assert.ok(routine?.mergeable, 'a paired borrowed Form module must be deeply analysed and expose source-only routine');
        if (routine?.mergeable) {
          const targetFormBeforeModule = await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml'));
          const sourceFormBeforeModule = await fs.readFile(path.join(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml'));
          const modulePreview = await createPreview(compare.result, [routine.id]);
          await execute(compare.result, modulePreview.previewId);
          assert.match(await readUtf8(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl'), /Procedure Added\(\)/u);
          assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml')), targetFormBeforeModule);
          assert.deepStrictEqual(await fs.readFile(path.join(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml')), sourceFormBeforeModule);
          const refreshed = await compare.result.workspace.refresh();
          assert.strictEqual(refreshed.ok, true);
        }
        const refreshedOwner = collectNodes(compare.result.workspace.payload.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        const refreshedForm = refreshedOwner && collectNodes(refreshedOwner).find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products/Forms/Main/Ext/Form.xml')
          && node.rightValue?.includes('Source form'));
        assert.ok(refreshedForm, 'the proven source Form body remains available after refresh');
        const preview = await createPreview(compare.result, [refreshedForm!.id]);
        const targetBefore = await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml'));
        await writeCompareBytes(paths.sourceBase, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Changed after preview'));

        assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, false, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));
        assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
          JSON.stringify(executed.result?.failed));
        assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml')), targetBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('does not admit CF↔CFE borrowed Form into complete paired BSL projection', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cf');
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      await writeAdoptedProjectionConfiguration(base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(source, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeCompareBytes(base, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
      await writeCompareBytes(base, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source CF form'));
      await writeCompareBytes(target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target CFE form', 'Target base snapshot'));
      await writeCompareBytes(target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n');
      await writeCompareBytes(source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n\nProcedure Added()\n    Value = 3;\nEndProcedure\n');

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base },
      });
      try {
        const allNodes = collectNodes(compare.result.workspace.payload.root);
        const moduleNode = allNodes.find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        assert.notStrictEqual(moduleNode?.presentation?.bslRoutineAnalysis, 'complete',
          'CF↔CFE borrowed Form must never enter complete paired BSL projection');
        const routine = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        assert.strictEqual(Boolean(routine?.mergeable), false, 'CF↔CFE borrowed Form must not emit mergeable BSL routine candidates');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('rejects borrowed Form BSL routine execution when second CF-base Form body drifts after preview', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formSourceUuid = '77777777-7777-4777-8777-777777777777';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n');
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n\nProcedure Added()\n    Value = 3;\nEndProcedure\n');

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const moduleNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        const routine = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        assert.ok(routine?.mergeable, 'borrowed Form BSL routine must initially be mergeable');

        const preview = await createPreview(compare.result, [routine!.id]);
        const targetModuleBefore = await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl'));
        await writeCompareBytes(paths.sourceBase, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Drifted base form'));

        assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, false, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));
        assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
          JSON.stringify(executed.result?.failed));
        assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl')), targetModuleBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('composes borrowed Form XML change, source-only routine, and logical insertion into single writes while preserving BOM and CRLF', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formSourceUuid = '77777777-7777-4777-8777-777777777777';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      const targetModule = `\uFEFF${[
        'Procedure LocalFeature()',
        '  If A Then',
        '    A = 1;',
        '  EndIf;',
        '  If B Then',
        '    B = 1;',
        '  EndIf;',
        'EndProcedure',
        '',
        'Procedure TargetOnly()',
        '  Keep = True;',
        'EndProcedure',
        '',
      ].join('\r\n')}`;
      const sourceModule = [
        'Procedure LocalFeature()',
        '  If A Then',
        '    A = 1;',
        '  EndIf;',
        '  Try',
        '    Inserted = 1;',
        '  Except',
        '    Inserted = 0;',
        '  EndTry;',
        '  If B Then',
        '    B = 1;',
        '  EndIf;',
        'EndProcedure',
        '',
        'Procedure Added()',
        '  Value = 3;',
        'EndProcedure',
        '',
      ].join('\n');
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', targetModule);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', sourceModule);

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        const formNode = owner && collectNodes(owner).find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products/Forms/Main/Ext/Form.xml')
          && node.rightValue?.includes('Source form'));
        const moduleNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        const logical = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'LocalFeature');
        const added = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        assert.ok(formNode?.mergeable && logical?.mergeable && added?.mergeable,
          `expected form XML, logical BSL, and source-only BSL to be mergeable: ${JSON.stringify({ formNode, logical, added })}`);

        const preview = await createPreview(compare.result, [formNode!.id, logical!.id, added!.id]);
        const formWrites = preview.items.filter((item) => (item.previewPath ?? '').replace(/\\/gu, '/').endsWith('Catalogs/Products/Forms/Main/Ext/Form.xml'));
        const moduleWrites = preview.items.filter((item) => (item.previewPath ?? '').replace(/\\/gu, '/').endsWith('Catalogs/Products/Forms/Main/Ext/Form/Module.bsl'));
        assert.strictEqual(formWrites.length, 1, 'combined borrowed Form change must produce one Form.xml write');
        assert.strictEqual(moduleWrites.length, 1, 'combined borrowed Form BSL changes must produce one Module.bsl write');

        await execute(compare.result, preview.previewId);
        const output = await readUtf8(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl');
        assert.strictEqual(output.startsWith('\uFEFF'), true, 'target BOM must be preserved');
        assert.strictEqual(output.includes('\r\n') && !/(^|[^\r])\n|\r(?!\n)/u.test(output), true, 'target CRLF must be preserved');
        assert.match(output, /Inserted = 1;/u);
        assert.match(output, /Procedure Added\(\)/u);
        assert.match(output, /Procedure TargetOnly\(\)/u);
        assert.match(await readUtf8(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml'), /Source form/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps conditional, C&V, and malformed borrowed Form routines blocked while healthy sibling stays selectable', async () => {
    await withTempRoot(async (tempRoot) => {
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formSourceUuid = '77777777-7777-4777-8777-777777777777';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };

      const caseRoot = path.join(tempRoot, 'guarded-routines');
      const paths = {
        target: path.join(caseRoot, 'target-cfe'),
        source: path.join(caseRoot, 'source-cfe'),
        targetBase: path.join(caseRoot, 'target-base-cf'),
        sourceBase: path.join(caseRoot, 'source-base-cf'),
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      const existing = 'Procedure Existing()\n    Value = 1;\nEndProcedure\n';
      const sourceModule = [
        existing,
        '#If Server Then',
        'Procedure ConditionalAdded()',
        '    Value = 1;',
        'EndProcedure',
        '#EndIf',
        '',
        '&ИзменениеИКонтроль("Commit")',
        'Procedure Guarded()',
        '    Value = 2;',
        'EndProcedure',
        '',
        'Procedure HealthySibling()',
        '    Value = 3;',
        'EndProcedure',
        '',
      ].join('\n');
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', existing);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', sourceModule);

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const moduleNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        assert.ok(moduleNode, 'borrowed Form module must be visible');
        const routines = collectNodes(moduleNode!).filter((node) => node.kind === 'bslRoutine');
        const conditional = routines.find((node) => node.label === 'ConditionalAdded');
        const guarded = routines.find((node) => node.label === 'Guarded');
        const healthy = routines.find((node) => node.label === 'HealthySibling');
        assert.strictEqual(Boolean(conditional?.mergeable), false, 'conditional routine must stay blocked');
        assert.strictEqual(Boolean(guarded?.mergeable), false, 'C&V routine must stay blocked in borrowed Form');
        assert.ok(healthy?.mergeable, 'healthy sibling routine must remain selectable');
      } finally {
        await compare.dispose();
      }

      const malformedRoot = path.join(tempRoot, 'malformed-routine');
      const mPaths = {
        target: path.join(malformedRoot, 'target-cfe'),
        source: path.join(malformedRoot, 'source-cfe'),
        targetBase: path.join(malformedRoot, 'target-base-cf'),
        sourceBase: path.join(malformedRoot, 'source-base-cf'),
      };
      await writeAdoptedProjectionConfiguration(mPaths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(mPaths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(mPaths.targetBase, 'Configuration.xml'), path.join(mPaths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(mPaths.targetBase, 'Catalogs/Products.xml'), path.join(mPaths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(mPaths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(mPaths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      for (const root of [mPaths.targetBase, mPaths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(mPaths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(mPaths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(mPaths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(mPaths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      await writeCompareBytes(mPaths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', existing);
      await writeCompareBytes(mPaths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Unclosed()\n    Value = 1;\n');

      const malformedCompare = await openCompare(tempRoot, mPaths.target, mPaths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: mPaths.targetBase, right: mPaths.sourceBase },
      });
      try {
        const moduleNode = collectNodes(malformedCompare.result.workspace.payload.root).find((node) => node.kind === 'bslModule'
          && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        assert.ok(moduleNode, 'malformed borrowed Form module must remain visible');
        assert.strictEqual(collectNodes(moduleNode!).some((node) => node.kind === 'bslRoutine' && node.mergeable), false,
          'malformed borrowed Form module must not emit mergeable routines');
      } finally {
        await malformedCompare.dispose();
      }
    });
  });

  test('admits borrowed Form BSL when a sibling own object contains a real inline Command', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formSourceUuid = '77777777-7777-4777-8777-777777777777';
      const commandUuid = '88888888-8888-4888-8888-888888888881';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Main</Form><Attribute uuid="88888888-8888-4888-8888-888888888899"><Properties><Name>Ext_Note</Name></Properties></Attribute>',
      };
      const ownWithInlineCommand: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Items', uuid: 'a1000000-1111-4111-8111-000000000010', belonging: 'Own',
        childObjectsXml: `<Command uuid="${commandUuid}"><Properties><Name>Run</Name></Properties></Command>`,
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject), mdClassesFixture(ownWithInlineCommand)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject), mdClassesFixture(ownWithInlineCommand)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n');
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n\nProcedure FormSourceAdded()\n    Value = 3;\nEndProcedure\n');
      await writeCompareBytes(paths.target, 'Catalogs/Ext_Items/Commands/Run/Ext/CommandModule.bsl', 'Procedure Keep()\nEndProcedure\n');
      await writeCompareBytes(paths.source, 'Catalogs/Ext_Items/Commands/Run/Ext/CommandModule.bsl', 'Procedure Keep()\nEndProcedure\n');

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const allNodes = collectNodes(compare.result.workspace.payload.root);
        const ownerNode = allNodes.find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.strictEqual(collectNodes(ownerNode!).some((node) => node.conflict?.message?.includes('registered nested UUID')), false,
          'valid inline Command on a sibling own object must not poison the adopted UUID registry');
        const moduleNode = allNodes.find((node) => node.kind === 'bslModule' && node.label === 'Модуль формы: Catalog.Products.Form.Main');
        const routine = moduleNode && collectNodes(moduleNode).find((node) => node.kind === 'bslRoutine' && node.label === 'FormSourceAdded');
        assert.ok(routine?.mergeable, 'borrowed Form routine must remain mergeable alongside a sibling inline Command');
        assert.ok(compare.result.workspace.listMergeableNodeIds().includes(routine!.id),
          'mergeable borrowed Form routine must be registered in listMergeableNodeIds()');
        const preview = await createPreview(compare.result, [routine!.id]);
        await execute(compare.result, preview.previewId);
        assert.match(await readUtf8(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl'), /Procedure FormSourceAdded\(\)/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('never leaks a mergeable borrowed Form routine when its adopted owner is blocked', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formBaseUuid = '55555555-5555-4555-8555-555555555555';
      const formTargetUuid = '66666666-6666-4666-8666-666666666666';
      const formSourceUuid = '77777777-7777-4777-8777-777777777777';
      const formDescriptor = (uuid: string, adopted = false): string =>
        `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.20"><Form uuid="${uuid}"><Properties><Name>Main</Name>${adopted ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${formBaseUuid}</ExtendedConfigurationObject>` : ''}</Properties><InternalInfo><xr:GeneratedType name="FormRef.Main" category="Ref"><xr:TypeId>dddddddd-dddd-4ddd-8ddd-dddddddddddd</xr:TypeId></xr:GeneratedType></InternalInfo></Form></MetaDataObject>`;
      const formBody = (title: string, baseSnapshot?: string): string =>
        `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><AutoCommandBar name="FormCommandBar" id="-1"/><ChildItems><Button name="Apply" id="1"><Title>${title}</Title></Button></ChildItems><Attributes/><Commands/><Parameters/>${baseSnapshot === undefined ? '' : `<BaseForm version="2.20"><ChildItems><Button name="Apply" id="1"><Title>${baseSnapshot}</Title></Button></ChildItems></BaseForm>`}</Form>`;
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Main</Form>',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Main</Form><Attribute uuid="88888888-8888-4888-8888-888888888898"><Properties><Name>Ext_Note</Name></Properties></Attribute>',
      };
      const ownWithMalformedCommand: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Bad', uuid: 'a1000000-1111-4111-8111-000000000020', belonging: 'Own',
        childObjectsXml: '<Command uuid="00000000-0000-0000-0000-000000000000"><Properties><Name>Bad</Name></Properties></Command>',
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject), mdClassesFixture(ownWithMalformedCommand)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject), mdClassesFixture(ownWithMalformedCommand)] });
      for (const root of [paths.targetBase, paths.sourceBase]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formBaseUuid));
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Base form'));
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formTargetUuid, true));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Target form', 'Target base snapshot'));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main.xml', formDescriptor(formSourceUuid, true));
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form.xml', formBody('Source form', 'Source base snapshot'));
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n');
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Main/Ext/Form/Module.bsl', 'Procedure Existing()\n    Value = 1;\nEndProcedure\n\nProcedure FormSourceAdded()\n    Value = 3;\nEndProcedure\n');

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const registered = new Set(compare.result.workspace.listMergeableNodeIds());
        const leaked = collectNodes(compare.result.workspace.payload.root)
          .filter((node) => node.kind === 'bslRoutine' && node.mergeable === true && !registered.has(node.id));
        assert.deepStrictEqual(leaked, [],
          `blocked adopted owner must never leak mergeable BSL routine nodes outside listMergeableNodeIds(): ${JSON.stringify(leaked.map((n) => n.id))}`);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CFE copies a registered own Form package under a matched adopted owner', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '',
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Keep</Form>',
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Added</Form>',
      };
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Added</Name></Properties></Form></MetaDataObject>`;
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added.xml', formDescriptor);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added/Ext/Form.xml', '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>source own form</WindowTitle></Form>');
      const keepUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Keep.xml', `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${keepUuid}"><Properties><Name>Keep</Name></Properties></Form></MetaDataObject>`);
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Keep/Ext/Form.xml', '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>target own sibling</WindowTitle></Form>');

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        assert.ok(owner, 'the matched adopted owner should be visible');
        const registration = owner && collectNodes(owner).find((node) => node.kind === 'xmlElement'
          && node.label === 'Форма: Added' && node.status === 'rightOnly');
        assert.ok(registration?.mergeable, `the own Form registration should be selectable with its complete package: ${JSON.stringify(owner && collectNodes(owner).map((node) => ({ kind: node.kind, label: node.label, status: node.status, leftValue: node.leftValue, rightValue: node.rightValue, mergeable: node.mergeable, reason: node.mergeState?.reason })))}`);
        if (!registration) { return; }
        const preview = await createPreview(compare.result, [registration.id]);
        await execute(compare.result, preview.previewId);

        const targetOwnerXml = await readUtf8(paths.target, 'Catalogs/Products.xml');
        assertMdClassesElementTexts(targetOwnerXml, 'Form', ['Keep', 'Added']);
        assert.strictEqual(await readUtf8(paths.target, 'Catalogs/Products/Forms/Added.xml'), formDescriptor);
        assert.match(await readUtf8(paths.target, 'Catalogs/Products/Forms/Added/Ext/Form.xml'), /source own form/u);
        assert.match(await readUtf8(paths.target, 'Catalogs/Products/Forms/Keep/Ext/Form.xml'), /target own sibling/u);
        assert.deepStrictEqual(await fs.readFile(path.join(paths.targetBase, 'Catalogs/Products.xml')),
          await fs.readFile(path.join(paths.sourceBase, 'Catalogs/Products.xml')));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CF↔CFE copies registered own Form packages without changing the captured base', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { id: 'cf-to-cfe', targetKind: 'cfe' as const, sourceKind: 'cf' as const, baseSide: 'left' as const },
        { id: 'cfe-to-cf', targetKind: 'cf' as const, sourceKind: 'cfe' as const, baseSide: 'right' as const },
      ];
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const keepUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Added</Name></Properties></Form></MetaDataObject>`;
      const keepDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${keepUuid}"><Properties><Name>Keep</Name></Properties></Form></MetaDataObject>`;
      const formBody = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>standalone own form</WindowTitle></Form>';
      const keepBody = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>target-only own sibling</WindowTitle></Form>';

      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.id);
        const paths = {
          base: path.join(caseRoot, 'base-cf'),
          target: path.join(caseRoot, `target-${item.targetKind}`),
          source: path.join(caseRoot, `source-${item.sourceKind}`),
        };
        const baseObject: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '',
        };
        const targetObject: ExtensionCompareObjectFixture = item.targetKind === 'cfe'
          ? { ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog, childObjectsXml: '<Form>Keep</Form>' }
          : { ...baseObject, childObjectsXml: '<Form>Keep</Form>' };
        const sourceObject: ExtensionCompareObjectFixture = item.sourceKind === 'cfe'
          ? { ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog, childObjectsXml: '<Form>Added</Form>' }
          : { ...baseObject, childObjectsXml: '<Form>Added</Form>' };

        await writeAdoptedProjectionConfiguration(paths.base, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(paths.target, {
          ...(item.targetKind === 'cfe' ? { purpose: 'Customization' } : {}),
          objects: [mdClassesFixture(targetObject)],
        });
        await writeAdoptedProjectionConfiguration(paths.source, {
          ...(item.sourceKind === 'cfe' ? { purpose: 'Customization' } : {}),
          objects: [mdClassesFixture(sourceObject)],
        });
        if (item.targetKind === 'cf') {
          await fs.copyFile(path.join(paths.base, 'Configuration.xml'), path.join(paths.target, 'Configuration.xml'));
        }
        if (item.sourceKind === 'cf') {
          await fs.copyFile(path.join(paths.base, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
        }
        await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Keep.xml', keepDescriptor);
        await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Keep/Ext/Form.xml', keepBody);
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added.xml', formDescriptor);
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added/Ext/Form.xml', formBody);

        const baseBefore = await fs.readFile(path.join(paths.base, 'Catalogs/Products.xml'));
        const sourceBefore = await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml'));
        const compare = await openCompare(tempRoot, paths.target, paths.source, {
          withRuntime: true,
          extensionBaseRoots: item.baseSide === 'left' ? { left: paths.base } : { right: paths.base },
        });
        try {
          const owner = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
          const registration = owner && collectNodes(owner).find((node) => node.kind === 'xmlElement'
            && node.label === 'Форма: Added' && node.status === 'rightOnly');
          assert.ok(registration?.mergeable, `${item.id}: new own Form should be a selectable registration with a validated package`);
          if (!registration) { continue; }
          const preview = await createPreview(compare.result, [registration.id]);
          await execute(compare.result, preview.previewId);

          const targetOwnerXml = await readUtf8(paths.target, 'Catalogs/Products.xml');
          assertMdClassesElementTexts(targetOwnerXml, 'Form', ['Keep', 'Added']);
          assert.strictEqual(await readUtf8(paths.target, 'Catalogs/Products/Forms/Added.xml'), formDescriptor);
          assert.strictEqual(await readUtf8(paths.target, 'Catalogs/Products/Forms/Added/Ext/Form.xml'), formBody);
          assert.strictEqual(await readUtf8(paths.target, 'Catalogs/Products/Forms/Keep/Ext/Form.xml'), keepBody);
          assert.deepStrictEqual(await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml')), sourceBefore,
            `${item.id}: source owner descriptor is unchanged`);
          assert.deepStrictEqual(await fs.readFile(path.join(paths.base, 'Catalogs/Products.xml')), baseBefore,
            `${item.id}: captured base owner descriptor is unchanged`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('CFE→CFE updates a matched own Form body as a standalone form', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
      };
      const targetObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Existing</Form>',
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Existing</Form>',
      };
      const descriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Existing</Name></Properties></Form></MetaDataObject>`;
      const targetBody = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>target own form</WindowTitle></Form>';
      const sourceBody = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>source own form</WindowTitle></Form>';
      await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject)] });
      await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
      await fs.copyFile(path.join(paths.target, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
      for (const root of [paths.target, paths.source]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Existing.xml', descriptor);
      }
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Existing/Ext/Form.xml', targetBody);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Existing/Ext/Form.xml', sourceBody);
      const targetModule = 'Procedure OnOpen()\n    Message("target");\nEndProcedure';
      const sourceModule = 'Procedure OnOpen()\n    Message("source");\nEndProcedure';
      await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Existing/Ext/Form/Module.bsl', targetModule);
      await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Existing/Ext/Form/Module.bsl', sourceModule);
      const sourceOwnerBefore = await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml'));
      const baseOwnerBefore = await fs.readFile(path.join(paths.targetBase, 'Catalogs/Products.xml'));

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const moduleNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.kind === 'bslModule');
        assert.ok(moduleNode, 'the captured linked Form module should be wrapped as one canonical BSL module row');
        assert.ok(compare.result.workspace.payload.bslModuleDiffNodeIds?.includes(moduleNode!.id),
          'a verified paired linked Form snapshot should expose the native diff capability');
        const moduleDiff = await compare.result.workspace.resolveBslModuleComparison(moduleNode!.id);
        assert.strictEqual(moduleDiff.ok, true, moduleDiff.ok ? '' : moduleDiff.message);
        if (moduleDiff.ok) {
          assert.strictEqual(moduleDiff.snapshot.sourceSnapshotText, sourceModule);
          assert.strictEqual(
            moduleDiff.snapshot.targetFilePath,
            await fs.realpath(path.join(paths.target, 'Catalogs/Products/Forms/Existing/Ext/Form/Module.bsl'))
          );
        }
        const owner = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        const formChange = owner && collectNodes(owner).find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Catalogs/Products/Forms/Existing/Ext/Form.xml')
          && node.rightValue?.includes('source own form'));
        assert.ok(formChange, `a matched outside-base own Form should use the standalone form adapter: ${JSON.stringify(owner && collectNodes(owner).map((node) => ({ kind: node.kind, label: node.label, mergeable: node.mergeable, mergeState: node.mergeState, rightValue: node.rightValue })))}`);
        if (!formChange) { return; }
        const preview = await createPreview(compare.result, [formChange.id]);
        await execute(compare.result, preview.previewId);

        const writtenBody = await readUtf8(paths.target, 'Catalogs/Products/Forms/Existing/Ext/Form.xml');
        assert.match(writtenBody, /source own form/u);
        assert.doesNotMatch(writtenBody, /<BaseForm\b/u, 'a matched own Form must remain standalone');
        assert.strictEqual(await readUtf8(paths.target, 'Catalogs/Products/Forms/Existing.xml'), descriptor);
        assert.deepStrictEqual(await fs.readFile(path.join(paths.source, 'Catalogs/Products.xml')), sourceOwnerBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(paths.targetBase, 'Catalogs/Products.xml')), baseOwnerBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('nested own Form BSL deeply analyses a matched Form under adopted Catalog owners', async () => {
    await withTempRoot(async (tempRoot) => {
      const paths = {
        target: path.join(tempRoot, 'target-cfe'),
        source: path.join(tempRoot, 'source-cfe'),
        targetBase: path.join(tempRoot, 'target-base-cf'),
        sourceBase: path.join(tempRoot, 'source-base-cf'),
      };
      const baseOwner: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog,
      };
      const targetOwner: ExtensionCompareObjectFixture = {
        ...baseOwner, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Nested</Form>',
      };
      const sourceOwner: ExtensionCompareObjectFixture = {
        ...baseOwner, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
        childObjectsXml: '<Form>Nested</Form>',
      };
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Nested</Name></Properties></Form></MetaDataObject>`;
      const formXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      const formPath = 'Catalogs/Products/Forms/Nested/Ext/Form.xml';
      const modulePath = 'Catalogs/Products/Forms/Nested/Ext/Form/Module.bsl';
      const targetModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n\nProcedure TargetOnly()\n  Keep = 1;\nEndProcedure\n';
      const sourceModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n\nProcedure Added()\n  Incoming = 1;\nEndProcedure\n';

      await writeAdoptedProjectionConfiguration(paths.targetBase, {
        name: 'Shared configuration', objects: [mdClassesFixture(baseOwner)],
      });
      await writeAdoptedProjectionConfiguration(paths.sourceBase, {
        name: 'Shared configuration', objects: [mdClassesFixture(baseOwner)],
      });
      await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
      await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
      await writeAdoptedProjectionConfiguration(paths.target, {
        purpose: 'Customization', objects: [mdClassesFixture(targetOwner)],
      });
      await writeAdoptedProjectionConfiguration(paths.source, {
        purpose: 'Customization', objects: [mdClassesFixture(sourceOwner)],
      });
      await fs.copyFile(path.join(paths.target, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
      for (const root of [paths.target, paths.source]) {
        await writeCompareBytes(root, 'Catalogs/Products/Forms/Nested.xml', formDescriptor);
        await writeCompareBytes(root, formPath, formXml);
      }
      await writeCompareBytes(paths.target, modulePath, targetModule);
      await writeCompareBytes(paths.source, modulePath, sourceModule);

      const compare = await openCompare(tempRoot, paths.target, paths.source, {
        withRuntime: true,
        extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
      });
      try {
        const moduleId = 'Catalog.Products.Form.Nested.FormModule';
        const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName === moduleId);
        assert.ok(module, `the host-captured matched own Form must expose its canonical paired module ${moduleId}`);
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const added = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        const targetOnly = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly');
        assert.ok(added?.mergeable, 'the independent source-only nested Form procedure must be selectable');
        assert.ok(targetOnly && !targetOnly.mergeable, 'the target-only nested Form procedure must remain visible and unselected');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('own-parent Form profile covers the documented 18 types and executes selected routines', async function (this: Mocha.Context) {
    this.timeout(120000);
    const types = [
      'Catalog', 'Document', 'DataProcessor', 'Report', 'InformationRegister', 'ChartOfAccounts',
      'ChartOfCharacteristicTypes', 'ChartOfCalculationTypes', 'ExchangePlan', 'BusinessProcess', 'Task',
      'AccumulationRegister', 'AccountingRegister', 'CalculationRegister', 'DocumentJournal', 'FilterCriterion', 'Enum', 'SettingsStorage',
    ] as const satisfies readonly ExtensionCompareRootType[];
    const uuidContext = require('../../../src/compareMerge/extensions/adoptedDesignerUuidContext') as typeof import('../../../src/compareMerge/extensions/adoptedDesignerUuidContext');
    const descriptor = Object.getOwnPropertyDescriptor(uuidContext, 'createExtensionAdoptedUuidSnapshot');
    assert.ok(descriptor?.configurable);
    let calls = 0;
    Object.defineProperty(uuidContext, 'createExtensionAdoptedUuidSnapshot', { ...descriptor, value: () => { calls += 1; throw new Error('Unexpected UUID snapshot'); } });
    try {
      await withTempRoot(async (tempRoot) => {
        const incomplete: string[] = [];
        for (const parentType of types) {
          const caseRoot = path.join(tempRoot, parentType);
          const targetText = 'Procedure Existing()\r\n  Value = 1;\r\nEndProcedure\r\n\r\nProcedure TargetOnly()\r\n  Keep = 1;\r\nEndProcedure\r\n';
          const sourceText = 'Procedure Existing()\r\n  Value = 1;\r\nEndProcedure\r\n\r\nProcedure Added()\r\n  Incoming = 2;\r\nEndProcedure\r\n';
          const fixture = await writeNestedOwnFormFixture(caseRoot, { ownParent: true, parentType, parentName: 'Example',
            targetModule: Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(targetText)]), sourceModule: sourceText });
          const sourceBefore = await fs.readFile(path.join(fixture.source, fixture.module));
          const sourceOwnerBefore = await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor));
          const targetOwnerBefore = await fs.readFile(path.join(fixture.target, fixture.ownerDescriptor));
          const compare = await openCompare(caseRoot, fixture.target, fixture.source, { withRuntime: true });
          try {
            const moduleId = `${parentType}.Example.Form.Nested.FormModule`;
            const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === moduleId);
            const added = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
            if (module?.presentation?.bslRoutineAnalysis !== 'complete' || !added?.mergeable) {
              incomplete.push(`${parentType}: ${module?.presentation?.bslRoutineAnalysis ?? 'missing module'}`);
              continue;
            }
            assert.ok(module.children.some((node) => node.label === 'TargetOnly' && node.status === 'leftOnly'), parentType);
            const preview = await createPreview(compare.result, [added.id]);
            assert.strictEqual(preview.items.length, 1, `${parentType}: ${JSON.stringify(preview.items)}`);
            await execute(compare.result, preview.previewId);
            const output = await fs.readFile(path.join(fixture.target, fixture.module));
            assert.deepStrictEqual(output.subarray(0, 3), Buffer.from([0xEF, 0xBB, 0xBF]), parentType);
            const text = output.subarray(3).toString('utf8');
            assert.doesNotMatch(text, /(^|[^\r])\n/u, parentType);
            assert.match(text, /Procedure TargetOnly\(\)\r\n  Keep = 1;\r\nEndProcedure\r\n/u, parentType);
            assert.match(text, /Incoming = 2;/u, parentType);
            assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.module)), sourceBefore, parentType);
            assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor)), sourceOwnerBefore, parentType);
            assert.deepStrictEqual(await fs.readFile(path.join(fixture.target, fixture.ownerDescriptor)), targetOwnerBefore, parentType);
          } finally { await compare.dispose(); }
        }
        assert.deepStrictEqual(incomplete, [], 'all documented types must expose complete selectable modules');
      });
      assert.strictEqual(calls, 0);
    } finally { Object.defineProperty(uuidContext, 'createExtensionAdoptedUuidSnapshot', descriptor!); }
  });

  test('own-parent Form profile leaves Constant and unknown root types on the legacy route', async function (this: Mocha.Context) {
    this.timeout(60000);
    await withTempRoot(async (tempRoot) => {
      for (const type of ['Constant', 'UnknownType'] as const) {
        const caseRoot = path.join(tempRoot, type);
        const fixture = await writeNestedOwnFormFixture(caseRoot, { ownParent: true, parentType: 'Constant', parentName: 'Example' });
        if (type === 'UnknownType') {
          for (const root of [fixture.target, fixture.source]) {
            for (const relative of ['Configuration.xml', fixture.ownerDescriptor]) {
              const file = path.join(root, relative);
              const text = await fs.readFile(file, 'utf8');
              await fs.writeFile(file, text.replace(/\bConstant\b/gu, 'UnknownType'));
            }
          }
        }
        const compare = await openCompare(caseRoot, fixture.target, fixture.source, { withRuntime: true });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          assert.ok(!nodes.some((node) => node.kind === 'bslModule' && node.presentation?.bslRoutineAnalysis === 'complete'
            && node.presentation.qualifiedName?.includes('.Form.Nested.')), type);
        } finally { await compare.dispose(); }
      }
    });
  });

  test('own-parent Form BSL supports all allowed parent types without creating a UUID snapshot', async function (this: Mocha.Context) {
    this.timeout(60000);
    const uuidContext = require('../../../src/compareMerge/extensions/adoptedDesignerUuidContext') as typeof import('../../../src/compareMerge/extensions/adoptedDesignerUuidContext');
    const descriptor = Object.getOwnPropertyDescriptor(uuidContext, 'createExtensionAdoptedUuidSnapshot');
    assert.ok(descriptor?.configurable);
    let calls = 0;
    Object.defineProperty(uuidContext, 'createExtensionAdoptedUuidSnapshot', { ...descriptor, value: () => { calls += 1; throw new Error('Unexpected UUID snapshot'); } });
    try {
      await withTempRoot(async (tempRoot) => {
        for (const [parentType, parentName] of [['Catalog', 'Products'], ['Document', 'Sales'], ['DataProcessor', 'Worker']] as const) {
          const caseRoot = path.join(tempRoot, parentType);
          const fixture = await writeNestedOwnFormFixture(caseRoot, { ownParent: true, parentType, parentName });
          const compare = await openCompare(caseRoot, fixture.target, fixture.source, { withRuntime: true });
          try {
            const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
              && node.presentation?.qualifiedName === `${parentType}.${parentName}.Form.Nested.FormModule`);
            assert.strictEqual(module?.presentation?.bslRoutineAnalysis, 'complete', parentType);
            assert.ok(module?.children.some((node) => node.kind === 'bslRoutine' && node.label === 'Added' && node.mergeable), parentType);
          } finally { await compare.dispose(); }
        }
      });
      assert.strictEqual(calls, 0);
    } finally { Object.defineProperty(uuidContext, 'createExtensionAdoptedUuidSnapshot', descriptor!); }
  });

  test('own-parent Form BSL keeps guarded and malformed routines scoped beside a healthy sibling', async function (this: Mocha.Context) {
    this.timeout(60000);
    await withTempRoot(async (tempRoot) => {
      for (const [id, sourceModule] of [
        ['guarded', '&ИзменениеИКонтроль("Commit")\nProcedure Guarded()\n Value = 2;\nEndProcedure\n'],
        ['malformed', 'Procedure Broken(\n'],
      ] as const) {
        const caseRoot = path.join(tempRoot, id);
        const fixture = await writeNestedOwnFormFixture(caseRoot, { ownParent: true, sourceModule });
        const sibling = await addNestedOwnFormSibling(fixture, 'Healthy');
        const compare = await openCompare(caseRoot, fixture.target, fixture.source, { withRuntime: true });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          const healthy = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === sibling.moduleId);
          assert.strictEqual(healthy?.presentation?.bslRoutineAnalysis, 'complete', id);
          assert.ok(healthy?.children.some((node) => node.kind === 'bslRoutine' && node.label === 'HealthyAdded' && node.mergeable), id);
          assert.ok(!nodes.some((node) => node.kind === 'bslRoutine' && node.label === 'Guarded' && node.mergeable), id);
        } finally { await compare.dispose(); }
      }
    });
  });

  test('own-parent Form BSL rejects proof drift before preview and after approval', async function (this: Mocha.Context) {
    this.timeout(120000);
    await withTempRoot(async (tempRoot) => {
      for (const stage of ['preview', 'approval'] as const) {
        for (const side of ['target', 'source'] as const) {
          for (const artifact of ['config', 'owner', 'descriptor', 'body', 'module'] as const) {
            const id = `${stage}-${side}-${artifact}`;
            const caseRoot = path.join(tempRoot, id);
            const fixture = await writeNestedOwnFormFixture(caseRoot, { ownParent: true });
            const compare = await openCompare(caseRoot, fixture.target, fixture.source, { withRuntime: true });
            try {
              const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
                && node.presentation?.qualifiedName === 'Catalog.Products.Form.Nested.FormModule');
              const added = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
              assert.ok(added?.mergeable, id);
              const preview = stage === 'approval' ? await createPreview(compare.result, [added!.id]) : undefined;
              if (preview) { assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true, id); }
              const relative = artifact === 'config' ? 'Configuration.xml' : artifact === 'owner' ? fixture.ownerDescriptor
                : artifact === 'descriptor' ? fixture.formDescriptor : artifact === 'body' ? fixture.formXml : fixture.module;
              await fs.appendFile(path.join(fixture[side], relative), artifact === 'module' ? '\n// drift' : '\n<!-- drift -->');
              if (preview) {
                const result = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
                assert.strictEqual(result.ok, false, id);
                assert.ok(result.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'), id);
              } else {
                const result = await compare.result.workspace.createPreviewForNodeIds([added!.id]);
                assert.strictEqual(result.ok, false, id);
              }
            } finally { await compare.dispose(); }
          }
        }
      }
    });
  });

  test('own-parent Form BSL rejects incomplete owner and child proof', async function (this: Mocha.Context) {
    this.timeout(60000);
    await withTempRoot(async (tempRoot) => {
      const scenarios: readonly { id: string; options: NestedOwnFormFixtureOptions; corrupt?: 'descriptor' | 'path' }[] = [
        { id: 'parent-uuid', options: { sourceParentUuid: UUID.catalogOther } },
        { id: 'parent-adopted', options: { sourceParentAdopted: true } },
        { id: 'child-uuid', options: { sourceFormUuid: '88888888-8888-4888-8888-888888888888' } },
        { id: 'child-name', options: { sourceFormName: 'Other' } },
        { id: 'duplicate-registration', options: { targetChildObjects: '<Form>Nested</Form><Form>Nested</Form>' } },
        { id: 'descriptor', options: {}, corrupt: 'descriptor' },
        { id: 'path', options: {}, corrupt: 'path' },
        { id: 'base-form', options: { sourceFormXml: '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><BaseForm>Inherited</BaseForm></Form>' } },
        { id: 'missing-module', options: { sourceModule: null } },
      ];
      for (const scenario of scenarios) {
        const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, scenario.id), { ownParent: true, ...scenario.options });
        if (scenario.corrupt === 'descriptor') {
          const descriptorPath = path.join(fixture.source, fixture.sourceFormDescriptor);
          const text = await fs.readFile(descriptorPath, 'utf8');
          await fs.writeFile(descriptorPath, text.replace('version="2.20"', 'version="2.19"'));
        }
        if (scenario.corrupt === 'path') {
          const bodyPath = path.join(fixture.source, fixture.sourceFormXml);
          await fs.rename(bodyPath, `${bodyPath}.other`);
        }
        const compare = await openCompare(path.join(tempRoot, scenario.id), fixture.target, fixture.source, { withRuntime: true });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === 'Catalog.Products.Form.Nested.FormModule');
          assert.notStrictEqual(module?.presentation?.bslRoutineAnalysis, 'complete', scenario.id);
          assert.ok(!module?.children.some((node) => node.kind === 'bslRoutine' && node.label === 'Added' && node.mergeable), scenario.id);
        } finally { await compare.dispose(); }
      }
    });
  });

  test('nested own Form BSL completes an equal own-parent pair without routine candidates', async () => {
    await withTempRoot(async (tempRoot) => {
      const equalModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const fixture = await writeNestedOwnFormFixture(tempRoot, {
        ownParent: true,
        targetModule: equalModule,
        sourceModule: equalModule,
      });
      const compare = await openCompare(tempRoot, fixture.target, fixture.source, {
        withRuntime: true,
      });
      try {
        const moduleId = 'Catalog.Products.Form.Nested.FormModule';
        const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName === moduleId);
        assert.ok(module, 'an equal nested own Form pair remains represented');
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const existing = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(existing);
        assert.strictEqual(existing!.status, 'equal');
        assert.strictEqual(existing!.mergeable, false, 'equal routines are visible without a selection candidate');
      } finally {
        await compare.dispose();
      }
    });
  });


  test('own-parent Form BSL composes logical, source-only and event edits into one module write', async () => {
    await withTempRoot(async (tempRoot) => {
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"/></ChildItems></Form>';
      const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Events><Event name="OnOpen">HealthyHandler</Event></Events></InputField></ChildItems></Form>';
      const targetText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n', 'EndProcedure\r\n',
        'Procedure TargetOnly()\r\n', '  Keep = 1;\r\n', 'EndProcedure\r\n',
      ].join('');
      const sourceText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n',
        '  Try\r\n', '    Incoming = 2;\r\n', '  Except\r\n', '    Incoming = 0;\r\n', '  EndTry;\r\n', 'EndProcedure\r\n',
        'Procedure Added()\r\n', '  SourceOnly = 1;\r\n', 'EndProcedure\r\n',
        'Procedure HealthyHandler()\r\n', '  Message("ok");\r\n', 'EndProcedure\r\n',
      ].join('');
      const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, 'execute'), {
        ownParent: true,
        targetFormXml: targetForm,
        sourceFormXml: sourceForm,
        targetModule: Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(targetText)]),
        sourceModule: sourceText,
      });
      const sourceModuleBefore = await fs.readFile(path.join(fixture.source, fixture.module));
      const sourceFormBefore = await fs.readFile(path.join(fixture.source, fixture.formXml));
      const targetFormDescriptorBefore = await fs.readFile(path.join(fixture.target, fixture.formDescriptor));
      const sourceOwnerBefore = await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor));
      const compare = await openCompare(path.join(tempRoot, 'execute'), fixture.target, fixture.source, {
        withRuntime: true,
      });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const moduleId = 'Catalog.Products.Form.Nested.FormModule';
        const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === moduleId);
        assert.ok(module);
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const selectedRoutines = ['Existing', 'Added', 'HealthyHandler'].map((name) => {
          const node = module!.children.find((candidate) => candidate.kind === 'bslRoutine' && candidate.label === name);
          assert.ok(node?.mergeable, `${name} must remain selectable under ${moduleId}`);
          return node!.id;
        });
        assert.ok(module!.children.some((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly' && node.status === 'leftOnly'),
          'target-only procedure remains visible in the canonical nested module group');
        const event = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('HealthyHandler'));
        assert.ok(event?.mergeable, 'the nested Form event points to the complete paired module candidate');
        const xml = nodes.find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith(`/${fixture.formXml}`));
        assert.ok(xml, 'the standalone nested Form XML remains a separate candidate');
        const preview = await createPreview(compare.result, [...selectedRoutines, event!.id]);
        assert.strictEqual(preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form/Module.bsl')).length, 1,
          'logical, source-only and event routine selections must coalesce into one Module.bsl write');
        assert.strictEqual(preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form.xml')).length, 1,
          'the event pointer is one separate Form.xml write');
        await execute(compare.result, preview.previewId);

        const mergedBytes = await fs.readFile(path.join(fixture.target, fixture.module));
        assert.deepStrictEqual(mergedBytes.subarray(0, 3), Buffer.from([0xEF, 0xBB, 0xBF]), 'the target BOM is preserved');
        const mergedText = mergedBytes.subarray(3).toString('utf8');
        assert.doesNotMatch(mergedText, /(^|[^\r])\n/u, 'the module keeps CRLF line endings');
        assert.match(mergedText, /Procedure TargetOnly\(\)\r\n  Keep = 1;\r\nEndProcedure\r\n/u,
          'the complete target-only routine and its original CRLF bytes survive');
        assert.match(mergedText, /SourceOnly = 1;/u);
        assert.match(mergedText, /Incoming = 2;/u);
        assert.match(await readUtf8(fixture.target, fixture.formXml), /HealthyHandler/u);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.module)), sourceModuleBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.formXml)), sourceFormBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.target, fixture.formDescriptor)), targetFormDescriptorBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor)), sourceOwnerBefore);
      } finally {
        await compare.dispose();
      }
    });
  });


  test('nested own Form BSL completes an equal adopted pair without routine candidates', async () => {
    await withTempRoot(async (tempRoot) => {
      const equalModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const fixture = await writeNestedOwnFormFixture(tempRoot, {
        targetModule: equalModule,
        sourceModule: equalModule,
      });
      const compare = await openCompare(tempRoot, fixture.target, fixture.source, {
        withRuntime: true,
        extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
      });
      try {
        const moduleId = 'Catalog.Products.Form.Nested.FormModule';
        const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName === moduleId);
        assert.ok(module, 'an equal nested own Form pair remains represented');
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const existing = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(existing);
        assert.strictEqual(existing!.status, 'equal');
        assert.strictEqual(existing!.mergeable, false, 'equal routines are visible without a selection candidate');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('nested own Form BSL does not complete a paired module across CF and CFE roots', async function (this: Mocha.Context) {
    this.timeout(20000);
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { id: 'cfe-to-cf', targetKind: 'cfe' as const, sourceKind: 'cf' as const, baseSide: 'left' as const },
        { id: 'cf-to-cfe', targetKind: 'cf' as const, sourceKind: 'cfe' as const, baseSide: 'right' as const },
      ];
      const baseOwner: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalog, childObjectsXml: '<Form>Nested</Form>',
      };
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Nested</Name></Properties></Form></MetaDataObject>`;
      const formXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      const targetModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const sourceModule = `${targetModule}\nProcedure Added()\n  Value = 2;\nEndProcedure\n`;

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.id);
        const paths = {
          base: path.join(caseRoot, 'base-cf'),
          target: path.join(caseRoot, `target-${scenario.targetKind}`),
          source: path.join(caseRoot, `source-${scenario.sourceKind}`),
        };
        const targetOwner: ExtensionCompareObjectFixture = scenario.targetKind === 'cfe'
          ? { ...baseOwner, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog }
          : baseOwner;
        const sourceOwner: ExtensionCompareObjectFixture = scenario.sourceKind === 'cfe'
          ? { ...baseOwner, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog }
          : baseOwner;
        await writeAdoptedProjectionConfiguration(paths.base, {
          name: 'Shared configuration', objects: [mdClassesFixture(baseOwner)],
        });
        await writeAdoptedProjectionConfiguration(paths.target, {
          ...(scenario.targetKind === 'cfe' ? { purpose: 'Customization' } : {}),
          name: 'Shared configuration', objects: [mdClassesFixture(targetOwner)],
        });
        await writeAdoptedProjectionConfiguration(paths.source, {
          ...(scenario.sourceKind === 'cfe' ? { purpose: 'Customization' } : {}),
          name: 'Shared configuration', objects: [mdClassesFixture(sourceOwner)],
        });
        if (scenario.targetKind === 'cf') {
          await fs.copyFile(path.join(paths.base, 'Configuration.xml'), path.join(paths.target, 'Configuration.xml'));
        }
        if (scenario.sourceKind === 'cf') {
          await fs.copyFile(path.join(paths.base, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
        }
        for (const root of [paths.target, paths.source]) {
          await writeCompareBytes(root, 'Catalogs/Products/Forms/Nested.xml', formDescriptor);
          await writeCompareBytes(root, 'Catalogs/Products/Forms/Nested/Ext/Form.xml', formXml);
        }
        await writeCompareBytes(paths.target, 'Catalogs/Products/Forms/Nested/Ext/Form/Module.bsl', targetModule);
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Nested/Ext/Form/Module.bsl', sourceModule);

        const compare = await openCompare(tempRoot, paths.target, paths.source, {
          withRuntime: true,
          extensionBaseRoots: scenario.baseSide === 'left' ? { left: paths.base } : { right: paths.base },
        });
        try {
          const moduleId = 'Catalog.Products.Form.Nested.FormModule';
          const nodes = collectNodes(compare.result.projection.root);
          const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === moduleId);
          assert.notStrictEqual(module?.presentation?.bslRoutineAnalysis, 'complete',
            `${scenario.id}: mixed root kinds cannot authorize complete nested paired BSL`);
          assert.ok(!nodes.some((node) => node.kind === 'bslRoutine'
            && node.presentation?.qualifiedName === moduleId && node.label === 'Added' && node.mergeable),
          `${scenario.id}: mixed roots cannot expose a paired nested routine candidate`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('nested own Form BSL supports adopted Document and DataProcessor owners', async function (this: Mocha.Context) {
    this.timeout(20000);
    await withTempRoot(async (tempRoot) => {
      for (const parent of [
        { type: 'Document' as const, name: 'Sales' },
        { type: 'DataProcessor' as const, name: 'Worker' },
      ]) {
        const caseRoot = path.join(tempRoot, parent.type);
        const fixture = await writeNestedOwnFormFixture(caseRoot, { parentType: parent.type, parentName: parent.name });
        const compare = await openCompare(caseRoot, fixture.target, fixture.source, {
          withRuntime: true,
          extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
        });
        try {
          const moduleId = `${parent.type}.${parent.name}.Form.Nested.FormModule`;
          const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName === moduleId);
          assert.ok(module, `${parent.type}: matched own nested Form must use ${moduleId}`);
          assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete', `${parent.type}: both modules are fully paired`);
          assert.ok(module!.children.some((node) => node.kind === 'bslRoutine' && node.label === 'Added' && node.mergeable),
            `${parent.type}: source-only procedure is selectable`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('nested own Form BSL composes logical, source-only and event edits into one module write', async () => {
    await withTempRoot(async (tempRoot) => {
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"/></ChildItems></Form>';
      const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Events><Event name="OnOpen">HealthyHandler</Event></Events></InputField></ChildItems></Form>';
      const targetText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n', 'EndProcedure\r\n',
        'Procedure TargetOnly()\r\n', '  Keep = 1;\r\n', 'EndProcedure\r\n',
      ].join('');
      const sourceText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n',
        '  Try\r\n', '    Incoming = 2;\r\n', '  Except\r\n', '    Incoming = 0;\r\n', '  EndTry;\r\n', 'EndProcedure\r\n',
        'Procedure Added()\r\n', '  SourceOnly = 1;\r\n', 'EndProcedure\r\n',
        'Procedure HealthyHandler()\r\n', '  Message("ok");\r\n', 'EndProcedure\r\n',
      ].join('');
      const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, 'execute'), {
        targetFormXml: targetForm,
        sourceFormXml: sourceForm,
        targetModule: Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(targetText)]),
        sourceModule: sourceText,
      });
      const sourceModuleBefore = await fs.readFile(path.join(fixture.source, fixture.module));
      const sourceFormBefore = await fs.readFile(path.join(fixture.source, fixture.formXml));
      const targetFormDescriptorBefore = await fs.readFile(path.join(fixture.target, fixture.formDescriptor));
      const sourceOwnerBefore = await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor));
      const targetBaseOwnerBefore = await fs.readFile(path.join(fixture.targetBase, fixture.ownerDescriptor));
      const sourceBaseOwnerBefore = await fs.readFile(path.join(fixture.sourceBase, fixture.ownerDescriptor));
      const compare = await openCompare(path.join(tempRoot, 'execute'), fixture.target, fixture.source, {
        withRuntime: true,
        extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
      });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const moduleId = 'Catalog.Products.Form.Nested.FormModule';
        const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === moduleId);
        assert.ok(module);
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const selectedRoutines = ['Existing', 'Added', 'HealthyHandler'].map((name) => {
          const node = module!.children.find((candidate) => candidate.kind === 'bslRoutine' && candidate.label === name);
          assert.ok(node?.mergeable, `${name} must remain selectable under ${moduleId}`);
          return node!.id;
        });
        assert.ok(module!.children.some((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly' && node.status === 'leftOnly'),
          'target-only procedure remains visible in the canonical nested module group');
        const event = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('HealthyHandler'));
        assert.ok(event?.mergeable, 'the nested Form event points to the complete paired module candidate');
        const xml = nodes.find((node) => node.mergeable
          && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith(`/${fixture.formXml}`));
        assert.ok(xml, 'the standalone nested Form XML remains a separate candidate');
        const preview = await createPreview(compare.result, [...selectedRoutines, event!.id]);
        assert.strictEqual(preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form/Module.bsl')).length, 1,
          'logical, source-only and event routine selections must coalesce into one Module.bsl write');
        assert.strictEqual(preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form.xml')).length, 1,
          'the event pointer is one separate Form.xml write');
        await execute(compare.result, preview.previewId);

        const mergedBytes = await fs.readFile(path.join(fixture.target, fixture.module));
        assert.deepStrictEqual(mergedBytes.subarray(0, 3), Buffer.from([0xEF, 0xBB, 0xBF]), 'the target BOM is preserved');
        const mergedText = mergedBytes.subarray(3).toString('utf8');
        assert.doesNotMatch(mergedText, /(^|[^\r])\n/u, 'the module keeps CRLF line endings');
        assert.match(mergedText, /Procedure TargetOnly\(\)\r\n  Keep = 1;\r\nEndProcedure\r\n/u,
          'the complete target-only routine and its original CRLF bytes survive');
        assert.match(mergedText, /SourceOnly = 1;/u);
        assert.match(mergedText, /Incoming = 2;/u);
        assert.match(await readUtf8(fixture.target, fixture.formXml), /HealthyHandler/u);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.module)), sourceModuleBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.formXml)), sourceFormBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.target, fixture.formDescriptor)), targetFormDescriptorBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.source, fixture.ownerDescriptor)), sourceOwnerBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.targetBase, fixture.ownerDescriptor)), targetBaseOwnerBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(fixture.sourceBase, fixture.ownerDescriptor)), sourceBaseOwnerBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('nested own Form BSL previews a healthy routine while parent ObjectModule C&V blocks whole-owner copy', async () => {
    await withTempRoot(async (tempRoot) => {
      const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, 'parent-cv'), {
        sourceParentObjectModule: '&ИзменениеИКонтроль("Commit")\nProcedure CheckCommit()\n  Value = 1;\nEndProcedure\n',
      });
      const compare = await openCompare(path.join(tempRoot, 'parent-cv'), fixture.target, fixture.source, {
        withRuntime: true,
        extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
      });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const owner = nodes.find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
        const module = nodes.find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName === 'Catalog.Products.Form.Nested.FormModule');
        const added = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
        assert.ok(owner, 'the adopted owner row remains visible for inspection');
        assert.strictEqual(owner!.mergeable, true, 'the row itself remains eligible for full-copy preflight');
        assert.ok(module?.presentation?.bslRoutineAnalysis === 'complete',
          `the captured matched Form remains fully paired; owner=${JSON.stringify({ mergeable: owner?.mergeable, state: owner?.mergeState, conflict: owner?.conflict })}`);
        assert.ok(added?.mergeable, 'the healthy Form procedure remains independently selectable');
        const wholeOwnerPreview = await compare.result.workspace.createPreviewForNodeIds([owner!.id]);
        assert.strictEqual(wholeOwnerPreview.ok, false, 'whole-owner copy must run the C&V preflight');
        assert.ok(wholeOwnerPreview.diagnostics.some((diagnostic) => diagnostic.suggestedAction?.includes('доказательства базового BSL-модуля')),
          `whole-owner C&V must report the proof gate: ${JSON.stringify(wholeOwnerPreview.diagnostics)}`);
        const preview = await compare.result.workspace.createPreviewForNodeIds([added!.id]);
        assert.strictEqual(preview.ok, true,
          `routine-only preview should accept the proven child selection; owner=${JSON.stringify({ mergeable: owner?.mergeable, state: owner?.mergeState, conflict: owner?.conflict })}; diagnostics=${JSON.stringify(preview.diagnostics)}`);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('nested own Form BSL fails closed when child, registration, base, or module proof is incomplete', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { id: 'child-uuid-mismatch', options: { sourceFormUuid: '88888888-8888-4888-8888-888888888888' } },
        { id: 'child-name-mismatch', options: { sourceFormName: 'Other' } },
        { id: 'invalid-registration', options: { targetChildObjects: '<Form>Nested</Form><Form>Nested</Form>' } },
        { id: 'invalid-standalone-descriptor', options: { sourceFormUuid: 'not-a-uuid' } },
        { id: 'invalid-standalone-body', options: { sourceFormXml: '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><BaseForm>Inherited</BaseForm></Form>' } },
        { id: 'base-form-registration', options: { baseChildObjects: '<Form>Nested</Form>' } },
        { id: 'base-anchor-mismatch', options: { sourceAnchorUuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } },
        { id: 'missing-target-module', options: { targetModule: null } },
        { id: 'missing-source-module', options: { sourceModule: null } },
      ] as const;
      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.id);
        const fixture = await writeNestedOwnFormFixture(caseRoot, scenario.options);
        const compare = await openCompare(caseRoot, fixture.target, fixture.source, {
          withRuntime: true,
          extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
        });
        try {
          const moduleId = `Catalog.Products.Form.${fixture.formName}.FormModule`;
          const nodes = collectNodes(compare.result.projection.root);
          const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName === moduleId);
          assert.notStrictEqual(module?.presentation?.bslRoutineAnalysis, 'complete',
            `${scenario.id}: incomplete captured proof must not be presented as a complete paired module`);
          assert.ok(!nodes.some((node) => node.kind === 'bslRoutine'
            && node.presentation?.qualifiedName === moduleId && node.label === 'Added' && node.mergeable),
          `${scenario.id}: source-only Form routines must not receive a paired candidate`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('nested own Form BSL keeps malformed, C&V, and conditional routines blocked beside a healthy Form sibling', async function (this: Mocha.Context) {
    this.timeout(20000);
    await withTempRoot(async (tempRoot) => {
      const existing = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const cases = [
        {
          id: 'change-and-validate',
          sourceModule: `${existing}\n&ИзменениеИКонтроль("Commit")\nProcedure Guarded()\n  Value = 2;\nEndProcedure\n\nProcedure HealthyHandler()\n  Value = 3;\nEndProcedure\n`,
          blockedRoutine: 'Guarded',
          targetFormXml: '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"/></ChildItems></Form>',
          sourceFormXml: '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Events><Event name="OnGuarded">Guarded</Event><Event name="OnHealthy">HealthyHandler</Event></Events></InputField></ChildItems></Form>',
        },
        {
          id: 'conditional',
          sourceModule: `${existing}\n#Если Сервер Тогда\nProcedure ConditionalAdded()\n  Value = 2;\nEndProcedure\n#КонецЕсли\n`,
          blockedRoutine: 'ConditionalAdded',
          targetFormXml: undefined,
          sourceFormXml: undefined,
        },
        {
          id: 'malformed',
          sourceModule: 'Procedure Broken(\n',
          blockedRoutine: undefined,
          targetFormXml: undefined,
          sourceFormXml: undefined,
        },
      ] as const;

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.id);
        const fixture = await writeNestedOwnFormFixture(caseRoot, {
          targetModule: existing,
          sourceModule: scenario.sourceModule,
          ...(scenario.targetFormXml ? { targetFormXml: scenario.targetFormXml } : {}),
          ...(scenario.sourceFormXml ? { sourceFormXml: scenario.sourceFormXml } : {}),
        });
        const healthyForm = await addNestedOwnFormSibling(fixture, 'Healthy');
        const compare = await openCompare(caseRoot, fixture.target, fixture.source, {
          withRuntime: true,
          extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
        });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          const guardedModuleId = `Catalog.Products.Form.${fixture.formName}.FormModule`;
          const guardedModule = nodes.find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName === guardedModuleId);
          const healthyModule = nodes.find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName === healthyForm.moduleId);
          assert.ok(guardedModule, `${scenario.id}: the unsafe nested module remains visible`);
          if (scenario.blockedRoutine) {
            const blocked = guardedModule!.children.find((node) => node.kind === 'bslRoutine' && node.label === scenario.blockedRoutine);
            assert.ok(blocked, `${scenario.id}: the unsafe routine remains visible`);
            assert.strictEqual(blocked!.mergeable, false, `${scenario.id}: the unsafe routine must be blocked`);
            assert.ok(blocked!.mergeState?.state === 'blocked' || blocked!.conflict?.blocking,
              `${scenario.id}: the routine blocker must be visible`);
            if (scenario.id === 'change-and-validate') {
              const guardedEvent = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('Guarded'));
              const healthyEvent = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('HealthyHandler'));
              const healthyHandler = guardedModule!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'HealthyHandler');
              assert.ok(guardedEvent && !guardedEvent.mergeable,
                'an event whose C&V handler lacks a candidate must remain blocked');
              assert.ok(healthyEvent?.mergeable && healthyHandler?.mergeable,
                'an independent healthy event handler remains selectable in the same nested Form');
              const rejectedEventPreview = await compare.result.workspace.createPreviewForNodeIds([guardedEvent!.id]);
              assert.strictEqual(rejectedEventPreview.ok, false,
                'selecting a Form event without a safe C&V handler must not preview');
            }
          } else {
            assert.notStrictEqual(guardedModule!.presentation?.bslRoutineAnalysis, 'complete',
              'a malformed paired module cannot claim complete BSL analysis');
            assert.ok(guardedModule!.children.some((node) => node.kind === 'diagnostic' && !node.mergeable),
              'malformed BSL must surface a visible blocking diagnostic');
          }

          assert.strictEqual(healthyModule?.presentation?.bslRoutineAnalysis, 'complete',
            `${scenario.id}: the independent healthy Form remains fully paired`);
          const healthy = healthyModule!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'HealthyAdded');
          assert.ok(healthy?.mergeable, `${scenario.id}: healthy sibling Form routine remains selectable`);
          const preview = await compare.result.workspace.createPreviewForNodeIds([healthy!.id]);
          assert.strictEqual(preview.ok, true,
            `${scenario.id}: healthy sibling Form routine preview remains independent: ${JSON.stringify(preview.diagnostics)}`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('nested own Form BSL rejects target and source proof drift before preview', async function (this: Mocha.Context) {
    this.timeout(20000);
    await withTempRoot(async (tempRoot) => {
      for (const driftId of [
        'target-form-descriptor', 'source-form-descriptor',
        'target-owner-descriptor', 'source-owner-descriptor',
        'target-base-owner', 'source-base-owner',
        'target-base-form-appears', 'source-base-form-appears',
        'target-config', 'source-config', 'target-base-config', 'source-base-config',
        'target-module', 'source-module',
      ] as const) {
        const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, driftId));
        const compare = await openCompare(path.join(tempRoot, driftId), fixture.target, fixture.source, {
          withRuntime: true,
          extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
        });
        try {
          const moduleId = 'Catalog.Products.Form.Nested.FormModule';
          const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName === moduleId);
          const added = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
          assert.ok(added?.mergeable, `${driftId}: the source-only procedure has a public candidate`);
          const drift = nestedOwnFormDriftCase(fixture, driftId);
          const driftRoot = fixture[drift.root];
          const driftPath = path.join(driftRoot, drift.relativePath);
          if (drift.appears) {
            const descriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"><Properties><Name>${fixture.formName}</Name></Properties></Form></MetaDataObject>`;
            await writeCompareBytes(driftRoot, drift.relativePath, descriptor);
          } else {
            await fs.appendFile(driftPath, driftId.endsWith('module') ? '\n// drift after compare' : '\n<!-- drift after compare -->', 'utf8');
          }
          const targetModuleAfterDrift = await fs.readFile(path.join(fixture.target, fixture.module));
          const rejected = await compare.result.workspace.createPreviewForNodeIds([added!.id]);
          assert.strictEqual(rejected.ok, false, `${driftId}: stale proof must be rejected before preview`);
          const targetModuleAfter = await fs.readFile(path.join(fixture.target, fixture.module));
          assert.deepStrictEqual(targetModuleAfter, targetModuleAfterDrift, `${driftId}: target module remains unwritten`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('nested own Form BSL rejects target and source proof drift after approval', async function (this: Mocha.Context) {
    this.timeout(20000);
    await withTempRoot(async (tempRoot) => {
      for (const driftId of [
        'target-form-descriptor', 'source-form-descriptor',
        'target-owner-descriptor', 'source-owner-descriptor',
        'target-base-owner', 'source-base-owner',
        'target-base-form-appears', 'source-base-form-appears',
        'target-config', 'source-config', 'target-base-config', 'source-base-config',
        'target-module', 'source-module',
      ] as const) {
        const fixture = await writeNestedOwnFormFixture(path.join(tempRoot, driftId));
        const compare = await openCompare(path.join(tempRoot, driftId), fixture.target, fixture.source, {
          withRuntime: true,
          extensionBaseRoots: { left: fixture.targetBase, right: fixture.sourceBase },
        });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName === 'Catalog.Products.Form.Nested.FormModule');
          const added = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
          assert.ok(added?.mergeable, `${driftId}: the source-only procedure has a public candidate`);
          const targetModuleBefore = await fs.readFile(path.join(fixture.target, fixture.module));
          const preview = await createPreview(compare.result, [added!.id]);
          assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
          const drift = nestedOwnFormDriftCase(fixture, driftId);
          const driftRoot = fixture[drift.root];
          const driftPath = path.join(driftRoot, drift.relativePath);
          if (drift.appears) {
            const descriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"><Properties><Name>${fixture.formName}</Name></Properties></Form></MetaDataObject>`;
            await writeCompareBytes(driftRoot, drift.relativePath, descriptor);
          } else {
            await fs.appendFile(driftPath, driftId.endsWith('module') ? '\n// drift after approval' : '\n<!-- drift after approval -->', 'utf8');
          }
          const driftedTargetModule = await fs.readFile(path.join(fixture.target, fixture.module));
          const execution = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(execution.ok, false, `${driftId}: execution must recheck the same captured proof`);
          assert.ok(execution.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
            `${driftId}: witness drift must be reported: ${JSON.stringify(execution.result?.failed)}`);
          assert.deepStrictEqual(await fs.readFile(path.join(fixture.target, fixture.module)),
            driftId === 'target-module' ? driftedTargetModule : targetModuleBefore,
            `${driftId}: rejected execution must not write the target module`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('blocks an added FormEvent handler inside #Если while keeping a healthy sibling selectable', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const formObject: ExtensionCompareObjectFixture = {
        type: 'CommonForm',
        name: 'Ext_EventForm',
        uuid: '99999999-9999-4999-8999-999999999999',
        belonging: 'Own',
      };
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [formObject],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [formObject],
      });
      const formRelativePath = 'CommonForms/Ext_EventForm/Ext/Form.xml';
      const moduleRelativePath = 'CommonForms/Ext_EventForm/Ext/Form/Module.bsl';
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Title>Source</Title></InputField></ChildItems></Form>';
      const sourceForm = [
        '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20">',
        '<Attributes/><Commands/><Parameters/><ChildItems>',
        '<InputField name="Field" id="1"><Title>Source</Title><Events>',
        '<Event name="OnGuarded">GuardedHandler</Event>',
        '<Event name="OnHealthy">HealthyHandler</Event>',
        '</Events></InputField>',
        '</ChildItems>',
        '</Form>',
      ].join('');
      const targetModule = [
        'Procedure ExistingHandler()',
        '  Value = 1;',
        'EndProcedure',
      ].join('\n');
      const sourceModule = [
        'Procedure ExistingHandler()',
        '  Value = 1;',
        'EndProcedure',
        '',
        '#Если Сервер Тогда',
        'Procedure GuardedHandler()',
        '  Value = 2;',
        'EndProcedure',
        '#КонецЕсли',
        '',
        'Procedure HealthyHandler()',
        '  Value = 3;',
        'EndProcedure',
      ].join('\n');
      await writeCompareBytes(target, formRelativePath, targetForm);
      await writeCompareBytes(source, formRelativePath, sourceForm);
      await writeCompareBytes(target, moduleRelativePath, targetModule);
      await writeCompareBytes(source, moduleRelativePath, sourceModule);
      const sourceFormBefore = await fs.readFile(path.join(source, formRelativePath));
      const sourceModuleBefore = await fs.readFile(path.join(source, moduleRelativePath));

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const guarded = nodes.find((node) => node.kind === 'bslRoutine' && node.label.includes('GuardedHandler'));
        const healthy = nodes.find((node) => node.kind === 'bslRoutine' && node.label.includes('HealthyHandler'));
        const guardedEvent = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('GuardedHandler'));
        const healthyEvent = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('HealthyHandler'));
        assert.ok(guarded, 'the guarded source handler should remain visible with its blocking reason');
        assert.strictEqual(guarded!.mergeable, false);
        assert.strictEqual(guarded!.mergeState?.state, 'blocked');
        assert.match(guarded!.conflict?.message ?? '', /условн/i);
        assert.ok(healthy && healthy.mergeable, 'the unguarded handler should remain selectable');
        assert.ok(guardedEvent, 'the incoming FormEvent pointer should remain visible');
        assert.strictEqual(guardedEvent!.mergeable, false);
        assert.ok(healthyEvent && healthyEvent.mergeable, 'the healthy FormEvent pointer should have a linked candidate');

        const guardedPreview = await compare.result.workspace.createPreviewForNodeIds([guardedEvent!.id]);
        assert.strictEqual(guardedPreview.ok, false, 'an event reference without a safe handler must not preview');
        const healthyPreview = await compare.result.workspace.createPreviewForNodeIds([healthy!.id, healthyEvent!.id]);
        assert.strictEqual(healthyPreview.ok, true, JSON.stringify(healthyPreview));
        if (!healthyPreview.ok) { return; }
        const approval = compare.result.workspace.approvePreview(healthyPreview.preview.previewId);
        assert.strictEqual(approval.ok, true, JSON.stringify(approval));
        const execution = await compare.result.workspace.executeApprovedPreview(healthyPreview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(execution.ok, true, JSON.stringify(execution));

        const mergedModule = await readUtf8(target, moduleRelativePath);
        const mergedForm = await readUtf8(target, formRelativePath);
        assert.match(mergedModule, /Procedure ExistingHandler\(\)/u);
        assert.match(mergedModule, /Procedure HealthyHandler\(\)/u);
        assert.doesNotMatch(mergedModule, /Procedure GuardedHandler\(\)/u);
        assert.match(mergedForm, /<Event name="OnHealthy"[^>]*>HealthyHandler<\/Event>/u);
        assert.doesNotMatch(mergedForm, /GuardedHandler/u);
        assert.deepStrictEqual(await fs.readFile(path.join(source, formRelativePath)), sourceFormBefore);
        assert.deepStrictEqual(await fs.readFile(path.join(source, moduleRelativePath)), sourceModuleBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('deeply analyses a paired own CommonForm module and exposes complete routine projection', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const formObject: ExtensionCompareObjectFixture = {
        type: 'CommonForm', name: 'Ext_PairedForm',
        uuid: '99999999-9999-4999-8999-999999999999', belonging: 'Own',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [formObject] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [formObject] });
      const formPath = 'CommonForms/Ext_PairedForm/Ext/Form.xml';
      const modulePath = 'CommonForms/Ext_PairedForm/Ext/Form/Module.bsl';
      const formXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      await writeCompareBytes(target, formPath, formXml);
      await writeCompareBytes(source, formPath, formXml);
      await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
      await writeCompareBytes(source, modulePath, 'Procedure Existing()\nEndProcedure\n\nProcedure Added()\nEndProcedure\n');

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const module = nodes.find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName?.includes('Ext_PairedForm'));
        assert.ok(module, 'paired CommonForm module must be visible');
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        assert.strictEqual(module!.status, 'changed');
        const added = module!.children.find((node) => node.kind === 'bslRoutine' && node.label.includes('Added'));
        assert.ok(added?.mergeable, 'the independent paired CommonForm routine must be selectable');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('executes CommonForm XML, logical, event and standalone selections as one preserved module write', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const formObject: ExtensionCompareObjectFixture = {
        type: 'CommonForm', name: 'Ext_PairedWrite', uuid: '99999999-9999-4999-8999-999999999999', belonging: 'Own',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [formObject] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [formObject] });
      const formPath = 'CommonForms/Ext_PairedWrite/Ext/Form.xml';
      const modulePath = 'CommonForms/Ext_PairedWrite/Ext/Form/Module.bsl';
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="TargetOnly" id="1"/></ChildItems></Form>';
      const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="TargetOnly" id="1"><Events><Event name="OnOpen">HealthyHandler</Event></Events></InputField></ChildItems></Form>';
      const targetText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n', 'EndProcedure\r\n',
        'Procedure TargetOnly()\r\n', '  Keep = 1;\r\n', 'EndProcedure\r\n',
      ].join('');
      const sourceText = [
        'Procedure Existing()\r\n', '  If A Then\r\n', '    A = 1;\r\n', '  EndIf;\r\n',
        '  Try\r\n', '    Incoming = 2;\r\n', '  Except\r\n', '    Incoming = 0;\r\n', '  EndTry;\r\n', 'EndProcedure\r\n',
        'Procedure SourceOnly()\r\n', '  Added = 1;\r\n', 'EndProcedure\r\n',
        'Procedure HealthyHandler()\r\n', '  Message("ok");\r\n', 'EndProcedure\r\n',
      ].join('');
      await writeCompareBytes(target, formPath, targetForm);
      await writeCompareBytes(source, formPath, sourceForm);
      await writeCompareBytes(target, modulePath, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(targetText)]));
      await writeCompareBytes(source, modulePath, sourceText);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const module = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName?.includes('Ext_PairedWrite'));
        assert.ok(module);
        const names = ['Existing', 'SourceOnly', 'HealthyHandler'];
        const selections = names.map((name) => {
          const node = module!.children.find((item) => item.kind === 'bslRoutine' && item.label === name);
          assert.ok(node?.mergeable, `${name} should be selectable: ${JSON.stringify(node)}`);
          return node!.id;
        });
        assert.ok(module!.children.some((item) => item.label === 'Existing'), 'equal/changed routine must remain grouped under the module');
        assert.ok(module!.children.some((item) => item.label === 'TargetOnly' && item.status === 'leftOnly'),
          'target-only routine must remain grouped and visible');
        const sourceFormBefore = await fs.readFile(path.join(source, formPath));
        const event = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('HealthyHandler'));
        assert.ok(event?.mergeable);
        const xml = nodes.find((node) => node.mergeable && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/CommonForms/Ext_PairedWrite/Ext/Form.xml'));
        assert.ok(xml, 'Form.xml must remain a separate selectable candidate');
        const preview = await createPreview(compare.result, [...selections, event!.id]);
        const moduleWrites = preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form/Module.bsl'));
        const xmlWrites = preview.items.filter((item) => item.previewPath?.replace(/\\/gu, '/').endsWith('/Form.xml'));
        assert.strictEqual(moduleWrites.length, 1, 'all selected BSL edits must compose into one physical module write');
        assert.strictEqual(xmlWrites.length, 1, 'event selection must produce one separate Form.xml write');
        await execute(compare.result, preview.previewId);
        const mergedBytes = await fs.readFile(path.join(target, modulePath));
        assert.deepStrictEqual(mergedBytes.subarray(0, 3), Buffer.from([0xEF, 0xBB, 0xBF]), 'the complete target BOM must survive');
        const mergedText = mergedBytes.subarray(3).toString('utf8');
        assert.doesNotMatch(mergedText, /(^|[^\r])\n/u, 'the composed module must not introduce lone LF bytes');
        assert.match(mergedText, /Procedure TargetOnly\(\)\r\n  Keep = 1;\r\nEndProcedure\r\n/u,
          'the complete target-only procedure, including its CRLF boundaries, must survive');
        assert.match(mergedText, /Procedure SourceOnly\(\)/u);
        assert.match(mergedText, /Incoming = 2;/u);
        assert.match(await readUtf8(target, formPath), /HealthyHandler/u);
        assert.deepStrictEqual(await fs.readFile(path.join(source, modulePath)), Buffer.from(sourceText));
        assert.deepStrictEqual(await fs.readFile(path.join(source, formPath)), sourceFormBefore);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('rejects paired CommonForm routine preview after target, source, owner or Form.xml drift', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const drift of ['target-module', 'source-module', 'owner-descriptor', 'form-xml'] as const) {
        const caseRoot = path.join(tempRoot, drift);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const owner: ExtensionCompareObjectFixture = {
          type: 'CommonForm', name: 'Ext_DriftForm', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', belonging: 'Own',
        };
        const formPath = 'CommonForms/Ext_DriftForm/Ext/Form.xml';
        const modulePath = 'CommonForms/Ext_DriftForm/Ext/Form/Module.bsl';
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        const form = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
        await writeCompareBytes(target, formPath, form);
        await writeCompareBytes(source, formPath, form);
        await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
        await writeCompareBytes(source, modulePath, 'Procedure Existing()\nEndProcedure\n\nProcedure Added()\nEndProcedure\n');
        const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName?.includes('Ext_DriftForm'));
          const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
          assert.ok(routine?.mergeable, `${drift}: candidate must be selectable before drift`);
          if (drift === 'target-module') {
            await writeCompareBytes(target, modulePath, 'Procedure Existing()\nChanged = 1;\nEndProcedure\n');
          } else if (drift === 'source-module') {
            await fs.appendFile(path.join(source, modulePath), '\n// changed after compare\n', 'utf8');
          } else if (drift === 'owner-descriptor') {
            await fs.appendFile(path.join(target, 'CommonForms/Ext_DriftForm.xml'), '\n<!-- changed after compare -->', 'utf8');
          } else {
            await fs.appendFile(path.join(target, formPath), '\n<!-- changed after compare -->', 'utf8');
          }
          const preview = await compare.result.workspace.createPreviewForNodeIds([routine!.id]);
          assert.strictEqual(preview.ok, false, `${drift}: raw witness drift must reject preview`);
          assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.blocking));
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('rejects approved CommonForm routine execution after every paired witness drifts', async function (this: Mocha.Context) {
    this.timeout(120000);
    await withTempRoot(async (tempRoot) => {
      const drifts = ['target-module', 'source-module', 'target-owner', 'source-owner', 'target-form', 'source-form'] as const;
      for (const drift of drifts) {
        const caseRoot = path.join(tempRoot, drift);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const owner: ExtensionCompareObjectFixture = {
          type: 'CommonForm', name: 'Ext_ApprovedDrift', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', belonging: 'Own',
        };
        const formPath = 'CommonForms/Ext_ApprovedDrift/Ext/Form.xml';
        const modulePath = 'CommonForms/Ext_ApprovedDrift/Ext/Form/Module.bsl';
        const form = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeCompareBytes(target, formPath, form);
        await writeCompareBytes(source, formPath, form);
        await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
        await writeCompareBytes(source, modulePath, 'Procedure Existing()\nEndProcedure\n\nProcedure Added()\nEndProcedure\n');
        const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
            && node.presentation?.qualifiedName?.includes('Ext_ApprovedDrift'));
          const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Added');
          assert.ok(routine?.mergeable, `${drift}: candidate must be selectable before approval`);
          const preview = await createPreview(compare.result, [routine!.id]);
          const approved = compare.result.workspace.approvePreview(preview.previewId);
          assert.strictEqual(approved.ok, true, `${drift}: preview must approve before induced drift`);
          const targetModuleBefore = await fs.readFile(path.join(target, modulePath));
          const targetFormBefore = await fs.readFile(path.join(target, formPath));
          const mutate = async (root: string, relative: string, suffix: string): Promise<void> => {
            await fs.appendFile(path.join(root, relative), suffix, 'utf8');
          };
          if (drift === 'target-module') { await mutate(target, modulePath, '// target drift\n'); }
          else if (drift === 'source-module') { await mutate(source, modulePath, '// source drift\n'); }
          else if (drift === 'target-owner') { await mutate(target, 'CommonForms/Ext_ApprovedDrift.xml', '<!-- target owner drift -->'); }
          else if (drift === 'source-owner') { await mutate(source, 'CommonForms/Ext_ApprovedDrift.xml', '<!-- source owner drift -->'); }
          else if (drift === 'target-form') { await mutate(target, formPath, '<!-- target form drift -->'); }
          else { await mutate(source, formPath, '<!-- source form drift -->'); }
          const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(executed.ok, false, `${drift}: stale approved preview must be rejected`);
          assert.deepStrictEqual(await fs.readFile(path.join(target, modulePath)),
            drift === 'target-module' ? Buffer.concat([targetModuleBefore, Buffer.from('// target drift\n')]) : targetModuleBefore,
            `${drift}: rejected execution must not overwrite target module bytes`);
          assert.deepStrictEqual(await fs.readFile(path.join(target, formPath)),
            drift === 'target-form' ? Buffer.concat([targetFormBefore, Buffer.from('<!-- target form drift -->')]) : targetFormBefore,
            `${drift}: rejected execution must not write Form.xml collateral`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('keeps equal paired own CommonForm modules deeply compared under their module node', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonForm', name: 'Ext_EqualForm', uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', belonging: 'Own',
      };
      const formPath = 'CommonForms/Ext_EqualForm/Ext/Form.xml';
      const modulePath = 'CommonForms/Ext_EqualForm/Ext/Form/Module.bsl';
      const form = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      const moduleText = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('Procedure Existing()\r\nEndProcedure\r\n')]);
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeCompareBytes(target, formPath, form); await writeCompareBytes(source, formPath, form);
      await writeCompareBytes(target, modulePath, moduleText); await writeCompareBytes(source, modulePath, moduleText);
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) => node.kind === 'bslModule'
          && node.presentation?.qualifiedName?.includes('Ext_EqualForm'));
        assert.ok(module, 'equal paired CommonForm module remains visible');
        assert.strictEqual(module!.status, 'equal');
        assert.strictEqual(module!.presentation?.bslRoutineAnalysis, 'complete');
        const routine = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(routine, 'routine is nested below the module, not projected at object root');
        assert.strictEqual(collectNodes(compare.result.projection.root).filter((node) => node.kind === 'bslRoutine' && node.label === 'Existing').length, 1);
        assert.strictEqual(module!.children.includes(routine!), true);
      } finally { await compare.dispose(); }
    });
  });

  test('does not admit unsupported CommonForm pairings as complete routine candidates', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { name: 'own-uuid-mismatch', target: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModule, belonging: 'Own' }, source: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModuleLocal, belonging: 'Own' } },
        { name: 'adopted-adopted', target: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModuleLocal, belonging: 'Adopted', anchorUuid: UUID.commonModule }, source: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.commonModule } },
        { name: 'mixed-ownership', target: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModule, belonging: 'Own' }, source: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModuleLocal, belonging: 'Adopted', anchorUuid: UUID.commonModule } },
        { name: 'source-module-missing', target: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModule, belonging: 'Own' }, source: { type: 'CommonForm', name: 'Ext_Invalid', uuid: UUID.commonModule, belonging: 'Own' }, sourceModule: false },
        { name: 'nested-form-under-own-catalog', target: { type: 'Catalog', name: 'Products', uuid: UUID.catalog, belonging: 'Own', childObjectsXml: '<Form>Nested</Form>' }, source: { type: 'Catalog', name: 'Products', uuid: UUID.catalog, belonging: 'Own', childObjectsXml: '<Form>Nested</Form>' }, nested: true },
      ] as const;
      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.name);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [item.target as ExtensionCompareObjectFixture] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [item.source as ExtensionCompareObjectFixture] });
        const nested = 'nested' in item && item.nested === true;
        const modulePath = nested ? 'Catalogs/Products/Forms/Nested/Ext/Form/Module.bsl' : 'CommonForms/Ext_Invalid/Ext/Form/Module.bsl';
        const formPath = nested ? 'Catalogs/Products/Forms/Nested/Ext/Form.xml' : 'CommonForms/Ext_Invalid/Ext/Form.xml';
        if (!nested) {
          const form = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
          await writeCompareBytes(target, formPath, form); await writeCompareBytes(source, formPath, form);
        } else {
          const nestedDescriptor = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="99999999-9999-4999-8999-999999999999"><Properties><Name>Nested</Name></Properties></Form></MetaDataObject>';
          await writeCompareBytes(target, 'Catalogs/Products/Forms/Nested.xml', nestedDescriptor); await writeCompareBytes(source, 'Catalogs/Products/Forms/Nested.xml', nestedDescriptor);
          await writeCompareBytes(target, formPath, '<Form version="2.20"><ChildItems/></Form>'); await writeCompareBytes(source, formPath, '<Form version="2.20"><ChildItems/></Form>');
        }
        await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
        if (!('sourceModule' in item) || item.sourceModule !== false) await writeCompareBytes(source, modulePath, 'Procedure Existing()\nEndProcedure\n\nProcedure Added()\nEndProcedure\n');
        const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          assert.ok(!nodes.some((node) => node.kind === 'bslModule' && node.presentation?.bslRoutineAnalysis === 'complete'), `${item.name}: invalid pair must not be complete`);
          assert.ok(!nodes.some((node) => node.kind === 'bslRoutine' && node.label === 'Added'), `${item.name}: invalid pair must not expose standalone Added`);
        } finally { await compare.dispose(); }
      }
    });
  });

  test('keeps malformed paired BSL and non-routine module differences visibly blocked while healthy routes remain selectable', async () => {
    await withTempRoot(async (tempRoot) => {
      const scenarios = [
        { name: 'malformed-with-healthy-form', firstSource: 'Procedure Broken(\n', second: true },
        { name: 'non-routine-difference', firstSource: '// source header\nProcedure Existing()\nEndProcedure\n\nProcedure SourceOnly()\nEndProcedure\n', second: false },
      ] as const;
      for (const scenario of scenarios) {
        const caseRoot = path.join(tempRoot, scenario.name);
        const target = path.join(caseRoot, 'target-cfe'); const source = path.join(caseRoot, 'source-cfe');
        const first: ExtensionCompareObjectFixture = { type: 'CommonForm', name: 'Ext_First', uuid: UUID.commonModule, belonging: 'Own' };
        const second: ExtensionCompareObjectFixture = { type: 'CommonForm', name: 'Ext_Second', uuid: UUID.commonModuleLocal, belonging: 'Own' };
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: scenario.second ? [first, second] : [first] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: scenario.second ? [first, second] : [first] });
        for (const name of scenario.second ? ['First', 'Second'] : ['First']) {
          const formPath = `CommonForms/Ext_${name}/Ext/Form.xml`; const modulePath = `CommonForms/Ext_${name}/Ext/Form/Module.bsl`;
          const form = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
          await writeCompareBytes(target, formPath, form); await writeCompareBytes(source, formPath, form);
          await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
          await writeCompareBytes(source, modulePath, name === 'First' ? scenario.firstSource : 'Procedure Existing()\nEndProcedure\n\nProcedure Healthy()\nEndProcedure\n');
        }
        const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
        try {
          const nodes = collectNodes(compare.result.projection.root);
          const firstModule = nodes.find((node) => node.kind === 'bslModule' && node.presentation?.qualifiedName?.includes('Ext_First'));
          assert.ok(firstModule, `${scenario.name}: first module remains visible`);
          assert.notStrictEqual(firstModule!.mergeable, true, `${scenario.name}: unsafe module is not mergeable`);
          assert.ok(firstModule!.conflict || firstModule!.mergeState?.state === 'blocked' || firstModule!.mergeState?.reason
            || firstModule!.children.some((node) => node.kind === 'diagnostic'),
            `${scenario.name}: unsafe module has a visible blocking diagnostic`);
          if (scenario.name === 'non-routine-difference') {
            assert.ok(firstModule!.children.some((node) => node.kind === 'diagnostic'),
              'non-routine module changes must have a visible manual diagnostic row');
          }
          if (scenario.second) {
            const healthy = nodes.find((node) => node.kind === 'bslRoutine' && node.label === 'Healthy');
            assert.ok(healthy?.mergeable, `${scenario.name}: healthy sibling routine remains selectable`);
          } else {
            const ordinary = nodes.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceOnly');
            assert.ok(ordinary?.mergeable, `${scenario.name}: ordinary SourceOnly routine remains selectable`);
          }
        } finally { await compare.dispose(); }
      }
    });
  });

  test('does not bypass ChangeAndValidate blocking when an own CommonForm target module is missing', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonForm', name: 'Ext_MissingTargetModule', uuid: UUID.commonModule, belonging: 'Own',
      };
      const formPath = 'CommonForms/Ext_MissingTargetModule/Ext/Form.xml';
      const modulePath = 'CommonForms/Ext_MissingTargetModule/Ext/Form/Module.bsl';
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Events><Event name="OnGuarded">Guarded</Event><Event name="OnHealthy">Healthy</Event></Events></InputField></ChildItems></Form>';
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeCompareBytes(target, formPath, targetForm); await writeCompareBytes(source, formPath, sourceForm);
      await writeCompareBytes(source, modulePath, '&ИзменениеИКонтроль("Commit")\nProcedure Guarded()\nEndProcedure\n\nProcedure Healthy()\nEndProcedure\n');
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const guarded = nodes.find((node) => node.kind === 'bslRoutine' && node.label.endsWith(': Guarded'));
        const healthy = nodes.find((node) => node.kind === 'bslRoutine' && node.label.endsWith(': Healthy'));
        assert.ok(guarded, 'the guarded handler remains visible');
        assert.strictEqual(guarded!.mergeable, false, 'ChangeAndValidate handler stays blocked without target BSL proof');
        assert.match(`${guarded!.conflict?.message ?? ''} ${guarded!.mergeState?.reason ?? ''}`, /доказательств|контрол/u);
        assert.ok(healthy?.mergeable, 'the healthy sibling remains independently selectable');
      } finally { await compare.dispose(); }
    });
  });

  test('keeps CommonForm ChangeAndValidate event handlers blocked without fallback insertion', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonForm', name: 'Ext_CvForm', uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', belonging: 'Own',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      const formPath = 'CommonForms/Ext_CvForm/Ext/Form.xml';
      const modulePath = 'CommonForms/Ext_CvForm/Ext/Form/Module.bsl';
      const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
      const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Title>Source</Title><Events><Event name="OnGuarded">Guarded</Event><Event name="OnHealthy">Healthy</Event></Events></InputField></ChildItems></Form>';
      await writeCompareBytes(target, formPath, targetForm);
      await writeCompareBytes(source, formPath, sourceForm);
      await writeCompareBytes(target, modulePath, 'Procedure Existing()\nEndProcedure\n');
      await writeCompareBytes(source, modulePath, '&ИзменениеИКонтроль("Commit")\nProcedure Guarded()\nEndProcedure\n\nProcedure Healthy()\nEndProcedure\n');
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodes = collectNodes(compare.result.projection.root);
        const guarded = nodes.find((node) => node.kind === 'bslRoutine' && node.label === 'Guarded');
        const guardedEvent = nodes.find((node) => node.label.startsWith('Событие:') && node.rightValue?.includes('Guarded'));
        const healthy = nodes.find((node) => node.kind === 'bslRoutine' && node.label === 'Healthy');
        assert.ok(guarded && !guarded.mergeable, 'C&V routine must be visible but blocked');
        assert.ok(!guardedEvent || !guardedEvent.mergeable,
          `C&V event must not fall back to an unguarded candidate: ${JSON.stringify(guardedEvent)}`);
        assert.ok(healthy?.mergeable, 'healthy sibling remains independently selectable');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CFE keeps own Form packages read-only when nested descriptor ChildObjects has unsafe UUIDs', async () => {
    await withTempRoot(async (tempRoot) => {
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const childUuid = '88888888-8888-4888-8888-888888888888';
      const cases = [
        {
          id: 'colliding child UUID',
          childObjects: `<Attribute uuid="${childUuid}"><Properties><Name>Nested</Name></Properties></Attribute>`,
        },
        {
          id: 'invalid child UUID',
          childObjects: '<Attribute uuid="invalid-uuid"><Properties><Name>Nested</Name></Properties></Attribute>',
        },
        {
          id: 'duplicate child UUID',
          childObjects: `<Attribute uuid="${childUuid}"><Properties><Name>First</Name></Properties></Attribute><Attribute uuid="${childUuid}"><Properties><Name>Second</Name></Properties></Attribute>`,
        },
      ];

      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.id.replace(/\s/gu, '-'));
        const paths = {
          target: path.join(caseRoot, 'target-cfe'),
          source: path.join(caseRoot, 'source-cfe'),
          targetBase: path.join(caseRoot, 'target-base-cf'),
          sourceBase: path.join(caseRoot, 'source-base-cf'),
        };
        const baseObject: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid: UUID.catalog,
        };
        const targetObject: ExtensionCompareObjectFixture = {
          ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        const sourceObject: ExtensionCompareObjectFixture = {
          ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
          childObjectsXml: '<Form>Added</Form>',
        };
        const otherOwner: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Other', uuid: childUuid,
        };
        await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
        await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
        await writeAdoptedProjectionConfiguration(paths.target, { purpose: 'Customization', objects: [mdClassesFixture(targetObject), mdClassesFixture(otherOwner)] });
        await writeAdoptedProjectionConfiguration(paths.source, { purpose: 'Customization', objects: [mdClassesFixture(sourceObject)] });
        const sourceFormDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Added</Name></Properties><ChildObjects>${item.childObjects}</ChildObjects></Form></MetaDataObject>`;
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added.xml', sourceFormDescriptor);
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added/Ext/Form.xml', '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>source own form</WindowTitle></Form>');

        const targetBefore = await fs.readFile(path.join(paths.target, 'Catalogs/Products.xml'));
        const compare = await openCompare(tempRoot, paths.target, paths.source, {
          withRuntime: true,
          extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
        });
        try {
          const owner = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
          const addedRegistration = owner && collectNodes(owner).find((node) =>
            node.kind === 'xmlElement' && node.label === 'Форма: Added' && node.status === 'rightOnly');
          assert.ok(addedRegistration, `${item.id}: own Form remains visible for review`);
          assert.strictEqual(addedRegistration?.mergeable, false,
            `${item.id}: an unproven nested metadata UUID cannot authorize the Form package`);
          assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products.xml')), targetBefore);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('CFE→CFE own Form UUID proof rejects target collisions before and after approval', async () => {
    await withTempRoot(async (tempRoot) => {
      const formUuid = '99999999-9999-4999-8999-999999999999';
      const otherUuid = '77777777-7777-4777-8777-777777777777';
      for (const phase of ['before-compare', 'after-approval'] as const) {
        const caseRoot = path.join(tempRoot, phase);
        const paths = {
          target: path.join(caseRoot, 'target-cfe'),
          source: path.join(caseRoot, 'source-cfe'),
          targetBase: path.join(caseRoot, 'target-base-cf'),
          sourceBase: path.join(caseRoot, 'source-base-cf'),
        };
        const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
        const targetObject: ExtensionCompareObjectFixture = {
          ...baseObject, uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        const sourceObject: ExtensionCompareObjectFixture = {
          ...baseObject, uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.catalog,
          childObjectsXml: '<Form>Added</Form>',
        };
        const otherOwner: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Other', uuid: phase === 'before-compare' ? formUuid : otherUuid, belonging: 'Own',
        };
        const sourceOtherOwner: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Other', uuid: otherUuid, belonging: 'Own',
        };
        await writeAdoptedProjectionConfiguration(paths.targetBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await writeAdoptedProjectionConfiguration(paths.sourceBase, { name: 'Shared configuration', objects: [mdClassesFixture(baseObject)] });
        await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
        await fs.copyFile(path.join(paths.targetBase, 'Catalogs/Products.xml'), path.join(paths.sourceBase, 'Catalogs/Products.xml'));
        await writeAdoptedProjectionConfiguration(paths.target, {
          purpose: 'Customization', objects: [mdClassesFixture(targetObject), mdClassesFixture(otherOwner)],
        });
        await writeAdoptedProjectionConfiguration(paths.source, {
          purpose: 'Customization', objects: [mdClassesFixture(sourceObject), mdClassesFixture(sourceOtherOwner)],
        });
        await fs.copyFile(path.join(paths.target, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
        const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${formUuid}"><Properties><Name>Added</Name></Properties></Form></MetaDataObject>`;
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added.xml', formDescriptor);
        await writeCompareBytes(paths.source, 'Catalogs/Products/Forms/Added/Ext/Form.xml', '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><WindowTitle>source own form</WindowTitle></Form>');

        const targetOwnerBefore = await fs.readFile(path.join(paths.target, 'Catalogs/Products.xml'));
        const targetFormDescriptorPath = path.join(paths.target, 'Catalogs/Products/Forms/Added.xml');
        const compare = await openCompare(tempRoot, paths.target, paths.source, {
          withRuntime: true,
          extensionBaseRoots: { left: paths.targetBase, right: paths.sourceBase },
        });
        try {
          const owner = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Products');
          const registration = owner && collectNodes(owner).find((node) => node.kind === 'xmlElement'
            && node.label === 'Форма: Added' && node.status === 'rightOnly');
          assert.ok(registration, `${phase}: source own Form registration remains visible`);
          assert.strictEqual(registration?.mergeable, phase === 'after-approval',
            `${phase}: only an absent target UUID may authorize the package`);
          if (phase === 'before-compare' || !registration) {
            assert.strictEqual(await pathExists(targetFormDescriptorPath), false);
            assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products.xml')), targetOwnerBefore);
            continue;
          }

          const preview = await createPreview(compare.result, [registration.id]);
          assert.strictEqual(compare.result.workspace.approvePreview(preview.previewId).ok, true);
          const driftedOther = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="${formUuid}"><Properties><Name>Other</Name><ObjectBelonging>Own</ObjectBelonging></Properties></Catalog></MetaDataObject>`;
          await writeCompareBytes(paths.target, 'Catalogs/Other.xml', driftedOther);
          const driftedOtherBytes = await fs.readFile(path.join(paths.target, 'Catalogs/Other.xml'));
          const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(executed.ok, false, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));
          assert.ok(executed.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'),
            JSON.stringify(executed.result?.failed));
          assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Products.xml')), targetOwnerBefore,
            'a newly introduced target UUID collision must not partially write the owner descriptor');
          assert.deepStrictEqual(await fs.readFile(path.join(paths.target, 'Catalogs/Other.xml')), driftedOtherBytes,
            'the intervening target owner remains untouched by the failed write');
          assert.strictEqual(await pathExists(targetFormDescriptorPath), false,
            'the package descriptor remains absent after the transaction is rejected');
          assert.strictEqual(await pathExists(path.join(paths.target, 'Catalogs/Products/Forms/Added/Ext/Form.xml')), false,
            'the package body remains absent after the transaction is rejected');
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('CFE→CFE own replacement preserves the object UUID without requiring a base relation', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const own: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Ext_Orders',
        uuid: UUID.catalog,
        propertiesXml: '<Comment>target version</Comment>',
      };
      const attributes = (name: string, uuid: string): string =>
        `<Attribute uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Attribute>`;
      const targetObject: ExtensionCompareObjectFixture = {
        ...own,
        childObjectsXml: attributes('Rekv1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      };
      const incomingObject: ExtensionCompareObjectFixture = {
        ...own,
        propertiesXml: '<Comment>source version</Comment>',
        childObjectsXml: attributes('Rekv2', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      };
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [targetObject],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [incomingObject],
      });
      const sidecar = Buffer.from([0x4f, 0x77, 0x6e, 0x00, 0xff]);
      await writeCompareBytes(source, 'Catalogs/Ext_Orders/Ext/opaque.bin', sidecar);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const canonicalNode = collectNodes(compare.result.workspace.payload.root).find((node) => node.id === nodeId);
        assert.strictEqual(canonicalNode?.replacement, true, 'paired CFE full-copy row must require explicit replacement intent');
        assert.strictEqual(canonicalNode?.destructive, true, 'the canonical full-copy row must remain destructive');
        const executableIds = compare.result.workspace.listMergeableNodeIds();
        const dto = toWebviewPayload(compare.result.workspace.payload, executableIds, 'CFE compare');
        assert.deepStrictEqual(dto.replacementNodeIds, [nodeId]);

        const deletionIds = new Set(dto.deletionNodeIds ?? []);
        const semanticIds = executableIds.filter((id) => id !== nodeId && !deletionIds.has(id));
        assert.ok(semanticIds.length > 0, 'granular semantic candidates should remain available beside the whole-object replacement');
        const canonicalNodes = collectNodes(compare.result.workspace.payload.root);
        assert.ok(semanticIds.some((id) => canonicalNodes.find((node) => node.id === id)?.label.includes('Rekv2')),
          'the incoming Rekv2 candidate must remain available for a granular union');
        const semanticPreview = await compare.result.workspace.createPreviewForNodeIds(semanticIds);
        assert.strictEqual(semanticPreview.ok, true, semanticPreview.ok ? '' : JSON.stringify(semanticPreview.diagnostics));

        const preview = await createPreview(compare.result, [nodeId]);
        assert.ok(preview.items.some((item) => item.nodeId === nodeId && item.previewEffect === 'replace' && item.destructive),
          'replacing the paired descriptor must be marked destructive even without orphan sidecars');
        compare.result.workspace.approvePreview(preview.previewId);
        const withoutConfirmation = await compare.result.workspace.executeApprovedPreview(preview.previewId);
        assert.strictEqual(withoutConfirmation.ok, false);
        if (!withoutConfirmation.ok) {
          assert.strictEqual(withoutConfirmation.diagnostics[0]?.code, 'CONFIG_COMPARE_DESTRUCTIVE_CONFIRMATION_REQUIRED');
        }
        assert.match(await readUtf8(target, 'Catalogs/Ext_Orders.xml'), /<Comment>target version<\/Comment>/u,
          'missing destructive confirmation must leave the existing CFE descriptor untouched');
        const confirmed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(confirmed.ok, true);
        const xml = await readUtf8(target, 'Catalogs/Ext_Orders.xml');
        assert.match(xml, new RegExp(`<Catalog uuid="${UUID.catalog}"`, 'u'));
        assert.match(xml, /<Comment>source version<\/Comment>/u);
        assert.match(xml, /<Name>Rekv2<\/Name>/u);
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Ext_Orders/Ext/opaque.bin')), sidecar);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE granular selection keeps target Rekv1 while adding incoming Rekv2 without selecting whole-object replacement', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const attribute = (name: string, uuid: string): string =>
        `<Attribute uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Attribute>`;
      const targetObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Item', uuid: UUID.catalog,
        childObjectsXml: attribute('Rekv1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        ...targetObject,
        childObjectsXml: attribute('Rekv2', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [targetObject] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [sourceObject] });

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const canonicalNodes = collectNodes(compare.result.workspace.payload.root);
        const replacement = canonicalNodes.find((node) => node.kind === 'extensionMetadataObject' && node.mergeable);
        assert.ok(replacement);
        assert.strictEqual(replacement!.replacement, true);
        const executableIds = compare.result.workspace.listMergeableNodeIds();
        const dto = toWebviewPayload(compare.result.workspace.payload, executableIds, 'CFE compare');
        const deletions = new Set(dto.deletionNodeIds ?? []);
        const replacementIds = new Set(dto.replacementNodeIds ?? []);
        const healthySemanticIds = executableIds.filter((id) => id !== replacement!.id
          && !deletions.has(id) && !replacementIds.has(id));
        const incomingAttribute = canonicalNodes.find((node) => node.mergeable && node.label.includes('Rekv2'));
        assert.ok(incomingAttribute, `incoming Rekv2 must be a healthy granular candidate: ${JSON.stringify(canonicalNodes.map((node) => ({ id: node.id, label: node.label, kind: node.kind, mergeable: node.mergeable })))}`);
        assert.ok(healthySemanticIds.includes(incomingAttribute!.id));
        assert.ok(!healthySemanticIds.includes(replacement!.id), 'global healthy selection must exclude the paired whole-object replacement');

        const preview = await compare.result.workspace.createPreviewForNodeIds(healthySemanticIds);
        assert.strictEqual(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.diagnostics));
        const approved = compare.result.workspace.approvePreview(preview.preview.previewId);
        assert.strictEqual(approved.ok, true);
        const executed = await compare.result.workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(executed.ok, true, JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed }));

        const output = metadataChildSnapshot(await readUtf8(target, 'Catalogs/Ext_Item.xml'), 'Catalog');
        assert.deepStrictEqual(output.children.map((child) => child.name).sort(), ['Rekv1', 'Rekv2']);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('applies one selected form from multiple own and adopted CFE forms without replacing sibling files', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        {
          id: 'own',
          type: 'Catalog' as const,
          name: 'Ext_Orders',
          localUuid: UUID.catalog,
          anchorUuid: undefined,
          base: undefined,
          relativeFolder: 'Catalogs/Ext_Orders',
        },
        {
          id: 'adopted',
          type: 'CommonModule' as const,
          name: 'Shared',
          localUuid: UUID.commonModuleLocal,
          anchorUuid: UUID.commonModule,
          base: path.join(tempRoot, 'base-cf'),
          relativeFolder: 'CommonModules/Shared',
        },
      ];

      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.id);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const formPath = (form: string): string => `${item.relativeFolder}/Forms/${form}/Ext/Form.xml`;
        const adopted = item.anchorUuid ? { belonging: 'Adopted' as const, anchorUuid: item.anchorUuid } : {};
        const targetObject: ExtensionCompareObjectFixture = {
          type: item.type,
          name: item.name,
          uuid: item.localUuid,
          ...adopted,
        };
        const sourceObject: ExtensionCompareObjectFixture = {
          ...targetObject,
          uuid: item.anchorUuid ? UUID.catalogOther : item.localUuid,
        };
        if (item.base) {
          await writeDesignerConfiguration(item.base, {
            objects: [
              { type: item.type, name: item.name, uuid: item.anchorUuid! },
              ...(item.id === 'adopted' ? [{ type: 'Catalog', name: 'Known', uuid: UUID.catalog }] : []),
            ],
          });
        }
        await writeDesignerConfiguration(target, {
          purpose: 'Customization',
          namePrefix: 'Ext_',
          objects: [targetObject],
        });
        await writeDesignerConfiguration(source, {
          purpose: 'Customization',
          namePrefix: 'Ext_',
          objects: [sourceObject],
        });
        const formXml = (title: string, addBaseReference = false): string =>
          `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config"><Attributes>${addBaseReference ? '<Attribute name="Object" id="1"><Type><v8:Type>cfg:CatalogRef.Known</v8:Type></Type></Attribute>' : ''}</Attributes><Commands/><ChildItems/><WindowTitle>${title}</WindowTitle></Form>`;
        await writeCompareBytes(target, formPath('Main'), formXml('target Main'));
        await writeCompareBytes(source, formPath('Main'), formXml('source Main', item.id === 'adopted'));
        await writeCompareBytes(target, formPath('Secondary'), '<Form><WindowTitle>target Secondary</WindowTitle></Form>');
        await writeCompareBytes(source, formPath('Secondary'), '<Form><WindowTitle>source Secondary</WindowTitle></Form>');
        const predefinedPath = `${item.relativeFolder}/Ext/Predefined.xml`;
        await writeCompareBytes(target, predefinedPath, '<PredefinedData><Item id="33333333-3333-4333-8333-333333333333"><Name>One</Name><Description>target predefined</Description></Item></PredefinedData>');
        await writeCompareBytes(source, predefinedPath, '<PredefinedData><Item id="33333333-3333-4333-8333-333333333333"><Name>One</Name><Description>source predefined</Description></Item></PredefinedData>');

        const compare = await withPlatform('linux', () => openCompare(tempRoot, target, source, {
          extensionBaseRoots: item.base ? { left: item.base, right: item.base } : undefined,
        }));
        try {
          const row = collectNodes(compare.result.projection.root).find((node) => node.label === `${item.type}.${item.name}`);
          assert.ok(row, `${item.id}: transfer row should be visible`);
          assert.ok(compare.result.workspace.listMergeableNodeIds().includes(row!.id), `${item.id}: parent transfer must remain selectable`);
          const mainForm = collectNodes(row!).find((node) => node.mergeable
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Forms/Main/Ext/Form.xml')
            && node.rightValue?.includes('source Main'));
          assert.ok(mainForm, `${item.id}: Main Form.xml should have a selectable semantic node`);
          const secondaryForm = collectNodes(row!).find((node) => node.mergeable
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Forms/Secondary/Ext/Form.xml')
            && node.rightValue?.includes('source Secondary'));
          assert.ok(secondaryForm, `${item.id}: Secondary Form.xml should remain a distinct selectable node`);
          const predefined = collectNodes(row!).find((node) => node.mergeable
            && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Ext/Predefined.xml')
            && node.rightValue?.includes('source predefined'));
          assert.ok(predefined, `${item.id}: Predefined.xml should have a selectable semantic node`);

          const preview = await createPreview(compare.result, [mainForm!.id]);
          await execute(compare.result, preview.previewId);

          assert.match(await readUtf8(target, formPath('Main')), /source Main/u);
          assert.match(await readUtf8(target, formPath('Secondary')), /target Secondary/u);
          assert.match(await readUtf8(target, `${item.relativeFolder}/Ext/Predefined.xml`), /target predefined/u);
          assert.match(await readUtf8(target, `${item.relativeFolder}.xml`), /<MetaDataObject/u);
          if (item.id === 'adopted' && item.base) {
            await writeCompareBytes(source, formPath('Main'), formXml('source Main after compare', true));
            const staleBaseCompare = await openCompare(tempRoot, target, source, {
              extensionBaseRoots: { left: item.base, right: item.base },
            });
            try {
              const staleRow = collectNodes(staleBaseCompare.result.projection.root)
                .find((node) => node.kind === 'extensionMetadataObject' && node.label === `${item.type}.${item.name}`);
              assert.ok(staleRow);
              const changedForm = collectNodes(staleRow!).find((node) => node.mergeable
                && (node.mergeState?.targetFilePath ?? '').replace(/\\/gu, '/').endsWith('/Forms/Main/Ext/Form.xml')
                && node.rightValue?.includes('source Main after compare'));
              assert.ok(changedForm, 'the modified source form should remain selectively mergeable');
              const stalePreview = await createPreview(staleBaseCompare.result, [changedForm!.id]);
              const targetFormBeforeStaleExecution = await fs.readFile(path.join(target, formPath('Main')));
              const baseDescriptor = await readUtf8(item.base, 'Catalogs/Known.xml');
              await writeCompareBytes(item.base, 'Catalogs/Known.xml', baseDescriptor.replace(
                '</Properties>', '<Comment>changed after preview</Comment></Properties>'
              ));
              const approved = staleBaseCompare.result.workspace.approvePreview(stalePreview.previewId);
              assert.strictEqual(approved.ok, true);
              const staleExecution = await staleBaseCompare.result.workspace.executeApprovedPreview(stalePreview.previewId, { destructiveConfirmed: true });
              assert.strictEqual(staleExecution.ok, false);
              assert.ok(staleExecution.result?.failed.some((item) => item.code === 'MERGE_WITNESS_MISMATCH'), JSON.stringify(staleExecution.result?.failed));
              assert.deepStrictEqual(await fs.readFile(path.join(target, formPath('Main'))), targetFormBeforeStaleExecution);
            } finally {
              await staleBaseCompare.dispose();
            }
          }
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('CFE→CF adopted overlay updates the base object while preserving its full descriptor and UUID', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Products',
        uuid: UUID.catalog,
        propertiesXml: '<Synonym>base synonym</Synonym><Comment>keep this base detail</Comment><Hierarchical>true</Hierarchical>',
      };
      const adopted: ExtensionCompareObjectFixture = {
        ...baseObject,
        uuid: UUID.catalogLocal,
        belonging: 'Adopted',
        anchorUuid: UUID.catalog,
        propertiesXml: '<Synonym>extension synonym</Synonym>',
      };
      await writeDesignerConfiguration(target, { objects: [baseObject] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [adopted] });

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { right: target },
      });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);

        const xml = await readUtf8(target, 'Catalogs/Products.xml');
        assert.match(xml, new RegExp(`<Catalog uuid="${UUID.catalog}"`, 'u'));
        assert.doesNotMatch(xml, new RegExp(UUID.catalogLocal, 'u'));
        assert.match(xml, /<Synonym>extension synonym<\/Synonym>/u);
        assert.match(xml, /<Comment>keep this base detail<\/Comment>/u);
        assert.match(xml, /<Hierarchical>true<\/Hierarchical>/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('CFE→CF blocks an adopted object whose child or module content would be flattened', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'base-cf');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(target, {
        objects: [{ type: 'Catalog', name: 'Products', uuid: UUID.catalog }],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        objects: [{
          type: 'Catalog',
          name: 'Products',
          uuid: UUID.catalogLocal,
          belonging: 'Adopted',
          anchorUuid: UUID.catalog,
          childObjectsXml: '<Attribute>ExtensionOnly</Attribute>',
        }],
      });
      await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl', '&Перед("ПриЗаписи")\nПроцедура Ext_Before()\nКонецПроцедуры');

      const compare = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { right: target },
      });
      try {
        assertBlocked(compare.result, 'adopted Catalog with children and BSL module must be unsupported for CF flattening');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('new own objects obey CFE purpose and prefix rules while an existing own object can be updated', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        { purpose: 'AddOn' as const, type: 'Catalog' as const, mergeable: true },
        { purpose: 'Customization' as const, type: 'Catalog' as const, mergeable: true },
        { purpose: 'Patch' as const, type: 'CommonModule' as const, mergeable: true },
        { purpose: 'Patch' as const, type: 'Catalog' as const, mergeable: true },
      ];
      for (const [index, item] of cases.entries()) {
        const caseRoot = path.join(tempRoot, `${item.purpose}-${item.type}-${index}`);
        const base = path.join(caseRoot, 'base-cf');
        const incoming = path.join(caseRoot, 'incoming-cf');
        const target = path.join(caseRoot, 'target-cfe');
        const object: ExtensionCompareObjectFixture = {
          type: item.type,
          name: 'Ext_New',
          uuid: UUID.catalog,
        };
        await writeDesignerConfiguration(base);
        await writeDesignerConfiguration(incoming, { objects: [object] });
        await writeDesignerConfiguration(target, { purpose: item.purpose, namePrefix: 'Ext_' });
        const compare = await openCompare(tempRoot, target, incoming, {
          extensionBaseRoots: { left: base },
        });
        try {
          const mergeable = mergeableTransferRowIds(compare.result).length === 1;
          assert.strictEqual(mergeable, item.mergeable, `${item.purpose} ${item.type} own-object creation policy`);
        } finally {
          await compare.dispose();
        }
      }

      const target = path.join(tempRoot, 'patch-update', 'target-cfe');
      const source = path.join(tempRoot, 'patch-update', 'source-cfe');
      const existing: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Ext_Existing',
        uuid: UUID.catalog,
        belonging: 'Own',
        propertiesXml: '<Comment>old</Comment>',
      };
      await writeDesignerConfiguration(target, { purpose: 'Patch', namePrefix: 'Ext_', objects: [existing] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [{
        ...existing,
        propertiesXml: '<Comment>updated</Comment>',
      }] });
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);
        assert.match(await readUtf8(target, 'Configuration.xml'), /<ConfigurationExtensionPurpose>Patch<\/ConfigurationExtensionPurpose>/u);
        assert.match(await readUtf8(target, 'Catalogs/Ext_Existing.xml'), /<Comment>updated<\/Comment>/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('absence is not a delete instruction when applying a selected own object', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(target, {
        objects: [{ type: 'Catalog', name: 'KeepMe', uuid: UUID.secondCatalog }],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [{ type: 'Catalog', name: 'Ext_New', uuid: UUID.catalog, belonging: 'Own' }],
      });
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        assert.ok(preview.items.every((item) => item.previewEffect !== 'delete'));
        await execute(compare.result, preview.previewId);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/KeepMe.xml')), true);
        assert.match(await readUtf8(target, 'Configuration.xml'), /<Catalog>KeepMe<\/Catalog>/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('same UUID with a new name, same name with another UUID, and cross-type identity conflicts are blocked', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases: Array<{
        name: string;
        left: ExtensionCompareConfigurationFixture;
        right: ExtensionCompareConfigurationFixture;
      }> = [
        {
          name: 'same UUID, different name',
          left: { objects: [{ type: 'Catalog', name: 'Ext_Old', uuid: UUID.catalog, belonging: 'Own' }] },
          right: { purpose: 'Customization', namePrefix: 'Ext_', objects: [{ type: 'Catalog', name: 'Ext_New', uuid: UUID.catalog, belonging: 'Own' }] },
        },
        {
          name: 'same name, different UUID',
          left: { objects: [{ type: 'Catalog', name: 'Ext_Item', uuid: UUID.catalog, belonging: 'Own' }] },
          right: { purpose: 'Customization', namePrefix: 'Ext_', objects: [{ type: 'Catalog', name: 'Ext_Item', uuid: UUID.catalogOther, belonging: 'Own' }] },
        },
        {
          name: 'cross-type identity',
          left: { objects: [{ type: 'Catalog', name: 'Ext_Item', uuid: UUID.catalog, belonging: 'Own' }] },
          right: { purpose: 'Customization', namePrefix: 'Ext_', objects: [{ type: 'Document', name: 'Ext_Item', uuid: UUID.catalog, belonging: 'Own' }] },
        },
      ];

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.name.replace(/ /gu, '-'));
        const left = path.join(caseRoot, 'left');
        const right = path.join(caseRoot, 'right');
        await writeDesignerConfiguration(left, scenario.left);
        await writeDesignerConfiguration(right, scenario.right);
        const before = await snapshotFiles(left);
        const compare = await openCompare(tempRoot, left, right);
        try {
          assertBlocked(compare.result, scenario.name);
          assert.deepStrictEqual(await snapshotFiles(left), before, `${scenario.name}: target files changed`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('blocks a renamed own object when UUID matches after hex case folding', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(target, {
        objects: [{ type: 'Catalog', name: 'Ext_Old', uuid: CASEFOLD_UUID, belonging: 'Own' }],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [{ type: 'Catalog', name: 'Ext_New', uuid: CASEFOLD_UUID.toUpperCase(), belonging: 'Own' }],
      });
      const before = await snapshotFiles(target);
      const compare = await openCompare(tempRoot, target, source);
      try {
        assertBlocked(compare.result, 'same UUID with case difference and a new name');
        assert.deepStrictEqual(await snapshotFiles(target), before, 'the rejected rename must not change target files');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks a renamed adopted object that matches by case-folded base anchor', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'BaseCatalog',
        uuid: BASE_ANCHOR_UUID,
      };
      const adopted = (name: string, uuid: string, anchorUuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog',
        name,
        uuid,
        belonging: 'Adopted',
        anchorUuid,
      });
      await writeDesignerConfiguration(base, { objects: [baseObject] });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [adopted('Ext_Old', TARGET_LOCAL_UUID, BASE_ANCHOR_UUID)],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [adopted('Ext_New', OTHER_LOCAL_UUID, BASE_ANCHOR_UUID.toUpperCase())],
      });

      const before = await snapshotFiles(target);
      const renamed = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        assertBlocked(renamed.result, 'case-insensitive common adopted anchor with a renamed object');
        assert.deepStrictEqual(await snapshotFiles(target), before, 'the rejected rename must not change target files');
      } finally {
        await renamed.dispose();
      }
    });
  });

  test('preserves target paths for same-name own identities when UUID hex casing differs', async () => {
    await withTempRoot(async (tempRoot) => {
      const sameNameTarget = path.join(tempRoot, 'same-name-target-cf');
      const sameNameSource = path.join(tempRoot, 'same-name-source-cfe');
      await writeDesignerConfiguration(sameNameTarget, {
        objects: [{ type: 'Catalog', name: 'Ext_Item', uuid: CASEFOLD_UUID, belonging: 'Own' }],
      });
      await writeDesignerConfiguration(sameNameSource, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [{ type: 'Catalog', name: 'Ext_Item', uuid: CASEFOLD_UUID.toUpperCase(), belonging: 'Own' }],
      });
      const sameName = await openCompare(tempRoot, sameNameTarget, sameNameSource, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(sameName.result);
        const preview = await createPreview(sameName.result, [nodeId]);
        await execute(sameName.result, preview.previewId);
        assert.strictEqual(await pathExists(path.join(sameNameTarget, 'Catalogs', 'Ext_Item.xml')), true);
        assert.strictEqual(await pathExists(path.join(sameNameTarget, 'Catalogs', 'Ext_New.xml')), false);
        const configurationXml = await readUtf8(sameNameTarget, 'Configuration.xml');
        assert.strictEqual((configurationXml.match(/<Catalog>Ext_Item<\/Catalog>/gu) ?? []).length, 1,
          'same-name identity update must preserve exactly one registration and its existing path');
      } finally {
        await sameName.dispose();
      }
    });
  });

  test('preserves target paths for same-name adopted identities when anchor UUID casing differs', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(base, {
        objects: [{ type: 'Catalog', name: 'BaseCatalog', uuid: BASE_ANCHOR_UUID }],
      });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [{
          type: 'Catalog', name: 'Ext_Item', uuid: TARGET_LOCAL_UUID,
          belonging: 'Adopted', anchorUuid: BASE_ANCHOR_UUID,
        }],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [{
          type: 'Catalog', name: 'Ext_Item', uuid: OTHER_LOCAL_UUID,
          belonging: 'Adopted', anchorUuid: BASE_ANCHOR_UUID.toUpperCase(),
          propertiesXml: '<Comment>updated</Comment>',
        }],
      });

      const compare = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: base, right: base },
        withRuntime: true,
      });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        await execute(compare.result, preview.previewId);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Item.xml')), true);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_New.xml')), false);
        const configurationXml = await readUtf8(target, 'Configuration.xml');
        assert.strictEqual((configurationXml.match(/<Catalog>Ext_Item<\/Catalog>/gu) ?? []).length, 1,
          'same-name adopted identity update must preserve exactly one registration and its existing path');
        const adoptedXml = await readUtf8(target, 'Catalogs/Ext_Item.xml');
        assert.strictEqual(adoptedXml.match(/<Catalog uuid="([^"]+)"/u)?.[1]?.toLowerCase(), TARGET_LOCAL_UUID,
          'the update retains the target-local UUID');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks a new own object that collides with an adopted target local UUID', async () => {
    await withTempRoot(async (tempRoot) => {
      const adopted = (name: string, uuid: string, anchorUuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog',
        name,
        uuid,
        belonging: 'Adopted',
        anchorUuid,
      });
      const own = (name: string, uuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog',
        name,
        uuid,
        belonging: 'Own',
      });
      const writeBase = async (base: string): Promise<void> => writeDesignerConfiguration(base, {
        objects: [{ type: 'Catalog', name: 'BaseCatalog', uuid: BASE_ANCHOR_UUID }],
      });
      const caseRoot = path.join(tempRoot, 'new-own-collides-with-adopted-local');
      const base = path.join(caseRoot, 'base-cf');
      const target = path.join(caseRoot, 'target-cfe');
      const source = path.join(caseRoot, 'source-cfe');
      await writeBase(base);
      await writeDesignerConfiguration(target, {
        purpose: 'Customization', namePrefix: 'Ext_',
        objects: [adopted('Ext_ExistingAdopted', TARGET_LOCAL_UUID, BASE_ANCHOR_UUID)],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization', namePrefix: 'Ext_',
        objects: [own('Ext_IncomingOwn', TARGET_LOCAL_UUID.toUpperCase())],
      });
      const before = await snapshotFiles(target);
      const compare = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        assertBlocked(compare.result, 'a new own object must not reuse an adopted target object local UUID');
        assert.deepStrictEqual(await snapshotFiles(target), before, 'the rejected collision must not change target files');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks a new adopted object that collides with an own target local UUID', async () => {
    await withTempRoot(async (tempRoot) => {
      const adopted = (name: string, uuid: string, anchorUuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog', name, uuid, belonging: 'Adopted', anchorUuid,
      });
      const own = (name: string, uuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog', name, uuid, belonging: 'Own',
      });
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(base, {
        objects: [{ type: 'Catalog', name: 'BaseCatalog', uuid: BASE_ANCHOR_UUID }],
      });
      await writeDesignerConfiguration(target, {
        purpose: 'Customization', namePrefix: 'Ext_',
        objects: [own('Ext_ExistingOwn', TARGET_LOCAL_UUID)],
      });
      await writeDesignerConfiguration(source, {
        purpose: 'Customization', namePrefix: 'Ext_',
        objects: [adopted('Ext_IncomingAdopted', TARGET_LOCAL_UUID.toUpperCase(), BASE_ANCHOR_UUID)],
      });
      const before = await snapshotFiles(target);
      const compare = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        assertBlocked(compare.result, 'a new adopted object must not reuse an own target object local UUID');
        assert.deepStrictEqual(await snapshotFiles(target), before, 'the rejected collision must not change target files');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('allows an adopted update when its incoming local UUID is used by an unrelated target object', async () => {
    await withTempRoot(async (tempRoot) => {
      const adopted = (name: string, uuid: string, anchorUuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog', name, uuid, belonging: 'Adopted', anchorUuid,
      });
      const own = (
        name: string,
        uuid: string,
        type: 'Catalog' | 'Document' = 'Catalog',
      ): ExtensionCompareObjectFixture => ({
        type, name, uuid, belonging: 'Own',
      });
      for (const unrelatedType of ['Catalog', 'Document'] as const) {
        const caseRoot = path.join(tempRoot, `unrelated-${unrelatedType.toLowerCase()}`);
        const base = path.join(caseRoot, 'base-cf');
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(base, {
          objects: [{ type: 'Catalog', name: 'BaseCatalog', uuid: BASE_ANCHOR_UUID }],
        });
        await writeDesignerConfiguration(target, {
          purpose: 'Customization',
          namePrefix: 'Ext_',
          objects: [
            adopted('Ext_Adopted', TARGET_LOCAL_UUID, BASE_ANCHOR_UUID),
            own('Ext_Unrelated', OTHER_LOCAL_UUID, unrelatedType),
          ],
        });
        await writeDesignerConfiguration(source, {
          purpose: 'Customization',
          namePrefix: 'Ext_',
          objects: [
            { ...adopted('Ext_Adopted', OTHER_LOCAL_UUID.toUpperCase(), BASE_ANCHOR_UUID), propertiesXml: '<Comment>updated</Comment>' },
          ],
        });

        const compare = await openCompare(tempRoot, target, source, {
          extensionBaseRoots: { left: base, right: base },
          withRuntime: true,
        });
        try {
          const nodeId = onlyMergeableNodeId(compare.result);
          const preview = await createPreview(compare.result, [nodeId]);
          await execute(compare.result, preview.previewId);
          const adoptedXml = await readUtf8(target, 'Catalogs/Ext_Adopted.xml');
          const unrelatedDirectory = unrelatedType === 'Catalog' ? 'Catalogs' : 'Documents';
          const unrelatedXml = await readUtf8(target, `${unrelatedDirectory}/Ext_Unrelated.xml`);
          const unrelatedRoot = unrelatedType;
          const adoptedUuid = adoptedXml.match(/<Catalog uuid="([^"]+)"/u)?.[1]?.toLowerCase();
          const unrelatedUuid = unrelatedXml.match(new RegExp(`<${unrelatedRoot} uuid="([^"]+)"`, 'u'))?.[1]?.toLowerCase();
          assert.strictEqual(adoptedUuid, TARGET_LOCAL_UUID, 'an adopted update retains its target-local UUID');
          assert.strictEqual(unrelatedUuid, OTHER_LOCAL_UUID);
          assert.strictEqual(new Set([adoptedUuid, unrelatedUuid]).size, 2,
            `the materialized target keeps local UUIDs unique when the incoming adopted UUID is already used by an unrelated ${unrelatedType}`);
          assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Adopted.xml')), true);
          assert.strictEqual(await pathExists(path.join(target, unrelatedDirectory, 'Ext_Unrelated.xml')), true);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('duplicate UUIDs and duplicate qualified registrations block the selected batch', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(target);
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [
          { type: 'Catalog', name: 'Ext_First', uuid: UUID.catalog, belonging: 'Own' },
          { type: 'Catalog', name: 'Ext_Second', uuid: UUID.catalog, belonging: 'Own' },
          { type: 'Document', name: 'Ext_RegisteredTwice', uuid: UUID.secondCatalog, belonging: 'Own' },
        ],
        registrations: [
          { type: 'Catalog', name: 'Ext_First' },
          { type: 'Catalog', name: 'Ext_Second' },
          { type: 'Document', name: 'Ext_RegisteredTwice' },
          { type: 'Document', name: 'Ext_RegisteredTwice' },
        ],
      });
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        assertBlocked(compare.result, 'duplicate UUID and duplicate qualified registration');
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_First.xml')), false);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Second.xml')), false);
        assert.strictEqual(await pathExists(path.join(target, 'Documents/Ext_RegisteredTwice.xml')), false);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('adopted CFE transfer requires one explicit common base and matching purpose', async () => {
    await withTempRoot(async (tempRoot) => {
      const baseA = path.join(tempRoot, 'base-a');
      const baseB = path.join(tempRoot, 'base-b');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(baseA, { objects: [{ type: 'Catalog', name: 'Products', uuid: UUID.catalog }] });
      await writeDesignerConfiguration(baseB, { objects: [{ type: 'Catalog', name: 'Products', uuid: UUID.catalogOther }] });
      const adopted = (anchorUuid: string, uuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog',
        name: 'Products',
        uuid,
        belonging: 'Adopted',
        anchorUuid,
      });
      await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [adopted(UUID.catalog, UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [adopted(UUID.catalogOther, UUID.secondCatalog)] });

      const noBase = await openCompare(tempRoot, target, source);
      try {
        assertBlocked(noBase.result, 'same anchor labels without a base relation must not prove identity');
      } finally {
        await noBase.dispose();
      }

      const mismatchedBases = await openCompare(tempRoot, target, source, {
        extensionBaseRoots: { left: baseA, right: baseB },
      });
      try {
        assertBlocked(mismatchedBases.result, 'different explicit base configurations must block adopted transfer');
      } finally {
        await mismatchedBases.dispose();
      }
    });
  });

  test('sidecar replacement previews orphan deletion and waits for destructive confirmation', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const existing: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Ext_Orders',
        uuid: UUID.catalog,
        propertiesXml: '<Comment>target old</Comment>',
      };
      const incoming: ExtensionCompareObjectFixture = {
        ...existing,
        belonging: 'Own',
        propertiesXml: '<Comment>source new</Comment>',
      };
      await writeDesignerConfiguration(target, { objects: [existing] });
      await writeCompareBytes(target, 'Catalogs/Ext_Orders/Ext/ObjectModule.bsl', 'old module');
      await writeCompareBytes(target, 'Catalogs/Ext_Orders/Ext/Orphan.bin', Buffer.from([0, 1, 2]));
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [incoming] });
      await writeCompareBytes(source, 'Catalogs/Ext_Orders/Ext/ObjectModule.bsl', 'new module');

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        const preview = await createPreview(compare.result, [nodeId]);
        const orphan = preview.items.find((item) => item.previewPath?.endsWith('Orphan.bin'));
        assert.ok(orphan, 'orphan file removal must be visible in preview');
        assert.strictEqual(orphan.previewEffect, 'delete');
        assert.strictEqual(orphan.destructive, true);
        compare.result.workspace.approvePreview(preview.previewId);
        const withoutConfirmation = await compare.result.workspace.executeApprovedPreview(preview.previewId);
        assert.strictEqual(withoutConfirmation.ok, false);
        if (!withoutConfirmation.ok) {
          assert.strictEqual(withoutConfirmation.diagnostics[0]?.code, 'CONFIG_COMPARE_DESTRUCTIVE_CONFIRMATION_REQUIRED');
        }
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Orders/Ext/Orphan.bin')), true);

        const confirmed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
        assert.strictEqual(confirmed.ok, true);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Orders/Ext/Orphan.bin')), false);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('source, base and target drift between compare and preview block the write', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const drift of ['source', 'base', 'target'] as const) {
        const caseRoot = path.join(tempRoot, drift);
        const target = path.join(caseRoot, 'target-cf');
        const source = path.join(caseRoot, 'source-cfe');
        const base = path.join(caseRoot, 'base-cf');
        const incoming: ExtensionCompareObjectFixture = {
          type: 'Catalog',
          name: 'Ext_Item',
          uuid: UUID.catalog,
          belonging: 'Own',
          propertiesXml: '<Comment>incoming</Comment>',
        };
        await writeDesignerConfiguration(target, {
          objects: drift === 'target' ? [{ ...incoming, belonging: undefined, propertiesXml: '<Comment>existing</Comment>' }] : [],
        });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [incoming] });
        await writeDesignerConfiguration(base, { objects: [{ type: 'Catalog', name: 'BaseItem', uuid: UUID.catalogOther }] });
        const compare = await openCompare(tempRoot, target, source, {
          withRuntime: true,
          extensionBaseRoots: drift === 'base' ? { right: base } : undefined,
        });
        try {
          const nodeId = onlyMergeableNodeId(compare.result);
          if (drift === 'source') {
            await writeCompareBytes(source, 'Catalogs/Ext_Item.xml', '<externally changed />');
          } else if (drift === 'base') {
            await writeCompareBytes(base, 'Configuration.xml', '<externally changed />');
          } else {
            await writeCompareBytes(target, 'Configuration.xml', '<externally changed />');
          }
          const created = await compare.result.workspace.createPreviewForNodeIds([nodeId]);
          assert.strictEqual(created.ok, false, `${drift} drift should invalidate materialization`);
          assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Item.xml')), drift === 'target');
          assert.strictEqual(await readUtf8(source, 'Catalogs/Ext_Item.xml') === '<externally changed />', drift === 'source');
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('a late source-side sidecar addition invalidates the complete source tree witness', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const incoming: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Item', uuid: UUID.catalog, belonging: 'Own',
      };
      await writeDesignerConfiguration(target);
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [incoming] });
      await writeCompareBytes(source, 'Catalogs/Ext_Item/Ext/ObjectModule.bsl', 'before capture');
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        await writeCompareBytes(source, 'Catalogs/Ext_Item/Ext/late-added.bin', Buffer.from([0xde, 0xad]));
        const created = await compare.result.workspace.createPreviewForNodeIds([nodeId]);
        assert.strictEqual(created.ok, false);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Item.xml')), false);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('a missing known XML dependency rejects the complete selected batch before any target write', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      await writeDesignerConfiguration(target);
      await writeDesignerConfiguration(source, {
        purpose: 'Customization',
        namePrefix: 'Ext_',
        objects: [
          { type: 'Catalog', name: 'Ext_Good', uuid: UUID.catalog, propertiesXml: '<Comment>safe object</Comment>' },
          {
            type: 'Document',
            name: 'Ext_Bad',
            uuid: UUID.secondCatalog,
            propertiesXml: '<Attributes xmlns:v8="http://v8.1c.ru/8.1/data/core"><Attribute name="Dependency" id="1"><Type><v8:Type>cfg:CatalogRef.MissingDependency</v8:Type></Type></Attribute></Attributes>',
          },
        ],
      });
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const goodId = nodeIdForLabel(compare.result.projection.root, 'Catalog.Ext_Good');
        const badId = nodeIdForLabel(compare.result.projection.root, 'Document.Ext_Bad');
        const mergeableNodeIds = compare.result.workspace.listMergeableNodeIds();
        assert.ok(mergeableNodeIds.includes(goodId) && mergeableNodeIds.includes(badId),
          'dependency resolution belongs to the selected batch materialization stage after both supported nodes register');
        const created = await compare.result.workspace.createPreviewForNodeIds([goodId, badId]);
        assert.strictEqual(created.ok, false, 'a missing dependency in one row must reject the complete package');
        assert.ok(created.diagnostics.some((item) => item.blocking));
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Good.xml')), false);
        assert.strictEqual(await pathExists(path.join(target, 'Documents/Ext_Bad.xml')), false);
        assert.doesNotMatch(await readUtf8(target, 'Configuration.xml'), /Ext_Good|Ext_Bad/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('a late target-side sidecar addition invalidates the captured target directory witness', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cf');
      const source = path.join(tempRoot, 'source-cfe');
      const incoming: ExtensionCompareObjectFixture = {
        type: 'Catalog',
        name: 'Ext_Item',
        uuid: UUID.catalog,
        propertiesXml: '<Comment>incoming</Comment>',
      };
      await writeDesignerConfiguration(target, {
        objects: [{ ...incoming, propertiesXml: '<Comment>target</Comment>' }],
      });
      await writeCompareBytes(target, 'Catalogs/Ext_Item/Ext/ObjectModule.bsl', 'same sidecar');
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [{ ...incoming, belonging: 'Own' }] });
      await writeCompareBytes(source, 'Catalogs/Ext_Item/Ext/ObjectModule.bsl', 'same sidecar');
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const nodeId = onlyMergeableNodeId(compare.result);
        await writeCompareBytes(target, 'Catalogs/Ext_Item/Ext/late-target.bin', Buffer.from([0xca, 0xfe]));
        const created = await compare.result.workspace.createPreviewForNodeIds([nodeId]);
        assert.strictEqual(created.ok, false);
        assert.ok(created.diagnostics.some((item) => item.suggestedAction?.includes('изменился после сравнения')),
          `expected the changed target directory witness to block preview: ${JSON.stringify(created.diagnostics)}`);
        assert.strictEqual(await pathExists(path.join(target, 'Catalogs/Ext_Item/Ext/late-target.bin')), true);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('deep-parses equal paired standard CFE modules and exposes equal routine children', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_Shared', uuid: UUID.commonModule, belonging: 'Own',
      };
      const moduleText = 'Процедура Same()\n    Value = 1;\nКонецПроцедуры\n';
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeCompareBytes(target, 'CommonModules/Ext_Shared/Ext/Module.bsl', moduleText);
      await writeCompareBytes(source, 'CommonModules/Ext_Shared/Ext/Module.bsl', moduleText);

      const compare = await openCompare(tempRoot, target, source);
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('CommonModule'),
        );
        assert.ok(module, 'a paired CommonModule must be parsed even when owner and file snapshots are equal');
        assert.strictEqual(module!.status, 'equal');
        const routine = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Same');
        assert.ok(routine, 'the equal routine must remain visible in the deep projection');
        assert.strictEqual(routine!.status, 'equal');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('deep-parses equal paired CommonCommand CommandModule routines', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own',
      };
      const moduleText = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeCompareBytes(target, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', moduleText);
      await writeCompareBytes(source, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', moduleText);

      const compare = await openCompare(tempRoot, target, source);
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule',
        );
        assert.ok(module, 'a paired CommonCommand CommandModule must be parsed even when owner and file snapshots are equal');
        assert.strictEqual(module!.status, 'equal');
        const routine = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(routine, 'the equal command routine must remain visible in the deep projection');
        assert.strictEqual(routine!.status, 'equal');
        assert.strictEqual(module!.presentation?.moduleKind, 'CommandModule', 'the command module must keep its actual metadata kind');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('deep-parses equal paired own nested CommandModule routines only for a registered child', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const commandUuid = '99999999-9999-4999-8999-999999999999';
      const owner: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
        childObjectsXml: `<Command uuid="${commandUuid}"><Properties><Name>Run</Name></Properties></Command>`,
      };
      const moduleText = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const modulePath = 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl';
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(owner)] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(owner)] });
      await writeCompareBytes(target, modulePath, moduleText);
      await writeCompareBytes(source, modulePath, moduleText);

      const compare = await openCompare(tempRoot, target, source);
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule'
            && node.presentation.qualifiedName === 'Catalog.Ext_Products.Command.Run',
        );
        assert.ok(module, 'an exact inline registered own Command pair must receive the shared deep module projection without a standalone descriptor file');
        assert.strictEqual(module!.status, 'equal');
        const routine = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(routine, 'the equal nested command routine must remain visible');
        assert.strictEqual(routine!.status, 'equal');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('merges two paired own nested Command modules independently with target-only and raw-byte retention', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const runUuid = '99999999-9999-4999-8999-999999999991';
      const syncUuid = '99999999-9999-4999-8999-999999999992';
      const inlineCommand = (name: string, uuid: string) => `<Command uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Command>`;
      const owner: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
        childObjectsXml: `${inlineCommand('Run', runUuid)}${inlineCommand('Sync', syncUuid)}`,
      };
      const runPath = 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl';
      const syncPath = 'Catalogs/Ext_Products/Commands/Sync/Ext/CommandModule.bsl';
      const runTarget = 'Procedure Existing()\r\n  A = 1;\r\nEndProcedure\r\nProcedure TargetOnly()\r\n  Keep = 1;\r\nEndProcedure\r\n';
      const runSource = 'Procedure Existing()\r\n  A = 1;\r\n  B = 2;\r\nEndProcedure\r\nProcedure SourceOnly()\r\n  Incoming = 1;\r\nEndProcedure\r\n';
      const syncText = 'Procedure Existing()\n  S = 1;\nEndProcedure\n';
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(owner)] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(owner)] });
      await writeCompareBytes(target, runPath, Buffer.concat([bom, Buffer.from(runTarget)]));
      await writeCompareBytes(source, runPath, Buffer.concat([bom, Buffer.from(runSource)]));
      await writeCompareBytes(target, syncPath, syncText);
      await writeCompareBytes(source, syncPath, syncText);
      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const modules = collectNodes(compare.result.projection.root).filter((node) => node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule');
        assert.strictEqual(modules.length, 2, 'both inline registered Commands must be deeply projected');
        const run = modules.find((node) => node.presentation?.qualifiedName?.endsWith('.Command.Run'))!;
        const sync = modules.find((node) => node.presentation?.qualifiedName?.endsWith('.Command.Sync'))!;
        const runSourceOnly = run.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceOnly');
        const runTargetOnly = run.children.find((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly');
        const syncExisting = sync.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        assert.ok(runSourceOnly?.mergeable && syncExisting?.status === 'equal', JSON.stringify({ run: run.children, sync: sync.children }));
        assert.strictEqual(runTargetOnly?.mergeable, false);
        const ownerNode = collectNodes(compare.result.projection.root).find((node) => node.kind === 'extensionMetadataObject' && node.label === 'Catalog.Ext_Products');
        assert.ok(ownerNode, 'the parent full-copy node remains visible alongside nested routines');
        const overlap = await compare.result.workspace.createPreviewForNodeIds([ownerNode!.id, runSourceOnly!.id]);
        assert.strictEqual(overlap.ok, false, 'parent replacement and nested routine cannot be selected together');
        const preview = await createPreview(compare.result, [runSourceOnly!.id]);
        await execute(compare.result, preview.previewId);
        const output = await fs.readFile(path.join(target, runPath));
        assert.ok(output.subarray(0, 3).equals(bom));
        assert.match(output.toString('utf8'), /Procedure SourceOnly\(\)/u);
        assert.match(output.toString('utf8'), /Procedure TargetOnly\(\)\r\n  Keep = 1;/u);
        assert.ok(/\r\n/.test(output.toString('utf8')) && !/(^|[^\r])\n/u.test(output.toString('utf8').replace(/^\uFEFF/u, '')));
      } finally { await compare.dispose(); }
    });
  });

  test('does not project nested Command when registration or child UUID proof drifts', async () => {
    await withTempRoot(async (tempRoot) => {
      const negativeCases = [
        {
          name: 'mismatched-command-name',
          targetChild: '<Command uuid="99999999-9999-4999-8999-999999999991"><Properties><Name>Run</Name></Properties></Command>',
          sourceChild: '<Command uuid="99999999-9999-4999-8999-999999999992"><Properties><Name>Other</Name></Properties></Command>',
          targetModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
          sourceModule: 'Catalogs/Ext_Products/Commands/Other/Ext/CommandModule.bsl',
        },
        {
          name: 'mismatched-inline-uuid',
          targetChild: '<Command uuid="99999999-9999-4999-8999-999999999991"><Properties><Name>Run</Name></Properties></Command>',
          sourceChild: '<Command uuid="99999999-9999-4999-8999-999999999992"><Properties><Name>Run</Name></Properties></Command>',
          targetModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
          sourceModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
        },
        {
          name: 'text-only-non-inline',
          targetChild: '<Command>Run</Command>',
          sourceChild: '<Command>Run</Command>',
          targetModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
          sourceModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
        },
        {
          name: 'adopted-inline-command',
          targetChild: '<Command uuid="99999999-9999-4999-8999-999999999991"><Properties><ObjectBelonging>Adopted</ObjectBelonging><Name>Run</Name></Properties></Command>',
          sourceChild: '<Command uuid="99999999-9999-4999-8999-999999999991"><Properties><ObjectBelonging>Adopted</ObjectBelonging><Name>Run</Name></Properties></Command>',
          targetModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
          sourceModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
        },
        {
          name: 'zero-uuid',
          targetChild: '<Command uuid="00000000-0000-0000-0000-000000000000"><Properties><Name>Run</Name></Properties></Command>',
          sourceChild: '<Command uuid="00000000-0000-0000-0000-000000000000"><Properties><Name>Run</Name></Properties></Command>',
          targetModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
          sourceModule: 'Catalogs/Ext_Products/Commands/Run/Ext/CommandModule.bsl',
        },
      ] as const;

      for (const item of negativeCases) {
        const caseRoot = path.join(tempRoot, item.name);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const ownerTarget: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own', childObjectsXml: item.targetChild };
        const ownerSource: ExtensionCompareObjectFixture = { ...ownerTarget, childObjectsXml: item.sourceChild };
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(ownerTarget)] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [mdClassesFixture(ownerSource)] });
        await writeCompareBytes(target, item.targetModule, 'Procedure Existing()\nEndProcedure\n');
        await writeCompareBytes(source, item.sourceModule, 'Procedure Existing()\nEndProcedure\n');
        const compare = await openCompare(tempRoot, target, source);
        try {
          assert.deepStrictEqual(
            collectNodes(compare.result.projection.root).filter((node) => node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule'),
            [],
            `${item.name}: invalid or mismatched nested Command must remain package-only`,
          );
        } finally { await compare.dispose(); }
      }
    });
  });

  test('merges paired CommonCommand logical changes and insertions while preserving target bytes', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own',
      };
      const modulePath = 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl';
      const targetText = [
        'Procedure Existing()', '  If A Then', '    A = 1;', '  EndIf;',
        '  If B Then', '    B = 1;', '  EndIf;', 'EndProcedure',
        'Procedure TargetOnly()', '  TargetValue = 1;', 'EndProcedure', '',
      ].join('\r\n');
      const sourceText = [
        'Procedure Existing()', '  If A Then', '    A = 1;', '  EndIf;',
        '  Try', '    IncomingValue = 2;', '  Except', '    IncomingValue = 0;', '  EndTry;',
        '  If B Then', '    B = 1;', '  EndIf;', 'EndProcedure',
        'Procedure SourceOnly()', '  SourceValue = 1;', 'EndProcedure', '',
      ].join('\r\n');
      const bom = Buffer.from([0xef, 0xbb, 0xbf]);
      const targetBytes = Buffer.concat([bom, Buffer.from(targetText, 'utf8')]);
      const sourceBytes = Buffer.concat([bom, Buffer.from(sourceText, 'utf8')]);
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeCompareBytes(target, modulePath, targetBytes);
      await writeCompareBytes(source, modulePath, sourceBytes);
      const targetDescriptor = await fs.readFile(path.join(target, 'CommonCommands/Ext_Refresh.xml'));

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule',
        );
        assert.ok(module, 'the paired CommonCommand module must expose routine candidates');
        const existing = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
        const sourceOnly = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceOnly');
        const targetOnly = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly');
        assert.ok(existing?.mergeable, `the safe logical command routine edit must be selectable: ${JSON.stringify(existing)}`);
        assert.ok(sourceOnly?.mergeable, 'an independent source command routine must be selectable');
        assert.strictEqual(targetOnly?.mergeable, false, 'the target-only command routine remains unselected');

        const preview = await createPreview(compare.result, [existing!.id, sourceOnly!.id]);
        await execute(compare.result, preview.previewId);
        const output = await fs.readFile(path.join(target, modulePath));
        assert.strictEqual(output.subarray(0, 3).equals(bom), true, 'target BOM is preserved');
        const outputText = output.toString('utf8');
        assert.ok(outputText.includes('\r\n') && !/(^|[^\r])\n|\r(?!\n)/u.test(outputText), 'target CRLF line endings are preserved');
        assert.match(outputText, /IncomingValue = 2;/u, 'the selected logical insertion is applied');
        assert.match(outputText, /Procedure SourceOnly\(\)/u, 'the selected source-only routine is appended');
        assert.ok(outputText.includes('Procedure TargetOnly()\r\n  TargetValue = 1;\r\nEndProcedure'),
          'the unselected target-only routine keeps its complete target byte span');
        assert.deepStrictEqual(await fs.readFile(path.join(source, modulePath)), sourceBytes, 'source bytes stay unchanged');
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'CommonCommands/Ext_Refresh.xml')), targetDescriptor,
          'routine edits do not replace the target owner descriptor');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('binds paired CommonCommand routine candidates to raw target, source, and owner snapshots', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const drift of ['target-module', 'source-module', 'owner-descriptor'] as const) {
        const caseRoot = path.join(tempRoot, drift);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const owner: ExtensionCompareObjectFixture = {
          type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own',
        };
        const modulePath = 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl';
        const targetText = 'Procedure Existing()\n  If A Then\n    A = 1;\n  EndIf;\n  If B Then\n    B = 1;\n  EndIf;\nEndProcedure\n';
        const sourceText = 'Procedure Existing()\n  If A Then\n    A = 1;\n  EndIf;\n  Try\n    IncomingValue = 2;\n  Except\n    IncomingValue = 0;\n  EndTry;\n  If B Then\n    B = 1;\n  EndIf;\nEndProcedure\n';
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeCompareBytes(target, modulePath, targetText);
        await writeCompareBytes(source, modulePath, sourceText);

        const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule',
          );
          const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
          assert.ok(routine?.mergeable, `${drift}: the candidate must exist before mutating a witness`);
          if (drift === 'target-module') {
            await writeCompareBytes(target, modulePath, targetText.replace('A = 1;', 'A = 9;'));
          } else if (drift === 'source-module') {
            await writeCompareBytes(source, modulePath, `${sourceText}\n// changed after compare\n`);
          } else {
            await fs.appendFile(path.join(target, 'CommonCommands/Ext_Refresh.xml'), '\n<!-- changed after compare -->', 'utf8');
          }

          const preview = await compare.result.workspace.createPreviewForNodeIds([routine!.id]);
          assert.strictEqual(preview.ok, false, `${drift}: changed raw compare witness must reject preview`);
          assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.blocking),
            `${drift}: witness rejection must be reported: ${JSON.stringify(preview.diagnostics)}`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('does not project CommonCommand routines for absent files or unproven owner identity', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        {
          name: 'source-only command module', target: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' },
          source: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' }, targetFile: false, sourceFile: true,
        },
        {
          name: 'target-only command module', target: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' },
          source: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' }, targetFile: true, sourceFile: false,
        },
        {
          name: 'different own UUIDs', target: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' },
          source: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModuleLocal, belonging: 'Own' }, targetFile: true, sourceFile: true,
        },
        {
          name: 'mixed ownership', target: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own' },
          source: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModuleLocal, belonging: 'Adopted', anchorUuid: UUID.commonModule }, targetFile: true, sourceFile: true,
        },
        {
          name: 'adopted owners with distinct local UUIDs',
          target: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModuleLocal, belonging: 'Adopted', anchorUuid: UUID.commonModule },
          source: { type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.catalogOther, belonging: 'Adopted', anchorUuid: UUID.commonModule }, targetFile: true, sourceFile: true,
        },
      ] as const;
      for (const [index, scenario] of cases.entries()) {
        const caseRoot = path.join(tempRoot, String(index));
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [scenario.target] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [scenario.source] });
        if (scenario.targetFile) {
          await writeCompareBytes(target, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', 'Procedure Existing()\nEndProcedure\n');
        }
        if (scenario.sourceFile) {
          await writeCompareBytes(source, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', 'Procedure SourceOnly()\nEndProcedure\n');
        }

        const compare = await openCompare(tempRoot, target, source);
        try {
          const commandNodes = collectNodes(compare.result.projection.root).filter((node) =>
            (node.kind === 'bslModule' || node.kind === 'bslRoutine') && node.presentation?.moduleKind === 'CommandModule',
          );
          assert.deepStrictEqual(commandNodes, [], `${scenario.name}: command routines require both exact own/own snapshots`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('rejects simultaneous CommonCommand owner and child routine selection before preview', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonCommand', name: 'Ext_Refresh', uuid: UUID.commonModule, belonging: 'Own',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeCompareBytes(target, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', 'Procedure Existing()\nEndProcedure\n');
      await writeCompareBytes(source, 'CommonCommands/Ext_Refresh/Ext/CommandModule.bsl', 'Procedure Existing()\nEndProcedure\nProcedure SourceOnly()\nEndProcedure\n');

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const ownerNode = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'extensionMetadataObject' && node.label === 'CommonCommand.Ext_Refresh',
        );
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.presentation?.moduleKind === 'CommandModule',
        );
        const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceOnly');
        assert.ok(ownerNode, 'the paired CommonCommand full-copy row must remain selectable');
        assert.ok(routine?.mergeable, 'the independent command routine must be selectable');
        const preview = await compare.result.workspace.createPreviewForNodeIds([ownerNode!.id, routine!.id]);
        assert.strictEqual(preview.ok, false, 'owner copy and child routine must not produce overlapping writes');
        assert.ok(preview.diagnostics.some((diagnostic) => diagnostic.suggestedAction?.includes('Нельзя одновременно выбрать полный перенос объекта')),
          JSON.stringify(preview.diagnostics));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps common CF owners out of the base proof for own/own CFE modules', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_Shared', uuid: UUID.commonModule, belonging: 'Own',
      };
      await writeDesignerConfiguration(base, { name: 'Shared configuration', objects: [owner] });
      await writeDesignerConfiguration(target, { name: 'Shared configuration', purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      await writeDesignerConfiguration(source, { name: 'Shared configuration', purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
      const relativePath = 'CommonModules/Ext_Shared/Ext/Module.bsl';
      await writeCompareBytes(base, relativePath, 'Procedure Existing()\n  BaseImplementation = 1;\nEndProcedure\n');
      await writeCompareBytes(target, relativePath, 'Procedure Existing()\n  If A Then\n    A = 1;\n  EndIf;\nEndProcedure\n');
      await writeCompareBytes(source, relativePath, 'Procedure Existing()\n  If A Then\n    A = 1;\n  EndIf;\n  Try\n    SourceValue = 2;\n  Except\n    SourceValue = 0;\n  EndTry;\nEndProcedure\nProcedure SourceOnly()\nEndProcedure\n');
      const [targetRoot, incomingRoot, baseRoot] = await Promise.all([
        indexExtensionMetadataRoot({ rootPath: target, sourceId: 'left-cfe', side: 'left' }),
        indexExtensionMetadataRoot({ rootPath: source, sourceId: 'right-cfe', side: 'right' }),
        indexExtensionMetadataRoot({ rootPath: base, sourceId: 'base-cf', side: 'left' }),
      ]);
      const targetOwner = targetRoot.objects[0];
      const sourceOwner = incomingRoot.objects[0];
      assert.ok(targetOwner && sourceOwner, 'both own CommonModule descriptors must be indexed');
      let traversals = 0;
      Object.defineProperty(baseRoot, 'objects', { value: new Proxy(baseRoot.objects, {
        get(objects, property, receiver) {
          if (property === Symbol.iterator || property === 'filter') {traversals += 1;}
          return Reflect.get(objects, property, receiver) as unknown;
        },
      }) });
      const row: ExtensionTransferRow = {
        id: 'own-common-module', qualifiedName: 'CommonModule.Ext_Shared', status: 'changed',
        target: targetOwner, incoming: sourceOwner, targetRoot, incomingRoot,
        targetBase: baseRoot, incomingBase: baseRoot, action: 'full-copy', mergeable: true,
      };
      const projection = await projectExtensionStandardBslModules({
        row, targetRoot, incomingRoot, rightSnapshotId: 'right-snapshot',
        baseOwnerLookup: createExtensionBslBaseOwnerLookupContext(),
      });
      assert.strictEqual(traversals, 0, 'own/own CFE comparison never indexes matching CF owner UUIDs');
      const module = projection.nodes[0];
      const existing = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'Existing');
      assert.ok(existing?.mergeable, 'the target CFE module remains the logical merge baseline');
      const witnesses = projection.moduleSnapshots[0]?.sourceWitnesses ?? [];
      assert.ok(witnesses.some((witness) => witness.sourceId === 'left-cfe' && witness.relativePath === 'Configuration.xml'));
      assert.ok(witnesses.some((witness) => witness.sourceId === 'right-cfe' && witness.relativePath === 'Configuration.xml'));
      assert.ok(witnesses.every((witness) => witness.sourceId !== 'base-cf'),
        'own/own module candidates carry CFE roots and owner/module witnesses, without unrelated CF base witnesses');
    });
  });
  test('deep-parses paired identity conflicts for read-only diff without creating candidates', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases = [
        {
          name: 'same qualified name with different own UUIDs',
          target: { type: 'Catalog', name: 'Products', uuid: UUID.catalog, belonging: 'Own' } as ExtensionCompareObjectFixture,
          source: { type: 'Catalog', name: 'Products', uuid: UUID.secondCatalog, belonging: 'Own' } as ExtensionCompareObjectFixture,
        },
        {
          name: 'own target and adopted source',
          target: { type: 'Catalog', name: 'Products', uuid: UUID.catalog, belonging: 'Own' } as ExtensionCompareObjectFixture,
          source: { type: 'Catalog', name: 'Products', uuid: UUID.secondCatalog, belonging: 'Adopted', anchorUuid: UUID.catalogOther } as ExtensionCompareObjectFixture,
        },
        {
          name: 'adopted target and own source',
          target: { type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog } as ExtensionCompareObjectFixture,
          source: { type: 'Catalog', name: 'Products', uuid: UUID.secondCatalog, belonging: 'Own' } as ExtensionCompareObjectFixture,
        },
      ] as const;
      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.name.replace(/ /gu, '-'));
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(target, { purpose: 'Customization', objects: [item.target] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', objects: [item.source] });
        const moduleText = 'Procedure SharedRoutine()\n  Value = 1;\nEndProcedure\n';
        await writeCompareBytes(target, 'Catalogs/Products/Ext/ObjectModule.bsl', moduleText);
        await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl', moduleText);

        const compare = await openCompare(tempRoot, target, source);
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
          );
          const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SharedRoutine');
          assert.ok(module && routine, `${item.name}: paired BSL files must still be deeply compared`);
          assert.strictEqual(routine!.status, 'equal');
          assert.strictEqual(routine!.mergeable, false, `${item.name}: identity proof is required for writes`);
          assert.strictEqual(module!.mergeable, false);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('merges a safe logical routine insertion with an independent source routine while retaining target-only routines', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
      };
      const targetText = [
        'Procedure Existing()', '  If A Then', '    A = 1;', '  EndIf;',
        '  If B Then', '    B = 1;', '  EndIf;', 'EndProcedure',
        'Procedure Unsafe()', '  UnsafeValue = 1;', 'EndProcedure',
        'Procedure TargetOnly()', '  TargetValue = 1;', 'EndProcedure', '',
      ].join('\n');
      const sourceText = [
        'Procedure Existing()', '  If A Then', '    A = 1;', '  EndIf;',
        '  Try', '    IncomingValue = 2;', '  Except', '    IncomingValue = 0;',
        '  EndTry;', '  If B Then', '    B = 1;', '  EndIf;', 'EndProcedure',
        'Procedure Unsafe()', '  UnsafeValue = 2;', 'EndProcedure',
        'Procedure SourceOnly()', '  SourceValue = 1;', 'EndProcedure', '',
      ].join('\n');
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeCompareBytes(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', targetText);
      await writeCompareBytes(source, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', sourceText);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Ext_Products'),
        );
        assert.ok(module, 'a paired ObjectModule must expose parsed routine-level choices');
        const selections = ['Existing', 'SourceOnly'].map((name) => {
          const node = module!.children.find((item) => item.kind === 'bslRoutine' && item.label === name);
          assert.ok(node?.mergeable, `${name} should have a safe routine candidate: ${JSON.stringify(node)}`);
          return node!.id;
        });
        const unsafe = module!.children.find((item) => item.kind === 'bslRoutine' && item.label === 'Unsafe');
        assert.ok(unsafe, 'the changed existing routine should remain visible');
        assert.strictEqual(unsafe!.mergeable, false, 'changing an existing literal remains manual');
        assert.match(unsafe!.conflict?.message ?? '', /Изменена существующая логика/u);
        const preview = await createPreview(compare.result, selections);
        await execute(compare.result, preview.previewId);
        const materialized = await readUtf8(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl');
        assert.match(materialized, /IncomingValue = 2;/u);
        assert.match(materialized, /Procedure SourceOnly\(\)/u);
        assert.match(materialized, /Procedure TargetOnly\(\)/u,
          'independent target routine must survive both selected source edits');
      } finally {
        await compare.dispose();
      }
    });
  });

  for (const kind of ['CF', 'CFE'] as const) {
    test(`public ${kind} preview preserves bytes with a long CRLF blank run before EndProcedure`, async function () {
      this.timeout(15_000);
      await withTempRoot(async (tempRoot) => {
        const target = path.join(tempRoot, 'target');
        const source = path.join(tempRoot, 'source');
        const isCfe = kind === 'CFE';
        const object: ExtensionCompareObjectFixture = isCfe
          ? { type: 'CommonModule', name: 'Ext_Shared', uuid: UUID.commonModule, belonging: 'Own' }
          : { type: 'CommonForm', name: 'Chooser', uuid: UUID.commonModule };
        await writeDesignerConfiguration(target, isCfe
          ? { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] }
          : { objects: [object] });
        await writeDesignerConfiguration(source, isCfe
          ? { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] }
          : { objects: [object] });

        const moduleRelativePath = isCfe
          ? 'CommonModules/Ext_Shared/Ext/Module.bsl'
          : 'CommonForms/Chooser/Ext/Form/Module.bsl';
        const targetText = `Procedure Existing()\r\n  Value = 1;\r\n${'\r\n'.repeat(isCfe ? 2048 : 100_000)}EndProcedure`;
        const routineLabel = isCfe ? 'AddedRoutine' : 'HealthyHandler';
        const addedRoutine = `Procedure ${routineLabel}()\r\n  Value = 2;\r\nEndProcedure`;
        const sourceText = `${targetText}\r\n${addedRoutine}`;
        await writeCompareBytes(target, moduleRelativePath, targetText);
        await writeCompareBytes(source, moduleRelativePath, sourceText);
        if (!isCfe) {
          const formRelativePath = 'CommonForms/Chooser/Ext/Form.xml';
          const targetForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Title>Target</Title></InputField></ChildItems></Form>';
          const sourceForm = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems><InputField name="Field" id="1"><Title>Target</Title><Events><Event name="OnOpen">HealthyHandler</Event></Events></InputField></ChildItems></Form>';
          await writeCompareBytes(target, formRelativePath, targetForm);
          await writeCompareBytes(source, formRelativePath, sourceForm);
        }

        const requestPath = path.join(tempRoot, 'stress-request.json');
        const progressPath = path.join(tempRoot, 'stress-progress.json');
        await fs.writeFile(requestPath, JSON.stringify({
          tempRoot,
          leftRootPath: target,
          rightRootPath: source,
          routineLabel,
          progressPath,
          ...(isCfe ? {} : { eventHandlerName: routineLabel }),
        }), 'utf8');
        const workerPath = path.resolve(__dirname, '../../helpers/mergeNewlineStressWorker.js');
        const vscodeStubPath = path.resolve(__dirname, '../../helpers/vscodeStubRegister.js');
        const worker = spawnSync(process.execPath, ['--require', vscodeStubPath, workerPath, requestPath], {
          encoding: 'utf8',
          timeout: 8000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        });
        let progress = '(worker did not write a checkpoint)';
        try {progress = await fs.readFile(progressPath, 'utf8');} catch { /* no worker checkpoint yet */ }
        assert.strictEqual(worker.error, undefined,
          `public ${kind} child must finish within the bound: ${worker.error?.message ?? ''}\n${progress}\n${worker.stderr || worker.stdout}`);
        assert.strictEqual(worker.status, 0,
          `public ${kind} compare/preview/execute failed: ${progress}\n${worker.stderr || worker.stdout}`);
        assert.deepStrictEqual(
          await fs.readFile(path.join(target, moduleRelativePath)),
          Buffer.from(`${targetText}\r\n${addedRoutine}`, 'utf8'),
          `public ${kind} composition must preserve the exact CRLF bytes around the blank run`,
        );
        assert.deepStrictEqual(await fs.readFile(path.join(source, moduleRelativePath)), Buffer.from(sourceText, 'utf8'),
          'source bytes must remain unchanged');
        if (!isCfe) {
          assert.match(await readUtf8(target, 'CommonForms/Chooser/Ext/Form.xml'), /HealthyHandler/u,
            'the selected Form event pointer must be applied with the handler');
        }
      });
    });
  }

  test('uses the target CFE module as routine base when CF proves only the adopted owner', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseOwner: ExtensionCompareObjectFixture = { type: 'CommonModule', name: 'Shared', uuid: UUID.commonModule };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'CommonModule', name: 'Shared', uuid, belonging: 'Adopted', anchorUuid: UUID.commonModule,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>Module</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      const targetModule = [
        'Function LocalFeature() Export', '  If A Then', '    A = 1;', '  EndIf;',
        '  If B Then', '    B = 1;', '  EndIf;', '  Return 336;', 'EndFunction', '',
        'Procedure TargetOnly()', '  TargetValue = 1;', 'EndProcedure', '',
      ].join('\n');
      const sourceModule = [
        'Function LocalFeature() Export', '  If A Then', '    A = 1;', '  EndIf;',
        '  Try', '    LocalValue = 336;', '  Except', '    LocalValue = 0;', '  EndTry;',
        '  If B Then', '    B = 1;', '  EndIf;', '  Return 336;', 'EndFunction', '',
        '&После("BaseHook")', 'Procedure AddedAfter()', '  LocalValue = 1;', 'EndProcedure', '',
      ].join('\n');
      const baseScenarios = [
        {
          name: 'base method absent by CFE routine name',
          baseModule: [
            'Procedure Before()', '  BaseValue = -1;', 'EndProcedure',
            'Procedure BaseHook()', '  BaseValue = 1;', 'EndProcedure',
            'Procedure After()', '  BaseValue = 2;', 'EndProcedure', '',
          ].join('\n'),
        },
        {
          name: 'same-named CF routine is unrelated',
          baseModule: [
            'Procedure Before()', '  BaseValue = -1;', 'EndProcedure',
            'Function LocalFeature() Export', '  Return -1;', 'EndFunction',
            'Procedure BaseHook()', '  BaseValue = 1;', 'EndProcedure',
            'Procedure After()', '  BaseValue = 2;', 'EndProcedure', '',
          ].join('\n'),
        },
      ] as const;

      for (const scenario of baseScenarios) {
        const caseRoot = path.join(tempRoot, scenario.name.replace(/ /gu, '-'));
        const baseRoot = path.join(caseRoot, 'base-cf');
        const targetRoot = path.join(caseRoot, 'target-cfe');
        const sourceRoot = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(baseRoot, { name: 'Shared', objects: [baseOwner] });
        await writeDesignerConfiguration(targetRoot, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.commonModuleLocal)] });
        await writeDesignerConfiguration(sourceRoot, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogOther)] });
        const modulePath = 'CommonModules/Shared/Ext/Module.bsl';
        await writeCompareBytes(baseRoot, modulePath, scenario.baseModule);
        await writeCompareBytes(targetRoot, modulePath, targetModule);
        await writeCompareBytes(sourceRoot, modulePath, sourceModule);

        const compare = await openCompare(tempRoot, targetRoot, sourceRoot, {
          withRuntime: true,
          extensionBaseRoots: { left: baseRoot, right: baseRoot },
        });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('CommonModule.Shared'),
          );
          assert.ok(module, `${scenario.name}: paired adopted module must be projected`);
          const localFeature = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'LocalFeature');
          const targetOnly = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly');
          const addedAfter = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'AddedAfter');
          assert.ok(localFeature?.mergeable,
            `${scenario.name}: a safe insertion in a CFE-local routine must use the target CFE routine as its base: ${JSON.stringify(localFeature)}`);
          assert.strictEqual(targetOnly?.mergeable, false, 'an unselected target-only routine remains manual and retained');
          assert.ok(addedAfter?.mergeable, 'the independent interceptor still proves its real inherited CF method');

          const targetDescriptorBefore = await fs.readFile(path.join(targetRoot, 'CommonModules/Shared.xml'));
          const preview = await createPreview(compare.result, [localFeature!.id, addedAfter!.id]);
          await execute(compare.result, preview.previewId);
          const output = await readUtf8(targetRoot, modulePath);
          assert.match(output, /Try[\s\S]*LocalValue = 336;[\s\S]*Return 336;/u);
          assert.match(output, /Procedure TargetOnly\(\)/u, 'the target-only procedure is preserved');
          assert.match(output, /&После\("BaseHook"\)\s*Procedure AddedAfter\(\)/u);
          assert.deepStrictEqual(await fs.readFile(path.join(targetRoot, 'CommonModules/Shared.xml')), targetDescriptorBefore,
            'the adopted target UUID, anchor, and Extended state remain byte-identical');
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  for (const lineEnding of [
    { name: 'LF', value: '\n' },
    { name: 'CRLF', value: '\r\n' },
    { name: 'CR', value: '\r' },
  ]) {
    for (const withBom of [false, true]) {
      test(`keeps paired CFE routine candidates valid with ${lineEnding.name}${withBom ? ' and BOM' : ''}`, async () => {
        await withTempRoot((tempRoot) => runCfePairedRoutineEolScenario(tempRoot, lineEnding.value, withBom));
      });
    }
  }

  test('blocks a real target byte change after CFE routine comparison', async () => {
    await withTempRoot((tempRoot) => runCfePairedRoutineEolScenario(tempRoot, '\n', false, true));
  });

  test('copies an unpaired standard module as exact bytes without requiring routine parsing', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
      };
      const rawBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Процедура Broken(\n', 'utf8')]);
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeCompareBytes(source, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', rawBytes);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Ext_Products'),
        );
        assert.ok(module?.mergeable, 'the source-only module should be selectable as a whole-file copy');
        assert.strictEqual(module!.children.length, 0, 'an unpaired file must not be passed to the routine parser');
        const preview = await createPreview(compare.result, [module!.id]);
        await execute(compare.result, preview.previewId);
        const written = await fs.readFile(path.join(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl'));
        assert.deepStrictEqual(written, rawBytes, 'whole-file module copy must preserve BOM and invalid source bytes exactly');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('copies an unpaired adopted module with an atomic Extended PropertyState update', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const targetObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.catalogLocal, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const sourceObject: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Products', uuid: UUID.secondCatalog, belonging: 'Adopted', anchorUuid: UUID.catalog,
      };
      const moduleBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Procedure NewRoutine()\r\n  Value = 7;\r\nEndProcedure\r\n', 'utf8')]);
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [targetObject] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [sourceObject] });
      await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl', moduleBytes);
      const sourceDescriptorBefore = await fs.readFile(path.join(source, 'Catalogs/Products.xml'));

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        assert.ok(module?.mergeable, 'a source-only adopted module is active when its file exists even without an Extended marker');
        assert.strictEqual(module!.children.length, 0, 'unpaired adopted modules stay module-only');
        const preview = await createPreview(compare.result, [module!.id]);
        assert.strictEqual(preview.items.length, 2, 'module and target PropertyState are one preview transaction');
        await execute(compare.result, preview.previewId);

        const copied = await fs.readFile(path.join(target, 'Catalogs/Products/Ext/ObjectModule.bsl'));
        assert.deepStrictEqual(copied, moduleBytes, 'module bytes, including BOM and CRLF, are copied exactly');
        assert.deepStrictEqual(await fs.readFile(path.join(source, 'Catalogs/Products.xml')), sourceDescriptorBefore,
          'the source owner descriptor is never rewritten');
        const descriptor = await readUtf8(target, 'Catalogs/Products.xml');
        assert.match(descriptor, new RegExp(`<Catalog uuid="${UUID.catalogLocal}"`, 'u'));
        assert.match(descriptor, new RegExp(`<ExtendedConfigurationObject>${UUID.catalog}</ExtendedConfigurationObject>`, 'u'));
        const descriptorRoot = parseXmlDocument(descriptor).root;
        const descriptorObject = elementChildren(descriptorRoot).find((element) => element.localName === 'Catalog');
        const internalInfo = descriptorObject && elementChildren(descriptorObject).find((element) => element.localName === 'InternalInfo');
        const propertyState = internalInfo && elementChildren(internalInfo).find((element) => element.localName === 'PropertyState');
        assert.ok(propertyState, 'target owner gains one module PropertyState');
        const property = elementChildren(propertyState).find((element) => element.localName === 'Property');
        const state = elementChildren(propertyState).find((element) => element.localName === 'State');
        assert.strictEqual(property && textContent(property), 'ObjectModule');
        assert.strictEqual(state && textContent(state), 'Extended');
        assert.doesNotMatch(descriptor, new RegExp(UUID.secondCatalog, 'u'), 'source local UUID never replaces target identity');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps ChangeAndValidate proof-gated for routine and whole-owner selection', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
      };
      const targetText = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
      const sourceText = [
        'Procedure Existing()', '  Value = 1;', 'EndProcedure', '',
        '&ИзменениеИКонтроль("Commit")', 'Procedure CheckCommit()', '  Value = 2;', 'EndProcedure', '',
      ].join('\n');
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeCompareBytes(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', targetText);
      await writeCompareBytes(source, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', sourceText);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Ext_Products'),
        );
        const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
        assert.ok(check, 'ChangeAndValidate must still be represented for review');
        assert.strictEqual(check!.mergeable, false);
        assert.match(check!.mergeState?.reason ?? '', /доказательства базового BSL-модуля/u);
        const ownerId = mergeableTransferRowIds(compare.result)[0];
        assert.ok(ownerId, 'ordinary whole-owner route remains visible');
        const wholeOwner = await compare.result.workspace.createPreviewForNodeIds([ownerId]);
        assert.strictEqual(wholeOwner.ok, false, 'whole-owner transfer retains the global C&V preflight');
        if (!wholeOwner.ok) {
          assert.ok(wholeOwner.diagnostics.some((item) => item.suggestedAction?.includes('доказательства базового BSL-модуля')));
        }
      } finally {
        await compare.dispose();
      }
    });
  });

  test('merges proved adopted ChangeAndValidate routine with multiline signature, dollar escapes, BOM and CRLF', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      const baseModule = [
        'Procedure Commit(',
        '  Value,',
        '  Flag = False',
        ')',
        '  If Value = 1 Then',
        '    Result = "base";',
        '  EndIf;',
        '  Return;',
        'EndProcedure',
        '',
      ].join('\n');
      const targetModule = `\uFEFF${[
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit(',
        '  Value,',
        '  Flag = False',
        ')',
        '  If Value = 1 Then',
        '#Удаление',
        '    Result = "base";',
        '#КонецУдаления',
        '#Вставка',
        '    Result = "target";',
        '#КонецВставки',
        '  EndIf;',
        '  Return;',
        'EndProcedure',
        '',
        'Procedure TargetOnly()',
        '  Keep = True;',
        'EndProcedure',
        '',
      ].join('\r\n')}`;
      const sourceModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit(',
        '  Value,',
        '  Flag = False',
        ')',
        '  If Value = 1 Then',
        '#Удаление',
        '    Result = "base";',
        '#КонецУдаления',
        '#Вставка',
        '    Result = "source $$ $& end";',
        '#КонецВставки',
        '  EndIf;',
        '  Return;',
        'EndProcedure',
        '',
      ].join('\n');
      const modulePath = 'Catalogs/Products/Ext/ObjectModule.bsl';
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
      await writeCompareBytes(base, modulePath, baseModule);
      await writeCompareBytes(target, modulePath, targetModule);
      await writeCompareBytes(source, modulePath, sourceModule);
      const sourceBefore = await fs.readFile(path.join(source, modulePath));

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
        assert.ok(check?.mergeable, `proved adopted C&V routine must be mergeable: ${JSON.stringify(check)}`);
        const preview = await createPreview(compare.result, [check!.id]);
        await execute(compare.result, preview.previewId);

        const rawOutput = await fs.readFile(path.join(target, modulePath));
        const output = rawOutput.toString('utf8');
        assert.strictEqual(output.startsWith('\uFEFF'), true, 'target UTF-8 BOM must be preserved');
        assert.strictEqual(output.includes('\r\n') && !/(^|[^\r])\n|\r(?!\n)/u.test(output), true, 'target CRLF must be preserved');
        assert.match(output, /Result = "source \$\$ \$& end";/u, 'dollar sequences must be preserved verbatim without String.replace escaping');
        assert.doesNotMatch(output, /Result = "target";/u, 'old target C&V body must be replaced');
        assert.match(output, /Procedure TargetOnly\(\)/u, 'unselected target-only routine must be preserved');
        assert.deepStrictEqual(await fs.readFile(path.join(source, modulePath)), sourceBefore, 'source module bytes must remain untouched');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('composes adopted ChangeAndValidate replacement with ordinary routine and logical insertion in one write', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      const baseModule = [
        'Procedure Commit()',
        '  Value = 1;',
        '  Return;',
        'EndProcedure',
        '',
      ].join('\n');
      const targetModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 2;',
        '#КонецВставки',
        '  Return;',
        'EndProcedure',
        '',
        'Procedure LocalFeature()',
        '  If A Then',
        '    A = 1;',
        '  EndIf;',
        '  If B Then',
        '    B = 1;',
        '  EndIf;',
        'EndProcedure',
        '',
        'Procedure TargetOnly()',
        '  Keep = True;',
        'EndProcedure',
        '',
      ].join('\n');
      const sourceModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 3;',
        '#КонецВставки',
        '  Return;',
        'EndProcedure',
        '',
        'Procedure LocalFeature()',
        '  If A Then',
        '    A = 1;',
        '  EndIf;',
        '  Try',
        '    Inserted = 1;',
        '  Except',
        '    Inserted = 0;',
        '  EndTry;',
        '  If B Then',
        '    B = 1;',
        '  EndIf;',
        'EndProcedure',
        '',
        'Procedure SourceOnly()',
        '  Added = 1;',
        'EndProcedure',
        '',
      ].join('\n');
      const modulePath = 'Catalogs/Products/Ext/ObjectModule.bsl';
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
      await writeCompareBytes(base, modulePath, baseModule);
      await writeCompareBytes(target, modulePath, targetModule);
      await writeCompareBytes(source, modulePath, sourceModule);

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
        const logical = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'LocalFeature');
        const sourceOnly = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceOnly');
        assert.ok(check?.mergeable && logical?.mergeable && sourceOnly?.mergeable,
          `all three selections must be mergeable: ${JSON.stringify({ check, logical, sourceOnly })}`);

        const preview = await createPreview(compare.result, [check!.id, logical!.id, sourceOnly!.id]);
        const moduleWrites = preview.items.filter((item) =>
          (item.previewPath ?? '').replace(/\\/gu, '/').endsWith('Catalogs/Products/Ext/ObjectModule.bsl'));
        assert.strictEqual(moduleWrites.length, 1, 'C&V, logical insertion, and source-only routine must coalesce into one write');

        await execute(compare.result, preview.previewId);
        const output = await readUtf8(target, modulePath);
        assert.match(output, /Value = 3;/u);
        assert.doesNotMatch(output, /Value = 2;/u);
        assert.match(output, /Inserted = 1;/u);
        assert.match(output, /Procedure SourceOnly\(\)/u);
        assert.match(output, /Procedure TargetOnly\(\)/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps identical proved ChangeAndValidate routine equal and read-only', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      const baseModule = 'Procedure Commit()\n  Value = 1;\nEndProcedure\n';
      const controlledModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 2;',
        '#КонецВставки',
        'EndProcedure',
        '',
      ].join('\n');
      const modulePath = 'Catalogs/Products/Ext/ObjectModule.bsl';
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
      await writeCompareBytes(base, modulePath, baseModule);
      await writeCompareBytes(target, modulePath, controlledModule);
      await writeCompareBytes(source, modulePath, controlledModule);

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
        assert.ok(check, 'unchanged C&V routine must be visible');
        assert.strictEqual(check!.status, 'equal');
        assert.strictEqual(check!.mergeable, false, 'unchanged C&V routine must not be mergeable');
        assert.strictEqual(check!.mergeState?.state, 'readOnly', 'unchanged C&V routine must be readOnly');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks ChangeAndValidate on invalid PropertyState, interceptor collision, malformed markers, and ambiguous or missing base method', async () => {
    await withTempRoot(async (tempRoot) => {
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string, state = 'Extended'): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            `<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>${state}</xr:State></xr:PropertyState></InternalInfo>`),
        };
      };
      const standardBase = 'Procedure Commit()\n  Value = 1;\nEndProcedure\n';
      const validTarget = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 2;',
        '#КонецВставки',
        'EndProcedure',
        '',
      ].join('\n');
      const validSource = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 3;',
        '#КонецВставки',
        'EndProcedure',
        '',
      ].join('\n');
      const cases = [
        {
          name: 'invalid-target-state',
          targetState: 'Notify',
          baseModule: standardBase,
          targetModule: validTarget,
          sourceModule: validSource,
        },
        {
          name: 'source-collision',
          targetState: 'Extended',
          baseModule: standardBase,
          targetModule: validTarget,
          sourceModule: `${validSource}\n&ИзменениеИКонтроль("Commit")\nProcedure SecondCheck()\n#Удаление\n  Value = 1;\n#КонецУдаления\nEndProcedure\n`,
        },
        {
          name: 'target-collision',
          targetState: 'Extended',
          baseModule: standardBase,
          targetModule: `${validTarget}\n&ИзменениеИКонтроль("Commit")\nProcedure SecondCheck()\n#Удаление\n  Value = 1;\n#КонецУдаления\nEndProcedure\n`,
          sourceModule: validSource,
        },
        {
          name: 'malformed-markers',
          targetState: 'Extended',
          baseModule: standardBase,
          targetModule: validTarget,
          sourceModule: '&ИзменениеИКонтроль("Commit")\nProcedure CheckCommit()\n#Удаление\n  Value = 1;\nEndProcedure\n',
        },
        {
          name: 'missing-base-method',
          targetState: 'Extended',
          baseModule: 'Procedure Other()\n  Value = 1;\nEndProcedure\n',
          targetModule: validTarget,
          sourceModule: validSource,
        },
        {
          name: 'ambiguous-base-method',
          targetState: 'Extended',
          baseModule: `${standardBase}\n${standardBase}`,
          targetModule: validTarget,
          sourceModule: validSource,
        },
      ] as const;

      for (const item of cases) {
        const caseRoot = path.join(tempRoot, item.name);
        const base = path.join(caseRoot, 'base-cf');
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
        await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal, item.targetState)] });
        await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
        const modulePath = 'Catalogs/Products/Ext/ObjectModule.bsl';
        await writeCompareBytes(base, modulePath, item.baseModule);
        await writeCompareBytes(target, modulePath, item.targetModule);
        await writeCompareBytes(source, modulePath, item.sourceModule);

        const compare = await openCompare(tempRoot, target, source, {
          withRuntime: true,
          extensionBaseRoots: { left: base, right: base },
        });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
          );
          const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
          assert.strictEqual(Boolean(check?.mergeable), false, `${item.name}: C&V must stay blocked`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('rejects ChangeAndValidate execution on target, source, and base module drift before preview and after approval', async function (this: Mocha.Context) {
    this.timeout(120000);
    await withTempRoot(async (tempRoot) => {
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      const modulePath = 'Catalogs/Products/Ext/ObjectModule.bsl';
      const baseModule = 'Procedure Commit()\n  Value = 1;\nEndProcedure\n';
      const targetModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 2;',
        '#КонецВставки',
        'EndProcedure',
        '',
      ].join('\n');
      const sourceModule = [
        '&ИзменениеИКонтроль("Commit")',
        'Procedure CheckCommit()',
        '#Удаление',
        '  Value = 1;',
        '#КонецУдаления',
        '#Вставка',
        '  Value = 3;',
        '#КонецВставки',
        'EndProcedure',
        '',
      ].join('\n');

      for (const stage of ['beforePreview', 'afterApproval'] as const) {
        for (const drift of ['targetModule', 'sourceModule', 'baseModule'] as const) {
          const caseRoot = path.join(tempRoot, `${stage}-${drift}`);
          const base = path.join(caseRoot, 'base-cf');
          const target = path.join(caseRoot, 'target-cfe');
          const source = path.join(caseRoot, 'source-cfe');
          await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
          await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
          await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
          await writeCompareBytes(base, modulePath, baseModule);
          await writeCompareBytes(target, modulePath, targetModule);
          await writeCompareBytes(source, modulePath, sourceModule);

          const compare = await openCompare(tempRoot, target, source, {
            withRuntime: true,
            extensionBaseRoots: { left: base, right: base },
          });
          try {
            const module = collectNodes(compare.result.projection.root).find((node) =>
              node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
            );
            const check = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'CheckCommit');
            assert.ok(check?.mergeable, `${drift}/${stage}: C&V must initially be mergeable`);
            let previewId: string | undefined;
            if (stage === 'afterApproval') {
              const preview = await createPreview(compare.result, [check!.id]);
              previewId = preview.previewId;
              assert.strictEqual(compare.result.workspace.approvePreview(previewId).ok, true);
            }
            const targetBefore = await fs.readFile(path.join(target, modulePath));
            const driftRoot = drift === 'baseModule' ? base : drift === 'sourceModule' ? source : target;
            const prev = await readUtf8(driftRoot, modulePath);
            await writeCompareBytes(driftRoot, modulePath, `${prev}\n// drift\n`);

            if (stage === 'beforePreview') {
              const created = await compare.result.workspace.createPreviewForNodeIds([check!.id]);
              assert.strictEqual(created.ok, false, `${drift} drift before preview must block C&V`);
            } else {
              const executed = await compare.result.workspace.executeApprovedPreview(previewId!);
              assert.strictEqual(executed.ok, false, `${drift} drift after approval must block C&V`);
              if (drift !== 'targetModule') {
                assert.deepStrictEqual(await fs.readFile(path.join(target, modulePath)), targetBefore);
              }
            }
          } finally {
            await compare.dispose();
          }
        }
      }
    });
  });

  test('detects unpaired C&V in LF, CRLF and CR files while ignoring string and comment lookalikes', async () => {
    await withTempRoot(async (tempRoot) => {
      const lineEndings = [
        { name: 'lf', value: '\n' },
        { name: 'crlf', value: '\r\n' },
        { name: 'cr', value: '\r' },
      ] as const;
      for (const lineEnding of lineEndings) {
        for (const hasRealDecorator of [true, false]) {
          const caseRoot = path.join(tempRoot, `${lineEnding.name}-${hasRealDecorator ? 'real' : 'fake'}`);
          const target = path.join(caseRoot, 'target-cfe');
          const source = path.join(caseRoot, 'source-cfe');
          const owner = (comment: string): ExtensionCompareObjectFixture => ({
            type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
            propertiesXml: `<Comment>${comment}</Comment>`,
          });
          await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner('target')] });
          await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner('source')] });
          const eol = lineEnding.value;
          const sourceText = hasRealDecorator
            ? [
              'Procedure Existing()', '  Value = 1;', 'EndProcedure',
              '// C&V follows an ordinary routine and line comment',
              '&ИзменениеИКонтроль("Commit")', 'Procedure CheckCommit()', '  Value = 2;', 'EndProcedure', '',
            ].join(eol)
            : [
              'Procedure Existing()', '  Value = "&ИзменениеИКонтроль(""Fake"")";', 'EndProcedure',
              '// &ИзменениеИКонтроль("Comment")', '',
            ].join(eol);
          await writeCompareBytes(source, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', Buffer.from(sourceText, 'utf8'));

          const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
          try {
            const module = collectNodes(compare.result.projection.root).find((node) =>
              node.kind === 'bslModule' && node.id.includes('Catalog.Ext_Products'),
            );
            assert.ok(module, `${lineEnding.name}: unpaired module remains visible`);
            assert.strictEqual(module!.children.length, 0, `${lineEnding.name}: unpaired bytes must not invoke the routine parser`);
            assert.strictEqual(module!.mergeable, !hasRealDecorator,
              `${lineEnding.name}/${hasRealDecorator ? 'real C&V' : 'fake text'} must have the expected module-only gate`);
            const ownerId = mergeableTransferRowIds(compare.result).find((id) => id.includes('Catalog.Ext_Products'));
            assert.ok(ownerId, `${lineEnding.name}: the full-owner route remains available for preflight`);
            const wholeOwner = await compare.result.workspace.createPreviewForNodeIds([ownerId!]);
            assert.strictEqual(wholeOwner.ok, !hasRealDecorator,
              `${lineEnding.name}/${hasRealDecorator ? 'real C&V' : 'fake text'} must have the expected whole-owner gate`);
            if (hasRealDecorator && !wholeOwner.ok) {
              assert.ok(wholeOwner.diagnostics.some((item) => item.suggestedAction?.includes('доказательства базового BSL-модуля')));
            }
          } finally {
            await compare.dispose();
          }
        }
      }
    });
  });

  test('blocks malformed, duplicate, and foreign explicit PropertyState for an adopted module', async () => {
    await withTempRoot(async (tempRoot) => {
      const states = [
        {
          name: 'source-foreign', side: 'source' as const,
          xml: '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Notify</xr:State></xr:PropertyState>',
          reason: /состояние, отличное от Extended|PropertyState/u,
        },
        {
          name: 'source-duplicate', side: 'source' as const,
          xml: '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState>'
            + '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState>',
          reason: /PropertyState/u,
        },
        {
          name: 'target-malformed', side: 'target' as const,
          xml: '<xr:PropertyState><xr:Property>ObjectModule</xr:Property></xr:PropertyState>',
          reason: /PropertyState/u,
        },
      ];
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string, stateXml?: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return stateXml ? {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>', `${stateXml}</InternalInfo>`),
        } : fixture;
      };

      for (const testCase of states) {
        const caseRoot = path.join(tempRoot, testCase.name);
        const base = path.join(caseRoot, 'base-cf');
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const targetObject = adopted(UUID.catalogLocal, testCase.side === 'target' ? testCase.xml : undefined);
        const sourceObject = adopted(UUID.secondCatalog, testCase.side === 'source' ? testCase.xml : undefined);
        await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
        await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [targetObject] });
        await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [sourceObject] });
        await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure NewRoutine()\nEndProcedure\n');

        const compare = await openCompare(tempRoot, target, source, {
          extensionBaseRoots: { left: base, right: base },
        });
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
          );
          assert.ok(module, `${testCase.name}: unpaired module remains visible for diagnosis`);
          assert.strictEqual(module!.mergeable, false, `${testCase.name}: invalid explicit state must block transfer`);
          assert.match(module!.mergeState?.reason ?? '', testCase.reason, testCase.name);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('does not auto-add a second adopted interceptor for the same kind and base method', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => ({
        type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
      });
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
      await writeCompareBytes(target, 'Catalogs/Products/Ext/ObjectModule.bsl',
        '&Перед("Open")\nProcedure ExtA_Before()\n  Value = 1;\nEndProcedure\n');
      await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl',
        '&Перед("Open")\nProcedure ExtB_Before()\n  Value = 1;\nEndProcedure\n');

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        const incoming = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'ExtB_Before');
        assert.ok(incoming, 'incoming adopted interceptor remains visible for manual review');
        assert.strictEqual(incoming!.mergeable, false, 'same target method and decorator kind cannot create a second automatic interceptor');
        assert.match(incoming!.conflict?.message ?? '', /того же типа для этого базового метода/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks ambiguous source, target and bilateral interceptor identities independently', async () => {
    await withTempRoot(async (tempRoot) => {
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_Shared', uuid: UUID.commonModule, belonging: 'Own',
      };
      const eol = '\n';
      const safeTargetRoutine = [
        '&Перед("Open")', 'Procedure ExtA_Before()', '  If A Then', '    A = 1;', '  EndIf;', 'EndProcedure',
      ].join(eol);
      const ambiguousTargetRoutine = [
        '&Перед("Open")', 'Procedure ExtB_Before()', '  B = 1;', 'EndProcedure',
      ].join(eol);
      const safeIncomingInsertion = [
        '&Перед("Open")', 'Procedure ExtA_Before()', '  If A Then', '    A = 1;', '  EndIf;',
        '  Try', '    SourceValue = 2;', '  Except', '    SourceValue = 0;', '  EndTry;', 'EndProcedure',
      ].join(eol);
      const duplicateIncomingRoutine = [
        '&Перед("Open")', 'Procedure ExtB_Before()', '  IncomingValue = 2;', 'EndProcedure',
      ].join(eol);
      const independentIncomingRoutine = [
        '&После("Close")', 'Procedure ExtC_After()', '  IndependentValue = 3;', 'EndProcedure',
      ].join(eol);
      const cases = [
        {
          name: 'source', targetText: '',
          sourceText: [
            '&Перед("Open")', 'Procedure ExtA_Before()', '  A = 1;', 'EndProcedure',
            duplicateIncomingRoutine, independentIncomingRoutine, '',
          ].join(eol),
          blockedRoutines: ['ExtA_Before', 'ExtB_Before'],
        },
        {
          name: 'target', targetText: [safeTargetRoutine, ambiguousTargetRoutine, ''].join(eol),
          sourceText: [safeIncomingInsertion, independentIncomingRoutine, ''].join(eol),
          blockedRoutines: ['ExtA_Before'],
          matchedRoutineMustBeChanged: true,
        },
        {
          name: 'both', targetText: [safeTargetRoutine, ambiguousTargetRoutine, ''].join(eol),
          sourceText: [safeIncomingInsertion, duplicateIncomingRoutine, independentIncomingRoutine, ''].join(eol),
          blockedRoutines: ['ExtA_Before', 'ExtB_Before'],
        },
        {
          name: 'target conditional retained handler',
          targetText: [
            '#If Client Then', '&Перед("Open")', 'Procedure ExistingConditional()', '  ExistingValue = 1;',
            'EndProcedure', '#EndIf', '',
          ].join(eol),
          sourceText: [duplicateIncomingRoutine, independentIncomingRoutine, ''].join(eol),
          blockedRoutines: ['ExtB_Before'],
        },
      ] as const;

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.name);
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeCompareBytes(target, 'CommonModules/Ext_Shared/Ext/Module.bsl', scenario.targetText);
        await writeCompareBytes(source, 'CommonModules/Ext_Shared/Ext/Module.bsl', scenario.sourceText);

        const compare = await openCompare(tempRoot, target, source);
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('CommonModule'),
          );
          assert.ok(module, `${scenario.name}: paired CommonModule remains deeply compared`);
          for (const name of scenario.blockedRoutines) {
            const node: CompareTreeNode | undefined = module!.children.find((item) => item.kind === 'bslRoutine' && item.label === name);
            assert.ok(node, `${scenario.name}/${name} remains visible for manual resolution`);
            if ('matchedRoutineMustBeChanged' in scenario && scenario.matchedRoutineMustBeChanged && name === 'ExtA_Before') {
              assert.strictEqual(node!.status, 'changed', 'the target-side ambiguity covers a matched changed routine with a safe source insertion');
            }
            assert.strictEqual(node!.mergeable, false, `${scenario.name}/${name} must not auto-select an ambiguous semantic key`);
            assert.match(node!.conflict?.message ?? '', /перехватчик/u);
          }
          const independent = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'ExtC_After');
          assert.ok(independent?.mergeable, `${scenario.name}: an interceptor for another method stays independently selectable`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('does not logically merge changed interceptor routines from conditional contexts', async () => {
    await withTempRoot(async (tempRoot) => {
      const owner: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_Shared', uuid: UUID.commonModule, belonging: 'Own',
      };
      const ordinaryRoutine = [
        '&Перед("Open")', 'Procedure ExtA_Before()', '  If A Then', '    A = 1;', '  EndIf;', 'EndProcedure',
      ];
      const incomingRoutine = [
        '&Перед("Open")', 'Procedure ExtA_Before()', '  If A Then', '    A = 1;', '  EndIf;',
        '  Try', '    SourceValue = 2;', '  Except', '    SourceValue = 0;', '  EndTry;', 'EndProcedure',
      ];
      const cases = [
        { name: 'same context', targetContext: 'Client', sourceContext: 'Client' },
        { name: 'changed context', targetContext: 'Server', sourceContext: 'Client' },
      ] as const;

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.name.replace(/ /gu, '-'));
        const target = path.join(caseRoot, 'target-cfe');
        const source = path.join(caseRoot, 'source-cfe');
        const targetText = [
          `#If ${scenario.targetContext} Then`, ...ordinaryRoutine, '#EndIf', '',
        ].join('\n');
        const sourceText = [
          `#If ${scenario.sourceContext} Then`, ...incomingRoutine, '#EndIf', '',
          'Procedure PlainAdded()', '  Value = 2;', 'EndProcedure', '',
        ].join('\n');
        await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [owner] });
        await writeCompareBytes(target, 'CommonModules/Ext_Shared/Ext/Module.bsl', targetText);
        await writeCompareBytes(source, 'CommonModules/Ext_Shared/Ext/Module.bsl', sourceText);

        const compare = await openCompare(tempRoot, target, source);
        try {
          const module = collectNodes(compare.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('CommonModule'),
          );
          assert.ok(module, `${scenario.name}: paired module remains compared`);
          const changed = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'ExtA_Before');
          const independent = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'PlainAdded');
          assert.strictEqual(changed?.status, 'changed', `${scenario.name}: logical insertion is a changed matched routine`);
          assert.strictEqual(changed?.mergeable, false,
            `${scenario.name}: a changed interceptor inside conditional directives remains manual`);
          assert.ok(independent?.mergeable, `${scenario.name}: an ordinary routine outside directives remains selectable`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('adds an adopted ordinary routine with symmetric missing base modules and preserves target UUID', async () => {
    await withTempRoot(async (tempRoot) => {
      const base = path.join(tempRoot, 'base-cf');
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
      const adopted = (uuid: string): ExtensionCompareObjectFixture => {
        const fixture: ExtensionCompareObjectFixture = {
          type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
        };
        return {
          ...fixture,
          descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
            '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
        };
      };
      await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
      await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
      await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
      await writeCompareBytes(target, 'Catalogs/Products/Ext/ObjectModule.bsl',
        'Procedure TargetOnly()\n  Value = 1;\nEndProcedure\n');
      await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl',
        'Procedure SourceAdded()\n  Value = 2;\nEndProcedure\n');

      const compare = await openCompare(tempRoot, target, source, {
        withRuntime: true,
        extensionBaseRoots: { left: base, right: base },
      });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
        );
        const targetDescriptorBefore = await fs.readFile(path.join(target, 'Catalogs/Products.xml'));
        const sourceRoutine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceAdded');
        assert.ok(sourceRoutine?.mergeable,
          `ordinary source routine is allowed when both common-base module files are missing: ${JSON.stringify({ moduleConflict: module?.conflict, moduleState: module?.mergeState, routineConflict: sourceRoutine?.conflict, routineState: sourceRoutine?.mergeState })}`);

        const oneSidedBase = path.join(tempRoot, 'base-with-module');
        await fs.cp(base, oneSidedBase, { recursive: true, errorOnExist: true, force: false });
        await writeCompareBytes(oneSidedBase, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure BaseOnly()\nEndProcedure\n');
        const asymmetric = await openCompare(tempRoot, target, source, {
          extensionBaseRoots: { left: oneSidedBase, right: base },
        });
        try {
          const asymmetricModule = collectNodes(asymmetric.result.projection.root).find((node) =>
            node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
          );
          const asymmetricRoutine = asymmetricModule?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceAdded');
          assert.strictEqual(asymmetricRoutine?.mergeable, false,
            'one base module present and the other missing is not a symmetric missing-file proof');
          assert.match(asymmetricRoutine?.mergeState?.reason ?? '', /только в одной версии общей base/u);
        } finally {
          await asymmetric.dispose();
        }

        const preview = await createPreview(compare.result, [sourceRoutine!.id]);
        await execute(compare.result, preview.previewId);

        const output = await readUtf8(target, 'Catalogs/Products/Ext/ObjectModule.bsl');
        assert.match(output, /Procedure SourceAdded\(\)/u);
        assert.match(output, /Procedure TargetOnly\(\)/u);
        const descriptor = await readUtf8(target, 'Catalogs/Products.xml');
        assert.match(descriptor, new RegExp(`<Catalog uuid="${UUID.catalogLocal}"`, 'u'));
        assert.deepStrictEqual(await fs.readFile(path.join(target, 'Catalogs/Products.xml')), targetDescriptorBefore,
          'a paired module with existing Extended state leaves target owner XML byte-identical');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('rejects stale CFE BSL root, owner, base-module, source-module and target-module witnesses at both stages', async function (this: Mocha.Context) {
    this.timeout(180000);
    await withTempRoot(async (tempRoot) => {
      const driftKinds = ['root', 'owner', 'baseModule', 'sourceModule', 'targetModule'] as const;
      for (const stage of ['beforePreview', 'afterApproval'] as const) {
        for (const drift of driftKinds) {
          const caseRoot = path.join(tempRoot, `${stage}-${drift}`);
          const base = path.join(caseRoot, 'base-cf');
          const target = path.join(caseRoot, 'target-cfe');
          const source = path.join(caseRoot, 'source-cfe');
          const baseObject: ExtensionCompareObjectFixture = { type: 'Catalog', name: 'Products', uuid: UUID.catalog };
          const adopted = (uuid: string): ExtensionCompareObjectFixture => {
            const fixture: ExtensionCompareObjectFixture = {
              type: 'Catalog', name: 'Products', uuid, belonging: 'Adopted', anchorUuid: UUID.catalog,
            };
            return {
              ...fixture,
              descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
                '<xr:PropertyState><xr:Property>ObjectModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
            };
          };
          await writeDesignerConfiguration(base, { name: 'Shared', objects: [baseObject] });
          await writeDesignerConfiguration(target, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogLocal)] });
          await writeDesignerConfiguration(source, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.secondCatalog)] });
          await writeCompareBytes(base, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure BaseRoutine()\nEndProcedure\n');
          await writeCompareBytes(target, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure TargetOnly()\nEndProcedure\n');
          await writeCompareBytes(source, 'Catalogs/Products/Ext/ObjectModule.bsl', 'Procedure SourceAdded()\nEndProcedure\n');

          const compare = await openCompare(tempRoot, target, source, {
            withRuntime: true,
            extensionBaseRoots: { left: base, right: base },
          });
          try {
            const module = collectNodes(compare.result.projection.root).find((node) =>
              node.kind === 'bslModule' && node.id.includes('Catalog.Products'),
            );
            const routine = module?.children.find((node) => node.kind === 'bslRoutine' && node.label === 'SourceAdded');
            assert.ok(routine?.mergeable, `${drift}/${stage} fixture must produce a routine candidate`);

            let previewId: string | undefined;
            if (stage === 'afterApproval') {
              const preview = await createPreview(compare.result, [routine!.id]);
              previewId = preview.previewId;
              const approved = compare.result.workspace.approvePreview(previewId);
              assert.strictEqual(approved.ok, true, `${drift} preview should approve before the induced drift`);
            }
            const relativePath = drift === 'root' ? 'Configuration.xml'
              : drift === 'owner' ? 'Catalogs/Products.xml'
                : 'Catalogs/Products/Ext/ObjectModule.bsl';
            const rootPath = drift === 'baseModule' ? base
              : drift === 'sourceModule' ? source
                : target;
            const previous = await readUtf8(rootPath, relativePath);
            await writeCompareBytes(rootPath, relativePath, `${previous}\n`);

            if (stage === 'beforePreview') {
              const created = await compare.result.workspace.createPreviewForNodeIds([routine!.id]);
              assert.strictEqual(created.ok, false, `${drift} drift before preview must invalidate the candidate`);
            } else {
              const executed = await compare.result.workspace.executeApprovedPreview(previewId!);
              assert.strictEqual(executed.ok, false, `${drift} drift after approval must invalidate execution`);
            }
          } finally {
            await compare.dispose();
          }
        }
      }
    });
  });

  test('keeps decorator and procedure atomic, blocks conditional additions, and ignores fake decorator text', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target-cfe');
      const source = path.join(tempRoot, 'source-cfe');
      const object: ExtensionCompareObjectFixture = {
        type: 'Catalog', name: 'Ext_Products', uuid: UUID.catalog, belonging: 'Own',
      };
      const targetText = ['Procedure Existing()', '  Value = 1;', 'EndProcedure', ''].join('\n');
      const sourceText = [
        '// &Перед("FakeComment")',
        'Procedure Existing()', '  Value = 1;', 'EndProcedure', '',
        'Procedure PlainAdded()', '  Value = "&После(""FakeString"")";', 'EndProcedure', '',
        '&Перед("Commit")', '// &После("FakeBetween")',
        'Procedure DecoratedAdded()', '  Value = 2;', 'EndProcedure', '',
        '&После("Commit")', 'Procedure AfterAdded()', '  Value = 4;', 'EndProcedure', '',
        '&Вместо("Commit")', 'Procedure InsteadAdded()', '  Value = 5;', 'EndProcedure', '',
        '#If Client Then', '&После("Commit")',
        'Procedure ConditionalAdded()', '  Value = 3;', 'EndProcedure', '#EndIf', '',
      ].join('\n');
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeCompareBytes(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', targetText);
      await writeCompareBytes(source, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl', sourceText);

      const compare = await openCompare(tempRoot, target, source, { withRuntime: true });
      try {
        const module = collectNodes(compare.result.projection.root).find((node) =>
          node.kind === 'bslModule' && node.id.includes('Catalog.Ext_Products'),
        );
        assert.ok(module, 'paired ObjectModule should expose all routine choices');
        const plain = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'PlainAdded');
        const decorated = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'DecoratedAdded');
        const after = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'AfterAdded');
        const instead = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'InsteadAdded');
        const conditional = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'ConditionalAdded');
        assert.ok(plain?.mergeable, 'ordinary independent procedure remains selectable');
        assert.ok(decorated?.mergeable && after?.mergeable && instead?.mergeable,
          `Before, After, and Instead decorators are selected with their procedures as atomic ranges: ${JSON.stringify({
            decorated: { mergeable: decorated?.mergeable, conflict: decorated?.conflict },
            after: { mergeable: after?.mergeable, conflict: after?.conflict },
            instead: { mergeable: instead?.mergeable, conflict: instead?.conflict },
          })}`);
        assert.strictEqual(conditional?.mergeable, false, 'conditional routine cannot be copied without its wrapper');

        const preview = await createPreview(compare.result, [plain!.id, decorated!.id, after!.id, instead!.id]);
        await execute(compare.result, preview.previewId);
        const materialized = await readUtf8(target, 'Catalogs/Ext_Products/Ext/ObjectModule.bsl');
        assert.match(materialized, /&Перед\("Commit"\)\s*\/\/ &После\("FakeBetween"\)\s*Procedure DecoratedAdded\(\)/u);
        assert.match(materialized, /&После\("Commit"\)\s*Procedure AfterAdded\(\)/u);
        assert.match(materialized, /&Вместо\("Commit"\)\s*Procedure InsteadAdded\(\)/u);
        assert.match(materialized, /Value = "&После\(""FakeString""\)";/u,
          'string text remains part of the selected routine body');
        assert.match(materialized, /\/\/ &После\("FakeBetween"\)/u,
          'the intervening comment remains inside the copied decorator/procedure envelope');
        assert.doesNotMatch(materialized, /FakeComment/u,
          'a comment before an existing procedure is not treated as a new decorator range');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('unsupported CFE markers, markerless manifest-known roots and unknown formats never fall back to CF merge', async () => {
    await withTempRoot(async (tempRoot) => {
      const cases: Array<{
        name: string;
        left: ExtensionCompareConfigurationFixture;
        right: ExtensionCompareConfigurationFixture;
        extensionBaseRoots?: ConfigurationCompareInput['extensionBaseRoots'];
      }> = [
        {
          name: 'unknown purpose',
          left: { purpose: 'FuturePurpose' },
          right: {},
        },
        {
          name: 'missing CFE root ownership marker',
          left: { purpose: 'Customization', rootObjectBelonging: null },
          right: {},
        },
        {
          name: 'invalid CFE root ownership marker',
          left: { purpose: 'Customization', rootObjectBelonging: 'Own' },
          right: {},
        },
        {
          name: 'manifest-known markerless CFE',
          left: {},
          right: {},
          extensionBaseRoots: { left: path.join(tempRoot, 'markerless-base') },
        },
        {
          name: 'unknown Designer format',
          left: { purpose: 'Customization', version: '2.22' },
          right: { version: '2.22' },
        },
        {
          name: 'EDT-style extension marker',
          left: { purpose: 'Customization', version: 'EDT' },
          right: { version: 'EDT' },
        },
      ];

      for (const scenario of cases) {
        const caseRoot = path.join(tempRoot, scenario.name.replace(/ /gu, '-'));
        const left = path.join(caseRoot, 'left');
        const right = path.join(caseRoot, 'right');
        const base = scenario.extensionBaseRoots?.left;
        if (base) {
          await writeDesignerConfiguration(base);
        }
        await writeDesignerConfiguration(left, scenario.left);
        await writeDesignerConfiguration(right, scenario.right);
        const compare = await openCompare(tempRoot, left, right, {
          extensionBaseRoots: scenario.extensionBaseRoots,
        });
        try {
          assertBlocked(compare.result, scenario.name);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('same-root and overlapping comparison roots are blocked', async () => {
    await withTempRoot(async (tempRoot) => {
      const same = path.join(tempRoot, 'same-cfe');
      await writeDesignerConfiguration(same, { purpose: 'Customization' });
      const sameRootCompare = await openCompare(tempRoot, same, same);
      try {
        assertBlocked(sameRootCompare.result, 'same comparison root');
      } finally {
        await sameRootCompare.dispose();
      }

      const left = path.join(tempRoot, 'overlap-left');
      const right = path.join(left, 'nested-right');
      await writeDesignerConfiguration(left, { purpose: 'Customization' });
      await writeDesignerConfiguration(right, { purpose: 'AddOn' });
      const overlapCompare = await openCompare(tempRoot, left, right);
      try {
        assertBlocked(overlapCompare.result, 'nested comparison roots');
      } finally {
        await overlapCompare.dispose();
      }
    });
  });
});

interface OpenCompareOptions extends Pick<ConfigurationCompareInput, 'extensionBaseRoots'> {
  withRuntime?: boolean;
}

interface OpenCompareHandle {
  result: ConfigurationCompareResult;
  dispose(): Promise<void>;
}

async function runCfePairedRoutineEolScenario(
  tempRoot: string,
  eol: string,
  withBom: boolean,
  mutateTargetAfterCompare = false,
): Promise<void> {
  const baseRoot = path.join(tempRoot, 'base-cf');
  const targetRoot = path.join(tempRoot, 'target-cfe');
  const sourceRoot = path.join(tempRoot, 'source-cfe');
  const baseOwner: ExtensionCompareObjectFixture = { type: 'CommonModule', name: 'Shared', uuid: UUID.commonModule };
  const adopted = (uuid: string): ExtensionCompareObjectFixture => {
    const fixture: ExtensionCompareObjectFixture = {
      type: 'CommonModule', name: 'Shared', uuid, belonging: 'Adopted', anchorUuid: UUID.commonModule,
    };
    return {
      ...fixture,
      descriptorXml: metadataObjectXml(fixture, '2.20').replace('</InternalInfo>',
        '<xr:PropertyState><xr:Property>Module</xr:Property><xr:State>Extended</xr:State></xr:PropertyState></InternalInfo>'),
    };
  };
  const targetText = [
    'Function LocalFeature() Export', '  If A Then', '    A = 1;', '  EndIf;',
    '  If B Then', '    B = 1;', '  EndIf;', '  Return 336;', 'EndFunction', '',
    'Procedure TargetOnly()', '  TargetValue = 1;', 'EndProcedure', '',
  ].join('\n');
  const sourceText = [
    'Function LocalFeature() Export', '  If A Then', '    A = 1;', '  EndIf;',
    '  Try', '    LocalValue = 336;', '  Except', '    LocalValue = 0;', '  EndTry;',
    '  If B Then', '    B = 1;', '  EndIf;', '  Return 336;', 'EndFunction', '',
    '&После("BaseHook")', '// attached interceptor comment', 'Procedure AddedAfter()', '  LocalValue = 1;', 'EndProcedure', '',
  ].join('\n');
  const baseText = [
    'Procedure BaseHook() Export', '  BaseValue = 1;', 'EndProcedure', '',
  ].join('\n');
  const toBytes = (source: string): Buffer => {
    const encoded = Buffer.from(source.replace(/\n/gu, eol), 'utf8');
    return withBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), encoded]) : encoded;
  };
  const modulePath = 'CommonModules/Shared/Ext/Module.bsl';
  await writeDesignerConfiguration(baseRoot, { name: 'Shared', objects: [baseOwner] });
  await writeDesignerConfiguration(targetRoot, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.commonModuleLocal)] });
  await writeDesignerConfiguration(sourceRoot, { name: 'Shared', purpose: 'Customization', objects: [adopted(UUID.catalogOther)] });
  await writeCompareBytes(baseRoot, modulePath, toBytes(baseText));
  await writeCompareBytes(targetRoot, modulePath, toBytes(targetText));
  await writeCompareBytes(sourceRoot, modulePath, toBytes(sourceText));

  const compare = await openCompare(tempRoot, targetRoot, sourceRoot, {
    withRuntime: true,
    extensionBaseRoots: { left: baseRoot, right: baseRoot },
  });
  try {
    const module = collectNodes(compare.result.projection.root).find((node) =>
      node.kind === 'bslModule' && node.id.includes('CommonModule.Shared'),
    );
    assert.ok(module, 'paired adopted module must be projected');
    const localFeature = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'LocalFeature');
    const targetOnly = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'TargetOnly');
    const addedAfter = module!.children.find((node) => node.kind === 'bslRoutine' && node.label === 'AddedAfter');
    assert.ok(localFeature?.mergeable,
      `${eol === '\r' ? 'CR' : eol === '\r\n' ? 'CRLF' : 'LF'}${withBom ? '+BOM' : ''}: CFE logical insertion must remain selectable: ${JSON.stringify(localFeature)}`);
    assert.strictEqual(targetOnly?.mergeable, false, 'target-only routine remains a manual, retained row');
    assert.ok(addedAfter?.mergeable, 'independent interceptor to the proven inherited method is selectable');

    if (mutateTargetAfterCompare) {
      await writeCompareBytes(targetRoot, modulePath, toBytes(targetText.replace('A = 1;', 'A = 9;')));
      const preview = await compare.result.workspace.createPreviewForNodeIds([localFeature!.id, addedAfter!.id]);
      assert.strictEqual(preview.ok, false, 'a real target byte change after compare must block preview');
      if (!preview.ok) {
        assert.ok(preview.diagnostics.some((item) => item.code === 'EXTENSION_BSL_PREVIEW_BLOCKED'
          && item.suggestedAction?.includes('Целевой BSL-модуль изменился после сравнения')),
        JSON.stringify(preview.diagnostics));
      }
      return;
    }

    const targetDescriptorBefore = await fs.readFile(path.join(targetRoot, 'CommonModules/Shared.xml'));
    const preview = await createPreview(compare.result, [localFeature!.id, addedAfter!.id]);
    await execute(compare.result, preview.previewId);
    const outputBytes = await fs.readFile(path.join(targetRoot, modulePath));
    const output = outputBytes.toString('utf8');
    assert.strictEqual(outputBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), withBom, 'BOM state must be preserved.');
    const withoutCrlf = output.replace(/\r\n/gu, '');
    if (eol === '\r') {
      assert.ok(output.includes('\r') && !output.includes('\n'), 'CR-only target line endings must be preserved.');
    } else if (eol === '\n') {
      assert.ok(output.includes('\n') && !output.includes('\r'), 'LF target line endings must be preserved.');
    } else {
      assert.ok(output.includes('\r\n') && !withoutCrlf.includes('\r') && !withoutCrlf.includes('\n'), 'CRLF target line endings must be preserved.');
    }
    assert.match(output, /Try[\s\S]*LocalValue = 336;[\s\S]*Return 336;/u, 'safe logical insertion survives composition');
    assert.match(output, /Procedure TargetOnly\(\)/u, 'target-only routine is preserved');
    assert.match(output, /&После\("BaseHook"\)[\s\S]*Procedure AddedAfter\(\)/u, 'independent interceptor is added');
    assert.match(output, /&После\("BaseHook"\)[\s\S]*\/\/ attached interceptor comment/u, 'comment inside the interceptor envelope is retained atomically');
    assert.deepStrictEqual(await fs.readFile(path.join(targetRoot, 'CommonModules/Shared.xml')), targetDescriptorBefore,
      'adopted target UUID, anchor, and Extended state remain unchanged');
  } finally {
    await compare.dispose();
  }
}

async function openCompare(
  tempRoot: string,
  leftRootPath: string,
  rightRootPath: string,
  options: OpenCompareOptions = {},
): Promise<OpenCompareHandle> {
  const runtime = options.withRuntime
    ? await createMergeMutationTestRuntime(leftRootPath)
    : undefined;
  try {
    const result = await buildConfigurationCompare({
      leftRootPath,
      rightRootPath,
      backupRootPath: path.join(tempRoot, 'backups'),
      extensionBaseRoots: options.extensionBaseRoots,
      mutationEngine: runtime?.engine,
      configurationId: runtime?.configurationId,
    });
    let disposed = false;
    return {
      result,
      dispose: async () => {
        if (disposed) {
          return;
        }
        disposed = true;
        result.workspace.dispose();
        await runtime?.coordinator.dispose();
      },
    };
  } catch (error) {
    await runtime?.coordinator.dispose();
    throw error;
  }
}

async function writeAdoptedProjectionConfiguration(
  rootPath: string,
  fixture: ExtensionCompareConfigurationFixture,
): Promise<void> {
  await writeDesignerConfiguration(rootPath, fixture);
  const configurationPath = path.join(rootPath, 'Configuration.xml');
  const xml = await fs.readFile(configurationPath, 'utf8');
  const qualified = xml.replace('<MetaDataObject ', '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" ');
  assert.notStrictEqual(qualified, xml, 'the adopted projection fixture must qualify Configuration.xml in MDClasses');
  await fs.writeFile(configurationPath, qualified, 'utf8');
}

interface NestedOwnFormFixtureOptions {
  readonly ownParent?: boolean;
  readonly sourceParentUuid?: string;
  readonly sourceParentAdopted?: boolean;
  readonly parentType?: ExtensionCompareRootType;
  readonly parentName?: string;
  readonly formName?: string;
  readonly targetFormName?: string;
  readonly sourceFormName?: string;
  readonly targetFormUuid?: string;
  readonly sourceFormUuid?: string;
  readonly targetAnchorUuid?: string;
  readonly sourceAnchorUuid?: string;
  readonly targetChildObjects?: string;
  readonly sourceChildObjects?: string;
  readonly baseChildObjects?: string;
  readonly targetFormXml?: string;
  readonly sourceFormXml?: string;
  readonly targetModule?: string | Buffer | null;
  readonly sourceModule?: string | Buffer | null;
  readonly sourceParentObjectModule?: string | Buffer;
}

interface NestedOwnFormFixturePaths {
  readonly target: string;
  readonly source: string;
  readonly targetBase: string;
  readonly sourceBase: string;
  readonly ownerFolder: string;
  readonly ownerDescriptor: string;
  readonly formName: string;
  readonly formDescriptor: string;
  readonly formXml: string;
  readonly module: string;
  readonly sourceFormDescriptor: string;
  readonly sourceFormXml: string;
  readonly sourceModule: string;
  readonly baseFormDescriptor: string;
}

async function writeNestedOwnFormFixture(
  caseRoot: string,
  options: NestedOwnFormFixtureOptions = {},
): Promise<NestedOwnFormFixturePaths> {
  const parentType = options.parentType ?? 'Catalog';
  const defaultNames: Partial<Record<ExtensionCompareRootType, string>> = { Catalog: 'Products', Document: 'Sales', DataProcessor: 'Worker' };
  const parentName = options.parentName ?? defaultNames[parentType] ?? 'Example';
  const formName = options.formName ?? 'Nested';
  const targetFormName = options.targetFormName ?? formName;
  const sourceFormName = options.sourceFormName ?? formName;
  const parentDescriptor = getMetadataTypeDescriptorByRootTag(parentType);
  if (!parentDescriptor) { throw new Error(`Unknown fixture parent type ${parentType}`); }
  const folderName = parentDescriptor.designerFolder;
  const ownerFolder = `${folderName}/${parentName}`;
  const paths = {
    target: path.join(caseRoot, 'target-cfe'),
    source: path.join(caseRoot, 'source-cfe'),
    targetBase: path.join(caseRoot, 'target-base-cf'),
    sourceBase: path.join(caseRoot, 'source-base-cf'),
  };
  const baseUuid = UUID.catalog;
  const targetUuid = UUID.catalogLocal;
  const sourceUuid = UUID.catalogOther;
  const targetRegistration = `<Form>${targetFormName}</Form>`;
  const sourceRegistration = `<Form>${sourceFormName}</Form>`;
  const baseOwner: ExtensionCompareObjectFixture = {
    type: parentType, name: parentName, uuid: baseUuid, childObjectsXml: options.baseChildObjects ?? '',
  };
  const targetOwner: ExtensionCompareObjectFixture = {
    ...baseOwner, uuid: options.ownParent ? baseUuid : targetUuid, ...(options.ownParent ? {} : { belonging: 'Adopted' as const, anchorUuid: options.targetAnchorUuid ?? baseUuid }),
    childObjectsXml: options.targetChildObjects ?? targetRegistration,
  };
  const sourceOwner: ExtensionCompareObjectFixture = {
    ...baseOwner, uuid: options.ownParent ? options.sourceParentUuid ?? baseUuid : sourceUuid,
    ...(options.ownParent && !options.sourceParentAdopted ? {} : { belonging: 'Adopted' as const, anchorUuid: options.sourceAnchorUuid ?? baseUuid }),
    childObjectsXml: options.sourceChildObjects ?? sourceRegistration,
  };
  const descriptor = (uuid: string, name: string): string =>
    `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="${uuid}"><Properties><Name>${name}</Name></Properties></Form></MetaDataObject>`;
  const formXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
  const modulePath = `${ownerFolder}/Forms/${targetFormName}/Ext/Form/Module.bsl`;
  const sourceModulePath = `${ownerFolder}/Forms/${sourceFormName}/Ext/Form/Module.bsl`;
  const targetModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n\nProcedure TargetOnly()\n  Keep = 1;\nEndProcedure\n';
  const sourceModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n\nProcedure Added()\n  Incoming = 1;\nEndProcedure\n';

  if (!options.ownParent) {
  await writeAdoptedProjectionConfiguration(paths.targetBase, {
    name: 'Shared configuration', objects: [mdClassesFixture(baseOwner)],
  });
  await writeAdoptedProjectionConfiguration(paths.sourceBase, {
    name: 'Shared configuration', objects: [mdClassesFixture(baseOwner)],
  });
  await fs.copyFile(path.join(paths.targetBase, 'Configuration.xml'), path.join(paths.sourceBase, 'Configuration.xml'));
  await fs.copyFile(path.join(paths.targetBase, `${ownerFolder}.xml`), path.join(paths.sourceBase, `${ownerFolder}.xml`));
  }
  await writeAdoptedProjectionConfiguration(paths.target, {
    purpose: 'Customization', objects: [
      mdClassesFixture(targetOwner),
    ],
  });
  await writeAdoptedProjectionConfiguration(paths.source, {
    purpose: 'Customization', objects: [mdClassesFixture(sourceOwner)],
  });
  await fs.copyFile(path.join(paths.target, 'Configuration.xml'), path.join(paths.source, 'Configuration.xml'));
  const formDescriptor = `${ownerFolder}/Forms/${targetFormName}.xml`;
  const sourceFormDescriptor = `${ownerFolder}/Forms/${sourceFormName}.xml`;
  const formXmlPath = `${ownerFolder}/Forms/${targetFormName}/Ext/Form.xml`;
  const sourceFormXmlPath = `${ownerFolder}/Forms/${sourceFormName}/Ext/Form.xml`;
  await writeCompareBytes(paths.target, formDescriptor, descriptor(
    options.targetFormUuid ?? '99999999-9999-4999-8999-999999999999', targetFormName,
  ));
  await writeCompareBytes(paths.source, sourceFormDescriptor, descriptor(
    options.sourceFormUuid ?? '99999999-9999-4999-8999-999999999999', sourceFormName,
  ));
  await writeCompareBytes(paths.target, formXmlPath, options.targetFormXml ?? formXml);
  await writeCompareBytes(paths.source, sourceFormXmlPath, options.sourceFormXml ?? formXml);
  if (options.targetModule !== null) {
    await writeCompareBytes(paths.target, modulePath, options.targetModule ?? targetModule);
  }
  if (options.sourceModule !== null) {
    await writeCompareBytes(paths.source, sourceModulePath, options.sourceModule ?? sourceModule);
  }
  if (options.sourceParentObjectModule !== undefined) {
    await writeCompareBytes(paths.source, `${ownerFolder}/Ext/ObjectModule.bsl`, options.sourceParentObjectModule);
  }
  if (options.baseChildObjects?.includes(`<Form>${formName}</Form>`)) {
    const baseFormDescriptor = `${ownerFolder}/Forms/${formName}.xml`;
    const baseFormXml = `${ownerFolder}/Forms/${formName}/Ext/Form.xml`;
    const baseForm = descriptor('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', formName);
    await writeCompareBytes(paths.targetBase, baseFormDescriptor, baseForm);
    await writeCompareBytes(paths.targetBase, baseFormXml, formXml);
    await writeCompareBytes(paths.sourceBase, baseFormDescriptor, baseForm);
    await writeCompareBytes(paths.sourceBase, baseFormXml, formXml);
  }
  return {
    ...paths,
    ownerFolder,
    ownerDescriptor: `${ownerFolder}.xml`,
    formName: targetFormName,
    formDescriptor,
    formXml: formXmlPath,
    module: modulePath,
    sourceFormDescriptor,
    sourceFormXml: sourceFormXmlPath,
    sourceModule: sourceModulePath,
    baseFormDescriptor: `${ownerFolder}/Forms/${formName}.xml`,
  };
}

async function addNestedOwnFormSibling(
  fixture: NestedOwnFormFixturePaths,
  formName: string,
): Promise<{ readonly module: string; readonly moduleId: string }> {
  for (const root of [fixture.target, fixture.source]) {
    const ownerPath = path.join(root, fixture.ownerDescriptor);
    const ownerXml = await fs.readFile(ownerPath, 'utf8');
    const updatedOwnerXml = ownerXml.replace('</ChildObjects>', `<Form>${formName}</Form></ChildObjects>`);
    assert.notStrictEqual(updatedOwnerXml, ownerXml, `${root}: owner descriptor must contain ChildObjects`);
    await fs.writeFile(ownerPath, updatedOwnerXml, 'utf8');
  }

  const descriptorPath = `${fixture.ownerFolder}/Forms/${formName}.xml`;
  const formXmlPath = `${fixture.ownerFolder}/Forms/${formName}/Ext/Form.xml`;
  const modulePath = `${fixture.ownerFolder}/Forms/${formName}/Ext/Form/Module.bsl`;
  const formDescriptor = `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Form uuid="88888888-8888-4888-8888-888888888888"><Properties><Name>${formName}</Name></Properties></Form></MetaDataObject>`;
  const formXml = '<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" version="2.20"><Attributes/><Commands/><Parameters/><ChildItems/></Form>';
  const targetModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n';
  const sourceModule = 'Procedure Existing()\n  Value = 1;\nEndProcedure\n\nProcedure HealthyAdded()\n  Value = 2;\nEndProcedure\n';
  for (const root of [fixture.target, fixture.source]) {
    await writeCompareBytes(root, descriptorPath, formDescriptor);
    await writeCompareBytes(root, formXmlPath, formXml);
  }
  await writeCompareBytes(fixture.target, modulePath, targetModule);
  await writeCompareBytes(fixture.source, modulePath, sourceModule);
  return { module: modulePath, moduleId: `Catalog.Products.Form.${formName}.FormModule` };
}

type NestedOwnFormDriftId =
  | 'target-form-descriptor' | 'source-form-descriptor'
  | 'target-owner-descriptor' | 'source-owner-descriptor'
  | 'target-base-owner' | 'source-base-owner'
  | 'target-base-form-appears' | 'source-base-form-appears'
  | 'target-config' | 'source-config' | 'target-base-config' | 'source-base-config'
  | 'target-module' | 'source-module';

function nestedOwnFormDriftCase(
  fixture: NestedOwnFormFixturePaths,
  driftId: NestedOwnFormDriftId,
): { readonly root: 'target' | 'source' | 'targetBase' | 'sourceBase'; readonly relativePath: string; readonly appears?: true } {
  switch (driftId) {
    case 'target-form-descriptor': return { root: 'target', relativePath: fixture.formDescriptor };
    case 'source-form-descriptor': return { root: 'source', relativePath: fixture.formDescriptor };
    case 'target-owner-descriptor': return { root: 'target', relativePath: fixture.ownerDescriptor };
    case 'source-owner-descriptor': return { root: 'source', relativePath: fixture.ownerDescriptor };
    case 'target-base-owner': return { root: 'targetBase', relativePath: fixture.ownerDescriptor };
    case 'source-base-owner': return { root: 'sourceBase', relativePath: fixture.ownerDescriptor };
    case 'target-base-form-appears': return { root: 'targetBase', relativePath: fixture.baseFormDescriptor, appears: true };
    case 'source-base-form-appears': return { root: 'sourceBase', relativePath: fixture.baseFormDescriptor, appears: true };
    case 'target-config': return { root: 'target', relativePath: 'Configuration.xml' };
    case 'source-config': return { root: 'source', relativePath: 'Configuration.xml' };
    case 'target-base-config': return { root: 'targetBase', relativePath: 'Configuration.xml' };
    case 'source-base-config': return { root: 'sourceBase', relativePath: 'Configuration.xml' };
    case 'target-module': return { root: 'target', relativePath: fixture.module };
    case 'source-module': return { root: 'source', relativePath: fixture.module };
  }
}

async function withTempRoot<T>(callback: (tempRoot: string) => Promise<T>): Promise<T> {
  const tempRoot = await createExtensionCompareTempRoot();
  try {
    return await callback(tempRoot);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function withPlatform<T>(platform: NodeJS.Platform, callback: () => T | Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  try {
    return await callback();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

function indexedSidecarOwner(
  sourceId: string,
  side: 'left' | 'right',
  sidecarFiles: ExtensionIndexedObject['sidecarFiles'],
): ExtensionIndexedObject {
  return {
    side,
    sourceId,
    metadataType: 'Catalog',
    name: 'Owner',
    qualifiedName: 'Catalog.Owner',
    descriptorRelativePath: 'Catalogs/Owner.xml',
    sidecarRelativePath: 'Catalogs/Owner',
    sidecarFiles,
    supportedRootType: true,
    valid: true,
  };
}

function semanticIndex(
  rootPath: string,
  side: 'left' | 'right',
  rootKind: 'cf' | 'cfe',
  objects: ExtensionIndexedObject[],
): ExtensionMetadataIndex {
  const configurationContent = Buffer.from('<Configuration/>', 'utf8');
  return {
    rootPath,
    canonicalRootPath: rootPath,
    sourceId: rootPath,
    side,
    rootKind,
    hasConfigurationXml: true,
    configurationContent,
    configurationHash: createHash('sha256').update(configurationContent).digest('hex'),
    formatVersion: '2.20',
    configurationUuid: UUID.targetConfiguration,
    configurationName: 'Shared configuration',
    objectBelonging: rootKind === 'cfe' ? 'Own' : undefined,
    purpose: rootKind === 'cfe' ? 'Customization' : undefined,
    objects,
    diagnostics: [],
    cfeMarkerSeen: rootKind === 'cfe',
  };
}

function semanticIndexedObject(input: {
  sourceId: string;
  side: 'left' | 'right';
  ownership: 'own' | 'adopted';
  uuid: string;
  anchorUuid?: string;
  descriptorRelativePath: string;
}): ExtensionIndexedObject {
  const markerXml = input.ownership === 'adopted'
    ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${input.anchorUuid}</ExtendedConfigurationObject>`
    : '';
  const descriptorContent = Buffer.from(
    `<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog uuid="${input.uuid}"><Properties><Name>Products</Name>${markerXml}</Properties><ChildObjects/></Catalog></MetaDataObject>`,
    'utf8',
  );
  return {
    side: input.side,
    sourceId: input.sourceId,
    metadataType: 'Catalog',
    name: 'Products',
    qualifiedName: 'Catalog.Products',
    descriptorRelativePath: input.descriptorRelativePath,
    identity: {
      ownership: input.ownership,
      type: 'Catalog',
      name: 'Products',
      uuid: input.uuid,
      path: input.descriptorRelativePath,
      ...(input.anchorUuid ? { sourceUuid: input.anchorUuid } : {}),
    },
    descriptorContent,
    descriptorHash: createHash('sha256').update(descriptorContent).digest('hex'),
    sidecarFiles: [],
    supportedRootType: true,
    valid: true,
  };
}

function extensionRoleRightsXml(read: 'true' | 'false'): string {
  return `<Rights xmlns="http://v8.1c.ru/8.2/roles" version="2.20">` +
    '<setForNewObjects>false</setForNewObjects><setForAttributesByDefault>true</setForAttributesByDefault>' +
    '<independentRightsOfChildObjects>false</independentRightsOfChildObjects>' +
    `<object><name>Catalog.Products</name><right><name>Read</name><value>${read}</value></right></object></Rights>`;
}

function extensionDcsXml(query: 'SELECT 1' | 'SELECT 2'): string {
  return `<d:DataCompositionSchema xmlns:d="http://v8.1c.ru/8.1/data-composition-system/schema" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings">` +
    '<d:dataSource><d:name>Source</d:name><d:dataSourceType>Local</d:dataSourceType></d:dataSource>' +
    `<d:dataSet xsi:type="d:DataSetQuery"><d:name>Query</d:name><d:dataSource>Source</d:dataSource><d:query>${query}</d:query></d:dataSet>` +
    '<d:settingsVariant><dcsset:name>Default</dcsset:name><d:settings/></d:settingsVariant>' +
    '</d:DataCompositionSchema>';
}

function assertMdClassesElementText(xml: string, localName: string, expectedText: string): void {
  assertMdClassesElementTexts(xml, localName, [expectedText]);
}

function assertMdClassesElementTexts(xml: string, localName: string, expectedTexts: readonly string[]): void {
  const values: string[] = [];
  const visit = (element: XmlElement): void => {
    if (element.localName === localName && namespaceUriForName(element) === 'http://v8.1c.ru/8.3/MDClasses') {
      values.push(textContent(element));
    }
    for (const child of elementChildren(element)) {visit(child);}
  };
  visit(parseXmlDocument(xml).root);
  assert.deepStrictEqual(values, [...expectedTexts], `Expected MDClasses:${localName} registrations`);
}

function onlyMergeableNodeId(result: ConfigurationCompareResult): string {
  const nodeIds = mergeableTransferRowIds(result);
  assert.strictEqual(nodeIds.length, 1, `Expected one mergeable object row, got ${nodeIds.length}: ${JSON.stringify({
    nodeIds,
    rows: collectNodes(result.projection.root).map((node) => ({ label: node.label, kind: node.kind, state: node.mergeState, conflict: node.conflict })),
    messages: result.session.state.messages,
  })}`);
  const selected = result.workspace.selectNodeIds(nodeIds);
  assert.strictEqual(selected.canCreatePreview, true);
  return nodeIds[0]!;
}

function mergeableTransferRowIds(result: ConfigurationCompareResult): string[] {
  return collectNodes(result.projection.root)
    .filter((node) => node.kind === 'extensionMetadataObject' && node.mergeable === true)
    .map((node) => node.id);
}

function nodeIdForLabel(root: CompareTreeNode, label: string): string {
  const matches = collectNodes(root).filter((node) => node.label === label);
  assert.strictEqual(matches.length, 1, `Expected one row ${label}, got ${matches.length}`);
  return matches[0]!.id;
}

async function createPreview(
  result: ConfigurationCompareResult,
  nodeIds: readonly string[],
): Promise<Extract<Awaited<ReturnType<ConfigurationCompareResult['workspace']['createPreviewForNodeIds']>>, { ok: true }>['preview']> {
  const created = await result.workspace.createPreviewForNodeIds(nodeIds);
  if (!created.ok) {
    assert.fail(`Preview failed: ${JSON.stringify(created.diagnostics)}`);
  }
  return created.preview;
}

async function execute(
  result: ConfigurationCompareResult,
  previewId: string,
  options: { destructiveConfirmed?: boolean } = {},
): Promise<void> {
  const approved = result.workspace.approvePreview(previewId);
  assert.strictEqual(approved.ok, true, `Preview approval failed: ${approved.diagnostics.map((item) => item.code).join(', ')}`);
  const executed = await result.workspace.executeApprovedPreview(previewId, {
    ...options,
    destructiveConfirmed: options.destructiveConfirmed ?? true,
  });
  assert.strictEqual(executed.ok, true, `Preview execution failed: ${JSON.stringify({ diagnostics: executed.diagnostics, failed: executed.result?.failed })}`);
}

function assertBlocked(result: ConfigurationCompareResult, context: string): void {
  const nodes = collectNodes(result.projection.root);
  const blockingRows = nodes.filter((node) => (
    node.mergeable === false
    || node.mergeState?.state === 'blocked'
    || node.mergeState?.state === 'identityConflict'
    || node.conflict?.blocking === true
  ));
  const blockingMessages = result.session.state.messages.filter((message) => message.blocking);
  assert.strictEqual(result.workspace.payload.comparisonInfo?.mode, 'extension', `${context}: generic comparison fallback occurred`);
  assert.strictEqual(result.workspace.listMergeableNodeIds().length, 0, `${context}: blocked entries became executable`);
  assert.ok(blockingRows.length > 0 || blockingMessages.length > 0,
    `${context}: expected a visible blocking row/diagnostic; nodes=${JSON.stringify(nodes.map((node) => ({ label: node.label, kind: node.kind, mergeable: node.mergeable, mergeState: node.mergeState, conflict: node.conflict })))}`);
}

function collectNodes(root: CompareTreeNode): CompareTreeNode[] {
  return [root, ...root.children.flatMap(collectNodes)];
}

function collectDisplayNodes(root: CompareDisplayNode): CompareDisplayNode[] {
  return [root, ...root.children.flatMap(collectDisplayNodes)];
}

function metadataChildSnapshot(xml: string, ownerType: string): {
  readonly uuid?: string;
  readonly belonging?: string;
  readonly anchorUuid?: string;
  readonly children: readonly {
    readonly name: string;
    readonly uuid?: string;
    readonly belonging?: string;
    readonly anchorUuid?: string;
  }[];
} {
  const owner = elementChildren(parseXmlDocument(xml).root).find((element) => element.localName === ownerType);
  assert.ok(owner, `Expected ${ownerType} in metadata descriptor`);
  const readProperty = (element: XmlElement | undefined, name: string): string | undefined => {
    if (!element) {return undefined;}
    const property = elementChildren(element).find((child) => child.localName === name);
    return property ? textContent(property).trim() : undefined;
  };
  const ownerProperties = elementChildren(owner!).find((element) => element.localName === 'Properties');
  const childObjects = elementChildren(owner!).find((element) => element.localName === 'ChildObjects');
  return {
    uuid: owner!.attributes.find((attribute) => attribute.localName === 'uuid')?.value,
    belonging: readProperty(ownerProperties, 'ObjectBelonging'),
    anchorUuid: readProperty(ownerProperties, 'ExtendedConfigurationObject'),
    children: (childObjects ? elementChildren(childObjects) : []).map((child) => {
      const properties = elementChildren(child).find((element) => element.localName === 'Properties');
      return {
        name: readProperty(properties, 'Name') ?? '',
        uuid: child.attributes.find((attribute) => attribute.localName === 'uuid')?.value,
        belonging: readProperty(properties, 'ObjectBelonging'),
        anchorUuid: readProperty(properties, 'ExtendedConfigurationObject'),
      };
    }),
  };
}

function registryDescriptor(type: ExtensionCompareRootType) {
  const descriptor = METADATA_TYPE_DESCRIPTORS.find((item) => item.designerRootTag === type);
  assert.ok(descriptor, `Expected ${type} to exist in the metadata type registry`);
  return descriptor;
}

function mdClassesFixture(fixture: ExtensionCompareObjectFixture): ExtensionCompareObjectFixture {
  if (fixture.descriptorXml) {return fixture;}
  const descriptorXml = metadataObjectXml(fixture)
    .replace('<MetaDataObject', '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"');
  return { ...fixture, descriptorXml };
}

function createRegistryObjects(uuidScope: number, comment: string): ExtensionCompareObjectFixture[] {
  return METADATA_TYPE_DESCRIPTORS.map((descriptor, index) => ({
    type: descriptor.designerRootTag,
    name: `Ext_${descriptor.designerRootTag}`,
    uuid: issue336Uuid(uuidScope, index),
    belonging: 'Own',
    propertiesXml: `<Comment>${comment} ${descriptor.designerRootTag}</Comment>`,
  }));
}

function createOwnTransferRegistryObjects(uuidScope: number, comment: string): ExtensionCompareObjectFixture[] {
  return createRegistryObjects(uuidScope, comment).map((object) => {
    const registerChildren = isRegisterRootType(object.type)
      ? registerChildFixtures(object, uuidScope, REGISTER_ROOT_TYPES.indexOf(object.type), 'own').xml
      : undefined;
    const recorderReferences = object.type === 'Document'
      ? '<RegisterRecords xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        + '<xr:Item xsi:type="xr:MDObjectRef">AccumulationRegister.Ext_AccumulationRegister</xr:Item>'
        + '<xr:Item xsi:type="xr:MDObjectRef">AccountingRegister.Ext_AccountingRegister</xr:Item>'
        + '<xr:Item xsi:type="xr:MDObjectRef">CalculationRegister.Ext_CalculationRegister</xr:Item>'
        + '</RegisterRecords>'
      : '';
    const rootReferenceProperties = object.type === 'AccountingRegister'
      ? '<ChartOfAccounts>ChartOfAccounts.Ext_ChartOfAccounts</ChartOfAccounts>'
      : object.type === 'CalculationRegister'
        ? '<ChartOfCalculationTypes>ChartOfCalculationTypes.Ext_ChartOfCalculationTypes</ChartOfCalculationTypes>'
        : object.type === 'ChartOfAccounts'
          ? '<ExtDimensionTypes>ChartOfCharacteristicTypes.Ext_ChartOfCharacteristicTypes</ExtDimensionTypes>'
          : '';
    return {
      ...object,
      ...(registerChildren === undefined ? {} : { childObjectsXml: registerChildren }),
      propertiesXml: `${object.propertiesXml ?? ''}${recorderReferences}${rootReferenceProperties}`,
    };
  });
}

function isRegisterRootType(type: ExtensionCompareRootType): type is typeof REGISTER_ROOT_TYPES[number] {
  return REGISTER_ROOT_TYPES.some((registerType) => registerType === type);
}

type RegisterChildMode = 'own' | 'adopted' | 'source-dimension-own-resource';

interface RegisterChildFixtures {
  readonly dimensionUuid: string;
  readonly resourceUuid: string;
  readonly dimensionName: string;
  readonly resourceName: string;
  readonly xml: string;
}

function registerChildFixtures(
  register: Pick<ExtensionCompareObjectFixture, 'type'>,
  uuidScope: number,
  registerIndex: number,
  mode: RegisterChildMode = 'own',
): RegisterChildFixtures {
  if (!isRegisterRootType(register.type)) {
    throw new Error(`Expected a register root type, got ${register.type}`);
  }
  const dimensionUuid = issue336Uuid(uuidScope + 30, registerIndex * 2);
  const resourceUuid = issue336Uuid(uuidScope + 30, registerIndex * 2 + 1);
  const baseDimensionUuid = issue336Uuid(41, registerIndex * 2);
  const baseResourceUuid = issue336Uuid(41, registerIndex * 2 + 1);
  const dimensionName = `Dimension_${register.type}`;
  const resourceName = `Resource_${register.type}`;
  const dimensionOwnership = mode === 'adopted' || mode === 'source-dimension-own-resource'
    ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${baseDimensionUuid}</ExtendedConfigurationObject>`
    : '';
  const resourceOwnership = mode === 'adopted'
    ? `<ObjectBelonging>Adopted</ObjectBelonging><ExtendedConfigurationObject>${baseResourceUuid}</ExtendedConfigurationObject>`
    : '';
  const dimension = `<Dimension uuid="${dimensionUuid}"><Properties>${dimensionOwnership}<Name>${dimensionName}</Name><Type xmlns:v8="http://v8.1c.ru/8.1/data/core"><v8:Type>xs:string</v8:Type></Type></Properties></Dimension>`;
  const resource = `<Resource uuid="${resourceUuid}"><Properties>${resourceOwnership}<Name>${resourceName}</Name><Type xmlns:v8="http://v8.1c.ru/8.1/data/core"><v8:Type>xs:decimal</v8:Type></Type></Properties></Resource>`;
  return { dimensionUuid, resourceUuid, dimensionName, resourceName, xml: `${dimension}${resource}` };
}

function adoptedRegistryObject(
  baseObject: ExtensionCompareObjectFixture,
  uuidScope: number,
  index: number,
  synonym: string,
): ExtensionCompareObjectFixture {
  return {
    ...baseObject,
    uuid: issue336Uuid(uuidScope, index),
    belonging: 'Adopted',
    anchorUuid: baseObject.uuid,
    propertiesXml: `<Synonym>${synonym} ${baseObject.type}</Synonym>`,
  };
}

async function writeRegistrySidecars(
  rootPath: string,
  objects: readonly ExtensionCompareObjectFixture[],
  variant: 'target' | 'source',
  includeRoleRights = true,
): Promise<void> {
  for (const object of objects) {
    const folder = registryDescriptor(object.type).designerFolder;
    const objectPath = `${folder}/${object.name}`;
    await writeCompareBytes(
      rootPath,
      `${objectPath}/Ext/Issue336/marker.bin`,
      isBinaryRegistryRoot(object.type)
        ? binaryRegistryMarker()
        : `${variant}:${object.type}:${object.name}`,
    );
    if (isRegisterRootType(object.type)) {
      await writeCompareBytes(rootPath, `${objectPath}/Ext/RecordSetModule.bsl`, `${variant}:${object.type}:record-set-module`);
      await writeCompareBytes(rootPath, `${objectPath}/Ext/ManagerModule.bsl`, `${variant}:${object.type}:manager-module`);
    }
    if (object.type === 'Role' && includeRoleRights) {
      await writeCompareBytes(
        rootPath,
        `${objectPath}/Ext/Rights.xml`,
        '<rights><object><name>Catalog.Ext_Catalog</name></object></rights>',
      );
    }
    if (object.type === 'CommonForm') {
      await writeCompareBytes(rootPath, `${objectPath}/Ext/Form.bin`, binaryRegistryMarker());
      await writeCompareBytes(rootPath, `${objectPath}/Ext/Form.xml`, '<Form><WindowTitle>issue336</WindowTitle></Form>');
    }
    if (object.type === 'Subsystem') {
      await writeCompareBytes(rootPath, `${objectPath}/Ext/Nested/Content.bin`, `${variant}:Subsystem:nested`);
      await writeCompareBytes(rootPath, `${objectPath}/Ext/ChildSubsystems.xml`, '<ChildSubsystems><Subsystem>Nested</Subsystem></ChildSubsystems>');
    }
    if (object.type === 'Report' || object.type === 'DataProcessor') {
      await writeCompareBytes(rootPath, `${objectPath}/Templates/PrintTemplate/Template.xml`, `<Template>${variant}</Template>`);
    }
    if (object.type === 'Constant') {
      await writeCompareBytes(rootPath, `${objectPath}/Ext/ValueStorage.bin`, Buffer.from([0x43, 0x4f, 0x4e, 0x53, 0x54]));
    }
  }
}

function isBinaryRegistryRoot(type: ExtensionCompareRootType): boolean {
  return type === 'CommonPicture' || type === 'CommonTemplate' || type === 'CommonForm';
}

function binaryRegistryMarker(): Buffer {
  return Buffer.from([0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28]);
}

async function snapshotBinaryRegistrySidecars(
  rootPath: string,
  objects: readonly ExtensionCompareObjectFixture[],
): Promise<readonly { readonly path: string; readonly hash: string }[]> {
  const paths = objects
    .filter((object) => isBinaryRegistryRoot(object.type))
    .flatMap((object) => {
      const folder = registryDescriptor(object.type).designerFolder;
      const markerPath = path.join(rootPath, folder, object.name, 'Ext', 'Issue336', 'marker.bin');
      return object.type === 'CommonForm'
        ? [markerPath, path.join(rootPath, folder, object.name, 'Ext', 'Form.bin')]
        : [markerPath];
    });
  return Promise.all(paths.map(async (filePath) => ({ path: filePath, hash: sha256(await fs.readFile(filePath)) })));
}

function sha256(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function issue336Uuid(scope: number, index: number): string {
  const first = `${String(scope).padStart(2, '0')}${String(index + 1).padStart(6, '0')}`;
  const last = `${String(scope).padStart(4, '0')}${String(index + 1).padStart(8, '0')}`;
  return `${first}-1111-4111-8111-${last}`;
}

async function snapshotFiles(rootPath: string): Promise<readonly (readonly [string, string])[]> {
  const files: Array<readonly [string, string]> = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile()) {
        files.push([path.relative(rootPath, fullPath).replace(/\\/gu, '/'), (await fs.readFile(fullPath)).toString('base64')]);
      }
    }
  };
  await visit(rootPath);
  return files.sort(([left], [right]) => left.localeCompare(right));
}
