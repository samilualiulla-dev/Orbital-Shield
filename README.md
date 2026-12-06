# OrbitalShield

Веб-платформа ситуационной осведомлённости в космосе (Space Situational Awareness): каталог орбитальных объектов, 3D-обзор, поиск опасных сближений, анализ истории орбит (манёвры, аномалии, фрагментации), мониторинг схода с орбиты, AI-аналитик и отчёты.

Главный принцип — **никаких выдуманных данных**. Каждое значение либо взято из источника (CelesTrak, Space-Track, загруженный файл, CDM), либо рассчитано из него известным методом. Если данных не хватает, интерфейс прямо пишет «недоступно». Демонстрационный каталог синтетический и помечен так на каждой странице.

![Orbital View](docs/img/orbital-view.png)

| Overview | Conjunction detail |
|---|---|
| ![Overview](docs/img/overview.png) | ![Conjunction detail](docs/img/conjunction.png) |

## Возможности

| Раздел | Что делает |
|---|---|
| **Overview** | Состояние каталога и свежесть данных, ближайшие сближения, последние события, мини-глобус |
| **Orbital View** | 3D-Земля (векторная карта Natural Earth), весь каталог в реальном времени (SGP4 в Web Worker), фильтры, орбита выбранного объекта, сравнение объектов, шкала времени −72 ч…+7 сут со скоростью до 1800× |
| **Conjunction Analysis** | Скрининг всего каталога (сетка + KD-дерево + уточнение TCA методом Брента), уровни скрининга по расстоянию, RIC-компоненты, график расстояния, 3D-геометрия сближения, импорт CCSDS CDM |
| **Orbital Intelligence** | История элементов: тренды (Theil–Sen), ступенчатые изменения, невязки TLE→TLE, модель роста ошибки, сравнение двух эпох |
| **Maneuver Detection** | Кандидаты в манёвры, аномалии (наклонение, эксцентриситет, скорость торможения, пропуски наблюдений), кандидаты во фрагментацию; подтверждение / отклонение аналитиком |
| **Debris Analysis** | Плотность населённости по высоте, карта высота × наклонение, история популяции по SATCAT |
| **Re-entry Monitoring** | Оценка окна схода с орбиты для объектов с измеримым торможением |
| **Constellations** | Starlink, OneWeb, GPS, Galileo, ГЛОНАСС, BeiDou и др.: состав, оболочки, распределение |
| **Object Catalog** | Поиск и фильтры по каталогу, профиль объекта |
| **Simulation Lab** | Сравнение моделей (SGP4 / Кеплер / J2 / J2+сопротивление), гипотетический манёвр, относительное движение двух объектов |
| **AI Analyst** | Вопросы на естественном языке; все числа берутся только из инструментов платформы. Без ключа работает офлайн-режим с теми же инструментами |
| **Reports** | Ежедневный / недельный / по объекту / по событию, экспорт PDF и CSV |
| **Data Sources / Settings** | Загрузка данных, журнал загрузок, пороги анализа, ключи |
| **Public API** | REST `/api/v1`, OpenAPI-документация на `/api/docs`, опциональные API-ключи и rate limit |

## Архитектура

```
Orbital-Shield/
├── backend/                     Python 3.10+, FastAPI, SQLAlchemy 2, SQLite (или PostgreSQL)
│   ├── orbitalshield/
│   │   ├── core/                SGP4-адаптер, системы координат (TEME→ITRF→WGS-84, RIC), численные модели
│   │   ├── ingestion/           CelesTrak / Space-Track / файлы, парсеры OMM/TLE/SATCAT/EOP/CDM, демо-генератор
│   │   ├── analysis/            сближения, Pc, неопределённость, манёвры, аномалии, сход, популяция, отчёты
│   │   ├── ai/                  инструменты и AI-аналитик (Anthropic API или офлайн)
│   │   ├── services/            фоновые задачи, планировщик, настройки, уведомления
│   │   └── api/                 REST API, безопасность
│   └── tests/                   pytest (64 теста)
├── frontend/                    React 18 + TypeScript + Vite, React Three Fiber, Recharts, TanStack Query
│   └── src/
│       ├── pages/               страницы разделов
│       ├── components/          UI, графики, 3D-сцена
│       └── workers/             распространение орбит каталога (satellite.js) в Web Worker
└── docs/                        методы и API
```

Бэкенд хранит **каждый** загруженный набор элементов, поэтому история орбит накапливается с каждым обновлением — на ней работают тренды, детектор манёвров и модель неопределённости. Долгие операции (загрузка, скрининг, аналитика, отчёты) идут фоновыми задачами, интерфейс показывает их прогресс.

## Установка и запуск (VS Code)

Нужны **Python 3.10+** и **Node.js 18+**.

### 1. Бэкенд

Windows (PowerShell):

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
copy .env.example .env          # по желанию: ключи и настройки
python -m orbitalshield.cli demo   # демонстрационный каталог (~40 с)
python -m orbitalshield.cli serve  # http://127.0.0.1:8000, документация API: /api/docs
```

macOS / Linux:

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env
python -m orbitalshield.cli demo
python -m orbitalshield.cli serve
```

### 2. Фронтенд (второй терминал)

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173 (запросы /api проксируются на :8000)
```

### Реальные данные вместо демо

```bash
python -m orbitalshield.cli update      # CelesTrak: группы GP + SATCAT + EOP, затем аналитика и скрининг
```

Или кнопкой **Load real catalogue data** на странице *Data Sources*. Демо-объекты удаляются отдельной кнопкой там же. Без интернета можно загрузить свой файл TLE / OMM (JSON, CSV) — `python -m orbitalshield.cli import файл.tle` или через интерфейс.

### Один порт (production)

```bash
cd frontend && npm run build      # собирает frontend/dist
cd ../backend && python -m orbitalshield.cli serve --host 0.0.0.0
```

Если `frontend/dist` существует, бэкенд сам отдаёт веб-приложение на том же порту.

### Команды CLI

| Команда | Действие |
|---|---|
| `init` | создать базу данных |
| `demo` | сгенерировать демо-каталог, аналитику и скрининг |
| `update [--datasets ...] [--no-satcat] [--no-analyze]` | загрузка с CelesTrak с соблюдением лимитов |
| `import FILE` | импорт TLE/OMM-файла |
| `analyze` | история, манёвры, аномалии, сход, популяция |
| `screen [--hours H] [--threshold KM] [--step S]` | скрининг сближений |
| `serve [--host] [--port] [--reload]` | запустить API и веб-приложение |

### Тесты

```bash
cd backend && pytest          # орбитальная механика, парсеры, анализ, API
cd frontend && npm test       # форматирование, отображение Pc, координаты сцены
npm run typecheck
```

## Настройка (`backend/.env`)

Все переменные с префиксом `OS_`, пример — в `backend/.env.example`. Ключи никогда не хранятся в коде и не коммитятся (`.env` в `.gitignore`).

| Переменная | Назначение |
|---|---|
| `OS_DATABASE_URL` | SQLite по умолчанию; для PostgreSQL: `postgresql+psycopg://…` |
| `OS_CONTACT_EMAIL` | e-mail в User-Agent для CelesTrak |
| `OS_SPACETRACK_IDENTITY`, `OS_SPACETRACK_PASSWORD` | Space-Track: полный каталог и история GP |
| `OS_ANTHROPIC_API_KEY`, `OS_AI_MODEL` | AI-аналитик в свободной форме (иначе офлайн-режим) |
| `OS_AUTO_UPDATE` | автоматическое обновление каждые 2 ч + аналитика |
| `OS_ADMIN_TOKEN` | защита операций записи (заголовок `X-Admin-Token`) |
| `OS_PARTNER_TOKEN` | включает эндпоинт для AI-модели риска партнёра |
| `OS_PUBLIC_API_KEYS`, `OS_REQUIRE_API_KEY`, `OS_RATE_LIMIT_PER_MINUTE` | публичный API |

Пороги анализа (уровни скрининга, свежесть данных, детектор манёвров, радиус объекта для Pc и др.) меняются на странице *Settings* и проверяются на корректность.

## Источники данных и правила

- **CelesTrak GP (OMM JSON)** — группы active, starlink, oneweb, GNSS, stations, last-30-days, обломки известных событий, DECAYING, GPZ. Платформа **никогда не обходит лимит CelesTrak**: не чаще одного запроса к одному URL за 2 ч 05 мин (SATCAT — раз в 24 ч), пауза 2 с между запросами, без повторов и редиректов, полная остановка после 8 ошибок за 2 ч; ответ 403 записывается как «пропущено».
- **CelesTrak SATCAT** — тип объекта, владелец, статус, даты запуска и схода.
- **CelesTrak EOP** — параметры вращения Земли (UT1−UTC, движение полюса) для перехода TEME→ITRF.
- **Space-Track.org** (по желанию, нужен бесплатный аккаунт) — через официальную библиотеку `spacetrack` с её встроенными лимитами.
- **Файлы**: TLE, OMM JSON/CSV, CCSDS CDM (KVN).

## Интеграция AI-модели риска (партнёр)

Ядро OrbitalShield **никогда не вычисляет** `risk_score`, `risk_class` и `explanation`. Их записывает только модель партнёра:

```http
GET /api/v1/conjunctions/{id}                       # признаки события: геометрия, RIC, скорость, Pc, качество данных
PUT /api/v1/conjunctions/{id}/partner-assessment    # заголовок X-Partner-Token: <OS_PARTNER_TOKEN>
{ "risk_score": 0.82, "risk_class": "HIGH", "explanation": "…", "model": "risk-model v1.2" }
```

Без `OS_PARTNER_TOKEN` эндпоинт отключён (503). Оценка показывается на странице события с указанием модели и времени.

## Что реально, а что демо

- Все страницы работают одинаково на реальных и демо-данных; режим виден в шапке и на баннере.
- Демо-каталог (~1500 объектов, ~110 тыс. наборов элементов) генерируется SGP4-согласованно: 30-дневная история с шумом подгонки, Walker-оболочка, внедрённые манёвры, снижающиеся объекты, фрагментация и специально рассчитанные сближения. Имена `DEMO-…`, владелец `DEMO`, источник `synthetic-demo`.
- В песочнице разработки доступа к CelesTrak не было: загрузка реальных данных проверена на эталонном наборе Vallado и тестовых файлах, а на реальном каталоге её нужно проверить при первом запуске.

## Известные ограничения

- **SGP4 по TLE/OMM** даёт ошибку порядка 1 км в эпохе и несколько км в сутки вдоль трека в LEO. Сближения — это прогноз по каталожным данным, а не результат определения орбиты.
- **Вероятность столкновения (Pc)** считается только при наличии ковариации: из CDM (полноценный расчёт) или экспериментально — по согласованности последовательных TLE (помечено «experimental», не для операционных решений). Иначе — «Probability of Collision unavailable — insufficient uncertainty data.». Расстояние промаха никогда не выдаётся за вероятность.
- **Уровни скрининга** (CRITICAL/HIGH/MODERATE/LOW) зависят только от расстояния и показывают, сколько внимания требует геометрия, — это не оценка риска.
- **Манёвры** — кандидаты: «Possible maneuver detected — requires verification». Нужны минимум несколько наборов элементов до и после.
- **Сход с орбиты** — модель экспоненциальной атмосферы без учёта солнечной активности, окно [t/1.5, 1.5·t]; официальные прогнозы Space-Track TIP важнее.
- **Тип объекта** берётся из SATCAT; размеры и массы (ESA DISCOS) пока не подключены.
- SQLite рассчитан на одного пользователя / один процесс. Для многопользовательского режима — PostgreSQL и общий rate-limit (Redis).

## Дорожная карта

1. Сверка сближений с CelesTrak SOCRATES и Space-Track CDM.
2. Космическая погода (F10.7, Ap) для модели схода с орбиты.
3. ESA DISCOS: размеры, массы, формы — радиус объекта для Pc.
4. Экспорт эфемерид CCSDS OEM, импорт OEM/OPM.
5. Подключение AI-модели риска партнёра через `partner-assessment`.
6. Desktop-сборка (Tauri) и PostgreSQL-развёртывание.

## Благодарности

- SGP4: Vallado, Crawford, Hujsak, Kelso, *Revisiting Spacetrack Report #3* (2006); Python-библиотека `sgp4` (Brandon Rhodes), `satellite.js`.
- Данные: CelesTrak (T.S. Kelso), Space-Track.org (18th/19th SDS).
- Карта Земли: Natural Earth через пакет `world-atlas`.
- Шрифты: IBM Plex Sans и IBM Plex Mono (SIL Open Font License).
- Методы Pc: Foster & Estes (1992), Chan (2008), Alfano (2005).

Подробности методов — в [`docs/METHODS.md`](docs/METHODS.md), API — в [`docs/API.md`](docs/API.md), дизайн-система — в [`docs/DESIGN.md`](docs/DESIGN.md).
