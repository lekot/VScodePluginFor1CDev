# Диагностика памяти сравнения конфигураций

## Назначение

[`scripts/benchmark-configuration-compare-memory.cjs`](../../scripts/benchmark-configuration-compare-memory.cjs) — отдельная диагностическая утилита для одного ограниченного прогона сравнения `FormatSamples/uh` с самим собой. Она использует уже собранные CommonJS-файлы из `out` и не запускает сборку. По умолчанию сбор прекращается после завершения обоих manifest-этапов; раньше этого момента его может остановить порог памяти. Вариант `--stop-after hydration` задаёт более позднюю контрольную точку.

Запуск из корня репозитория:

```text
node scripts/benchmark-configuration-compare-memory.cjs
```

Параметры `--build-root <path>`, `--report <path>` и `--stop-after manifests|hydration` позволяют выбрать каталог собранных файлов, имя отчёта и контрольную точку. Отчёт записывается только непосредственным файлом в `suite-reports`; существующий файл не перезаписывается. Перед сравнением утилита фиксирует Node.js version и SHA-256, размер и mtime целевых собранных JS-файлов.

## Ограничения и чтение отчёта

Worker ограничен old-space 768 MiB, порогом диагностической отмены 512 MiB heap used, RSS 1 GiB, временем 180 секунд и отсутствием heartbeat 45 секунд. До sampling выполняется попытка V8 GC. Sampling использует интервал 256 KiB; отчёт содержит компактные call stacks и `sampledSelfBytes`, но не heap snapshot или dominator-анализ. Это оценка объёма sampled self-size, а не точный retained size и не объём всех выделений. Отчёт ограничен 128 KiB.

Статус `diagnostic-stopped` означает контролируемую отмену диагностического прогона. Он не означает завершение полного сравнения. В частности, отменённые manifest-стадии отображаются как неуспешные из-за ошибки отмены. Фаза и счётчики показывают, какие этапы успели завершиться.

## Фактический прогон 2026-11-26

Отчёт: [`configuration-compare-memory-1795732095314.json`](../../suite-reports/configuration-compare-memory-1795732095314.json).

- `FormatSamples/uh` сравнивался сам с собой на Node.js `v24.14.0`; worker завершился с `diagnostic-stopped`, exit code 0 за 114.3 секунды.
- Оба metadata-индекса завершились: по 50,217 identities каждый. На фазе `inventory`, до завершения обоих manifest и до hydration, сработал порог heap: 543,928,736 B (512 MiB threshold). Оба manifest-вызова были отменены; hydration и BSL-сравнение не выполнялись.
- Максимальный наблюдённый RSS составил 695,898,112 B; лимит RSS и wall-time не достигнуты. Ошибки OOM не было.
- Профиль сообщил суммарно 461,014,208 B `sampledSelfBytes`. Крупнейший стек связан с `path.normalize` из обхода manifest (144,717,088 B); следующий крупный стек связан с `buildOwnerIndex` (39,599,968 B).

Эти запуски — диагностические прогоны, а не сравнительный benchmark. Sampled stacks дают направления для дальнейшего исследования, но не устанавливают единственную или окончательную причину роста памяти. Профили не покрывают hydration и BSL-анализ; выводы об этих фазах из этих отчётов делать нельзя.

## Второй диагностический прогон 2026-11-26

Отчёт: [`configuration-compare-memory-1795733292471.json`](../../suite-reports/configuration-compare-memory-1795733292471.json).

- Worker также завершился с `diagnostic-stopped`. Оба metadata-индекса завершились с 50,217 identities каждый; на фазе `inventory` сработал heap-порог при 550,721,168 B. Оба manifest-вызова были отменены до завершения, hydration не запускалась.
- Максимальный RSS составил 704,516,096 B. Суммарный `sampledSelfBytes` — 491,223,136 B; крупнейший стек `path.normalize` — 140,260,832 B, стек с `buildOwnerIndex` — 49,041,480 B. Давление памяти и остановка по порогу сохранились.
- Worker работал 86.3 секунды. Это длительность конкретного прогона, а не сравнение скорости с первым: порядок запусков, filesystem cache и sampling не контролировались.
- Отчёт указывает `buildRoot=out`; обычный `npm run compile` записывает сборку в `dist`, поэтому `out` мог содержать устаревший снимок. Хэши пяти профилируемых JS-файлов совпадают с первым отчётом и подтверждают, что оба прогона использовали один и тот же `out`-снимок, но не что он соответствует текущим TypeScript-исходникам.
- Профиль не измеряет эффект двух оптимизаций в `configurationFileManifest.ts`: они заменяют `directories.add(path.normalize(directoryPath))` и `files.add(path.normalize(entryPath))` на добавление исходных строк. Хотя `configurationFileManifest.js` входит в профиль, в использованном `out` он содержал старые вызовы `path.normalize`; обычный `npm run compile` обновляет `dist`, а отчёт использовал `buildRoot=out`. Поэтому достигнутый heap-порог относится к старой compiled-версии и не показывает эффект этих двух строк.

## Третий диагностический прогон 2026-12-05

Отчёт: [`configuration-compare-memory-current-20261205-210214-700d0fe9.json`](../../suite-reports/configuration-compare-memory-current-20261205-210214-700d0fe9.json).

- Прогон использовал приватную сборку из текущего `dist`; перед запуском хэши пяти профилируемых JS-файлов в приватном каталоге совпали с `dist`. Node.js `v24.14.0`; сравнивалась `FormatSamples/uh` с самой собой.
- Worker завершился с `diagnostic-stopped`, exit code 0 за 140.1 секунды. Порог heap сработал при 542,354,504 B; максимальный sampled heartbeat heap составил 544,463,016 B, максимальный RSS — 710,492,160 B. Лимиты RSS и wall-time не достигнуты.
- Оба metadata-индекса завершились: по 50,217 identities каждый. Оба manifest-вызова начались, но были отменены с достижением порога (`manifestCompleted=0`); hydration и BSL-сравнение не выполнялись.
- Профиль сообщил 448,839,304 B `sampledSelfBytes`. Крупнейший стек с `path.normalize` внутри обхода manifest — 91,493,680 B; стек с `buildOwnerIndex` — 37,502,512 B. Путь `normalize` также встречается через `path.join` и `path.resolve`; размеры остаются оценками sampling, а не retained size.

Это ограниченный профиль актуальной compiled-сборки, а не завершённое сравнение или сравнительный benchmark. Он показывает нагрузку до окончания manifest-этапов, поэтому по нему нельзя делать выводы о памяти после hydration или о полном времени сравнения.

## Изолированная проба сохранения общего префикса 2026-12-05

Тот же bounded probe закреплён тестом [`configurationInventory.test.ts`](../../test/suite/compareMerge/configurationInventory.test.ts): отдельный Node.js worker с `--expose-gc`, лимитом old-space 192 MiB и 50,000 Unicode-имён удерживает массив путей под одним общим родительским каталогом.

- На Node.js `v24.14.0` контрольный `path.join(parent, name)` удерживал 30,847,608 B heap; canonical append удерживал 5,236,376 B, то есть 0.170 от контроля. Замер делается после GC, пока массив результата остаётся достижимым.
- Это искусственная проба построения строк-путей. Она подтверждает сохранение общего префикса в строках, но не измеряет полный inventory workflow, время сравнения или end-to-end выигрыш на `FormatSamples/uh`.

## Прогон UH после path sharing 2026-12-05

Отчёт: [`configuration-compare-memory-pathprefix-20261205-213014-b0ace05c.json`](../../suite-reports/configuration-compare-memory-pathprefix-20261205-213014-b0ace05c.json).

- Прогон использовал приватную сборку; все пять файлов, вошедших в JSON fingerprint, совпадали с `dist` коммита `fd2d1bde`. `canonicalPathAppend.js` отдельно сверяли с `dist`, но его hash в этот отчёт не вошёл. Node.js `v24.14.0`; направление `FormatSamples/uh` → `FormatSamples/uh`.
- Worker завершился с `diagnostic-stopped`, exit code 0 за 144.5 секунды. Мягкий heap-порог 512 MiB был превышен, но триггером стала контрольная точка после обоих manifest (`both-manifests-complete`, heap 745,845,264 B), а не `heap-used-threshold`. Обе стороны завершили manifest: по 50,217 объектов, 125,422 записей и 115,951 каталогов на сторону. Два hydration-вызова были отменены до работы; hydration и полное сравнение не измерялись.
- Последний heartbeat сообщил heap 647,743,320 B; отдельный heap-снимок при отмене — 745,845,264 B. Это разные точки наблюдения, не точный максимум. Лимиты old-space 768 MiB, RSS 1 GiB и wall-time не достигнуты; OOM не было. Суммарная оценка `sampledSelfBytes` — 655,089,216 B.
- Крупнейшие sampled stacks: построение индексов дерева manifest — 79,452,272 B; `path.relative` при сборе файлов — 63,727,552 B; `path.relative` при сборе каталогов — 59,266,512 B; subtree file joins — 41,170,168 B; subtree directory joins — 35,138,520 B. Среди 15 крупнейших стеков этого отчёта нет `path.normalize`.

Это ограниченный диагностический прогон до hydration, а не полный workflow и не контролируемый сравнительный benchmark. Результат показывает состояние конкретного запуска и сам по себе не устанавливает end-to-end выигрыш path sharing.

## Конструкция subtree count maps 2026-12-06

Для двух счётчиков рассматривались три формы хранения:

| Форма | Результат |
| --- | --- |
| Два обычных `Map<string, number>` с полными путями | Сохраняют нативный `Map`, но отдельно удерживают повторяющиеся ключи и значения обоих счётчиков. Это исходная реализация. |
| Общий индекс «родитель + сегмент» и два `ReadonlyMap`-представления | Выбранный контракт: один edge-index хранит короткие ключи `parentId + NUL + segment`; массивы хранят parent ID, два набора счётчиков и прежний порядок вставки. Полный ключ собирается только при обходе. `get` проходит уже канонический slash-separated ключ без дополнительной нормализации. |
| Полное дерево с отдельной child-`Map` у узлов | В probe отдельные карты детей съели экономию: пик составил около 1.23 от двух обычных `Map`. Этот вариант не используется. |

Readonly views сохраняют `size`, `get`, `has`, `keys`, `values`, `entries`, `[Symbol.iterator]`, `forEach`, `thisArg` и передачу самого view третьим аргументом. `forEach` и итераторы восстанавливают ключи по цепочке сегментов; manifest потребители используют только `get`. View не нормализует запрос: поведение остаётся case-sensitive, а пустые, повторные и конечные разделители не совпадают с сохранённым ключом. Backing store хранится в приватных полях, поэтому `JSON.stringify(view)` даёт `{}`.

Измерения сделаны в отдельных Node.js `v24.14.0` child-процессах с одинаковыми входами и memory cap на scratch-probe выбранного контракта; это ещё не замер текущего emitted TypeScript helper. `process.memoryUsage()` опрашивался каждые 250 входных путей; build peak снимался до проверки итераторов и API, а retained — после GC при достижимом результате. Порядок и значения обеих карт совпали с reference-алгоритмом. Это sampled peak, поэтому короткие внутрипроходные пики могли не попасть в измерение.

| Synthetic workload | Исходные Map: build peak delta / retained | Shared views: build peak delta / retained | Соотношение views / Map |
| --- | ---: | ---: | ---: |
| 20,009 файлов, 60,009 каталогов, короткие пути и высокая доля общих ключей; cap 192 MiB | 49,634,760 B / 13,680,328 B | 53,899,240 B / 14,943,000 B | 1.086 peak / 1.092 retained |
| 125,422 файлов, 115,951 каталогов, длинные Unicode пути; cap 512 MiB | 223,104,744 B / 153,991,184 B | 170,226,544 B / 89,267,272 B | 0.763 peak / 0.580 retained |

Короткая модель проиграла по heap, поэтому выигрыш от неё не предполагается для любой формы пути. Длинная модель соответствует масштабу последнего UH manifest и показывает выигрыш при широком пересечении родительских ключей, характерном для file/directory counts. Это изолированная synthetic-проба, а не профиль реального manifest; решение о принятии требует нового bounded UH capture после сборки точного frozen snapshot. Она не подтверждает снижение end-to-end времени сравнения.

## UH capture subtree counts 2026-12-06

Отчёт: [`configuration-compare-memory-countviews-20261206-113851.json`](../../suite-reports/configuration-compare-memory-countviews-20261206-113851.json).

- Это контролируемый counts-only snapshot, а не чистая сборка текущего HEAD: основа приватного build root — проверенный runtime baseline `fd2d1bde`; поверх него скопированы только emitted `configurationFileManifest.js` и `subtreePathCountViews.js` после общего test TSC. `canonicalPathAppend.js` и остальные runtime-файлы остались от baseline. Owner marker описывает этот состав.
- JSON содержит семь compiled-file fingerprints, перечисленных ниже. Node.js `v24.14.0`; `FormatSamples/uh` сравнивался сам с собой.
- Worker завершился с `diagnostic-stopped`, exit code 0 за 135.5 секунды. Оба metadata-индекса завершились с 50,217 identities; оба manifest завершились с 50,217 объектов, 125,422 записей и 115,951 каталогом. Причина остановки — `both-manifests-complete` при 134,857 ms и heap 696,692,328 B. Мягкий порог 512 MiB был превышен, но не был причиной остановки.
- Предыдущий path-sharing capture остановился после обоих manifest при 745,845,264 B. В этом запуске контрольная точка была на 49,152,936 B (46.9 MiB, 6.6%) ниже. Это направление одного диагностического прогона, а не статистическая оценка или доказательство ускорения; порядок, filesystem cache и runtime не контролировались.
- На контрольной точке последнее значение heap heartbeat было 604,091,952 B, а heap manifest-stage snapshot — 696,684,320 B. Это разные sampling points и не точный максимум. Максимальный heartbeat RSS составил 860,295,168 B; snapshot после правого manifest сообщил RSS 892,407,808 B. Лимиты old-space 768 MiB, RSS 1 GiB и wall-time 180 секунд не достигнуты; timeout, RSS stop и OOM не было.
- Два hydration-вызова были отменены на контрольной точке; hydration и полное сравнение не измерялись. `sampledSelfBytes` составил 600,783,888 B и остаётся оценкой sampling, а не retained size. Крупнейшие стеки: `buildManifestTreeIndexes → indexEntriesByRelativePath` — 86,007,608 B; `path.relative` при сборе файлов — 57,433,720 B; `path.relative` при сборе каталогов — 54,021,256 B. В новом helper stacks оценены в 24,602,280 B для `buildSubtreePathCountViews`, 9,963,608 B для `internDirectoryPath` и 7,340,112 B для `Map.set`. В прежнем отчёте subtree file/directory joins оценивались в 41,170,168 B и 35,138,520 B; значения sampled self-size из отдельных прогонов нельзя считать retained-size сравнением.

Точные fingerprints этого смешанного snapshot:

| Compiled file | SHA-256 |
| --- | --- |
| `metadataIndexer.js` | `349e7fc3f3d484815b74340683f0bb15a14afee1f5fcf54ce224f9b1abb1d577` |
| `configurationFileManifest.js` | `de74e2a787a3eb680a8e0cea19ddd097a33e9df4e12c58c30ade05518e73ed24` |
| `canonicalPathAppend.js` | `c561cfca913e73433ed7849912d22764db0f6a71d9f304134e16c78bb55e08ed` |
| `subtreePathCountViews.js` | `2ca36051bd53a1ecc92d45d34fe78343697cc82eae2ddedb27b23f513e0db088` |
| `configurationInventory.js` | `3da2331adc9201fdcdde25d14ad7314840f96eced62e88888973f4f046f75db4` |
| `configurationCompareService.js` | `0a4a90b9b7159f87085ec2a0820b43b02e3a69ab6a7fee74c0adec5a8cc87dfd` |
| `compareCancellation.js` | `cd5e7ed59da56b7c2248fb203cbc171f6cb2608ee0ceeb076152926ac4fcf7e7` |

Этот capture оценивает эффект нового subtree-count helper при baseline runtime; он не заменяет production QG на чистом снимке PR и не покрывает hydration или end-to-end время сравнения.

## UH capture lazy manifest membership indexes 2026-12-06

Отчёт: [`configuration-compare-memory-lazy-membership-20261206-225944.json`](../../suite-reports/configuration-compare-memory-lazy-membership-20261206-225944.json).

- Снимок основан на runtime baseline `fd2d1bde`. Поверх него скопированы текущие emitted `configurationFileManifest.js`, `subtreePathCountViews.js` и `lazyManifestMembershipIndexes.js`; остальные runtime-файлы остались от baseline. Owner marker содержит baseline, три overlays, историю прежнего владельца и результат прогона.
- В JSON записаны восемь compiled-file fingerprints. Node.js `v24.14.0`; `FormatSamples/uh` сравнивался сам с собой. Остановка настроена после обеих manifest-фаз.
- Worker завершился со статусом `diagnostic-stopped`, exit code 0 за 153.4 секунды. Оба metadata-индекса обработали по 50,217 identities. Обе стороны manifest завершили по 50,217 объектов, 125,422 записей и 115,951 каталогу. Контрольная точка `both-manifests-complete` сработала через 152.6 секунды при heap 576,096,512 B. Heap в этот момент превысил мягкий порог 512 MiB, но остановку запустило завершение обеих manifest-фаз. Предел времени 180 секунд и RSS 1 GiB не достигнуты; OOM не было.
- Heap на контрольной точке ниже на 120,595,816 B (115.0 MiB, 17.3%) относительно предыдущего countviews capture — 696,692,328 B. Оценка `sampledSelfBytes` составила 516,327,208 B против 600,783,888 B в предыдущем отчёте. Sampling оценивает выделения, а не retained size; это единичные прогоны с неконтролируемыми различиями GC, кэша файловой системы и порядка выполнения.
- Максимальный heartbeat heap составил 505,424,840 B, максимум heartbeat RSS — 815,644,672 B. В предыдущем отчёте эти значения были 604,091,952 B и 860,295,168 B. Manifest-stage snapshots и heartbeat измеряют память в разные моменты.
- В прежнем top stack списка был eager `indexEntriesByRelativePath` с оценкой 86,007,608 B; в новом top stack списке его нет. Новый замер по-прежнему выделяет directory Set: диагностическая метрика читает `directoryPathsByRelativePath.size`, а stack getter вместе с построением Set получил оценку 33,040,144 B. Этот observer effect был ожидаемым. Counts-only путь не обращается к `entriesByRelativePath`, поэтому файловая Map остаётся ленивой в этом захвате.
- Worker отменил оба hydration-вызова до полезной работы; их heap delta составили 14,008 B и 8,408 B. Hydration, selected-package preflight и end-to-end время сравнения этим прогоном не измерены. Wall time 153.4 секунды против 135.5 секунд в предыдущем capture; один запуск не позволяет сделать вывод о влиянии на время.

Fingerprints смешанного runtime snapshot:

| Compiled file | SHA-256 |
| --- | --- |
| `metadataIndexer.js` | `349e7fc3f3d484815b74340683f0bb15a14afee1f5fcf54ce224f9b1abb1d577` |
| `configurationFileManifest.js` | `966c565007e96fe7e45dbc613d5c09fa29ccfd5f0ea11f34c550159d9dbcc698` |
| `lazyManifestMembershipIndexes.js` | `80ccc07c8bad714dbeae5586dd53a38e940fbe442c561842b3a6161f6eab587e` |
| `canonicalPathAppend.js` | `c561cfca913e73433ed7849912d22764db0f6a71d9f304134e16c78bb55e08ed` |
| `subtreePathCountViews.js` | `2ca36051bd53a1ecc92d45d34fe78343697cc82eae2ddedb27b23f513e0db088` |
| `configurationInventory.js` | `3da2331adc9201fdcdde25d14ad7314840f96eced62e88888973f4f046f75db4` |
| `configurationCompareService.js` | `0a4a90b9b7159f87085ec2a0820b43b02e3a69ab6a7fee74c0adec5a8cc87dfd` |
| `compareCancellation.js` | `cd5e7ed59da56b7c2248fb203cbc171f6cb2608ee0ceeb076152926ac4fcf7e7` |

Это подтверждает перенос выделения файловой Map за границу manifest construction в counts-only прогоне. Результат не характеризует память после первого selected-package preview и не заменяет quality gate для чистой сборки текущего HEAD.

## UH capture до inventory hydration 2026-12-08

Отчёт: [`configuration-compare-memory-lazy-membership-hydration-20261208-115902.json`](../../suite-reports/configuration-compare-memory-lazy-membership-hydration-20261208-115902.json).

- Использован точный CLI-режим `--stop-after hydration`. Он запрашивает остановку после двух `inventory-hydration` результатов; исходники probe разрешают также более раннюю остановку по soft heap threshold.
- Контролируемый runtime остался прежним: baseline `fd2d1bde` и три overlays из предыдущего lazy-membership capture. Все восемь compiled-file fingerprints совпали с утверждённым снимком; CFE source в workspace не включён в этот runtime, поэтому прогон не представляет сборку всего текущего HEAD.
- Worker завершился со статусом `diagnostic-stopped`, exit code 0 за 139.8 секунды. Оба metadata-индекса завершились с 50,217 identities. Обе manifest-фазы завершились с 50,217 объектами, 125,422 записями и 115,951 каталогом на сторону. Затем сработал `heap-used-threshold` через 139.1 секунды при heap 557,420,560 B; это превысило soft threshold 512 MiB. Максимальный heartbeat heap был 508,885,232 B, heartbeat RSS — 811,642,880 B. Пределы old-space 768 MiB, RSS 1 GiB и wall time 180 секунд не достигнуты; OOM не было.
- Обе `inventory-hydration` функции были вызваны после отмены и немедленно завершились `ConfigurationCompareCancelledError`: heap delta 14,008 B и 9,480 B. `hydrationCompleted` остался 0. Этот режим не дошёл до построения hydrated inventory и не измерил его удержание.
- `sampledSelfBytes` составил 505,178,104 B; это sampling estimate, не retained size. Крупнейшие стеки: `path.relative` в `collectOwnedFileEntries` — 67,923,768 B; `path.relative` в `collectOwnedDirectoryEntries` — 49,826,128 B; `collectOwnedFileEntries` — 38,405,240 B; сортировка file entries — 37,504,688 B; getter и построение directory Set, вызванные telemetry `.size`, — 35,138,144 B. Eager `entriesByRelativePath` Map не появился среди верхних allocation stacks. Manifest collection и count views остаются видимыми источниками затрат.
- Прогон показывает, что при этом входе мягкий heap-порог останавливает работу до hydration. Он даёт profile только manifest construction и не позволяет сделать вывод о полном сравнении, preview или длительности удержания hydrated inventory.

## Design/plan: ленивый snapshot adopted UUID

### Факт и цель

До изменения src/compareMerge/extensions/extensionSemanticProjection.ts безусловно создавал полный ExtensionAdoptedUuidSnapshot один раз перед циклом строк и удерживал его на всё сравнение — это не было построением на каждой строке. При этом own-only CFE-строки выходят из подготовки adopted-семантики как неприменимые и не используют этот реестр. Snapshot охватывает глобальные корневые и зарегистрированные вложенные descriptor-узлы и удерживает их данные. Цель — не строить его для own-only и других строк, не дошедших до применимой adopted-подготовки.

### Решение и поток данных

Ввести compare-scoped memoized async provider полного snapshot. Projection создаёт provider из уже имеющихся корней target/incoming и передаёт его host. Host выполняет прежние проверки направления, proven base и configuration witness, затем вызывает memoized getter при каждой применимой own-form/descriptor-подготовке. Первый такой вызов запускает единственное построение snapshot внутри обхода, после validation gates первой применимой строки; последующие вызовы получают тот же Promise и snapshot. Полученный объект передаётся во все существующие проверки и UUID allocation helpers без изменения их доказательств и поведения.

| Подход | Оценка |
| --- | --- |
| Memoized provider на одно сравнение — выбран | Ограниченный шов; сохраняет полный глобальный реестр и создаёт его только при фактической потребности. |
| Предварительно классифицировать строки | Не выбран: повторная классификация может разойтись с доказательствами и captured proof при подготовке. |
| Сделать реестр ленивым внутри всех proof helpers | Не выбран для этого шага: потребует более широкого async/API-переустройства. |

Provider остаётся локальным для одного compare; глобального кэша нет. Полная глобальная область snapshot сохраняется и для применимой строки. В частности, этот шаг не обещает избежать snapshot для применимых scalar-строк или улучшить обнаружение new-child.

### Контракты

- ExtensionAdoptedUuidSnapshotProvider = () => Promise<ExtensionAdoptedUuidSnapshot>.
- Factory принимает существующие корни target/incoming и возвращает provider; новый модуль импортирует текущий creator напрямую из adoptedDesignerUuidContext, а не через host. Provider создаёт и кэширует один Promise при первом вызове, включая rejection; конкурентные вызовы получают тот же Promise и результат. Ошибка не превращается в пустой успешный snapshot.
- src/compareMerge/extensions/extensionAdoptedSemanticHost.ts принимает прежний snapshot либо provider и вызывает provider после validation gate при каждой применимой подготовке; memoization гарантирует одно построение и один общий объект для существующих proof/allocation helpers.
- Оставить creator snapshot экспортируемым для обратной совместимости; factory экспортировать через host, чтобы composition root заменил только импорт creator на factory.
- В src/compareMerge/extensions/extensionSemanticProjection.ts заменить текущий eager-вызов на создание provider; не наращивать этот уже крупный модуль новым orchestration-кодом. Текущее свойство nested recipe не менять.

### План реализации одним коммитом

**Коммит: Defer adopted UUID snapshot until first applicable row**

- src/compareMerge/extensions/extensionAdoptedUuidSnapshotProvider.ts — добавить фабрику compare-scoped provider; контракт — функция provider выше, замыкание хранит единственный Promise.
- src/compareMerge/extensions/extensionAdoptedSemanticHost.ts — принять union snapshot/provider и вызывать provider после прежних direction/base/configuration-witness проверок при каждой применимой подготовке; первый вызов строит snapshot один раз, последующие возвращают его же для существующих proof и allocation helpers.
- src/compareMerge/extensions/extensionSemanticProjection.ts — заменить eager-вызов и импорт на factory; передавать provider host.
- test/suite/compareMerge/extensionAdoptedUuidOwnership.test.ts и/или test/suite/compareMerge/extensionCompare.test.ts — покрыть момент создания, memoization, отказ и сохранение сравнения. Не менять несвязанные suites.

### Приёмка и границы утверждений

- Public own-only CFE compare сохраняет глубокие routine-кандидаты CommonModule/CommonForm и выполняет безопасную процедуру при 0 вызовов snapshot creator.
- Provider tests проверяют lazy creation до первого get, идентичность Promise и snapshot при повторных/конкурентных get, независимость provider и сохранение rejection.
- Строка с не прошедшим exact proven-base check даёт 0 вызовов creator; валидный multi-owner adopted batch использует 1 полный snapshot. Существующие newForm, unrelated UUID collision, incomplete registry и pre-preview/post-approval witness checks сохранены.
- Runtime Red был подтверждён до реализации. Root quality gate прошёл compile, lint и architecture guards; root сообщает 71 passing targeted runtime checks: 46 ownership/host/visibility и 25 extensionCompare.
- Bounded acceptance — отсутствие полного snapshot для own-only и строк, не прошедших применимые validation gates. Native validation и новый UH benchmark не запускались; выигрыш времени или heap полного compare не заявляется.
