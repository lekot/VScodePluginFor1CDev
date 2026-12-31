import * as assert from 'assert';
import { RdbgClient } from '../../src/debug/rdbg/rdbgClient';
import type { RdbgTransport } from '../../src/debug/rdbg/rdbgTransport';
import type { RdbgMeasureResultEvent } from '../../src/debug/rdbg/rdbgEvents';

function createFakeTransport(responses: Record<string, string>) {
  const sent: Array<{ command: string; body: string }> = [];
  const transport = {
    async send(command: string, body: string): Promise<string> {
      sent.push({ command, body });
      return responses[command] ?? '';
    },
    dispose(): void {
      // no-op
    },
  } as unknown as RdbgTransport;
  return { transport, sent };
}

suite('RdbgClient measure mode', () => {
  test('setMeasureMode requires attached state and sends start/stop requests', async () => {
    const { transport, sent } = createFakeTransport({
      attachDebugUI: '<response><result>registered</result></response>',
      setMeasureMode: '',
    });
    const client = new RdbgClient(transport, 'ui-1');

    await assert.rejects(() => client.setMeasureMode('seance-1'), /requires state 'attached'/);

    await client.attach('TestBase');
    await client.setMeasureMode('11111111-1111-1111-1111-111111111111');
    await client.setMeasureMode();

    const measureCalls = sent.filter((item) => item.command === 'setMeasureMode');
    assert.strictEqual(measureCalls.length, 2);
    assert.ok(measureCalls[0].body.includes('11111111-1111-1111-1111-111111111111'));
    assert.strictEqual(measureCalls[1].body.includes('measureModeSeanceID'), false);
    client.dispose();
  });

  test('polling emits measureResult event for DBGUIExtCmdInfoMeasure', async () => {
    const pingXml = `<response xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <result xsi:type="debugDBGUICommands:DBGUIExtCmdInfoMeasure">
        <targetID><id>t-1</id><seanceId>s-1</seanceId><userName>Admin</userName><targetType>Client</targetType><infoBaseAlias>Def</infoBaseAlias></targetID>
        <measure>
          <targetID><id>t-1</id><seanceId>s-1</seanceId><userName>Admin</userName><targetType>Client</targetType><infoBaseAlias>Def</infoBaseAlias></targetID>
          <totalDurability>12345</totalDurability>
          <totalIndepServerWorkTime>0</totalIndepServerWorkTime>
          <performanceFrequency>10000000</performanceFrequency>
          <moduleData>
            <moduleID><objectID>cccccccc-cccc-cccc-cccc-cccccccccccc</objectID><propertyID>a637f77f-3840-441d-a1c3-699c8c5cb7e0</propertyID></moduleID>
            <lineInfo><lineNo>7</lineNo><frequency>4</frequency><durability>12345</durability><pureDurability>12345</pureDurability><serverCallSignal>0</serverCallSignal></lineInfo>
          </moduleData>
        </measure>
      </result>
    </response>`;

    const { transport } = createFakeTransport({
      attachDebugUI: '<response><result>registered</result></response>',
      pingDebugUI: pingXml,
    });
    const client = new RdbgClient(transport, 'ui-1', 999);
    const received: RdbgMeasureResultEvent[] = [];
    client.on('measureResult', (ev) => received.push(ev));

    await client.attach('Def');
    client.startPolling(10);
    await new Promise((resolve) => setTimeout(resolve, 60));
    client.dispose();

    assert.ok(received.length >= 1);
    assert.strictEqual(received[0].targetId, 't-1');
    assert.strictEqual(received[0].measure.modules[0].lines[0].frequency, 4);
  });
});
