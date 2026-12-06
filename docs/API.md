# OrbitalShield API

Базовый путь: `/api/v1`. Интерактивная документация OpenAPI: `http://127.0.0.1:8000/api/docs`.

## Доступ

| Механизм | Как включить | Заголовок |
|---|---|---|
| Публичные ключи для чтения | `OS_REQUIRE_API_KEY=true`, `OS_PUBLIC_API_KEYS=["…"]` | `X-API-Key` |
| Операции записи (загрузка, скрининг, настройки) | `OS_ADMIN_TOKEN=…` | `X-Admin-Token` |
| Оценка риска партнёра | `OS_PARTNER_TOKEN=…` | `X-Partner-Token` |
| Ограничение частоты | `OS_RATE_LIMIT_PER_MINUTE` (240) | ответ 429 + `Retry-After` |

Без `OS_ADMIN_TOKEN` операции записи открыты — это режим локального однопользовательского запуска. При развёртывании в сети задайте токен.

Все времена — ISO 8601 UTC. Расстояния — км, скорости — км/с, если в имени поля не указано иное.

## Основные эндпоинты

| Метод и путь | Назначение |
|---|---|
| `GET /status`, `GET /health` | режим данных, свежесть, последняя загрузка |
| `GET /objects?q=&category=&regime=&object_type=&constellation=&freshness=&sort=&order=&limit=&offset=` | поиск по каталогу |
| `GET /objects/{norad}` | профиль, качество данных, группы |
| `GET /objects/{norad}/state?t=` | положение и скорость (TEME, ITRF, WGS-84) |
| `GET /objects/{norad}/track?start=&minutes=&step_s=` | трасса |
| `GET /objects/{norad}/elements` | архив наборов элементов |
| `GET /objects/{norad}/history?days=` | ряды элементов, тренды, события |
| `GET /objects/{norad}/residuals?days=` | невязки TLE→TLE и модель роста ошибки |
| `GET /objects/{norad}/compare-epochs?a=&b=` | сравнение двух наборов |
| `GET /conjunctions?run_id=&tier=&norad_id=&origin=&sort=miss\|tca\|speed&limit=&offset=` | события сближения (по умолчанию — последний прогон скрининга) |
| `GET /conjunctions/{id}` | детали: геометрия, RIC, ряд расстояний, траектории, Pc |
| `POST /conjunctions/screen` | запустить скрининг (фоновая задача) |
| `POST /conjunctions/cdm` | импорт CCSDS CDM (KVN, text/plain) |
| `GET /events?kind=&status=&norad_id=` | кандидаты в манёвры, аномалии, фрагментации |
| `PATCH /events/{id}` | `{"status": "unverified" \| "confirmed" \| "dismissed"}` |
| `GET /reentry`, `GET /reentry/{norad}/altitude` | оценки схода |
| `GET /population/summary`, `/density`, `/map`, `/history` | окружение |
| `GET /constellations`, `/constellations/{key}` | группировки |
| `POST /sim/compare`, `/sim/maneuver`, `/sim/relative` | Simulation Lab |
| `POST /ai/ask` | `{"question": "…", "history": [...], "context": {...}}` |
| `POST /reports`, `GET /reports/{id}/pdf`, `/csv` | отчёты |
| `GET /sources`, `POST /sources/celestrak/update`, `/upload`, `POST/DELETE /sources/demo` | данные |
| `POST /sources/spacetrack/update` | `{"what": ["gp", "satcat", "tip", "cdm_public"]}` (по умолчанию gp, satcat, tip) |
| `GET /providers` | состояние каждого провайдера: доступ, последняя успешная синхронизация, последняя ошибка, следующий разрешённый запрос |
| `POST /sources/discos/sync` | `{"scope": "missing" \| "stale" \| "payloads" \| "object", "norad_ids": [...], "limit": N}`, фоновая задача; 409, если токен не задан |
| `GET /sources/discos/syncs` | журнал синхронизаций ESA DISCOS |
| `GET /objects/{norad}/characteristics` | идентификация, классификация, физические характеристики, миссия, орбита; у каждого значения провайдер, внешний ID, время источника и время получения; расхождения и атрибуция |
| `POST /objects/{norad}/discos/refresh` | один запрос к DISCOS для объекта (409 для синтетических объектов) |
| `PUT /objects/{norad}/model-assignment`, `DELETE …` | `{"model_id": "goes", "accuracy": "representative", "note": "…"}` — ручное назначение 3D-модели аналитиком |
| `GET /visual/catalog` | строки для 3D-вида: элементы OMM, категория, тип, группы, размер DISCOS, форма, назначенная модель, признак синтетики, COSPAR |
| `GET /jobs/{id}` | прогресс фоновой задачи |
| `GET /settings`, `PUT /settings/{key}` | пороги анализа |

## Контракт для AI-модели риска партнёра

Ядро не создаёт `risk_score`, `risk_class`, `explanation`. Модель партнёра:

1. Читает события: `GET /conjunctions?limit=200` и детали `GET /conjunctions/{id}` (промах, RIC, относительная скорость, уровень скрининга, Pc и его статус, возраст элементов, качество данных обоих объектов).
2. Записывает оценку:

```bash
curl -X PUT http://127.0.0.1:8000/api/v1/conjunctions/42/partner-assessment \
  -H "X-Partner-Token: $OS_PARTNER_TOKEN" -H "Content-Type: application/json" \
  -d '{"risk_score": 0.82, "risk_class": "HIGH", "explanation": "…", "model": "risk-model v1.2"}'
```

3. Удаляет оценку: `DELETE /conjunctions/{id}/partner-assessment`.

Ответ `GET /conjunctions/{id}` содержит `partner_risk: {risk_score, risk_class, explanation, model, assessed_at}` или `null`.
