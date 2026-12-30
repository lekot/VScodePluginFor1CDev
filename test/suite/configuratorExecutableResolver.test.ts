import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import type { InfobaseEntry } from '../../src/infobases/models/infobaseEntry';
import {
  resolveConfiguratorExecutable,
  resolveConfiguratorExecutableForStandalone,
} from '../../src/services/configurator/configuratorExecutableResolver';
import type { PlatformDetectorDeps, PlatformInstall } from '../../src/services/platformDetector';

const INSTALLS: PlatformInstall[] = [
  {
    version: '8.3.23.2157',
    bitness: '64',
    thickExe: 'C:\\Program Files\\1cv8\\8.3.23.2157\\bin\\1cv8.exe',
    thinExe: 'C:\\Program Files\\1cv8\\8.3.23.2157\\bin\\1cv8c.exe',
  },
  {
    version: '8.3.27.1859',
    bitness: '64',
    thickExe: 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8.exe',
    thinExe: 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8c.exe',
  },
];

function createDeps(existingPaths: readonly string[] = []): PlatformDetectorDeps {
  const existing = new Set(existingPaths.map((item) => item.toLowerCase()));
  return {
    platform: 'win32',
    env: {},
    existsSync: (targetPath: string) => existing.has(targetPath.toLowerCase()),
    statSync: () => ({ isDirectory: () => false }) as ReturnType<PlatformDetectorDeps['statSync']>,
    readdirSync: () => [],
  };
}

function makeEntry(type: InfobaseEntry['type']): InfobaseEntry {
  return {
    id: `id-${type}`,
    name: `IB ${type}`,
    type,
    ...(type === 'file' ? { filePath: 'C:\\Bases\\FileIb' } : {}),
    ...(type === 'server' ? { server: 'srv01', database: 'app' } : {}),
    ...(type === 'web' ? { webUrl: 'https://example.local/app' } : {}),
    hasStoredPassword: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

suite('ConfiguratorExecutableResolver', () => {
  test('rejects server entry by default to keep file-only contracts unchanged', () => {
    const result = resolveConfiguratorExecutable(makeEntry('server'), {
      configuredPath: '',
      detectorDeps: createDeps(),
      discoverInstalls: () => INSTALLS,
    });
    assert.strictEqual(result.status, 'failed');
    if (result.status === 'failed') {
      assert.strictEqual(result.errorCode, 'CONFIGURATOR_TARGET_UNSUPPORTED');
    }
  });

  test('resolves thick executable for server entry when allowServerTarget is true', () => {
    const result = resolveConfiguratorExecutable(makeEntry('server'), {
      allowServerTarget: true,
      configuredPath: '',
      detectorDeps: createDeps(),
      discoverInstalls: () => INSTALLS,
    });
    assert.deepStrictEqual(result, {
      status: 'resolved',
      path: 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8.exe',
      version: '8.3.27.1859',
      source: 'discovery',
    });
  });

  test('still rejects web entry even when allowServerTarget is true', () => {
    const result = resolveConfiguratorExecutable(makeEntry('web'), {
      allowServerTarget: true,
      configuredPath: '',
      detectorDeps: createDeps(),
      discoverInstalls: () => INSTALLS,
    });
    assert.strictEqual(result.status, 'failed');
    if (result.status === 'failed') {
      assert.strictEqual(result.errorCode, 'CONFIGURATOR_TARGET_UNSUPPORTED');
    }
  });

  test('resolveConfiguratorExecutableForStandalone resolves from discovery or configured path', () => {
    const discovered = resolveConfiguratorExecutableForStandalone({
      configuredPath: '',
      requiredVersion: '8.3.23.2157',
      detectorDeps: createDeps(),
      discoverInstalls: () => INSTALLS,
    });
    assert.deepStrictEqual(discovered, {
      status: 'resolved',
      path: 'C:\\Program Files\\1cv8\\8.3.23.2157\\bin\\1cv8.exe',
      version: '8.3.23.2157',
      source: 'discovery',
    });

    const configuredExe = 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8.exe';
    const fromSettings = resolveConfiguratorExecutableForStandalone({
      configuredPath: configuredExe,
      detectorDeps: createDeps([configuredExe]),
      discoverInstalls: () => [],
    });
    assert.deepStrictEqual(fromSettings, {
      status: 'resolved',
      path: configuredExe,
      version: '8.3.27.1859',
      source: 'settings',
    });
  });
});
