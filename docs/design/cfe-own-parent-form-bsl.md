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

## План реализации

### Коммит A — Extract strict own Form owner capture

- `src/compareMerge/extensions/extensionOwnFormCapture.ts` — добавить owner-context и строгий capture одной Form с перечисленными полями и проверками.
- `src/compareMerge/extensions/extensionAdoptedOwnFormHost.ts` — строить и передавать context вне Form loop, сохранив действующие adopted matching и base/UUID proof.
- `test/suite/compareMerge/extensionAdoptedSemanticHost.test.ts` — сначала добавить Red на повторные чтения parent descriptor и повторный обход sidecars для нескольких Forms. Для parent descriptor использовать read spy конкретного файла, для sidecars считать проходы через fixture getters/iterators; это отдельные счётчики затрат, без timing assertions. Затем подтвердить их сокращение без изменения adopted результатов.

### Коммит B — Authorize own-parent CFE Forms and route BSL

- `src/compareMerge/extensions/extensionOwnParentFormBslHost.ts` — добавить отдельные proof, strict child matching, witness set и передачу допустимого module в существующий BSL composer.
- `src/compareMerge/extensions/extensionSemanticProjection.ts` — добавить вызов orchestration helper без роста hotspot-логики.
- `test/suite/compareMerge/extensionCompare.test.ts` — проверить equal/deep paired Forms; композицию XML, logical, source-only и handler selections в одну запись с сохранением BOM/EOL и неизменностью source; отрицательную матрицу по типу/ownership/name/UUID/registration/path/BaseForm/unpaired и drift до preview и после approval. Own-only CFE compare должен сохранить creator count 0.

## Приёмка

- Фаза A показывает один parent capture и один sidecar indexing pass на root/owner/projection при нескольких Forms. Существующие adopted new/matched Form cases, base absence и alternate-base cases, UUID collisions и cleanup продолжают проходить.
- Фаза B открывает только own-parent CFE↔CFE пары заданных типов. Равная пара глубоко сравнивается; безопасный BSL выбор исполняется через существующий composer; составные выборы дают одну запись Form Module, сохраняя target BOM/EOL и source bytes.
- Каждый коммит проходит compile, lint, architecture guards и только затронутые Mocha suites. Полный suite/smoke/matrix локально не запускаются; native validation не заявляется.

## Приёмка фазы A

Runtime Red на трёх matched Forms показал по 3 чтения parent descriptor для target, source, base и other-base. Обходы sidecars составили 6 для target и source, а для баз индекса не было. После выделения контекста каждый из четырёх owner захватывается и индексируется один раз.

Контекст создаётся при первом обращении в пределах подготовки. Одинаковые root и owner в разных ролях используют один capture, следующая подготовка захватывает их заново. Строки путей нормализуются по прежним правилам, повторные пути сохраняют multiplicity и блокируют неоднозначный descriptor или body. При отсутствии Forms физические чтения не выполняются. Проверка отсутствия физического nested descriptor в базе остаётся отдельной для каждого имени.

Фаза B остаётся нереализованной. Нативная проверка 1С, полный suite, smoke и matrix локально не запускались.

Quality Gate фазы A прошёл production compile, строгий lint, архитектурные проверки и проверку diff затронутых файлов. Проверка типов тестового проекта прошла. Целевые host и UUID ownership suites дали 46 passing, выборка own Form из extensionCompare дала 15 passing с тайм-аутом 30 секунд. Независимый прогон дал 58 passing. Ревью кода замечаний не выявило.

UI, нативная проверка 1С и UH не проверялись.
