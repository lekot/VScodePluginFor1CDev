# Nested Form BSL у own-parent CFE↔CFE

## Цель и границы

Открыть полный paired BSL-анализ nested Forms у own-parent объектов CFE↔CFE для Catalog, Document и DataProcessor. Для остальных сочетаний метаданных и режимов сохраняются текущие маршруты: mixed, adopted, borrowed, BaseForm и unpaired Forms не расширяются этим изменением.

Под «полным» понимаются обычные routine candidates существующего BSL composer, включая сравнение парного Form Module, логические изменения, source-only процедуры и обработчики событий при выполнении текущих доказательств. Child Form остаётся paired только при совпадении строгих identity условий; при неполной или неоднозначной capture сравнение закрывается.

## Решение и поток данных

Выбран прагматичный вариант: разделить строгий capture own Form от проверки adopted ownership. Общий owner-context строится один раз на каждую пару root/owner/projection, включая source, target, base и other-base. Он содержит captured bytes и witness родительского descriptor, parsed map зарегистрированных Forms и map sidecar-файлов по нормализованному пути с multiplicity. Для каждой Form вызывается строгий capture из уже готового контекста. Adopted маршрут использует тот же capture, сохраняя свои текущие base и UUID proof. Новый собственный маршрут получает отдельный discriminated recipe и authorization gate; после него Form Module направляется в существующий BSL composer.

Варианты:

| Вариант | Оценка |
| --- | --- |
| Повторять capture для нового маршрута | Минимум изменений, но proof может расходиться, а чтение родителя и sidecars растёт как O(forms × files). |
| Общая полная модель всех nested объектов | Устраняет дублирование широко, но расширяет типы и маршруты за пределы задачи. |
| Shared strict own-form capture, отдельный own-parent proof/gate, существующий BSL composer — выбран | Снижает повторное чтение без переиспределения adopted proof и ограничивает новый маршрут own-parent Forms. |

SemanticProjection остаётся orchestration-точкой и не получает новый внутренний поток логики; модуль уже около 1000 строк. Новый own-parent host готовит proof/capture и передаёт разрешённый paired module в BSL projection/composer.

## Контракты

### Фаза A — общий capture без открытия маршрутов

- `captureOwnFormOwner(root, owner) -> { ok: true, context } | { ok: false, reason }` строит контекст один раз на root/owner/projection и возвращает discriminated result, а не бросает ошибку из-за недопустимого capture. Контекст хранит parent bytes+witness, parsed map зарегистрированных Form descriptors и normalized sidecar-path map с multiplicity.
- `captureOwnFormFromOwner(context, name) -> OwnFormCaptureResult` возвращает строгие descriptor/body captures. Проверки own identity, version, namespace, BaseForm и соответствия точным indexed hashes сохраняют текущую строгость.
- Adopted caller заранее строит и переиспользует contexts source/target/base/other-base вне цикла Forms, включая повторно читаемый captureBaseAbsence путь. Доказательство отсутствующего физического Form descriptor остаётся per-name. Сохраняются текущие new-form UUID proofs, matching behavior и capture errors. Изменение parser semantics или допуск новых форматов требует отдельного воспроизводящего Red-теста.

### Фаза B — own-parent authorization и BSL routing

- Использовать отдельный discriminated own-parent recipe/gate. Родительская пара допустима только при CFE↔CFE, metadata type из whitelist Catalog/Document/DataProcessor, own на обеих сторонах, точном metadata type и qualified name, одинаковом ненулевом parent UUID, row action full-copy и отсутствии row-level reason; row должен ссылаться на точные target/incoming объекты этой пары.
- Child Form допустим только при строгом совпадении name, UUID и metadata type, точной единственной регистрации и canonical descriptor/body/module путях. Неполный или неоднозначный capture блокирует маршрут.
- Разрешённый child получает configuration, parent descriptor, child descriptor, Form body и Form Module witnesses и направляется в существующий BSL composer. Для неизменённого UUID child не добавляется global UUID proof.
- Существующие контракты adopted/borrowed/base/unpaired остаются неизменными. Для нового маршрута использовать собственный recipe discriminator, не переиспользовать adopted authorization как разрешение own-parent пары.

## Контракты и поток данных фазы B

### Допуск родителя

`prepareExtensionOwnParentForms({ row, targetRoot, incomingRoot })` возвращает подготовленные совпавшие Forms и их recipes. Подготовка разрешена только для CFE↔CFE, когда обе стороны own, тип входит в Catalog, Document или DataProcessor, тип и qualified name совпадают, UUID родителя одинаков и ненулевой. Требуются `row.action === 'full-copy'`, отсутствие `row.reason` и точные ссылки `row.target` и `row.incoming` на проверяемые owner. Проверяется согласованность типа и имени identity с объектами и строкой. Значение `row.mergeable` и разрешение на изменение не ограничивают подготовку равной пары. Выбор изменений остаётся под действующими проверками разрешений и кандидатов.

### Capture и recipe

Для каждой стороны используется `captureOwnFormOwner`, затем `captureOwnFormFromOwner`. Контекст живёт в пределах подготовки. Совпадение child требует exact name, type Form, одинаковый ненулевой UUID и единственную регистрацию на обеих сторонах. Descriptor и body должны иметь canonical пути, точные indexed hashes и пройти действующие проверки namespace, version, identity и отсутствия BaseForm. Для Form Module требуются единственный canonical путь и captured bytes с совпадающим hash на обеих сторонах. Неполная или неоднозначная пара не получает нового маршрута.

`CapturedOwnParentFormSelection` имеет discriminator `kind: 'own-parent-form'`, `rowId`, ссылки `targetOwner` и `sourceOwner`, обе child identities, пути и hashes тел, а также `requiredWitnesses`. Witnesses содержат Configuration.xml обеих сторон, parent descriptors, child descriptors и Form bodies. Для BSL composer добавляются witnesses обоих Form Module. Global UUID snapshot для неизменённого child UUID не создаётся.

Результат подготовки содержит `matchedForms: readonly CapturedOwnParentFormMatch[]`. Каждый match содержит `recipe: CapturedOwnParentFormSelection`, `targetXml: Buffer` и `sourceXml: Buffer`. Recipe хранит `targetIdentity` и `sourceIdentity` типа `CapturedOwnFormIdentity`, `targetRelativePath`, `sourceRelativePath`, `targetHash` и `sourceHash` тел. При отсутствии допустимых пар список пуст. Ошибка одного child не исключает соседние подтверждённые пары.

Recipe сохраняет ссылки на indexed child descriptor и module files. Materializer повторно проверяет canonical пути и обязательные file witnesses обеих конфигураций, родителей, child descriptors, тел и модулей с точными hashes. Подмена пути, отсутствие witness или неверный kind блокируют выбор. Проверка использует сохранённые ссылки без обхода sidecars.

### Проекция и исполнение

Подготовленные пары поступают в `appendExtensionFormProjectionNodes`. Его capture получает отдельное необязательное поле `pairedOwnParentForm`. `projectExtensionFormEventHandlers` принимает recipe и проверяет отдельный complete gate с точными row, owner, identity, путями, hashes и canonical module. После допуска используется существующий BSL composer, включая равные Form XML и равные модули. Candidate witnesses содержат обязательные witnesses recipe и физических модулей. Gate adopted и CommonForm сохраняют прежние условия.

`ExtensionSemanticSelection` получает необязательное `ownParentForm`. Поле передаётся через `compareArtifact` и `projectAdapterNode` вместе с dependency witnesses. Materializer проверяет точное соответствие recipe строке, owner, путям, hashes и обязательным witnesses, когда поле присутствует. Обычная XML selection сохраняет действующий маршрут. Из общего paired sidecar loop исключаются только пути успешно подготовленных пар, чтобы не дублировать XML и BSL. Остальные пути сохраняют прежнее поведение.

## План реализации

### Коммит A — Extract strict own Form owner capture

- `src/compareMerge/extensions/extensionOwnFormCapture.ts` — добавить owner-context и строгий capture одной Form с перечисленными полями и проверками.
- `src/compareMerge/extensions/extensionAdoptedOwnFormHost.ts` — строить и передавать context вне Form loop, сохранив действующие adopted matching и base/UUID proof.
- `test/suite/compareMerge/extensionAdoptedSemanticHost.test.ts` — сначала добавить Red на повторные чтения parent descriptor и повторный обход sidecars для нескольких Forms. Для parent descriptor использовать read spy конкретного файла, для sidecars считать проходы через fixture getters/iterators; это отдельные счётчики затрат, без timing assertions. Затем подтвердить их сокращение без изменения adopted результатов.

### Коммит B — Authorize own-parent CFE Forms and route BSL

- `src/compareMerge/extensions/extensionOwnParentFormBslHost.ts` — добавить проверку родителя, подготовку строгих child pairs и проверку recipe. Контракты `prepareExtensionOwnParentForms({ row, targetRoot, incomingRoot })` и `CapturedOwnParentFormSelection` задаются выше. Ошибки capture закрывают только затронутую пару.
- `src/compareMerge/extensions/extensionAdoptedFormProjection.ts` и `extensionLinkedDesignerBsl.ts` — передать `pairedOwnParentForm` в обработчики событий и проверить отдельный complete gate. Использовать текущий composer, его проверки кандидатов и witnesses модулей. Сохранить отдельные adopted и CommonForm gates.
- `src/compareMerge/extensions/extensionTransfer.ts` и `extensionMaterializer.ts` — передать `ownParentForm?: CapturedOwnParentFormSelection` в selection и проверять recipe при materialization. Сохранить действующие XML и adopted маршруты.
- `src/compareMerge/extensions/extensionSemanticProjection.ts` — вызвать подготовку и общий Form projection helper, передать recipe через `compareArtifact` и `projectAdapterNode`. Исключить только подготовленные пути из общей обработки paired sidecars. Вынести существующую оркестрацию paired sidecars в отдельный модуль с сохранением callbacks и результатов, чтобы соблюсти лимит архитектурной проверки без уплотнения строк.
- `test/suite/compareMerge/extensionCompare.test.ts` — сначала добавить воспроизводящие Red на публичном own-parent fixture из `writeNestedOwnFormFixture` с CFE с обеих сторон, одинаковым parent UUID и без CF баз. Проверить равную пару и глубокое BSL сравнение, совместный выбор XML, logical, source-only и handler с одной записью XML и одной записью модуля, сохранение BOM/EOL target и неизменность source. Проверить own-only snapshot creator count 0.
- В том же тестовом файле проверить отрицательные случаи для ownership, parent UUID, child identity, повторной регистрации, путей, descriptor, BaseForm и unpaired. Проверить изоляцию C&V и malformed процедур. Проверить drift Configuration.xml, parent descriptor, child descriptor, body и module на обеих сторонах до preview и после approval. Временные каталоги удалять в finally, включая ошибки setup.
- После Red реализовать контракты и прогнать целевые Mocha suites, compile, lint и архитектурные проверки. Полные suites, smoke и matrix локально не запускать.

## Приёмка

- Фаза A показывает один parent capture и один sidecar indexing pass на root/owner/projection при нескольких Forms. Существующие adopted new/matched Form cases, base absence и alternate-base cases, UUID collisions и cleanup продолжают проходить.
- Фаза B открывает только own-parent CFE↔CFE пары заданных типов. Равная пара глубоко сравнивается; безопасный BSL выбор исполняется через существующий composer; составные выборы дают одну запись Form Module, сохраняя target BOM/EOL и source bytes.
- Каждый коммит проходит compile, lint, architecture guards и только затронутые Mocha suites. Полный suite/smoke/matrix локально не запускаются; native validation не заявляется.

## Приёмка фазы A

Runtime Red на трёх matched Forms показал по 3 чтения parent descriptor для target, source, base и other-base. Обходы sidecars составили 6 для target и source, а для баз индекса не было. После выделения контекста каждый из четырёх owner захватывается и индексируется один раз.

Контекст создаётся при первом обращении в пределах подготовки. Одинаковые root и owner в разных ролях используют один capture, следующая подготовка захватывает их заново. Строки путей нормализуются по прежним правилам, повторные пути сохраняют multiplicity и блокируют неоднозначный descriptor или body. При отсутствии Forms физические чтения не выполняются. Проверка отсутствия физического nested descriptor в базе остаётся отдельной для каждого имени.

На момент приёмки фазы A фаза B оставалась нереализованной. Нативная проверка 1С, полный suite, smoke и matrix локально не запускались.

Quality Gate фазы A прошёл production compile, строгий lint, архитектурные проверки и проверку diff затронутых файлов. Проверка типов тестового проекта прошла. Целевые host и UUID ownership suites дали 46 passing, выборка own Form из extensionCompare дала 15 passing с тайм-аутом 30 секунд. Независимый прогон дал 58 passing. Ревью кода замечаний не выявило.

UI, нативная проверка 1С и UH не проверялись.

## Приёмка фазы B

Runtime Red на равной и составной own-parent паре дал 2 ошибки с уровнем анализа partial вместо complete. После реализации обе проверки прошли. Целевой публичный набор дал 6 успешных тестов с тайм-аутом 120 секунд для матрицы drift. Проверены Catalog, Document и DataProcessor, нулевое число вызовов UUID snapshot creator, 9 отрицательных сценариев, 20 сочетаний drift до preview и после approval. Проверены изоляция C&V и malformed процедур и выбор здорового соседнего Form Module.

Составной выбор создаёт одну запись Form.xml и одну запись Module.bsl, сохраняет BOM и CRLF target и исходные bytes source. Проверка типов тестового проекта, LOC guard и scoped diff check прошли. Полные suites, smoke и matrix локально не запускались. UI, нативная проверка 1С и UH не проверялись.

Повторная проверка matcher началась с Runtime Red. Он принял 21 поддельный вариант, включая неканонический путь и отсутствующие или неверные по kind witnesses каждой стороны. После исправления проверка отклонила все варианты. Recipe хранит ссылки на indexed child descriptor и module files. Проверяются canonical пути, kind file и точные hashes Configuration.xml, parent descriptor, child descriptor, Form.xml и Module.bsl обеих сторон.

Повторный Quality Gate прошёл production compile, строгий lint и архитектурные проверки. Финальное ревью кода замечаний не выявило. Проверка типов тестового проекта прошла, host suite дал 10 успешных тестов, публичная выборка own-parent и прежних nested Forms дала 16. Расширенный целевой прогон завершился с кодом 0 и результатом 199 passing за 4 минуты. Он включал extensionCompare, linkedDesignerPackages, extensionAdoptedSemanticHost, extensionAdoptedUuidOwnership и extensionAdoptedFormVisibility.

## Фаза C — расширение профиля own-parent

### Основание и границы

Таблица типов подтверждена в `C:/reps/cc-1c-skills/.claude/skills/form-add/SKILL.md`, строки 53–65. Пути Form.xml, Module.bsl и регистрация подтверждены в `scripts/form-add.ps1`, строки 265–374, 556–558, 607–641 и 713–763 в том же каталоге skill. Для имён каталогов используется существующий реестр `src/constants/metadataTypeDescriptors.ts`.

| Тип | Каталог |
| --- | --- |
| Catalog | Catalogs |
| Document | Documents |
| DataProcessor | DataProcessors |
| Report | Reports |
| InformationRegister | InformationRegisters |
| ChartOfAccounts | ChartsOfAccounts |
| ChartOfCharacteristicTypes | ChartsOfCharacteristicTypes |
| ChartOfCalculationTypes | ChartsOfCalculationTypes |
| ExchangePlan | ExchangePlans |
| BusinessProcess | BusinessProcesses |
| Task | Tasks |
| AccumulationRegister | AccumulationRegisters |
| AccountingRegister | AccountingRegisters |
| CalculationRegister | CalculationRegisters |
| DocumentJournal | DocumentJournals |
| FilterCriterion | FilterCriteria |
| Enum | Enums |
| SettingsStorage | SettingsStorages |

Профиль использует явный список этих 18 типов. Constant не имеет собственных Forms. Внешние обработки и отчёты не входят в реестр корневых объектов конфигурации. Неизвестные и остальные типы сохраняют прежнее поведение. Расширяется только проверка типа родителя. Условия CFE↔CFE, own, идентичности родителя и child, canonical paths, file witnesses и маршрутизация через существующий composer остаются прежними. Маршруты adopted, borrowed, mixed, BaseForm и unpaired не расширяются.

### План изменения

- `test/suite/compareMerge/extensionCompare.test.ts` — обобщить `writeNestedOwnFormFixture` с помощью реестра типов и его `designerFolder`, учитывая `FilterCriterion` и `FilterCriteria`. Сохранить прежние значения по умолчанию для adopted fixtures. Добавить публичную параметризованную проверку всех 18 типов с полным сравнением и выбором процедуры через preview, approval и execute. Проверить сохранение target BOM/EOL, неизменность source и нулевое число вызовов UUID snapshot creator. Отдельно проверить Constant и неизвестный тип, сохранив прежний маршрут.
- Перед изменением production подтвердить Runtime Red для 15 новых типов. Ошибки отсутствующей поддержки реестра зафиксировать отдельно.
- `src/compareMerge/extensions/extensionOwnParentFormBslHost.ts` — заменить список типов явным списком 18 типов. Остальные проверки и контракты сохранить.
- Выполнить целевую проверку типов и Mocha с тайм-аутом 120 секунд для параметризованной проверки. Затем выполнить compile, lint и архитектурные проверки. Полные suites, smoke и matrix локально не запускать.

## Приёмка фазы C

Runtime Red показал partial для 15 новых типов. Catalog, Document и DataProcessor уже проходили проверку. Constant и неизвестный тип сохранили прежний маршрут.

После расширения явного списка все 18 типов прошли публичное сравнение, preview, approval и execute выбранной процедуры. Проверены сохранение BOM и CRLF target, сохранность target-only процедуры, неизменность source и отсутствие вызовов UUID snapshot creator. Для FilterCriterion использован каталог FilterCriteria из реестра.

Проверка типов тестового проекта прошла. Целевая публичная выборка дала 8 успешных тестов, включая проверки фазы B. Host, UUID ownership и видимость adopted Forms дали 49 успешных тестов. Выборка прежних nested Form BSL дала 11 успешных тестов. Полные suites, smoke и matrix локально не запускались. Нативная проверка 1С, UI и UH не проводились.

Независимый Quality Gate фазы C прошёл production compile, строгий lint и архитектурные проверки. Scoped diff check прошёл, ранее отслеживаемые игнорируемые файлы отсутствовали. Ревью кода замечаний не выявило. Независимые целевые прогоны дали 18 тестов Form и 49 тестов host, UUID ownership и visibility, всего 67 passing.

Историческая проверка предыдущего коммита B `a8288123d4624fcc81da477fe48aa4a9acbd7c87` показала успешные CI, CodeQL и Sonar. API Quality Gate вернул OK, число нерешённых замечаний составило 0. Результат удалённых проверок нового коммита C пока не зафиксирован.
