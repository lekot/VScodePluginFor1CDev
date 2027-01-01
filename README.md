[Релизы](https://github.com/lekot/VScodePluginFor1CDev/releases)

Вся фича написана роботами. Багрепорты принимаю с благодарностью

# CDT 41 (Community Development Tools for 1C)

Легковесное и быстрое расширение для Visual Studio Code для визуализации, разработки и редактирования конфигураций 1С:Предприятие (выгрузки Designer XML и EDT).

> ⚡ **Native TypeScript & No Java**: старт и отображение десятка конфигураций (включая масштабные решения уровня ERP и Управление холдингом) занимают около **20 секунд**, а потребление оперативной памяти составляет **менее 1 ГБ RAM** (в отличие от тяжеловесной среды 1C:EDT).

## Возможности

- 📁 **Дерево метаданных 1С**: 40+ типов объектов с ленивой загрузкой (Designer XML 2.16–2.21 и EDT) и создание пустой конфигурации Designer XML 2.20 без установленной платформы. → [совместимость форматов](docs/guides/designer-xml-compatibility.md)
- 🪄 **Конструктор запросов 1С (Query Builder)**: 11 вкладок, двусторонняя синхронизация с SDBL, конструктор выражений, self-joins, дерево пакета и генерация BSL-кода. → [подробнее](docs/guides/editors-and-bsl.md#конструктор-запросов-1с-query-builder)
- 🐞 **Нативная отладка BSL (RDBG)**: точки останова (в т.ч. условные), пошаговое выполнение, стек вызовов, вычисление выражений, **замер производительности с интерактивной формой** (модули, процедуры, горячие строки, серверные вызовы, история замеров, подсветка горячих строк в BSL), поддержка тонкого клиента и веб-сервера.
- ✨ **Автодополнение BSL и справка**: подсказки по типам, локальным `Новый`-переменным, общим модулям и сигнатурам параметров; встроенная справка по `Ctrl+F1`. → [подробнее](docs/guides/editors-and-bsl.md#автодополнение-bsl-и-подсказки-параметров)
- 🎨 **Визуальные редакторы**: формы `Form.xml` с Taxi-предпросмотром, табличные документы MXL, визуальный редактор и сравнение макетов `Template.xml` и схем СКД, **специализированные редакторы `HTTPService`, `WebService`/`WSReference`, `IntegrationService`, `ExternalDataSource`, `BusinessProcess`, `Task` и локализации (`Language` + многоязычные синонимы и интерфейсные значения)** (маршруты/операции/каналы, таблицы/поля/функции, Designer↔EDT mapping и сохранение непредставимых полей, карта маршрута `Flowchart.xml` с анализом неразрешённых веток, правила адресации задач с кросс-проверкой регистров и параметров сеанса, матрица переводов с сохранением неизвестных языков и XML, параметры, XDTO-пакеты, порядок, валидация, ограничения платформы, WSDL-контракты, переход/создание обработчиков в `Module.bsl`/`ObjectModule.bsl`), права ролей, типы, составы подсистем/ФО/планов обмена/общих реквизитов/критериев отбора и XDTO-пакеты. → [подробнее](docs/guides/editors-and-bsl.md)
- 🔀 **Сравнение и объединение конфигураций (CF / CFE)**: Designer XML 2.17–2.21 — быстрый семантический merge XML (включая `Rights.xml`, формы, СКД, `Predefined.xml`, XDTO `Package.bin`), BSL-процедур (с пропуском идентичных модулей и форм), **визуальное сравнение форм (`Form.xml` + `Module.bsl`), макетов и СКД прямо из мерджера** (и сравнение открытого `Form.xml` с Git `HEAD`), перенос объектов CF↔CFE/CFE↔CFE и ручное сопоставление CF↔CF с CAS-проверками и backup. → [подробнее](docs/features/configuration-compare-merge.md)
- 🚀 **Информационные базы, Deploy и запуск 1С**: привязка нескольких баз, инкрементальная раскатка изменённых по Git файлов через `ibcmd`, запуск тонкого клиента и Конфигуратора.
- 🔍 **Поиск и фильтрация**: по имени, синонимам, комментариям, RegEx, типам метаданных и подсистемам; позиционирование активного файла в дереве. → [подробнее](docs/guides/commands-and-navigation.md)
- 🔒 **Хранилище конфигурации 1С (фаза 1)**: подключение, захват/освобождение, помещение и обновление с хранением паролей в SecretStorage. → [подробнее](docs/guides/commands-and-navigation.md#хранилище-конфигурации-1с-фаза-1)
- 📦 **Расширения (CFE), поставка (`.cf` / `.cfu`) и внешние файлы (EPF/ERF)**: создание CFE, заимствование объектов/форм, BSL-перехваты (`&Вместо`, `&Перед`, `&После`), сборка файлов поставки `.cf` и обновления `.cfu` (`/CreateDistributionFiles`, первая поставка, XML и файловые/серверные ИБ), разбор/сборка `.cf`, `.epf` и `.erf`.
- 🤖 **Agent API и MCP**: **113** runtime-операций через Streamable HTTP MCP endpoint (метаданные, единый полиморфный фасад `cdt_object_model_get`/`update`, CFE, поставка `.cf`/`.cfu`, отладка и замеры производительности `cdt_debug_*_measure`, deploy, Хранилище, СКД, XDTO, `cdt_compare_*`, TestClient, справка). → [подробнее](docs/guides/agent-api-and-mcp.md)

**Чего пока нет:** полного визуального соответствия предпросмотра дизайнеру 1С для всех типов элементов формы. Включайся в разработку — будет!

<img width="1407" height="929" alt="image" src="https://github.com/user-attachments/assets/b654c166-4e98-4429-a309-80ebe4f9ab16" />
<img width="1092" height="450" alt="image" src="https://github.com/user-attachments/assets/755d5a95-4088-4567-89ba-8d6ffe38d670" />
<img width="1159" height="885" alt="image" src="https://github.com/user-attachments/assets/7f608dee-7a6d-46a9-aac8-f86e52e55433" />
<img width="1490" height="757" alt="image" src="https://github.com/user-attachments/assets/ebca534a-d37c-4c88-8b1b-826525a743c4" />
<img width="1462" height="671" alt="image" src="https://github.com/user-attachments/assets/e2f9194f-9593-4f86-a364-829c2c922410" />

## Установка и быстрый старт

### Установка из VSIX (VS Code, Cursor и совместимые редакторы)

1. Скачайте файл `.vsix` со [страницы GitHub Releases](https://github.com/lekot/VScodePluginFor1CDev/releases).
2. В редакторе: `Ctrl+Shift+P` → **Install from VSIX…** → укажите скачанный файл.
3. Перезагрузите окно при необходимости.

Сборка из исходников, запуск тестов и отладка описаны в [DEVELOPING.md](DEVELOPING.md).

### Быстрый старт

Откройте папку с конфигурацией 1С — панель **CDT 41** появится в Explorer автоматически. Основные клавиши:

- **Ctrl+Alt+1** / **Cmd+Alt+1** — открыть панель метаданных
- **Ctrl+Shift+M** / **Cmd+Shift+M** — открыть/закрыть панель
- **Ctrl+Alt+Q** — открыть Конструктор запроса в редакторе BSL
- **Ctrl+F** / **Cmd+F** — поиск в дереве
- **Ctrl+F1** — справка по синтаксису BSL по текущей строке

Полный список команд, горячих клавиш, типов метаданных и правил фильтрации: [docs/guides/commands-and-navigation.md](docs/guides/commands-and-navigation.md).

## Документация

| Раздел | Файл |
|---|---|
| Визуальные редакторы, Конструктор запросов и BSL | [docs/guides/editors-and-bsl.md](docs/guides/editors-and-bsl.md) |
| Сравнение и объединение конфигураций (CF / CFE) | [docs/features/configuration-compare-merge.md](docs/features/configuration-compare-merge.md) |
| Agent API и подключение через MCP | [docs/guides/agent-api-and-mcp.md](docs/guides/agent-api-and-mcp.md) · [agent-skill.md](docs/features/agent-api/agent-skill.md) · [spec.md](docs/features/mcp-agent-adapter/spec.md) |
| Команды, горячие клавиши, фильтрация и Хранилище | [docs/guides/commands-and-navigation.md](docs/guides/commands-and-navigation.md) |
| Совместимость форматов Designer XML (2.13–2.21) | [docs/guides/designer-xml-compatibility.md](docs/guides/designer-xml-compatibility.md) |
| Разработка, сборка, тесты и `ibcmd` | [DEVELOPING.md](DEVELOPING.md) |
| Лицензии сторонних компонентов | [docs/third-party-notices.md](docs/third-party-notices.md) |

## Требования

- VS Code версии 1.82.0 или выше (соответствует `engines.vscode` в пакете расширения)
- Node.js 20.x рекомендуется для разработки и используется в CI
- Конфигурация 1С в формате EDT или Designer

## Благодарности

- Благодарим портал [maxlekot.ru](https://maxlekot.ru) за поддержку проекта и оплату подписок на ChatGPT и Antigravity.
- Благодарим [alonehobo](https://github.com/alonehobo) за [BslEdit](https://github.com/alonehobo/BslEdit) и существенный вклад в CDT 41: сравнение макетов, редактор СКД и визуал конструктора запросов ([PR #268](https://github.com/lekot/VScodePluginFor1CDev/pull/268), [PR #269](https://github.com/lekot/VScodePluginFor1CDev/pull/269), [PR #270](https://github.com/lekot/VScodePluginFor1CDev/pull/270)).
- [onec-debug-adapter](https://github.com/akpaevj/onec-debug-adapter) — реверс-инжиниринг протокола RDBG и взаимодействия с dbgs, на основе которого реализована отладка 1С из VS Code.
- [1C Testpilot](https://github.com/ROCTUP/1c-testpilot) — публичные сценарии и описание методов прямой работы с клиентом тестирования 1С, послужившие ориентиром при реализации нативного TestClient в CDT 41.
- [1c-syntax](https://github.com/1c-syntax/1c-syntax) — грамматики и шаблоны для подсветки синтаксиса BSL/SDBL.
- [cc-1c-skills](https://github.com/Nikolay-Shirokov/cc-1c-skills) — навыки и спецификации для AI-агентов, работающих с платформой 1С.
- [1c-agent-based-dev-framework](https://github.com/SteelMorgan/1c-agent-based-dev-framework) — фреймворк агентной разработки для 1С, идеи по работе с формами enterprise и СКД.

## Полезные ссылки и экосистема инструментов 1С

Рекомендуемые открытые инструменты сообщества для совместной работы с CDT 41 и AI-агентами:

- [bsl-language-server](https://github.com/1c-syntax/bsl-language-server) — протокол языкового сервера (LSP) и мощный статический анализатор (линтер) для 1С:Предприятие: глубокая проверка модулей всей конфигурации, контроль стандартов разработки и автоматические исправления (quick-fixes).
- [rlm-tools-bsl](https://github.com/Dach-Coin/rlm-tools-bsl) — токен-эффективный RLM-поиск по кодовой базе BSL, построение графа вызовов и быстрая навигация по процедурам/функциям. Рекомендуется подключать параллельно с CDT 41 при анализе, отладке и модификации кода в масштабных конфигурациях.
- [1c-mcp-toolkit](https://github.com/ROCTUP/1c-mcp-toolkit) — набор MCP-инструментов для сценариев, требующих прямого доступа к данным работающей информационной базы 1С (выполнение произвольных запросов, чтение Журнала регистрации, поиск ссылок на объекты с обязательной анонимизацией персональных данных).

## Вклад в проект

Приветствуются pull requests! Для крупных изменений сначала откройте issue для обсуждения.

## Лицензия

[MIT](LICENSE) — делайте с этим кодом все, что захотите, Open Source, but AS IS.

## Поддержка

Если у вас возникли проблемы или вопросы:
1. Проверьте [Issues](https://github.com/lekot/VScodePluginFor1CDev/issues)
2. Создайте новый Issue с описанием проблемы
3. Приложите логи из Output канала **CDT 41**
