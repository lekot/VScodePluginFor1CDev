# Матрица паритета прав ролей и семантической проверки RLS (`v2.20-8.3.27`)

- **Версия матрицы:** `2.20-8.3.27`
- **Источник правил:** `1C:Enterprise 8.3.27 Designer XML (http://v8.1c.ru/8.2/roles v2.20) & EDT Rights.rights`
- **Код:** [rightsParityMatrix.ts](../../src/rolesEditor/rightsParityMatrix.ts), [rlsSemanticValidator.ts](../../src/rolesEditor/rlsSemanticValidator.ts), [rightsValidator.ts](../../src/rolesEditor/rightsValidator.ts), [agentRoleRights.ts](../../src/agent/agentRoleRights.ts)
- **Связанная задача:** Issue #28

## Уровни объектов и покрытие проекций

| Уровень | Тип / класс | RLS-права | UI-проекция | Agent/MCP-проекция | Форматы | Статус проверки |
|---|---|---|---|---|---|---|
| `configuration` | `Configuration` (корень) | — | `preserved-readonly` | `full` | Designer, EDT | `validated` |
| `root` | `Catalog`, `Document`, `InformationRegister`, `AccumulationRegister`, `AccountingRegister`, `CalculationRegister`, `ChartOfAccounts`, `ChartOfCharacteristicTypes`, `ChartOfCalculationTypes`, `ExchangePlan`, `BusinessProcess`, `Task`, `DocumentJournal`, `Sequence` | `Read`, `Insert`, `Update`, `Delete` (пересечение с `allowedRights` типа) | `full` (не-грид права `preserved-readonly`) | `full` | Designer, EDT | `validated` |
| `root` | `Constant`, `DataProcessor`, `Report`, `CommonForm`, `CommonCommand`, `Subsystem`, `FilterCriterion`, `CommonAttribute`, `WebService`, `HTTPService`, `IntegrationService`, `ExternalDataSource`, `SessionParameter` | — | `full` / `preserved-readonly` | `full` | Designer, EDT | `validated` |
| `child` | `Attribute`, `StandardAttribute`, `Dimension`, `Resource`, `TabularSection`, `TabularSection.Attribute`, `AddressingAttribute`, `AccountingFlag`, `ExtDimensionAccountingFlag`, `Recalculation` | — (`View`, `Edit`) | `full` | `preserved-readonly` | Designer, EDT | `validated` |
| `child` | `Command` | — (`View`) | `preserved-readonly` | `full` | Designer, EDT | `validated` |
| `child` | `ExternalDataSource.Table`, `ExternalDataSource.Table.Field`, `ExternalDataSource.Cube` | — | `preserved-readonly` | `preserved-readonly` | Designer, EDT | `preserved-unvalidated` |

Полная матрица по каждому праву генерируется автоматически из `ROLE_RIGHTS_REGISTRY` и сверяется тестом `verifyRegistryAgainstParityMatrix()` в [rightsParityAndRls.test.ts](../../test/suite/rightsParityAndRls.test.ts).

## Что проверяет `rlsSemanticValidator.ts`

1. **XML-структура** `<restrictionTemplate>` (отклоняются битый XML и посторонние элементы вне `<restrictionTemplate>`).
2. **Объявление шаблонов**: непустые `<name>` и `<condition>`, валидный идентификатор 1С, отсутствие дублей имён и параметров. Для шаблонов с явным списком `(P1, P2)` проверяется арность вызовов `#Шаблон(...)`; шаблоны без скобок (например, `ПоЗначениямРасширенный` в УХ) допускают переменное число аргументов.
3. **Синтаксис условий RLS** вне `//`-комментариев и строковых литералов `"..."`:
   - баланс скобок `(` / `)` и незакрытые строки;
   - баланс директив препроцессора `#Если`/`#If`, `#Тогда`/`#Then`, `#ИначеЕсли`/`#ElsIf`, `#Иначе`/`#Else`, `#КонецЕсли`/`#EndIf`.
4. **Применимость прав и RLS**:
   - известное право вне `allowedRights` уровня → **ошибка** `INAPPLICABLE_RIGHT`;
   - неизвестное / будущее право платформы → **предупреждение** `UNKNOWN_RIGHT_PRESERVED` (сохраняется без потерь!);
   - `<restrictionByCondition>` на праве или типе вне `rlsRights` → **ошибка** `RLS_NOT_SUPPORTED_ON_RIGHT`;
   - пустое `<condition>` → **ошибка** `EMPTY_RLS_CONDITION`.
5. **Ссылки**:
   - вызов `#Шаблон(...)` (кроме встроенных `#Параметр`, `#ТекущаяТаблица`, `#ТекущееПравоДоступа`, `#ТекущаяРоль` и директив препроцессора) без объявления в роли → **ошибка** `UNDEFINED_RLS_TEMPLATE`;
   - несовпадение числа аргументов → **ошибка** `RLS_TEMPLATE_ARITY_MISMATCH`;
   - `&Параметр` вне `SessionParameters` / `FunctionalOptions` / локальных параметров шаблона → **ошибка** `UNRESOLVED_RLS_PARAMETER` (при наличии обнаруженных параметров в конфигурации; иначе предупреждение).

Через `cdt_object_model_get({ path: 'Role.<Имя>' })` возвращаются версия матрицы, содержимое `Rights.xml` и все диагностики (каталог MCP остался ровно **90** канонических / **115** всего).

## Неподдержанное и вне scope

- **Неизвестные / будущие права платформы**: `preserved-lossless` (`UNKNOWN_RIGHT_PRESERVED`, не выдаются за валидированные).
- **Вложенные права `ExternalDataSource` (`Table` / `Field` / `Cube`)**: `preserved-lossless` (`UNVALIDATED_OBJECT_PRESERVED`).
- **Профили безопасности EDT**: вне scope Issue #28.
- **Динамическое вычисление макровыражений `#Параметр` в рантайме**: вне scope офлайн-проверки.

## Эмпирическая проверка в 1С `8.3.27.1859` (positive + negative)

Прогон выполнен на копиях `FormatSamples/empty_conf` с `SessionParameter.ТекущийПользователь`, `Catalog.Товары` (реквизит `Ответственный`) и `Role.Оператор` (`/LoadConfigFromFiles` + `/UpdateDBCfg` + `/CheckConfig -ConfigLogIntegrity -ExtendedModulesCheck` + `/DumpConfigToFiles`):

| Сценарий | Валидатор CDT 41 | Поведение 1С `8.3.27.1859` |
|---|---|---|
| `pos`: валидные права + `<restrictionTemplate>` `ПоОтветственному(Поле)` + `<restrictionByCondition>` `#ПоОтветственному("Ответственный")` + round-trip `planSetRoleRights` (`Update`) | `errors=0`, `rls_preserved=true` | `LOAD exit=0`, `CHECK exit=0`, `Ошибок не обнаружено` |
| `neg1`: неприменимое право `Posting` на `Catalog.Товары` | **Отклонено** (`INAPPLICABLE_RIGHT`), файл не изменён | `LOAD exit=0`, `UpdateDBCfg exit=0`, но **`DumpConfigToFiles` молча выбросил весь `<object>`** (пустой `<Rights/>`) |
| `neg2`: вызов необъявленного шаблона `#НетТакогоШаблона()` | **Отклонено** (`UNDEFINED_RLS_TEMPLATE`), файл не изменён | `LOAD exit=0`, `CHECK exit=0`, `Ошибок не обнаружено` — **ошибка откладывается до рантайма** |
| `neg3`: незакрытый `#Если` в `<restrictionTemplate>` | **Отклонено** (`UNBALANCED_PREPROCESSOR`), файл не изменён | `LOAD exit=0`, `CHECK exit=0`, `Ошибок не обнаружено` — **ошибка откладывается до рантайма** |

> Вывод: пакетный `LoadConfigFromFiles` / `CheckConfig` в 1С `8.3.27.1859` **не** блокирует ни неприменимые права (молча удаляя узел при загрузке), ни синтаксические/ссылочные ошибки RLS (откладывая сбой до исполнения запроса в 1С:Предприятие). Статическая проверка в `rlsSemanticValidator.ts` закрывает этот пробел до записи на диск.
