import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { RdbgPerformanceInfo } from '../../src/debug/rdbg/rdbgTypes';
import type { RdbgMeasureResultEvent } from '../../src/debug/rdbg/rdbgEvents';
import { PerformanceMeasureAggregator } from '../../src/debug/performanceMeasure/performanceMeasureAggregator';
import { PerformanceMeasureSessionBridge } from '../../src/debug/performanceMeasure/performanceMeasureSessionBridge';

function makeChunk(overrides: Partial<RdbgPerformanceInfo> = {}): RdbgPerformanceInfo {
  return {
    target: {
      id: 'target-srv',
      seanceId: 's-1',
      userName: 'Admin',
      targetType: 'Server',
      infobaseAlias: 'Def',
    },
    totalDurability: 100_000,
    totalIndepServerWorkTime: 20_000,
    performanceFrequency: 10_000_000, // 10_000 ticks = 1 ms
    modules: [],
    ...overrides,
  };
}

suite('PerformanceMeasureAggregator & SessionBridge', () => {
  let tempRoot: string;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-perf-agg-'));
  });

  teardown(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test('produces safe zeroed snapshot when empty (no NaN or Infinity)', () => {
    const agg = new PerformanceMeasureAggregator({ seanceId: 's-empty', startedAt: 1000 });
    const snap = agg.buildSnapshot();
    assert.strictEqual(snap.seanceId, 's-empty');
    assert.strictEqual(snap.totalTimeMs, 0);
    assert.strictEqual(snap.totalSelfTimeMs, 0);
    assert.strictEqual(snap.lineCount, 0);
    assert.strictEqual(snap.modules.length, 0);
    assert.strictEqual(snap.hotLines.length, 0);
    assert.strictEqual(Number.isFinite(snap.totalTimeMs), true);
  });

  test('aggregates multiple chunks across targets, resolves BSL routines, handles module-body and unresolved modules', async () => {
    const bslPath = path.join(tempRoot, 'CommonModules', 'Orders', 'Ext', 'Module.bsl');
    await fs.mkdir(path.dirname(bslPath), { recursive: true });
    await fs.writeFile(
      bslPath,
      [
        'Перем Кеш;', // line 1 (module body)
        'Кеш = Новый Соответствие;', // line 2 (module body)
        '',
        'Процедура ОбработатьЗаказ(Заказ) Экспорт', // line 4
        '  Сумма = ПолучитьСумму(Заказ);', // line 5
        '  ЗаписатьВБазу(Заказ, Сумма);', // line 6
        'КонецПроцедуры', // line 7
        '',
        'Функция ПолучитьСумму(Заказ)', // line 9
        '  Возврат Заказ.Сумма * 1.2;', // line 10
        'КонецФункции', // line 11
      ].join('\n'),
      'utf8'
    );

    const modA = {
      objectId: '11111111-1111-1111-1111-111111111111',
      propertyId: 'd5963243-262e-4398-b4d7-fb16d06484f6',
    };
    const modUnresolved = {
      objectId: '99999999-9999-9999-9999-999999999999',
      propertyId: 'd5963243-262e-4398-b4d7-fb16d06484f6',
    };

    const agg = new PerformanceMeasureAggregator({
      seanceId: 's-42',
      startedAt: 5000,
      resolveModulePath: (moduleId) =>
        moduleId.objectId === modA.objectId ? bslPath : undefined,
      resolveModuleLabel: (moduleId) =>
        moduleId.objectId === modA.objectId ? 'CommonModule.Orders' : undefined,
    });

    agg.ingest(
      makeChunk({
        totalDurability: 500_000,
        totalIndepServerWorkTime: 100_000,
        performanceFrequency: 10_000_000,
        modules: [
          {
            moduleId: modA,
            lines: [
              { lineNo: 2, frequency: 1, durability: 10_000, pureDurability: 10_000, serverCallSignal: 0 },
              { lineNo: 5, frequency: 2, durability: 300_000, pureDurability: 50_000, serverCallSignal: 1 },
              { lineNo: 10, frequency: 2, durability: 250_000, pureDurability: 250_000, serverCallSignal: 0 },
            ],
          },
          {
            moduleId: modUnresolved,
            lines: [
              { lineNo: 3, frequency: 5, durability: 40_000, pureDurability: 40_000, serverCallSignal: 2 },
            ],
          },
        ],
      }),
      [{ extensionName: '', root: tempRoot }]
    );

    // Second chunk hits same line 10 from a second target
    agg.ingest(
      makeChunk({
        target: { id: 'target-cli', seanceId: 's-2', userName: 'Admin', targetType: 'Client', infobaseAlias: 'Def' },
        totalDurability: 100_000,
        totalIndepServerWorkTime: 0,
        performanceFrequency: 0, // fallback to default frequency (10_000_000)
        modules: [
          {
            moduleId: modA,
            lines: [
              { lineNo: 10, frequency: 3, durability: 50_000, pureDurability: 50_000, serverCallSignal: 0 },
            ],
          },
        ],
      }),
      []
    );

    const snap = agg.buildSnapshot();
    assert.strictEqual(snap.targets.length, 2);
    assert.strictEqual(snap.lineCount, 4);
    assert.strictEqual(snap.totalServerCalls, 3);
    assert.strictEqual(snap.modules.length, 2);
    assert.strictEqual(Math.round(snap.totalSelfTimeMs), 40); // (10k + 50k + 250k + 40k + 50k) / 10_000 = 40ms

    // Top module is CommonModule.Orders (36ms self)
    const topMod = snap.modules[0];
    assert.strictEqual(topMod.label, 'CommonModule.Orders');
    assert.strictEqual(topMod.filePath, bslPath);
    assert.strictEqual(topMod.routines.length, 3);
    assert.strictEqual(topMod.routines[0].name, 'ПолучитьСумму');
    assert.strictEqual(topMod.routines[0].lines[0].calls, 5); // 2 + 3
    assert.strictEqual(Math.round(topMod.routines[0].selfTimeMs), 30); // (250k + 50k)/10k
    assert.ok(topMod.routines[0].lines[0].sourceText.includes('Заказ.Сумма'));
    assert.ok(topMod.routines.some((r) => r.name === '<Тело модуля>'));

    // Unresolved module falls back gracefully
    const unresolvedMod = snap.modules[1];
    assert.strictEqual(unresolvedMod.filePath, undefined);
    assert.ok(unresolvedMod.label.includes('99999999'));

    // Hot lines sorted descending by selfTimeMs
    assert.strictEqual(snap.hotLines[0].lineNo, 10);
    assert.strictEqual(snap.hotLines[0].calls, 5);
  });

  test('PerformanceMeasureSessionBridge handles custom requests, forwards events, and stops safely', async () => {
    const calls: Array<string | undefined> = [];
    const client = {
      async setMeasureMode(seanceId?: string): Promise<void> {
        calls.push(seanceId);
      },
    };
    const bridge = new PerformanceMeasureSessionBridge(() => client);

    const startRes = await bridge.handleCustomRequest('cdtSetMeasureMode', { enabled: true });
    assert.strictEqual(startRes.handled, true);
    assert.strictEqual((startRes.body as { active: boolean }).active, true);
    const seanceId = (startRes.body as { seanceId: string }).seanceId;
    assert.ok(seanceId);
    assert.strictEqual(calls[0], seanceId);

    const stateRes = await bridge.handleCustomRequest('cdtGetMeasureState', {});
    assert.deepStrictEqual(stateRes, {
      handled: true,
      body: { active: true, seanceId },
    });

    const emitted: Array<{ event: string; body: unknown }> = [];
    const ev: RdbgMeasureResultEvent = {
      type: 'measureResult',
      targetId: 't-1',
      measure: makeChunk(),
    };
    bridge.emitMeasureEvent(ev, [{ extensionName: '', root: tempRoot }], (e) => {
      emitted.push(e as { event: string; body: unknown });
    });
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].event, 'cdtMeasureResult');
    assert.strictEqual((emitted[0].body as { seanceId: string }).seanceId, seanceId);

    await bridge.stopIfActive();
    assert.strictEqual(calls[1], undefined);
    assert.deepStrictEqual(await bridge.handleCustomRequest('cdtGetMeasureState', {}), {
      handled: true,
      body: { active: false, seanceId: undefined },
    });

    // Unknown request is not handled
    assert.strictEqual((await bridge.handleCustomRequest('otherCmd', {})).handled, false);
  });
});
