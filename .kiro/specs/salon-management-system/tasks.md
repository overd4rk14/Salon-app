# Implementation Plan: АИС «Салон-парикмахерская»

## Overview

План реализации следует схеме «снизу вверх»: сначала конфигурация и БД, далее
модели → middleware → контроллеры auth → публичные страницы → клиентский сценарий
записи → сеанс мастера → админ-панель → отчёты → архиватор → фронтенд и обработка
ошибок → тесты. Каждая задача оперирует конкретными файлами и ссылается на
требования и свойства из `design.md`. Тестовые подзадачи снабжены меткой `*` —
они опциональны для быстрого MVP, но рекомендуются для соответствия Correctness
Properties. Технологический стек: Node.js 18+, Express, Pug, MySQL 8, mysql2,
bcryptjs, express-session, jQuery + AJAX на клиенте, Mocha + Chai + Supertest
+ fast-check для тестов.

## Tasks

- [x] 1. Базовая конфигурация приложения и подключение к БД
  - Отредактировать `src/config/index.js`: читать `DB_HOST`, `DB_PORT`,
    `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `SESSION_SECRET`, `PORT`, `NODE_ENV`
    из `.env` через `dotenv`.
  - Отредактировать `src/config/db.js`: создать `mysql2/promise` pool с
    параметрами из config; экспортировать `pool` и helper `withTransaction`.
  - Обновить `src/app.js`: `express.json`, `express.urlencoded`,
    `express.static('public')`, `morgan('dev')`, `express-session` с
    `cookie: { httpOnly: true }`, `connect-flash`, `res.locals.user`, подключить
    роутеры из `src/routes/index.js` и `src/routes/api.js`, глобальный
    обработчик 404/500.
  - Создать `.env.example` с перечнем переменных (если отсутствует).
  - _Requirements: 13.2, 14.1, 14.2, 14.3, 14.5, 15.1, 16.3, 16.4_

- [x] 2. Схема БД и миграции
  - [x] 2.1 Написать DDL в `scripts/schema.sql`
    - Создать таблицы `roles`, `permissions`, `role_permissions`, `users`,
      `clients`, `masters`, `service_categories`, `services`, `master_services`,
      `schedules`, `time_slots`, `appointments`, `appointment_time_slots`,
      `appointment_status_history`, `reports`, `report_items`, `archives`,
      `archived_appointments` согласно разделу Data Models в `design.md`.
    - Добавить ENUM `status` в `appointments` со значениями `Created`,
      `Confirmed`, `InService`, `Completed`, `Cancelled`, `Rescheduled`,
      `Archived`.
    - Добавить ENUM `status` в `time_slots` со значениями `free`, `busy`.
    - Добавить ENUM `type` в `reports` со значениями `revenue`, `master_load`,
      `client_history`.
    - Расставить FK с `ON DELETE RESTRICT`/`CASCADE`, индексы
      `(master_id, slot_start)`, `(client_id, start_at)`, `(master_id, start_at)`.
    - Создать VIEW `visit_history_v` над `appointments`.
    - _Requirements: 1.1, 4.1, 4.2, 5.1, 6.1, 11.1, 12.1_
  - [x] 2.2 Реализовать `scripts/migrate.js`
    - Подключиться к MySQL, разбить `schema.sql` на statements, выполнить по
      порядку, завершить процесс кодом 0/1.
    - _Requirements: 15.1_
  - [x] 2.3 Реализовать `scripts/seed.js`
    - Вставить роли `admin`, `master`, `client`.
    - Создать пользователей `admin/admin123`, `ivanov/master123`,
      `petrova/master123`, `client1/client123`, `client2/client123` с
      bcrypt-хэшами (cost ≥ 10).
    - Создать 3–4 категории и ≥ 8 услуг с валидными `duration_min`
      (кратно 15) и `base_price`.
    - Привязать каждого мастера к 4–5 услугам.
    - Сгенерировать расписания обоих мастеров на 14 дней вперёд (10:00–18:00,
      slot_min = 30).
    - _Requirements: 15.2, 15.3_
  - [ ]* 2.4 Smoke-тест миграции и seed
    - `tests/smoke/bootstrap.test.js`: прогонять migrate + seed на отдельной
      тестовой БД, проверять наличие демо-учёток и ≥ 8 услуг.
    - _Requirements: 15.1, 15.2, 15.3_

- [x] 3. Доменные исключения и утилиты
  - Создать `src/errors/index.js` с классами `AppError`, `ValidationError`,
    `AuthError`, `ForbiddenError`, `NotFoundError`, `ConflictError`,
    `SlotUnavailableError`, `InvalidTransitionError` согласно разделу
    Error Handling.
  - Создать `src/utils/validators.js`: `validateEmail`, `validatePhone`,
    `validatePassword`, `isPositiveInt`, `isSlotStep15`, утилиты форматирования.
  - _Requirements: 13.3, 14.6, 16.4_

- [x] 4. Модель User, Client, Master
  - [x] 4.1 Реализовать `src/models/User.js`
    - Методы: `findByLogin`, `findById`, `create({login, password, role_id,
      full_name, email, phone})` (хэширует пароль bcrypt, cost 12),
      `deactivate(id)`, `verifyPassword(user, password)`.
    - _Requirements: 1.2, 1.3, 1.5, 1.7, 2.1, 13.1_
  - [x] 4.2 Реализовать `src/models/Client.js`
    - Методы: `create(userId, {birth_date, notes})`, `findByUserId(userId)`.
    - _Requirements: 1.2, 1.5_
  - [x] 4.3 Реализовать `src/models/Master.js`
    - Методы: `list({activeOnly})`, `findById`, `findByService(serviceId)`,
      `create(userId, {specialization, bio})`, `attachService`,
      `detachService`, `listServices(masterId)`.
    - _Requirements: 1.6, 4.6, 6.2_
  - [ ]* 4.4 Property-тесты моделей пользователей
    - **Property 1: Регистрация клиента — round-trip и уникальность**
    - **Property 21: Формат bcrypt-хэша и cost ≥ 10**
    - **Validates: Requirements 1.2, 1.3, 13.1**

- [x] 5. Middleware аутентификации и разграничения доступа
  - Реализовать `src/middleware/auth.js`:
    - `requireAuth(req, res, next)` — 401 (JSON) для `/api`, редирект на
      `/auth/login` для страниц.
    - `requireRole(role)` — принимает строку или массив; 403 (JSON) для `/api`,
      рендер `errors/403.pug` для страниц.
    - Helper `attachUserToLocals`.
  - _Requirements: 2.5, 2.6, 13.5, 16.2_
  - [ ]* 5.1 Property-тест матрицы доступа
    - **Property 4: Матрица разграничения доступа**
    - **Validates: Requirements 2.5, 2.6, 3.6, 6.6, 7.3, 8.3, 9.6, 10.3, 11.8, 13.5, 16.2**

- [x] 6. Контроллер и маршруты аутентификации
  - [x] 6.1 Реализовать `src/controllers/authController.js`
    - `register(req, res)` — валидация полей, проверка уникальности, создание
      `User` + `Client`, автологин.
    - `login(req, res)` — проверка пароля через bcrypt, запись в `req.session`.
    - `logout(req, res)` — `req.session.destroy`.
    - `me(req, res)` — возвращает текущего пользователя или 401.
    - `showLogin`, `showRegister` — рендер Pug.
    - _Requirements: 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 13.6_
  - [x] 6.2 Подключить маршруты в `src/routes/index.js` и `src/routes/api.js`
    - Страницы: `GET/POST /auth/login`, `GET/POST /auth/register`,
      `POST /auth/logout`.
    - API: `POST /api/auth/register`, `POST /api/auth/login`,
      `POST /api/auth/logout`, `GET /api/auth/me`.
    - _Requirements: 2.1, 2.3, 2.4, 14.5_
  - [x] 6.3 Создать Pug-формы `src/views/auth/login.pug`,
        `src/views/auth/register.pug`
    - Формы на HTML+Pug, отправка как `application/json` через
      `public/js/app.js` (AJAX) либо традиционным POST-редиректом для no-JS.
    - _Requirements: 2.1, 14.4_
  - [ ]* 6.4 Property-тесты auth
    - **Property 2: Валидация форм регистрации — любое невалидное состояние отклоняется**
    - **Property 3: Сессионный round-trip аутентификации**
    - **Validates: Requirements 1.4, 2.1, 2.2, 2.3, 2.4**

- [x] 7. Модели каталога: ServiceCategory, Service, MasterService
  - [x] 7.1 Реализовать `src/models/ServiceCategory.js`
    - Методы: `list`, `findById`, `create({name, sort_order})`.
    - _Requirements: 4.1_
  - [x] 7.2 Реализовать `src/models/Service.js`
    - Методы: `list({activeOnly, categoryId})`, `findById`, `create({...})`,
      `update(id, {...})`, `deactivate(id)`; в `create`/`update` валидация
      `duration_min > 0 && duration_min % 15 === 0`, `base_price >= 0`.
    - _Requirements: 4.2, 4.3, 4.4, 4.5_
  - [ ]* 7.3 Property-тесты каталога
    - **Property 6: Категории и услуги — round-trip CRUD и сохранность истории**
    - **Property 2: Валидация отвергает невалидные услуги**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

- [x] 8. Публичные страницы и REST каталога
  - [x] 8.1 Реализовать `src/controllers/homeController.js`, `serviceController.js`, `masterController.js`
    - `homeController.home` — рендер `home.pug` со списком категорий.
    - `serviceController.list/detail` — страница и REST `/api/services`,
      `/api/services/categories`, `/api/services/:id`,
      `/api/services/:id/masters`.
    - `masterController.list/detail` — страница и REST `/api/masters`,
      `/api/masters/:id`, `/api/masters/:id/slots?date&service_id`.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 6.2, 6.3, 13.6_
  - [x] 8.2 Pug-шаблоны
    - `src/views/layout.pug` — общий layout с шапкой (логин/кабинет/админ).
    - `src/views/home.pug`, `src/views/services/list.pug`,
      `src/views/services/detail.pug`, `src/views/masters/list.pug`,
      `src/views/masters/detail.pug`.
    - Обновить `public/css/styles.css` — базовая типографика, сетка карточек.
    - _Requirements: 3.1–3.5, 14.3_
  - [x] 8.3 Модель TimeSlot (вспомогательная для публичных слотов)
    - `src/models/TimeSlot.js`: `listForMasterOnDate(masterId, date)`,
      `freeForService(masterId, date, durationMin)` — возвращает непрерывные
      наборы free-слотов длиной ≥ durationMin.
    - _Requirements: 6.3_
  - [ ]* 8.4 Property-тесты публичных каталогов
    - **Property 5: Каталоги показывают только активные сущности без ПД**
    - **Validates: Requirements 3.2, 3.3, 3.4, 3.5, 13.6**

- [x] 9. Модель Schedule и генерация слотов
  - Реализовать `src/models/Schedule.js`:
    - `create(masterId, {date, start, end, slot_min, created_by})` в
      транзакции: валидация `(end - start) % slot_min === 0`, проверка
      пересечения, INSERT schedule + генерация time_slots.
    - `listByMaster(masterId, from, to)`, `remove(scheduleId)` — отказ при
      активных записях на слотах.
  - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  - [ ]* 9.1 Property-тест генерации расписания
    - **Property 8: Генерация расписания — покрытие, непрерывность, отклонение пересечений**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**

- [x] 10. Checkpoint — базовая инфраструктура и публичные сценарии готовы
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Модель Appointment и state machine
  - [x] 11.1 Реализовать `src/models/Appointment.js`
    - Статический словарь `ALLOWED_TRANSITIONS` согласно рис. 9 Документа 3
      (Property 10 в design.md).
    - `create({ clientId, masterId, serviceId, timeSlotId })` в транзакции:
      блокировка слота `SELECT ... FOR UPDATE`, проверка `free`, расчёт
      достаточной длительности, резервирование нескольких подряд идущих слотов
      через `appointment_time_slots`, INSERT appointment со статусом `Created`,
      UPDATE слотов на `busy`, запись в `appointment_status_history`.
    - `findById`, `listForClient`, `listForMaster`, `listByMaster`.
    - `cancel(byUser)`, `reschedule(byUser, newTimeSlotId)`,
      `setStatus(byUser, newStatus, { actualPrice })` — каждый метод проверяет
      разрешённость перехода и полномочия роли, бросает
      `InvalidTransitionError` при нарушении.
    - _Requirements: 6.4, 6.5, 7.1, 7.4, 7.6, 8.1, 8.4, 9.2, 9.3, 9.4, 9.5, 9.7, 12.3_
  - [ ]* 11.2 Property-тесты state machine и записи
    - **Property 10: State machine записи — единая матрица допустимых переходов**
    - **Property 13: Завершение сеанса — сохранение actual_price**
    - **Validates: Requirements 7.4, 7.6, 8.4, 9.2, 9.3, 9.4, 9.5, 9.7, 12.3**

- [x] 12. Мастер записи (client flow)
  - [x] 12.1 Реализовать `src/controllers/appointmentController.js`
    - `showBookWizard` — рендер `appointments/book.pug`.
    - `create(req, res)` — POST `/api/appointments` с
      `{service_id, master_id, time_slot_id}`, делегирует `Appointment.create`.
    - `mine(req, res)` — GET `/api/appointments/mine?status=active|history`.
    - `cancel(req, res)` — POST `/api/appointments/:id/cancel` (проверяет
      `req.session.user` как владельца или роль admin).
    - `reschedule(req, res)` — POST `/api/appointments/:id/reschedule`.
    - `setStatus(req, res)` — POST `/api/appointments/:id/status`.
    - _Requirements: 6.1, 6.4, 6.5, 6.7, 7.1, 7.2, 7.3, 7.5, 8.1, 8.2, 8.3, 9.2, 9.3, 9.4_
  - [x] 12.2 Pug-шаблон `src/views/appointments/book.pug`
    - Четыре шага (div с `data-step`), скрипт booking-wizard в
      `public/js/app.js` управляет переключением.
    - _Requirements: 6.1_
  - [ ]* 12.3 Property-тесты бронирования
    - **Property 9: Бронирование — создание и обработка конфликта**
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.5**

- [x] 13. Личный кабинет клиента
  - [x] 13.1 Реализовать `src/controllers/accountController.js` (часть client)
    - `clientDashboard` — рендер `account/client.pug` с active/history списками.
    - _Requirements: 8.5, 10.1, 10.3, 10.4_
  - [x] 13.2 Pug-шаблон `src/views/account/client.pug`
    - Таблицы активных и прошлых записей, кнопки «Отменить», «Перенести».
    - _Requirements: 10.1, 10.4_
  - [ ]* 13.3 Property-тесты кабинета клиента
    - **Property 11: Перенос — инвариант числа занятых слотов**
    - **Property 12: Отмена освобождает слоты и перемещает в историю**
    - **Property 14: Видимость записей ограничена принадлежностью**
    - **Validates: Requirements 7.1, 7.5, 8.1, 8.5, 10.1**

- [x] 14. Личный кабинет мастера и сеанс обслуживания
  - [x] 14.1 Реализовать `accountController.masterDashboard`
    - Рендер `account/master.pug` с записями мастера, сгруппированными по датам.
    - _Requirements: 9.1, 14.4_
  - [x] 14.2 Pug-шаблон `src/views/account/master.pug`
    - Список записей с кнопками «Подтвердить» (Created→Confirmed), «Начать»
      (Confirmed→InService), «Завершить» (InService→Completed, поле
      `actual_price`).
    - _Requirements: 9.1, 9.2, 9.3, 9.4_
  - [ ]* 14.3 Property-тесты мастер-кабинета
    - **Property 13: Завершение сеанса — сохранение actual_price**
    - **Property 14: Мастер видит только свои записи**
    - **Validates: Requirements 9.1, 9.4, 9.5**

- [x] 15. Checkpoint — полный клиентский и мастер-сценарий работают
  - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Админ-панель: справочники и пользователи
  - [x] 16.1 Реализовать `src/controllers/adminController.js` — ветка каталога
    - CRUD категорий: `POST /api/admin/service-categories`,
      `PUT /api/admin/service-categories/:id`.
    - CRUD услуг: `POST /api/admin/services`, `PUT /api/admin/services/:id`,
      `DELETE /api/admin/services/:id` (soft).
    - Привязка: `POST /api/admin/masters/:id/services`,
      `DELETE /api/admin/masters/:id/services/:serviceId`.
    - Управление пользователями: `POST /api/admin/users` (создание с ролью),
      `POST /api/admin/users/:id/deactivate`.
    - _Requirements: 1.5, 1.6, 1.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6_
  - [x] 16.2 Расписания: `POST /api/admin/masters/:id/schedule`,
        `DELETE /api/admin/schedule/:id`
    - Делегируют `Schedule.create`, `Schedule.remove`.
    - _Requirements: 5.1, 5.3, 5.4, 5.5_
  - [x] 16.3 Pug-шаблоны `src/views/admin/dashboard.pug`,
        `src/views/admin/services.pug`
    - Формы категорий/услуг/привязок/расписаний; списки мастеров и клиентов.
    - _Requirements: 4.1–4.6, 5.1, 5.3_
  - [ ]* 16.4 Property-тесты админ-каталога
    - **Property 7: Привязка мастера к услуге — уникальность и идемпотентность**
    - **Validates: Requirement 4.6**

- [x] 17. Отчёты администратора
  - [x] 17.1 Реализовать `src/models/Report.js`
    - `buildRevenue({from, to})` — агрегирующий SQL по `appointments`
      (`status='Completed'`, `start_at` в [from, to]), группировка по
      категории; возвращает `{type, date_from, date_to, total_amount, items}`.
    - `buildMasterLoad({from, to})` — группировка по мастеру с подсчётом
      числа записей, суммарной длительности и выручки.
    - `buildClientHistory({clientId, from, to})`.
    - `persist(report)` — транзакция: INSERT в `reports` + `report_items`.
    - `findById(id)` — возвращает отчёт + items.
    - `toCsv(report)` — CSV UTF-8 с BOM.
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6, 11.7_
  - [x] 17.2 Контроллер отчётов в `adminController`
    - `POST /api/admin/reports` — валидация типа и периода, delegate в
      `Report.build*`, `Report.persist`.
    - `GET /api/admin/reports/:id` — JSON отчёта.
    - `GET /api/admin/reports/:id/export?format=csv` — `text/csv; charset=utf-8`.
    - Pug: `src/views/admin/reports.pug` — форма и список сохранённых отчётов.
    - _Requirements: 11.2, 11.6, 11.7, 11.8_
  - [ ]* 17.3 Property-тесты отчётов
    - **Property 15: revenue = сумма actual_price**
    - **Property 16: master_load = референсная группировка**
    - **Property 17: client_history — принадлежность клиенту и периоду**
    - **Property 18: persist → findById round-trip**
    - **Property 19: CSV round-trip**
    - **Validates: Requirements 11.3, 11.4, 11.5, 11.6, 11.7**

- [x] 18. Архиватор
  - [x] 18.1 Реализовать `src/models/Archive.js`
    - `create({from, to, byUser})` в транзакции: проверить пересечение с
      `archives`, выбрать записи (`Completed`/`Cancelled`), сериализовать в
      `archived_appointments.payload` JSON, UPDATE `appointments.status =
      'Archived'`.
    - `list()`, `findById(id)`.
    - _Requirements: 12.1, 12.2, 12.4_
  - [x] 18.2 REST `POST /api/admin/archives`
    - В `adminController`, с проверкой роли admin.
    - _Requirements: 12.1, 12.2_
  - [ ]* 18.3 Property-тесты архивации
    - **Property 20: Архивирование — round-trip и отказ при пересечении**
    - **Validates: Requirements 12.1, 12.2, 12.4**

- [x] 19. Клиентский JavaScript (public/js/app.js)
  - [x] 19.1 Реализовать обёртку AJAX и общие helpers
    - `SalonApp.api(method, url, data)` на `$.ajax` с `contentType:
      'application/json'`, `dataType: 'json'`, унифицированная обработка
      ошибок (показ сообщения в toast/flash).
    - _Requirements: 14.4, 14.5, 16.4_
  - [x] 19.2 Booking wizard
    - Загрузка категорий/услуг, мастеров по услуге, слотов по мастеру/дате,
      подтверждение через `POST /api/appointments`.
    - _Requirements: 6.1, 6.2, 6.3, 6.4_
  - [x] 19.3 Клиентский кабинет: отмена, перенос
    - Модальное окно с выбором нового слота (мини-wizard) для переноса.
    - _Requirements: 7.1, 8.1_
  - [x] 19.4 Мастер-кабинет: смена статусов и ввод actual_price
    - _Requirements: 9.2, 9.3, 9.4_

- [x] 20. Страницы ошибок и глобальный обработчик
  - Реализовать middleware 404 и 500 в `src/app.js`:
    - Для `/api/**` возвращать JSON `{error, message}` без стека.
    - Для HTML-путей рендерить соответствующую Pug-страницу.
  - Убедиться, что `src/views/errors/403.pug`, `404.pug`, `500.pug` содержат
    ссылку на главную и не раскрывают внутренние детали.
  - _Requirements: 16.1, 16.2, 16.3, 16.4_
  - [ ]* 20.1 Property-тесты обработки ошибок
    - **Property 22: Устойчивость к SQL-инъекциям в строковых полях**
    - **Property 23: REST /api всегда отвечает JSON**
    - **Property 24: 404 на любой несуществующий путь**
    - **Validates: Requirements 13.4, 14.5, 16.1, 16.3, 16.4**

- [x] 21. Финальная интеграция и тестовый раннер
  - [x] 21.1 Добавить `fast-check` в `devDependencies`
    - Установить `fast-check`, обновить `package.json`.
    - _Requirements: 14.1_
  - [x] 21.2 Создать `.env.test` и `tests/helpers/db.js`
    - Отдельная БД `salon_test`, хелпер `resetDb()` на `TRUNCATE`.
  - [x] 21.3 Создать `tests/helpers/factories.js`
    - fast-check arbitrary для User, Client, Master, Service, Schedule,
      Appointment; парные генераторы валидных/невалидных форм.
  - [x] 21.4 Написать smoke-tests
    - `tests/smoke/bootstrap.test.js` — миграции/seed.
    - `tests/api/api-format.test.js` — Content-Type и форма ошибок.
    - _Requirements: 15.1, 15.2, 15.3, 14.5, 16.4_
  - [x] 21.5 Собрать property-tests в единый запуск
    - Убедиться, что `npm test` выполняет все тесты и завершает с кодом 0.
    - _Requirements: 14.1_

- [x] 22. README и документация
  - Обновить `README.md`:
    - Синхронизировать список эндпоинтов с `src/routes/api.js`.
    - Добавить раздел «Тестирование» с упоминанием property-based testing и
      fast-check.
    - Добавить раздел «Соответствие проектной документации» (уже есть —
      обновить при необходимости).
  - _Requirements: 15.3_

- [x] 23. Финальный checkpoint
  - Ensure all tests pass, ask the user if questions arise.
  - Проверить ручной проход всех 8 сценариев Документа 2 по демо-учёткам.

## Notes

- Задачи, помеченные `*`, опциональны для быстрого MVP, но необходимы для
  соответствия Correctness Properties из `design.md`.
- Каждая задача ссылается на конкретные требования (`_Requirements: X.Y_`); при
  изменении требований обновляйте ссылки.
- Property-тесты выполняют минимум 100 итераций и снабжаются тегом-комментарием
  `// Feature: salon-management-system, Property N: <текст>`.
- Checkpoints (задачи 10, 15, 23) служат точками верификации: перед переходом к
  следующему блоку убедитесь, что все предыдущие тесты проходят.
