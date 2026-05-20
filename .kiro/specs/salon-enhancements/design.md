# Design Document: Salon Enhancements

## Overview

«Salon Enhancements» — пакет доработок поверх АИС «Салон-парикмахерская»
(`.kiro/specs/salon-management-system/design.md`). Базовая система реализована
на стеке **Node.js 18+ + Express 4 + Pug + PostgreSQL** (драйвер `pg`),
паттерн MVC, REST API под `/api`, серверный рендер Pug-шаблонов, jQuery + AJAX
на клиенте. Каталоги: `src/{models,controllers,routes,views}`, статика —
`public/`, миграции и сиды — `scripts/`.

В этой спецификации описываются только **дельты** — то, чего нет в базовой
системе, либо то, что в ней расширяется. Доменные сущности и state machine
`Appointment` (см. `src/models/Appointment.js` и базовый design.md) считаются
источником истины.

Доработки разделены на шесть функциональных групп и один багфикс:

1. **Мультимедиа.** Загрузка, хранение, отображение и управление изображениями
   услуг (`services.image_url`) и фотографиями мастеров (`masters.photo_url`).
   Реализуется через `multer` + uuid-имена в `public/uploads/{services,masters}/`,
   с валидацией MIME (`image/jpeg`, `image/png`, `image/webp`) и размера
   (≤ 5 МБ). При замене файла — старый файл удаляется из ФС.
2. **Перенос и отмена записи через интерфейс мастера и администратора.**
   Существующие эндпоинты `POST /api/appointments/:id/reschedule` и
   `POST /api/appointments/:id/cancel` расширяются: мастер может управлять
   только своими записями, администратор — любыми. Клиентский поток сохраняется.
3. **Смена статуса записи через выпадающее меню (Status_Dropdown).** Произвольные
   переходы для master/admin (включая откат), единственный целевой статус
   `Cancelled` для клиента (на собственных активных записях), идемпотентность
   при выборе текущего статуса, аудит каждого изменения в
   `appointment_status_history`.
4. **Поиск (Search_Service).** Регистронезависимый подстрочный поиск по сущностям
   на всех списочных страницах для всех ролей. Реализуется как чистая утилита
   `buildIlikeFilter(query, fields) → { where, params }`, использующая
   PostgreSQL-операцию `ILIKE` (или эквивалентную форму `lower(field) LIKE
   lower($1)`). `NULL`-значения колонок поиску не соответствуют (стандартное
   поведение `LIKE`/`ILIKE` в SQL).
5. **Last_Active_Admin guard.** Метод `User.isLastActiveAdmin(userId)` —
   единственный источник истины. Проверка вызывается в `deactivate`, удалении
   и смене роли. Список пользователей возвращает серверный флаг
   `is_last_active_admin: boolean` для блокировки соответствующих UI-элементов.
6. **Полный CRUD в админке.** Список + создание + редактирование + мягкое или
   жёсткое удаление (с подтверждением) для семи сущностей:
   `User`, `Client`, `Master`, `Service`, `Service_Category`, `Schedule`,
   `Appointment`. Все списочные эндпоинты принимают необязательный query-параметр
   `q` для поиска.

Ключевые проектные решения:

- **Файлы изображений хранятся в файловой системе** под
  `public/uploads/services/` и `public/uploads/masters/`. В БД хранятся
  относительные пути вида `/uploads/services/<uuid>.jpg`. Раздача — через
  уже подключённый `express.static('public')`, без аутентификации
  (требование 1.6).
- **Порядок «загрузить + удалить старый»** — сначала сохраняем новый файл и
  обновляем БД в одной транзакции, потом удаляем старый файл из ФС с
  обработкой `ENOENT` как предупреждения (требование 2.5). Это исключает
  состояние «БД ссылается на несуществующий файл, а старый уже удалён».
- **Произвольные переходы статусов** для master/admin реализуются на уровне
  контроллера: в Status_Dropdown вычисляется `allowed = ALL_STATUSES \ { current,
  Archived }`, серверный валидатор не обращается к матрице переходов и принимает
  любой целевой статус из этого множества. Клиенту разрешён единственный
  целевой статус — `Cancelled`.
- **Search_Service — pure-функция**, а не класс. Каждая модель в своём
  `list`-методе вызывает `buildIlikeFilter(q, fields)` и дописывает результат
  в свой SQL-запрос. Перечень полей — константа в модели; для админских списков
  он совпадает с таблицей из требования 9.2.
- **Last_Active_Admin guard — на уровне модели User**, а не разбросанные
  проверки по контроллерам. Любая операция, способная «потерять» последнего
  активного администратора, обязана вызвать `isLastActiveAdmin` до изменения.
- **Формат ошибок единый**: `{ error: { code, message } }`, HTTP-коды
  фиксированы по классам (см. раздел Error Handling).

## Architecture

### Дельта компонентов

```mermaid
flowchart LR
    Browser["Web_Client<br/>Pug + jQuery + AJAX"]
    Express["Express + multer"]
    subgraph Controllers
      adminController
      appointmentController
      mediaController["mediaController<br/>(новый)"]
    end
    subgraph Services
      Search_Service["Search_Service<br/>buildIlikeFilter"]
      Media_Manager["Media_Manager<br/>uploads/, удаление, UUID"]
    end
    subgraph Models
      User
      Service
      ServiceCategory
      Master
      Client
      Schedule
      Appointment
    end
    DB[(PostgreSQL)]
    FS[(public/uploads/)]

    Browser --> Express
    Express --> Controllers
    adminController --> Models
    adminController --> Search_Service
    adminController --> Media_Manager
    appointmentController --> Models
    appointmentController --> Search_Service
    mediaController --> Media_Manager
    mediaController --> Models
    Models --> DB
    Media_Manager --> FS
    Express --> FS
```

### Структура каталогов (дельта)

```
src/
  controllers/
    mediaController.js          # новый: загрузка/удаление картинок
    adminController.js          # дополняется: CRUD-эндпоинты, q-поиск
    appointmentController.js    # дополняется: setStatus/cancel/reschedule для master+admin
  middleware/
    upload.js                   # новый: настройка multer (limits, fileFilter, storage)
  services/                     # новая папка
    Search_Service.js           # helper buildIlikeFilter
  models/
    User.js                     # дополняется: isLastActiveAdmin, deactivate, remove, setRole
    Service.js                  # дополняется: list({ q })
    ServiceCategory.js          # дополняется: list({ q }), countServices
    Master.js                   # дополняется: list({ q })
    Client.js                   # дополняется: list({ q })
    Schedule.js                 # дополняется: list({ q }), updateAndRegenerateSlots
    Appointment.js              # дополняется: list({ q }), setStatus (произвольный)
  routes/
    api.js                      # дополняется: новые маршруты (см. раздел REST API)
  views/
    admin/
      users.pug                 # новая Admin_CRUD_Page
      clients.pug               # новая Admin_CRUD_Page
      masters.pug               # новая Admin_CRUD_Page
      categories.pug            # новая Admin_CRUD_Page
      schedules.pug             # новая Admin_CRUD_Page
      appointments.pug          # новая Admin_CRUD_Page
      services.pug              # дополняется (миниатюра, форма загрузки, поиск)
    partials/
      statusDropdown.pug        # новый mixin
      confirmDeleteModal.pug    # новый mixin
public/
  js/app.js                     # дополняется AJAX-обёртками для CRUD/upload/search
  img/placeholder.png           # заглушка изображения (уже есть)
  uploads/                      # уже создан
    services/
    masters/
scripts/
  schema.sql                    # PostgreSQL DDL целиком (включая дельту)
  migrations/
    001_salon_enhancements.sql  # идемпотентный ALTER-патч для уже развёрнутой БД
```

### Зависимости (`package.json`)

В `dependencies`:

- `pg` ^8.x — драйвер PostgreSQL.
- `multer` ^1.4.5-lts.1 — загрузка `multipart/form-data`.
- `uuid` ^9.0.1 — генерация уникальных имён файлов.

В `devDependencies`:

- `mocha`, `chai`, `supertest` — уже есть, используются для unit/integration.
- `fast-check` ^3.x — property-based testing для нескольких ключевых инвариантов
  (см. Testing Strategy).

## Components and Interfaces

### Media_Manager

Состоит из middleware-настройки `multer` и контроллера, обновляющего поля
изображений в БД и удаляющего старые файлы.

#### `src/middleware/upload.js` — multer-конфигурация

```js
'use strict';
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png':  '.png',
  'image/webp': '.webp',
};
const MAX_BYTES = 5 * 1024 * 1024; // 5 МБ

function makeUpload(subdir) {
  const dest = path.join(__dirname, '..', '..', 'public', 'uploads', subdir);
  fs.mkdirSync(dest, { recursive: true });

  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, dest),
    filename:    (req, file, cb) => {
      const ext = EXT_BY_MIME[file.mimetype] || path.extname(file.originalname);
      cb(null, `${uuidv4()}${ext}`);
    },
  });

  return multer({
    storage,
    limits: { fileSize: MAX_BYTES, files: 1 },
    fileFilter: (req, file, cb) => {
      if (!ALLOWED_MIME.has(file.mimetype)) {
        const err = new Error('Допустимы только изображения формата JPEG, PNG или WebP');
        err.code = 'invalid_image_format';
        err.httpStatus = 400;
        return cb(err);
      }
      cb(null, true);
    },
  });
}

module.exports = {
  uploadServiceImage: makeUpload('services').single('image'),
  uploadMasterPhoto:  makeUpload('masters').single('photo'),
  ALLOWED_MIME, MAX_BYTES,
};
```

`multer.MulterError` с кодом `LIMIT_FILE_SIZE` отображается обёрткой в HTTP 400
с сообщением «Размер файла превышает 5 МБ» (требование 1.4).

#### `src/controllers/mediaController.js`

Контракт:

```js
async function uploadServiceImage(req, res, next)   // POST /api/admin/services/:id/image
async function deleteServiceImage(req, res, next)   // DELETE /api/admin/services/:id/image
async function uploadMasterPhoto(req, res, next)    // POST /api/admin/masters/:id/image
async function deleteMasterPhoto(req, res, next)    // DELETE /api/admin/masters/:id/image
```

Алгоритм загрузки (общий для услуг и мастеров):

1. `multer` принимает файл и кладёт его в `public/uploads/<entity>/<uuid>.<ext>`.
2. Контроллер проверяет, что сущность существует. Если нет — удаляет только что
   сохранённый файл и возвращает 404.
3. В транзакции: читает текущий `image_url`/`photo_url`; обновляет колонку на
   `/uploads/<entity>/<uuid>.<ext>`.
4. После коммита транзакции — `fs.unlink(path.join('public', oldUrl))` со
   `try/catch` по `ENOENT` (требование 2.5: успешное завершение + warn-лог).
5. Возвращает `200 { image_url }` или `200 { photo_url }`.

Алгоритм удаления (DELETE) — без шага «принять файл»: читает текущий путь,
обнуляет колонку, удаляет файл с тем же поведением на `ENOENT`.

#### Маршруты в `src/routes/api.js`

```js
const upload = require('../middleware/upload');
const media  = require('../controllers/mediaController');
const { requireRole } = require('../middleware/auth');

router.post(  '/admin/services/:id/image', requireRole('admin'),
              upload.uploadServiceImage,    media.uploadServiceImage);
router.delete('/admin/services/:id/image', requireRole('admin'),
              media.deleteServiceImage);
router.post(  '/admin/masters/:id/image',  requireRole('admin'),
              upload.uploadMasterPhoto,     media.uploadMasterPhoto);
router.delete('/admin/masters/:id/image',  requireRole('admin'),
              media.deleteMasterPhoto);
```

Раздача `/uploads/...` — через `express.static('public')`, требование 1.6.

### Search_Service

Чистая утилита, собирающая `WHERE`-фрагмент для регистронезависимого
подстрочного поиска под PostgreSQL.

#### `src/services/Search_Service.js`

```js
'use strict';

/**
 * Возвращает фрагмент WHERE и параметры для подстрочного поиска по N полям.
 * Используется как добавочный AND к основному запросу.
 *
 * @param {string|null|undefined} query  поисковая строка
 * @param {string[]} fields              SQL-выражения колонок/выражений
 *        (пример: ['u.full_name', 'u.email', "to_char(a.start_at,'YYYY-MM-DD HH24:MI')"])
 * @param {number} [startIndex=1]        начальный номер $-плейсхолдера PostgreSQL
 * @returns {{ where: string, params: any[], nextIndex: number }}
 */
function buildIlikeFilter(query, fields, startIndex = 1) {
  const trimmed = (query == null ? '' : String(query)).trim();
  if (!trimmed || !fields || fields.length === 0) {
    return { where: '', params: [], nextIndex: startIndex };
  }
  // Экранирование спецсимволов LIKE, чтобы '%' и '_' не работали как wildcard.
  const escaped = trimmed.replace(/[\\%_]/g, (c) => '\\' + c);
  const like = `%${escaped}%`;
  const clauses = fields.map((f, i) => `${f} ILIKE $${startIndex + i}`);
  return {
    where: ` AND (${clauses.join(' OR ')}) `,
    params: fields.map(() => like),
    nextIndex: startIndex + fields.length,
  };
}

module.exports = { buildIlikeFilter };
```

Семантика:

- Пустая/`null`/`undefined`/whitespace-only `query` → `{ where: '', params: [],
  nextIndex: startIndex }`. Запрос не фильтруется (требования 7.4, 9.4).
- `ILIKE` в PostgreSQL — регистронезависимый аналог `LIKE` (требования 7.3,
  8.2, 9.3). Альтернативно может быть переписан как `lower(field) LIKE
  lower($1)` без потери семантики (для совместимости с коллациями, где
  `ILIKE` может давать нестабильный результат).
- `NULL` в колонке поиску **не соответствует**: `NULL ILIKE '%...%'` → `NULL`
  → строка не попадает в выборку. Это явное требование пользователя и оно
  поддерживается стандартным поведением SQL, никакого `COALESCE` к пустой
  строке не делаем.
- Спецсимволы `%`, `_`, `\` экранируются, чтобы поисковая строка
  «50%» искала именно подстроку `50%`, а не «50» + любая подстрока.
- Параметры передаются через `$1, $2, …` — защита от SQL-инъекций.

#### Поля поиска по сущности

Перечень фиксирован требованиями 7.1, 7.2, 8.1, 9.2 и закреплён константами
в каждой модели:

| Сущность         | SQL-поля для `buildIlikeFilter`                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| Service          | `s.name`, `s.description`, `c.name` (через `JOIN service_categories c`)                                    |
| Service_Category | `c.name`                                                                                                   |
| Master           | `u.full_name`, `u.email`, `u.phone`, `m.specialization`, `m.bio`                                           |
| Client           | `u.full_name`, `u.email`, `u.phone`, `u.login`                                                             |
| User             | `u.login`, `u.full_name`, `u.email`, `u.phone`, `r.code` (через `JOIN roles r`)                            |
| Appointment      | `cu.full_name`, `mu.full_name`, `s.name`, `to_char(a.start_at,'YYYY-MM-DD HH24:MI')`, `a.status::text`     |
| Schedule         | `u.full_name` (мастер), `to_char(sc.work_date,'YYYY-MM-DD')`                                               |

#### Валидация параметра `q`

`q` — необязателен, должен быть строкой. Эндпоинт отвергает запрос с HTTP 400
и кодом `invalid_query`, если:

- `q` присутствует и **не строка** (например, массив);
- длина `q` после `trim` превышает 200 символов.

Пустая строка и отсутствие `q` — валидные случаи (полный список без фильтра).

### Appointment_Manager

#### Перенос и отмена для master/admin

Маршруты остаются прежними:

- `POST /api/appointments/:id/reschedule` — body `{ time_slot_id }`.
- `POST /api/appointments/:id/cancel` — body пустое.

Расширяется проверка прав в контроллере:

```js
function assertCanModifyAppointment(actor, appointment) {
  if (actor.role === 'admin') return;                 // любой
  if (actor.role === 'master' && appointment.master_id === actor.id) return;
  if (actor.role === 'client' && appointment.client_id === actor.id) return;
  throw new ForbiddenError('Нет доступа к чужой записи');
}
```

Логика валидации целевого слота при `reschedule` остаётся прежней (см.
`Appointment.reschedule`): целевой слот должен существовать, принадлежать
тому же мастеру, иметь статус `free`, суммарная длительность подряд идущих
слотов — не меньше длительности услуги. При нарушении — HTTP 409.

При успешном переносе:

- `start_at`, `end_at` записи обновляются;
- ранее занятые `time_slots.status` → `free`;
- целевые `time_slots.status` → `busy`;
- `appointments.status` → `Rescheduled`;
- добавляется `appointment_status_history` (from_status → `Rescheduled`,
  changed_by = id вызвавшего).

При отмене — `appointments.status` → `Cancelled`, связанные слоты в `free`,
запись в `appointment_status_history`.

#### Status_Dropdown и `setStatus` с произвольными переходами

Новый эндпоинт `POST /api/appointments/:id/status` body `{ status }`.

Валидация и логика:

1. `id` валиден, запись существует. Иначе 404.
2. `status` принадлежит множеству значений Appointment_Status, кроме
   `Archived`. Иначе 422 (`invalid_status_value`).
3. Доступ:
   - `admin` — любая запись, любой `status` из множества `{ Created, Confirmed,
     InService, Completed, Cancelled, Rescheduled }`;
   - `master` — только записи, где он исполнитель, статусы те же;
   - `client` — только собственные записи в статусе `Created`/`Confirmed`/
     `Rescheduled`, и только `status === 'Cancelled'`. Любой другой
     `status` от клиента → 403 (`forbidden_status_for_client`); чужая запись
     от клиента → 403 (`forbidden_appointment_owner`).
4. **Идемпотентность (требование 6.7):** если `status === appointment.status`,
   контроллер возвращает `200 { ...appointment, idempotent: true }` **без**
   обращения к БД на запись и **без** добавления `appointment_status_history`.
5. В транзакции:
   - `UPDATE appointments SET status = $1, updated_at = now() WHERE id = $2`;
   - `INSERT INTO appointment_status_history(appointment_id, from_status,
     to_status, changed_by, changed_at) VALUES ($1, $2, $3, $4, now())`.
6. **Внимание:** state machine из базовой системы не применяется — переход
   разрешён любой (требование 6.2). Если будущая логика потребует более
   жёстких ограничений, она вводится отдельным enhancement-ом.
7. Транзакция атомарна: либо обновлены и `appointments`, и
   `appointment_status_history`, либо ни то ни другое.

При смене статуса на `Cancelled` или `Rescheduled` контроллер дополнительно
освобождает связанные слоты (`time_slots.status = 'free'`), при возврате из
`Cancelled` к активному статусу — слоты НЕ занимаются автоматически (требуется
явный `reschedule` для назначения нового слота). Это поведение задокументировано
в коде Appointment.setStatus.

#### Pug-mixin Status_Dropdown

`src/views/partials/statusDropdown.pug`:

```pug
mixin statusDropdown(appointment, currentUser)
  -
    var ALL = ['Created','Confirmed','InService','Completed','Cancelled','Rescheduled'];
    var role = currentUser && currentUser.role;
    var allowed = [];
    if (role === 'admin' || (role === 'master' && appointment.master_id === currentUser.id)) {
      allowed = ALL.filter(function(s){ return s !== appointment.status; });
    } else if (role === 'client'
               && appointment.client_id === currentUser.id
               && ['Created','Confirmed','Rescheduled'].indexOf(appointment.status) >= 0) {
      allowed = ['Cancelled'];
    }
  if allowed.length
    select.status-dropdown(data-appointment-id=appointment.id)
      option(value='', selected) -- статус --
      each s in allowed
        option(value=s)= s
```

В `public/js/app.js` обработчик `change` на `select.status-dropdown` отправляет
`POST /api/appointments/:id/status` с выбранным значением и обновляет строку
по успешному ответу. Особый случай: целевой статус `Rescheduled` поднимает
мини-форму выбора нового слота и перенаправляет на `POST
/api/appointments/:id/reschedule`.

### User_Manager — Last_Active_Admin guard

#### Метод `User.isLastActiveAdmin(userId)`

```js
async function isLastActiveAdmin(userId) {
  const { rows } = await db.query(
    `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'admin' AND u.is_active = TRUE`
  );
  return rows.length === 1 && rows[0].id === Number(userId);
}
```

Свойства:

- pure read-only;
- возвращает `true` ⇔ переданный `userId` — единственный кортеж в выборке;
- для пользователя с другой ролью или `is_active = FALSE` всегда `false`;
- идемпотентный (несколько подряд вызовов дают тот же результат при неизменных
  данных).

#### Проверка в трёх операциях

Вся защита сосредоточена в `src/models/User.js`, чтобы её нельзя было обойти
через другой контроллер:

```js
async function deactivate(id) {
  if (await isLastActiveAdmin(id)) {
    throw new ConflictError({
      code: 'last_active_admin',
      message: 'Невозможно деактивировать единственного активного администратора',
    });
  }
  await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [id]);
}

async function remove(id) {
  if (await isLastActiveAdmin(id)) {
    throw new ConflictError({
      code: 'last_active_admin',
      message: 'Невозможно удалить единственного активного администратора',
    });
  }
  // Мягкое удаление: is_active = FALSE; жёсткое — DELETE — только если
  // нет связанных записей (RESTRICT по FK сработает сам).
  await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [id]);
}

async function setRole(id, role_id) {
  const { rows } = await db.query('SELECT code FROM roles WHERE id = $1', [role_id]);
  const targetCode = rows[0] && rows[0].code;
  if (targetCode !== 'admin' && await isLastActiveAdmin(id)) {
    throw new ConflictError({
      code: 'last_active_admin',
      message: 'Невозможно снять роль администратора с последнего активного администратора',
    });
  }
  await db.query('UPDATE users SET role_id = $1 WHERE id = $2', [role_id, id]);
}
```

`ConflictError` маппится в HTTP 409 глобальным обработчиком.

#### Серверный флаг `is_last_active_admin` в DTO

`GET /api/admin/users` возвращает каждый объект пользователя с дополнительным
полем `is_last_active_admin: boolean`. Реализация — один SQL-запрос с
коррелированным `EXISTS` (без `N+1`):

```sql
SELECT u.*, r.code AS role_code,
       (r.code = 'admin' AND u.is_active
        AND NOT EXISTS (
          SELECT 1 FROM users u2
            JOIN roles  r2 ON r2.id = u2.role_id
           WHERE r2.code = 'admin' AND u2.is_active AND u2.id <> u.id
        )) AS is_last_active_admin
  FROM users u JOIN roles r ON r.id = u.role_id
  /* + ILIKE-фильтр и ORDER BY */
```

Pug использует флаг для блокировки кнопок:

```pug
button.btn-deactivate(disabled=user.is_last_active_admin,
  title=user.is_last_active_admin ? 'Это последний активный администратор' : '')
  | Деактивировать
button.btn-delete(disabled=user.is_last_active_admin,
  title=user.is_last_active_admin ? 'Это последний активный администратор' : '')
  | Удалить
select.role-select(disabled=user.is_last_active_admin)
  each role in roles
    option(value=role.id, selected=role.id===user.role_id)= role.name
```

### Admin CRUD-страницы

Каждая Admin_CRUD_Page (services, categories, masters, clients, appointments,
schedules, users) реализуется одинаковой триадой:

1. **Серверный рендер** Pug-шаблона со списком (контроллер вызывает
   `Model.list({ q })` и передаёт результат в шаблон). Над таблицей — поле
   ввода `<input name="q">` с автосабмитом по `change`/`input` (debounce 300 мс,
   AJAX-обновление таблицы).
2. **Формы создания и редактирования** — модальные окна, отправляются через
   AJAX (`POST /api/admin/<entity>` или `PUT /api/admin/<entity>/:id`).
   Серверная валидация — с возвратом HTTP 422 + `{ error: { code:
   'validation_error', message, fields: { … } } }`; клиент подсвечивает
   поля по `error.fields`.
3. **Подтверждение удаления** — общий миксин `confirmDeleteModal.pug`. Кнопка
   «Удалить» открывает модалку с названием/идентификатором сущности,
   «Отменить» закрывает её без запроса, «Подтвердить» отправляет `DELETE`
   и обновляет таблицу по 200/204.

Соответствие требованиям 11–17 — см. таблицу REST API ниже и Data Models.

### REST API (полный перечень новых и расширяемых маршрутов)

Все маршруты — под `/api`. Все админские маршруты обёрнуты `requireRole('admin')`.
Списочные `GET` принимают необязательный `q`. Тело ошибок единое: `{ error: {
code, message, ... } }`.

| Метод  | URL                                              | Доступ              | Назначение                                                                          |
| ------ | ------------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------- |
| POST   | `/api/admin/services/:id/image`                  | admin               | Загрузка изображения услуги (multipart `image`, требования 1.1, 2.1)               |
| DELETE | `/api/admin/services/:id/image`                  | admin               | Удаление изображения услуги (требование 2.3)                                       |
| POST   | `/api/admin/masters/:id/image`                   | admin               | Загрузка фото мастера (multipart `photo`, требования 1.2, 2.2)                     |
| DELETE | `/api/admin/masters/:id/image`                   | admin               | Удаление фото мастера (требование 2.4)                                             |
| POST   | `/api/appointments/:id/reschedule`               | client/master/admin | (расширение) master — свои, admin — любые (требования 4.1–4.5)                     |
| POST   | `/api/appointments/:id/cancel`                   | client/master/admin | (расширение) master — свои, admin — любые (требования 5.1–5.4)                     |
| POST   | `/api/appointments/:id/status`                   | client/master/admin | произвольные переходы для master/admin; client → только Cancelled (требования 6.1–6.7) |
| GET    | `/api/admin/users?q=`                            | admin               | список пользователей (+ `is_last_active_admin`, требования 9.2, 17.1)              |
| POST   | `/api/admin/users`                               | admin               | создание пользователя (требование 17.2)                                            |
| PUT    | `/api/admin/users/:id`                           | admin               | редактирование, смена пароля и роли с last-admin guard (требования 17.3, 10.3)     |
| PATCH  | `/api/admin/users/:id/active`                    | admin               | активация/деактивация с last-admin guard (требования 17.5, 10.1)                   |
| DELETE | `/api/admin/users/:id`                           | admin               | мягкое удаление с last-admin guard (требования 17.4, 10.2)                         |
| GET    | `/api/admin/clients?q=`                          | admin               | список клиентов (требования 9.2, 14.1)                                             |
| POST   | `/api/admin/clients`                             | admin               | создание клиента (требование 14.2)                                                 |
| PUT    | `/api/admin/clients/:id`                         | admin               | редактирование (требование 14.3)                                                   |
| DELETE | `/api/admin/clients/:id`                         | admin               | мягкое удаление (требование 14.4)                                                  |
| GET    | `/api/admin/masters?q=`                          | admin               | список мастеров (требования 9.2, 13.1)                                             |
| POST   | `/api/admin/masters`                             | admin               | создание мастера (`users` + `masters`, требование 13.2)                            |
| PUT    | `/api/admin/masters/:id`                         | admin               | редактирование (требование 13.3)                                                   |
| DELETE | `/api/admin/masters/:id`                         | admin               | мягкое удаление (требование 13.4)                                                  |
| GET    | `/api/admin/services?q=`                         | admin               | список услуг (требования 9.2, 11.1)                                                |
| POST   | `/api/admin/services`                            | admin               | создание услуги (требование 11.2)                                                  |
| PUT    | `/api/admin/services/:id`                        | admin               | редактирование (требование 11.3)                                                   |
| DELETE | `/api/admin/services/:id`                        | admin               | мягкое удаление (требование 11.4)                                                  |
| GET    | `/api/admin/service-categories?q=`               | admin               | список категорий (требования 9.2, 12.1)                                            |
| POST   | `/api/admin/service-categories`                  | admin               | создание категории (требование 12.2)                                               |
| PUT    | `/api/admin/service-categories/:id`              | admin               | редактирование категории (требование 12.3)                                         |
| DELETE | `/api/admin/service-categories/:id`              | admin               | удаление; 409 если есть связанные услуги (требования 12.4, 12.5)                   |
| GET    | `/api/admin/schedules?q=`                        | admin               | список расписаний (требования 9.2, 16.1)                                           |
| POST   | `/api/admin/schedules`                           | admin               | создание + генерация слотов (требование 16.2)                                      |
| PUT    | `/api/admin/schedules/:id`                       | admin               | редактирование; 409 если есть busy-слоты (требования 16.3, 16.4)                   |
| DELETE | `/api/admin/schedules/:id`                       | admin               | удаление; 409 если есть busy-слоты (требования 16.5, 16.6)                         |
| GET    | `/api/admin/appointments?q=`                     | admin               | список записей (требования 9.2, 15.1)                                              |
| POST   | `/api/admin/appointments`                        | admin               | создание записи от лица клиента (требование 15.2)                                  |
| PUT    | `/api/admin/appointments/:id`                    | admin               | редактирование с валидациями; 409 при нарушении (требование 15.3)                  |
| DELETE | `/api/admin/appointments/:id`                    | admin               | удаление, освобождение слотов, удаление статус-истории CASCADE (требование 15.4)   |

## Data Models

### Дельта схемы

Стек — PostgreSQL. Поля `services.image_url`, `masters.photo_url`,
`service_categories.sort_order` и таблица `appointment_status_history`
включаются в полный `scripts/schema.sql`. Для уже развёрнутой БД создаётся
отдельный идемпотентный скрипт миграции.

#### Дельта DDL (PostgreSQL, фрагменты в `scripts/schema.sql`)

```sql
ALTER TABLE service_categories
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

ALTER TABLE services
  ADD COLUMN IF NOT EXISTS image_url VARCHAR(512);

ALTER TABLE masters
  ADD COLUMN IF NOT EXISTS photo_url VARCHAR(512);

CREATE TABLE IF NOT EXISTS appointment_status_history (
    id            SERIAL PRIMARY KEY,
    appointment_id INTEGER NOT NULL,
    from_status    VARCHAR(32),
    to_status      VARCHAR(32) NOT NULL,
    changed_by     INTEGER NOT NULL,
    changed_at     TIMESTAMP NOT NULL DEFAULT now(),
    comment        VARCHAR(255),
    CONSTRAINT fk_ash_appointment FOREIGN KEY (appointment_id)
        REFERENCES appointments(id) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_ash_changed_by  FOREIGN KEY (changed_by)
        REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ash_appointment
    ON appointment_status_history (appointment_id, changed_at);
```

#### `scripts/migrations/001_salon_enhancements.sql` (идемпотентный патч)

```sql
-- 001_salon_enhancements.sql
-- Цель: довести схему до состояния salon-enhancements design.md.
-- PostgreSQL. Идемпотентен (IF NOT EXISTS / CREATE TABLE IF NOT EXISTS).

BEGIN;

ALTER TABLE service_categories
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

ALTER TABLE services
  ADD COLUMN IF NOT EXISTS image_url VARCHAR(512);

ALTER TABLE masters
  ADD COLUMN IF NOT EXISTS photo_url VARCHAR(512);

CREATE TABLE IF NOT EXISTS appointment_status_history (
    id             SERIAL PRIMARY KEY,
    appointment_id INTEGER NOT NULL,
    from_status    VARCHAR(32),
    to_status      VARCHAR(32) NOT NULL,
    changed_by     INTEGER NOT NULL,
    changed_at     TIMESTAMP NOT NULL DEFAULT now(),
    comment        VARCHAR(255),
    CONSTRAINT fk_ash_appointment FOREIGN KEY (appointment_id)
        REFERENCES appointments(id) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_ash_changed_by  FOREIGN KEY (changed_by)
        REFERENCES users(id)        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ash_appointment
    ON appointment_status_history (appointment_id, changed_at);

COMMIT;
```

`scripts/migrate.js` обновляется: после применения базового `schema.sql`
прокручивает `scripts/migrations/*.sql` в лексикографическом порядке.

### ER-дельта

```mermaid
erDiagram
    services {
      int id PK
      varchar name
      numeric base_price
      varchar image_url "NULL → placeholder"
    }
    masters {
      int user_id PK
      varchar specialization
      text bio
      varchar photo_url "NULL → placeholder"
    }
    service_categories {
      int id PK
      varchar name
      int sort_order "DEFAULT 0"
    }
    appointment_status_history {
      int id PK
      int appointment_id FK
      varchar from_status
      varchar to_status
      int changed_by FK
      timestamp changed_at
    }
    appointments ||--o{ appointment_status_history : "history"
    users        ||--o{ appointment_status_history : "changed_by"
```

### DTO-форматы (ответы API)

```ts
// GET /api/admin/users
type UserDTO = {
  id: number;
  login: string;
  full_name: string;
  email: string;
  phone: string;
  role_id: number;
  role_code: 'admin' | 'master' | 'client';
  is_active: boolean;
  is_last_active_admin: boolean;
  created_at: string; // ISO
};

// POST/DELETE /api/admin/services/:id/image
type ServiceImageDTO = { id: number; image_url: string | null };

// POST /api/appointments/:id/status
type AppointmentDTO = {
  id: number;
  client_id: number;
  master_id: number;
  service_id: number;
  start_at: string; // ISO
  end_at: string;   // ISO
  status: 'Created' | 'Confirmed' | 'InService' | 'Completed'
        | 'Cancelled' | 'Rescheduled' | 'Archived';
  base_price: number;
  actual_price: number | null;
  idempotent?: boolean; // выставляется при no-op (req. 6.7)
};

// Ошибки (любой эндпоинт)
type ErrorDTO = { error: { code: string; message: string; fields?: object } };
```



## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Этот раздел формулирует универсально квантифицированные свойства, выведенные
из prework-анализа требований 1–17. Свойства, признанные нетестируемыми
property-методом (UI-эстетика, заглушка-плейсхолдер, текст модального окна),
вынесены в Testing Strategy как unit/example-тесты.

### Property 1: Загрузка медиа сохраняет файл и обновляет URL

*For any* сущности E ∈ {Service, Master} и любого валидного файла изображения
(MIME ∈ Allowed_Image_Format, размер ≤ Max_Image_Size), загрузка через
Media_Manager приводит к тому, что в БД соответствующее поле
(`services.image_url` или `masters.photo_url`) содержит относительный путь
вида `/uploads/<entity>/<uuid>.<ext>`, и файл по этому пути физически
существует в `public/uploads/<entity>/`. Если у сущности уже было задано
изображение, то после загрузки старый файл в ФС отсутствует.

**Validates: Requirements 1.1, 1.2, 2.1, 2.2**

### Property 2: Невалидный MIME отклоняется без побочных эффектов

*For any* файла с MIME-типом, не входящим в Allowed_Image_Format, загрузка
завершается HTTP 400, ни один файл не появляется в `public/uploads/`, и
поле изображения сущности в БД не изменяется.

**Validates: Requirements 1.3**

### Property 3: Имена загружаемых файлов уникальны

*For any* последовательности из N успешных загрузок (N ≥ 2), все полученные
имена файлов попарно различны и каждое имя удовлетворяет шаблону
`<UUIDv4>.<ext>`, где `ext ∈ {.jpg, .png, .webp}` соответствует MIME-типу
файла.

**Validates: Requirements 1.5**

### Property 4: Удаление изображения обнуляет поле и удаляет файл

*For any* сущности E ∈ {Service, Master} с непустым `image_url`/`photo_url`,
после вызова DELETE-эндпоинта изображения соответствующее поле в БД
становится `NULL`, а файл по предыдущему пути отсутствует в файловой
системе.

**Validates: Requirements 2.3, 2.4**

### Property 5: Перенос записи обновляет состояние слотов и статуса

*For any* записи `a`, действующего пользователя `actor` ∈ {admin, master с
`master_id = a.master_id`} и валидного целевого набора слотов `T`
(существующие, принадлежащие `a.master_id`, в статусе `free`, суммарной
длительности ≥ длительности услуги), после reschedule-операции выполняется
конъюнкция: `a.start_at`/`a.end_at` соответствуют T, ранее занятые слоты в
статусе `free`, слоты T в статусе `busy`, `a.status = 'Rescheduled'`.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 6: Невалидный целевой слот не меняет состояние

*For any* записи `a` и невалидного целевого слота (несуществующего, чужого
мастера, busy, недостаточной длительности), reschedule завершается HTTP 409,
а состояние таблиц `appointments`, `time_slots`,
`appointment_status_history` идентично состоянию до запроса.

**Validates: Requirements 4.4**

### Property 7: Изоляция доступа по владельцу записи

*For any* записи `a` и пользователя `actor`, такого что `actor.role ∈
{master, client}` и `actor` не является владельцем `a` для своей роли
(`master` ⇒ `actor.id ≠ a.master_id`; `client` ⇒ `actor.id ≠ a.client_id`),
любая мутирующая операция над `a` (cancel, reschedule, setStatus) даёт
HTTP 403, а состояние БД не меняется.

**Validates: Requirements 4.5, 5.3, 6.5**

### Property 8: Отмена записи освобождает слоты

*For any* записи `a` и пользователя `actor` ∈ {admin, master с `master_id =
a.master_id`}, после cancel-операции `a.status = 'Cancelled'` и все слоты,
ранее связанные с `a`, имеют статус `free`.

**Validates: Requirements 5.1, 5.2**

### Property 9: Произвольные переходы статусов разрешены для admin/master

*For any* записи `a` и пользователя `actor` ∈ {admin, master с `master_id =
a.master_id`}, и любого целевого статуса `s` ∈ {Created, Confirmed,
InService, Completed, Cancelled, Rescheduled} c `s ≠ a.status`, операция
setStatus(`a`, `s`) завершается HTTP 200, и `a.status = s` после операции
(никакая матрица переходов отказов не порождает).

**Validates: Requirements 6.1, 6.2**

### Property 10: Клиент ограничен сменой на Cancelled

*For any* записи `a` и клиента `actor` с `actor.id = a.client_id`, операция
setStatus(`a`, `s`) с `s ≠ 'Cancelled'` завершается HTTP 403, а `a.status`
не меняется. Если же `s = 'Cancelled'` и `a.status ∈ {Created, Confirmed,
Rescheduled}`, операция успешна.

**Validates: Requirements 6.3, 6.4**

### Property 11: Успешная смена статуса добавляет запись в журнал

*For any* успешной операции, изменяющей статус записи (cancel, reschedule,
setStatus), в `appointment_status_history` появляется ровно одна новая
строка с полями `appointment_id = a.id`, `from_status` равным предыдущему
статусу, `to_status` равным новому статусу, `changed_by` равным `actor.id`,
и `changed_at` ≥ времени запуска запроса.

**Validates: Requirements 5.4, 6.6**

### Property 12: Идемпотентность смены статуса на текущий

*For any* записи `a` и пользователя `actor`, операция setStatus(`a`,
`a.status`) завершается HTTP 200 без изменений в `appointments` (включая
`updated_at`) и без новой строки в `appointment_status_history`.

**Validates: Requirements 6.7**

### Property 13: Поиск возвращает в точности соответствующие подстроке записи

*For any* сущности E с фиксированным набором поисковых полей F_E, любого
датасета D объектов E и любой строки `q`, результат списочного эндпоинта с
параметром `q` равен `{ x ∈ D | q пуста ИЛИ ∃ f ∈ F_E: f(x) ≠ NULL ∧
lower(f(x)) содержит lower(q) как подстроку }`. В частности: пустая `q`
даёт полный D (без фильтрации); `NULL`-значения полей не порождают
совпадения.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 8.2, 9.1, 9.2, 9.3, 9.4**

### Property 14: Мастер видит только свои записи в поиске

*For any* мастера `m`, датасета записей D и строки `q`, результат
`/account/master?q=...` есть подмножество `{ a ∈ D | a.master_id = m.id }`
(пересечённое с условием подстроки из Property 13).

**Validates: Requirements 8.1, 8.3**

### Property 15: Last_Active_Admin защищён от трёх операций

*For any* конфигурации таблицы `users`, в которой ровно один пользователь
`u` имеет `role = admin` и `is_active = TRUE`: операции
`User.deactivate(u.id)`, `User.remove(u.id)` и `User.setRole(u.id,
roleId ≠ admin)` отклоняются с HTTP 409 и кодом `last_active_admin`, при
этом значения `users.is_active`, `users.role_id` и сам факт наличия
строки `u` в таблице остаются неизменными.

**Validates: Requirements 10.1, 10.2, 10.3**

### Property 16: Серверный флаг `is_last_active_admin` согласован с состоянием

*For any* строки в ответе `GET /api/admin/users` поле
`is_last_active_admin = true` тогда и только тогда, когда соответствующий
пользователь — единственный с `role = admin` и `is_active = TRUE` в БД.

**Validates: Requirements 10.4**

### Property 17: CRUD-round-trip для админских сущностей

*For any* сущности E ∈ {Service, ServiceCategory, Master, Client, User,
Appointment, Schedule} и валидного DTO формы `f`: после POST(`f`)
последующий список содержит запись с теми же значениями полей `f`; после
PUT(`id`, `f'`) запись `id` в списке имеет значения `f'`; после
DELETE(`id`) для сущностей с soft-delete запись отсутствует в списке
активных и помечена `is_active = FALSE`, для сущностей без soft-delete —
отсутствует физически.

**Validates: Requirements 11.1–11.4, 12.1–12.3, 13.1–13.4, 14.1–14.4, 15.1–15.2, 16.1–16.3, 17.1–17.3, 17.5**

### Property 18: Удаление категории с привязанными услугами отклоняется

*For any* категории `c` и непустого множества услуг `S` с `s.category_id =
c.id` для каждого `s ∈ S`, DELETE `/api/admin/service-categories/c.id`
завершается HTTP 409 с кодом `category_has_services`, и состояние таблиц
`service_categories` и `services` не меняется.

**Validates: Requirements 12.4, 12.5**

### Property 19: Расписание с busy-слотами не правится и не удаляется

*For any* расписания `sc`, у которого хотя бы один связанный
`time_slots.status = 'busy'`, операции PUT и DELETE на
`/api/admin/schedules/sc.id` завершаются HTTP 409, а состояние
`schedules` и `time_slots` не меняется.

**Validates: Requirements 16.4, 16.6**

### Property 20: Удаление записи каскадирует на историю статусов

*For any* записи `a` и непустой выборки строк `H = { h ∈
appointment_status_history | h.appointment_id = a.id }`, после успешного
DELETE `/api/admin/appointments/a.id` все строки H удалены из
`appointment_status_history`, а связанные `time_slots` имеют статус
`free`.

**Validates: Requirements 15.4**

### Property 21: bcrypt round-trip для пароля пользователя

*For any* пользователя `u`, созданного админом через POST
`/api/admin/users` с паролем `p`, выполняется
`bcrypt.compareSync(p, u.password_hash) === true`. Аналогично, после PUT
`/api/admin/users/:id` с новым паролем `p'`,
`bcrypt.compareSync(p', u.password_hash) === true`.

**Validates: Requirements 17.2, 17.3**

## Error Handling

Единый формат тела ошибки для всех API-эндпоинтов:

```json
{ "error": { "code": "<machine_code>", "message": "<человекочитаемое>", "fields": { } } }
```

Поле `fields` опционально (присутствует только для 422 — содержит карту
`{ имя_поля: текст_ошибки }` для подсветки в формах).

### Сводная таблица HTTP-кодов и кодов ошибок

| HTTP | Код                          | Когда                                                                   | Источник требований |
| ---- | ---------------------------- | ----------------------------------------------------------------------- | ------------------- |
| 400  | `invalid_image_format`       | MIME файла не в Allowed_Image_Format                                    | 1.3                 |
| 400  | `image_too_large`            | Размер файла > Max_Image_Size                                           | 1.4                 |
| 400  | `invalid_query`              | `q` не строка или длиной > 200                                          | 7, 8, 9             |
| 401  | `unauthorized`               | Нет сессии при доступе к защищённому эндпоинту                          | базовая система     |
| 403  | `forbidden_appointment_owner`| master/client пытается работать с чужой записью                         | 4.5, 5.3, 6.5       |
| 403  | `forbidden_status_for_client`| client пытается перевести запись в статус ≠ Cancelled                   | 6.4                 |
| 403  | `forbidden_role`             | Не-admin обращается к `/api/admin/...`                                  | 11–17, 9            |
| 404  | `not_found`                  | Сущность по `:id` не найдена                                            | все CRUD            |
| 409  | `last_active_admin`          | Попытка деактивации/удаления/смены роли последнего активного админа    | 10.1, 10.2, 10.3    |
| 409  | `slot_unavailable`           | Целевой слот busy / нет / чужой / недостаточной длительности            | 4.4, 15.3           |
| 409  | `category_has_services`      | DELETE категории с связанными услугами                                  | 12.5                |
| 409  | `schedule_has_busy_slots`    | PUT/DELETE расписания с занятыми слотами                                | 16.4, 16.6          |
| 422  | `validation_error`           | Поля формы CRUD не прошли валидацию (с `fields`)                        | 11–17 (формы)       |
| 500  | `internal_error`             | Любая необработанная ошибка                                             | базовая система     |

### Реализация

- Используются существующие классы ошибок из `src/errors/index.js`
  (`AppError`, `ValidationError`, `ForbiddenError`, `ConflictError`,
  `NotFoundError`). При необходимости добавляются новые подклассы под
  специфичные коды (`SlotUnavailableError`, `LastActiveAdminError` и т. д.).
- Глобальный error-handler в `src/app.js` маппит классы на HTTP-коды и
  возвращает тело `{ error: { code, message, fields? } }`. `multer`-ошибки
  (`LIMIT_FILE_SIZE`, кастомные `invalid_image_format`) перехватываются в
  обёртке-middleware, которая вешается сразу за `upload.single(...)` и
  превращает их в `AppError` с нужным `code`/`httpStatus` до глобального
  handler-а.
- Логи: `console.warn` для предупреждений (отсутствие файла при удалении —
  требование 2.5), `console.error` для 5xx.
- Транзакции: каждое изменение БД, вовлекающее >1 таблицы (загрузка
  изображения + обновление поля; смена статуса + история; reschedule), в
  `withTransaction(client => …)` через `pg.Pool.connect()` с `BEGIN`/
  `COMMIT`/`ROLLBACK`. Удаление файла из ФС — **после** коммита, ошибка
  `ENOENT` — `console.warn` без отката.

## Testing Strategy

### Стек тестирования

- **Test runner**: `mocha` (уже в `package.json`).
- **Assertions**: `chai`.
- **HTTP integration**: `supertest`.
- **Property-based testing**: `fast-check` (добавляется в `devDependencies`).
- **Команда**: `npm test` запускает все тесты по маске
  `tests/**/*.test.js` (уже сконфигурировано).

### Структура тестов

```
tests/
  unit/
    services/
      Search_Service.test.js              # property-тесты buildIlikeFilter
    middleware/
      upload.test.js                      # MIME/size/uuid (unit + property)
    models/
      User.test.js                        # isLastActiveAdmin, last-admin guard (unit + property)
      Appointment.test.js                 # setStatus идемпотентность (property)
    views/
      statusDropdown.test.js              # рендер mixin (unit/property)
  integration/
    media.test.js                         # POST/DELETE image (supertest)
    appointment-status.test.js            # cancel/reschedule/setStatus с разными ролями
    search.test.js                        # /admin/*?q=…, /services?q=, /masters?q=
    admin-crud.test.js                    # round-trip CRUD каждой сущности
    last-active-admin.test.js             # 409 на deactivate/delete/changeRole
  helpers/
    db.js                                 # createTestDb, withTransaction, truncateAll
    fixtures.js                           # arbitraries для fast-check
```

### Дуальный подход

- **Unit-тесты** проверяют конкретные примеры, граничные случаи и
  сообщения об ошибках:
  - 5MB+1 байт → 400 `image_too_large` (требование 1.4).
  - DELETE при отсутствующем файле → 200 + warn-лог (требование 2.5).
  - Раздача `/uploads/x.png` без сессии → 200 (требование 1.6).
  - Текст модалки подтверждения удаления (требование 18.1).
  - Snapshot-ы Pug-рендера карточек services/masters (требования 3.1–3.6).
  - JS-обработчики (Cancel в модалке, alert по 409) — требования 10.5, 11.5,
    18.2, 18.3.
- **Integration-тесты** через `supertest` гоняют реальный Express-app
  против test-БД (отдельная `salon_test` PostgreSQL DB) — для каждого
  REST-маршрута есть happy-path и ключевые отказные ветки.
- **Property-based тесты** покрывают универсальные свойства из раздела
  Correctness Properties.

### Property-based тесты

Каждый property-тест:

- запускает **минимум 100 итераций** (`fc.assert(prop, { numRuns: 100 })`);
- помечается комментарием в формате
  `// Feature: salon-enhancements, Property N: <текст>`;
- использует общие arbitraries из `tests/helpers/fixtures.js`
  (генераторы users, services, schedules, time slots, image buffers);
- работает с реальной test-БД: перед каждой итерацией — `truncateAll()`,
  затем заполнение из arbitrary, затем вызов API, затем проверка
  инвариантов.

Минимальный обязательный набор property-based тестов в этом этапе
(остальные свойства реализуются как unit/integration или в последующих
итерациях, чтобы балансировать стоимость и покрытие):

| Файл                                       | Property | Свойство                                          |
| ------------------------------------------ | -------- | ------------------------------------------------- |
| `tests/unit/services/Search_Service.test.js` | 13     | поиск возвращает ровно подстрочные совпадения     |
| `tests/unit/middleware/upload.test.js`     | 3        | uuid-имена попарно различны                       |
| `tests/unit/models/Appointment.test.js`    | 12       | идемпотентность setStatus при том же статусе      |
| `tests/integration/media.test.js`          | 1, 4     | upload пишет URL+файл, повторный upload удаляет старый; DELETE обнуляет URL+файл |
| `tests/integration/appointment-status.test.js` | 9, 11 | произвольные переходы для admin/master; запись в истории |
| `tests/integration/last-active-admin.test.js` | 15    | три операции отклоняются для последнего активного admin |
| `tests/integration/admin-crud.test.js`     | 17       | CRUD-round-trip (параметризовано по сущности)     |

Этот набор закрывает критические инварианты системы (медиа,
авторизация, last-admin guard, идемпотентность статуса, поиск, CRUD).
Остальные свойства из раздела Correctness Properties (2, 5, 6, 7, 8, 10,
14, 16, 18, 19, 20, 21) выражаются как обычные integration-тесты с
несколькими представительными примерами либо как граничные unit-тесты —
их универсальность вторичная и стоимость PBT-генерации не оправдана.

### Конфигурация property-based тестов

```js
// tests/helpers/fixtures.js (фрагмент)
const fc = require('fast-check');

const arbServiceForm = fc.record({
  name: fc.string({ minLength: 1, maxLength: 64 }).filter(s => s.trim()),
  description: fc.option(fc.string({ maxLength: 256 }), { nil: null }),
  duration_min: fc.integer({ min: 15, max: 480 }).map(x => x - (x % 15)),
  base_price: fc.integer({ min: 0, max: 100000 }).map(x => x / 100),
  category_id: fc.constantFrom(1, 2, 3),
});

const arbImageBuffer = fc.tuple(
  fc.constantFrom('image/jpeg', 'image/png', 'image/webp'),
  fc.uint8Array({ minLength: 16, maxLength: 1024 * 100 })
);

module.exports = { arbServiceForm, arbImageBuffer };
```

```js
// tests/unit/services/Search_Service.test.js (фрагмент)
const fc = require('fast-check');
const { buildIlikeFilter } = require('../../../src/services/Search_Service');

describe('Search_Service.buildIlikeFilter', function () {
  // Feature: salon-enhancements, Property 13: search returns substring matches only
  it('returns substring-match-only result set', function () {
    fc.assert(
      fc.property(
        fc.array(fc.record({ name: fc.string(), email: fc.string() }), { minLength: 0, maxLength: 50 }),
        fc.string(),
        (dataset, q) => {
          const expected = (q || '').trim() === ''
            ? dataset
            : dataset.filter(x =>
                x.name.toLowerCase().includes(q.toLowerCase()) ||
                x.email.toLowerCase().includes(q.toLowerCase()));
          // эмулируем in-memory: считаем количество и проверяем подстрочную семантику
          // (реальный SQL-вариант покрывается в integration/search.test.js)
          // ... (внутри: in-memory фильтр + сравнение с expected)
        }
      ),
      { numRuns: 100 }
    );
  });
});
```

```js
// tests/integration/last-active-admin.test.js (фрагмент)
const fc = require('fast-check');
// Feature: salon-enhancements, Property 15: last active admin guard
it('rejects deactivate/delete/setRole on last active admin', async function () {
  await fc.assert(
    fc.asyncProperty(
      arbUserPoolWithExactlyOneActiveAdmin,
      async (pool) => {
        await truncateAll();
        await seedUsers(pool);
        const lastAdmin = pool.find(u => u.role === 'admin' && u.is_active);
        // три операции, каждая ожидает 409 + неизменность БД
        // ... (через supertest)
      }
    ),
    { numRuns: 100 }
  );
});
```

### Acceptance-checklist

- `npm test` зелёный.
- В `tests/unit/` ≥ 7 файлов, в `tests/integration/` ≥ 5 файлов.
- В тестах не менее 7 property-based проверок (см. таблицу выше), каждый
  с `numRuns: 100`.
- Каждый property-тест помечен комментарием со ссылкой на номер свойства
  из `design.md`.
- В CI (если настроен) — отдельная test-БД, миграции применяются перед
  каждым запуском (`npm run db:migrate`).
