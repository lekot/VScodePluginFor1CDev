# Быстрые relative paths для configuration manifest

## Статус и границы

Дизайн принят и реализован по контракту Code → Tests. Этот документ фиксирует дизайн, итоговую реализацию и результаты проверки. Существующий `configuration-compare-manifest-plan.md` остаётся нетронутым.

Цель — убрать повторное вычисление `path.relative` в двух collectors manifest, сохранив точную строку `relativePath` для каждого допустимого входа. Публичные контракты `buildConfigurationFileManifest` и `ConfigurationFileManifest` не меняются. Оптимизация не меняет набор файлов и каталогов, владельцев, сортировку, индексы, отмену или гидратацию.

## Факты исходного кода до оптимизации

- `buildConfigurationFileManifest` применяет `path.normalize` к `rootPath`, но не утверждает, что корень абсолютный. Переданные через `options.identities` пути публично не ограничены абсолютностью или containment относительно корня; `createManifestObjects` применяет к ним только `path.normalize`.
- До оптимизации `collectOwnedFileEntries` и `collectOwnedDirectoryEntries` вызывали `path.relative(normalizedRootPath, filePath)` отдельно для каждой принятой записи/директории.
- Обход начинает с `containerPath`, полученного из нормализованного descriptor path; `resolveObjectContainerPath` нормализует его. Для вложенных записей `collectMetadataOwnedPaths` использует `appendCanonicalDirectoryEntryPath` с проверенным именем одного элемента. Этот helper соединяет имя с уже нормализованным родителем; на POSIX обратная косая черта допустима внутри basename и остаётся обычным символом.
- Поэтому targets обоих collectors лексически нормализованы по построению: descriptor candidates нормализованы при создании объектов; каталоги и файлы из обхода наследуют нормализованный родитель и добавляют ровно один проверенный basename. `path.normalize` сохраняет завершающий separator, в частности у публично внедрённого descriptor identity; такой target нормализован, но suffix slicing отличается от `path.relative`, который убирает завершающий separator. Абсолютность и нахождение под root из нормализации не следуют.
- `path.relative` остаётся источником истины для relative paths вне корня, для относительных путей и для случаев, когда сравнение префикса не совпадает по регистру. Путь вычисляется лексически: ни текущий код, ни предлагаемый быстрый путь не разрешают symlink/realpath aliases.

## Измерительный контекст

В UH capture от 2026-12-08, завершившем обе manifest-фазы до hydration, профиль указал `path.relative` в `collectOwnedFileEntries` с `67,923,768 B` и в `collectOwnedDirectoryEntries` с `49,826,128 B` sampled self-size. На сторону было 125,422 entries и 115,951 directories, то есть 241,373 вызова на один manifest при этом входе. В diagnostic doc прямо оговорено, что sampling не измеряет retained heap. Это направление для проверки, а не доказанный объём удерживаемой памяти и не основание обещать ускорение.

Дополнительно были проверены чистые операции `path.posix` и `path.win32` для корней `/`, drive root, UNC share, вложенных Unicode путей и нормализованных relative roots. На точных separator-boundary descendants срез совпал с `path.relative`; root self, case mismatch, sibling и относительные targets требуют fallback. Это проверка арифметики путей, не benchmark и не прогон UH.

## Варианты

| Вариант | Поведение | Компромисс |
| --- | --- | --- |
| Оставить как есть | Каждый путь проходит через `path.relative`. | Нулевой риск несовпадения результатов, но сохраняются повторные resolve/common-prefix/rebuild операции на каждый target. |
| Separator-boundary prefix и fallback — выбран | Для normalized absolute root построить префикс с границей-разделителем; снимать префикс только с нормализованного абсолютного target с точным регистром. Остальные пути отправлять в исходный `path.relative`. | Малое локальное изменение; сохраняет Node semantics для нестандартных случаев. Требует поддерживать инвариант нормализованных targets у двух collectors. |
| Нормализовать/разрешать каждый target или канонизировать все пути глобально | Перед каждым срезом проверять/нормализовать target либо менять хранение путей во всём manifest. | Повторная работа на каждом target ослабляет цель; глобальная канонизация может изменить написание путей, поведение aliases и границы API. Не выбрано. |

## Выбранный дизайн

`buildConfigurationFileManifest` создаёт один root-bound projector на весь manifest build и передаёт один и тот же экземпляр обоим collectors. Projector строит separator-boundary prefix только если уже нормализованный `rootPath` абсолютный по `path.isAbsolute`. Prefix строится непосредственно из `normalizedRootPath`: если он оканчивается на `path.sep` (например `/`, `C:\` или UNC share root), используется как есть; иначе добавляется один `path.sep`. Относительный root всегда использует прежний fallback и не разрешается относительно текущего рабочего каталога.

Для target, который collectors уже гарантируют лексически нормализованным:

1. Быстрый путь допустим только если root и target абсолютны, target длиннее prefix, target не оканчивается на `path.sep` и строка target начинается с prefix с точным регистром. Prefix содержит разделитель границы, поэтому `/rooted/file` не считается потомком `/root`. Нормализованный target с завершающим separator всегда остаётся на fallback, чтобы сохранить поведение `path.relative`.
2. Быстрый результат — суффикс после prefix. Никакого `path.normalize`, `path.resolve`, `realpath`, lowercasing или замены разделителей на target не выполняется.
3. Во всех остальных случаях возвращается ровно `path.relative(normalizedRootPath, targetPath)`: сюда входят любой relative root, root self (включая вариант с trailing separator), любые targets с завершающим separator, относительные targets, Windows drive-current-relative targets, case mismatch, sibling/outside paths, другой drive/share и иные aliases.

Для корня `/`, `C:\` или `\\server\share\` сам root не проходит строгое условие длины и получает прежний `path.relative`, возвращающий пустую строку. Root с завершающим separator допустим: он входит в precomputed prefix, а его обычный descendant без завершающего separator может пройти fast path. Drive-relative root (`C:folder`) не является абсолютным и всегда остаётся на fallback; drive-current-relative target также не пройдёт `path.isAbsolute`. Никакое дополнительное обещание абсолютности или containment публичному API не добавляется. В частности, design не фиксирует current working directory через предварительный `resolve`.

Тестируемый path-flavor seam — внутренний модуль `manifestRelativePath.ts` с фабрикой root-bound projector и внедряемым `path` API (`path.posix`/`path.win32`) только с методами `isAbsolute`, `relative` и `sep`. Точная сигнатура: `createManifestRelativePathProjector(normalizedRootPath: string, pathApi: Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'> = path): (normalizedTargetPath: string) => string`. Модуль не экспортируется из extension package API. Документация функции явно задаёт предусловие: target уже лексически нормализован; это не универсальная замена Node `path.relative`.

## Контракт результата

- Для каждого пути из текущего manifest output выполняется точное равенство байтов `projector(targetPath) === path.relative(normalizedRootPath, targetPath)` на той же path flavor.
- Единственные inputs к быстрому срезу — лексически нормализованные абсолютные descendants без завершающего separator от нормализованного абсолютного root с точным separator-boundary prefix. Relative roots и targets с завершающим separator всегда используют fallback. Нормализованность targets гарантируют текущие оба collector call sites; per-target normalize не добавляется.
- Projector один на manifest build и общий для file и directory collectors, а не создаётся для каждой записи или отдельно для каждого collector.
- Для всякого target, не удовлетворяющего fast-path условиям, выполняется прежний вызов `path.relative` с теми же root и target строками.
- `filePath`, `relativePath`, владельцы, entry/directory порядок, subtree counts, membership index semantics и hydration selection сохраняют прежние значения.
- Изменение не обещает ускорение или снижение retained heap до отдельного измерения.

## Реализация и проверка

В рамках реализации:

- `src/compareMerge/inventory/manifestRelativePath.ts` — добавлен внутренний projector с normalized-target precondition и fallback для relative roots и всех несовпадающих путей. Absolute root не разрешается через `resolve`.
- `src/compareMerge/inventory/configurationFileManifest.ts` — один projector создаётся из `normalizedRootPath` на manifest build и передаётся обоим collectors; collector-level `path.relative` заменён вызовом projector.
- `test/suite/compareMerge/configurationInventory.test.ts` — добавлены byte-equality matrix и fallback-call spy для `path.posix`/`path.win32`, а также integration с owned descriptor вне root, сравнением текущих entry/directory/index/count результатов и cleanup через `finally`.
- `docs/design/configuration-manifest-relative-paths.md` — содержит принятый контракт и результаты приёмки; dirty `configuration-compare-manifest-plan.md` не менялся.

Unit matrix включает POSIX `/`, ordinary и normalized relative roots (для них projector всегда обязан использовать fallback); Windows drive root/current-drive-relative root и nested drive roots; UNC share root и nested share; exact descendants и root self; trailing-separator target внутри ordinary directory, drive root и UNC share (все идут в fallback), а также root с завершающим separator и descendant без него (допустимый fast path); separator-boundary sibling; parent/outside alias; относительный target; case mismatch; другой drive и UNC share; Unicode; POSIX basename с embedded `\\`. Все результаты сравниваются byte-for-byte с оригинальным `path.posix.relative` или `path.win32.relative`, без нормализации ожидаемой строки. Внедрённый spy `relative` подтверждает, что fast-path descendant не обращается к fallback, а root self, trailing-separator target, relative root/target, sibling, outside alias, case mismatch, другой drive/share действительно вызывают его.

Manifest integration подтверждает прежние отсортированные `entries` и `directoriesByOwnerObjectId`, а также значения object/owner/relative-path indexes и subtree file/directory counts. Identity с owned descriptor path вне root фиксирует прежний `path.relative` result с `..` и неизменность остального manifest output, не вводя containment enforcement. Временная fixture очищается в `finally`.

Общий test TSC завершился с code 0. Production compile, `lint:ci`, LOC, mutationwriter, composition и fixture guards также завершились с code 0. Общий targeted Mocha run для `configCompareService`, `extensionCompare` и `configurationInventory` завершился за 6 минут: 178 passing, 1 pending из-за Windows link privilege. Сборку и рантайм не запускал параллельно.

Bounded, non-gating allocation experiment остаётся возможным отдельным шагом: синтетический массив заранее созданных нормализованных абсолютных путей в памяти с фиксированным пределом количества; сравнить байтовое равенство и профиль/elapsed двух алгоритмов в изолированном процессе. В этой итерации benchmark и UH не запускались. Результаты не дают оснований утверждать ускорение или уменьшение retained heap.

## Review root

Принятые ограничения: internal `manifestRelativePath.ts` остаётся seam для детерминированных `posix`/`win32` unit tests; bounded allocation experiment остаётся optional и non-gating после correctness tests. При absolute-prefix design не вызывает `resolve`; relative roots всегда сохраняют текущую `path.relative` semantics.
