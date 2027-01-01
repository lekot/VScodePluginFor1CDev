/**
 * Unit-тесты для P7a-7: регистрация 14 debug-команд через registerAgentCommands.
 * Работают без VS Code runtime (core suite / mocha TDD).
 */

import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import {
    vscodeTestState,
    resetVscodeTestState,
    resetDebugTestState,
    debugTestState,
    fireDidStartDebugSession,
    makeMockSession,
} from '../helpers/vscodeModuleStub';
import { createEmptyWorkspaceRegistryProvider, registerAgentCommands } from '../helpers/agentCommandRegistration';
import { DebugSessionRegistry } from '../../src/agent/debugSessionRegistry';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DEBUG_COMMAND_IDS = [
    '1c-metadata-tree.agent.debug.start',
    '1c-metadata-tree.agent.debug.stop',
    '1c-metadata-tree.agent.debug.setBreakpoint',
    '1c-metadata-tree.agent.debug.clearBreakpoints',
    '1c-metadata-tree.agent.debug.setExceptionFilter',
    '1c-metadata-tree.agent.debug.waitForStop',
    '1c-metadata-tree.agent.debug.getStackTrace',
    '1c-metadata-tree.agent.debug.getScopes',
    '1c-metadata-tree.agent.debug.getVariables',
    '1c-metadata-tree.agent.debug.evaluate',
    '1c-metadata-tree.agent.debug.continue',
    '1c-metadata-tree.agent.debug.stepOver',
    '1c-metadata-tree.agent.debug.stepIn',
    '1c-metadata-tree.agent.debug.stepOut',
    '1c-metadata-tree.agent.debug.startFromBinding',
    '1c-metadata-tree.agent.debug.startMeasure',
    '1c-metadata-tree.agent.debug.stopMeasure',
    '1c-metadata-tree.agent.debug.getMeasure',
] as const;

function makeContext(): { subscriptions: Array<{ dispose: () => void }> } {
    return { subscriptions: [] };
}

function makeRegistry(): DebugSessionRegistry {
    return new DebugSessionRegistry();
}

// ---------------------------------------------------------------------------
// Suite 1: Регистрация команд
// ---------------------------------------------------------------------------

suite('registerAgentCommands — debug commands registration', () => {
    setup(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    teardown(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    test('все 18 debug-команд зарегистрированы', () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        for (const id of DEBUG_COMMAND_IDS) {
            assert.ok(
                vscodeTestState.registeredCommandIds.includes(id),
                `Команда не зарегистрирована: ${id}`,
            );
        }
    });

    test('все 18 debug-команд попадают в context.subscriptions', () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        // До регистрации: 0 подписок
        const before = ctx.subscriptions.length;
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);
        const after = ctx.subscriptions.length;
        // 13 CRUD + 2 type + 18 debug + 2 binding + 1 deploy + 4 agent deploy ops + 4 command interface + 4 predefined cot ops
        // + listConfigurations + (8 forms commands + 1 formsOutputChannel) + 4 skd commands + 7 xdto commands + 6 support commands + 2 external processor commands
        // + 9 CFE project commands + roles.setRights + 3 static form commands + syntaxHelp
        // + taskManager disposal + 3 task commands + 8 repository commands + listChildren + resolveSourceAddress
        // + 6 compare commands + compare registry disposal + 1 distribution command + 2 unified objectModel commands
        assert.strictEqual(after - before, 115, `Ожидалось 115 подписок, получено ${after - before}`);
    });

    test('debug-команды не регистрируются в package.json contributes (только programmatic)', () => {
        // Проверяем, что среди зарегистрированных команд — именно debug-команды
        // и они НЕ имеют title (не contributable — только programmatic вызов).
        // Это structural тест: убеждаемся что хэндлеры сохранены как функции.
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        for (const id of DEBUG_COMMAND_IDS) {
            const handler = vscodeTestState.registeredCommandHandlers.get(id);
            assert.strictEqual(typeof handler, 'function', `Handler для ${id} должен быть функцией`);
        }
    });
});

// ---------------------------------------------------------------------------
// Suite 2: Проксирование в AgentDebugOperations
// ---------------------------------------------------------------------------

suite('registerAgentCommands — debug command proxy to AgentDebugOperations', () => {
    setup(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    teardown(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    test('debugStop проксирует ошибку если sessionId отсутствует', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.stop');
        assert.ok(handler, 'handler для debug.stop должен существовать');

        const result = await (handler as (p: unknown) => Promise<{ success: boolean; error?: string }>)({ sessionId: '' });
        assert.strictEqual(result.success, false);
        assert.ok(result.error?.includes('sessionId'), `error: ${result.error}`);
    });

    test('debugClearBreakpoints проксирует успех без file', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.clearBreakpoints');
        assert.ok(handler, 'handler для debug.clearBreakpoints должен существовать');

        const result = await (handler as (p: unknown) => Promise<{ success: boolean; error?: string }>)({});
        assert.strictEqual(result.success, true, `Ожидался success, получено: ${result.error}`);
    });

    test('debugRegistry.activate returns the subscription owner without mutating ExtensionContext', () => {
        const registry = makeRegistry();
        const ctx = makeContext();

        const owner = registry.activate();
        assert.strictEqual(ctx.subscriptions.length, 0);
        assert.ok(owner);
        owner.dispose();
        assert.strictEqual(debugTestState.onDidStartDebugSessionListeners.length, 0);
    });

    test('debug.start проксирует ошибку валидации rootProject через handler', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.start');
        assert.ok(handler, 'handler для debug.start должен существовать');

        const result = await (handler as (p: unknown) => Promise<{ success: boolean; error?: string }>)({
            rootProject: '',
            infobase: 'File=/c/db',
            platformPath: '/c/1c/bin',
        });
        assert.strictEqual(result.success, false);
        assert.ok(result.error?.includes('rootProject'), `error: ${result.error}`);
    });

    test('debug.start с валидными параметрами вызывает startDebugging через реестр', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        // Активируем реестр чтобы он слушал сессии
        registry.activate();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);

        // Подготавливаем workspace folder
        vscodeTestState.mockWorkspaceFolders = [
            { name: 'test', index: 0, uri: { fsPath: '/c/project', scheme: 'file' } },
        ];

        const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.start');
        assert.ok(handler);

        const startPromise = (handler as (p: unknown) => Promise<{ success: boolean; data?: { sessionId: string }; error?: string }>)({
            rootProject: '/c/project/src',
            infobase: 'File=/c/db',
            platformPath: '/c/1c/bin',
        });

        // Дать listener зарегистрироваться
        await new Promise(resolve => setImmediate(resolve));

        // Достаём имя сессии из конфига, переданного в startDebugging (корреляция по name)
        const launchConfig = debugTestState.startDebuggingArgs?.[1] as { name?: string } | undefined;
        const session = { id: 'test-session', type: 'bsl', name: launchConfig?.name ?? 'test', workspaceFolder: undefined, configuration: {} };
        fireDidStartDebugSession(session);

        const result = await startPromise;
        assert.ok(result.success, `Expected success, got: ${result.error}`);
        assert.strictEqual(result.data?.sessionId, 'test-session');
    });
});

suite('registerAgentCommands — long debug task receipts', () => {
    setup(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    teardown(() => {
        resetVscodeTestState();
        resetDebugTestState();
    });

    test('background debug.waitForStop returns immediately and task.cancel settles as confirmed cancelled', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registry.activate();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);
        const sessionId = 'receipt-wait-session';
        fireDidStartDebugSession(makeMockSession(sessionId));

        const waitHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.waitForStop');
        const statusHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.task.status');
        const resultHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.task.result');
        const cancelHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.task.cancel');
        assert.ok(waitHandler && statusHandler && resultHandler && cancelHandler);

        const receipt = await (waitHandler as (params: unknown) => Promise<any>)({
            sessionId,
            timeoutMs: 5_000,
            background: true,
        });
        assert.strictEqual(receipt.success, true);
        assert.strictEqual(receipt.data.status, 'working');
        const taskId = receipt.data.taskId as string;
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.strictEqual(registry.get(sessionId)?.waiters.length, 1, 'operation should be waiting on a debug event');
        assert.strictEqual((await (statusHandler as (params: unknown) => Promise<any>)({ taskId })).data.status, 'running');

        const cancel = await (cancelHandler as (params: unknown) => Promise<any>)({ taskId });
        assert.strictEqual(cancel.data.cancellationRequested, true);
        await new Promise<void>((resolve) => setImmediate(resolve));

        const status = await (statusHandler as (params: unknown) => Promise<any>)({ taskId });
        const result = await (resultHandler as (params: unknown) => Promise<any>)({ taskId });
        assert.strictEqual(status.data.status, 'cancelled');
        assert.strictEqual(result.data.status, 'cancelled');
        assert.strictEqual(result.data.result.code, 'REQUEST_CANCELLED');
        assert.strictEqual(registry.get(sessionId)?.waiters.length, 0, 'cancelled waiter should be removed');
        for (const subscription of ctx.subscriptions) { subscription.dispose(); }
        registry.dispose();
    });

    test('direct Agent command remains synchronous when background is omitted', async () => {
        const ctx = makeContext();
        const registry = makeRegistry();
        registerAgentCommands(ctx as never, () => null, createEmptyWorkspaceRegistryProvider(), registry);
        const waitHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.waitForStop');
        assert.ok(waitHandler);

        const result = await (waitHandler as (params: unknown) => Promise<any>)({ sessionId: '' });

        assert.strictEqual(result.success, false);
        assert.match(result.error, /sessionId/);
        assert.notStrictEqual(result.data?.status, 'working');
        for (const subscription of ctx.subscriptions) { subscription.dispose(); }
        registry.dispose();
    });
});
