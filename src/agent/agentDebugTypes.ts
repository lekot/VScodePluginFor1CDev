// src/agent/agentDebugTypes.ts
// Agent Debug API — типы параметров и результатов отладочных команд.
// Без зависимостей от vscode — только чистые типы.

// ─── Запуск / остановка ──────────────────────────────────────────────────────

/** Параметры запуска отладочной сессии 1С. */
export interface DebugStartParams {
    /** Путь к корню проекта (папка конфигурации или EDT-проект). */
    rootProject: string;
    /** Строка подключения или имя информационной базы. */
    infobase: string;
    /** Путь к исполняемому файлу платформы 1С. */
    platformPath: string;
    /** Список расширений для подключения при старте. */
    extensions?: string[];
    /** Хост отладочного сервера (по умолчанию localhost). */
    debugServerHost?: string;
    /** Порт отладочного сервера. */
    debugServerPort?: number;
    /** Тип debuggee: тонкий клиент (default) или ibsrv веб-сервер. */
    debuggeeType?: 'thinClient' | 'webServer';
    /** Абсолютный путь к каталогу файловой базы. Обязателен для webServer. */
    databasePath?: string;
    /** Run as a tracked background Agent task when true. MCP defaults this to true. */
    background?: boolean;
}

/** Результат запуска отладочной сессии. */
export interface DebugStartResult {
    /** Идентификатор созданной сессии. */
    sessionId: string;
    /** URL ibsrv веб-клиента (только для debuggeeType='webServer'). */
    webServerUrl?: string;
    /**
     * Подсказка агенту, как взаимодействовать с UI 1С в этой сессии.
     * Заполняется всегда: для thinClient — предупреждение что окно нативное,
     * для webServer — инструкция открыть webServerUrl в браузере.
     */
    uiAccessHint?: string;
}

/** Параметры остановки отладочной сессии. */
export interface DebugStopParams {
    /** Идентификатор сессии, полученный из debugStart. */
    sessionId: string;
}

// ─── Точки останова ──────────────────────────────────────────────────────────

/** Параметры установки точки останова. */
export interface DebugSetBreakpointParams {
    /** Абсолютный путь к файлу исходного кода. */
    file: string;
    /** Номер строки (1-based). */
    line: number;
    /** Условие срабатывания (BSL-выражение). */
    condition?: string;
    /** Условие по количеству срабатываний. */
    hitCondition?: string;
    /** Сообщение для логирования вместо остановки. */
    logMessage?: string;
}

/** Результат установки точки останова. */
export interface DebugSetBreakpointResult {
    /** Подтверждена ли точка останова отладчиком. */
    verified: boolean;
    /** Идентификатор точки останова. */
    id: string;
}

/** Параметры очистки точек останова. */
export interface DebugClearBreakpointsParams {
    /** Путь к файлу; если не задан — очищаются все точки останова. */
    file?: string;
}

// ─── Фильтр исключений ───────────────────────────────────────────────────────

/** Параметры настройки фильтра исключений 1С. */
export interface DebugSetExceptionFilterParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** Включить остановку при исключениях. */
    enabled: boolean;
    /** Подстрока для фильтрации текста исключения. */
    substring?: string;
}

// ─── Ожидание остановки ──────────────────────────────────────────────────────

/** Параметры ожидания остановки отладчика. */
export interface DebugWaitForStopParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** Таймаут в миллисекундах (по умолчанию 30000). */
    timeoutMs?: number;
    /** Run as a tracked background Agent task when true. MCP defaults this to true. */
    background?: boolean;
}

/** Результат ожидания остановки отладчика. */
export interface DebugWaitForStopResult {
    /** Причина остановки: 'breakpoint', 'step', 'exception' и др. */
    reason: string;
    /** Идентификатор потока, на котором произошла остановка. */
    threadId: number;
    /** Идентификатор фрейма верхнего уровня стека. */
    frameId: number;
    /** Файл, в котором произошла остановка. */
    file: string;
    /** Номер строки остановки (1-based). */
    line: number;
}

// ─── Навигация по стеку ──────────────────────────────────────────────────────

/**
 * Параметры команд, требующих сессию и поток.
 * Используется для: debugContinue, debugStepOver, debugStepIn, debugStepOut, debugGetStackTrace.
 */
export interface DebugThreadParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** Идентификатор потока. */
    threadId: number;
}

/** Результат получения стека вызовов. */
export interface DebugGetStackTraceResult {
    /** Фреймы стека вызовов от верхнего к нижнему. */
    frames: Array<{
        /** Идентификатор фрейма. */
        id: number;
        /** Имя процедуры/функции. */
        name: string;
        /** Файл исходного кода. */
        file: string;
        /** Номер строки (1-based). */
        line: number;
    }>;
}

// ─── Переменные ──────────────────────────────────────────────────────────────

/**
 * Параметры команд, требующих сессию и фрейм.
 * Используется для: debugGetScopes.
 */
export interface DebugFrameParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** Идентификатор фрейма стека. */
    frameId: number;
}

/** Результат получения областей видимости переменных. */
export interface DebugGetScopesResult {
    /** Области видимости (локальные, глобальные и т.д.). */
    scopes: Array<{
        /** Имя области видимости. */
        name: string;
        /** Ссылка на переменные для вызова debugGetVariables. */
        varRef: number;
    }>;
}

/** Параметры получения переменных по ссылке. */
export interface DebugGetVariablesParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** Ссылка на область переменных (из scopes или дочерних varRef). */
    varRef: number;
}

/** Результат получения переменных. */
export interface DebugGetVariablesResult {
    /** Список переменных. */
    vars: Array<{
        /** Имя переменной. */
        name: string;
        /** Тип значения. */
        type: string;
        /** Строковое представление значения. */
        value: string;
        /** Ссылка для разворачивания дочерних переменных (0 если нет). */
        varRef: number;
    }>;
}

// ─── Вычисление выражений ────────────────────────────────────────────────────

/** Параметры вычисления BSL-выражения. */
export interface DebugEvaluateParams {
    /** Идентификатор сессии. */
    sessionId: string;
    /** BSL-выражение для вычисления. */
    expression: string;
    /** Идентификатор фрейма для контекста вычисления. */
    frameId?: number;
}

/** Результат вычисления BSL-выражения. */
export interface DebugEvaluateResult {
    /** Строковое представление результата. */
    value: string;
    /** Тип результата. */
    type: string;
    /** Ссылка для разворачивания (0 если нет). */
    varRef: number;
}

// ─── Запуск по привязке ───────────────────────────────────────────────────────

/** Параметры запуска отладочной сессии по уже привязанной конфигурации. */
export interface DebugStartFromBindingParams {
    /** Абсолютный путь к Configuration.xml или к корню конфигурации (binding резолвится по нему).
     *  Если не указан — берётся из активной конфигурации дерева (treeDataProvider.getConfigPath). */
    configPath?: string;
    /** Тип debuggee: тонкий клиент (default) или ibsrv веб-сервер. */
    debuggeeType?: 'thinClient' | 'webServer';
    /** Run as a tracked background Agent task when true. MCP defaults this to true. */
    background?: boolean;
}

// ─── Замер производительности (RDBG) ───────────────────────────────────────────

export interface DebugStartMeasureParams {
    /** Идентификатор активной BSL debug-сессии; если не указан — используется активная/последняя сессия. */
    sessionId?: string;
}

export interface DebugStartMeasureResult {
    sessionId: string;
    seanceId: string;
    recording: true;
}

export interface DebugStopMeasureParams {
    /** Идентификатор BSL debug-сессии; если не указан — используется активная/последняя сессия. */
    sessionId?: string;
    /** Максимальное число элементов в modules, routines и hotLines (по умолчанию 50, диапазон 1..500). */
    topLimit?: number;
    /** Включить Markdown-сводку в поле markdown. */
    includeMarkdown?: boolean;
    /** Открыть UI-панель отчёта после остановки (по умолчанию false). */
    openPanel?: boolean;
    /** Пауза в мс для получения финальных чанков RDBG перед остановкой (по умолчанию 600, диапазон 0..5000). */
    drainMs?: number;
}

export interface DebugGetMeasureParams {
    /** Идентификатор конкретного замера из истории; если не указан — возвращается текущий/последний. */
    seanceId?: string;
    /** Максимальное число элементов в modules, routines и hotLines (по умолчанию 50, диапазон 1..500). */
    topLimit?: number;
    /** Включить Markdown-сводку в поле markdown. */
    includeMarkdown?: boolean;
}

export interface CompactMeasureLine {
    readonly moduleLabel: string;
    readonly filePath?: string;
    readonly routineName: string;
    readonly lineNo: number;
    readonly sourceText: string;
    readonly calls: number;
    readonly totalTimeMs: number;
    readonly selfTimeMs: number;
    readonly percentOfTotal: number;
    readonly serverCalls: number;
}

export interface CompactMeasureRoutine {
    readonly moduleLabel: string;
    readonly filePath?: string;
    readonly name: string;
    readonly kind: 'procedure' | 'function' | 'moduleBody';
    readonly startLine: number;
    readonly calls: number;
    readonly totalTimeMs: number;
    readonly selfTimeMs: number;
    readonly percentOfTotal: number;
    readonly serverCalls: number;
    readonly lineCount: number;
}

export interface CompactMeasureModule {
    readonly label: string;
    readonly filePath?: string;
    readonly extensionName?: string;
    readonly calls: number;
    readonly totalTimeMs: number;
    readonly selfTimeMs: number;
    readonly percentOfTotal: number;
    readonly serverCalls: number;
    readonly routineCount: number;
}

export interface CompactPerformanceMeasureReport {
    readonly seanceId: string;
    readonly label: string;
    readonly startedAt: number;
    readonly stoppedAt?: number;
    readonly totals: {
        readonly totalTimeMs: number;
        readonly totalSelfTimeMs: number;
        readonly serverIndependentTimeMs: number;
        readonly totalCalls: number;
        readonly totalServerCalls: number;
        readonly lineCount: number;
        readonly moduleCount: number;
        readonly routineCount: number;
    };
    readonly targets: ReadonlyArray<{
        readonly id: string;
        readonly targetType: string;
        readonly userName: string;
    }>;
    readonly modules: readonly CompactMeasureModule[];
    readonly routines: readonly CompactMeasureRoutine[];
    readonly hotLines: readonly CompactMeasureLine[];
    readonly truncated: {
        readonly modules: boolean;
        readonly routines: boolean;
        readonly hotLines: boolean;
    };
}

export interface DebugMeasureRunSummary {
    readonly seanceId: string;
    readonly label: string;
    readonly startedAt: number;
    readonly stoppedAt?: number;
    readonly totalTimeMs: number;
    readonly totalSelfTimeMs: number;
    readonly totalCalls: number;
    readonly totalServerCalls: number;
    readonly lineCount: number;
}

export interface DebugMeasureReportResult {
    readonly recording: boolean;
    readonly seanceId?: string;
    readonly runCount: number;
    readonly runs: readonly DebugMeasureRunSummary[];
    readonly report?: CompactPerformanceMeasureReport;
    readonly markdown?: string;
}
