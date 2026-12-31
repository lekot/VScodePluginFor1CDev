import * as assert from 'assert';
import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import * as net from 'net';
import { resolveConfiguratorExecutableForStandalone } from '../../src/services/configurator/configuratorExecutableResolver';
import * as path from 'path';
import { RdbgClient } from '../../src/debug/rdbg/rdbgClient';
import { RdbgTransport } from '../../src/debug/rdbg/rdbgTransport';

const RUN_LIVE = process.env.CDT_RUN_1CV8_MEASURE_TESTS === '1';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

async function waitForDbgs(url: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`dbgs did not become ready at ${url}`);
}

suite('RdbgMeasureLive (dbgs.exe)', function () {
  this.timeout(60_000);

  let dbgs: ChildProcess | undefined;

  teardown(() => {
    if (dbgs) {
      dbgs.kill();
      dbgs = undefined;
    }
  });

  test('attaches to real dbgs.exe and toggles setMeasureMode start/stop cleanly', async function () {
    if (!RUN_LIVE) {
      this.skip();
      return;
    }
    const resolved = resolveConfiguratorExecutableForStandalone();
    if (resolved.status !== 'resolved') {
      throw new Error(`1C platform not found: ${resolved.message}`);
    }
    const dbgsExe = path.join(path.dirname(resolved.path), process.platform === 'win32' ? 'dbgs.exe' : 'dbgs');
    const port = await getFreePort();
    dbgs = spawn(dbgsExe, ['--addr=127.0.0.1', `--port=${port}`], { windowsHide: true });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForDbgs(`${baseUrl}/e1crdbg/rdbg`);

    const uiId = randomUUID();
    const transport = new RdbgTransport(baseUrl, uiId);
    const client = new RdbgClient(transport, uiId);
    try {
      await client.attach('DefAlias');
      await client.setMeasureMode(randomUUID());
      await client.setMeasureMode(undefined);
      await client.detach();
      assert.strictEqual(client.state, 'disconnected');
    } finally {
      client.dispose();
    }
  });
});
