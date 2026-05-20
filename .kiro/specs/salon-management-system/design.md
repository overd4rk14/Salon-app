# Design Document: АИС «Салон-парикмахерская»

## Overview

АИС «Салон-парикмахерская» реализуется как монолитное web-приложение на Node.js 18+
с использованием фреймворка Express, паттерна MVC, движка шаблонов Pug и СУБД
MySQL 8. Серверная часть отдаёт два типа ответов: HTML-страницы (серверный
рендеринг Pug) и JSON (REST API под префиксом `/api`). Клиентская часть построена
на jQuery и использует AJAX для взаимодействия с REST API — в первую очередь в
многошаговом мастере записи и при управлении записями из личных кабинетов.

Программная архитектура соответствует Документу 2: подсистема хранения (6 БД-
пакетов) отражена в схеме MySQL и моделях `src/models/`, а подсистема обработки
(4 программных модуля) — в контроллерах и доменных сервисах. Жизненные циклы
(Документ 3) реализованы как конечные автоматы: статусы записи (Created →
Confirmed → InService → Completed | Cancelled | Rescheduled → Archived) и статусы
сеанса обслуживания (Session_Opening → Service_Execution → Price_Calculation →
Payment → Session_Closing | Aborted).

**Ключевые проектные решения:**

1. Единая таблица `users` с колонкой `role_id` — хранит учётные данные для всех
   ролей; специфические данные клиентов и мастеров вынесены в связанные таблицы
   `clients` и `masters` (паттерн «таблицы расширения»).
2. Слоты расписания материализуются в таблице `time_slots` при создании рабочего
   дня мастера — это упрощает SQL-запросы на поиск свободных слотов и контроль
   пересечений (альтернатива вычислению слотов «на лету» отклонена ради
   простоты проверки доступности).
3. ENUM статусов записи в MySQL + явные переходы в модели `Appointment` —
   запрещаем недопустимые переходы на уровне приложения (guarded state machine).
4. Отчёты рассчитываются агрегирующими SQL-запросами и сохраняются в таблицах
   `reports` + `report_items` — администратор может повторно открыть ранее
   сформированный отчёт без повторного расчёта.
5. Архивирование — отдельная операция, переносит записи из `appointments` в
   `archived_appointments` и проставляет статус `Archived` исходной записи
   (мягкая архивация, запись остаётся видимой в истории клиента).

## Architecture

### Общая клиент-серверная структура

```mermaid
flowchart LR
    Browser["Web_Client (Pug + jQuery + AJAX)"]
    Express["Express (MVC, express-session)"]
    Controllers["Controllers\n(auth, home, services,\nmasters, appointments,\naccount, admin)"]
    Middleware["Middleware\n(requireAuth,\nrequireRole)"]
    Models["Models (src/models/)"]
    DB[(MySQL 8)]

    Browser -- HTML --> Express
    Browser -- JSON /api/* --> Express
    Express --> Middleware
    Middleware --> Controllers
    Controllers --> Models
    Models -- mysql2 pool --> DB
```

### Проекция программных модулей Документа 2 на компоненты

| Модуль Документа 2               | Компоненты реализации                                       |
| -------------------------------- | ----------------------------------------------------------- |
| Администрирование                | `adminController`, модели `User`, `Service`, `ServiceCategory`, `Schedule` |
| Организация записи               | `appointmentController`, модели `Appointment`, `TimeSlot`, `Master`, `Service` |
| Обслуживание клиентов            | `masterController` (часть `/account/master`), метод `Appointment.setStatus`, сервис сеанса в `ServiceSession` |
| Мониторинг и отчётность          | `adminController` (ветка reports), модели `Report`, `Archive`, `VisitHistory` |

### Структура каталогов (целевая)

```
src/
  app.js                  # bootstrap Express + session + view engine
  config/
    db.js                 # mysql2 pool
    index.js              # чтение .env
  middleware/
    auth.js               # requireAuth, requireRole
  models/
    User.js, Client.js, Master.js,
    ServiceCategory.js, Service.js,
    Schedule.js, TimeSlot.js,
    Appointment.js, ServiceSession.js,
    VisitHistory.js, Report.js, Archive.js
  controllers/
    authController.js, homeController.js,
    serviceController.js, masterController.js,
    appointmentController.js, accountController.js,
    adminController.js
  routes/
    index.js              # страничные маршруты
    api.js                # REST /api/*
  views/
    layout.pug, home.pug,
    auth/{login,register}.pug,
    services/{list,detail}.pug,
    masters/{list,detail}.pug,
    appointments/book.pug,
    account/{client,master}.pug,
    admin/{dashboard,services,reports}.pug,
    errors/{403,404,500}.pug
public/
  css/styles.css
  js/app.js               # jQuery AJAX для мастера записи и кабинетов
scripts/
  schema.sql, migrate.js, seed.js
tests/
  models/, api/
```

### Bootstrap Express (src/app.js)

1. Подключение `.env` через `dotenv`.
2. `express.urlencoded` + `express.json` для форм и REST.
3. `express.static('public')`.
4. `morgan('dev')` — журнал запросов.
5. `express-session` с секретом из `.env` и cookie `{ httpOnly: true }`.
6. `connect-flash` для одноразовых сообщений.
7. Локали для Pug: `res.locals.user = req.session.user || null`.
8. Монтирование `routes/index.js` и `routes/api.js`.
9. Обработчики 404 и 500, рендерящие соответствующие Pug-страницы (HTML) или
   возвращающие JSON для префикса `/api`.

### Middleware разграничения доступа (src/middleware/auth.js)

```js
exports.requireAuth = (req, res, next) => { /* 401 или редирект на /auth/login */ };
exports.requireRole = (role) => (req, res, next) => { /* 403 или страница */ };
// role может быть 'admin' | 'master' | 'client' | массивом
```

Middleware различает REST и страничные маршруты по префиксу `/api` и возвращает
JSON либо рендерит Pug-страницу.

## Components and Interfaces

### REST API (префикс /api)

| Метод  | URL                                    | Доступ          | Тело / параметры                                | Ответ                                 |
| ------ | -------------------------------------- | --------------- | ----------------------------------------------- | ------------------------------------- |
| POST   | /api/auth/register                     | guest           | `{login, password, full_name, email, phone}`    | 201 + user                            |
| POST   | /api/auth/login                        | guest           | `{login, password}`                             | 200 + user                            |
| POST   | /api/auth/logout                       | any             | —                                               | 204                                   |
| GET    | /api/auth/me                           | any             | —                                               | 200 + user \| 401                     |
| GET    | /api/services                          | any             | `?category_id`                                  | 200 + services[]                      |
| GET    | /api/services/categories               | any             | —                                               | 200 + categories[]                    |
| GET    | /api/services/:id                      | any             | —                                               | 200 + service \| 404                  |
| GET    | /api/services/:id/masters              | any             | —                                               | 200 + masters[]                       |
| GET    | /api/masters                           | any             | —                                               | 200 + masters[]                       |
| GET    | /api/masters/:id                       | any             | —                                               | 200 + master \| 404                   |
| GET    | /api/masters/:id/slots                 | any             | `?date=YYYY-MM-DD&service_id=<id>`              | 200 + slots[]                         |
| POST   | /api/appointments                      | client          | `{service_id, master_id, time_slot_id}`         | 201 + appointment \| 409              |
| GET    | /api/appointments/mine                 | client / master | `?status=active|history`                        | 200 + appointments[]                  |
| POST   | /api/appointments/:id/cancel           | client / admin  | —                                               | 200 + appointment \| 403/409          |
| POST   | /api/appointments/:id/reschedule       | client / admin  | `{time_slot_id}`                                | 200 + appointment \| 403/409          |
| POST   | /api/appointments/:id/status           | master / admin  | `{status, actual_price?}`                       | 200 + appointment \| 403/409          |
| POST   | /api/admin/service-categories          | admin           | `{name}`                                        | 201 + category                        |
| POST   | /api/admin/services                    | admin           | `{category_id, name, duration_min, base_price}` | 201 + service                         |
| PUT    | /api/admin/services/:id                | admin           | поля услуги                                     | 200 + service                         |
| DELETE | /api/admin/services/:id                | admin           | —                                               | 204 (мягкое удаление)                 |
| POST   | /api/admin/masters/:id/services        | admin           | `{service_id}`                                  | 201                                   |
| POST   | /api/admin/masters/:id/schedule        | admin           | `{date, start_time, end_time, slot_min}`        | 201 + schedule + slots[]              |
| DELETE | /api/admin/schedule/:id                | admin           | —                                               | 204 \| 409                            |
| POST   | /api/admin/reports                     | admin           | `{type, date_from, date_to, client_id?}`        | 201 + report + items[]                |
| GET    | /api/admin/reports/:id                 | admin           | —                                               | 200 + report                          |
| GET    | /api/admin/reports/:id/export          | admin           | `?format=csv`                                   | 200 text/csv                          |
| POST   | /api/admin/archives                    | admin           | `{date_from, date_to}`                          | 201 + archive \| 409                  |

Все ответы об ошибках имеют форму `{error, message, details?}`.

### Страничные маршруты

| URL                       | Метод | Роль            | Шаблон                   |
| ------------------------- | ----- | --------------- | ------------------------ |
| `/`                       | GET   | guest           | home.pug                 |
| `/services`, `/services/:id` | GET | guest         | services/list\|detail.pug |
| `/masters`, `/masters/:id` | GET  | guest           | masters/list\|detail.pug |
| `/auth/login`, `/auth/register` | GET/POST | guest  | auth/login\|register.pug |
| `/auth/logout`            | POST  | any             | redirect                 |
| `/account`                | GET   | client          | account/client.pug       |
| `/account/master`         | GET   | master          | account/master.pug       |
| `/appointments/new`       | GET   | client          | appointments/book.pug    |
| `/admin`                  | GET   | admin           | admin/dashboard.pug      |
| `/admin/services`         | GET   | admin           | admin/services.pug       |
| `/admin/reports`          | GET   | admin           | admin/reports.pug        |

### Клиентский JavaScript (public/js/app.js)

Глобальный объект `SalonApp`, использующий `jQuery.ajax` через обёртку
`api(method, url, data)`. Основные модули:

1. **Booking wizard** (`/appointments/new`): четыре шага, переключаются без
   перезагрузки страницы. Шаг 1 — категории/услуги из `/api/services`; шаг 2 —
   `/api/services/:id/masters`; шаг 3 — выбор даты (input[type=date]); шаг 4 —
   `/api/masters/:id/slots?date=...&service_id=...`. Подтверждение отправляет
   `POST /api/appointments`.
2. **Client account**: кнопки «Отменить», «Перенести» вызывают
   `/api/appointments/:id/cancel|reschedule`. Перенос открывает мини-версию
   мастера записи (шаги 3–4).
3. **Master account**: кнопки смены статуса → `POST /api/appointments/:id/status`;
   форма ввода фактической стоимости при завершении записи.
4. **Admin**: формы создания услуг/расписаний/отчётов → соответствующие
   `/api/admin/*`.

Все формы передают CSRF-защиту через сессию (same-origin) и используют
`Content-Type: application/json`.

## Data Models

### Схема БД MySQL 8 (scripts/schema.sql)

Кодировка `utf8mb4_unicode_ci`. ER-диаграмма (упрощённо):

```mermaid
erDiagram
    roles ||--o{ users : has
    users ||--o| clients : extends
    users ||--o| masters : extends
    service_categories ||--o{ services : groups
    masters ||--o{ master_services : provides
    services ||--o{ master_services : offered_by
    masters ||--o{ schedules : has
    schedules ||--o{ time_slots : generates
    clients ||--o{ appointments : books
    masters ||--o{ appointments : assigned
    services ||--o{ appointments : about
    time_slots ||--o{ appointments : occupies
    appointments ||--o{ appointment_status_history : tracks
    reports ||--o{ report_items : contains
    archives ||--o{ archived_appointments : holds
```

**Таблицы (ключевые поля)**:

1. `roles(id PK, code VARCHAR(16) UNIQUE, name VARCHAR(64))` — фиксированные записи `admin`, `master`, `client`.
2. `permissions(id PK, code VARCHAR(64) UNIQUE, description VARCHAR(255))` — опциональный расширяемый справочник.
3. `role_permissions(role_id FK, permission_id FK, PK(role_id, permission_id))`.
4. `users(id PK, role_id FK, login VARCHAR(64) UNIQUE, password_hash VARCHAR(255), full_name VARCHAR(128), email VARCHAR(128) UNIQUE, phone VARCHAR(32) UNIQUE, is_active TINYINT(1) DEFAULT 1, created_at DATETIME)`.
5. `clients(user_id PK FK → users.id, birth_date DATE NULL, notes TEXT NULL)`.
6. `masters(user_id PK FK → users.id, specialization VARCHAR(128), bio TEXT NULL, is_active TINYINT(1) DEFAULT 1)`.
7. `service_categories(id PK, name VARCHAR(128) UNIQUE, sort_order INT DEFAULT 0)`.
8. `services(id PK, category_id FK, name VARCHAR(128), description TEXT, duration_min INT, base_price DECIMAL(10,2), is_active TINYINT(1) DEFAULT 1)`. CHECK `duration_min > 0 AND duration_min % 15 = 0`.
9. `master_services(master_id FK, service_id FK, PK(master_id, service_id))`.
10. `schedules(id PK, master_id FK, work_date DATE, start_time TIME, end_time TIME, slot_min INT, created_by FK → users.id, UNIQUE(master_id, work_date))`.
11. `time_slots(id PK, schedule_id FK, master_id FK, slot_date DATE, slot_start DATETIME, slot_end DATETIME, status ENUM('free','busy') DEFAULT 'free', INDEX(master_id, slot_start))`.
12. `appointments(id PK, client_id FK → users.id, master_id FK → users.id, service_id FK, start_at DATETIME, end_at DATETIME, status ENUM('Created','Confirmed','InService','Completed','Cancelled','Rescheduled','Archived'), base_price DECIMAL(10,2), actual_price DECIMAL(10,2) NULL, created_at DATETIME, updated_at DATETIME, INDEX(client_id, start_at), INDEX(master_id, start_at))`.
13. `appointment_time_slots(appointment_id FK, time_slot_id FK, PK(appointment_id, time_slot_id))` — связь N-к-M (услуга может занимать несколько подряд идущих слотов).
14. `appointment_status_history(id PK, appointment_id FK, from_status, to_status, changed_by FK → users.id, changed_at DATETIME, comment VARCHAR(255) NULL)`.
15. `reports(id PK, type ENUM('revenue','master_load','client_history'), date_from DATE, date_to DATE, client_id FK NULL, created_by FK → users.id, created_at DATETIME, total_amount DECIMAL(12,2) NULL)`.
16. `report_items(id PK, report_id FK, label VARCHAR(255), value_num DECIMAL(12,2), value_text VARCHAR(255), sort_order INT)`.
17. `archives(id PK, date_from DATE, date_to DATE, created_by FK → users.id, created_at DATETIME, UNIQUE KEY uq_period (date_from, date_to))`.
18. `archived_appointments(id PK, archive_id FK, source_appointment_id BIGINT, client_id, master_id, service_id, start_at, end_at, status_before, actual_price, payload JSON)`.
19. `visit_history_v` — VIEW над `appointments` со статусами `Completed`,
    `Cancelled`, `Archived` (может использоваться вместо отдельной таблицы).

### Доменные классы (src/models/)

Каждая модель — класс со статическими методами доступа к БД через пул `mysql2`.

**User.js**
- `findByLogin(login)`, `findById(id)`, `create({login, password_hash, role_id, full_name, email, phone})`, `deactivate(id)`.

**Client.js**
- `create(userId, {birth_date, notes})`, `findByUserId(userId)`.

**Master.js**
- `list({activeOnly})`, `findById(id)`, `findByService(serviceId)`,
  `attachService(masterId, serviceId)`, `detachService(masterId, serviceId)`.

**ServiceCategory.js**
- `list()`, `create({name})`, `findById(id)`.

**Service.js**
- `list({activeOnly, categoryId})`, `findById(id)`, `create({...})`, `update(id, {...})`, `deactivate(id)`.

**Schedule.js**
- `create(masterId, {date, start, end, slotMin, createdBy})` — в транзакции
  создаёт расписание и генерирует `time_slots`.
- `listByMaster(masterId, from, to)`, `remove(scheduleId)` — отклоняет при
  наличии связанных активных записей.

**TimeSlot.js**
- `freeForMaster(masterId, date, minDurationMin)` — возвращает свободные подряд
  идущие слоты, покрывающие минимум `minDurationMin`.
- `lockSlots(ids)` — в транзакции `SELECT ... FOR UPDATE` → проверяет, что все
  слоты `free` и принадлежат одному мастеру, одной дате, идут подряд; возвращает
  готовый набор или бросает `SlotUnavailableError`.
- `releaseSlots(ids)`.

**Appointment.js** (основной агрегат, реализует state machine)

```js
class Appointment {
  static create({ clientId, masterId, serviceId, timeSlotId }) { /* ... */ }
  static findById(id) { /* ... */ }
  static listForClient(clientId, filter) { /* ... */ }
  static listForMaster(masterId, filter) { /* ... */ }

  cancel(byUser) { /* Created|Confirmed|Rescheduled -> Cancelled */ }
  reschedule(byUser, newTimeSlotId) { /* Created|Confirmed|Rescheduled -> Rescheduled */ }
  setStatus(byUser, newStatus, { actualPrice } = {}) { /* guarded transition */ }
}

Appointment.ALLOWED_TRANSITIONS = {
  Created:     ['Confirmed', 'Cancelled', 'Rescheduled'],
  Confirmed:   ['InService',  'Cancelled', 'Rescheduled'],
  InService:   ['Completed'],
  Rescheduled: ['Confirmed', 'Cancelled'],
  Completed:   ['Archived'],
  Cancelled:   ['Archived'],
  Archived:    [],
};
```

**ServiceSession.js** (вспомогательная таблица / in-memory сущность — ведение
шага диаграммы «Сеанс обслуживания» может храниться как поле `session_state` в
`appointments` либо как отдельная сущность; выбран первый вариант для простоты).

**VisitHistory.js**
- `forClient(clientId, {from, to})` — выборка из `appointments` в статусах
  `Completed`, `Cancelled`, `Archived`.

**Report.js**
- `buildRevenue({from, to})` — агрегирующий SQL по `appointments` со статусом
  `Completed`, группировка по категории услуги.
- `buildMasterLoad({from, to})` — агрегирующий SQL по мастерам.
- `buildClientHistory({clientId, from, to})`.
- `persist(reportData)` — сохраняет в `reports` + `report_items`.
- `findById(id)`.
- `toCsv(report)` — сериализация в CSV UTF-8.

**Archive.js**
- `create({from, to, byUser})` — транзакция:
  1. SELECT записей в статусах `Completed`/`Cancelled` с датой в периоде, ранее
     не архивированных.
  2. Проверка пересечения с существующими архивами (`archives`).
  3. INSERT в `archives` + `archived_appointments` (копия с payload JSON).
  4. UPDATE `appointments.status = 'Archived'`.

### State Machines

**Жизненный цикл записи (Appointment, рис. 9 Документа 3):**

```mermaid
stateDiagram-v2
    [*] --> Created : client.create
    Created --> Confirmed : master/admin.setStatus
    Created --> Cancelled : client/admin.cancel
    Created --> Rescheduled : client/admin.reschedule
    Confirmed --> InService : master.setStatus
    Confirmed --> Cancelled : client/admin.cancel
    Confirmed --> Rescheduled : client/admin.reschedule
    InService --> Completed : master.setStatus (actualPrice)
    Rescheduled --> Confirmed : master/admin.setStatus
    Rescheduled --> Cancelled : client/admin.cancel
    Completed --> Archived : admin.archive(period)
    Cancelled --> Archived : admin.archive(period)
    Archived --> [*]
```

**Мастер записи (Организация записи, Документ 3):**

```mermaid
stateDiagram-v2
    [*] --> User_Authentication
    User_Authentication --> Service_Selecting : auth ok
    User_Authentication --> [*] : auth fail
    Service_Selecting --> Master_Selecting : service chosen
    Master_Selecting --> Time_Slot_Selecting : master chosen
    Master_Selecting --> Service_Selecting : back
    Time_Slot_Selecting --> Availability_Checking : slot chosen
    Time_Slot_Selecting --> Master_Selecting : back
    Availability_Checking --> Booking_Confirmation : free
    Availability_Checking --> Time_Slot_Selecting : busy
    Booking_Confirmation --> [*]
```

**Сеанс обслуживания:**

```mermaid
stateDiagram-v2
    [*] --> Session_Opening : setStatus(InService)
    Session_Opening --> Service_Execution
    Service_Execution --> Price_Calculation : master finishes
    Price_Calculation --> Payment : actualPrice entered
    Payment --> Session_Closing : payment recorded
    Session_Closing --> [*] : setStatus(Completed)
    Service_Execution --> Aborted : validation error
    Price_Calculation --> Aborted : invalid price
    Aborted --> [*]
```

**Формирование отчёта:**

```mermaid
stateDiagram-v2
    [*] --> Type_Selecting
    Type_Selecting --> Period_Setting : type chosen
    Period_Setting --> Data_Loading : period valid
    Period_Setting --> Type_Selecting : cancel
    Data_Loading --> Report_Building
    Report_Building --> Report_Display
    Report_Display --> Exporting : export csv
    Report_Display --> Type_Selecting : new report
    Report_Display --> [*] : finish
    Exporting --> [*]
```


## Correctness Properties

*Свойство — это характеристика или поведение, которое должно быть истинным во
всех допустимых исполнениях системы: формальное утверждение о том, что система
должна делать. Свойства служат мостом между человеко-читаемой спецификацией и
машинно-проверяемыми гарантиями корректности.*

Следующие свойства сформулированы на основе prework-анализа acceptance criteria и
консолидации дубликатов. Каждое свойство — универсально квантифицированное
утверждение, пригодное для property-based тестирования.

### Property 1: Регистрация клиента — round-trip и уникальность

*For any* валидной формы регистрации гостя, после успешного вызова
`POST /api/auth/register`: (a) пользователь с указанным логином существует в БД
со ролью `client`, (b) `bcrypt.compare(password, stored_hash)` возвращает
`true`, (c) любая последующая регистрация с тем же логином, email или телефоном
отклоняется и число пользователей не увеличивается.

**Validates: Requirements 1.2, 1.3**

### Property 2: Валидация входа отклоняет любое невалидное состояние

*For any* формы запроса, в которой нарушено хотя бы одно правило валидации
(длина пароля < 8, некорректный email/телефон, отрицательная цена, длительность
не кратна 15, `date_from > date_to`, `actual_price < 0`, незаполненное
обязательное поле), операция отклоняется с HTTP 400, ответ содержит описание
ошибок, а состояние БД после запроса совпадает с состоянием до запроса.

**Validates: Requirements 1.4, 4.5, 5.3, 9.5, 11.1, 11.2, 13.3**

### Property 3: Сессионный round-trip аутентификации

*For any* существующей активной учётной записи и её корректного пароля, цепочка
`POST /api/auth/login → GET /api/auth/me → POST /api/auth/logout → GET /api/auth/me`
возвращает последовательно: 200 + user, 200 + тот же user по id и role, 204,
401. Для неверного пароля или несуществующего логина ответ login — одинаковый
HTTP 401 с унифицированным сообщением, не раскрывающим, какое поле неверно.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

### Property 4: Матрица разграничения доступа

*For any* пары (пользователь с ролью R, защищённый endpoint E с требованием
роли R'), если R ≠ R' (в том числе R = `guest`), ответ сервера — 401 для
неаутентифицированного случая и 403 для несоответствия роли; никакое изменение
состояния БД не происходит. Для страничных маршрутов 401 заменяется на 302 на
`/auth/login`.

**Validates: Requirements 2.5, 2.6, 3.6, 6.6, 7.3, 8.3, 9.6, 10.3, 11.8, 13.5, 16.2**

### Property 5: Публичные каталоги показывают только активные сущности без ПД

*For any* состояния БД, ответы `GET /api/services`, `GET /api/masters`,
`GET /api/services/:id/masters` и страница `/masters/:id` включают только
сущности с `is_active = 1`, и ни один ответ не содержит поля `password_hash`,
email или телефон клиентов, не являющихся целью запроса.

**Validates: Requirements 3.2, 3.3, 3.4, 3.5, 13.6**

### Property 6: Категории и услуги — round-trip CRUD и сохранность истории

*For any* валидных параметров, после `create → read` данные совпадают; после
`update` существующие `appointments`, созданные до изменения, сохраняют исходные
`service_id` и `base_price`; после `delete` услуга помечена `is_active = 0`, но
все связанные `appointments` остаются в БД.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4**

### Property 7: Привязка мастера к услуге — уникальность и идемпотентность

*For any* пары (master_id, service_id), первый вызов `POST /api/admin/masters/:id/services`
создаёт связь и число строк `master_services` увеличивается ровно на 1; любой
последующий вызов с теми же параметрами отклоняется с 409 и число строк не
изменяется.

**Validates: Requirement 4.6**

### Property 8: Генерация расписания — покрытие, непрерывность, отклонение пересечений

*For any* корректного рабочего дня мастера `{date, start, end, slot_min}` (где
`(end - start)` кратно `slot_min`, `start < end`): (a) количество созданных
time_slots равно `(end - start) / slot_min`, (b) слоты идут подряд без зазоров и
перекрытий, (c) все слоты имеют статус `free`. *For any* второго вызова с
датой и мастером, временной интервал которого пересекается с уже существующим,
операция отклоняется, состояние БД не меняется. *For any* существующего
расписания: оно может быть удалено тогда и только тогда, когда не существует
активной записи (`Created`, `Confirmed`, `InService`), занимающей его слоты.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

### Property 9: Бронирование — корректность создания и обработка конфликта

*For any* валидного сценария (клиент, услуга, мастер с этой услугой, свободный
слот достаточной длительности), после `POST /api/appointments`: (a) создана
запись со статусом `Created`, (b) `appointment.end_at - appointment.start_at`
равна `service.duration_min`, (c) все использованные time_slots имеют статус
`busy`, (d) `/api/services/:id/masters` возвращает только мастеров со связью
`Master_Service`, а `/api/masters/:id/slots?date=...&service_id=...` возвращает
только свободные слоты текущего мастера на указанную дату, длительности не
меньше `service.duration_min`. *For any* сценария, где выбранный слот уже
`busy`, запрос отклоняется с 409 и состояние БД не меняется.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.7**

### Property 10: State machine записи — единая матрица допустимых переходов

*For any* пары `(from_status, to_status) ∈ Appointment_Status × Appointment_Status`
и любой роли вызывающего, переход разрешён тогда и только тогда, когда
`(from, to) ∈ ALLOWED_TRANSITIONS` и роль уполномочена на этот переход:
- `Created → {Confirmed (master/admin), Cancelled (client/admin), Rescheduled (client/admin)}`,
- `Confirmed → {InService (master), Cancelled, Rescheduled}`,
- `InService → {Completed (master)}`,
- `Rescheduled → {Confirmed, Cancelled}`,
- `Completed → {Archived (admin)}`,
- `Cancelled → {Archived (admin)}`,
- `Archived → ∅`.
Любой переход вне этой матрицы отклоняется, состояние записи и слотов не
меняется, в `appointment_status_history` новая строка не добавляется.

**Validates: Requirements 7.4, 7.6, 8.4, 9.2, 9.3, 9.7, 12.3**

### Property 11: Перенос — инвариант числа занятых слотов

*For any* записи в статусе `Created`, `Confirmed` или `Rescheduled` и любого
свободного целевого слота подходящей длительности, после успешного переноса:
(a) старые слоты становятся `free`, (b) новые слоты становятся `busy`, (c)
суммарное число `busy`-слотов у мастера не изменяется, (d) статус записи —
`Rescheduled`, (e) запись в `appointment_status_history` создана. *For any*
случая, когда целевой слот недоступен, перенос отклоняется и состояние БД не
меняется.

**Validates: Requirements 7.1, 7.2, 7.5**

### Property 12: Отмена освобождает слоты и перемещает запись в историю

*For any* записи в статусе `Created`, `Confirmed` или `Rescheduled`, после
отмены: (a) статус записи — `Cancelled`, (b) все связанные time_slots имеют
статус `free`, (c) запись присутствует в `/api/appointments/mine?status=history`
и отсутствует в `/api/appointments/mine?status=active`.

**Validates: Requirements 8.1, 8.2, 8.5**

### Property 13: Завершение сеанса — сохранение актуальной стоимости

*For any* записи в статусе `InService` и любого `actual_price ≥ 0`, после
`setStatus('Completed', { actual_price })`: запись имеет статус `Completed`,
`appointments.actual_price` равно переданному значению, время завершения
зафиксировано в `appointment_status_history`. *For any* `actual_price < 0` или
нечислового значения переход отклоняется (состояние `Aborted`), запись остаётся
в `InService`, `actual_price` не меняется.

**Validates: Requirements 9.4, 9.5**

### Property 14: Видимость записей ограничена принадлежностью

*For any* клиента C, `/api/appointments/mine` возвращает подмножество записей
`appointments`, где `client_id = C.user_id`. *For any* мастера M,
`/account/master` отображает подмножество записей, где `master_id = M.user_id`.
*For any* записи, возвращаемой через `VisitHistory`, её статус принадлежит
множеству `{Completed, Cancelled, Archived}`.

**Validates: Requirements 9.1, 10.1, 10.2, 10.4**

### Property 15: Отчёт revenue — model-based равенство с эталоном

*For any* набора завершённых записей и периода `[from, to]`, значение
`report.total_amount`, вычисленное `Report.buildRevenue({from, to})`, равно
`Σ appointment.actual_price` по всем записям со статусом `Completed`,
`start_at.date ∈ [from, to]` в референсной (прямолинейной) реализации на тех же
данных.

**Validates: Requirement 11.3**

### Property 16: Отчёт master_load — model-based равенство агрегатов по мастерам

*For any* набора завершённых записей и периода, результат
`Report.buildMasterLoad({from, to})` для каждого мастера совпадает с
референсной группировкой: количество `Completed`-записей, суммарная длительность
и суммарная `actual_price` равны поэлементно.

**Validates: Requirement 11.4**

### Property 17: Отчёт client_history — полнота и принадлежность клиенту

*For any* `clientId` и периода `[from, to]`, все строки, возвращаемые
`Report.buildClientHistory({clientId, from, to})`, имеют `client_id = clientId`,
`start_at.date ∈ [from, to]`, и множество строк равно (по мультимножеству)
записям этого клиента в указанном периоде в исходной БД.

**Validates: Requirement 11.5**

### Property 18: Отчёт — round-trip persist → findById

*For any* сформированного отчёта `R`, после `persist(R)` вызов
`Report.findById(R.id)` возвращает отчёт, эквивалентный `R` по полям
`type, date_from, date_to, client_id, total_amount` и мультимножеству
`report_items`.

**Validates: Requirement 11.6**

### Property 19: Экспорт CSV — round-trip сериализации

*For any* отчёта `R`, `parseCsv(Report.toCsv(R))` возвращает коллекцию строк,
эквивалентную `R.items`, включая UTF-8-символы в названиях услуг и ФИО.
Декодирование сохраняет порядок строк.

**Validates: Requirement 11.7**

### Property 20: Архивирование — round-trip копии и отказ при пересечении

*For any* периода `[from, to]` и множества записей в статусах `Completed` или
`Cancelled` с `start_at.date ∈ [from, to]`, после `Archive.create`: (a) каждая
такая запись имеет статус `Archived`, (b) в `archived_appointments` создана
строка с `source_appointment_id`, равным исходному id, и `payload`, из которого
восстанавливаются все поля исходной записи (`client_id, master_id, service_id,
start_at, end_at, actual_price, status_before`). *For any* второго вызова
`Archive.create({from', to'})`, где `[from', to']` пересекается с ранее
сохранённым периодом, операция отклоняется с 409, состояние БД не меняется.

**Validates: Requirements 12.1, 12.2, 12.4**

### Property 21: Формат bcrypt-хэша и cost ≥ 10

*For any* сохранённого пользователя `password_hash` соответствует регулярному
выражению `^\$2[aby]\$(1[0-9]|[2-9][0-9])\$[./A-Za-z0-9]{53}$` (префикс
`$2a`/`$2b`/`$2y`, двузначный cost ≥ 10, 53 символа тела).

**Validates: Requirement 13.1**

### Property 22: Устойчивость к SQL-инъекциям в строковых полях

*For any* строки `s`, содержащей один или более символов из `{', ", ;, --, \n}`,
переданной в любое строковое поле формы (login, full_name, search query,
service name), сервер отвечает либо 400 (если нарушена валидация формата), либо
2xx/409 с сохранением `s` как данных (не выполнением как SQL); в обоих случаях
структура других таблиц БД остаётся неизменной.

**Validates: Requirement 13.4**

### Property 23: REST /api всегда отвечает JSON

*For any* HTTP-запроса к пути `/api/**`, ответ имеет заголовок `Content-Type`,
начинающийся с `application/json`, и тело является валидным JSON. В случае
ошибки JSON соответствует схеме `{error: string, message: string, details?: any}`
и не содержит stack trace.

**Validates: Requirements 14.5, 16.3, 16.4**

### Property 24: Несуществующие маршруты — 404

*For any* HTTP-пути, не соответствующего ни одному зарегистрированному маршруту
(ни страничному, ни `/api/*`), сервер отвечает 404; для страниц рендерится
`errors/404.pug`, для `/api/**` — JSON `{error: "not_found", message: ...}`.

**Validates: Requirement 16.1**

## Error Handling

### Классификация ошибок

| Код  | Тип             | Когда возникает                                                 | Обработчик                        |
| ---- | --------------- | --------------------------------------------------------------- | --------------------------------- |
| 400  | ValidationError | Нарушена валидация полей (длина, формат, диапазон, ENUM)        | `next(new ValidationError(...))`  |
| 401  | AuthError       | Неверные credentials, отсутствует сессия на `/api`              | `requireAuth`                     |
| 403  | ForbiddenError  | Роль не соответствует требуемой; операция над чужим ресурсом    | `requireRole`                     |
| 404  | NotFoundError   | Ресурс отсутствует, несуществующий маршрут                      | middleware 404                    |
| 409  | ConflictError   | Слот занят, пересечение расписаний, недопустимый переход статуса, дубль связи, пересечение периодов архива | доменная логика |
| 500  | InternalError   | Необработанное исключение, ошибка подключения к БД              | глобальный error handler          |

### Доменные исключения (src/errors/)

```js
class AppError extends Error { /* httpStatus, code, details */ }
class ValidationError extends AppError { /* httpStatus=400 */ }
class AuthError extends AppError { /* 401 */ }
class ForbiddenError extends AppError { /* 403 */ }
class NotFoundError extends AppError { /* 404 */ }
class ConflictError extends AppError { /* 409 */ }
class SlotUnavailableError extends ConflictError { /* code: 'slot_unavailable' */ }
class InvalidTransitionError extends ConflictError { /* code: 'invalid_transition' */ }
```

### Глобальный обработчик

1. Если `err instanceof AppError`, отправить соответствующий HTTP-код:
   - для `/api/**` — `res.json({ error: err.code, message: err.message, details: err.details })`;
   - для страниц — рендер `errors/<status>.pug`.
2. Иначе логировать через `morgan`/`console.error` и отправить 500 (для `/api` —
   JSON `{error: 'internal_error', message: 'Internal Server Error'}`; для
   страниц — `errors/500.pug` без stack trace).

### Транзакционная целостность

Операции, затрагивающие несколько таблиц (создание записи, перенос, отмена,
архивирование, генерация расписания), выполняются в MySQL-транзакциях (`BEGIN;
... COMMIT; ROLLBACK ON ERROR`) с блокировкой затронутых строк
`SELECT ... FOR UPDATE`, чтобы обеспечить выполнение Properties 8, 9, 11, 12, 20
при конкурентных запросах.

## Testing Strategy

Применяется двухуровневый подход: unit-тесты для конкретных примеров и
property-based тесты для универсальных свойств, сформулированных в секции
Correctness Properties.

### Инструменты

- **Mocha** — основной раннер (`npm test`, конфиг в `package.json`).
- **Chai** — assertions.
- **Supertest** — HTTP-тестирование Express-приложения (без запуска на порту).
- **fast-check** — property-based testing для Node.js. Добавляется как
  `devDependencies`. Нативная интеграция с Mocha через функции
  `fc.assert(fc.asyncProperty(...))`.
- Тестовая БД — отдельная схема MySQL (например, `salon_test`), очищаемая
  `TRUNCATE` в `beforeEach`; конфигурация через `.env.test`.

### Конфигурация property-тестов

Каждый property-тест:
- выполняется минимум **100 итераций** (`fc.assert(..., { numRuns: 100 })`);
- снабжён комментарием-тегом вида
  `// Feature: salon-management-system, Property N: <текст свойства>`;
- одному свойству из дизайна соответствует один property-тест.

### Структура тестов

```
tests/
  helpers/
    db.js            # truncate-reset тестовой БД, seed минимума (роли)
    factories.js     # fc.Arbitrary для User/Client/Master/Service/...
    app.js           # создание supertest-instance
  models/
    Appointment.test.js  # Property 10, Property 13 (state machine, actualPrice)
    Schedule.test.js     # Property 8 (генерация слотов)
    Report.test.js       # Properties 15, 16, 17, 18, 19
    Archive.test.js      # Property 20
  api/
    auth.test.js         # Properties 1, 2, 3, 21
    access.test.js       # Property 4 (матрица ролей), Property 22 (SQL injection), Property 24 (404)
    catalog.test.js      # Properties 5, 6, 7
    booking.test.js      # Properties 9, 11, 12, 14
    reports.test.js      # Properties 15–19
    api-format.test.js   # Property 23 (JSON shape)
```

### Примеры unit-тестов (EXAMPLE/SMOKE)

- Наличие трёх ролей после миграции (SMOKE, Req 1.1).
- Seed создаёт пользователей admin/admin123 и др. (SMOKE, Req 15.3).
- Страница `/` возвращает 200 с ключевыми блоками (EXAMPLE, Req 3.1).
- Set-Cookie содержит HttpOnly после логина (SMOKE, Req 2.7, 13.2).
- `GET /` и `GET /appointments/:id` рендерят ключевые блоки (EXAMPLE, Req 6.7).

### Пример настройки property-теста (ориентир)

```js
// Feature: salon-management-system, Property 8: Генерация расписания
const fc = require('fast-check');
describe('Schedule slot generation', () => {
  it('покрывает интервал непрерывно и без пересечений', async () => {
    await fc.assert(
      fc.asyncProperty(genScheduleInput(), async (input) => {
        const { schedule, slots } = await Schedule.create(input);
        expect(slots.length).to.equal(
          minutesBetween(input.start, input.end) / input.slot_min
        );
        expect(slots.every(s => s.status === 'free')).to.be.true;
        expect(isContiguous(slots)).to.be.true;
      }),
      { numRuns: 100 }
    );
  });
});
```

### CI / локальный запуск

- `npm test` выполняет все тесты; тестовый профиль `.env.test` задаёт
  параметры подключения к изолированной БД.
- Перед прогоном: `npm run db:migrate` с переменной `DB_NAME=salon_test`.
- Property-тесты не должны превышать ~5 секунд на свойство при 100 итерациях за
  счёт мокирования тяжёлых операций (`Archive.create` работает с батчами).
