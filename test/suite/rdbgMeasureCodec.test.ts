import * as assert from 'assert';
import {
  encodeSetMeasureMode,
} from '../../src/debug/rdbg/rdbgMeasureCodec';
import { decodePingEvents } from '../../src/debug/rdbg/rdbgXmlCodec';

suite('rdbgMeasureCodec', () => {
  test('encodeSetMeasureMode emits start XML with seanceId and escapes alias', () => {
    const xml = encodeSetMeasureMode('ui-1', '11111111-2222-3333-4444-555555555555', 'My&Base<1>');
    assert.ok(xml.includes('xsi:type="rdbg:RDBGSetMeasureModeRequest"'));
    assert.ok(xml.includes('<rdbg:infoBaseAlias>My&amp;Base&lt;1&gt;</rdbg:infoBaseAlias>'));
    assert.ok(xml.includes('<rdbg:idOfDebuggerUI>ui-1</rdbg:idOfDebuggerUI>'));
    assert.ok(xml.includes('<rdbg:measureModeSeanceID>11111111-2222-3333-4444-555555555555</rdbg:measureModeSeanceID>'));
  });

  test('encodeSetMeasureMode omits measureModeSeanceID when stopping', () => {
    const xml = encodeSetMeasureMode('ui-1', undefined, 'DefAlias');
    assert.ok(xml.includes('xsi:type="rdbg:RDBGSetMeasureModeRequest"'));
    assert.ok(xml.includes('<rdbg:infoBaseAlias>DefAlias</rdbg:infoBaseAlias>'));
    assert.strictEqual(xml.includes('measureModeSeanceID'), false);
  });

  test('decodePingEvents decodes DBGUIExtCmdInfoMeasure with inline measure element (single and multiple modules/lines)', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<response xmlns="http://v8.1c.ru/8.3/debugger/debugBaseData" xmlns:rdbg="http://v8.1c.ru/8.3/debugger/debugRDBGRequestResponse" xmlns:debugDBGUICommands="http://v8.1c.ru/8.3/debugger/debugDBGUICommands" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <result xsi:type="debugDBGUICommands:DBGUIExtCmdInfoMeasure">
    <targetID>
      <id>target-1</id>
      <seanceId>seance-1</seanceId>
      <userName>Admin</userName>
      <targetType>Server</targetType>
      <infoBaseAlias>DefAlias</infoBaseAlias>
    </targetID>
    <measure>
      <targetID>
        <id>target-1</id>
        <seanceId>seance-1</seanceId>
        <userName>Admin</userName>
        <targetType>Server</targetType>
        <infoBaseAlias>DefAlias</infoBaseAlias>
      </targetID>
      <totalDurability>50000</totalDurability>
      <totalIndepServerWorkTime>12000</totalIndepServerWorkTime>
      <performanceFrequency>10000000</performanceFrequency>
      <moduleData>
        <moduleID>
          <objectID>aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa</objectID>
          <propertyID>d5963243-262e-4398-b4d7-fb16d06484f6</propertyID>
          <extensionName>MyExt</extensionName>
        </moduleID>
        <lineInfo>
          <lineNo>10</lineNo>
          <frequency>3</frequency>
          <durability>30000</durability>
          <pureDurability>15000</pureDurability>
          <serverCallSignal>1</serverCallSignal>
        </lineInfo>
        <lineInfo>
          <lineNo>20</lineNo>
          <frequency>1</frequency>
          <durability>20000</durability>
          <pureDurability>20000</pureDurability>
          <serverCallSignal>0</serverCallSignal>
        </lineInfo>
      </moduleData>
    </measure>
  </result>
</response>`;

    const events = decodePingEvents(xml);
    assert.strictEqual(events.length, 1);
    const ev = events[0];
    assert.strictEqual(ev.type, 'measureResult');
    if (ev.type === 'measureResult') {
      assert.strictEqual(ev.targetId, 'target-1');
      assert.strictEqual(ev.measure.totalDurability, 50000);
      assert.strictEqual(ev.measure.totalIndepServerWorkTime, 12000);
      assert.strictEqual(ev.measure.performanceFrequency, 10000000);
      assert.strictEqual(ev.measure.modules.length, 1);
      assert.strictEqual(ev.measure.modules[0].moduleId.objectId, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
      assert.strictEqual(ev.measure.modules[0].moduleId.extensionName, 'MyExt');
      assert.deepStrictEqual(ev.measure.modules[0].lines, [
        { lineNo: 10, frequency: 3, durability: 30000, pureDurability: 15000, serverCallSignal: 1 },
        { lineNo: 20, frequency: 1, durability: 20000, pureDurability: 20000, serverCallSignal: 0 },
      ]);
    }
  });

  test('decodePingEvents decodes base64 measureStr payload and safely skips malformed payload', () => {
    const innerXml = `<PerformanceInfoMain xmlns="http://v8.1c.ru/8.3/debugger/debugMeasure">
      <targetID><id>t-b64</id><seanceId>s-1</seanceId><userName>U</userName><targetType>Client</targetType><infoBaseAlias>Def</infoBaseAlias></targetID>
      <totalDurability>10000</totalDurability>
      <totalIndepServerWorkTime>0</totalIndepServerWorkTime>
      <performanceFrequency>10000000</performanceFrequency>
      <moduleData>
        <moduleID><objectID>bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb</objectID><propertyID>32e087ab-1491-49b6-aba7-43571b41ac2b</propertyID></moduleID>
        <lineInfo><lineNo>5</lineNo><frequency>2</frequency><durability>10000</durability><pureDurability>10000</pureDurability><serverCallSignal>0</serverCallSignal></lineInfo>
      </moduleData>
    </PerformanceInfoMain>`;
    const encoded = Buffer.from(innerXml, 'utf8').toString('base64');
    const xml = `<response xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <result xsi:type="debugDBGUICommands:DBGUIExtCmdInfoMeasure">
        <targetID><id>t-b64</id></targetID>
        <measureStr>${encoded}</measureStr>
      </result>
      <result xsi:type="debugDBGUICommands:DBGUIExtCmdInfoMeasure">
        <targetID><id>t-bad</id></targetID>
        <measureStr>${Buffer.from('<broken', 'utf8').toString('base64')}</measureStr>
      </result>
      <result xsi:type="debugDBGUICommands:DBGUIExtCmdInfoMeasure">
        <targetID><id>t-empty</id></targetID>
      </result>
    </response>`;

    const events = decodePingEvents(xml);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].type, 'measureResult');
    if (events[0].type === 'measureResult') {
      assert.strictEqual(events[0].targetId, 't-b64');
      assert.strictEqual(events[0].measure.modules[0].lines[0].lineNo, 5);
    }
  });
});
