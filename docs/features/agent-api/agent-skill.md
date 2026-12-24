# CDT 41 Agent API — Skill Reference

Расширение CDT 41 для VS Code предоставляет **107** runtime-команд Agent API для программного
управления метаданными, Хранилищем конфигурации, фоновыми задачами, сравнением и объединением конфигураций, CFE-проектами, поддержкой конфигурации, привязками, раскаткой, отладкой, статическими формами и формами enterprise,
СКД, XDTO-пакетами и внешними EPF/ERF 1С:Предприятие. Основной транспорт для агента — стандартный Streamable HTTP MCP;
прямой вызов через `vscode.commands.executeCommand` и legacy `/command` остаются совместимыми.

## MCP (Streamable HTTP) и discovery

Расширение поднимает локальный MCP endpoint на случайном порту при активации. Координаты записываются
в discovery-файл:

```
<workspaceFolder>/.vscode/cdt-agent-bridge.json
```

Формат:
```json
{
  "schemaVersion": 2,
  "instanceId": "7ef1b2b7-...",
  "port": 63088,
  "token": "baf0b38e...hex64...",
  "pid": 42144,
  "workspaceFolder": "C:/workspaces/my-configuration",
  "createdAt": "<ISO-8601 activation time>",
  "extensionVersion": "<installed extension version>",
  "docs": "https://github.com/lekot/VScodePluginFor1CDev/blob/main/docs/features/agent-api/agent-skill.md",
  "quickstart": "POST http://127.0.0.1:<port>/command ...",
  "mcp": {
    "url": "http://127.0.0.1:63088/mcp",
    "transport": "streamable-http",
    "authorization": "bearer"
  },
  "helperScriptPath": "<extensionPath>/resources/agent-bridge/call.sh",
  "discoverScriptPath": "<extensionPath>/resources/agent-bridge/discover.sh"
}
```

Поля `helperScriptPath` / `discoverScriptPath` относятся к legacy `/command` и сохранены для
совместимости.

`schemaVersion: 2` добавляет стандартный MCP endpoint, не удаляя ни одного legacy-поля. Discovery записывается атомарно; клиент должен перечитывать его после каждой активации расширения, потому что порт и token меняются. Token передаётся только в заголовке и не должен добавляться к URL или попадать в логи.

### Подключение MCP

Подключите MCP-клиент к `mcp.url` и настройте заголовок `Authorization: Bearer <token>` из того же discovery-файла. Endpoint принимает `POST`, `GET` и `DELETE`, использует stateful sessions и отклоняет запросы без token, не с loopback-интерфейса либо с посторонним `Host`/`Origin`.

По умолчанию MCP публикует **семь компактных tools**. Шесть диспетчеров покрывают все **107 операций Agent API** по статическим профилям; `cdt_catalog` перечисляет операции и выдаёт схему по запросу.

| Tool | Для чего используется |
|---|---|
| `cdt_read` | Closed, read-only configuration and Agent API operations |
| `cdt_write` | Closed configuration writes, including role rights |
| `cdt_write_idempotent` | Closed writes that safely converge when repeated |
| `cdt_read_live` | Reads from external systems |
| `cdt_write_live` | Writes to external systems |
| `cdt_verify_live` | Verification against external systems |
| `cdt_catalog` | List all operation names and profiles, or describe one operation schema |

Шесть диспетчеров принимают `{ operation, arguments }`: `operation` — прежнее имя `cdt_*` из каталога, `arguments` — прежний input Agent-команды. `cdt_catalog({})` возвращает 107 имён, краткие описания и профили; `cdt_catalog({ operation: "cdt_debug_get_variables" })` возвращает JSON Schema одной операции. Все аргументы строго валидируются прежними Zod-схемами до вызова Agent-команды; невоплотимые в JSON Schema refinements остаются runtime-проверками. Полный нормативный mapping и annotations находятся в [MCP specification](../mcp-agent-adapter/spec.md).

Например, чтение списка конфигураций вызывается как `cdt_read({ operation: "cdt_list_configurations", arguments: {} })`. Установка прав вызывается через `cdt_write({ operation: "cdt_roles_set_rights", arguments: { roleName: "Менеджер", objects: ["Catalog.Товары: @view"] } })`.

Если процесс расширения запущен с `CDT_MCP_LEGACY_TOOLS=1`, к семи compact tools дополнительно регистрируются 107 индивидуальных имён операций с исходными схемами. Без этой переменной по умолчанию доступны только семь инструментов. Прямые Agent-команды и legacy `/command` сохраняют прежние идентификаторы и поведение.


Каждый вызов диспетчера выполняет ровно одну существующую Agent-команду и возвращает исходный `AgentResult` в `structuredContent` и JSON-копией в text content. Входные объекты строгие: неизвестные поля запрещены. Mutating tools сохраняют очереди Agent API.

### Фоновые задачи

Длительные deploy, deploy выбранных/изменённых файлов, pull, export status, EPF/ERF operations,
команды СКД (`compile`, `info`, `edit`, `validate`), операции поддержки конфигурации
(`setObjectMode`, `enableObjectRules`, `sync`, `verify`), операции TestClient `launch`, `start`,
`shot`, `native`, debug-команды `start`, `startFromBinding`, `waitForStop` и команды сравнения
`compare.start`, `compare.pair` можно запустить с `background: true`. Для операций `compare.start`
и `compare.pair` вызов без `background` остаётся синхронным. MCP-схемы для длительных операций
(кроме `compare.*`) по умолчанию выбирают background; синхронный
MCP-вызов задаёт `background: false`. Прямые Agent-вызовы этих операций сохраняют синхронное
поведение без `background`; мутации Хранилища остаются фоновыми по умолчанию и принимают
`background: false` для синхронного вызова.

Передайте `taskId` из receipt в `1c-metadata-tree.agent.task.status`, `.task.result` или `.task.cancel`.
В compact MCP это операции диспетчера `cdt_read`, например
`cdt_read({ operation: "cdt_task_status", arguments: { taskId } })` и
`cdt_read({ operation: "cdt_task_result", arguments: { taskId } })`; это не отдельные tools по умолчанию.
Receipt немедленно возвращает
`status: "working"`; task snapshots сообщают `running`, `completed`, `failed` или подтверждённый
`cancelled`, флаг `cancellationRequested` и `elapsedMs`. Для running задачи время растёт от момента
создания; после terminal state `elapsedMs` фиксируется. `recentMessages` содержит этапы операции и
доступные свежие строки процесса. Tail содержит не более 24 сообщений по 320 символов и проходит
credential-pattern redaction до сохранения. `task.result` после
завершения добавляет исходный `AgentResult` без потери его typed data. Терминальные результаты
хранятся 15 минут; running задачи не вытесняются лимитом памяти. `task.cancel` только запрашивает
отмену: receipt остаётся `working`, а snapshot сохраняет `running`, пока нижележащая операция не
вернёт фактический результат. Для
Хранилища `inDoubt` и `acknowledged` сохраняются даже после запроса отмены.

### CFE project lifecycle

`cfe.listProjects`, `cfe.getContext` и `cfe.validate` читают устойчивые связи из
`.vscode/cfe-projects.json`. `cfe.createProject` принимает `baseConfigurationId`, имя расширения,
назначение, префикс и режим совместимости; необязательный `target` допускается только как путь
внутри workspace без абсолютных путей и переходов `..`. `cfe.borrowObject` принимает
`extensionConfigurationId` и ровно один источник: `sourceDotPath` (`Type.Name`) либо `sourceUuid`.
Заимствование идемпотентно по UUID, выполняется только из связанной основной конфигурации и пока
поддерживает Catalog, Document, Enum и CommonModule; неподтверждённые замыкания зависимостей
отклоняются с `CFE_DEPENDENCY_UNSUPPORTED`.

`cfe.createInterceptor` принимает UUID уже заимствованного объекта, `moduleKind` из
`Module|ObjectModule|ManagerModule|RecordSetModule|ValueManagerModule`, имя метода и kind
`before|after|instead|changeAndValidate`. Module kind сверяется с типом объекта; `before`/`after`
для функций запрещены. Для `changeAndValidate` обязателен SHA-256 `expectedSourceHash`
канонического текста исходного метода. Результат содержит `created|already-exists`, имя
перехватчика, source hash и относительный module path; конфликт пользовательского тела даёт
`CFE_INTERCEPTOR_CONFLICT`, drift — `CFE_SOURCE_CHANGED`.

`cfe.createOwnForm` создаёт managed-форму у существующего CFE `Catalog`/`Document` по
`ownerDotPath`; имя должно соответствовать NamePrefix. `cfe.borrowForm` принимает UUID уже
заимствованного владельца и ровно один selector `sourceFormUuid|sourceFormName`; результат
`borrowed|already-borrowed` содержит относительные metadata/form/module paths. Владелец и его
зависимости никогда не заимствуются автоматически.

`cfe.extendForm` принимает UUID заимствованной формы, SHA-256 `expectedFormHash` исходного
`Ext/Form.xml` и непустой список аддитивных операций: `addAttribute`, `addCommand`, `addElement`,
`setFormEvent`, `setElementEvent`, `addCommandAction`. Допустимые `callType` —
`Before|After|Override`; новые visual elements — `UsualGroup|InputField|Button`. BaseForm не
удаляется и не перезаписывается, идентичное повторное изменение возвращает `unchanged`.

Для всех form-операций closure fail-closed: Catalog, Document, Enum/EnumValue, CommonPicture и
StyleItem должны быть уже заимствованы и совпадать с объектом основной конфигурации. Неизвестная
metadata reference, отсутствующая или незаимствованная зависимость возвращает
`CFE_DEPENDENCY_UNSUPPORTED` до записи. Обычный Form editor не сохраняет и не создаёт handlers
для заимствованной формы — используйте `cfe.extendForm` (`CFE_ADOPTED_OPERATION_REQUIRED`).
Ответы содержат JSON-safe DTO: идентификаторы конфигураций и метаданные связи, но не сессии VS Code
и не абсолютные пути. Создание и заимствование обновляют discovery конфигураций и дерево метаданных.

### Доверие и опасные операции

Bearer даёт аутентифицированному локальному MCP-клиенту ту же authority, что legacy `/command`, то есть доступ ко всему Agent API. В частности:

- операция `cdt_debug_evaluate` исполняет BSL-выражение, которое может иметь side effects;
- deploy/pull меняют информационные базы или workspace;
- support set/enable/sync меняют master-файл и могут запускать Configurator для связанных ИБ;
- support verify не меняет master или информационные базы, но запускает внешние Configurator dump-процессы и записывает durable audit run в локальный журнал;
- `cdt_dump_external_processor` и `cdt_build_external_processor` запускают Configurator и создают файлы; standalone может потерять ссылочные типы и требует явного `acknowledgeTypeLoss: true`;
- debug/forms/SKD запускают и останавливают дочерние процессы; SKD принимает локальные input/output paths;
- XDTO export с `outputPath`, import/create/merge и metadata tools изменяют файлы конфигурации;
- `cdt_compare_execute` изменяет файлы целевой конфигурации с созданием backup и CAS-проверками; при `destructiveCount > 0` требуется явное `destructiveConfirmed: true`.

Подключайте только доверенный локальный MCP-клиент и не передавайте token в URL или логи. MCP annotations описывают риск, но не являются дополнительной авторизацией. Отмена запроса до dispatch не запускает Agent-команду; отмена после dispatch не прерывает уже запущенный процесс или мутацию, а только отбрасывает итоговый результат.

Legacy `POST /command`, helper-скрипты и все Agent-команды продолжают работать по прежнему контракту.

### Legacy `/command`

- **Health check:** `GET /health` → `{ "ok": true, "pid": ... }`
- **Команда:** `POST /command` с JSON-телом `{ "name": "...", "args": { ... } }`
- **Аутентификация:** заголовок `Authorization: Bearer <token>`
- **Content-Type:** `application/json; charset=utf-8` (важно для кириллицы)

Пример вызова через curl:
```bash
curl -X POST "http://127.0.0.1:$PORT/command" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json; charset=utf-8" \
  -d '{"name":"1c-metadata-tree.agent.listObjects","args":{"type":"Catalog"}}'
```

Пример вызова через Node.js (корректная кодировка для кириллицы):
```javascript
const data = JSON.stringify({
  name: '1c-metadata-tree.agent.debug.evaluate',
  args: { sessionId, frameId: 1, expression: 'Сумма' }
});
const req = http.request({
  hostname: '127.0.0.1', port: PORT, path: '/command', method: 'POST',
  headers: {
    'Authorization': `Bearer ${TOKEN}`,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data)
  }
}, res => { /* ... */ });
req.end(data);
```

#### Whitelist команд

Через bridge доступны только команды, соответствующие паттерну:
```
/^1c-metadata-tree\.agent(?:(?:\.debug|\.forms|\.skd|\.xdto|\.compare)?\.[a-zA-Z]+|\.roles\.setRights)$/
```

#### Вызов через helper-скрипт

Расширение поставляет два bash-скрипта в `resources/agent-bridge/`, которые раскатываются вместе с VSIX и доступны любому агенту через абсолютный путь из `bridge.json`:

- **`call.sh <cmd-suffix> '<JSON-args>'`** — парсит `bridge.json`, делает `curl POST /command` c корректным UTF-8 и возвращает JSON-ответ.
- **`discover.sh`** — печатает координаты bridge и делает `GET /health`.

Discovery `bridge.json` в скриптах: `$CDT_AGENT_BRIDGE_FILE` → `./.vscode/cdt-agent-bridge.json` → обход каталогов вверх.

Пример (агент уже прочитал `bridge.json` и взял `helperScriptPath`):
```bash
HELPER=$(node -p "JSON.parse(require('fs').readFileSync('./.vscode/cdt-agent-bridge.json','utf8')).helperScriptPath")
bash "$HELPER" listObjects '{"type":"Catalog"}'
bash "$HELPER" debug.start '{"rootProject":"C:/conf","infobase":"File=...","platformPath":"C:/Program Files/1cv8/.../bin","debuggeeType":"webServer","databasePath":"C:/bases/my"}'
```

Helper-скрипт удобнее ручного legacy `curl`, но новые интеграции должны подключаться к стандартному
MCP endpoint через `mcp.url`.

---

## Адресация объектов (dot-path)

Все команды принимают путь в формате dot-path:

| Формат | Пример | Что адресует |
|--------|--------|-------------|
| `Тип.Имя` | `Catalog.Товары` | Корневой объект |
| `Тип.Имя.Attribute.Реквизит` | `Catalog.Товары.Attribute.Артикул` | Реквизит объекта |
| `Тип.Имя.TabularSection.ТЧ` | `Document.Заказ.TabularSection.Состав` | Табличная часть |
| `Тип.Имя.TabularSection.ТЧ.Attribute.Колонка` | `Document.Заказ.TabularSection.Состав.Attribute.Количество` | Колонка ТЧ |
| `HTTPService.Имя.URLTemplate.Шаблон.Method.Метод` | `HTTPService.Api.URLTemplate.Items.Method.Get` | Метод выбранного URL-шаблона |
| `WebService.Имя.Operation.Операция.Parameter.Параметр` | `WebService.Api.Operation.Find.Parameter.Query` | Параметр выбранной операции |
| `ExternalDataSource.Имя.Table.Таблица` | `ExternalDataSource.esb_PowerBi.Table.esb_public_Tasks` | Таблица из отдельного Designer XML `ExternalDataSources/<источник>/Tables/<имя>.xml` |
| `ExternalDataSource.Имя.Table.Таблица.Field.Поле` | `ExternalDataSource.esb_PowerBi.Table.esb_public_Tasks.Field.finaldate` | Поле таблицы из её `ChildObjects` |
| `ExternalDataSource.Имя.Function.Функция` | `ExternalDataSource.esb_PowerBi.Function.GetTask` | Inline-функция в XML источника данных |
| `Тип.Имя.ChildType.ДочернийОбъект` | `Task.Tasks.AddressingAttribute.Performer` | Именованный inline-объект |

Поддержанные именованные inline children: ExternalDataSource → Function, Table → Field; HTTPService → URLTemplate → Method; WebService → Operation → Parameter; IntegrationService → IntegrationServiceChannel; Task → AddressingAttribute; ChartOfAccounts → AccountingFlag/ExtDimensionAccountingFlag; DocumentJournal → Column; Sequence → Dimension. Для ExternalDataSource.Table текущий Agent API поддерживает Designer XML `ExternalDataSources/<источник>/Tables/<таблица>.xml`; EDT `.mdo`-раскладка этим путём пока не поддерживается. Внешний источник хранит scalar-ссылки на таблицы в своём `ChildObjects`, а свойства таблицы — в отдельном файле; Agent API проверяет, что таблица объявлена у источника. Public dot-path при этом остаётся полным, а selector в отдельном table XML начинается с `Table.<имя>`. Вложенный путь состоит из пар type/name и разрешается внутри `ChildObjects` непосредственного родителя. Отсутствующий или неоднозначный путь завершается ошибкой до записи. UI id узла не используется как XML selector.

Общие поддержанные inline children отображаются в Designer- и EDT-парсерах в том же дереве и используют общую палитру свойств. Отдельные Table/Field ExternalDataSource через описанный Agent API путь доступны только в Designer XML. Сохранение передаёт полный selector узла в XML writer; отдельные редакторы для inline children не создаются.

Тип — английское имя rootTag: `Catalog`, `Document`, `Enum`, `InformationRegister`, `CommonModule`, `Subsystem`, `Report`, `DataProcessor`, `ChartOfAccounts`, `ChartOfCharacteristicTypes`, `AccumulationRegister`, `AccountingRegister`, `CalculationRegister`, `BusinessProcess`, `Task`, `ExchangePlan`, `Constant`, `Role`, `ScheduledJob`, `HTTPService`, `WebService` и др. (46 типов).

## Команды

Примеры ниже показывают аргументы прямых Agent-команд. В compact MCP передавайте тот же объект
аргументов в `arguments` и выбирайте dispatcher по profile из `cdt_catalog`: например,
`cdt_forms_discover` вызывается через `cdt_read_live`, а `cdt_forms_launch` — через `cdt_write_live`.

Все команды возвращают единый envelope:

`{ success: boolean, data?: T, error?: string, code?: string, configurationId?: string, operationId?: string, snapshotVersion?: number }`.

В multi-root workspace сначала вызовите `1c-metadata-tree.agent.listConfigurations`. Команда возвращает
`data.configurations[]` с `configurationId`, путями, форматом, capabilities и health. Передавайте выбранный
`configurationId` во все последующие команды. Селектор можно опустить только когда открыта ровно одна
конфигурация, поддерживающая требуемую capability. Для мутаций `operationId` идентифицирует операцию, а
`snapshotVersion` — подтверждённую версию конфигурационной сессии.

#### `1c-metadata-tree.agent.listConfigurations`

Параметры не требуются. Команда не изменяет файлы и является публичной точкой discovery для multi-root workspace.

#### `1c-metadata-tree.agent.resolveSourceAddress`

Разрешает семантический source-адрес (`main:Catalog.Товары`, `ExtShop:Catalog.Товары`, `Catalog.Товары`) к сессии конфигурации, каталогам файлов и узлу дерева метаданных. Возвращает JSON-safe DTO узла дерева `treeNode` (без циклических ссылок).

```json
{
  "address": "ExtShop:Catalog.Товары",
  "configurationId": "optional-configuration-id"
}
```

### Права роли


#### `1c-metadata-tree.agent.roles.setRights`

Заменить права указанных объектов в уже существующей роли. Чтобы создать роль, сначала вызовите
`agent.createObject` с `type: "Role"`, `name` и `synonym`, затем задайте её права:

```json
{
  "roleName": "МенеджерТоваров",
  "objects": [
    "Catalog.Товары: @edit",
    "Document.Заказ: @post"
  ]
}
```

`configurationId` необязателен только для единственной конфигурации. Каждая строка `objects` имеет
форму `Type.Name: preset` либо `Type.Name: Right1, Right2`. Перечисление прав задаёт итоговый набор
для этого объекта; права других объектов роли остаются без изменений.

- `@view` выдаёт применимые Read/View, InputByString и Use; для DataProcessor/Report применяется
  Use+View, для WebService/HTTPService/IntegrationService/ExternalDataSource — Use.
- `@edit` сохраняет применимые права `@view` (включая Use для поддерживаемых типов) и добавляет
  Read, Insert, Update, Delete, View, Edit, InteractiveInsert, InputByString и стандартные
  интерактивные удаления. Права истории данных в пресет не входят.
- `@post` доступен только для Document и равен `@edit` плюс Posting, UndoPosting,
  InteractivePosting и InteractiveUndoPosting.
- `@admin` выдаёт все права из allowlist для типа.

Права атрибутов, табличных частей и колонок команда не создаёт и не переписывает: платформа
применяет к ним сохранённый `setForAttributesByDefault`, а явные дочерние View/Edit остаются
неизменными. Дочерние команды получают View, когда View разрешён у родителя. Права, ограничения
RLS, шаблоны и неизвестные XML-узлы сохраняются. Некорректный `Rights.xml` отклоняется до создания
плана записи. При `setForNewObjects=true` права со значением false записываются явно, чтобы
переопределить значение по умолчанию. Оба формата хранят права отдельно от метаданных роли: EDT
записывает `src/Roles/<role>/Ext/Rights.xml`, Designer — `Roles/<role>/Ext/Rights.xml`, а метаданные
Designer-роли находятся в `Roles/<role>.xml`. Для существующего файла сохраняются точные значения
`setForAttributesByDefault` и `independentRightsOfChildObjects`; для нового файла используется
платформенный default `setForAttributesByDefault=true`. EDT читает объекты из
`src/<folder>/<name>/<type>.mdo`. Результат содержит `{ roleName, objectsAffected, files }`, где
`files` — относительные пути. Ошибки DSL, неизвестные права/объекты, отсутствующая роль и
неподдерживаемый формат возвращаются с типизированным `code` до записи.

---

### Создание

#### `1c-metadata-tree.agent.createObject`

Создать корневой объект метаданных.

```json
{
  "type": "Catalog",
  "name": "Товары",
  "synonym": "Товары",
  "properties": {}
}
```

- `type` — тип объекта (обязательно)
- `name` — имя (обязательно)
- `synonym` — синоним (необязательно, по умолчанию = name)
- `properties` — дополнительные свойства для override (необязательно)

Возвращает: `{ filePath: string }` — путь к созданному XML-файлу.

#### `1c-metadata-tree.agent.addAttribute`

Добавить реквизит к объекту.

```json
{
  "path": "Catalog.Товары",
  "name": "Артикул"
}
```

#### `1c-metadata-tree.agent.addTabularSection`

Добавить табличную часть к объекту.

```json
{
  "path": "Document.Заказ",
  "name": "Состав"
}
```

#### `1c-metadata-tree.agent.addTabularSectionColumn`

Добавить колонку в табличную часть.

```json
{
  "path": "Document.Заказ.TabularSection.Состав",
  "name": "Количество"
}
```

---

### Чтение

#### `1c-metadata-tree.agent.getYaml`

Получить компактное YAML-представление объекта. Дефолтные свойства опущены — показаны только изменённые.

```json
{
  "path": "Catalog.Товары"
}
```

Возвращает: `{ yaml: string }`.

Пример YAML:
```yaml
Тип: Catalog
Имя: Товары
uuid: a1b2c3d4-...
ДлинаКода: 11
ДлинаНаименования: 150
Иерархический: true
Синоним: Товары
```

#### `1c-metadata-tree.agent.getProperties`

Получить все свойства корневого или выбранного вложенного объекта как JSON (включая дефолтные).

```json
{
  "path": "Catalog.Товары"
}
```

Возвращает: `{ properties: Record<string, unknown>, ownership?, sourceUuid? }`. В основной
конфигурации поля CFE отсутствуют; в CFE `ownership` равен `own` либо `adopted`, а `sourceUuid`
присутствует только для заимствованного объекта.

#### `1c-metadata-tree.agent.listChildren`

Перечислить поддержанные именованные inline-объекты из `ChildObjects` для указанного root или nested dot-path. Результат: `{ children: [{ type, name, path }] }`; `path` можно передать в `getProperties`/`setProperties`.

```json
{ "path": "HTTPService.Api.URLTemplate.Items" }
```

#### `1c-metadata-tree.agent.listObjects`

Список объектов конфигурации.

```json
{
  "type": "Catalog"
}
```

Без `type` — все объекты. Возвращает: `{ objects: [{ type, name, filePath, ownership?, sourceUuid? }] }`.
Поля CFE добавляются только при чтении расширения конфигурации и позволяют выбрать допустимую
специализированную операцию до мутации.

---

### Изменение

#### `1c-metadata-tree.agent.setProperties`

Изменить свойства корневого или выбранного вложенного объекта. Нельзя менять `Name` (используйте `renameObject`).

```json
{
  "path": "Catalog.Товары",
  "properties": {
    "Hierarchical": true,
    "CodeLength": 11
  }
}
```

#### `1c-metadata-tree.agent.renameObject`

Переименовать объект (обновляет XML, файл, директорию, Configuration.xml).

```json
{
  "path": "Catalog.Товары",
  "newName": "Номенклатура"
}
```

Возвращает: `{ filePath: string }` — новый путь.

---

### Удаление

#### `1c-metadata-tree.agent.deleteObject`

Удалить корневой объект (XML-файл, директория, запись в Configuration.xml).

```json
{
  "path": "Catalog.Товары"
}
```

#### `1c-metadata-tree.agent.deleteAttribute`

Удалить реквизит объекта или колонку табличной части.

```json
{ "path": "Catalog.Товары.Attribute.Артикул" }
```

или колонку ТЧ:

```json
{ "path": "Document.Заказ.TabularSection.Состав.Attribute.Количество" }
```

#### `1c-metadata-tree.agent.deleteTabularSection`

Удалить табличную часть.

```json
{ "path": "Document.Заказ.TabularSection.Состав" }
```

---

### Привязки

#### `1c-metadata-tree.agent.resolveBinding`

Резолвит фикстуру конфигурации в информационную базу. Принимает полный путь, относительный, или просто имя фикстуры.

```json
{ "configPath": "uh" }
```

- `configPath` — имя фикстуры ("uh", "empty_conf"), относительный путь ("FormatSamples/uh") или полный путь (необязательно, по умолчанию — из дерева)

Fuzzy match: `"uh"` → `FormatSamples/uh/Configuration.xml`.

Возвращает: `{ configPath, configRelativePath, workspaceFolder, infobase: { id, name, type, filePath?, server?, database?, webUrl? } }`.

#### `1c-metadata-tree.agent.listBindings`

Список всех привязок с резолвленными инфобазами.

```json
{}
```

Возвращает: `[{ configRelativePath, workspaceFolder, infobaseCount, infobases: [...] }]`.

---

### Раскатка

#### `1c-metadata-tree.agent.deploy`

Раскатка конфигурации в привязанные информационные базы (ibcmd import + apply).

```json
{
  "configPath": "C:/reps/project/conf"
}
```

- `configPath` — путь к каталогу конфигурации (необязательно, по умолчанию — из дерева метаданных)

Возвращает: `{ summary: { success, error, skipped, hasPartial }, results: [{ infobase, status, message, errorCode?, skippedFiles? }] }`.

Требует предварительной привязки базы через UI («Привязать базы…»).
Для конфигурации с управляемым `ParentConfigurations.bin` полный directory import небезопасен и
отклоняется до запуска `ibcmd` с кодом `SUPPORT_MANAGED_FULL_DEPLOY_UNSAFE`. Используйте файловую
раскатку, которая умеет маршрутизировать master поддержки и исключать заблокированные объекты.

#### `1c-metadata-tree.agent.deploySelectedObjects`

Раскатка указанных файлов конфигурации в привязанные ИБ (ibcmd import files + apply).

```json
{
  "configPath": "C:/reps/project/conf",
  "files": ["Catalogs/Товары.xml", "Catalogs/Товары/Ext/ObjectModule.bsl"]
}
```

- `configPath` — путь к каталогу конфигурации (необязательно)
- `files` — массив относительных путей файлов от корня конфигурации (forward slashes, обязательно)

Возвращает общий deploy-result с `summary.hasPartial` и optional `results[].skippedFiles`.
`Ext/ParentConfigurations.bin` не передаётся в `ibcmd import files`, а маршрутизируется через
support facade. Файлы объектов, заблокированных master поддержки, исключаются; оставшиеся
импортируются, а результат считается частичным (`hasPartial: true`) и не маскируется как полный успех.

#### `1c-metadata-tree.agent.deployChangedFiles`

Раскатка файлов, изменённых в git working tree. Автоматически определяет изменённые файлы конфигурации.

```json
{
  "configPath": "C:/reps/project/conf"
}
```

- `configPath` — путь к каталогу конфигурации (необязательно)

Возвращает тот же формат и использует ту же partial-семантику поддержки, что
`deploySelectedObjects`.

#### `1c-metadata-tree.agent.pullSelectedObjects`

Выгрузка объектов из информационной базы в файлы конфигурации (ibcmd config export objects).

```json
{
  "configPath": "C:/reps/project/conf",
  "objectIds": ["Catalog.Товары", "CommonModule.ОбщийМодуль"],
  "infobaseName": "МояБаза"
}
```

- `configPath` — путь к каталогу конфигурации (необязательно)
- `objectIds` — массив идентификаторов объектов в формате `Type.Name` (обязательно)
- `infobaseName` — имя базы-источника, если привязано несколько (необязательно, по умолчанию — первая)

Возвращает тот же формат.

#### `1c-metadata-tree.agent.exportStatus`

Статус конфигурации: сравнение файлов конфигурации с состоянием в ИБ (ibcmd config export status).

```json
{
  "configPath": "C:/reps/project/conf"
}
```

- `configPath` — путь к каталогу конфигурации (необязательно)

Возвращает: `{ message: string }` — текстовый отчёт.

Требует наличия `ConfigDumpInfo.xml` в каталоге конфигурации (создаётся при полной выгрузке).

---

### Хранилище конфигурации (8 команд)

Все операции требуют точный `configurationId` из `agent.listConfigurations`; активный выбор дерева
не используется. Для операций с объектом передавайте root dot-path ровно из двух сегментов,
например `Catalog.Goods` или `Document.SalesOrder`. Объект находится в lazy metadata tree внутри
выбранной конфигурации, включая CFE root. Сервис Хранилища возвращает исходный typed result в
`AgentResult.data`: `status` — `acknowledged`, `failed`, `inDoubt` или `cancelled`, вместе с
`affectedFullNames` и `synchronizedFiles`. Только `acknowledged` означает `AgentResult.success: true`.

| Команда | Поля дополнительно к `configurationId` | Эффект |
|---|---|---|
| `repository.connect` | `executionInfobaseId`, `repositoryPath`, `repositoryUser`, `repositoryPassword?` | Привязать конфигурацию к Хранилищу; `executionInfobaseId` должен указывать на файловую ИБ из каталога CDT |
| `repository.disconnect` | `force?` | Отключить конфигурацию |
| `repository.lock` | `path`, `recursive?`, `revised?` | Захватить корневой объект |
| `repository.unlock` | `path`, `recursive?`, `force?` | Освободить корневой объект |
| `repository.commit` | `path`, `comment`, `recursive?`, `keepLocked?`, `force?` | Поместить объект; непустой после trim комментарий проверяется до запуска процесса |
| `repository.updateObject` | `path`, `recursive?`, `force?` | Обновить объект из Хранилища |
| `repository.updateConfiguration` | `force?` | Обновить всю конфигурацию |
| `repository.getStatus` | — | Прочитать последнее локально наблюдавшееся состояние и привязку |

Connect передаёт пароль только сервису Хранилища и SecretStorage. Пароль не возвращается в task
receipt, task status/result или service result. `repository.getStatus` возвращает `live: false`:
это локальное последнее подтверждённое состояние, команда не опрашивает live Хранилище.
Мутации по умолчанию работают в фоне; для синхронного вызова передайте `background: false`.
MCP tools `cdt_repository_*` используют background по умолчанию.

```json
{
  "configurationId": "cfg-...",
  "path": "Catalog.Goods",
  "comment": "Release 2026.10",
  "background": false
}
```

---

### Поддержка конфигурации (6 команд)

Все support-команды требуют точный `configurationId` из `listConfigurations`. Источник истины —
`Ext/ParentConfigurations.bin`; Agent API вызывает тот же application facade, что UI и deploy.
Ни одна команда не предоставляет force-write или обход expected generation.

Support outcome целиком возвращается в `AgentResult.data`. `success: true` означает только
`available` для чтения или полностью `synchronized` для mutation/sync/verify.
`committedWithReplicationIssue`, `incomplete`, любой rejected outcome и recovery uncertainty
возвращаются с `success: false`, но их полный discriminated outcome остаётся в `data`.

В JSON поле `MasterSupportSnapshot.objectModes` представлено объектом с UUID-ключами:

```json
{
  "objectModes": {
    "8b74b9d6-9d93-4c63-9014-6f42889a20cc": {
      "objectId": "8b74b9d6-9d93-4c63-9014-6f42889a20cc",
      "locked": true,
      "effectiveMode": "notEditable",
      "sources": []
    }
  }
}
```

#### `1c-metadata-tree.agent.supportGetStatus`

Читает актуальный master и последний завершённый sync/verify run. Для `master.kind: "ready"`
дополнительно строит metadata universe. `objectIds` необязателен и ограничивает `objectModes`
заданными UUID.

```json
{
  "configurationId": "cfg-...",
  "objectIds": ["8b74b9d6-9d93-4c63-9014-6f42889a20cc"]
}
```

Outcome:

- `available` с `master.kind: "ready"` — содержит обязательный `metadataUniverse` и optional `lastRun`;
- `available` с `master.kind: "unmanaged" | "unknown"` — не содержит `metadataUniverse`, но может содержать `lastRun`;
- `operationRejected` — чтение или журнал недоступны; `retryable: true`.

`master.kind` равен `ready`, `unmanaged` или `unknown`. Для `unknown` запись, sync и deploy
закрыты fail-closed до восстановления master-файла.

#### `1c-metadata-tree.agent.supportSetObjectMode`

Меняет режим одного UUID при включённых объектных правилах:

```json
{
  "configurationId": "cfg-...",
  "objectId": "8b74b9d6-9d93-4c63-9014-6f42889a20cc",
  "targetMode": "editableWithSupport",
  "expectedGenerationId": "<master.generationId>"
}
```

`targetMode`: `notEditable | editableWithSupport | removedFromSupport`. Generation берётся из
свежего `supportGetStatus`. При `SUPPORT_STALE_GENERATION` автоматического повтора нет: агент читает
новый status и заново принимает решение.

#### `1c-metadata-tree.agent.supportEnableObjectRules`

Явно переводит сертифицированный global lock в объектные правила, оставляя все объекты, кроме
указанной цели, эффективно заблокированными:

```json
{
  "configurationId": "cfg-...",
  "targetObjectId": "8b74b9d6-9d93-4c63-9014-6f42889a20cc",
  "targetMode": "editableWithSupport",
  "expectedGenerationId": "<master.generationId>",
  "expectedMetadataUniverseGenerationId": "<metadataUniverse.metadataUniverseGenerationId>"
}
```

`targetMode`: `editableWithSupport | removedFromSupport`. Операция одновременно проверяет CAS
master generation и полного metadata universe. `SUPPORT_METADATA_UNIVERSE_STALE`,
`SUPPORT_OBJECT_UNIVERSE_INCOMPLETE` и неизвестная capability означают отказ без записи.

Mutation outcomes для `supportSetObjectMode` и `supportEnableObjectRules`:

- `synchronized` — local mutation и весь требуемый fan-out завершены;
- `committedWithReplicationIssue` — master уже committed, но репликация incomplete/inDoubt;
- `masterRejected` — unmanaged/unknown/recovery master;
- `preflightRejected` — invalid binding либо неподдерживаемая цель, до local commit;
- `mutationRejected` — CAS/capability/effective-diff отказ без записи;
- `operationRejected` — безопасно нормализованный внутренний отказ.

`committedWithReplicationIssue.retryOperation` всегда `sync`: local commit не откатывается из-за
ошибки отдельной ИБ и не маскируется как полный успех.

#### Target selection

`supportSync` и `supportVerify` принимают один из трёх strict selectors:

```json
{ "kind": "all" }
```

```json
{
  "kind": "retryable",
  "include": ["failed", "inDoubt", "targetDrift"]
}
```

```json
{
  "kind": "ids",
  "targetIds": ["file:C:/bases/main"]
}
```

Retryable preset использует точные причины `failed | inDoubt | targetDrift`; permanent failure не
становится retryable. Выбор generation-scoped: учитываются только результаты с
`desiredGenerationId`, равным текущей master generation. `inDoubt` сначала проходит reconcile,
blind repeat apply запрещён.

Для `kind: "ids"` массив `targetIds` должен быть непустым и содержать уникальные canonical IDs.
Selector задаёт точное подмножество доступных replicated targets — расширения до `all` нет. Пустой список,
дубликаты, неизвестные IDs и отсутствие совпадений для retryable selector возвращают typed outcome
`targetSelectionRejected` с `SUPPORT_TARGET_SELECTION_REJECTED`, `reason` и диагностическими
списками IDs.

#### `1c-metadata-tree.agent.supportSync`

Применяет текущую неизменяемую master generation к выбранным связанным ИБ:

```json
{
  "configurationId": "cfg-...",
  "targets": { "kind": "all" },
  "verification": "fast"
}
```

`verification`: optional `fast | strict`, по умолчанию `fast`. Outcome:
`synchronized | incomplete | masterRejected | preflightRejected | targetSelectionRejected | operationRejected`.
`incomplete` содержит сохранённый target-by-target run, если он успел сформироваться.

#### `1c-metadata-tree.agent.supportVerify`

Строгая проверка через Configurator dump: информационные базы и master не изменяются, но результат
записывается в durable audit journal как новый verify run. Поэтому операция не является storage
read-only или идемпотентной, хотя не выполняет destructive mutation конфигурации или ИБ:

```json
{
  "configurationId": "cfg-...",
  "targets": { "kind": "ids", "targetIds": ["file:C:/bases/main"] }
}
```

Outcome имеет те же верхнеуровневые статусы, что `supportSync`, включая
`targetSelectionRejected`. `inDoubt`, `stale`, `failed`,
`skipped` и `obsolete` остаются явными terminal states и не преобразуются в success.

#### `1c-metadata-tree.agent.supportGetLastRun`

Читает последний завершённый sync/verify run:

```json
{
  "configurationId": "cfg-..."
}
```

`available.run` может отсутствовать. Если run есть, он содержит `desiredGenerationId`, operation,
scope, terminal state и результаты каждой canonical target. Active run после crash сначала
восстанавливается журналом; неподтверждённый apply остаётся `inDoubt`.

---

### Внешние обработки и отчёты (2 команды)

Обе команды являются мутациями `WRITE_OPEN`: результат публикуется только в отсутствующий путь.
Контекст выполнения обязателен и выбирается ровно одним discriminant:

```json
{ "kind": "infobase", "infobasePath": "C:/bases/main", "credentials": { "user": "Администратор", "password": "..." } }
```

или

```json
{ "kind": "standalone", "acknowledgeTypeLoss": true }
```

Standalone не подменяется временной ИБ и может потерять ссылочные типы конфигурации. Пароль не
попадает в диагностический log. Результат находится в `AgentResult.data`: `state` равен
`completed`, `failed` или `inDoubt`. Для `inDoubt` обязательный `stagingPath` указывает
staging/evidence, а optional `publishedArtifactPath` — canonical destination, который уже
опубликован или мог стать видимым; эти места нельзя считать взаимозаменяемыми.

#### `1c-metadata-tree.agent.dumpExternalProcessor`

Разбирает `.epf` или `.erf` в новый каталог XML. Формат обязателен:

```json
{
  "srcPath": "C:/work/Обработка.epf",
  "outDir": "C:/work/Обработка_src",
  "format": "Hierarchical",
  "context": { "kind": "standalone", "acknowledgeTypeLoss": true }
}
```

`outDir` можно опустить: используется соседний `<имя>_src`. MCP operation `cdt_dump_external_processor`
вызывается через dispatcher `cdt_write_live`.

#### `1c-metadata-tree.agent.buildExternalProcessor`

Собирает `.epf` или `.erf` из корневого XML-файла, а не из каталога:

```json
{
  "rootXmlPath": "C:/work/Обработка_src/Обработка.xml",
  "dstPath": "C:/work/Обработка_built.epf",
  "context": { "kind": "infobase", "infobasePath": "C:/bases/main" }
}
```

Тип результата определяется по metadata root `ExternalDataProcessor` или `ExternalReport`.
`dstPath` можно опустить: сервис предложит соседний `_built.epf` или `_built.erf`. MCP operation
`cdt_build_external_processor` вызывается через dispatcher `cdt_write_live`.

---

### Отладка (15 команд)

Все debug-команды используют `sessionId`, полученный из `debug.start`.

#### `1c-metadata-tree.agent.debug.start`

Запуск отладочной сессии. Два режима:

**thinClient** (по умолчанию) — dbgs.exe + 1cv8c.exe:
```json
{
  "rootProject": "C:/reps/project/conf",
  "infobase": "File=C:/Users/User/Documents/InfoBase",
  "platformPath": "C:/Program Files/1cv8/8.3.27.1859/bin"
}
```

**webServer** — ibsrv с встроенным RDBG и веб-клиентом для ручного открытия в браузере:
```json
{
  "rootProject": "C:/reps/project/conf",
  "infobase": "File=C:/Users/User/Documents/InfoBase",
  "platformPath": "C:/Program Files/1cv8/8.3.27.1859/bin",
  "debuggeeType": "webServer",
  "databasePath": "C:/Users/User/Documents/InfoBase"
}
```

- `debuggeeType` — `"thinClient"` (default) или `"webServer"`
- `databasePath` — путь к файловой ИБ (обязателен для webServer, можно опустить если есть в `infobase` как `File=...`)

Возвращает: `{ sessionId: string, webServerUrl?: string }`.

`webServerUrl` — URL веб-клиента ibsrv (только для webServer). Откройте его в браузере, чтобы взаимодействовать с веб-клиентом, пока отладочная сессия активна.

#### `1c-metadata-tree.agent.debug.startFromBinding`

Запуск отладки через привязку (без ручного указания путей).

```json
{
  "binding": "empty_conf",
  "debuggeeType": "webServer"
}
```

- `binding` — имя фикстуры (fuzzy match: `"uh"`, `"empty_conf"`), относительный или абсолютный путь
- `debuggeeType` — `"thinClient"` (default) или `"webServer"`

Резолвит binding → rootProject, infobase, platformPath автоматически. Возвращает то же, что `debug.start`.

#### `1c-metadata-tree.agent.debug.stop`

Остановка отладочной сессии.

```json
{ "sessionId": "..." }
```

#### `1c-metadata-tree.agent.debug.setBreakpoint`

Точка останова с опциональным условием, хит-каунтом или логпойнтом.

```json
{
  "file": "C:/conf/Catalogs/Товары/Ext/ObjectModule.bsl",
  "line": 5,
  "condition": "Количество > 0",
  "hitCondition": ">= 3",
  "logMessage": "Вошли в процедуру"
}
```

Возвращает: `{ verified: boolean, id: string }`.

#### `1c-metadata-tree.agent.debug.clearBreakpoints`

Удалить точки останова (по файлу или все).

```json
{ "file": "C:/conf/Catalogs/Товары/Ext/ObjectModule.bsl" }
```

#### `1c-metadata-tree.agent.debug.setExceptionFilter`

Остановка при исключениях с опциональным фильтром.

```json
{ "sessionId": "...", "enabled": true, "substring": "Деление на ноль" }
```

#### `1c-metadata-tree.agent.debug.waitForStop`

Ожидание остановки (breakpoint, step, exception, pause). Возвращает top frame.

```json
{ "sessionId": "...", "timeoutMs": 30000 }
```

Возвращает: `{ reason, threadId, frameId, file, line }`.

#### `1c-metadata-tree.agent.debug.getStackTrace`

Стек вызовов потока.

```json
{ "sessionId": "...", "threadId": 1 }
```

Возвращает: `{ frames: [{ id, name, file, line }] }`.

#### `1c-metadata-tree.agent.debug.getScopes`

Области видимости фрейма.

```json
{ "sessionId": "...", "frameId": 1 }
```

Возвращает: `{ scopes: [{ name, varRef }] }`.

#### `1c-metadata-tree.agent.debug.getVariables`

Переменные по varRef. Для drilldown — рекурсивно вызывать с varRef дочернего элемента.

```json
{ "sessionId": "...", "varRef": 1 }
```

Возвращает: `{ vars: [{ name, type, value, varRef }] }`. `varRef === 0` — примитив.

#### `1c-metadata-tree.agent.debug.evaluate`

Вычислить BSL-выражение в контексте фрейма.

```json
{ "sessionId": "...", "expression": "Массив.Количество()", "frameId": 1 }
```

Возвращает: `{ value, type, varRef }`.

#### `1c-metadata-tree.agent.debug.continue`

Продолжить выполнение после остановки.

```json
{ "sessionId": "...", "threadId": 1 }
```

#### `1c-metadata-tree.agent.debug.stepOver`

Шаг через строку (не заходит в вызовы).

```json
{ "sessionId": "...", "threadId": 1 }
```

#### `1c-metadata-tree.agent.debug.stepIn`

Шаг внутрь вызова.

```json
{ "sessionId": "...", "threadId": 1 }
```

#### `1c-metadata-tree.agent.debug.stepOut`

Шаг наружу из текущей процедуры.

```json
{ "sessionId": "...", "threadId": 1 }
```

---

### Типы (2 команды)

#### `1c-metadata-tree.agent.getType`

Получить тип реквизита или колонки ТЧ.

```json
{ "path": "Catalog.Товары.Attribute.Артикул" }
```

Возвращает: `{ types: string[], rawXml: string }`, например `types: ["cfg:CatalogRef.Номенклатура"]`.

#### `1c-metadata-tree.agent.setType`

Полностью заменить тип реквизита или колонки ТЧ.

```json
{ "path": "Catalog.Товары.Attribute.Артикул", "types": ["cfg:CatalogRef.Номенклатура"] }
```

### Источники подписок на события (2 команды)

#### `1c-metadata-tree.agent.getSource`

Получить типы объектов, указанные в `Source` подписки на событие.

```json
{ "path": "EventSubscription.ПриЗаписиДокумента" }
```

Возвращает `{ types: string[], rawXml: string }`; элементы `types` имеют вид `cfg:ObjectKind.Name` или `cfg:ManagerKind`.

#### `1c-metadata-tree.agent.setSource`

Полностью заменить список объектов в `Source`. Пустой массив очищает `Source`.

```json
{
  "path": "EventSubscription.ПриЗаписиДокумента",
  "types": ["cfg:DocumentObject.РеализацияТоваров", "cfg:CatalogObject.Номенклатура"]
}
```

Команды принимают только корневой путь `EventSubscription.Name`; вложенные пути и другие типы метаданных отклоняются.

---

### Интерфейс команд подсистем (4 команды)

#### `1c-metadata-tree.agent.getSubsystemCommandInterface`

Получить интерфейс команд подсистемы (видимость, порядок).

```json
{ "path": "Subsystem.МояПодсистема" }
```

Возвращает: `{ commandInterface: { commands: [{ name, visible, order }], subsystems: [{ name, order }] } }`.

#### `1c-metadata-tree.agent.setSubsystemCommandVisibility`

Установить видимость команды в интерфейсе подсистемы.

```json
{ "path": "Subsystem.МояПодсистема", "commandName": "Catalog.Товары.Form.ФормаСписка.Command.Создать", "visible": true }
```

#### `1c-metadata-tree.agent.setSubsystemCommandOrder`

Установить порядок команды в интерфейсе подсистемы.

```json
{ "path": "Subsystem.МояПодсистема", "commandName": "Catalog.Товары.Form.ФормаСписка.Command.Создать", "order": 5 }
```

#### `1c-metadata-tree.agent.setSubsystemSubsystemsOrder`

Установить порядок дочерней подсистемы в родительской.

```json
{ "path": "Subsystem.МояПодсистема", "subsystemName": "Subsystem.Дочерняя", "order": 2 }
```

---

### Предопределённые характеристики (4 команды)

#### `1c-metadata-tree.agent.listPredefinedCharacteristics`

Список предопределённых характеристик объекта типа ChartOfCharacteristicTypes.

```json
{ "path": "ChartOfCharacteristicTypes.ВидыСубконто" }
```

Возвращает: `{ characteristics: [{ name, synonym, type }] }`.

#### `1c-metadata-tree.agent.getPredefinedCharacteristicType`

Получить тип значения предопределённой характеристики.

```json
{ "path": "ChartOfCharacteristicTypes.ВидыСубконто", "characteristicName": "МойВид" }
```

Возвращает: `{ type: string }`.

#### `1c-metadata-tree.agent.setPredefinedCharacteristicType`

Установить тип значения предопределённой характеристики.

```json
{ "path": "ChartOfCharacteristicTypes.ВидыСубконто", "characteristicName": "МойВид", "type": "cfg:CatalogRef.Контрагенты" }
```

#### `1c-metadata-tree.agent.getCharacteristicValueRegisters`

Получить список регистров сведений, хранящих значения характеристик данного вида.

```json
{ "path": "ChartOfCharacteristicTypes.ВидыСубконто" }
```

Возвращает: `{ registers: [{ name, filePath }] }`.

---

### Статические операции над Form.xml (3 команды)

Эти команды читают Form.xml из выбранной конфигурации; браузер, Chromium, ibsrv и информационная база не нужны. `configurationId` можно опустить только если доступна одна конфигурация. `formPath` всегда относительный и должен вести к `Forms/<Имя>/Ext/Form.xml` или `CommonForms/<Имя>/Ext/Form.xml`; абсолютные пути, выход за корень и символические ссылки отклоняются.

#### `1c-metadata-tree.agent.forms.inspect`

Прочитать структуру формы, реквизиты, команды и SHA-256 исходных байтов.

```json
{ "configurationId": "<id из listConfigurations>", "formPath": "Catalogs/Товары/Forms/ФормаЭлемента/Ext/Form.xml" }
```

Возвращает `{ formPath, rev, tree, attributes, commands }`. `tree` содержит корневой узел Form и вложенные элементы. `rev` — hex SHA-256 содержимого `Form.xml`; все пути в DTO относительные.

#### `1c-metadata-tree.agent.forms.validate`

Проверить XML формы, уникальность и числовой формат идентификаторов, имена, ссылки `DataPath` и `CommandName`, число `MainAttribute`, версию формата и обработчики событий/команд.

```json
{
  "configurationId": "<id из listConfigurations>",
  "formPath": "CommonForms/Редактор/Ext/Form.xml",
  "formatVersion": "2.20"
}
```

`formatVersion` необязателен; если он задан, проверяется совпадение с атрибутом `version` корневого `Form`. Поддерживаемые значения: `2.17`–`2.21`. Результат: `{ formPath, rev, valid, issues }`, где каждая диагностика содержит `code`, `severity`, `message` и относительный `path`. Отсутствующие companion-элементы и `AutoCommandBar` дают предупреждения: платформа может создавать их автоматически. Если рядом с `Form.xml` есть `Ext/Form/Module.bsl`, проверяется наличие объявленных обработчиков событий и команд; без этого файла проверка пропускается с предупреждением `MODULE_CHECK_SKIPPED`. Проверяется наличие объявления в модуле, а не компиляция BSL. Числовые ID расширения, включая диапазон `1000000+`, поддерживаются.

#### `1c-metadata-tree.agent.forms.edit`

Применить одну или несколько типизированных операций изменения формы. `dryRun` по умолчанию равен `false`; для записи передайте `ifRev` из inspect или предыдущего dry run. Предпросмотр не записывает файл и возвращает `{ formPath, dryRun: true, rev, plannedChanges: { files, summary, diff }, issues }`. При записи ревизия проверяется повторно через атомарный compare-and-swap; несовпадение возвращает `CONCURRENT_MODIFICATION_ERROR` и текущий `data.currentRev`. Результат записи содержит `previousRev` и новый `rev`. Перед сохранением XML повторно проверяется; новые ошибки валидации отклоняют запись, существующие ошибки можно исправлять постепенно.

### Справка по синтаксису и стандартам (1 команда)

`1c-metadata-tree.agent.syntaxHelp` читает встроенную SQLite-базу справки платформы и оригинальные памятки по разработке. База SQLite содержит 2673 узла и собиралась владельцем проекта; 13 кратких статей в `resources/standards/` написаны для проекта и ссылаются на официальные материалы ИТС. Статьи не заменяют актуальные стандарты: учитывайте область применения и версию платформы/БСП по ссылке.

В редакторе BSL команда `CDT 41: Справка по строке` вызывается клавишей `Ctrl+F1`: она передаёт этой же операции текущую строку и позицию курсора; если строка длиннее 2000 символов, передаётся фрагмент длиной до 2000 символов вокруг курсора. Команда показывает найденные статьи на выбор и открывает выбранную статью в панели VS Code. Команда `CDT 41: Найти в справке` в палитре позволяет искать по произвольному запросу.

```json
{
  "source": "all",
  "action": "searchLine",
  "line": "Объект.Записать()",
  "cursorColumn": 9,
  "limit": 5,
  "snippetLength": 300
}
```

Параметры:

- `source`: `syntax`, `standards` или `all`; значение по умолчанию — `all`.
- `action`: `search`, `searchLine`, `get` или `children`; значение по умолчанию — `search`.
- `query`: поисковая строка для `search`; для `get` — точное имя или относительный путь, если `id` не задан.
- `line`: полная строка BSL для `searchLine`, от 1 до 2000 символов. Поиск извлекает идентификаторы вне строковых литералов и комментария `//`, сначала рассматривает идентификатор на позиции курсора или рядом с ней, затем другие идентификаторы строки. Ключевые слова BSL не используются как поисковые термины.
- `cursorColumn`: позиция курсора с нуля, от `0` до длины `line`; необязательна, по умолчанию конец строки.
- `id`: namespaced ID `syntax:<числовой ID>` или `standards:<slug>`; для синтаксиса можно передать числовой ID.
- `parentId`: ID родителя для `children`; `null` или отсутствие значения перечисляет корни.
- `limit`: максимум результатов, 1–50; по умолчанию 10.
- `snippetLength`: длина фрагмента поиска, 40–1000 символов; по умолчанию 300.

Поиск учитывает точное имя или точный RU/EN-алиас в названии вида `ТекущаяДата (CurrentDate)`, начало имени, вхождение в имени, путь и содержимое именно в таком порядке; `%` и `_` являются обычными символами. Если для точного запроса есть самостоятельная статья, совпадения только по содержимому и дублирующая строка её родительской статьи «Глобальный контекст» скрываются. Результаты с одинаковым рангом сортируются стабильно по имени, пути и ID. `get` принимает ровно один из `id` и `query`; `query` может быть точным именем, RU/EN-алиасом или относительным путём. При нескольких точных совпадениях возвращается `KNOWLEDGE_ITEM_AMBIGUOUS` и кандидаты, при отсутствии — `KNOWLEDGE_ITEM_NOT_FOUND`. `children` ограничивает результаты выбранным источником. Пути в DTO относительные; абсолютные пути расширения не возвращаются.

`searchLine` принимает только `line`, `cursorColumn`, `source`, `limit` и `snippetLength` и возвращает исходную `line`, извлечённые `terms`, `source`, `total`, `limit`, `hasMore` и список совпавших статей. Повторные совпадения по нескольким терминам объединяются. Сначала идут лучшие совпадения по имени, пути и содержимому; точная самостоятельная статья для ближайшего к курсору термина показывается первой. Когда такая статья есть, её дублирующая строка из «Глобального контекста» и общие совпадения только по содержимому скрываются. Если отдельной статьи нет, `name` показывает найденную строку элемента с RU/EN-алиасом, `snippet` — эту строку, а `id` и `path` остаются от родительской статьи для последующего `get`. Без точного совпадения широкие совпадения по содержимому сохраняются.

```json
{ "source": "syntax", "action": "get", "id": "syntax:1" }
{ "source": "standards", "action": "get", "query": "Транзакции и блокировки" }
{ "source": "syntax", "action": "children", "parentId": "syntax:2" }
```

### Формы enterprise (7 команд)

Для локального запуска и поиска TestClient поддерживается Windows. Действия формы могут менять данные открытой базы. `forms.stop` закрывает только TCP-соединение и не останавливает сам клиент.

#### Короткий сценарий через compact MCP

В compact MCP имена `cdt_forms_*` выбирают операцию, а не отдельный tool. Найти запущенные
TestClient можно через `cdt_read_live`; запуск, подключение и работа с формой идут через
`cdt_write_live`. Следующий вызов запускает клиент и ждёт подключения синхронно:

```text
cdt_read_live({ operation: "cdt_forms_discover", arguments: {} })
cdt_write_live({
  operation: "cdt_forms_launch",
  arguments: { dbPath: "C:/temp/test-base", waitTimeoutMs: 120000, background: false }
})
cdt_write_live({ operation: "cdt_forms_native", arguments: { action: "overview", maxDepth: 4, background: false } })
```

Если TestClient уже запущен, подключитесь к его порту:
`cdt_write_live({ operation: "cdt_forms_start", arguments: { driver: "native", port: 1538, background: false } })`.
MCP по умолчанию запускает `launch`, `start` и `native` как фоновые задачи; с `background: false`
они возвращают итог сразу. Иначе передайте `taskId` из receipt в
`cdt_read({ operation: "cdt_task_status", arguments: { taskId } })`, затем запросите результат через
`cdt_read({ operation: "cdt_task_result", arguments: { taskId } })`. `cdt_forms_native` остаётся в
`cdt_write_live`, даже когда действие только читает форму: профиль общий для чтения и изменения.

#### `1c-metadata-tree.agent.forms.discover`

Найти локальные TestClient, слушающие TCP-порт. Проверяются executable, `/TESTCLIENT`, аргумент `-TPort` и соответствующий PID слушателя. Ответ содержит только `{ pid, port }`; командная строка и возможные `/P` credentials не возвращаются.

```json
{}
```

Возвращает `{ clients: [{ pid, port }] }`; пустой массив означает, что подходящий TestClient не найден.

#### `1c-metadata-tree.agent.forms.launch`

Запустить локальный тонкий TestClient, дождаться его TCP-порта и подключить native-сессию. Укажите ровно один источник: `dbPath` каталога файловой базы с `1Cv8.1CD` или `infobaseId` файловой/серверной записи Infobase Manager. Для серверной записи используются сохранённые учётные данные. Необязательные параметры: `platformPath`, `port`, `waitTimeoutMs` (1000–120000 мс, по умолчанию 90000) и `background` (по умолчанию `true` для MCP). При временном отказе attach команда повторяет подключение в пределах `waitTimeoutMs`; при timeout сообщает, что в клиенте могло ожидаться подтверждение или вход.

```json
{ "dbPath": "C:/temp/test-base", "port": 1843, "waitTimeoutMs": 120000 }
```

Платформа выбирается без QuickPick: явный путь вызова, настройка расширения, предпочтения записи базы, затем уникальная самая новая подходящая версия. При неоднозначности запуск завершается ошибкой. Возвращаются PID, порт, host, driver и состояние подключения. Ошибка после старта включает PID, порт и статус очистки; если завершение процесса не подтверждено, результат имеет статус `inDoubt`.

#### `1c-metadata-tree.agent.forms.start`

Подключиться к уже запущенному TestClient по обязательному `port`. `driver: "native"` можно указать явно, а `host` по умолчанию равен `127.0.0.1`; `platformVersion` необязателен. Эта команда только подключается и не запускает процесс. Параметры `url`, `dbPath`, `platformPath` и `readyTimeoutMs` не поддерживаются и отклоняются.

```json
{ "driver": "native", "port": 1538 }
```

Возвращает `{ driver: "native", host, port, uiAccessHint }`.

#### `1c-metadata-tree.agent.forms.stop`

Закрыть TCP-соединение; сам TestClient остаётся работать.

#### `1c-metadata-tree.agent.forms.shot`

Скриншот окна активной native-сессии в PNG. Нужна активная сессия; захват доступен только для локального TestClient на Windows и выбирает процесс по порту сессии. `timeoutMs` задаёт таймаут захвата.

```json
{ "file": "C:/tmp/shot.png" }
```

Возвращает `{ file: "C:/tmp/shot.png" }` — абсолютный локальный путь к PNG. MCP не вкладывает
изображение в ответ; вызывающий агент должен прочитать этот файл или приложить его отдельно.

#### `1c-metadata-tree.agent.forms.status`

Статус native-соединения и host/port. Если сессия не запущена, возвращается `{ nativeConnected: false }`.

При активной сессии возвращается `{ driver: "native", nativeConnected, host, port }`.

#### `1c-metadata-tree.agent.forms.native`

Работать с активным окном уже подключённого native TestClient. Поддерживаются `overview`, `find`, `readField`, `writeField` (строковое значение), `act` (`click`/`activate`), `commandInterface`, `executeCommand`, `readTable`, `formContext`, `createSnapshot`, `compareSnapshot`, `listSnapshots`, `deleteSnapshot` и `uiLog` (`start`/`finish`/`pause`/`resume`/`cancel`). `commandInterface` читает команды активного окна; `executeCommand` выполняет команду по URL. `formContext` возвращает элементы формы, а `includeTables: true` добавляет чтение найденных таблиц. Таблицы читаются через поддерживаемые TestClient операции; на 8.3.27.1859 проверена корректно описанная таблица с двумя строками, обе строки прочитаны, полнота подтверждена и выделение восстановлено. Ошибки TestClient передаются как ошибки, а не как пустая таблица. Snapshots хранятся только в памяти текущего TS-сервера и сравнивают сериализованное состояние формы.

```json
{ "action": "overview", "maxDepth": 4 }
```

Чтение и изменение принимают `ref` из текущего результата `overview`, `find` или `formContext`, например `{ "action": "readField", "ref": { "id": "<ref>" } }`. `overview`, `find`, `commandInterface` и `formContext` обновляют набор ссылок; `executeCommand` очищает ссылки предыдущего окна. Снимки не инвалидируют текущие ссылки. Чтение таблицы временно меняет выделение строк и пытается восстановить его; ответ содержит `complete`, `truncated` и `selectionRestored`. Если полноту нельзя подтвердить, `complete` будет `false`, в том числе для пустого результата.

---

### SKD (4 команды)

Работа со схемами компоновки данных (DataCompositionSchema). Обёртка над PowerShell-скриптами внутри расширения. Требует pwsh (или Windows PowerShell).

#### `1c-metadata-tree.agent.skd.compile`

JSON-DSL → DataCompositionSchema.xml.

```json
{ "input": "C:/defs/my-skd.json", "output": "C:/conf/Reports/Мой/Templates/Schema.xml" }
```

Обязательно: `output` + (`input` файл либо inline `value`). Возвращает путь к результату и статистику.

#### `1c-metadata-tree.agent.skd.info`

Сводка структуры Template.xml (dataSets, fields, parameters). Режим задаётся через параметр `mode`.

```json
{ "input": "C:/conf/.../Template.xml" }
```

Возвращает: текстовые строки структуры.

#### `1c-metadata-tree.agent.skd.edit`

Точечное редактирование Template.xml. 26 операций (ValidateSet в skd-edit.ps1).

```json
{ "input": "C:/conf/.../Template.xml", "op": "AddField", "value": "Колонка" }
```

Возвращает: строки `[OK]` / `[WARN]` по результату каждой операции.

#### `1c-metadata-tree.agent.skd.validate`

Валидация схемы.

```json
{ "input": "C:/conf/.../Template.xml" }
```

Возвращает: `{ valid, issues? }`. При успехе stdout содержит `=== Validation OK ===`.

---

### XDTO-пакеты (7 команд)

Работа с XDTO-пакетами конфигурации из `XDTOPackages/<Имя>.xml` и `XDTOPackages/<Имя>/Ext/Package.bin`: чтение модели, экспорт/импорт XSD, создание нового пакета из XSD, сравнение и объединение пакетов. Внешний источник для импорта/сравнения/merge можно передать как `inputPath` или inline `source`; поддерживаются XSD и 1C XDTO package XML/BIN.

#### `1c-metadata-tree.agent.xdto.listPackages`

Список XDTO-пакетов конфигурации.

```json
{}
```

Возвращает: `{ packages: [{ name, metadataPath, schemaPath, targetNamespace? }] }`.

#### `1c-metadata-tree.agent.xdto.getPackage`

Прочитать текущий пакет по имени или пути к metadata XML. Если `Package.bin` отсутствует, возвращает минимальный XDTO skeleton с namespace из metadata XML в памяти; файл появится только при явном сохранении или импорте.

```json
{ "packageName": "EnterpriseData_1_20_2", "includeSource": true }
```

Альтернатива: `{ "metadataPath": "XDTOPackages/EnterpriseData_1_20_2.xml" }`.

Возвращает: `{ name, metadataPath, schemaPath, targetNamespace?, model, source? }`.

#### `1c-metadata-tree.agent.xdto.exportXsd`

Экспортировать текущий 1C XDTO package в XSD. Без `outputPath` возвращает XSD inline. Если `outputPath` указан, он должен вести к файлу `.xsd` внутри выбранной конфигурации; относительный путь разрешается от её корня.

```json
{ "packageName": "EnterpriseData_1_20_2", "outputPath": "exports/EnterpriseData_1_20_2.xsd" }
```

Возвращает: `{ schemaPath, outputPath?, xsd? }`.

#### `1c-metadata-tree.agent.xdto.importXsd`

Импортировать XSD в существующий XDTO-пакет и перезаписать его `Package.bin`.

```json
{ "packageName": "EnterpriseData_1_20_2", "inputPath": "C:/tmp/EnterpriseData_1_20_2.xsd" }
```

Inline-вариант: `{ "packageName": "Demo", "source": "<xs:schema .../>" }`.

Возвращает: `{ schemaPath, model }`.

#### `1c-metadata-tree.agent.xdto.createFromXsd`

Создать новый XDTO-пакет из XSD: metadata XML, `Ext/Package.bin` и запись в `Configuration.xml`.

```json
{ "packageName": "ExchangeDemo", "inputPath": "C:/tmp/ExchangeDemo.xsd" }
```

Возвращает: `{ name, metadataPath, schemaPath, targetNamespace?, model }`.

#### `1c-metadata-tree.agent.xdto.compare`

Сравнить текущий пакет конфигурации с внешним XSD/XML/BIN источником. Сравнение нормализует QName-префиксы и сопоставляет `enumeration` по значению, а не по позиции.

```json
{ "packageName": "EnterpriseData_1_20_2", "inputPath": "C:/tmp/EnterpriseData_1_20_2.xsd", "includeTree": true }
```

Возвращает: `{ stats: { total, different, mergeable }, schemaPath, sourcePath?, tree? }`.

#### `1c-metadata-tree.agent.xdto.merge`

Применить выбранные различия из внешнего источника в текущий `Package.bin`. `selectedIds` берутся из дерева `xdto.compare`.

```json
{
  "packageName": "EnterpriseData_1_20_2",
  "inputPath": "C:/tmp/EnterpriseData_1_20_2.xsd",
  "selectedIds": ["valueTypes:Code:facets:maxLength:0", "objectTypes:Order:properties:Number:type"]
}
```

Возвращает: `{ stats, schemaPath, model }`.

### Сравнение и объединение конфигураций (compare)

Движок сравнения и объединения Designer CF/CFE доступен через 6 команд `1c-metadata-tree.agent.compare.*`.
Одновременно хранится до 8 активных сессий (с LRU-вытеснением). Все изменения целевой конфигурации проходят исключительно через `ConfigurationCompareWorkspace.executeApprovedPreview` (при известном `targetConfigurationId` — сериализуются через `ConfigurationSession`).

#### `1c-metadata-tree.agent.compare.start` (`cdt_compare_start`, profile: `read`)

Запустить сессию сравнения между целью (`configurationId` или `targetPath`, взаимоисключающие) и источником (`sourcePath` или `sourceConfigurationId`, взаимоисключающие; один из них обязателен). Поддерживает `strategy` (`left | right | full`), `customPairs` и `background: true`.

```json
{
  "configurationId": "<id>",
  "sourcePath": "C:/configs/source",
  "strategy": "full",
  "customPairs": [{ "leftQualifiedName": "Catalog.Контрагенты", "rightQualifiedName": "Catalog.Клиенты" }],
  "background": false
}
```

Возвращает: `{ sessionId, mode, strategy, targetRootPath, sourceRootPath, stats, customPairs, bslModuleDiffCount, diagnostics }`.

#### `1c-metadata-tree.agent.compare.list` (`cdt_compare_list`, profile: `read`)

Фильтрация и пагинация различий активной сессии (`status`: `equal | changed | leftOnly | rightOnly`, `limit`: `1..200`, `offset`: `>= 0`). Длинные значения полей обрезаются до 500 символов.

```json
{
  "sessionId": "<sessionId>",
  "metadataType": "Catalog",
  "onlyDifferences": true,
  "mergeableOnly": true,
  "limit": 50,
  "offset": 0
}
```

Возвращает: `{ sessionId, totalMatched, returned, offset, limit, hasMore, stats, customPairs, items }`.

#### `1c-metadata-tree.agent.compare.pair` (`cdt_compare_pair`, profile: `read`)

Управление ручными парами объектов `CF↔CF` (`action`: `list | candidates | add | remove`). Для `add` и `remove` обязательны `leftQualifiedName` и `rightQualifiedName`. Поддерживает `background: true`.

```json
{
  "sessionId": "<sessionId>",
  "action": "add",
  "leftQualifiedName": "InformationRegister.РегА",
  "rightQualifiedName": "InformationRegister.РегБ"
}
```

Возвращает: `{ sessionId, action, customPairs, candidates?, stats?, diagnostics? }`.

#### `1c-metadata-tree.agent.compare.preview` (`cdt_compare_preview`, profile: `read`)

Построить dry-run preview изменений по непустому списку канонических `nodeIds`.

```json
{
  "sessionId": "<sessionId>",
  "nodeIds": ["<nodeId-1>", "<nodeId-2>"]
}
```

Возвращает: `{ sessionId, previewId, summary, operationCount, destructiveCount, items, diagnostics }`.

#### `1c-metadata-tree.agent.compare.execute` (`cdt_compare_execute`, profile: `write`)

Одобрить и выполнить ранее построенный `previewId` с повторными CAS-проверками и созданием backup. При `destructiveCount > 0` и отсутствии `destructiveConfirmed: true` операция отклоняется с кодом `DESTRUCTIVE_CONFIRMATION_REQUIRED`.

```json
{
  "sessionId": "<sessionId>",
  "previewId": "<previewId>",
  "destructiveConfirmed": false,
  "refresh": false
}
```

Возвращает: `{ sessionId, previewId, appliedCount, skippedCount, failedCount, backupPaths, locked, refreshed, stats, diagnostics }`. По умолчанию полный пересчёт сравнения после выполнения не запускается; передайте `"refresh": true`, если нужно пересравнить всю конфигурацию сразу.

#### `1c-metadata-tree.agent.compare.close` (`cdt_compare_close`, profile: `write_idempotent`)

Идемпотентно закрыть и освободить сессию сравнения.

```json
{ "sessionId": "<sessionId>" }
```

Возвращает: `{ sessionId, closed }`.

---

## Типичные сценарии

### Сценарий A: CRUD метаданных

```
1. listObjects({ type: 'Catalog' })              → узнать что есть
2. createObject({ type: 'Catalog', name: 'Товары' })  → создать справочник
3. addAttribute({ path: 'Catalog.Товары', name: 'Артикул' })
4. setProperties({ path: 'Catalog.Товары.Attribute.Артикул', properties: { Type: 'cfg:CatalogRef.Номенклатура' } })
5a. deploy({})                                     → раскатать всю конфигурацию
5b. deploySelectedObjects({ files: ['Catalogs/Товары.xml', ...] })  → или только изменённые файлы
5c. deployChangedFiles({})                          → или автодетект из git
6. getYaml({ path: 'Catalog.Товары' })            → проверить результат
```

### Сценарий B: отладка (thin client)

```
1. debug.start({ rootProject: '...', infobase: 'File=...', platformPath: '...' })
2. debug.setBreakpoint({ file: '...ObjectModule.bsl', line: 5 })
3. debug.waitForStop({ sessionId: '...' })         → дождаться breakpoint
4. debug.getScopes({ sessionId: '...', frameId: 1 })
5. debug.getVariables({ sessionId: '...', varRef: 1 })  → прочитать переменные
6. debug.evaluate({ sessionId: '...', frameId: 1, expression: 'МояПеременная' })
7. debug.continue({ sessionId: '...', threadId: 1 })
8. debug.stop({ sessionId: '...' })
```

### Сценарий C: отладка веб-клиента 1С

Отладчик остаётся в Agent API. Веб-клиент открывается вручную по URL, который возвращает `debug.start`.

```
1. resolveBinding({ configPath: 'empty_conf' })
   → { infobase: { filePath: 'C:/Users/.../InfoBase11' } }
2. debug.start({ rootProject: '...', infobase: 'File=...', platformPath: '...', debuggeeType: 'webServer', databasePath: 'C:/Users/.../InfoBase11' })
   → { sessionId, webServerUrl: 'http://localhost:52570' }
3. debug.setBreakpoint({ file: '...ObjectModule.bsl', line: 4 })
4. Открой webServerUrl в браузере и вызови действие, которое проходит через breakpoint
5. debug.waitForStop({ sessionId, timeoutMs: 30000 })
   → { reason: 'breakpoint', threadId: 1, frameId: 1, file: '...', line: 4 }
6. debug.evaluate({ sessionId, frameId: 1, expression: 'Отказ' })
7. debug.continue({ sessionId, threadId: 1 })
8. debug.stop({ sessionId })
```

**Особенности webServer режима:**
- `verified: false` при setBreakpoint — нормально, BP сработает после подключения браузера
- `getVariables` (панель Locals) — пусто; используйте `evaluate` для конкретных переменных
- ibsrv создаёт новые target'ы динамически при серверных операциях — расширение обнаруживает и подключает их автоматически
- `waitForStop` нужно вызвать перед действием в браузере или одновременно с ним, чтобы не пропустить событие остановки

### Сценарий D: XDTO export/compare/merge

```
1. xdto.listPackages({})
   → найти имя пакета и путь к Package.bin
2. xdto.exportXsd({ packageName: 'EnterpriseData_1_20_2', outputPath: 'exports/EnterpriseData_1_20_2.xsd' })
   → выгрузить текущий пакет в XSD
3. xdto.compare({ packageName: 'EnterpriseData_1_20_2', inputPath: 'C:/tmp/vendor.xsd', includeTree: true })
   → получить дерево различий до типов, свойств, атрибутов и facets
4. xdto.merge({ packageName: 'EnterpriseData_1_20_2', inputPath: 'C:/tmp/vendor.xsd', selectedIds: [...] })
   → применить выбранные различия в Package.bin
5. xdto.getPackage({ packageName: 'EnterpriseData_1_20_2' })
   → проверить итоговую модель
```

Для нового пакета используйте `xdto.createFromXsd({ packageName, inputPath })`; для полной замены существующего — `xdto.importXsd({ packageName, inputPath })`.

### Сценарий E: Сравнение и объединение конфигураций (CF↔CF / произвольная пара)

```
1. compare.start({ configurationId: '<id>', sourcePath: 'C:/configs/source' })
   → { sessionId, stats, bslModuleDiffCount, diagnostics }
2. compare.pair({ sessionId, action: 'add', leftQualifiedName: 'InformationRegister.РегА', rightQualifiedName: 'InformationRegister.РегБ' })
   → (опционально) вручную сопоставить два разных объекта одного типа CF↔CF
3. compare.list({ sessionId, onlyDifferences: true, mergeableOnly: true, limit: 50 })
   → выбрать канонические nodeIds нужных различий
4. compare.preview({ sessionId, nodeIds: ['<nodeId-1>'] })
   → получить previewId, summary, operationCount и destructiveCount
5. compare.execute({ sessionId, previewId, destructiveConfirmed: false })
   → применить изменения (при destructiveCount > 0 требуется destructiveConfirmed: true)
6. compare.close({ sessionId })
   → освободить сессию
```

---

## Ограничения

- Формы конфигуратора через Agent API не создаются/редактируются (используйте UI). Формы enterprise — через agent.forms.*
- Для InformationRegister и AccumulationRegister при `createObject` создаются дефолтные Измерение+Ресурс (шаблонный fallback)
- Тип реквизита при `addAttribute` задаётся дефолтный (строка 50); для изменения используйте `setProperties` с `Type: "cfg:DocumentRef.Больше"` или `Type: "xs:boolean"` и т.д.
- XDTO merge применяет только выбранные `selectedIds`; левосторонние узлы не удаляются автоматически.
- HTTP bridge принимает тело запроса до 16 МБ. Для больших XSD/XDTO передавайте `inputPath`, а не inline `source`.
