# Implementation Plan: Salon Enhancements

## Overview

План доработок поверх базового приложения АИС «Салон-парикмахерская»
(Node.js 18+ + Express 4 + Pug + PostgreSQL). Реализация идёт «снизу вверх»:
сначала миграция БД и зависимости, затем `multer`-middleware и сервис поиска,
после — расширения моделей (`User` last-admin guard, `*.list({ q })`,
`Appointment.setStatus`), затем контроллеры (`mediaController`, расширения
`appointmentController` и `adminController`), маршруты `api.js`, серверные
шаблоны Pug и AJAX-обёртки в `public/js/app.js`. Тесты и финальный smoke-test
завершают работу. Базовое приложение остаётся работоспособным на каждом
шаге — задачи только расширяют существующий код.

Каждая задача ссылается на конкретные подпункты требований
(`_Requirements: X.Y_`). Property-based тесты привязаны к свойствам из
раздела «Correctness Properties» в `design.md`.

## Tasks

- [x] 1. Подготовить базу данных и зависимости
  - [x] 1.1 Подключить новые npm-зависимости
    - В `package.json` добавить `multer ^1.4.5-lts.1`, `uuid ^9.0.1` в
      `dependencies` и `fast-check ^3.x` в `devDependencies`. Запустить
      `npm install` и зафиксировать `package-lock.json`.
    - _Requirements: 1.1, 1.2, 1.5_

  - [x] 1.2 Создать идемпотентную миграцию `001_salon_enhancements.sql`
    - В `scripts/migrations/001_salon_enhancements.sql` написать
      `BEGIN; … COMMIT;` с `ALTER TABLE service_categories ADD COLUMN
      IF NOT EXISTS sort_order …`, `ALTER TABLE services ADD COLUMN
      IF NOT EXISTS image_url …`, `ALTER TABLE masters ADD COLUMN
      IF NOT EXISTS photo_url …`, `CREATE TABLE IF NOT EXISTS
      appointment_status_history (…)` с FK на `appointments` (CASCADE)
      и `users` (RESTRICT), плюс `CREATE INDEX IF NOT EXISTS
      idx_ash_appointment ON appointment_status_history (appointment_id,
      changed_at)`.
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 5.4, 6.6, 12.1_

  - [x] 1.3 Обновить `scripts/migrate.js` для прокрутки миграций
    - После применения базового `schema.sql` пройти по
      `scripts/migrations/*.sql` в лексикографическом порядке и
      выполнить каждую транзакционно. Логировать имя файла и факт
      успешного применения. Учесть повторный запуск (миграции
      идемпотентны).
    - _Requirements: 1.1, 1.2, 6.6_

  - [x] 1.4 Дополнить `scripts/schema.sql` дельтой
    - Включить в полный DDL колонки `services.image_url`,
      `masters.photo_url`, `service_categories.sort_order` и таблицу
      `appointment_status_history` с индексом — чтобы свежая установка
      БД получала актуальную схему без миграций.
    - _Requirements: 1.1, 1.2, 6.6_

- [x] 2. Реализовать middleware загрузки и сервис поиска
  - [x] 2.1 Создать `src/middleware/upload.js`
    - Описать фабрику `makeUpload(subdir)` через `multer.diskStorage`:
      `destination = public/uploads/<subdir>/`, `filename =
      <uuidv4()>.<ext>` по таблице `EXT_BY_MIME` для
      `image/jpeg|png|webp`. `limits: { fileSize: 5 * 1024 * 1024,
      files: 1 }`. `fileFilter` отбрасывает любой MIME, не входящий в
      `ALLOWED_MIME`, с `err.code = 'invalid_image_format'` и
      `err.httpStatus = 400`. Экспортировать
      `uploadServiceImage = makeUpload('services').single('image')`,
      `uploadMasterPhoto = makeUpload('masters').single('photo')`,
      константы `ALLOWED_MIME`, `MAX_BYTES`. Создавать каталоги через
      `fs.mkdirSync(dest, { recursive: true })`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [x] 2.2 Создать `src/services/Search_Service.js`
    - Экспортировать чистую функцию `buildIlikeFilter(query, fields,
      startIndex = 1) → { where, params, nextIndex }`. На пустую/`null`/
      whitespace-only строку возвращать `{ where: '', params: [],
      nextIndex: startIndex }`. Иначе экранировать `\\`, `%`, `_` в
      `query`, обернуть в `%…%` и собрать `WHERE`-фрагмент
      ``` AND (f1 ILIKE $i OR f2 ILIKE $i+1 OR …) ```. Параметры
      передавать через `$N` (защита от SQL-инъекций). Описать в JSDoc
      семантику: `NULL`-значения в полях не порождают совпадений
      (стандартное поведение `ILIKE`).
    - _Requirements: 7.3, 7.4, 8.2, 9.3, 9.4_

  - [ ]* 2.3 Property test для `Search_Service.buildIlikeFilter`
    - **Property 13: search returns substring matches only**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 8.2, 9.1, 9.2, 9.3,
      9.4**
    - В `tests/unit/services/Search_Service.test.js` через `fast-check`
      генерировать массивы объектов и поисковую строку, эмулировать
      ожидаемый результат in-memory (lower-case substring match с
      исключением `NULL`-полей) и проверять, что поведение
      `buildIlikeFilter` соответствует. `numRuns: 100`. Прокомментировать
      `// Feature: salon-enhancements, Property 13`.

  - [ ]* 2.4 Property test для уникальности имён файлов в `upload.js`
    - **Property 3: uploaded filenames are pairwise unique UUIDs**
    - **Validates: Requirements 1.5**
    - В `tests/unit/middleware/upload.test.js` через `fast-check`
      сгенерировать `N ∈ [2, 50]` буферов с допустимыми MIME, прогнать
      их через `multer.single(...)` (или вызвать
      `storage.filename(...)` напрямую) и убедиться, что все полученные
      имена попарно различны и каждое соответствует regex
      `^[0-9a-f-]{36}\.(jpg|png|webp)$`. `numRuns: 100`. Очищать
      каталог после прогона.

- [x] 3. Расширить модели данных
  - [x] 3.1 Last-active-admin guard в `src/models/User.js`
    - Добавить `isLastActiveAdmin(id)` — read-only `SELECT` по
      `users JOIN roles` с `r.code = 'admin' AND u.is_active = TRUE`,
      возвращающий `true` ⇔ ровно одна строка и её `id` равен
      переданному. Реализовать `deactivate(id)`, `remove(id)`,
      `setRole(id, roleId)`: каждая перед изменением вызывает
      `isLastActiveAdmin` и при `true` бросает
      `ConflictError({ code: 'last_active_admin', message: … })`.
      Дополнить запрос списка пользователей коррелированным `EXISTS`,
      возвращающим в DTO булево поле `is_last_active_admin`.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 17.4, 17.5_

  - [x] 3.2 Поиск по `q` в моделях каталога
    - В моделях `Service.js`, `ServiceCategory.js`, `Master.js`,
      `Client.js`, `Schedule.js` расширить метод `list` приёмом `{ q }`,
      зафиксировать константой `SEARCH_FIELDS` SQL-выражения по таблице
      из design (например, для `Master`: `u.full_name`, `u.email`,
      `u.phone`, `m.specialization`, `m.bio`). Использовать
      `buildIlikeFilter(q, SEARCH_FIELDS)` и добавлять `where` в готовый
      SQL после уже существующих условий. Валидировать `q`: не строка
      или длина после `trim` > 200 → бросать `ValidationError({ code:
      'invalid_query' })`. Для `ServiceCategory.list` дополнительно
      возвращать `services_count` через `LEFT JOIN`.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 9.1, 9.2, 9.3, 9.4, 11.1, 12.1,
      13.1, 14.1, 16.1_

  - [x] 3.3 Расширить `src/models/Appointment.js`: list({q}), setStatus, история
    - Добавить `list({ q, master_id?, client_id? })` с
      `buildIlikeFilter` по полям `cu.full_name`, `mu.full_name`,
      `s.name`, `to_char(a.start_at,'YYYY-MM-DD HH24:MI')`,
      `a.status::text`. Реализовать
      `setStatus({ id, toStatus, actorId, actorRole })` в одной
      транзакции `BEGIN; UPDATE appointments SET status = $1,
      updated_at = now() WHERE id = $2; INSERT INTO
      appointment_status_history(appointment_id, from_status, to_status,
      changed_by, changed_at) VALUES (…); COMMIT;`. Если
      `toStatus === current.status` — возвращать
      `{ ...current, idempotent: true }` без обращения к БД на запись и
      без вставки в историю. При `toStatus ∈ {Cancelled, Rescheduled}`
      переводить связанные `time_slots.status = 'free'`. Метод
      `cancel(id, actorId)` — частный случай `setStatus` с историей.
    - _Requirements: 5.1, 5.2, 5.4, 6.1, 6.2, 6.6, 6.7, 8.1, 9.1, 9.2,
      15.1, 15.4_

  - [ ]* 3.4 Property test идемпотентности `Appointment.setStatus`
    - **Property 12: setStatus to current status is a no-op**
    - **Validates: Requirements 6.7**
    - В `tests/unit/models/Appointment.test.js` через `fast-check`
      генерировать запись с произвольным начальным статусом из
      `{ Created, Confirmed, InService, Completed, Cancelled,
      Rescheduled }` и вызвать `setStatus(a.id, a.status, …)`. Проверить:
      ответ содержит `idempotent: true`, `appointments` не изменилась
      (по `updated_at` и всем полям), `appointment_status_history` не
      получила новых строк. `numRuns: 100`. Использовать тестовую БД и
      `truncateAll()` между итерациями.

  - [ ]* 3.5 Unit-тесты `User.isLastActiveAdmin` и last-admin guard
    - В `tests/unit/models/User.test.js` проверить таблично: один
      активный admin → `true`; два активных admin → `false` для каждого;
      admin неактивен → `false`; пользователь не admin → `false`.
      Проверить, что `deactivate`, `remove`, `setRole(...,
      roleId ≠ admin)` бросают `ConflictError` с кодом
      `last_active_admin` для последнего активного admin и не меняют БД.
    - _Requirements: 10.1, 10.2, 10.3_

- [x] 4. Реализовать контроллеры
  - [x] 4.1 Создать `src/controllers/mediaController.js`
    - Реализовать `uploadServiceImage`, `deleteServiceImage`,
      `uploadMasterPhoto`, `deleteMasterPhoto`. Алгоритм upload:
      `multer` уже сохранил файл; проверить существование сущности
      (иначе удалить только что сохранённый файл и вернуть 404); в
      транзакции прочитать текущий `image_url`/`photo_url`, обновить на
      `/uploads/<entity>/<uuid>.<ext>`; после `COMMIT` удалить старый
      файл `fs.unlink(path.join('public', oldUrl))` с обработкой
      `ENOENT` как `console.warn` (требование 2.5). Алгоритм delete: в
      транзакции прочитать путь, обнулить колонку, после `COMMIT`
      удалить файл с тем же поведением. Возвращать
      `{ id, image_url|photo_url }`. Обернуть `multer.MulterError` с
      `code === 'LIMIT_FILE_SIZE'` в HTTP 400 «Размер файла превышает
      5 МБ» (`code: 'image_too_large'`).
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4,
      2.5_

  - [x] 4.2 Расширить `src/controllers/appointmentController.js`
    - Хелпер `assertCanModifyAppointment(actor, appointment)`:
      `admin` — любая запись, `master` — только если `master_id ===
      actor.id`, `client` — только если `client_id === actor.id`,
      иначе `ForbiddenError({ code: 'forbidden_appointment_owner' })`.
      В обработчиках `POST /api/appointments/:id/reschedule` и
      `POST /api/appointments/:id/cancel` вызывать этот хелпер. Создать
      обработчик `POST /api/appointments/:id/status` с body
      `{ status }`: проверить, что `status ∈ ALL_STATUSES \\ {Archived}`
      (иначе 422 `invalid_status_value`); для роли `client` принимать
      только `status = 'Cancelled'` для собственных записей в
      `Created/Confirmed/Rescheduled`, иначе 403
      `forbidden_status_for_client`; для master/admin принимать любой
      целевой статус (произвольные переходы); вызывать
      `Appointment.setStatus`. Все ошибки маппятся в единый формат
      `{ error: { code, message } }`.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 5.1, 5.2, 5.3, 5.4, 6.1,
      6.2, 6.3, 6.4, 6.5, 6.6, 6.7_

  - [x] 4.3 Расширить `src/controllers/adminController.js` под полный CRUD
    - Добавить обработчики для семи сущностей: `User`, `Client`,
      `Master`, `Service`, `ServiceCategory`, `Schedule`, `Appointment`
      — `list` с приёмом `q` (валидация `q`: строка ≤ 200 символов,
      иначе 400 `invalid_query`), `create`, `update`, `delete`. Для
      `User` дополнительно `PATCH /:id/active` и проверки last-admin
      guard через `User.deactivate/remove/setRole`. Для
      `ServiceCategory.delete` — 409 `category_has_services` при
      непустой выборке услуг с `category_id = id`. Для
      `Schedule.update/delete` — 409 `schedule_has_busy_slots` при
      наличии слотов в статусе `busy`, иначе пересоздать слоты. Для
      `Appointment.create/update` — переиспользовать существующие
      валидации слотов (тот же мастер, статус `free`, длительность),
      при нарушении 409 `slot_unavailable`. Для `Appointment.delete` —
      освободить слоты + удалить запись (история удалится по CASCADE).
      Хеширование пароля при `User.create`/`update` — `bcrypt`.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 11.1, 11.2, 11.3, 11.4, 11.5,
      12.1, 12.2, 12.3, 12.4, 12.5, 13.1, 13.2, 13.3, 13.4, 14.1, 14.2,
      14.3, 14.4, 15.1, 15.2, 15.3, 15.4, 16.1, 16.2, 16.3, 16.4, 16.5,
      16.6, 17.1, 17.2, 17.3, 17.4, 17.5_

- [x] 5. Прописать маршруты в `src/routes/api.js`
  - [x] 5.1 Зарегистрировать новые и расширенные маршруты
    - Добавить `POST/DELETE /admin/services/:id/image`,
      `POST/DELETE /admin/masters/:id/image` за `requireRole('admin')` и
      соответствующим `upload.uploadServiceImage`/`uploadMasterPhoto`.
      Добавить `POST /appointments/:id/status`. Зарегистрировать
      `GET/POST/PUT/DELETE /admin/users`, `/admin/clients`,
      `/admin/masters`, `/admin/services`, `/admin/service-categories`,
      `/admin/schedules`, `/admin/appointments`, `PATCH
      /admin/users/:id/active`. Все админские маршруты — за
      `requireRole('admin')`. Существующие
      `POST /appointments/:id/reschedule`, `POST
      /appointments/:id/cancel` оставить без изменения сигнатуры —
      контроллер сам разрулит роль.
    - _Requirements: 1.1, 1.2, 1.6, 2.3, 2.4, 4.1, 4.2, 5.1, 5.2, 6.1,
      6.2, 6.3, 9.1, 11.1, 12.1, 13.1, 14.1, 15.1, 16.1, 17.1_

- [x] 6. Контрольная точка — backend готов
  - Запустить `npm test` (на этом этапе должны проходить уже добавленные
    unit/PBT по 2.x и 3.x; интеграционные ещё не написаны). Прогнать
    `npm run db:migrate` против тестовой БД и убедиться в идемпотентности
    повторного запуска. Ensure all tests pass, ask the user if questions
    arise.

- [x] 7. Реализовать представления и клиентский код
  - [x] 7.1 Pug-партиалы `statusDropdown.pug` и `confirmDeleteModal.pug`
    - В `src/views/partials/statusDropdown.pug` написать миксин
      `statusDropdown(appointment, currentUser)`: для admin/master
      (только если `master_id === currentUser.id`) — все статусы из
      `{Created, Confirmed, InService, Completed, Cancelled,
      Rescheduled}` кроме текущего; для клиента — только `Cancelled` и
      только при `appointment.status ∈ {Created, Confirmed,
      Rescheduled}` и `client_id === currentUser.id`. В
      `src/views/partials/confirmDeleteModal.pug` — миксин
      `confirmDeleteModal(entityType, entityLabel, deleteUrl)`,
      рендерящий модалку с заголовком, текстом «Удалить
      {{entityType}} "{{entityLabel}}"?» и кнопками «Подтвердить
      удаление» / «Отмена».
    - _Requirements: 6.1, 6.3, 18.1, 18.2_

  - [x] 7.2 Admin-страницы `users.pug`, `clients.pug`, `masters.pug`
    - В `src/views/admin/users.pug` отрисовать таблицу всех колонок из
      требования 17.1 + кнопки. Кнопки «Деактивировать», «Удалить» и
      `<select>` роли получают `disabled` при
      `user.is_last_active_admin = true` с подсказкой «Это последний
      активный администратор». Над таблицей — `<input name="q">` с
      AJAX-обновлением таблицы. Аналогично `clients.pug` (колонки
      14.1) и `masters.pug` (колонки 13.1, миниатюра по
      `photo_url || '/img/placeholder.png'`). На всех страницах
      подключить миксин `confirmDeleteModal`.
    - _Requirements: 9.1, 9.2, 10.4, 13.1, 14.1, 17.1, 18.1_

  - [x] 7.3 Admin-страницы `categories.pug`, `schedules.pug`, `appointments.pug`
    - `categories.pug` — колонки 12.1 (название, sort_order, число
      услуг). `schedules.pug` — колонки 16.1 (ФИО мастера, дата, время
      начала/окончания, длительность слота, число слотов, занятых
      слотов). `appointments.pug` — колонки 15.1 + миксин
      `statusDropdown` в каждой строке + кнопки «Перенести»/«Удалить».
      На всех страницах — поле `q` и `confirmDeleteModal`.
    - _Requirements: 9.1, 9.2, 12.1, 15.1, 16.1, 18.1_

  - [x] 7.4 Доработать `src/views/admin/services.pug`
    - В таблицу добавить колонку «миниатюра» (`image_url ||
      '/img/placeholder.png'`). В форму редактирования услуги добавить
      `<input type="file" name="image" accept="image/jpeg,image/png,
      image/webp">` и кнопку «Удалить изображение», шлющие AJAX на
      `POST/DELETE /api/admin/services/:id/image`. Над таблицей — поле
      `q`. Подключить `confirmDeleteModal`.
    - _Requirements: 1.1, 2.1, 2.3, 3.6, 9.1, 9.2, 11.1, 18.1_

  - [x] 7.5 Обновить публичные шаблоны `services` и `masters`
    - В `src/views/services/index.pug` и `services/show.pug` отрисовать
      `image_url || '/img/placeholder.png'`. То же — для
      `masters/index.pug`, `masters/show.pug` с `photo_url`. Над
      `services/index.pug` и `masters/index.pug` добавить
      поле поиска `<input name="q">` с AJAX-фильтрацией списка.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 7.1, 7.2_

  - [x] 7.6 Обновить `account/client.pug` и `account/master.pug`
    - В `account/master.pug` добавить поле поиска `<input name="q">`
      над списком записей мастера и `+statusDropdown(appointment,
      currentUser)` в каждой строке. В `account/client.pug` —
      `+statusDropdown` (доступен `Cancelled` для активных
      собственных записей). Передать `currentUser` в шаблоны из
      контроллера.
    - _Requirements: 6.1, 6.3, 8.1, 8.3_

  - [x] 7.7 Расширить `public/js/app.js` AJAX-обёртками
    - Добавить debounce-обработчик (300 мс) на `<input name="q">`,
      шлющий `GET /api/admin/<entity>?q=…` (или публичные эндпоинты)
      и обновляющий таблицу. Обработчик `change` на
      `select.status-dropdown`: `POST /api/appointments/:id/status` с
      выбранным значением, при `Rescheduled` поднимать мини-форму
      выбора слота и шлющий `POST /api/appointments/:id/reschedule`.
      Обработчики кнопок «Удалить» — открывать модалку
      `confirmDeleteModal`, по «Подтвердить» слать
      `DELETE …`. По 409 от сервера показывать
      `error.message` через alert/toast и НЕ менять локальное
      состояние таблицы (требования 10.5, 11.5).
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 7.1, 7.4, 8.1, 9.1, 9.4,
      10.5, 11.5, 18.2, 18.3_

- [ ] 8. Тесты
  - [ ]* 8.1 Property test медиа-эндпоинтов
    - **Property 1: upload persists URL and file; replacement removes
      old file**
    - **Property 4: delete nullifies URL and removes file**
    - **Validates: Requirements 1.1, 1.2, 2.1, 2.2, 2.3, 2.4**
    - В `tests/integration/media.test.js` через `supertest` +
      `fast-check` сгенерировать валидный буфер изображения
      (MIME ∈ {jpeg, png, webp}, размер ≤ 5 МБ) и сущность
      Service/Master. Прогнать сценарий: POST
      `/api/admin/services/:id/image` → проверить, что
      `services.image_url` соответствует новому пути,
      `public/uploads/services/<имя>` существует. Повторить второй
      раз — убедиться, что старый файл удалён. Затем DELETE → поле
      `NULL`, файл отсутствует. `numRuns: 50` (изображения дороже).
      Использовать `truncateAll()` и чистку каталога между итерациями.

  - [ ]* 8.2 Property test смены статуса записи
    - **Property 9: master/admin can transition to any status (no
      transition matrix rejection)**
    - **Property 11: successful status change appends history row**
    - **Validates: Requirements 5.1, 5.2, 5.4, 6.1, 6.2, 6.6**
    - В `tests/integration/appointment-status.test.js` через
      `fast-check` сгенерировать запись `a` с произвольным начальным
      статусом и целевой статус `s ≠ a.status` из
      `{Created, Confirmed, InService, Completed, Cancelled,
      Rescheduled}`. От лица admin и от лица «своего» мастера — POST
      `/api/appointments/:id/status` → ожидать HTTP 200, `a.status =
      s`, ровно одна новая строка в `appointment_status_history` с
      `from_status`, `to_status`, `changed_by`. `numRuns: 100`.

  - [ ]* 8.3 Property test last-active-admin guard
    - **Property 15: last active admin is protected from deactivate,
      delete, setRole**
    - **Validates: Requirements 10.1, 10.2, 10.3**
    - В `tests/integration/last-active-admin.test.js` через
      `fast-check` сгенерировать пул пользователей, в котором ровно
      один admin активен. Для трёх операций (`PATCH
      /admin/users/:id/active` с `false`, `DELETE /admin/users/:id`,
      `PUT /admin/users/:id` со сменой `role_id` на не-admin) ожидать
      HTTP 409 + `code: 'last_active_admin'` и неизменность
      `users.is_active`, `users.role_id`, `users.id`. `numRuns: 100`.

  - [ ]* 8.4 Property test CRUD-round-trip
    - **Property 17: CRUD round-trip across admin entities**
    - **Validates: Requirements 11.1–11.4, 12.1–12.3, 13.1–13.4,
      14.1–14.4, 15.1–15.2, 16.1–16.3, 17.1–17.3, 17.5**
    - В `tests/integration/admin-crud.test.js` параметризованный
      property-тест по сущностям `{Service, ServiceCategory, Master,
      Client, User, Appointment, Schedule}`: для произвольного
      валидного DTO `f` — POST `f` → запись присутствует в `GET ?q=` с
      теми же значениями; PUT `f'` → значения обновлены; DELETE → для
      soft-delete-сущностей `is_active = FALSE` и запись отсутствует в
      «активном» списке; для `ServiceCategory` без связанных услуг —
      физическое удаление. `numRuns: 50` на сущность.

  - [ ]* 8.5 Прочие unit/integration тесты под оставшиеся требования
    - В `tests/unit/middleware/upload.test.js` — пример с MIME
      `application/pdf` → 400 `invalid_image_format`; буфер 5 МБ + 1
      байт → 400 `image_too_large`; warn-лог при удалении
      отсутствующего файла (требование 2.5).
    - В `tests/integration/static.test.js` — GET `/uploads/<имя>.png`
      без сессии → 200 (требование 1.6).
    - В `tests/unit/views/statusDropdown.test.js` — рендер миксина для
      admin/master/client с разными комбинациями `appointment.status`
      и `currentUser.role`/owner (требования 6.1, 6.3).
    - В `tests/integration/search.test.js` — представительные примеры
      по каждой сущности и роли: пустая `q` → полный список; `q` с
      `%`/`_` экранируется; кириллица в разных регистрах находится
      (требования 7.1, 7.2, 8.1, 8.3, 9.1, 9.2).
    - В `tests/integration/schedule-busy.test.js` — PUT/DELETE
      расписания с busy-слотом → 409 `schedule_has_busy_slots`
      (требования 16.4, 16.6).
    - В `tests/integration/category-delete.test.js` — DELETE категории
      с услугами → 409 `category_has_services` (требование 12.5).
    - В `tests/integration/appointment-delete-cascade.test.js` —
      DELETE записи каскадно удаляет историю и освобождает слоты
      (требование 15.4, Property 20).
    - В `tests/integration/bcrypt.test.js` — POST/PUT
      `/api/admin/users` с паролем → `bcrypt.compare(p,
      stored_hash) === true` (требование 17.2, 17.3, Property 21).
    - В `tests/integration/permissions.test.js` — master/client с
      чужой записью → 403 `forbidden_appointment_owner` (требования
      4.5, 5.3, 6.5, Property 7).
    - В `tests/unit/views/confirmDeleteModal.test.js` — текст модалки
      содержит название сущности и идентификатор; кнопка «Отмена» не
      шлёт запрос (требования 18.1, 18.2, 18.3).

- [x] 9. Финальный smoke-test
  - [x] 9.1 Прогнать полный набор тестов и убедиться в зелёном статусе
    - Запустить `npm test` — все unit, property и integration тесты
      должны быть зелёными. Запустить `npm run db:migrate` дважды
      подряд против чистой БД и убедиться, что вторая прокрутка не
      падает (идемпотентность). Сделать ручную проверку ключевых
      сценариев через интеграционные тесты:
      загрузка/замена/удаление изображения услуги; cancel и
      reschedule записи мастером и админом; смена статуса через
      Status_Dropdown во всех ролях; поиск по сущности на каждой
      Admin_CRUD_Page; запрет деактивации/удаления/смены роли
      последнего активного admin. Ensure all tests pass, ask the user
      if questions arise.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4,
      2.5, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5, 5.1,
      5.2, 5.3, 5.4, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 7.1, 7.2, 7.3,
      7.4, 8.1, 8.2, 8.3, 9.1, 9.2, 9.3, 9.4, 10.1, 10.2, 10.3, 10.4,
      10.5, 11.1, 11.2, 11.3, 11.4, 11.5, 12.1, 12.2, 12.3, 12.4, 12.5,
      13.1, 13.2, 13.3, 13.4, 14.1, 14.2, 14.3, 14.4, 15.1, 15.2, 15.3,
      15.4, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 17.1, 17.2, 17.3, 17.4,
      17.5, 18.1, 18.2, 18.3_

## Notes

- Подзадачи, помеченные `*`, опциональны и могут быть пропущены для
  ускорения MVP. Каждая из них, кроме 8.5, привязана к конкретному
  property из `design.md`.
- Семь обязательных property-based тестов: 2.3 (Property 13), 2.4
  (Property 3), 3.4 (Property 12), 8.1 (Properties 1, 4), 8.2
  (Properties 9, 11), 8.3 (Property 15), 8.4 (Property 17).
- Каждая задача ссылается на конкретные подпункты требований для
  трассируемости. Полное покрытие 18 требований обеспечивается совокупно
  задачами 1.x–8.x и финальным smoke-тестом 9.1.
- Зависимости задач устроены «снизу вверх»: миграция и middleware →
  сервисы и модели → контроллеры → маршруты → представления → тесты.
  Базовое приложение остаётся работоспособным после каждого этапа.
- Контрольные точки 6 и 9 проверяют, что внесённые изменения не
  ломают существующий функционал.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.4"] },
    { "id": 1, "tasks": ["1.3", "2.1", "2.2"] },
    { "id": 2, "tasks": ["2.3", "2.4", "3.1", "3.2", "3.3"] },
    { "id": 3, "tasks": ["3.4", "3.5", "4.1", "4.2", "4.3"] },
    { "id": 4, "tasks": ["5.1"] },
    { "id": 5, "tasks": ["7.1", "7.2", "7.3", "7.4", "7.5", "7.6", "7.7"] },
    { "id": 6, "tasks": ["8.1", "8.2", "8.3", "8.4", "8.5"] },
    { "id": 7, "tasks": ["9.1"] }
  ]
}
```
