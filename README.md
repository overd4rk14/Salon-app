# АИС «Салон-парикмахерская»

Автоматизированная информационная система управления деятельностью
салона-парикмахерской: каталог услуг и категорий, профили мастеров и их
расписания, онлайн-запись клиентов, личные кабинеты (клиент / мастер /
администратор), отчёты по выручке и загрузке мастеров, архив записей за
отчётный период.

Реализована в соответствии с проектной документацией (Документы 1, 2, 3, 3+):
варианты использования, диаграммы концептуальных и программных классов,
диаграммы состояний (жизненный цикл записи
`Created → Confirmed → InService → Completed`,
`Cancelled`, `Rescheduled`, `Archived`).

Полное техническое описание — в папке спеки
[`.kiro/specs/salon-management-system/`](.kiro/specs/salon-management-system/):

- [`requirements.md`](.kiro/specs/salon-management-system/requirements.md) —
  функциональные и нефункциональные требования в формате EARS.
- [`design.md`](.kiro/specs/salon-management-system/design.md) — архитектура,
  модели данных, REST-контракты, state machine.
- [`tasks.md`](.kiro/specs/salon-management-system/tasks.md) — план реализации
  с отметками выполнения.

## Стек

- **Backend:** Node.js 18+, Express, MVC, `express-session`, `bcryptjs`,
  `mysql2/promise`.
- **Шаблоны:** Pug (server-side rendering).
- **Frontend:** HTML / CSS / JavaScript / **jQuery** (AJAX-запросы к REST API,
  возвращающему JSON).
- **БД:** MySQL 8 (DDL — `scripts/schema.sql`).
- **Тесты:** Mocha + Chai + Supertest.

## Структура проекта (MVC)

```
src/
  app.js              # bootstrap Express, middleware, роутинг, обработка ошибок
  config/             # чтение .env, mysql2 pool, withTransaction
  errors/             # доменные классы ошибок (Validation, NotFound, ...)
  middleware/auth.js  # requireAuth / requireRole (контроль доступа по ролям)
  models/             # User, Client, Master, ServiceCategory, Service,
                      # Schedule, TimeSlot, Appointment, Report, Archive
  controllers/        # auth, home, service, master, appointment, account, admin
  routes/
    index.js          # страничные маршруты (Pug)
    api.js            # REST API (JSON)
  utils/validators.js # общие валидаторы входа (ID, email, phone, ...)
  views/              # Pug-шаблоны (layout, home, auth, services, masters,
                      # appointments, account, admin)
public/
  css/styles.css      # стили web-клиента
  js/app.js           # клиентский jQuery + AJAX
scripts/
  schema.sql          # DDL схемы БД
  migrate.js          # применение schema.sql
  seed.js             # демо-данные (роли, пользователи, услуги, расписания)
tests/
  smoke/              # Mocha-тесты, не требуют MySQL
```

## Установка и запуск

### 1. Подготовка MySQL

```bash
sudo apt-get install -y mysql-server
sudo service mysql start
sudo mysql <<'SQL'
CREATE DATABASE IF NOT EXISTS salon CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'salon'@'localhost' IDENTIFIED BY 'salonpass';
GRANT ALL PRIVILEGES ON salon.* TO 'salon'@'localhost';
FLUSH PRIVILEGES;
SQL
```

### 2. Установка зависимостей и конфигурация

```bash
npm install
cp .env.example .env    # при необходимости отредактируйте параметры подключения
```

### 3. Схема и демо-данные

```bash
npm run db:migrate      # применяет scripts/schema.sql
npm run db:seed         # добавляет роли, пользователей, услуги, расписания
```

### 4. Запуск сервера

```bash
npm start               # http://localhost:3000
# или с авто-рестартом:
npm run dev
```

### 5. Тесты

```bash
npm test                # mocha "tests/**/*.test.js"
```

## Демо-учётные записи

| Логин   | Пароль    | Роль          |
| ------- | --------- | ------------- |
| admin   | admin123  | Администратор |
| ivanov  | master123 | Мастер        |
| petrova | master123 | Мастер        |
| client1 | client123 | Клиент        |
| client2 | client123 | Клиент        |

## Страничные маршруты

Определены в [`src/routes/index.js`](src/routes/index.js). Страницы рендерятся
Pug-шаблонами и используются как контейнеры для клиентских AJAX-скриптов.

| Метод    | URL                  | Доступ  | Описание                                                   |
| -------- | -------------------- | ------- | ---------------------------------------------------------- |
| GET      | `/`                  | все     | Главная (обзор салона, CTA на запись)                      |
| GET      | `/auth/login`        | гость   | Форма входа                                                |
| POST     | `/auth/login`        | гость   | Обработка формы входа (fallback без JS)                    |
| GET      | `/auth/register`     | гость   | Форма регистрации клиента                                  |
| POST     | `/auth/register`     | гость   | Обработка регистрации (fallback)                           |
| GET/POST | `/auth/logout`       | все     | Выход и редирект на `/`                                    |
| GET      | `/services`          | все     | Каталог услуг с фильтром по категории                      |
| GET      | `/services/:id`      | все     | Детальная страница услуги                                  |
| GET      | `/masters`           | все     | Список мастеров                                            |
| GET      | `/masters/:id`       | все     | Профиль мастера и его услуги                               |
| GET      | `/appointments/new`  | client  | Wizard записи: услуга → мастер → дата → слот               |
| GET      | `/account`           | client  | Личный кабинет клиента (активные записи, история, отмена)  |
| GET      | `/account/master`    | master  | Личный кабинет мастера (расписание, смена статусов)        |
| GET      | `/admin`             | admin   | Административная панель (обзор)                            |
| GET      | `/admin/services`    | admin   | Управление категориями, услугами, привязками мастер↔услуга |
| GET      | `/admin/reports`     | admin   | Построение отчётов и выгрузка CSV                          |

## REST API (JSON)

Определён в [`src/routes/api.js`](src/routes/api.js). Все ответы —
`application/json`. Формат ошибок:
`{ "error": { "code": "<CODE>", "message": "..." } }`.

### Аутентификация

| Метод | URL                    | Доступ | Описание                                 |
| ----- | ---------------------- | ------ | ---------------------------------------- |
| POST  | `/api/auth/register`   | гость  | Регистрация клиента                      |
| POST  | `/api/auth/login`      | гость  | Вход (логин/пароль), создание сессии     |
| POST  | `/api/auth/logout`     | все    | Завершение сессии                        |
| GET   | `/api/auth/me`         | все    | Текущий пользователь и его роль          |

### Каталог (публичный)

| Метод | URL                                          | Описание                                |
| ----- | -------------------------------------------- | --------------------------------------- |
| GET   | `/api/services`                              | Список услуг (фильтр `?category_id=`)   |
| GET   | `/api/services/categories`                   | Справочник категорий                    |
| GET   | `/api/services/:id`                          | Одна услуга                             |
| GET   | `/api/services/:id/masters`                  | Мастера, оказывающие данную услугу      |
| GET   | `/api/masters`                               | Список активных мастеров                |
| GET   | `/api/masters/:id`                           | Профиль мастера                         |
| GET   | `/api/masters/:id/slots?date=YYYY-MM-DD`     | Свободные слоты мастера на дату         |

### Записи

| Метод | URL                                     | Доступ       | Описание                                                           |
| ----- | --------------------------------------- | ------------ | ------------------------------------------------------------------ |
| POST  | `/api/appointments`                     | client       | Создать запись `{ service_id, master_id, time_slot_id }`           |
| GET   | `/api/appointments/mine`                | client/master| Свои записи (активные + история)                                   |
| POST  | `/api/appointments/:id/cancel`          | client/admin | Отмена записи                                                      |
| POST  | `/api/appointments/:id/reschedule`      | client/admin | Перенос `{ time_slot_id }`                                         |
| POST  | `/api/appointments/:id/status`          | master/admin | Смена статуса (`Confirmed`, `InService`, `Completed`, `Cancelled`) |

### Админ — категории услуг

| Метод  | URL                                   | Описание              |
| ------ | ------------------------------------- | --------------------- |
| POST   | `/api/admin/service-categories`       | Создать категорию     |
| PUT    | `/api/admin/service-categories/:id`   | Обновить категорию    |
| DELETE | `/api/admin/service-categories/:id`   | Удалить категорию     |

### Админ — услуги

| Метод  | URL                         | Описание                   |
| ------ | --------------------------- | -------------------------- |
| POST   | `/api/admin/services`       | Создать услугу             |
| PUT    | `/api/admin/services/:id`   | Обновить услугу            |
| DELETE | `/api/admin/services/:id`   | Архивировать (деактивировать) услугу |

### Админ — привязки «мастер ↔ услуга»

| Метод  | URL                                                 | Описание                |
| ------ | --------------------------------------------------- | ----------------------- |
| POST   | `/api/admin/masters/:id/services`                   | Привязать услугу        |
| DELETE | `/api/admin/masters/:id/services/:serviceId`        | Отвязать услугу         |

### Админ — пользователи

| Метод | URL                                    | Описание                                    |
| ----- | -------------------------------------- | ------------------------------------------- |
| POST  | `/api/admin/users`                     | Создать пользователя (мастера/администратора)|
| POST  | `/api/admin/users/:id/deactivate`      | Деактивировать учётную запись               |

### Админ — расписания

| Метод  | URL                                       | Описание                                       |
| ------ | ----------------------------------------- | ---------------------------------------------- |
| POST   | `/api/admin/masters/:id/schedule`         | Добавить расписание мастера (дата, смена)      |
| DELETE | `/api/admin/schedule/:id`                 | Удалить расписание (если нет активных записей) |

### Админ — отчёты

| Метод | URL                                      | Описание                                                          |
| ----- | ---------------------------------------- | ----------------------------------------------------------------- |
| POST  | `/api/admin/reports`                     | Сформировать отчёт (`revenue`, `master_load`, `client_history`)   |
| GET   | `/api/admin/reports/:id`                 | Получить сохранённый отчёт (метаданные + позиции)                 |
| GET   | `/api/admin/reports/:id/export`          | Экспорт в CSV                                                     |

### Админ — архивы

| Метод | URL                              | Описание                                                        |
| ----- | -------------------------------- | --------------------------------------------------------------- |
| POST  | `/api/admin/archives`            | Создать архив за период (переносит завершённые/отменённые)      |
| GET   | `/api/admin/archives`            | Список архивов                                                  |
| GET   | `/api/admin/archives/:id`        | Подробности архива                                              |

## Тестирование

Команда `npm test` запускает Mocha по шаблону `tests/**/*.test.js`.
Smoke-тесты в `tests/smoke/` не требуют MySQL и выполняются за секунды:

- `module-loading.test.js` — `require()` всех моделей, контроллеров и
  middleware отрабатывает без ошибок.
- `validators.test.js` — покрывает `src/utils/validators.js` (ID, email,
  телефон, положительные числа).
- `appointment-state-machine.test.js` — корректность матрицы
  `Appointment.ALLOWED_TRANSITIONS`.
- `report-csv.test.js` — сериализация отчёта в CSV (экранирование
  кавычек/запятых/переводов строки).
- `api-errors.test.js` — единый формат ошибок API
  `{ error: { code, message } }`.

## Соответствие проектной документации

| Документ                                 | Реализация                                                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Документ 1** — постановка задачи, роли | Таблицы `roles`, `permissions`, `role_permissions`, `users`, `clients`, `masters` (`scripts/schema.sql`). Middleware `requireAuth` / `requireRole` в `src/middleware/auth.js`. Базовый бизнес-процесс: регистрация → запись → выполнение сеанса → отчёт. |
| **Документ 2** — варианты использования  | Все 8 сценариев (регистрация, аутентификация, просмотр каталога, запись, перенос, отмена, смена статуса, формирование отчёта) — контроллеры `authController`, `serviceController`, `masterController`, `appointmentController`, `accountController`, `adminController` и соответствующие маршруты в `src/routes/{index,api}.js`. |
| **Документ 3** — диаграммы классов       | Пакеты «Пользователи», «Услуги», «Записи», «Отчёты и архив» → модели в `src/models/` (`User`, `Client`, `Master`, `ServiceCategory`, `Service`, `Schedule`, `TimeSlot`, `Appointment`, `Report`, `Archive`). Инварианты state machine зафиксированы в `Appointment.ALLOWED_TRANSITIONS`. |
| **Документ 3+** — диаграммы состояний    | Жизненный цикл записи (рис. 9) реализован методами `Appointment.create / setStatus / cancel / reschedule / complete / archive`; каждый переход пишется в `appointment_status_history` для аудита.                                                      |
