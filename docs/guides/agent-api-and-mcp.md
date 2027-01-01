# Agent API и подключение через MCP

[← Назад к README](../../README.md) · [Полный каталог (agent-skill.md)](../features/agent-api/agent-skill.md) · [Спецификация MCP (spec.md)](../features/mcp-agent-adapter/spec.md)

## Как подключить своего агента через MCP

Расширение создаёт discovery-файл `.vscode/cdt-agent-bridge.json`. Возьмите из него `mcp.url` и верхнеуровневый `token`, затем настройте доверенный MCP-клиент: транспорт **Streamable HTTP**, URL из `mcp.url`, заголовок `Authorization: Bearer <token>`.

Схематичный пример — точный формат настройки зависит от MCP-клиента:

```json
{
  "servers": {
    "cdt41": {
      "transport": "streamable-http",
      "url": "<значение mcp.url>",
      "headers": {
        "Authorization": "Bearer <верхнеуровневый token>"
      }
    }
  }
}
```

Порт и token меняются при перезапуске расширения. После перезапуска перечитайте discovery-файл и переподключите MCP-клиент с актуальными значениями. Если файла нет, расширение ещё не активировано.

Legacy endpoint `/command` остаётся доступен для совместимости, но MCP-клиентам рекомендуется стандартное подключение через `mcp.url`.

## Обзор 90 канонических операций MCP (115 команд Agent API)

CDT 41 предоставляет **115** runtime-команд Agent API (включая **25 deprecated legacy-алиасов** для обратной совместимости) и **90 активных канонических операций MCP** после консолидации `#449`.

Основной способ подключения — встроенный **Streamable HTTP MCP endpoint**; команды также доступны через `vscode.commands.executeCommand`, а legacy HTTP bridge сохранён только для совместимости. AI-агент (Claude Code, Copilot, MCP-клиент) может:

- **Разрешение адресов исходников** (1 команда) — `agent.resolveSourceAddress` (`cdt_resolve_source_address`): сопоставляет префиксный семантический адрес (например, `main:Catalog.Товары`, `cfe:Catalog.Товары` при единственном CFE-проекте или `ExtName:Catalog.Товары` для явного имени расширения) с конкретной конфигурационной сессией, корнем и узлом дерева метаданных без ручного поиска путей.
- **CRUD метаданных** (12 команд) — создавать объекты, добавлять реквизиты/ТЧ/колонки, читать/писать свойства, переименовывать и удалять.
- **Отладка** (18 команд) — запускать отладочную сессию (`thinClient` / `webServer`), ставить breakpoints, читать переменные, шагать по коду, фильтровать исключения, запускать/останавливать и читать замеры производительности RDBG (`debug.startMeasure`, `debug.stopMeasure`, `debug.getMeasure` / `cdt_debug_*_measure`).
- **Привязки** (2 команды) — `resolveBinding` (фикстура → база), `listBindings` (все привязки с базами).
- **Раскатка и выгрузка** (5 команд) — deploy конфигурации, раскатка выбранных файлов / изменённых по git, выгрузка объектов из ИБ, статус конфигурации — через `ibcmd`; полный deploy управляемой конфигурации закрыт fail-closed, а файловый deploy явно сообщает о частичном результате.
- **Хранилище конфигурации** (8 команд) — подключать и отключать точную конфигурацию, блокировать, разблокировать, помещать и обновлять объекты или конфигурацию, читать локальное последнее наблюдаемое состояние.
- **Фоновые задачи** (3 команды) — читать состояние и исходный результат длительной операции, запрашивать отмену и отслеживать подтверждённое завершение.
- **Поддержка конфигурации** (6 команд) — читать блокировки `ParentConfigurations.bin`, менять режим объекта с CAS, включать объектные правила, синхронизировать и проверять связанные ИБ, читать последний target-by-target результат.
- **Внешние обработки и отчёты** (2 команды) — разбирать EPF/ERF в XML и собирать их из корневого XML через пакетный Конфигуратор.
- **Типы** (2 команды) — `getType` / `setType` для реквизитов и колонок ТЧ.
- **Источники подписок на события** (2 команды) — читать и полностью заменять список типов `Source` объекта `EventSubscription`.
- **Интерфейс команд подсистем** (4 команды) — `getSubsystemCommandInterface`, `setSubsystemCommandVisibility`, `setSubsystemCommandOrder`, `setSubsystemSubsystemsOrder`.
- **Предопределённые характеристики** (4 команды) — `listPredefinedCharacteristics`, `getPredefinedCharacteristicType`, `setPredefinedCharacteristicType`, `getCharacteristicValueRegisters`.
- **Формы конфигурации** (3 команды) — статически читать и проверять `Form.xml`, безопасно редактировать его с diff предпросмотром и CAS по SHA-256 ревизии без запуска 1С.
- **Справка синтаксиса и стандартов** (1 команда) — искать и читать SQLite-справку платформы и оригинальные памятки с ссылками на ИТС.
- **Формы enterprise** (7 команд) — `forms.discover` находит локальные TestClient по PID и TCP-порту, `forms.launch` запускает тонкий клиент и повторяет native-подключение до 90 секунд (максимум 120 секунд), чтобы дождаться готовности или подтверждения диалога 1С; `forms.start` подключается к уже запущенному клиенту. `forms.native` читает интерфейс команд и контекст формы, выполняет команду по URL, снимает и сравнивает локальные snapshots, управляет записью UI log; `readTable` читает строки корректно описанных таблиц формы. На 8.3.27.1859 проверена таблица с двумя строками: обе прочитаны, полнота подтверждена, исходное выделение восстановлено. Ошибки TestClient возвращаются как ошибки, а не как пустая таблица. `forms.shot` снимает окно локального Windows TestClient, найденное по порту активной сессии.
- **СКД** (4 команды) — `agent.skd.{compile, info, edit, validate}`: PowerShell-скрипты внутри расширения, JSON DSL → `Template.xml`, 26 операций редактирования.
- **XDTO-пакеты** (7 команд) — `agent.xdto.{listPackages, getPackage, exportXsd, importXsd, createFromXsd, compare, merge}`: чтение `Package.bin`, экспорт/импорт XSD, создание пакетов из XSD, сравнение и объединение XDTO/XSD/XML/BIN.
- **Сравнение и объединение конфигураций** (6 команд) — `agent.compare.{start, list, pair, preview, execute, close}` (`cdt_compare_*`): запуск сессий сравнения CF/CFE (с поддержкой `background: true` для `start`/`pair`), фильтрация и пагинация различий, ручное сопоставление пар `CF↔CF`, dry-run preview и применение через `executeApprovedPreview` с CAS, backup и явным `destructiveConfirmed: true` при деструктивных операциях; до 8 активных сессий с LRU-вытеснением.
- **Единый полиморфный фасад объектов (`#31`, `#449`)** (4 команды вместо 25 узких операций) —
  - `agent.objectModel.get` (`cdt_object_model_get`, профиль `read`): `HTTPService`, `WebService`, `WSReference` (readonly), `IntegrationService`, `ExternalDataSource`, `BusinessProcess`, `Task`, `Language`, `EventSubscription`, `Subsystem` (включая вложенные `Subsystem.A.Subsystem.B`), `ChartOfCharacteristicTypes` (предопределённые и регистры значений), `XDTOPackage` (`get` / `aspect: "xdtoList"` / `aspect: "xdtoCompare"`), статические формы (`aspect: "form"` / `"formValidate"` с `formPath`), локализация любого корневого объекта (`aspect: "localization"`).
  - `agent.objectModel.update` (`cdt_object_model_update`, профиль `write`): lossless-обновление всех перечисленных `#31` типов, `Role` (DSL прав), `EventSubscription` (`types`), `Subsystem` (командный интерфейс: `commandVisibility`, `commandOrder`, `subsystemsOrder`), `ChartOfCharacteristicTypes` (`predefinedName` + `types`), статические формы (`aspect: "form"` + `operations`), локализация (`aspect: "localization"`, по умолчанию сохраняет неизвестные языки).
  - `agent.objectModel.action` (`cdt_object_model_action`, профиль `write`): закрытые действия XDTO (`xdto.exportXsd`, `xdto.importXsd`, `xdto.createFromXsd`, `xdto.merge`).
  - `agent.objectModel.liveAction` (`cdt_object_model_live_action`, профиль `write_live`): PowerShell-действия СКД (`skd.compile`, `skd.info`, `skd.edit`, `skd.validate`).

### Миграция с 25 deprecated legacy-операций (`#449`)

Старые узкие операции сохранены в runtime VS Code (и HTTP `/command`) без удаления, но скрыты из дефолтного enum и `cdt_catalog({})`:
- `cdt_xdto_list_packages` / `cdt_xdto_get_package` / `cdt_xdto_compare` → `cdt_object_model_get`
- `cdt_xdto_export_xsd` / `cdt_xdto_import_xsd` / `cdt_xdto_create_from_xsd` / `cdt_xdto_merge` → `cdt_object_model_action`
- `cdt_skd_{compile,info,edit,validate}` → `cdt_object_model_live_action`
- `cdt_form_{inspect,validate}` → `cdt_object_model_get` (`aspect: "form"|"formValidate"`); `cdt_form_edit` → `cdt_object_model_update` (`aspect: "form"`)
- `cdt_roles_set_rights` → `cdt_object_model_update` (`path: "Role.<Name>"`, `patch: { objects }`)
- `cdt_{get,set}_event_subscription_source` → `cdt_object_model_{get,update}` (`path: "EventSubscription.<Name>"`)
- `cdt_get_subsystem_command_interface` / `cdt_set_subsystem_*` → `cdt_object_model_{get,update}` (`path: "Subsystem.<Name>"`)
- `cdt_list_predefined_characteristics` / `cdt_get_predefined_characteristic_type` / `cdt_set_predefined_characteristic_type` / `cdt_get_characteristic_value_registers` → `cdt_object_model_{get,update}` (`path: "ChartOfCharacteristicTypes.<Name>"`)

Для просмотра legacy-алиасов вызовите `cdt_catalog({ includeDeprecated: true })`; для включения их в `tools/list` и компактных диспетчерах запустите расширение с `CDT_MCP_LEGACY_TOOLS=1`.
- **CFE-проекты** (9 команд) — `agent.cfe.{listProjects, getContext, validate, createProject, borrowObject, createInterceptor, createOwnForm, borrowForm, extendForm}`: создание расширения, структурные BSL-перехваты, собственные и заимствованные формы `Catalog`/`Document`. Заимствованную форму можно менять только через `extendForm`; зависимости должны быть уже заимствованы в CFE.
- **Права ролей** — создайте роль через `agent.createObject` с `type: "Role"`, затем задайте права операцией `roles.setRights`. В DSL доступны пресеты `@view`, `@edit`, `@post` (только для `Document`), `@admin` и явный список прав, например `Catalog.Товары: @edit`. Права хранятся отдельно от метаданных роли в `Roles/<имя>/Ext/Rights.xml` (Designer) или `src/Roles/<имя>/Ext/Rights.xml` (EDT); для Designer метаданные роли находятся в `Roles/<имя>.xml`. Команда сохраняет настройки наследования и существующие явные права реквизитов, табличных частей и колонок.

## Компактный MCP-интерфейс и правила безопасности

MCP-клиент находит endpoint через discovery-файл `.vscode/cdt-agent-bridge.json`: URL находится в `mcp.url`, Bearer token — в верхнеуровневом поле `token`. По умолчанию MCP публикует семь компактных tools: шесть диспетчеров (`cdt_read`, `cdt_write`, `cdt_write_idempotent`, `cdt_read_live`, `cdt_write_live`, `cdt_verify_live`) и `cdt_catalog`. Каждый диспетчер принимает `{ operation, arguments }`, где `operation` выбирает одну из **90 активных канонических операций** (все **115** вместе с 25 deprecated-алиасами доступны при `CDT_MCP_LEGACY_TOOLS=1`), а `arguments` содержит её параметры.

- `cdt_catalog({})` перечисляет 90 активных канонических операций и профили; `cdt_catalog({ includeDeprecated: true })` добавляет 25 deprecated-алиасов с `replacement` и `migrationHint`; `cdt_catalog({ operation: "cdt_syntax_help" })` возвращает схему конкретной операции.
- Отдельные tools для каждой операции включаются только при запуске расширения с `CDT_MCP_LEGACY_TOOLS=1`; legacy `/command` остаётся доступен для совместимости.
- Длительные deploy/pull, операции Хранилища, сборка EPF/ERF, команды СКД, поддержка конфигураций, `cdt_forms_launch`/`cdt_forms_start`/`cdt_forms_shot`/`cdt_forms_native` и ожидание/запуск debug по умолчанию возвращают MCP task receipt. Проверяйте состояние через `cdt_read({ operation: "cdt_task_status", arguments: { taskId } })`, а результат получайте через `cdt_read({ operation: "cdt_task_result", arguments: { taskId } })`; запрос отмены отправляйте через `cdt_write_live({ operation: "cdt_task_cancel", arguments: { taskId } })`. Для синхронного вызова задайте `background: false`. У прямых Agent-команд эти операции, кроме мутаций Хранилища, сохраняют синхронный режим без `background`; мутации Хранилища уже по умолчанию возвращают receipt.
- Объекты адресуются через dot-path: `Catalog.Товары`, `Document.ПриходТовара.Attribute.Склад`. `cdt_list_children` помогает найти вложенные элементы, свойства которых затем читаются и изменяются по dot-path, например `HTTPService.Api.URLTemplate.Items.Method.Get` и `WebService.Api.Operation.Find.Parameter.Query`.
- `cdt_resolve_source_address` позволяет AI-агенту без знания физической структуры каталогов разрешить семантический адрес с префиксом `main:`, `cfe:` (при единственном расширении) или `<имя_расширения>:` (например, `ExtShop:Catalog.Товары`) в точную сессию, путь к корню и сводку узла метаданных (`AgentTreeNodeSummary`).
- `cdt_get_properties`, `cdt_set_properties` и `cdt_list_children` также поддерживают внешние источники данных: `ExternalDataSource.esb_PowerBi.Table.esb_public_Tasks`, `ExternalDataSource.esb_PowerBi.Table.esb_public_Tasks.Field.finaldate` и inline `ExternalDataSource.esb_PowerBi.Function.GetTask`. Таблицы через этот Agent/MCP путь поддержаны в Designer XML: свойства читаются из `ExternalDataSources/<источник>/Tables/<таблица>.xml`; EDT `.mdo`-раскладка этим путём пока не поддерживается. `listChildren` у источника перечисляет scalar-ссылки на таблицы и inline-функции, а у таблицы — поля. MCP использует полный dot-path и вызывает те же Agent-команды.

Пример задания прав роли через MCP (после создания роли через `cdt_write({ operation: "cdt_create_object", arguments: { type: "Role", name: "МенеджерТоваров", synonym: "Менеджер товаров" } })`):

```json
{
  "name": "cdt_write",
  "arguments": {
    "operation": "cdt_roles_set_rights",
    "arguments": {
      "roleName": "МенеджерТоваров",
      "objects": ["Catalog.Товары: @edit", "Document.Заказ: @post"]
    }
  }
}
```

### Безопасность

Bearer разрешает локальному MCP-клиенту весь Agent API, включая мутации и запуск процессов:
- `cdt_debug_evaluate` исполняет BSL-выражение; deploy/debug/forms/SKD/EPF/ERF и Хранилище взаимодействуют с внешними процессами, файлами или информационными базами.
- Для `cdt_dump_external_processor` и `cdt_build_external_processor` нужно явно выбрать существующую файловую ИБ либо автономный режим с подтверждением риска потери ссылочных типов; обе операции создают новые файлы и не перезаписывают существующие.
- Для `cdt_build_distribution_files` (профиль `write_live`) поддерживаются источники `configurationId`, `xmlDirectory`, `infobaseId` и явный `infobase` (`file` или `server`), сборка `.cf`, `.cfu` или обоих за один вызов `/CreateDistributionFiles`, а при первой поставке в пустую папку релизов `.cfu` пропускается с `cfuSkippedReason: "NO_PREVIOUS_VERSIONS"`. Пользовательская ИБ не модифицируется (`/UpdateDBCfg` выполняется только во временной ИБ для XML-источника).
- `cdt_compare_execute` изменяет файлы целевой конфигурации с созданием backup и CAS-проверками; при `destructiveCount > 0` требуется явное `destructiveConfirmed: true`. По умолчанию полный пересчёт сравнения после записи не запускается (передайте `refresh: true` для принудительного пересчёта).
- Подключайте только доверенный локальный MCP-клиент. Синхронный abort передаётся в Agent token; для фоновой задачи используйте `cdt_task_cancel`, которая сообщает о запросе отмены и ждёт фактического исхода операции.

Полный каталог и inputs: [docs/features/agent-api/agent-skill.md](../features/agent-api/agent-skill.md).
