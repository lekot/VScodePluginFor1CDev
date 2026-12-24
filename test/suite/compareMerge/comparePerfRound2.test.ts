import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as path from 'path';

import { normalizeXmlNameFast } from '../../../src/compareMerge/xml/xmlFastNormalize';
import {
  detectEol,
  splitSourceLines,
} from '../../../src/compareMerge/bsl/bslRoutineLogicalScanner';
import { createBslRoutineLogicalMergePlan } from '../../../src/compareMerge/bsl/bslRoutineLogicalMerge';
import {
  captureBslRoutineSpan,
  createBslRoutineSpanIndex,
} from '../../../src/compareMerge/linkedDesignerRoutineSpan';
import { applyRoleRightsProjectionIssues } from '../../../src/compareMerge/adapters/roleRightsXmlAdapter';
import { buildConfigurationFileManifest } from '../../../src/compareMerge/inventory/configurationFileManifest';
import { indexBslModuleSource } from '../../../src/compareMerge/bsl/bslModuleIndexer';
import type { AdapterCompareResult } from '../../../src/compareMerge/adapters/mergeAdapter';
import type { MetadataIdentity } from '../../../src/compareMerge/domain/compareContracts';
import { cleanupTempDir, createTempDir } from '../../helpers/testHelpers';

function refNormalize(value: string): string {
  return value.trim().normalize('NFC').toLocaleLowerCase('en-US');
}

function makeBslIdentity(filePath: string) {
  return {
    moduleId: 'CommonModule.Demo.Module',
    moduleKind: 'CommonModule' as const,
    metadataType: 'CommonModule',
    objectName: 'Demo',
    filePath,
    configRoot: 'C:\\conf',
    displayName: 'CommonModule.Demo',
    sourceId: 'right-source',
    side: 'right' as const,
  };
}

suite('Compare & Merge perf optimizations Round 2 (#426)', () => {
  suite('normalizeXmlNameFast parity', () => {
    const samples = [
      '',
      '   ',
      'Catalog.Items',
      '  Catalog.Товары  ',
      'Справочник.Номенклатура',
      'Ёжик_ёж_123',
      'И\u0306огурт', // NFD decomposed Cyrillic Й
      'е\u0308лка', // NFD decomposed ё
      'Cafe\u0301', // NFD decomposed é
      'UPPER_lower-123.45',
      '😀_Emoji_Test',
      'A\tB\nC',
      '   АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя   ',
    ];

    test('matches trim().normalize("NFC").toLocaleLowerCase("en-US") across ASCII, Cyrillic, NFD, and emoji', () => {
      for (const sample of samples) {
        assert.strictEqual(
          normalizeXmlNameFast(sample),
          refNormalize(sample),
          `Mismatch for sample: ${JSON.stringify(sample)}`,
        );
      }
    });
  });

  suite('splitSourceLines and pre-split logical merge plan reuse', () => {
    test('handles empty, no-EOL, LF, CRLF, CR, mixed EOLs, and consecutive blank lines', () => {
      assert.deepStrictEqual(splitSourceLines(''), []);
      assert.deepStrictEqual(splitSourceLines('single'), [{ text: 'single', eol: '' }]);
      assert.deepStrictEqual(splitSourceLines('a\n'), [{ text: 'a', eol: '\n' }]);
      assert.deepStrictEqual(splitSourceLines('a\r\n'), [{ text: 'a', eol: '\r\n' }]);
      assert.deepStrictEqual(splitSourceLines('a\r'), [{ text: 'a', eol: '\r' }]);
      assert.deepStrictEqual(splitSourceLines('a\r\nb\nc\rd'), [
        { text: 'a', eol: '\r\n' },
        { text: 'b', eol: '\n' },
        { text: 'c', eol: '\r' },
        { text: 'd', eol: '' },
      ]);
      assert.deepStrictEqual(splitSourceLines('\n\n\r\n'), [
        { text: '', eol: '\n' },
        { text: '', eol: '\n' },
        { text: '', eol: '\r\n' },
      ]);
    });

    test('createBslRoutineLogicalMergePlan matches with and without pre-split sourceLines/eol', () => {
      const baseSource = [
        'Процедура Тест() Экспорт',
        '    А = 1;',
        '    Если А > 0 Тогда',
        '        Б = 2;',
        '    КонецЕсли;',
        'КонецПроцедуры',
      ].join('\r\n');
      const incomingSource = [
        'Процедура Тест() Экспорт',
        '    А = 1;',
        '    В = 3;',
        '    Если А > 0 Тогда',
        '        Б = 2;',
        '    КонецЕсли;',
        'КонецПроцедуры',
      ].join('\r\n');

      const baseRoutine = indexBslModuleSource({ identity: makeBslIdentity('a.bsl'), source: baseSource }).routines[0]!;
      const incomingRoutine = indexBslModuleSource({ identity: makeBslIdentity('b.bsl'), source: incomingSource }).routines[0]!;

      const plainBase = { source: baseSource, routine: baseRoutine };
      const plainIncoming = { source: incomingSource, routine: incomingRoutine };
      const expected = createBslRoutineLogicalMergePlan({
        moduleId: 'CommonModule.Demo.Module',
        base: plainBase,
        current: plainBase,
        incoming: plainIncoming,
      });

      const cachedBase = {
        source: baseSource,
        routine: baseRoutine,
        sourceLines: splitSourceLines(baseSource),
        eol: detectEol(baseSource),
      };
      const cachedIncoming = {
        source: incomingSource,
        routine: incomingRoutine,
        sourceLines: splitSourceLines(incomingSource),
        eol: detectEol(incomingSource),
      };
      const actualSameCurrent = createBslRoutineLogicalMergePlan({
        moduleId: 'CommonModule.Demo.Module',
        base: cachedBase,
        current: cachedBase,
        incoming: cachedIncoming,
      });
      const actualDistinctCurrent = createBslRoutineLogicalMergePlan({
        moduleId: 'CommonModule.Demo.Module',
        base: cachedBase,
        current: { ...cachedBase },
        incoming: cachedIncoming,
      });

      assert.deepStrictEqual(actualSameCurrent, expected);
      assert.deepStrictEqual(actualDistinctCurrent, expected);
    });
  });

  suite('createBslRoutineSpanIndex and captureBslRoutineSpan parity', () => {
    const cases: Array<{ name: string; source: string }> = [
      {
        name: 'BOM + directive + comment + blank line before line 1 routine',
        source: '\uFEFF&НаСервере\r\n// comment\r\n\r\nПроцедура Первая()\r\n    А = 1;\r\nКонецПроцедуры\r\n',
      },
      {
        name: 'routines inside and after #Если ... #КонецЕсли plus literal/comment #If',
        source: [
          'Процедура ДоУсловия()',
          '    С = "#Если Сервер Тогда"; // #If Server Then',
          '    М = "строка',
          '    |""#Если Сервер Тогда""',
          '    |конец";',
          'КонецПроцедуры',
          '#Если Сервер Тогда',
          'Процедура ВнутриУсловия()',
          '    Б = 2;',
          'КонецПроцедуры',
          '#КонецЕсли',
          'Процедура ПослеУсловия()',
          '    В = 3;',
          'КонецПроцедуры',
        ].join('\n'),
      },
      {
        name: 'unmatched #EndIf blocks all subsequent routines',
        source: [
          'Процедура Перед()',
          '    А = 1;',
          'КонецПроцедуры',
          '#EndIf',
          'Процедура После()',
          '    Б = 2;',
          'КонецПроцедуры',
        ].join('\r'),
      },
    ];

    for (const tc of cases) {
      test(tc.name, () => {
        const indexed = indexBslModuleSource({ identity: makeBslIdentity('m.bsl'), source: tc.source });
        assert.ok(indexed.routines.length > 0, 'Expected at least one routine');
        const spanIndex = createBslRoutineSpanIndex(tc.source);
        for (const routine of indexed.routines) {
          assert.deepStrictEqual(
            captureBslRoutineSpan(tc.source, routine, spanIndex),
            captureBslRoutineSpan(tc.source, routine),
            `Parity mismatch for routine ${routine.name}`,
          );
        }
      });
    }
  });

  suite('applyRoleRightsProjectionIssues indexed matching', () => {
    test('handles file, policy, multiple right issues, order preservation, and unmatched blockers', () => {
      const makeNode = (
        id: string,
        kind: string,
        label: string,
        payloadRef: string | undefined,
        children: AdapterCompareResult['nodes'] = [],
      ): AdapterCompareResult['nodes'][number] => ({
        id,
        kind,
        label,
        status: 'changed',
        mergeable: true,
        payloadRef,
        children,
      });

      const rightRead = makeNode(
        'r1',
        'roleRight',
        'Read',
        'xmlPatch:/Rights[0]/object[rights-object%3Dcatalog.items]/right[rights-right%3Dread]',
      );
      const rightUpdate = makeNode(
        'r2',
        'roleRight',
        'Update',
        'xmlPatch:/Rights[0]/object[rights-object%3Dcatalog.items]/right[rights-right%3Dupdate]',
      );
      const objItems = makeNode(
        'o1',
        'roleRightsObject',
        'Catalog.Items',
        'xmlPatch:/Rights[0]/object[rights-object%3Dcatalog.items]',
        [rightRead, rightUpdate],
      );
      const rightOther = makeNode(
        'r3',
        'roleRight',
        'Read',
        'xmlPatch:/Rights[0]/object[rights-object%3Dcatalog.other]/right[rights-right%3Dread]',
      );
      const policyNode = makeNode('p1', 'xmlProperty', 'setForNewObjects', 'xmlPatch:/Rights[0]/setForNewObjects[0]');
      const policyOther = makeNode('p2', 'xmlProperty', 'independentRightsOfChildObjects', 'xmlPatch:/Rights[0]/independentRightsOfChildObjects[0]');

      const candidateFactories = new Map(
        ['r1', 'r2', 'o1', 'r3', 'p1', 'p2'].map((id) => [id, async () => ({ ok: false as const, diagnostics: [] })]),
      );
      const result: AdapterCompareResult = {
        nodes: [objItems, rightOther, policyNode, policyOther],
        candidateFactories,
        diagnostics: [],
      };

      const issues = [
        { scope: 'policy' as const, policyName: 'setForNewObjects' as const, reason: 'Policy blocked.' },
        { scope: 'right' as const, objectQualifiedName: 'Catalog.Items', rightName: 'Read', reason: 'First reason.' },
        { scope: 'right' as const, objectQualifiedName: 'Catalog.Items', rightName: 'Read', reason: 'Second reason.' },
        { scope: 'right' as const, objectQualifiedName: 'Catalog.Missing', rightName: 'View', reason: 'Unmatched blocker.' },
      ];

      const updated = applyRoleRightsProjectionIssues(result, issues, 'C:\\left\\Roles\\R1\\Ext\\Rights.xml');
      const byId = new Map(updated.nodes.flatMap((n) => [n, ...n.children]).map((n) => [n.id, n]));

      assert.strictEqual(byId.get('r1')?.mergeable, false);
      assert.strictEqual(byId.get('r1')?.mergeState?.reason, 'First reason. Second reason.');
      assert.strictEqual(updated.candidateFactories.has('r1'), false);

      assert.strictEqual(byId.get('r2')?.mergeable, true);
      assert.strictEqual(updated.candidateFactories.has('r2'), true);

      assert.strictEqual(byId.get('o1')?.mergeable, false);
      assert.strictEqual(byId.get('o1')?.mergeState?.reason, 'First reason. Second reason.');
      assert.strictEqual(updated.candidateFactories.has('o1'), false);

      assert.strictEqual(byId.get('r3')?.mergeable, true);
      assert.strictEqual(byId.get('p1')?.mergeable, false);
      assert.strictEqual(byId.get('p2')?.mergeable, true);
      assert.ok(updated.nodes.some((n) => n.kind === 'roleRightsProjectionBlocker' && n.mergeState?.reason === 'Unmatched blocker.'));

      const fileBlocked = applyRoleRightsProjectionIssues(
        result,
        [{ scope: 'file', reason: 'Whole file blocked.' }],
        'C:\\left\\Roles\\R1\\Ext\\Rights.xml',
      );
      assert.strictEqual(fileBlocked.candidateFactories.size, 0);
      assert.ok(fileBlocked.nodes.every((n) => n.mergeable === false));
    });
  });

  suite('buildConfigurationFileManifest fast parent walk', () => {
    let tmpDir: string;

    setup(async () => {
      tmpDir = await createTempDir('1cviewer-manifest-perf-');
    });

    teardown(async () => {
      await cleanupTempDir(tmpDir);
    });

    test('resolves descriptor, direct sidecar, nested form module, and ignores outside files', async () => {
      const catXml = path.join(tmpDir, 'Catalogs', 'Items.xml');
      const catMod = path.join(tmpDir, 'Catalogs', 'Items', 'Ext', 'ObjectModule.bsl');
      const formXml = path.join(tmpDir, 'Catalogs', 'Items', 'Forms', 'ListForm.xml');
      const formMod = path.join(tmpDir, 'Catalogs', 'Items', 'Forms', 'ListForm', 'Ext', 'Form', 'Module.bsl');
      const outside = path.join(tmpDir, 'README.md');

      for (const file of [catXml, catMod, formXml, formMod, outside]) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, '// test', 'utf8');
      }

      const identities: MetadataIdentity[] = [
        {
          sourceId: 'left',
          side: 'left',
          metadataType: 'Catalog',
          qualifiedName: 'Catalog.Items',
          uuid: '11111111-1111-1111-1111-111111111111',
          filePath: catXml,
          containerPath: path.join(tmpDir, 'Catalogs', 'Items'),
          objectPath: 'Catalog.Items',
          nameSource: 'callerInput',
          uuidSource: 'xmlAttribute',
          confidence: 'strong',
        },
        {
          sourceId: 'left',
          side: 'left',
          metadataType: 'Form',
          qualifiedName: 'Catalog.Items.Form.ListForm',
          uuid: '22222222-2222-2222-2222-222222222222',
          filePath: formXml,
          containerPath: path.join(tmpDir, 'Catalogs', 'Items', 'Forms', 'ListForm'),
          objectPath: 'Catalog.Items.Form.ListForm',
          nameSource: 'callerInput',
          uuidSource: 'xmlAttribute',
          confidence: 'strong',
        },
      ];

      const manifest = await buildConfigurationFileManifest(tmpDir, { identities });
      const byRel = new Map(manifest.entries.map((entry) => [entry.relativePath.replace(/\\/g, '/'), entry.ownerObjectId]));
      assert.strictEqual(byRel.get('Catalogs/Items.xml'), 'uuid:11111111-1111-1111-1111-111111111111');
      assert.strictEqual(byRel.get('Catalogs/Items/Ext/ObjectModule.bsl'), 'uuid:11111111-1111-1111-1111-111111111111');
      assert.strictEqual(byRel.get('Catalogs/Items/Forms/ListForm.xml'), 'uuid:22222222-2222-2222-2222-222222222222');
      assert.strictEqual(byRel.get('Catalogs/Items/Forms/ListForm/Ext/Form/Module.bsl'), 'uuid:22222222-2222-2222-2222-222222222222');
      assert.strictEqual(byRel.has('README.md'), false);
    });
  });
});
