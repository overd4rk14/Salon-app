'use strict';

/**
 * Контроллер записей (Appointment) — HTML-страница мастера бронирования и
 * REST-эндпоинты управления жизненным циклом записи.
 *
 * Модель `Appointment` владеет state machine (Property 10) и всеми
 * инвариантами работы со слотами. Задача контроллера — валидация входа,
 * проверка ролей/владения (на уровне «кто может вообще трогать запись»
 * делегируется модели), сериализация успешного ответа в JSON и
 * проксирование ошибок в глобальный обработчик через `next(err)`.
 *
 * Требования: 6.1, 6.4, 6.5, 6.7, 7.1, 7.2, 7.3, 7.5, 8.1, 8.2, 8.3,
 *             9.2, 9.3, 9.4, 13.5, 13.6, 14.5, 14.6, 16.4.
 */

const Appointment = require('../models/Appointment');
const {
  NotFoundError,
  ValidationError,
  ForbiddenError,
} = require('../errors');
const { isPositiveInt, isNonNegativeNumber } = require('../utils/validators');

// --- helpers ----------------------------------------------------------------

/**
 * Машинный код роли из сессии. Поддерживает обе формы DTO, используемые в
 * проекте: вложенный `user.role.code` (как в `User.mapRow`) и плоское
 * `user.role_code` (как в `req.session.user`, собранном `authController`).
 *
 * @param {object|null|undefined} user
 * @returns {string|null}
 */
function roleOf(user) {
  if (!user) return null;
  if (user.role && typeof user.role === 'object' && user.role.code) {
    return String(user.role.code);
  }
  if (user.role_code) return String(user.role_code);
  if (typeof user.role === 'string') return user.role;
  return null;
}

/**
 * Преобразует значение в положительное целое или возвращает `null`, если
 * оно не парсится. Используется для обязательных идентификаторов в теле
 * запроса: service_id, master_id, time_slot_id.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
function toPositiveInt(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return isPositiveInt(n) ? n : null;
}

/**
 * Парсит id записи из `req.params.id`. Возвращает положительное целое либо
 * бросает `ValidationError`. Отдельный хелпер нужен, чтобы не повторять
 * одну и ту же проверку в четырёх API-эндпоинтах.
 *
 * @param {unknown} raw
 * @returns {number}
 */
function parseAppointmentId(raw) {
  const id = toPositiveInt(raw);
  if (id === null) {
    throw new ValidationError('Некорректный идентификатор записи', {
      errors: [{ field: 'id', message: 'Ожидается положительное целое' }],
    });
  }
  return id;
}

/**
 * Нормализует опциональный `status` из query-параметра в значение, которое
 * принимает модель. Любые другие значения возвращаются как `undefined` —
 * модель интерпретирует это как «без фильтра по статусу».
 *
 * @param {unknown} raw
 * @returns {'active'|'history'|undefined}
 */
function normalizeMineStatus(raw) {
  if (raw === 'active' || raw === 'history') return raw;
  return undefined;
}

// --- controllers ------------------------------------------------------------

/**
 * GET `/appointments/new` — страница мастера записи (четырёхшаговый wizard).
 *
 * Middleware `requireRole('client')` гарантирует, что сюда попадает только
 * аутентифицированный клиент (требование 6.1, 6.6); поэтому здесь
 * дополнительная проверка роли не нужна.
 *
 * Поддерживаются query-параметры предвыбора:
 *   - `service_id` — авто-выбор услуги на шаге 1;
 *   - `master_id`  — авто-выбор мастера на шаге 2;
 *   - `date`       — предзаполнение даты на шаге 3.
 * Значения передаются в шаблон как `preselected.*` и выставляются клиентским
 * скриптом через `data-preselect-*`.
 */
async function bookingPage(req, res, next) {
  try {
    const preselected = {
      service_id: toPositiveInt(req.query.service_id),
      master_id: toPositiveInt(req.query.master_id),
      // Дата — строка `YYYY-MM-DD`; отдаём как есть, клиентский wizard
      // сверит её с min/max при выставлении в input[type=date].
      date: typeof req.query.date === 'string' ? req.query.date : null,
    };
    res.render('appointments/book', {
      title: 'Новая запись',
      preselected,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST `/api/appointments` — создание записи.
 *
 * Роль: только `client` может создавать запись от своего имени (требование
 * 6.1, 6.6, 13.5). Админ не создаёт записи за клиентов через этот эндпоинт —
 * для администрирования предусмотрен отдельный интерфейс.
 *
 * Входные поля: `service_id`, `master_id`, `time_slot_id` (все — положительные
 * целые). Все доменные проверки (существование услуги/мастера, свободность
 * слота, соответствие мастера услуге) делегированы `Appointment.create`.
 *
 * Ответ при успехе: HTTP 201 `{ appointment }`.
 */
async function apiCreate(req, res, next) {
  try {
    const user = req.session.user;
    if (roleOf(user) !== 'client') {
      return next(new ForbiddenError('Записаться на услугу может только клиент'));
    }

    const body = req.body || {};
    const serviceId = toPositiveInt(body.service_id);
    const masterId = toPositiveInt(body.master_id);
    const timeSlotId = toPositiveInt(body.time_slot_id);

    const fieldErrors = [];
    if (serviceId === null) fieldErrors.push({ field: 'service_id', message: 'Обязателен идентификатор услуги' });
    if (masterId === null) fieldErrors.push({ field: 'master_id', message: 'Обязателен идентификатор мастера' });
    if (timeSlotId === null) fieldErrors.push({ field: 'time_slot_id', message: 'Обязателен идентификатор слота' });
    if (fieldErrors.length > 0) {
      return next(new ValidationError('Ошибка валидации', { errors: fieldErrors }));
    }

    const appointment = await Appointment.create({
      clientId: user.id,
      masterId,
      serviceId,
      timeSlotId,
    });

    res.status(201).json({ appointment });
  } catch (err) {
    next(err);
  }
}

/**
 * GET `/api/appointments/mine?status=active|history` — «мои записи»
 * в зависимости от роли аутентифицированного пользователя:
 *
 *   - `client` → `Appointment.listForClient(user.id, { status })`
 *   - `master` → `Appointment.listForMaster(user.id, { status })`
 *   - `admin`  → пустой список (для администрирования есть отдельные API;
 *                такое поведение сохраняет единый контракт ответа и не
 *                раскрывает чужих записей случайному клиенту-админу).
 *
 * Требования: 8.5, 9.1, 10.1.
 */
async function apiMine(req, res, next) {
  try {
    const user = req.session.user;
    const status = normalizeMineStatus(req.query.status);
    const role = roleOf(user);

    let appointments = [];
    if (role === 'client') {
      appointments = await Appointment.listForClient(user.id, { status });
    } else if (role === 'master') {
      appointments = await Appointment.listForMaster(user.id, { status });
    } else {
      // admin / guest: этот эндпоинт не предназначен для них.
      appointments = [];
    }

    res.json({ appointments });
  } catch (err) {
    next(err);
  }
}

/**
 * POST `/api/appointments/:id/cancel` — отмена записи.
 *
 * Разграничение «владелец/админ/мастер» реализовано внутри
 * `Appointment.cancel` через `assertRoleCanTransition` (требования 8.1, 8.2,
 * 8.3). Контроллер только валидирует идентификатор и пробрасывает ошибки.
 */
async function apiCancel(req, res, next) {
  try {
    const id = parseAppointmentId(req.params.id);
    const { comment } = req.body || {};
    const appointment = await Appointment.cancel(id, req.session.user, {
      comment: typeof comment === 'string' ? comment : null,
    });
    if (!appointment) return next(new NotFoundError('Запись не найдена'));
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
}

/**
 * POST `/api/appointments/:id/reschedule` — перенос на новый слот.
 *
 * Входные поля: `time_slot_id` — положительное целое, `comment` — опционально.
 * Все доменные инварианты (свобода новой цепочки, принадлежность тому же
 * мастеру, статус записи) проверяются в модели (требования 7.1, 7.2, 7.3,
 * 7.4, 7.5).
 */
async function apiReschedule(req, res, next) {
  try {
    const id = parseAppointmentId(req.params.id);
    const body = req.body || {};
    const newSlotId = toPositiveInt(body.time_slot_id);
    if (newSlotId === null) {
      return next(new ValidationError('Не указан новый слот', {
        errors: [{ field: 'time_slot_id', message: 'Ожидается положительное целое' }],
      }));
    }
    const comment = typeof body.comment === 'string' ? body.comment : null;
    const appointment = await Appointment.reschedule(
      id, req.session.user, newSlotId, { comment }
    );
    if (!appointment) return next(new NotFoundError('Запись не найдена'));
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
}

/**
 * POST `/api/appointments/:id/status` — смена статуса (вне переноса).
 *
 * Тело запроса:
 *   - `status` (string) — целевой статус из ALLOWED_TRANSITIONS
 *     (например, `Confirmed`, `InService`, `Completed`, `Cancelled`).
 *   - `actual_price` (number) — обязательно для `Completed` (требование 9.4,
 *     9.5); для остальных статусов игнорируется моделью.
 *   - `comment` (string, optional) — комментарий в `appointment_status_history`.
 *
 * Для переноса на новый слот нужен отдельный эндпоинт `apiReschedule`:
 * модель намеренно запрещает `Rescheduled` через `setStatus`, потому что
 * перенос требует указания `time_slot_id`.
 */
async function apiSetStatus(req, res, next) {
  try {
    const id = parseAppointmentId(req.params.id);
    const body = req.body || {};
    const status = body.status;
    if (typeof status !== 'string' || status.length === 0) {
      return next(new ValidationError('Необходимо указать целевой статус', {
        errors: [{ field: 'status', message: 'Ожидается строковое значение' }],
      }));
    }

    let actualPrice;
    if (status === 'Completed') {
      const raw = body.actual_price;
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (isNonNegativeNumber(n)) {
        actualPrice = n;
      }
    }

    const comment = typeof body.comment === 'string' ? body.comment : null;

    // salon-enhancements Requirement 6.1, 6.2: для admin/master допустимы
    // любые переходы между шестью статусами (включая откаты к прошлому).
    // Для client — только Cancelled на собственных Created/Confirmed/Rescheduled.
    // Используем setStatusForce, который не применяет матрицу ALLOWED_TRANSITIONS
    // и сам делает идемпотентный no-op, если статус не меняется (Requirement 6.7).
    const appointment = await Appointment.setStatusForce(
      id, req.session.user, status, { actualPrice, comment }
    );
    if (!appointment) return next(new NotFoundError('Запись не найдена'));
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  bookingPage,
  apiCreate,
  apiMine,
  apiCancel,
  apiReschedule,
  apiSetStatus,
};
