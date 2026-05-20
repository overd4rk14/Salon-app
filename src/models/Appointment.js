'use strict';

const { pool, withTransaction } = require('../config/db');
const TimeSlot = require('./TimeSlot');
const Service = require('./Service');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  SlotUnavailableError,
  InvalidTransitionError,
} = require('../errors');
const { isPositiveInt, isNonNegativeNumber } = require('../utils/validators');
const { buildIlikeFilter, validateQuery } = require('../services/Search_Service');

const APPOINTMENT_SEARCH_FIELDS = [
  'cu.full_name',
  'mu.full_name',
  's.name',
  "DATE_FORMAT(a.start_at, '%Y-%m-%d %H:%i')",
  'a.status',
];

/**
 * Агрегат «Запись» (Appointment). Инкапсулирует state machine статусов
 * (Документ 3, рис. 9) и бизнес-правила бронирования. Физическое хранилище —
 * таблицы `appointments`, `appointment_time_slots`, `appointment_status_history`.
 *
 * Ключевые инварианты:
 *   • Переходы статусов ограничены `ALLOWED_TRANSITIONS` (Property 10);
 *     любая попытка выйти за пределы матрицы → `InvalidTransitionError`.
 *   • Операции над слотами выполняются под `SELECT ... FOR UPDATE`, чтобы
 *     гарантировать, что одновременные запросы на одни и те же слоты
 *     не приведут к двойной брони (Property 9, требование 6.5).
 *   • `appointment_status_history` фиксирует каждый переход с указанием
 *     `changed_by` — это источник аудита и часть требований 7.6, 8.4, 9.7.
 *
 * Требования: 6.4, 6.5, 7.1, 7.4, 7.6, 8.1, 8.4, 9.2, 9.3, 9.4, 9.5, 9.7, 12.3.
 */

/**
 * Полная матрица допустимых переходов state machine записи. Экспортируется
 * для property-тестов (Property 10) — чтобы тест мог сгенерировать произвольный
 * (from, to) и проверить, что `setStatus` ведёт себя детерминированно.
 *
 * Базовые «прямые» переходы соответствуют рис. 9 Документа 3. К ним добавлены
 * «обратные» переходы, разрешённые администратору при ручной правке статуса
 * (откат ошибочного действия мастера, возврат отменённой записи и т. п.).
 * Доменные правила, кто именно может выполнить переход, вынесены в
 * `assertRoleCanTransition`.
 */
const ALLOWED_TRANSITIONS = Object.freeze({
  // Прямые переходы (Документ 3, рис. 9):
  Created:     Object.freeze(['Confirmed', 'Cancelled', 'Rescheduled']),
  Confirmed:   Object.freeze(['InService', 'Cancelled', 'Rescheduled', 'Created']),
  InService:   Object.freeze(['Completed', 'Cancelled', 'Confirmed']),
  Rescheduled: Object.freeze(['Confirmed', 'Cancelled', 'Created']),
  // Терминальные «бумажные» состояния — откат к рабочим возможен только админу.
  Completed:   Object.freeze(['Archived', 'InService']),
  Cancelled:   Object.freeze(['Archived', 'Created']),
  Archived:    Object.freeze([]),
});

// Множества статусов для фильтров listForClient/listForMaster. Активные —
// те, где запись ещё «в игре» (клиент/мастер могут на неё повлиять).
// История — завершённые/отменённые/архивированные.
const ACTIVE_STATUSES = Object.freeze([
  'Created', 'Confirmed', 'InService', 'Rescheduled',
]);
const HISTORY_STATUSES = Object.freeze([
  'Completed', 'Cancelled', 'Archived',
]);

// ---------------------------------------------------------------------------
// Helpers: нормализация входа, проверки переходов/ролей, работа с историей.
// ---------------------------------------------------------------------------

/**
 * Извлекает машинный код роли из объекта пользователя. Поддерживает обе
 * формы DTO, встречающиеся в проекте: вложенный справочник (`user.role.code`,
 * User.mapRow) и плоское поле (`user.role_code`, req.session.user). Это
 * повторяет поведение `readRoleCode` из middleware/auth.js; модель не
 * импортирует middleware, чтобы не создавать циклов зависимостей.
 *
 * @param {object|null|undefined} user
 * @returns {string|null}
 */
function readRoleCode(user) {
  if (!user) return null;
  if (user.role && typeof user.role === 'object' && user.role.code) {
    return String(user.role.code);
  }
  if (user.role_code) return String(user.role_code);
  if (typeof user.role === 'string') return user.role;
  return null;
}

/**
 * Бросает `InvalidTransitionError`, если переход `from -> to` не входит в
 * `ALLOWED_TRANSITIONS`. Сообщение содержит оба статуса для удобства
 * диагностики; детали дублируются в поле `details` — их использует
 * глобальный обработчик ошибок при формировании JSON.
 *
 * @param {string} from
 * @param {string} to
 * @returns {void}
 */
function assertTransition(from, to) {
  const allowed = ALLOWED_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    throw new InvalidTransitionError(
      `Недопустимый переход статуса: ${from} → ${to}`,
      { from, to }
    );
  }
}

/**
 * Проверяет, что пользователь `byUser` имеет право выполнить конкретный
 * переход `from -> to` для данной записи. Матрица ролей зафиксирована в
 * design.md (раздел «state machine») и дублирована в комментарии к задаче
 * 11.1 tasks.md. Бросает `ForbiddenError` при несоответствии.
 *
 * Правила владения:
 *   • admin — безусловно разрешено;
 *   • master — может действовать только со своими записями
 *     (`byUser.id === appointment.master_id`);
 *   • client — только со своими (`byUser.id === appointment.client_id`).
 *
 * @param {object} byUser
 * @param {object} appointment — строка `appointments` (должна содержать
 *        `client_id`, `master_id`).
 * @param {string} from
 * @param {string} to
 * @returns {void}
 */
function assertRoleCanTransition(byUser, appointment, from, to) {
  const role = readRoleCode(byUser);
  if (!role || !byUser || byUser.id == null) {
    throw new ForbiddenError('Недостаточно прав для смены статуса записи');
  }
  // Администратор может выполнить любой переход, разрешённый
  // ALLOWED_TRANSITIONS — включая обратные (Confirmed→Created,
  // InService→Confirmed, Cancelled→Created и т. п.).
  if (role === 'admin') return;

  const isMasterSelf =
    role === 'master' && byUser.id === appointment.master_id;
  const isClientSelf =
    role === 'client' && byUser.id === appointment.client_id;

  // Маппинг переходов → допустимые роли. Ключ — строка `${from}->${to}`.
  // Перечислены только «прямые» переходы; обратные доступны только админу
  // (попадают в default ниже и приводят к ForbiddenError).
  const key = `${from}->${to}`;
  switch (key) {
    // --- Действия мастера над собственными записями -----------------------
    case 'Created->Confirmed':
    case 'Rescheduled->Confirmed':
    case 'Confirmed->InService':
    case 'InService->Completed':
      if (!isMasterSelf) {
        throw new ForbiddenError(
          'Этот переход доступен только назначенному мастеру или администратору'
        );
      }
      return;

    // --- Отмена и перенос: клиент-владелец ИЛИ назначенный мастер ---------
    case 'Created->Cancelled':
    case 'Created->Rescheduled':
    case 'Confirmed->Cancelled':
    case 'Confirmed->Rescheduled':
    case 'InService->Cancelled':
    case 'Rescheduled->Cancelled':
      if (!isClientSelf && !isMasterSelf) {
        throw new ForbiddenError(
          'Отмену или перенос может выполнить владелец записи или администратор'
        );
      }
      return;

    case 'Completed->Archived':
    case 'Cancelled->Archived':
      // Архивация — исключительно админская операция.
      throw new ForbiddenError('Архивация доступна только администратору');

    default:
      // Любой другой переход (включая обратные) — только для админа,
      // которого мы уже отсекли выше.
      throw new ForbiddenError('Переход запрещён для текущей роли');
  }
}

/**
 * Возвращает массив id time_slot, связанных с записью. Используется при
 * отмене/переносе — чтобы освободить старые слоты и очистить связь.
 *
 * @param {import('mysql2/promise').PoolConnection|object} conn
 * @param {number} appointmentId
 * @returns {Promise<number[]>}
 */
async function loadSlotIds(conn, appointmentId) {
  const [rows] = await conn.query(
    `SELECT time_slot_id FROM appointment_time_slots WHERE appointment_id = ?`,
    [appointmentId]
  );
  return rows.map((r) => r.time_slot_id);
}

/**
 * Записывает переход статуса в `appointment_status_history`. Вынесено в
 * отдельную функцию, потому что каждый метод (`create`, `cancel`,
 * `reschedule`, `setStatus`) обязан фиксировать переход и параметры
 * одинаковы. `fromStatus` может быть null — при создании.
 *
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {number} appointmentId
 * @param {string|null} fromStatus
 * @param {string} toStatus
 * @param {number} changedBy
 * @param {string|null} comment
 * @returns {Promise<void>}
 */
async function insertHistory(conn, appointmentId, fromStatus, toStatus, changedBy, comment) {
  await conn.query(
    `INSERT INTO appointment_status_history
       (appointment_id, from_status, to_status, changed_by, comment)
     VALUES (?, ?, ?, ?, ?)`,
    [appointmentId, fromStatus, toStatus, changedBy, comment ?? null]
  );
}

/**
 * Внутренний хелпер: вычисляет (start_at, end_at) для цепочки слотов по их id.
 * MIN(slot_start) / MAX(slot_end) — прямое следствие того, что цепочка
 * непрерывна (проверено TimeSlot.getChainStartingAt до входа в транзакцию
 * и повторно `lockForUpdate` → верификация free-статусов внутри).
 *
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {number[]} slotIds
 * @returns {Promise<{ start_at: string, end_at: string }>}
 */
async function computeChainRange(conn, slotIds) {
  const [rows] = await conn.query(
    `SELECT MIN(slot_start) AS start_at, MAX(slot_end) AS end_at
       FROM time_slots
      WHERE id IN (?)`,
    [slotIds]
  );
  return rows[0];
}

// ---------------------------------------------------------------------------
// Основные операции агрегата. Все взаимодействия с БД снаружи
// транзакций — через `pool.query`; внутри — через `conn.query`.
// ---------------------------------------------------------------------------

/**
 * Возвращает запись по id с расширенными полями (имя услуги/мастера/клиента,
 * длительность, массив id слотов). Выполняет два запроса: основной JOIN
 * и SELECT time_slot_id. Возвращает `null`, если записи нет.
 *
 * @param {number} id
 * @returns {Promise<object|null>}
 */
async function findById(id) {
  const [rows] = await pool.query(
    `SELECT a.id,
            a.client_id,
            a.master_id,
            a.service_id,
            a.start_at,
            a.end_at,
            a.status,
            a.base_price,
            a.actual_price,
            a.created_at,
            a.updated_at,
            s.name           AS service_name,
            s.duration_min   AS service_duration_min,
            mu.full_name     AS master_name,
            cu.full_name     AS client_name,
            cu.phone         AS client_phone
       FROM appointments a
       JOIN services s  ON s.id = a.service_id
       JOIN users    mu ON mu.id = a.master_id
       JOIN users    cu ON cu.id = a.client_id
      WHERE a.id = ?
      LIMIT 1`,
    [id]
  );
  if (!rows[0]) return null;

  const [slotRows] = await pool.query(
    `SELECT time_slot_id FROM appointment_time_slots WHERE appointment_id = ? ORDER BY time_slot_id`,
    [id]
  );
  return {
    ...rows[0],
    slot_ids: slotRows.map((r) => r.time_slot_id),
  };
}

/**
 * Проверяет, что `byUser` имеет право сделать переход `from -> to`, и
 * возвращает нормализованный код роли. Не делает изменений в БД.
 *
 * Комбинированный публичный API не нужен — `setStatus` и частные пути
 * (`cancel`, `reschedule`) выполняют проверку сами через assertTransition
 * + assertRoleCanTransition.
 */

/**
 * Создаёт новую запись. Атомарная операция в рамках одной транзакции:
 *   1. Блокирует стартовые слоты `SELECT ... FOR UPDATE` и повторно
 *      проверяет, что все статусы `free` (защита от гонки).
 *   2. Убеждается, что мастер привязан к услуге (master_services).
 *   3. Вставляет `appointments` со статусом Created, цепочку
 *      `appointment_time_slots`, помечает слоты `busy`.
 *   4. Фиксирует переход `null → Created` в истории.
 *
 * Требования: 6.4, 6.5.
 *
 * @param {{ clientId: number, masterId: number, serviceId: number,
 *           timeSlotId: number }} input
 * @returns {Promise<object>}
 */
async function create({ clientId, masterId, serviceId, timeSlotId }) {
  if (!isPositiveInt(clientId) ||
      !isPositiveInt(masterId) ||
      !isPositiveInt(serviceId) ||
      !isPositiveInt(timeSlotId)) {
    throw new ValidationError(
      'clientId, masterId, serviceId и timeSlotId обязательны и должны быть положительными целыми'
    );
  }

  // 1. Загружаем услугу — даёт и `duration_min`, и `is_active`, и `base_price`.
  const service = await Service.findById(serviceId);
  if (!service) {
    throw new NotFoundError('Услуга не найдена');
  }
  if (!service.is_active) {
    throw new ValidationError('Услуга неактивна');
  }

  // 2. Стартовый слот должен принадлежать указанному мастеру.
  const startSlot = await TimeSlot.findById(timeSlotId);
  if (!startSlot) {
    throw new SlotUnavailableError('Выбранный слот не найден');
  }
  if (startSlot.master_id !== Number(masterId)) {
    throw new SlotUnavailableError('Слот принадлежит другому мастеру');
  }

  // 3. Предварительно собираем цепочку слотов необходимой длительности.
  //    Повторная проверка под блокировкой — ниже, внутри транзакции.
  const chain = await TimeSlot.getChainStartingAt(timeSlotId, service.duration_min);
  if (!chain) {
    throw new SlotUnavailableError('Недостаточно свободных слотов для услуги');
  }

  return withTransaction(async (conn) => {
    // 3a. Блокируем цепочку и перепроверяем, что все слоты ещё `free`.
    const locked = await TimeSlot.lockForUpdate(conn, chain.ids);
    if (locked.length !== chain.ids.length ||
        locked.some((row) => row.status !== 'free')) {
      throw new SlotUnavailableError('Выбранные слоты уже заняты');
    }

    // 3b. Мастер должен оказывать услугу.
    const [linkRows] = await conn.query(
      `SELECT 1 FROM master_services WHERE master_id = ? AND service_id = ? LIMIT 1`,
      [masterId, serviceId]
    );
    if (linkRows.length === 0) {
      throw new ValidationError('Мастер не оказывает эту услугу');
    }

    // 3c. Вычисляем реальные start_at / end_at по цепочке.
    const range = await computeChainRange(conn, chain.ids);

    // 4. Вставляем запись и связи со слотами.
    const [insert] = await conn.query(
      `INSERT INTO appointments
         (client_id, master_id, service_id, start_at, end_at, status, base_price)
       VALUES (?, ?, ?, ?, ?, 'Created', ?)`,
      [clientId, masterId, serviceId, range.start_at, range.end_at, service.base_price]
    );
    const appointmentId = insert.insertId;

    // Массовая вставка в appointment_time_slots — mysql2 принимает двумерный массив.
    const valueRows = chain.ids.map((sid) => [appointmentId, sid]);
    await conn.query(
      `INSERT INTO appointment_time_slots (appointment_id, time_slot_id) VALUES ?`,
      [valueRows]
    );

    // 5. Помечаем слоты занятыми (через conn, а не TimeSlot.setStatus,
    //    чтобы изменения были частью той же транзакции).
    await conn.query(
      `UPDATE time_slots SET status = 'busy' WHERE id IN (?)`,
      [chain.ids]
    );

    // 6. Запись в историю: null → Created. changed_by — клиент, инициировавший создание.
    await insertHistory(conn, appointmentId, null, 'Created', clientId, null);

    return appointmentId;
  }).then((id) => findById(id));
}

/**
 * Общий помощник для listForClient/listForMaster: строит ORDER BY и WHERE
 * по статусу. Для `active` — возрастание `start_at` (ближайшие первыми),
 * для `history` — убывание (самые свежие первыми), без статуса —
 * убывание по `start_at` (удобно для master-кабинета).
 *
 * @param {'active'|'history'|undefined} status
 * @returns {{ where: string, params: Array, order: string }}
 */
function statusFilter(status) {
  if (status === 'active') {
    return {
      where: ` AND a.status IN (?) `,
      params: [ACTIVE_STATUSES.slice()],
      order: ' ORDER BY a.start_at ASC ',
    };
  }
  if (status === 'history') {
    return {
      where: ` AND a.status IN (?) `,
      params: [HISTORY_STATUSES.slice()],
      order: ' ORDER BY a.start_at DESC ',
    };
  }
  return { where: '', params: [], order: ' ORDER BY a.start_at DESC ' };
}

/**
 * Возвращает записи клиента, опционально фильтруя по статусу
 * (`active` / `history`). JOIN даёт имена услуги и мастера для удобства UI.
 *
 * Требования: 7.1, 8.1, 10.1, 10.4.
 *
 * @param {number} clientId
 * @param {{ status?: 'active'|'history' }} [opts]
 * @returns {Promise<Array<object>>}
 */
async function listForClient(clientId, { status } = {}) {
  if (!isPositiveInt(clientId)) {
    throw new ValidationError('clientId обязателен');
  }
  const f = statusFilter(status);
  const [rows] = await pool.query(
    `SELECT a.id, a.client_id, a.master_id, a.service_id, a.start_at, a.end_at,
            a.status, a.base_price, a.actual_price, a.created_at, a.updated_at,
            s.name         AS service_name,
            s.duration_min AS service_duration_min,
            mu.full_name   AS master_name
       FROM appointments a
       JOIN services s  ON s.id = a.service_id
       JOIN users    mu ON mu.id = a.master_id
      WHERE a.client_id = ? ${f.where}
      ${f.order}`,
    [clientId, ...f.params]
  );
  return rows;
}

/**
 * Возвращает записи мастера, опционально фильтруя по статусу. При отсутствии
 * фильтра возвращает все записи мастера, отсортированные по времени начала
 * убыванием — удобно для обзора в master-кабинете.
 *
 * Требования: 9.2, 9.3, 9.4, 14.4.
 *
 * @param {number} masterId
 * @param {{ status?: 'active'|'history' }} [opts]
 * @returns {Promise<Array<object>>}
 */
async function listForMaster(masterId, { status } = {}) {
  if (!isPositiveInt(masterId)) {
    throw new ValidationError('masterId обязателен');
  }
  const f = statusFilter(status);
  const [rows] = await pool.query(
    `SELECT a.id, a.client_id, a.master_id, a.service_id, a.start_at, a.end_at,
            a.status, a.base_price, a.actual_price, a.created_at, a.updated_at,
            s.name         AS service_name,
            s.duration_min AS service_duration_min,
            cu.full_name   AS client_name,
            cu.phone       AS client_phone
       FROM appointments a
       JOIN services s  ON s.id = a.service_id
       JOIN users    cu ON cu.id = a.client_id
      WHERE a.master_id = ? ${f.where}
      ${f.order}`,
    [masterId, ...f.params]
  );
  return rows;
}

/**
 * Возвращает записи мастера за период — для админ-отчётов и просмотра
 * нагрузки. В отличие от `listForMaster`, фильтрует по диапазону `start_at`.
 *
 * @param {number} masterId
 * @param {{ from?: string, to?: string }} [opts]
 * @returns {Promise<Array<object>>}
 */
async function listByMaster(masterId, { from, to } = {}) {
  if (!isPositiveInt(masterId)) {
    throw new ValidationError('masterId обязателен');
  }
  const conds = ['a.master_id = ?'];
  const params = [masterId];
  if (from) { conds.push('a.start_at >= ?'); params.push(from); }
  if (to)   { conds.push('a.start_at <= ?'); params.push(to); }
  const [rows] = await pool.query(
    `SELECT a.id, a.client_id, a.master_id, a.service_id, a.start_at, a.end_at,
            a.status, a.base_price, a.actual_price, a.created_at, a.updated_at,
            s.name         AS service_name,
            s.duration_min AS service_duration_min,
            cu.full_name   AS client_name,
            mu.full_name   AS master_name
       FROM appointments a
       JOIN services s  ON s.id = a.service_id
       JOIN users    cu ON cu.id = a.client_id
       JOIN users    mu ON mu.id = a.master_id
      WHERE ${conds.join(' AND ')}
      ORDER BY a.start_at ASC`,
    params
  );
  return rows;
}

/**
 * Отменяет запись. Общая стратегия:
 *   1. Блокируем запись `SELECT ... FOR UPDATE`.
 *   2. Проверяем допустимость перехода (из текущего статуса должен быть
 *      выход в `Cancelled`) и права `byUser`.
 *   3. Освобождаем все связанные слоты (UPDATE time_slots SET status='free').
 *   4. Обновляем appointments.status = 'Cancelled'.
 *   5. Фиксируем историю с комментарием.
 *
 * Требования: 8.1, 8.4, 12.3.
 *
 * @param {number} id
 * @param {object} byUser
 * @param {{ comment?: string|null }} [opts]
 * @returns {Promise<object>}
 */
async function cancel(id, byUser, { comment = null } = {}) {
  if (!isPositiveInt(Number(id))) {
    throw new ValidationError('id записи обязателен');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, client_id, master_id, status FROM appointments WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) throw new NotFoundError('Запись не найдена');
    const appointment = rows[0];

    assertTransition(appointment.status, 'Cancelled');
    assertRoleCanTransition(byUser, appointment, appointment.status, 'Cancelled');

    // Освобождаем слоты, если они были заняты.
    const slotIds = await loadSlotIds(conn, id);
    if (slotIds.length > 0) {
      await conn.query(
        `UPDATE time_slots SET status = 'free' WHERE id IN (?)`,
        [slotIds]
      );
    }

    await conn.query(
      `UPDATE appointments SET status = 'Cancelled' WHERE id = ?`,
      [id]
    );
    await insertHistory(conn, id, appointment.status, 'Cancelled', byUser.id, comment);
  });

  return findById(id);
}

/**
 * Переносит запись на новый стартовый слот. Важные подробности:
 *   • Разрешено из статусов Created / Confirmed (в ALLOWED_TRANSITIONS есть
 *     переход на Rescheduled). Текущая реализация Rescheduled → Rescheduled
 *     запрещена (дважды подряд переносить нельзя без подтверждения).
 *   • Новый слот должен принадлежать тому же мастеру.
 *   • Длительность цепочки берётся из service.duration_min.
 *   • Старые слоты освобождаются, ассоциация удаляется, новая цепочка
 *     блокируется и занимается — всё внутри одной транзакции.
 *
 * Требования: 7.1, 7.4, 7.6.
 *
 * @param {number} id
 * @param {object} byUser
 * @param {number} newTimeSlotId
 * @param {{ comment?: string|null }} [opts]
 * @returns {Promise<object>}
 */
async function reschedule(id, byUser, newTimeSlotId, { comment = null } = {}) {
  if (!isPositiveInt(Number(id))) {
    throw new ValidationError('id записи обязателен');
  }
  if (!isPositiveInt(Number(newTimeSlotId))) {
    throw new ValidationError('Не указан новый слот');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, client_id, master_id, service_id, status
         FROM appointments WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) throw new NotFoundError('Запись не найдена');
    const appointment = rows[0];

    assertTransition(appointment.status, 'Rescheduled');
    assertRoleCanTransition(byUser, appointment, appointment.status, 'Rescheduled');

    // Загружаем услугу для расчёта длительности. Service.findById работает
    // в обход conn: он читает пул. Это безопасно — услуга не меняется
    // внутри транзакции, а pool.query не конфликтует с FOR UPDATE по
    // другому соединению.
    const service = await Service.findById(appointment.service_id);
    if (!service) throw new NotFoundError('Услуга не найдена');

    // Проверяем, что новый слот принадлежит тому же мастеру.
    const newStart = await TimeSlot.findById(newTimeSlotId);
    if (!newStart) throw new SlotUnavailableError('Новый слот не найден');
    if (newStart.master_id !== appointment.master_id) {
      throw new SlotUnavailableError('Новый слот принадлежит другому мастеру');
    }

    const chain = await TimeSlot.getChainStartingAt(newTimeSlotId, service.duration_min);
    if (!chain) {
      throw new SlotUnavailableError('Недостаточно свободных слотов для переноса');
    }

    // Освобождаем старую цепочку и удаляем её из связи.
    const oldIds = await loadSlotIds(conn, id);
    if (oldIds.length > 0) {
      await conn.query(
        `UPDATE time_slots SET status = 'free' WHERE id IN (?)`,
        [oldIds]
      );
      await conn.query(
        `DELETE FROM appointment_time_slots WHERE appointment_id = ?`,
        [id]
      );
    }

    // Блокируем новую цепочку и проверяем статусы.
    const locked = await TimeSlot.lockForUpdate(conn, chain.ids);
    if (locked.length !== chain.ids.length ||
        locked.some((row) => row.status !== 'free')) {
      throw new SlotUnavailableError('Выбранные слоты уже заняты');
    }

    const range = await computeChainRange(conn, chain.ids);

    const valueRows = chain.ids.map((sid) => [id, sid]);
    await conn.query(
      `INSERT INTO appointment_time_slots (appointment_id, time_slot_id) VALUES ?`,
      [valueRows]
    );
    await conn.query(
      `UPDATE time_slots SET status = 'busy' WHERE id IN (?)`,
      [chain.ids]
    );

    await conn.query(
      `UPDATE appointments
          SET start_at = ?, end_at = ?, status = 'Rescheduled', updated_at = NOW()
        WHERE id = ?`,
      [range.start_at, range.end_at, id]
    );

    await insertHistory(
      conn, id, appointment.status, 'Rescheduled', byUser.id, comment
    );
  });

  return findById(id);
}

/**
 * Меняет статус записи в соответствии с state machine. Централизованная
 * точка для переходов, где «физика» (слоты, actual_price) зависит от целевого
 * статуса. Переводы в `Rescheduled` через этот метод не поддерживаются —
 * они требуют `newTimeSlotId` и реализованы в `reschedule`.
 *
 * Требования: 9.2, 9.3, 9.4, 9.5, 9.7, 12.3.
 *
 * @param {number} id
 * @param {object} byUser
 * @param {string} newStatus
 * @param {{ actualPrice?: number, comment?: string|null }} [opts]
 * @returns {Promise<object>}
 */
async function setStatus(id, byUser, newStatus, { actualPrice, comment = null } = {}) {
  if (!isPositiveInt(Number(id))) {
    throw new ValidationError('id записи обязателен');
  }
  if (typeof newStatus !== 'string') {
    throw new ValidationError('Целевой статус обязателен');
  }

  // Rescheduled здесь не поддерживаем — требуется newTimeSlotId.
  if (newStatus === 'Rescheduled') {
    throw new ValidationError(
      'Для переноса используйте операцию reschedule с указанием нового слота'
    );
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, client_id, master_id, service_id, status, base_price
         FROM appointments WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) throw new NotFoundError('Запись не найдена');
    const appointment = rows[0];

    assertTransition(appointment.status, newStatus);
    assertRoleCanTransition(byUser, appointment, appointment.status, newStatus);

    // Completed требует фактической цены (требование 9.5).
    const sets = ['status = ?'];
    const params = [newStatus];
    if (newStatus === 'Completed') {
      const price = Number(actualPrice);
      if (!isNonNegativeNumber(price)) {
        throw new ValidationError('Некорректная фактическая стоимость');
      }
      sets.push('actual_price = ?');
      params.push(price);
    }

    // Cancelled — освобождаем слоты. Через `cancel()` удобнее, но поддержим
    // и этот путь ради симметрии API.
    if (newStatus === 'Cancelled') {
      const slotIds = await loadSlotIds(conn, id);
      if (slotIds.length > 0) {
        await conn.query(
          `UPDATE time_slots SET status = 'free' WHERE id IN (?)`,
          [slotIds]
        );
      }
    }

    // Confirmed / InService / Completed / Archived — не трогаем слоты:
    //   • Confirmed и InService — слоты остаются busy.
    //   • Completed — слоты остаются busy (фактически уже занят интервал).
    //   • Archived — запись заведомо в Completed/Cancelled; слоты уже
    //     в нужном состоянии.

    params.push(id);
    await conn.query(
      `UPDATE appointments SET ${sets.join(', ')} WHERE id = ?`,
      params
    );

    await insertHistory(conn, id, appointment.status, newStatus, byUser.id, comment);
  });

  return findById(id);
}

module.exports = {
  ALLOWED_TRANSITIONS,
  create,
  findById,
  listForClient,
  listForMaster,
  listByMaster,
  listAll,
  cancel,
  reschedule,
  setStatus,
  setStatusForce,
  remove: removeAppointment,
};

/**
 * Универсальный список записей для админ-CRUD. Поддерживает поиск по q
 * (Requirement 9.1, 9.2, 15.1 в salon-enhancements). Возвращает все статусы.
 *
 * @param {{ q?: string }} [opts]
 */
async function listAll({ q = '' } = {}) {
  const trimmed = validateQuery(q);
  const filter = buildIlikeFilter(trimmed, APPOINTMENT_SEARCH_FIELDS);
  const [rows] = await pool.query(
    `SELECT a.id, a.client_id, a.master_id, a.service_id, a.start_at, a.end_at,
            a.status, a.base_price, a.actual_price, a.created_at, a.updated_at,
            s.name         AS service_name,
            s.duration_min AS service_duration_min,
            cu.full_name   AS client_name,
            mu.full_name   AS master_name
       FROM appointments a
       JOIN services s  ON s.id = a.service_id
       JOIN users    cu ON cu.id = a.client_id
       JOIN users    mu ON mu.id = a.master_id
      WHERE 1 = 1 ${filter.where}
      ORDER BY a.start_at DESC`,
    filter.params
  );
  return rows;
}

/**
 * Произвольная смена статуса записи (Requirements 6.1, 6.2, 6.6, 6.7
 * в salon-enhancements). Для admin/master допустимы любые переходы между
 * шестью статусами {Created, Confirmed, InService, Completed, Cancelled,
 * Rescheduled}, включая откаты к предыдущим. В отличие от setStatus, этот
 * метод НЕ применяет матрицу ALLOWED_TRANSITIONS.
 *
 * Идемпотентность: если newStatus === current.status — возвращается запись
 * с полем idempotent: true, без записи в БД и без новой строки в истории.
 *
 * При переходе в Cancelled связанные слоты освобождаются (status = 'free').
 * При выходе из Cancelled слоты не занимаются автоматически — для назначения
 * нового слота используйте reschedule.
 *
 * Доступ:
 *   • admin  — любая запись;
 *   • master — только если master_id === byUser.id;
 *   • client — только Cancelled и только для своих записей в Created/
 *     Confirmed/Rescheduled.
 *
 * @param {number} id
 * @param {object} byUser
 * @param {string} newStatus
 * @param {{ comment?: string|null, actualPrice?: number }} [opts]
 * @returns {Promise<object>}
 */
async function setStatusForce(id, byUser, newStatus, { comment = null, actualPrice } = {}) {
  if (!isPositiveInt(Number(id))) {
    throw new ValidationError('id записи обязателен');
  }
  const allTargets = ['Created', 'Confirmed', 'InService', 'Completed', 'Cancelled', 'Rescheduled'];
  if (typeof newStatus !== 'string' || !allTargets.includes(newStatus)) {
    throw new ValidationError('Недопустимое значение статуса', { code: 'invalid_status_value' });
  }

  const role = readRoleCode(byUser);
  if (!role) throw new ForbiddenError('Не указана роль пользователя');

  let result = null;
  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id, client_id, master_id, service_id, status, base_price
         FROM appointments WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) throw new NotFoundError('Запись не найдена');
    const appointment = rows[0];

    // Проверка прав по ролям.
    if (role === 'admin') {
      // ok — любая запись
    } else if (role === 'master') {
      if (Number(appointment.master_id) !== Number(byUser.id)) {
        throw new ForbiddenError('Нет доступа к чужой записи', {
          code: 'forbidden_appointment_owner',
        });
      }
    } else if (role === 'client') {
      if (Number(appointment.client_id) !== Number(byUser.id)) {
        throw new ForbiddenError('Нет доступа к чужой записи', {
          code: 'forbidden_appointment_owner',
        });
      }
      if (newStatus !== 'Cancelled') {
        throw new ForbiddenError('Клиент может только отменять свои записи', {
          code: 'forbidden_status_for_client',
        });
      }
      if (!['Created', 'Confirmed', 'Rescheduled'].includes(appointment.status)) {
        throw new ForbiddenError(
          'Запись в этом статусе не может быть отменена клиентом',
          { code: 'forbidden_status_for_client' }
        );
      }
    } else {
      throw new ForbiddenError('Недостаточно прав');
    }

    // Идемпотентность: статус не меняется.
    if (appointment.status === newStatus) {
      result = { id: appointment.id, status: appointment.status, idempotent: true };
      return;
    }

    // Освобождаем слоты при переходе в Cancelled.
    if (newStatus === 'Cancelled') {
      const slotIds = await loadSlotIds(conn, id);
      if (slotIds.length > 0) {
        await conn.query(
          `UPDATE time_slots SET status = 'free' WHERE id IN (?)`,
          [slotIds]
        );
      }
    }

    const sets = ['status = ?', 'updated_at = NOW()'];
    const params = [newStatus];
    if (newStatus === 'Completed' && actualPrice !== undefined) {
      const price = Number(actualPrice);
      if (isNonNegativeNumber(price)) {
        sets.push('actual_price = ?');
        params.push(price);
      }
    }
    params.push(id);
    await conn.query(
      `UPDATE appointments SET ${sets.join(', ')} WHERE id = ?`,
      params
    );

    await insertHistory(conn, id, appointment.status, newStatus, byUser.id, comment);
  });

  if (result && result.idempotent) {
    const fresh = await findById(id);
    return { ...fresh, idempotent: true };
  }
  return findById(id);
}

/**
 * Жёсткое удаление записи (Requirement 15.4 в salon-enhancements). История
 * `appointment_status_history` удаляется по CASCADE FK. Связанные слоты
 * освобождаются (status='free') до удаления, поскольку
 * `appointment_time_slots` тоже каскадируется.
 *
 * @param {number} id
 */
async function removeAppointment(id) {
  if (!isPositiveInt(Number(id))) {
    throw new ValidationError('id записи обязателен');
  }
  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT id FROM appointments WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) throw new NotFoundError('Запись не найдена');
    const slotIds = await loadSlotIds(conn, id);
    if (slotIds.length > 0) {
      await conn.query(
        `UPDATE time_slots SET status = 'free' WHERE id IN (?)`,
        [slotIds]
      );
    }
    await conn.query(`DELETE FROM appointments WHERE id = ?`, [id]);
  });
}
