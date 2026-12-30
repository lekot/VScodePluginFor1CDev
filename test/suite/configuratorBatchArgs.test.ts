import * as assert from 'assert';
import {
  buildConfiguratorCreateDistributionFilesArgs,
  buildConfiguratorCreateInfobaseArgs,
  buildConfiguratorDumpExternalArgs,
  buildConfiguratorLoadConfigAndUpdateDbArgs,
  buildConfiguratorLoadExternalArgs,
  buildConfiguratorMinimalDumpArgs,
  buildConfiguratorPartialApplyArgs,
  formatConfiguratorDiagnosticCommand,
  type ConfiguratorBatchArguments,
} from '../../src/services/configurator/configuratorBatchArgs';

const JSON_STRING_TOKEN = /"(?:\\["\\/bfnrt]|\\u[0-9a-f]{4}|[^"\\])*"/giu;

suite('ConfiguratorBatchArgs', () => {
  for (const format of ['Plain', 'Hierarchical'] as const) {
    test(`dump external emits exact standalone argv with explicit ${format} format`, () => {
      const args = buildConfiguratorDumpExternalArgs({
        outputFilePath: 'C:\\logs\\out.log',
        dumpDirectory: 'C:\\src\\epf_src',
        externalFilePath: 'C:\\files\\MyProcessor.epf',
        format,
        platform: 'win32',
      });

      assert.strictEqual(args.operation, 'dumpExternal');
      assert.deepStrictEqual(args.executionArgs, [
        'DESIGNER',
        '/DisableStartupDialogs',
        '/DisableStartupMessages',
        '/Out',
        'C:\\logs\\out.log',
        '/DumpExternalDataProcessorOrReportToFiles',
        'C:\\src\\epf_src',
        'C:\\files\\MyProcessor.epf',
        '-Format',
        format,
      ]);
      assert.deepStrictEqual(args.diagnosticArgs, args.executionArgs);
    });
  }

  test('load external emits root XML before destination and never emits Format', () => {
    const args = buildConfiguratorLoadExternalArgs({
      outputFilePath: 'C:\\logs\\out.log',
      rootXmlPath: 'C:\\src\\MyProcessor.xml',
      destinationPath: 'C:\\files\\MyProcessor.epf',
      platform: 'win32',
    });

    assert.strictEqual(args.operation, 'loadExternal');
    assert.deepStrictEqual(args.executionArgs, [
      'DESIGNER',
      '/DisableStartupDialogs',
      '/DisableStartupMessages',
      '/Out',
      'C:\\logs\\out.log',
      '/LoadExternalDataProcessorOrReportFromFiles',
      'C:\\src\\MyProcessor.xml',
      'C:\\files\\MyProcessor.epf',
    ]);
    assert.strictEqual(args.executionArgs.some((token) => token.toLocaleLowerCase() === '-format'), false);
  });

  test('file-infobase argv contains F and redacts credentials without changing execution argv', () => {
    const password = 'secret\\"value\r\ninjected';
    const args = buildConfiguratorDumpExternalArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\Main Base' },
      credentials: { user: 'operator', password },
      outputFilePath: 'C:\\Logs\\dump.log',
      dumpDirectory: 'C:\\Temp\\stage',
      externalFilePath: 'C:\\files\\MyProcessor.epf',
      format: 'Plain',
      platform: 'win32',
    });

    assert.deepStrictEqual(args.executionArgs.slice(0, 3), [
      'DESIGNER',
      '/F',
      'C:\\Bases\\Main Base',
    ]);
    assert.strictEqual(args.executionArgs[args.executionArgs.indexOf('/P') + 1], password);
    assert.strictEqual(args.diagnosticArgs[args.diagnosticArgs.indexOf('/P') + 1], '<redacted>');
    assert.strictEqual(formatConfiguratorDiagnosticCommand('C:\\1C\\1cv8.exe', args).includes(password), false);
  });

  test('standalone argv rejects credentials instead of silently ignoring them', () => {
    assert.throws(
      () => buildConfiguratorLoadExternalArgs({
        credentials: { user: 'operator', password: 'secret' },
        outputFilePath: 'out.log',
        rootXmlPath: 'processor.xml',
        destinationPath: 'processor.epf',
      }),
      /credentials require an infobase execution context/iu,
    );
  });

  test('support partial apply and minimal dump require an explicit file-infobase target at runtime', () => {
    assert.throws(
      () => buildConfiguratorPartialApplyArgs({
        outputFilePath: 'out.log',
        stagingDirectory: 'stage',
        listFilePath: 'list.txt',
      } as never),
      /target is required/iu,
    );
    assert.throws(
      () => buildConfiguratorMinimalDumpArgs({
        outputFilePath: 'out.log',
        dumpDirectory: 'dump',
        listFilePath: 'list.txt',
      } as never),
      /target is required/iu,
    );
  });

  test('standalone external commands reject even an empty credentials object', () => {
    assert.throws(
      () => buildConfiguratorDumpExternalArgs({
        credentials: {},
        outputFilePath: 'out.log',
        dumpDirectory: 'dump',
        externalFilePath: 'processor.epf',
      }),
      /credentials require an infobase execution context/iu,
    );
  });

  test('diagnostic encoding preserves token boundaries and escapes quotes, backslashes and line breaks', () => {
    const executablePath = 'C:\\Program Files\\1C\\"quoted"\\1cv8.exe';
    const diagnosticArgs = [
      'DESIGNER',
      'argument with whitespace',
      'C:\\path\\with\\"quote"',
      'line-one\r\nFORGED LOG LINE',
      '/P',
      '<redacted>',
    ];
    const args: ConfiguratorBatchArguments = {
      operation: 'partialApply',
      executionArgs: [...diagnosticArgs],
      diagnosticArgs,
      outputFilePath: 'unused.log',
    };

    const formatted = formatConfiguratorDiagnosticCommand(executablePath, args);

    assert.strictEqual(formatted.includes('\r'), false);
    assert.strictEqual(formatted.includes('\n'), false);
    assert.match(formatted, /\\\\/u);
    assert.match(formatted, /\\"quoted\\"/u);
    assert.match(formatted, /\\r\\nFORGED LOG LINE/u);
    assert.match(formatted, /<redacted>/u);
    assert.deepStrictEqual(decodeDiagnosticTokens(formatted), [
      executablePath,
      ...diagnosticArgs,
    ]);
  });

  test('password redaction never changes execution argv and never leaks into diagnostics', () => {
    const password = 'secret\\"value\r\ninjected';
    const args = buildConfiguratorPartialApplyArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\Main Base' },
      outputFilePath: 'C:\\Logs\\support apply.log',
      stagingDirectory: 'C:\\Temp\\stage "quoted"',
      listFilePath: 'C:\\Temp\\apply list.txt',
      credentials: {
        user: 'operator name',
        password,
      },
      platform: 'win32',
    });
    const executionBefore = [...args.executionArgs];
    const diagnosticBefore = [...args.diagnosticArgs];

    const formatted = formatConfiguratorDiagnosticCommand('C:\\1C\\1cv8.exe', args);
    const passwordIndex = args.executionArgs.indexOf('/P');
    assert.ok(passwordIndex >= 0);
    assert.strictEqual(args.executionArgs[passwordIndex + 1], password);
    assert.strictEqual(args.diagnosticArgs[passwordIndex + 1], '<redacted>');
    assert.strictEqual(formatted.includes(password), false);
    assert.strictEqual(formatted.includes('\r'), false);
    assert.strictEqual(formatted.includes('\n'), false);
    assert.deepStrictEqual(args.executionArgs, executionBefore);
    assert.deepStrictEqual(args.diagnosticArgs, diagnosticBefore);
    assert.deepStrictEqual(decodeDiagnosticTokens(formatted), [
      'C:\\1C\\1cv8.exe',
      ...args.diagnosticArgs,
    ]);
  });

  test('createInfobase emits CREATEINFOBASE File connection string and validates unsafe characters', () => {
    const args = buildConfiguratorCreateInfobaseArgs({
      infobaseDirectory: 'C:\\Temp\\ib with spaces',
      outputFilePath: 'C:\\Temp\\create.log',
      platform: 'win32',
    });

    assert.strictEqual(args.operation, 'createInfobase');
    assert.deepStrictEqual(args.executionArgs, [
      'CREATEINFOBASE',
      "File='C:\\Temp\\ib with spaces';",
      '/DisableStartupDialogs',
      '/DisableStartupMessages',
      '/Out',
      'C:\\Temp\\create.log',
    ]);
    assert.deepStrictEqual(args.diagnosticArgs, args.executionArgs);

    for (const bad of ['', '   ', 'C:\\bad"quote', "C:\\bad'quote", 'C:\\bad;semi', 'C:\\bad\nline', 'C:\\bad\rline']) {
      assert.throws(() => buildConfiguratorCreateInfobaseArgs({
        infobaseDirectory: bad,
        outputFilePath: 'C:\\Temp\\create.log',
        platform: 'win32',
      }));
    }
  });

  test('loadConfigAndUpdateDb emits file target, credentials redaction, LoadConfigFromFiles and UpdateDBCfg', () => {
    const args = buildConfiguratorLoadConfigAndUpdateDbArgs({
      target: { type: 'file', filePath: 'C:\\Temp\\ib1' },
      sourceDirectory: 'C:\\Repo\\Config',
      outputFilePath: 'C:\\Temp\\load.log',
      credentials: { user: 'Admin', password: 'pw!' },
      platform: 'win32',
    });

    assert.strictEqual(args.operation, 'loadConfigAndUpdateDb');
    assert.deepStrictEqual(args.executionArgs, [
      'DESIGNER',
      '/F',
      'C:\\Temp\\ib1',
      '/DisableStartupDialogs',
      '/DisableStartupMessages',
      '/Out',
      'C:\\Temp\\load.log',
      '/N',
      'Admin',
      '/P',
      'pw!',
      '/LoadConfigFromFiles',
      'C:\\Repo\\Config',
      '/UpdateDBCfg',
    ]);
    assert.strictEqual(args.diagnosticArgs[args.diagnosticArgs.indexOf('/P') + 1], '<redacted>');
    assert.strictEqual(args.diagnosticArgs.includes('pw!'), false);

    assert.throws(() => buildConfiguratorLoadConfigAndUpdateDbArgs({
      target: { type: 'server', server: 'srv', database: 'db' } as unknown as { type: 'file'; filePath: string },
      sourceDirectory: 'C:\\Repo\\Config',
      outputFilePath: 'C:\\Temp\\load.log',
    }));
  });

  test('createDistributionFiles supports cf-only, cfu-only, combined, multi -f/-v, WarningAsError, file and server targets', () => {
    const cfOnly = buildConfiguratorCreateDistributionFilesArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\App' },
      outputFilePath: 'C:\\Logs\\dist.log',
      cfFilePath: 'C:\\Releases\\App_1.0.0.1.cf',
      platform: 'win32',
    });
    assert.strictEqual(cfOnly.operation, 'createDistributionFiles');
    assert.deepStrictEqual(cfOnly.executionArgs, [
      'DESIGNER',
      '/F',
      'C:\\Bases\\App',
      '/DisableStartupDialogs',
      '/DisableStartupMessages',
      '/Out',
      'C:\\Logs\\dist.log',
      '/CreateDistributionFiles',
      '-cffile',
      'C:\\Releases\\App_1.0.0.1.cf',
    ]);

    const cfuOnlyMulti = buildConfiguratorCreateDistributionFilesArgs({
      target: { type: 'server', server: 'srv01:1541', database: 'AppProd' },
      credentials: { user: 'ReleaseBot', password: 'top-secret-password' },
      outputFilePath: 'C:\\Logs\\dist.log',
      cfuFilePath: 'C:\\Releases\\App_1.0.0.3.cfu',
      previousCfPaths: ['C:\\Releases\\v1.cf', 'C:\\Releases\\v2.cf'],
      previousVersions: ['1.0.0.0'],
      warningAsError: true,
      platform: 'win32',
    });
    assert.deepStrictEqual(cfuOnlyMulti.executionArgs, [
      'DESIGNER',
      '/S',
      'srv01:1541\\AppProd',
      '/DisableStartupDialogs',
      '/DisableStartupMessages',
      '/Out',
      'C:\\Logs\\dist.log',
      '/N',
      'ReleaseBot',
      '/P',
      'top-secret-password',
      '/CreateDistributionFiles',
      '-cfufile',
      'C:\\Releases\\App_1.0.0.3.cfu',
      '-f',
      'C:\\Releases\\v1.cf',
      '-f',
      'C:\\Releases\\v2.cf',
      '-v',
      '1.0.0.0',
      '-WarningAsError',
    ]);
    assert.strictEqual(cfuOnlyMulti.diagnosticArgs[cfuOnlyMulti.diagnosticArgs.indexOf('/P') + 1], '<redacted>');
    assert.strictEqual(cfuOnlyMulti.diagnosticArgs.includes('top-secret-password'), false);

    const combined = buildConfiguratorCreateDistributionFilesArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\App' },
      outputFilePath: 'C:\\Logs\\dist.log',
      cfFilePath: 'C:\\Releases\\v2.cf',
      cfuFilePath: 'C:\\Releases\\v2.cfu',
      previousCfPaths: ['C:\\Releases\\v1.cf'],
      platform: 'win32',
    });
    assert.deepStrictEqual(combined.executionArgs.slice(7), [
      '/CreateDistributionFiles',
      '-cffile',
      'C:\\Releases\\v2.cf',
      '-cfufile',
      'C:\\Releases\\v2.cfu',
      '-f',
      'C:\\Releases\\v1.cf',
    ]);
  });

  test('createDistributionFiles rejects missing outputs, cfu without previous versions, and unsafe server targets', () => {
    assert.throws(() => buildConfiguratorCreateDistributionFilesArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\App' },
      outputFilePath: 'C:\\Logs\\dist.log',
    }), /cfFilePath or cfuFilePath/iu);

    assert.throws(() => buildConfiguratorCreateDistributionFilesArgs({
      target: { type: 'file', filePath: 'C:\\Bases\\App' },
      outputFilePath: 'C:\\Logs\\dist.log',
      cfuFilePath: 'C:\\Releases\\v2.cfu',
    }), /previous/iu);

    for (const target of [
      { type: 'server' as const, server: '', database: 'db' },
      { type: 'server' as const, server: 'srv', database: '' },
      { type: 'server' as const, server: 'srv\r\nInject', database: 'db' },
      { type: 'server' as const, server: 'srv', database: 'db name\ninjected' },
    ]) {
      assert.throws(() => buildConfiguratorCreateDistributionFilesArgs({
        target,
        outputFilePath: 'C:\\Logs\\dist.log',
        cfFilePath: 'C:\\Releases\\v1.cf',
      }));
    }
  });
});

function decodeDiagnosticTokens(formatted: string): string[] {
  const encoded = formatted.match(JSON_STRING_TOKEN) ?? [];
  assert.strictEqual(encoded.join(' '), formatted, 'Diagnostic output must contain only JSON string tokens.');
  return encoded.map((token) => JSON.parse(token) as string);
}
