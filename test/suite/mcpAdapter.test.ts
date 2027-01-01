import * as assert from 'assert';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type * as vscode from 'vscode';
import type { AgentResult } from '../../src/agent/types';
import {
  ALL_MCP_OPERATIONS,
  DEPRECATED_MCP_OPERATIONS,
  MCP_OPERATION_CATALOG,
  MCP_TOOL_CATALOG,
  mapAgentResult,
  registerMcpTools,
} from '../../src/agent/mcpAdapter/toolCatalog';

type ToolHandler = (
  args: Record<string, unknown>,
  extra: { signal: AbortSignal },
) => Promise<CallToolResult>;

interface RegisteredTool {
  readonly name: string;
  readonly config: {
    readonly inputSchema: { safeParse(value: unknown): { success: boolean } };
    readonly annotations?: {
      readonly readOnlyHint?: boolean;
      readonly destructiveHint?: boolean;
      readonly idempotentHint?: boolean;
      readonly openWorldHint?: boolean;
    };
  };
  readonly handler: ToolHandler;
}

function captureRegisteredTools(
  executeCommand: (command: string, args: Record<string, unknown>, cancellation?: vscode.CancellationToken) => Promise<unknown>,
): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const server = {
    registerTool(name: string, config: RegisteredTool['config'], handler: ToolHandler): void {
      tools.push({ name, config, handler });
    },
  } as unknown as McpServer;
  registerMcpTools(server, executeCommand);
  return tools;
}

function signal(aborted = false): AbortSignal {
  const controller = new AbortController();
  if (aborted) {
    controller.abort();
  }
  return controller.signal;
}

suite('MCP adapter: tool contract', () => {
  test('registerMcpTools exposes exactly seven compact schemas and annotation objects by default', () => {
    const previous = process.env.CDT_MCP_LEGACY_TOOLS;
    delete process.env.CDT_MCP_LEGACY_TOOLS;
    try {
      const tools = captureRegisteredTools(async () => ({ success: true }));
      assert.strictEqual(tools.length, 7);
      assert.deepStrictEqual(
        tools.map(({ name, config }) => ({ name, annotations: config.annotations })),
        MCP_TOOL_CATALOG.map(({ name, annotations }) => ({ name, annotations })),
      );
      for (const [index, registered] of tools.entries()) {
        assert.strictEqual(registered.config.inputSchema, MCP_TOOL_CATALOG[index].inputSchema);
      }
    } finally {
      if (previous !== undefined) {
        process.env.CDT_MCP_LEGACY_TOOLS = previous;
      }
    }
  });

  test('legacy opt-in registers all 115 operations (90 active + 25 deprecated) alongside the seven compact tools', () => {
    const previous = process.env.CDT_MCP_LEGACY_TOOLS;
    process.env.CDT_MCP_LEGACY_TOOLS = '1';
    try {
      const tools = captureRegisteredTools(async () => ({ success: true }));
      assert.strictEqual(tools.length, 122);
      assert.deepStrictEqual(
        tools.slice(0, MCP_TOOL_CATALOG.length).map(({ name }) => name),
        MCP_TOOL_CATALOG.map(({ name }) => name),
      );
      assert.deepStrictEqual(
        tools.slice(MCP_TOOL_CATALOG.length).map(({ name }) => name),
        ALL_MCP_OPERATIONS.map(({ name }) => name),
      );
      assert.strictEqual(MCP_OPERATION_CATALOG.length, 90);
      assert.strictEqual(DEPRECATED_MCP_OPERATIONS.length, 25);
      assert.ok(tools.some(({ name }) => name === 'cdt_roles_set_rights'));
      assert.ok(tools.some(({ name }) => name === 'cdt_object_model_action'));
      assert.ok(tools.some(({ name }) => name === 'cdt_object_model_live_action'));
    } finally {
      if (previous === undefined) {
        delete process.env.CDT_MCP_LEGACY_TOOLS;
      } else {
        process.env.CDT_MCP_LEGACY_TOOLS = previous;
      }
    }
  });

  test('cdt_catalog lists 90 canonical operations by default, 115 with includeDeprecated, and marks deprecated replacements', async () => {
    const tools = captureRegisteredTools(async () => {
      assert.fail('cdt_catalog must not dispatch Agent commands');
    });
    const catalog = tools.find(({ name }) => name === 'cdt_catalog')!;
    const list = await catalog.handler({}, { signal: signal() });
    const listed = list.structuredContent as unknown as {
      success: boolean;
      data: { operations: Array<{ name: string; profile: string }> };
    };
    assert.strictEqual(listed.success, true);
    assert.deepStrictEqual(
      listed.data.operations.map(({ name, profile }) => ({ name, profile })),
      MCP_OPERATION_CATALOG.map(({ name, profile }) => ({ name, profile })),
    );
    assert.strictEqual(listed.data.operations.length, 90);
    assert.ok(!listed.data.operations.some(({ name }) => name === 'cdt_forms_exec'));
    assert.ok(!listed.data.operations.some(({ name }) => name === 'cdt_roles_set_rights'));

    const listAll = await catalog.handler({ includeDeprecated: true }, { signal: signal() });
    const listedAll = listAll.structuredContent as unknown as {
      success: boolean;
      data: { operations: Array<{ name: string; deprecated?: boolean; replacement?: string }> };
    };
    assert.strictEqual(listedAll.data.operations.length, 115);
    const depRole = listedAll.data.operations.find(({ name }) => name === 'cdt_roles_set_rights');
    assert.strictEqual(depRole?.deprecated, true);
    assert.strictEqual(depRole?.replacement, 'cdt_object_model_update');

    const depDetail = await catalog.handler({ operation: 'cdt_roles_set_rights' }, { signal: signal() });
    const depData = depDetail.structuredContent as unknown as {
      success: boolean;
      data?: { operation?: { name: string; deprecated?: boolean; replacement?: string; migrationHint?: string; inputSchema: Record<string, unknown> } };
    };
    assert.strictEqual(depData.success, true);
    assert.strictEqual(depData.data?.operation?.deprecated, true);
    assert.strictEqual(depData.data?.operation?.replacement, 'cdt_object_model_update');
    assert.ok(depData.data?.operation?.migrationHint);

    for (const operation of ALL_MCP_OPERATIONS) {
      const result = await catalog.handler({ operation: operation.name }, { signal: signal() });
      const described = result.structuredContent as unknown as {
        success: boolean;
        data?: { operation?: { name: string; inputSchema: Record<string, unknown> } };
      };
      assert.strictEqual(result.isError, undefined, `${operation.name}: serialization`);
      assert.strictEqual(described.success, true, `${operation.name}: catalog result`);
      assert.strictEqual(described.data?.operation?.name, operation.name);
      const schema = described.data?.operation?.inputSchema;
      if (operation.name === 'cdt_forms_native') {
        const actionSchemas = schema?.oneOf as Array<{
          type?: string;
          properties?: { action?: { const?: string } };
        }> | undefined;
        assert.strictEqual(actionSchemas?.length, 14, 'native forms must serialize all supported native actions');
        assert.ok(actionSchemas?.every((variant) => variant.type === 'object' && variant.properties?.action?.const));
      } else {
        assert.strictEqual(schema?.type, 'object');
        assert.ok(schema?.properties, `${operation.name}: JSON Schema properties`);
      }
    }

    const unknown = await catalog.handler({ operation: 'cdt_no_such_operation' }, { signal: signal() });
    assert.strictEqual(unknown.isError, true);
    assert.strictEqual(
      (unknown.structuredContent as unknown as { code: string }).code,
      'MCP_OPERATION_NOT_FOUND',
    );
  });
});

suite('MCP adapter: AgentResult mapping and dispatch', () => {
  test('maps success without changing structured content and emits its JSON copy', () => {
    const source = { success: true, data: { objects: [{ name: 'Goods' }] } };
    const mapped = mapAgentResult(source as unknown as AgentResult);
    assert.deepStrictEqual(mapped.structuredContent, source);
    assert.strictEqual(mapped.isError, undefined);
    assert.deepStrictEqual(JSON.parse(mapped.content[0].type === 'text' ? mapped.content[0].text : ''), source);
  });

  test('maps Agent API errors to isError while preserving the envelope', () => {
    const source = { success: false, code: 'NOT_FOUND', error: 'No object' };
    const mapped = mapAgentResult(source);
    assert.strictEqual(mapped.isError, true);
    assert.deepStrictEqual(mapped.structuredContent, source);
  });

  test('representative tools including both external processor commands dispatch generically', async () => {
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const tools = captureRegisteredTools(async (command, args) => {
      calls.push({ command, args });
      return { success: true, data: { ok: true } };
    });
    const cases: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
      ['cdt_read', 'cdt_list_objects', { type: 'Catalog', query: 'good' }, '1c-metadata-tree.agent.listObjects'],
      ['cdt_write', 'cdt_object_model_update', { aspect: 'form', formPath: 'CommonForms/Editor/Ext/Form.xml', patch: { operations: [{ type: 'setElementIdentity', element: { id: '1' }, name: 'Renamed' }] }, dryRun: true }, '1c-metadata-tree.agent.objectModel.update'],
      ['cdt_read', 'cdt_cfe_list_projects', { configurationId: 'cfg' }, '1c-metadata-tree.agent.cfe.listProjects'],
      ['cdt_write_idempotent', 'cdt_cfe_borrow_object', { extensionConfigurationId: 'cfg', sourceDotPath: 'Catalog.Goods' }, '1c-metadata-tree.agent.cfe.borrowObject'],
      ['cdt_write', 'cdt_create_object', { type: 'Catalog', name: 'Goods' }, '1c-metadata-tree.agent.createObject'],
      ['cdt_write', 'cdt_duplicate_object', { path: 'Catalog.Goods', newName: 'GoodsCopy', dryRun: true, ifRev: 'a'.repeat(64) }, '1c-metadata-tree.agent.duplicateObject'],
      ['cdt_write_live', 'cdt_debug_stop', { sessionId: 's1' }, '1c-metadata-tree.agent.debug.stop'],
      ['cdt_read_live', 'cdt_forms_status', {}, '1c-metadata-tree.agent.forms.status'],
      ['cdt_write_live', 'cdt_object_model_live_action', { action: 'skd.validate', templatePath: 'template.xml', background: true }, '1c-metadata-tree.agent.objectModel.liveAction'],
      ['cdt_read', 'cdt_object_model_get', { path: 'XDTOPackage.p', aspect: 'xdtoCompare', options: { source: '<x/>' } }, '1c-metadata-tree.agent.objectModel.get'],
      ['cdt_read', 'cdt_compare_start', { sourcePath: 'C:/source' }, '1c-metadata-tree.agent.compare.start'],
      ['cdt_write', 'cdt_compare_execute', { sessionId: 'cmp-1', previewId: 'preview-1', destructiveConfirmed: true }, '1c-metadata-tree.agent.compare.execute'],
      [
        'cdt_write_live',
        'cdt_dump_external_processor',
        {
          srcPath: 'C:/work/Processor.epf',
          format: 'Plain',
          background: true,
          context: { kind: 'standalone', acknowledgeTypeLoss: true },
        },
        '1c-metadata-tree.agent.dumpExternalProcessor',
      ],
      [
        'cdt_write_live',
        'cdt_build_external_processor',
        {
          rootXmlPath: 'C:/work/Report_src/Report.xml',
          background: true,
          context: { kind: 'infobase', infobasePath: 'C:/db' },
        },
        '1c-metadata-tree.agent.buildExternalProcessor',
      ],
    ];
    for (const [toolName, operation, args] of cases) {
      const target = tools.find((candidate) => candidate.name === toolName)!;
      const result = await target.handler({ operation, arguments: args }, { signal: signal() });
      assert.strictEqual(result.isError, undefined, operation);
    }

    assert.deepStrictEqual(calls, cases.map(([, , args, command]) => ({ command, args })));

    // Deprecated narrow operations are rejected on default compact tools, accepted under CDT_MCP_LEGACY_TOOLS=1
    const defaultWrite = tools.find((c) => c.name === 'cdt_write')!;
    const rejectedLegacy = await defaultWrite.handler(
      { operation: 'cdt_roles_set_rights', arguments: { roleName: 'R', objects: ['Catalog.G: @view'] } },
      { signal: signal() },
    );
    assert.strictEqual(rejectedLegacy.isError, true);

    const prevLegacy = process.env.CDT_MCP_LEGACY_TOOLS;
    process.env.CDT_MCP_LEGACY_TOOLS = '1';
    try {
      const legacyTools = captureRegisteredTools(async () => ({ success: true }));
      const legacyWrite = legacyTools.find((c) => c.name === 'cdt_write')!;
      const acceptedLegacy = await legacyWrite.handler(
        { operation: 'cdt_roles_set_rights', arguments: { roleName: 'R', objects: ['Catalog.G: @view'] } },
        { signal: signal() },
      );
      assert.strictEqual(acceptedLegacy.isError, undefined);
    } finally {
      if (prevLegacy === undefined) { delete process.env.CDT_MCP_LEGACY_TOOLS; } else { process.env.CDT_MCP_LEGACY_TOOLS = prevLegacy; }
    }
  });

  test('cdt_resolve_source_address dispatches cleanly through MCP with a found tree node', async () => {
    const tools = captureRegisteredTools(async (command, args) => {
      if (command === '1c-metadata-tree.agent.resolveSourceAddress') {
        return {
          success: true,
          configurationId: 'cfg-1',
          data: {
            sourceSet: 'main',
            dotPath: 'Catalog.Goods',
            configRoot: 'C:/base',
            configurationId: 'cfg-1',
            resolvedPath: {
              rootTag: 'Catalog',
              objectName: 'Goods',
              fullPath: 'C:/base/Catalogs/Goods.xml',
              metadataDir: 'Catalogs',
              relativeXmlPath: 'Catalogs/Goods.xml',
            },
            treeNode: {
              id: 'Catalog.Goods',
              name: 'Goods',
              type: 'Catalog',
              filePath: 'C:/base/Catalogs/Goods.xml',
              hasChildren: false,
              properties: { Synonym: 'Goods' },
            },
          },
        };
      }
      return { success: false, error: 'unknown command' };
    });

    const target = tools.find((candidate) => candidate.name === 'cdt_read')!;
    const result = await target.handler({
      operation: 'cdt_resolve_source_address',
      arguments: { address: 'main:Catalog.Goods' },
    }, { signal: signal() });

    assert.strictEqual(result.isError, undefined);
    assert.strictEqual(result.content.length, 1);
    assert.strictEqual(result.content[0].type, 'text');
    const parsed = JSON.parse(result.content[0].text) as {
      success: boolean;
      data: {
        treeNode: {
          id: string;
          name: string;
          type: string;
          properties?: { Synonym?: string };
        };
      };
    };
    assert.strictEqual(parsed.success, true);
    assert.strictEqual(parsed.data.treeNode.name, 'Goods');
    assert.strictEqual(parsed.data.treeNode.properties?.Synonym, 'Goods');
  });

  test('invalid inner strict arguments fail before Agent dispatch', async () => {
    let dispatched = false;
    const tools = captureRegisteredTools(async () => {
      dispatched = true;
      return { success: true };
    });
    const write = tools.find(({ name }) => name === 'cdt_write')!;
    const result = await write.handler({
      operation: 'cdt_create_object',
      arguments: { type: 'Catalog', name: 'Goods', unexpected: true },
    }, { signal: signal() });

    assert.strictEqual(dispatched, false);
    assert.strictEqual(result.isError, true);
    assert.strictEqual(
      (result.structuredContent as unknown as { code: string }).code,
      'INVALID_ARGUMENTS',
    );
  });

  test('snapshot comparisons use the capture options stored with the snapshot', () => {
    const native = MCP_OPERATION_CATALOG.find(({ name }) => name === 'cdt_forms_native')!;
    assert.strictEqual(native.inputSchema.safeParse({
      action: 'createSnapshot', includeTables: true, maxDepth: 10, maxNodes: 1000, maxRows: 500,
    }).success, true);
    assert.strictEqual(native.inputSchema.safeParse({
      action: 'compareSnapshot', snapshotId: 'snapshot-1',
    }).success, true);
    assert.strictEqual(native.inputSchema.safeParse({
      action: 'compareSnapshot', snapshotId: 'snapshot-1', includeTables: true,
    }).success, false);
  });

  test('create_object accepts detailed ChartOfAccounts, FilterCriterion, and recorder inputs', () => {
    const create = MCP_OPERATION_CATALOG.find(({ name }) => name === 'cdt_create_object')!;
    assert.strictEqual(create.inputSchema.safeParse({
      type: 'ChartOfAccounts',
      name: 'Ledger',
      chartOfAccounts: {
        codeMask: '@@.@@',
        codeLength: 5,
        extDimensionTypes: 'ChartOfCharacteristicTypes.Analytics',
        maxExtDimensionCount: 4,
        accountingFlags: [{ name: 'Currency', synonym: 'Валютный учет' }],
        predefinedAccounts: [{ name: 'Main', code: '000', description: 'Основной счет' }],
      },
    }).success, true);
    assert.strictEqual(create.inputSchema.safeParse({
      type: 'FilterCriterion',
      name: 'ByCode',
      filterCriterion: {
        types: ['xs:string'],
        content: ['Catalog.Items.Attribute.Code'],
        useStandardCommands: true,
      },
    }).success, true);
    assert.strictEqual(create.inputSchema.safeParse({
      type: 'AccumulationRegister',
      name: 'Inventory',
      recorderDocument: 'Recorder',
    }).success, true);
  });

  test('syntax help rejects conflicting get selectors before Agent dispatch', async () => {
    let dispatched = false;
    const tools = captureRegisteredTools(async () => {
      dispatched = true;
      return { success: true };
    });
    const read = tools.find(({ name }) => name === 'cdt_read')!;
    const result = await read.handler({
      operation: 'cdt_syntax_help',
      arguments: { action: 'get', id: 1, query: 'different item' },
    }, { signal: signal() });

    assert.strictEqual(dispatched, false);
    assert.strictEqual(result.isError, true);
    assert.strictEqual(
      (result.structuredContent as unknown as { code: string }).code,
      'INVALID_ARGUMENTS',
    );
  });

  test('normalizes command exceptions without leaking a stack', async () => {
    const tools = captureRegisteredTools(async () => {
      const error = new Error('secret command failure details');
      error.stack = 'secret stack';
      throw error;
    });
    const result = await tools.find(({ name }) => name === 'cdt_read')!.handler({
      operation: 'cdt_list_configurations', arguments: {},
    }, { signal: signal() });
    assert.strictEqual(result.isError, true);
    assert.deepStrictEqual(result.structuredContent, {
      success: false,
      code: 'AGENT_COMMAND_FAILED',
      error: 'Agent command failed',
    });
    assert.ok(!JSON.stringify(result).includes('secret command failure details'));
    assert.ok(!JSON.stringify(result).includes('secret stack'));
  });

  test('cancellation before dispatch returns REQUEST_CANCELLED and does not execute', async () => {
    let dispatched = false;
    const tools = captureRegisteredTools(async () => {
      dispatched = true;
      return { success: true };
    });
    const result = await tools.find(({ name }) => name === 'cdt_read')!.handler({
      operation: 'cdt_list_configurations', arguments: {},
    }, { signal: signal(true) });
    assert.strictEqual(dispatched, false);
    assert.deepStrictEqual(result.structuredContent, {
      success: false,
      code: 'REQUEST_CANCELLED',
      error: 'MCP request was cancelled',
    });
    assert.strictEqual(result.isError, true);
  });

  test('cancellation during dispatch waits for command and discards its result', async () => {
    const controller = new AbortController();
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { finish = resolve; });
    const tools = captureRegisteredTools(async () => pending);
    const invocation = tools.find(({ name }) => name === 'cdt_read')!.handler({
      operation: 'cdt_list_configurations', arguments: {},
    }, { signal: controller.signal });
    controller.abort();
    finish({ success: true, data: { mustNotEscape: true } });
    const result = await invocation;
    assert.deepStrictEqual(result.structuredContent, {
      success: false,
      code: 'REQUEST_CANCELLED',
      error: 'MCP request was cancelled',
    });
    assert.strictEqual(result.isError, true);
  });

  test('cancellation after repository commit preserves an acknowledged service outcome', async () => {
    const controller = new AbortController();
    let receivedToken: vscode.CancellationToken | undefined;
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { finish = resolve; });
    const tools = captureRegisteredTools(async (_command, _args, token) => {
      receivedToken = token;
      return pending;
    });
    const invocation = tools.find(({ name }) => name === 'cdt_write_live')!.handler({
      operation: 'cdt_repository_commit',
      arguments: { configurationId: 'cfg', path: 'Catalog.Goods', comment: 'Release' },
    }, { signal: controller.signal });

    controller.abort();
    assert.strictEqual(receivedToken?.isCancellationRequested, true);
    const acknowledged = {
      success: true,
      data: {
        status: 'acknowledged',
        message: 'Commit completed.',
        target: { configRoot: 'C:/cfg', configKind: 'cf', key: 'cf:C:/cfg' },
        affectedFullNames: ['Справочник.Goods'],
        synchronizedFiles: ['Catalogs/Goods.xml'],
      },
    };
    finish(acknowledged);
    const result = await invocation;

    assert.deepStrictEqual(result.structuredContent, acknowledged);
    assert.strictEqual(result.isError, undefined);
  });

  test('cancellation after repository commit preserves an inDoubt service outcome', async () => {
    const controller = new AbortController();
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { finish = resolve; });
    const tools = captureRegisteredTools(async () => pending);
    const invocation = tools.find(({ name }) => name === 'cdt_write_live')!.handler({
      operation: 'cdt_repository_commit',
      arguments: { configurationId: 'cfg', path: 'Catalog.Goods', comment: 'Release' },
    }, { signal: controller.signal });

    controller.abort();
    const inDoubt = {
      success: false,
      code: 'REPOSITORY_OPERATION_IN_DOUBT',
      error: 'The commit outcome is unknown.',
      data: {
        status: 'inDoubt',
        message: 'Reconcile the repository before retrying.',
        target: { configRoot: 'C:/cfg', configKind: 'cf', key: 'cf:C:/cfg' },
        affectedFullNames: ['Справочник.Goods'],
        synchronizedFiles: [],
      },
    };
    finish(inDoubt);
    const result = await invocation;

    assert.deepStrictEqual(result.structuredContent, inDoubt);
    assert.strictEqual(result.isError, true);
  });
});
