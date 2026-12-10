import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
  buildConfigurationCompare,
  type ConfigurationCompareInput,
  type ConfigurationCompareResult,
} from '../../../src/compareMerge/configurationCompareService';
import type { CompareTreeNode } from '../../../src/compareMerge/compareTreeTypes';
import { elementChildren, parseXmlDocument, textContent } from '../../../src/compareMerge/xml/xmlDom';
import { createExtensionCompareTempRoot, readUtf8, writeCompareBytes, writeDesignerConfiguration, type ExtensionCompareObjectFixture } from '../../helpers/extensionCompareFixtures';
import { createMergeMutationTestRuntime } from './mergeMutationTestSupport';

const UUID = {
  targetRoot: '11111111-1111-4111-8111-111111111111',
  sourceRoot: '22222222-2222-4222-8222-222222222222',
  module: '33333333-3333-4333-8333-333333333333',
} as const;

suite('CFE root purpose semantic merge', () => {
  test('CFE 2.17 root properties merge through public preview and one registration write', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      const incoming: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_NewModule', uuid: UUID.module, belonging: 'Own',
        propertiesXml: '<Comment>incoming module</Comment>',
      };
      await writeDesignerConfiguration(target, { version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization', namePrefix: 'Ext_', rootPropertiesXml: '<Comment>  target comment  </Comment><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>target ru</v8:content></v8:item><v8:item><v8:lang>en</v8:lang><v8:content>target en only</v8:content></v8:item></Synonym>' });
      await writeDesignerConfiguration(source, { version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization', namePrefix: 'Ext_', objects: [incoming], rootPropertiesXml: '<Comment>  source comment  </Comment><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>source ru</v8:content></v8:item></Synonym>' });
      await addRootNamespaces(target);
      await addRootNamespaces(source);
      const before = await readUtf8(target, 'Configuration.xml');
      const sourceBefore = await readUtf8(source, 'Configuration.xml');
      const compare = await openCompare(tempRoot, target, source);
      try {
        const comment = findNode(compare.result.projection.root, 'Комментарий');
        const synonym = findNode(compare.result.projection.root, 'Синоним');
        const module = findNode(compare.result.projection.root, 'CommonModule.Ext_NewModule');
        assert.ok(comment.mergeable, JSON.stringify(comment.mergeState));
        const ru = collectNodes(synonym).find((child) => child.label === 'ru' && child.mergeable);
        assert.ok(ru, JSON.stringify(synonym));
        const retainedEnglishRows = synonym.children.filter((child) => child.label === 'en');
        assert.strictEqual(retainedEnglishRows.length, 1, JSON.stringify(synonym));
        assert.strictEqual(retainedEnglishRows[0]!.leftValue, 'target en only');
        assert.strictEqual(retainedEnglishRows[0]!.mergeable, false);
        assert.strictEqual(retainedEnglishRows[0]!.destructive, undefined);
        assert.strictEqual(retainedEnglishRows[0]!.mergeState?.state, 'readOnly');
        assert.ok(module.mergeable, JSON.stringify(module.mergeState));
        const preview = await createPreview(compare.result, [comment.id, ru!.id, module.id]);
        assert.strictEqual(preview.items.filter((item) => item.previewPath === 'Configuration.xml').length, 1);
        await execute(compare.result, preview.previewId);
        const after = await readUtf8(target, 'Configuration.xml');
        const root = parseXmlDocument(after).root;
        const configuration = elementChildren(root).find((node) => node.localName === 'Configuration');
        assert.ok(configuration);
        const properties = elementChildren(configuration!).find((node) => node.localName === 'Properties');
        assert.ok(properties);
        const commentElement = elementChildren(properties!).find((node) => node.localName === 'Comment');
        assert.equal(textContent(commentElement!), '  source comment  ');
        const synonymElement = elementChildren(properties!).find((node) => node.localName === 'Synonym');
        assert.ok(synonymElement);
        const localStrings = new Map(elementChildren(synonymElement!).map((item) => {
          const lang = elementChildren(item).find((node) => node.localName === 'lang');
          const content = elementChildren(item).find((node) => node.localName === 'content');
          return [textContent(lang!), textContent(content!)] as const;
        }));
        assert.equal(localStrings.get('ru'), 'source ru');
        assert.equal(localStrings.get('en'), 'target en only');
        const uuid = configuration!.attributes.find((attribute) => attribute.localName === 'uuid');
        assert.equal(uuid?.value, UUID.targetRoot);
        const name = elementChildren(properties!).find((node) => node.localName === 'Name');
        assert.equal(textContent(name!), 'TargetExtension');
        const childObjects = elementChildren(configuration!).find((node) => node.localName === 'ChildObjects');
        assert.ok(elementChildren(childObjects!).some((node) => node.localName === 'CommonModule' && textContent(node) === 'Ext_NewModule'));
        assert.strictEqual(await readUtf8(source, 'Configuration.xml'), sourceBefore);
        assert.notStrictEqual(after, before);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps a target-only CFE LocalString language once and preserves whitespace content', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      await writeDesignerConfiguration(target, {
        version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization',
        rootPropertiesXml: '<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>shared ru</v8:content></v8:item><v8:item><v8:lang>en</v8:lang><v8:content>   </v8:content></v8:item></Synonym>',
      });
      await writeDesignerConfiguration(source, {
        version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization',
        rootPropertiesXml: '<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>shared ru</v8:content></v8:item></Synonym>',
      });
      await addRootNamespaces(target);
      await addRootNamespaces(source);
      const compare = await openCompare(tempRoot, target, source);
      try {
        const synonym = findNode(compare.result.projection.root, 'Синоним');
        const englishRows = synonym.children.filter((child) => child.label === 'en');
        assert.strictEqual(englishRows.length, 1, JSON.stringify(synonym));
        const english = englishRows[0]!;
        assert.strictEqual(english.status, 'leftOnly');
        assert.strictEqual(english.leftValue, '   ');
        assert.strictEqual(english.mergeable, false);
        assert.strictEqual(english.destructive, undefined);
        assert.strictEqual(english.mergeState?.state, 'readOnly');
        assert.ok(!compare.result.workspace.listMergeableNodeIds().includes(english.id));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('adds a source-only CFE LocalString language and treats empty content as an update', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      await writeDesignerConfiguration(target, {
        version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization',
        rootPropertiesXml: '<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>target ru</v8:content></v8:item><v8:item><v8:lang>en</v8:lang><v8:content>   </v8:content></v8:item></Synonym>',
      });
      await writeDesignerConfiguration(source, {
        version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization',
        rootPropertiesXml: '<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content></v8:content></v8:item><v8:item><v8:lang>de</v8:lang><v8:content>source de</v8:content></v8:item></Synonym>',
      });
      await addRootNamespaces(target);
      await addRootNamespaces(source);
      const compare = await openCompare(tempRoot, target, source);
      try {
        const synonym = findNode(compare.result.projection.root, 'Синоним');
        const englishRows = synonym.children.filter((child) => child.label === 'en');
        assert.strictEqual(englishRows.length, 1, JSON.stringify(synonym));
        assert.strictEqual(englishRows[0]!.leftValue, '   ');
        assert.strictEqual(englishRows[0]!.mergeable, false);
        assert.strictEqual(englishRows[0]!.destructive, undefined);

        const russian = collectNodes(synonym).find((child) => child.label === 'ru' && child.mergeable);
        const germanRows = synonym.children.filter((child) => child.label === 'de');
        assert.ok(russian, JSON.stringify(synonym));
        assert.strictEqual(russian.status, 'changed');
        assert.strictEqual(germanRows.length, 1, JSON.stringify(synonym));
        assert.strictEqual(germanRows[0]!.status, 'rightOnly');
        assert.strictEqual(germanRows[0]!.mergeable, true);
        assert.strictEqual(germanRows[0]!.destructive, undefined);

        const preview = await createPreview(compare.result, [russian.id, germanRows[0]!.id]);
        assert.strictEqual(preview.items.filter((item) => item.previewPath === 'Configuration.xml').length, 1);
        await execute(compare.result, preview.previewId);

        const root = parseXmlDocument(await readUtf8(target, 'Configuration.xml')).root;
        const configuration = elementChildren(root).find((node) => node.localName === 'Configuration');
        assert.ok(configuration);
        const properties = elementChildren(configuration!).find((node) => node.localName === 'Properties');
        assert.ok(properties);
        const synonymElement = elementChildren(properties!).find((node) => node.localName === 'Synonym');
        assert.ok(synonymElement);
        const localStrings = new Map(elementChildren(synonymElement!).map((item) => {
          const lang = elementChildren(item).find((node) => node.localName === 'lang');
          const content = elementChildren(item).find((node) => node.localName === 'content');
          return [textContent(lang!), textContent(content!)] as const;
        }));
        assert.strictEqual(localStrings.size, 3);
        assert.strictEqual(localStrings.get('ru'), '');
        assert.strictEqual(localStrings.get('en'), '   ');
        assert.strictEqual(localStrings.get('de'), 'source de');
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks CFE 2.17 root-property projection when its CF 2.20 base is globally incompatible', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      const base = path.join(tempRoot, 'base');
      await writeDesignerConfiguration(target, { version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization', rootPropertiesXml: '<Comment>target</Comment>' });
      await writeDesignerConfiguration(source, { version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization', rootPropertiesXml: '<Comment>source</Comment>' });
      await writeDesignerConfiguration(base, { version: '2.20', uuid: UUID.targetRoot, name: 'BaseConfiguration' });
      await addRootNamespaces(target);
      await addRootNamespaces(source);
      await addRootNamespaces(base);
      const compare = await openCompare(tempRoot, target, source, { left: base });
      try {
        const comment = findNode(compare.result.projection.root, 'Комментарий');
        assert.strictEqual(comment.mergeable, false, JSON.stringify(comment.mergeState));
        assert.ok(compare.result.session.state.messages.some((message) => message.suggestedAction === 'Версия явного base root для стороны left не совпадает с версией CFE.'), JSON.stringify(compare.result.session.state.messages));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps CFE root properties read-only for invalid ownership and namespace', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const variant of ['Owned', 'Unknown'] as const) {
        const target = path.join(tempRoot, variant.toLowerCase());
        const source = path.join(tempRoot, variant.toLowerCase() + '-source');
        await writeDesignerConfiguration(target, { version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization', rootObjectBelonging: variant, rootPropertiesXml: '<Comment>target</Comment>' });
        await writeDesignerConfiguration(source, { version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization', rootPropertiesXml: '<Comment>source</Comment>' });
        await addRootNamespaces(target);
        await addRootNamespaces(source);
        const compare = await openCompare(tempRoot, target, source);
        try {
          const nodes = collectNodes(compare.result.projection.root);
          assert.ok(nodes.every((node) => !node.mergeable), JSON.stringify(nodes));
          const blocked = await compare.result.workspace.createPreviewForNodeIds(['configurationRootProperties:unknown']);
          assert.strictEqual(blocked.ok, false, JSON.stringify(blocked));
        } finally {
          await compare.dispose();
        }
      }
      const target = path.join(tempRoot, 'bad-namespace-target');
      const source = path.join(tempRoot, 'bad-namespace-source');
      await writeDesignerConfiguration(target, { version: '2.17', uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization', rootPropertiesXml: '<Comment>target</Comment>' });
      await writeDesignerConfiguration(source, { version: '2.17', uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'Customization', rootPropertiesXml: '<Comment>source</Comment>' });
      const compare = await openCompare(tempRoot, target, source);
      try {
        const nodes = collectNodes(compare.result.projection.root);
        assert.ok(nodes.every((node) => !node.mergeable), JSON.stringify(nodes));
        const blocked = await compare.result.workspace.createPreviewForNodeIds(['configurationRootProperties:unknown']);
        assert.strictEqual(blocked.ok, false, JSON.stringify(blocked));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('selects ConfigurationExtensionPurpose alone and preserves every other target root property', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      await writeDesignerConfiguration(target, {
        uuid: UUID.targetRoot,
        name: 'TargetExtension',
        purpose: 'Customization',
        namePrefix: 'Target_',
        rootPropertiesXml: '<Comment>target marker</Comment><Version>1.0</Version>',
      });
      await writeDesignerConfiguration(source, {
        uuid: UUID.sourceRoot,
        name: 'SourceExtension',
        purpose: 'AddOn',
        namePrefix: 'Source_',
        rootPropertiesXml: '<Comment>source marker</Comment><Version>2.0</Version>',
      });
      const before = await readUtf8(target, 'Configuration.xml');
      const compare = await openCompare(tempRoot, target, source);
      try {
        const purpose = findNode(compare.result.projection.root, 'Назначение расширения');
        assert.ok(purpose.mergeable, `purpose should be selectable: ${JSON.stringify(purpose.mergeState)}`);
        assert.strictEqual(purpose.leftValue, 'Адаптация');
        assert.strictEqual(purpose.rightValue, 'Дополнение');
        const preview = await createPreview(compare.result, [purpose.id]);
        assert.strictEqual(preview.items.length, 1, 'purpose-only selection should produce one captured Configuration.xml write');
        assert.strictEqual(preview.items[0]?.previewPath, 'Configuration.xml');
        await execute(compare.result, preview.previewId);

        const after = await readUtf8(target, 'Configuration.xml');
        assert.match(after, /<ConfigurationExtensionPurpose>AddOn<\/ConfigurationExtensionPurpose>/u);
        assert.match(after, new RegExp(`<Configuration uuid="${UUID.targetRoot}"`, 'u'));
        assert.match(after, /<Name>TargetExtension<\/Name>/u);
        assert.match(after, /<NamePrefix>Target_<\/NamePrefix>/u);
        assert.match(after, /<Comment>target marker<\/Comment>/u);
        assert.match(after, /<Version>1\.0<\/Version>/u);
        assert.doesNotMatch(after, /SourceExtension|Source_|source marker|<Version>2\.0/u);
        assert.notStrictEqual(after, before);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('combines purpose change and new object registration into one Configuration.xml write', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      const incoming: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_NewModule', uuid: UUID.module, belonging: 'Own',
        propertiesXml: '<Comment>incoming module</Comment><Global>false</Global>',
      };
      await writeDesignerConfiguration(target, {
        uuid: UUID.targetRoot, name: 'TargetExtension', purpose: 'Customization', namePrefix: 'Ext_',
        rootPropertiesXml: '<Comment>target marker</Comment>',
      });
      await writeDesignerConfiguration(source, {
        uuid: UUID.sourceRoot, name: 'SourceExtension', purpose: 'AddOn', namePrefix: 'Ext_',
        rootPropertiesXml: '<Comment>source marker</Comment>', objects: [incoming],
      });
      const compare = await openCompare(tempRoot, target, source);
      try {
        const purpose = findNode(compare.result.projection.root, 'Назначение расширения');
        const object = findNode(compare.result.projection.root, 'CommonModule.Ext_NewModule');
        assert.ok(purpose.mergeable);
        assert.ok(object.mergeable);
        const preview = await createPreview(compare.result, [purpose.id, object.id]);
        const configurationWrites = preview.items.filter((item) => item.previewPath === 'Configuration.xml');
        assert.strictEqual(configurationWrites.length, 1, 'root purpose and registration must share a single captured write');
        assert.strictEqual(preview.items.length, 2, 'the second write is the new object descriptor');
        await execute(compare.result, preview.previewId);

        const configuration = await readUtf8(target, 'Configuration.xml');
        assert.match(configuration, /<ConfigurationExtensionPurpose>AddOn<\/ConfigurationExtensionPurpose>/u);
        assert.match(configuration, new RegExp(`<Configuration uuid="${UUID.targetRoot}"`, 'u'));
        assert.match(configuration, /<Name>TargetExtension<\/Name>/u);
        assert.match(configuration, /<NamePrefix>Ext_<\/NamePrefix>/u);
        assert.match(configuration, /<Comment>target marker<\/Comment>/u);
        assert.match(configuration, /<CommonModule>Ext_NewModule<\/CommonModule>/u);
        assert.doesNotMatch(configuration, /SourceExtension|source marker/u);
        assert.match(await readUtf8(target, 'CommonModules/Ext_NewModule.xml'), /<Comment>incoming module<\/Comment>/u);
      } finally {
        await compare.dispose();
      }
    });
  });

  test('blocks execution when either captured root Configuration.xml becomes stale', async () => {
    await withTempRoot(async (tempRoot) => {
      for (const staleSide of ['target', 'source'] as const) {
        const caseRoot = path.join(tempRoot, staleSide);
        const target = path.join(caseRoot, 'target');
        const source = path.join(caseRoot, 'source');
        await writeDesignerConfiguration(target, { uuid: UUID.targetRoot, name: 'Target', purpose: 'Customization' });
        await writeDesignerConfiguration(source, { uuid: UUID.sourceRoot, name: 'Source', purpose: 'AddOn' });
        const compare = await openCompare(tempRoot, target, source);
        try {
          const purpose = findNode(compare.result.projection.root, 'Назначение расширения');
          const preview = await createPreview(compare.result, [purpose.id]);
          const approved = compare.result.workspace.approvePreview(preview.previewId);
          assert.strictEqual(approved.ok, true);
          const root = staleSide === 'target' ? target : source;
          const configPath = path.join(root, 'Configuration.xml');
          await fs.appendFile(configPath, '\n<!-- stale -->', 'utf8');
          const executed = await compare.result.workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
          assert.strictEqual(executed.ok, false, `${staleSide} root witness should invalidate execution`);
        } finally {
          await compare.dispose();
        }
      }
    });
  });

  test('shows unsupported purpose values as read-only root properties', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      await writeDesignerConfiguration(target, { uuid: UUID.targetRoot, purpose: 'Customization' });
      await writeDesignerConfiguration(source, { uuid: UUID.sourceRoot, purpose: 'FuturePurpose' });
      const compare = await openCompare(tempRoot, target, source);
      try {
        const purpose = findNode(compare.result.projection.root, 'Назначение расширения');
        assert.strictEqual(purpose.mergeable, false);
        assert.match(purpose.rightValue ?? '', /Недопустимое назначение/u);
        const reason = purpose.mergeState?.state === 'blocked' ? purpose.mergeState.reason ?? '' : '';
        assert.match(reason, /поддерживаемыми значениями/u);
        assert.ok(!compare.result.workspace.listMergeableNodeIds().includes(purpose.id));
      } finally {
        await compare.dispose();
      }
    });
  });

  test('keeps malformed source Form.xml visible as read-only and exposes its diagnostic', async () => {
    await withTempRoot(async (tempRoot) => {
      const target = path.join(tempRoot, 'target');
      const source = path.join(tempRoot, 'source');
      const object: ExtensionCompareObjectFixture = {
        type: 'CommonModule', name: 'Ext_Module', uuid: UUID.module, belonging: 'Own',
        propertiesXml: '<Global>false</Global>',
      };
      await writeDesignerConfiguration(target, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      await writeDesignerConfiguration(source, { purpose: 'Customization', namePrefix: 'Ext_', objects: [object] });
      const relativeForm = 'CommonModules/Ext_Module/Forms/Main/Ext/Form.xml';
      await writeCompareBytes(target, relativeForm, '<Form><WindowTitle>Target</WindowTitle></Form>');
      await writeCompareBytes(source, relativeForm, '<Form><WindowTitle>Broken</Form>');
      const compare = await withPlatform('linux', () => openCompare(tempRoot, target, source));
      try {
        const form = findNode(compare.result.projection.root, 'Форма: Forms/Main/Ext');
        assert.strictEqual(form.mergeable, false);
        assert.strictEqual(form.mergeState?.state, 'blocked');
        assert.ok(!compare.result.workspace.listMergeableNodeIds().includes(form.id));
        const diagnostics = findNode(compare.result.projection.root, 'Диагностика');
        assert.ok(diagnostics.children.some((node) => node.label === 'XML_ADAPTER_PARSE_FAILED'));
        assert.ok(form.children.length === 0, 'malformed file must not expose executable XML properties');
      } finally {
        await compare.dispose();
      }
    });
  });
});

interface OpenCompareHandle {
  result: ConfigurationCompareResult;
  dispose(): Promise<void>;
}

async function openCompare(tempRoot: string, leftRootPath: string, rightRootPath: string, extensionBaseRoots?: { readonly left?: string; readonly right?: string }): Promise<OpenCompareHandle> {
  const runtime = await createMergeMutationTestRuntime(leftRootPath);
  try {
    const input: ConfigurationCompareInput = {
      leftRootPath,
      rightRootPath,
      backupRootPath: path.join(tempRoot, 'backups'),
      extensionBaseRoots,
      mutationEngine: runtime.engine,
      configurationId: runtime.configurationId,
    };
    const result = await buildConfigurationCompare(input);
    return {
      result,
      dispose: async () => {
        result.workspace.dispose();
        await runtime.coordinator.dispose();
      },
    };
  } catch (error) {
    await runtime.coordinator.dispose();
    throw error;
  }
}

async function addRootNamespaces(rootPath: string): Promise<void> {
  const filePath = path.join(rootPath, 'Configuration.xml');
  const source = await readUtf8(rootPath, 'Configuration.xml');
  await fs.writeFile(filePath, source.replace(
    '<MetaDataObject ',
    '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ',
  ), 'utf8');
}

async function createPreview(result: ConfigurationCompareResult, nodeIds: readonly string[]) {
  const created = await result.workspace.createPreviewForNodeIds(nodeIds);
  if (!created.ok) {throw new Error(`Preview failed: ${JSON.stringify(created.diagnostics)}`);}
  return created.preview;
}

async function execute(result: ConfigurationCompareResult, previewId: string): Promise<void> {
  const approved = result.workspace.approvePreview(previewId);
  assert.strictEqual(approved.ok, true, `Preview approval failed: ${JSON.stringify(approved.diagnostics)}`);
  const executed = await result.workspace.executeApprovedPreview(previewId, { destructiveConfirmed: true });
  assert.strictEqual(executed.ok, true, `Preview execution failed: ${JSON.stringify(executed.diagnostics)}`);
}

function findNode(root: CompareTreeNode, label: string): CompareTreeNode {
  const matches = [root, ...root.children.flatMap(collectNodes)].filter((node) => node.label === label);
  assert.strictEqual(matches.length, 1, `Expected one node ${label}, found ${matches.length}; nodes=${JSON.stringify(collectNodes(root).slice(0, 40).map((node) => ({ label: node.label, mergeable: node.mergeable, state: node.mergeState?.state, reason: node.mergeState?.reason })))}`);
  return matches[0]!;
}

function collectNodes(root: CompareTreeNode): CompareTreeNode[] {
  return [root, ...root.children.flatMap(collectNodes)];
}

async function withTempRoot<T>(callback: (root: string) => Promise<T>): Promise<T> {
  const root = await createExtensionCompareTempRoot('issue335-purpose-merge-');
  try {return await callback(root);}
  finally {await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
}

async function withPlatform<T>(platform: NodeJS.Platform, callback: () => T | Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  try {return await callback();}
  finally {Object.defineProperty(process, 'platform', original);}
}
