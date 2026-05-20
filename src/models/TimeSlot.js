'use strict';

const db = require('../config/db');
const { SlotUnavailableError, NotFoundError } = require('../errors');

/**
 * Модель доступа к таблице `time_slots`. Слоты материализуются при создании
 * рабочего дня мастера (`Schedule.create`) и имеют статус `free`/`busy`.
 *
 * Колонки: id, schedule_id, master_id, slot_date DATE, slot_start DATETIME,
 * slot_end DATETIME, status ENUM('free','busy'). Индекс (master_id, slot_start).
 *
 * Пул соединений инициализирован с `dateStrings: true` (см. src/config/db.js),
 * поэтому DATE/DATETIME возвращаются строками `'YYYY-MM-DD'` и
 * `'YYYY-MM-DD HH:MM:SS'`. Все функции ниже опираются на этот контракт.
 *
 * Требования: 6.3 (публичные слоты для мастера записи).
 */

/**
 * Парсит строку MySQL DATETIME `'YYYY-MM-DD HH:MM:SS'` в объект Date
 * (в локальной таймзоне Node.js). Использовать только для локальных расчётов
 * разниц в минутах — передавать результат наружу или сравнивать с UTC нельзя.
 *
 * @param {string} s
 * @returns {Date}
 */
function parseMysqlDateTime(s) {
  const [datePart, timePart = '00:00:00'] = String(s).split(' ');
  const [y, mo, d] = datePart.split('-').map(Number);
  const [h, mi, se = 0] = timePart.split(':').map(Number);
  return new Date(y, (mo || 1) - 1, d || 1, h || 0, mi || 0, se || 0);
}

/**
 * Возвращает длительность слота в минутах по строковым `slot_start`/`slot_end`.
 * Разница вычисляется в миллисекундах и округляется — защита от возможного
 * смещения DST (в пределах рабочего дня актуально редко, но безопаснее).
 *
 * @param {string} startStr
 * @param {string} endStr
 * @returns {number}
 */
function minutesBetween(startStr, endStr) {
  const a = parseMysqlDateTime(startStr);
  const b = parseMysqlDateTime(endStr);
  return Math.round((b.getTime() - a.getTime()) / 60000);
}

/**
 * Возвращает слоты мастера на указанную дату, отсортированные по времени начала.
 *
 * @param {number} masterId
 * @param {string} date — дата в формате `'YYYY-MM-DD'` (то же представление,
 *                       что и в колонке slot_date благодаря dateStrings: true).
 * @returns {Promise<Array<{ id: number, schedule_id: number, master_id: number,
 *                           slot_date: string, slot_start: string,
 *                           slot_end: string, status: 'free'|'busy' }>>}
 */
async function listForMasterOnDate(masterId, date) {
  const [rows] = await db.query(
    `SELECT id, schedule_id, master_id, slot_date, slot_start, slot_end, status
       FROM time_slots
      WHERE master_id = ? AND slot_date = ?
      ORDER BY slot_start`,
    [masterId, date]
  );
  return rows;
}

/**
 * Возвращает «стартовые» свободные слоты мастера на дату, с которых можно
 * начать услугу длительностью `durationMin` минут. Стартовый слот подходит,
 * если он и следующие за ним `required-1` слотов удовлетворяют всем условиям:
 *   1) каждый имеет status === 'free';
 *   2) все принадлежат одному и тому же мастеру/дате (гарантируется выборкой);
 *   3) слоты идут без разрывов: `previous.slot_end === next.slot_start`;
 *   4) суммарная длительность покрывает durationMin.
 *
 * Длительность одного слота берётся из данных (slot_end - slot_start),
 * поэтому модель работает для любого шага расписания (15/30/60 минут).
 * Если в пределах дня шаг внезапно меняется — расчёт ведётся от конкретного
 * стартового слота, поэтому это допустимо.
 *
 * Возвращаемый элемент содержит ровно те поля, что нужны API
 * `/api/masters/:id/slots`:
 *   - `id` — id стартового слота (его клиент затем шлёт как `time_slot_id`);
 *   - `slot_start` — время начала (строка DATETIME);
 *   - `slot_end_effective` — реальное окончание услуги (конец последнего слота
 *     в цепочке), удобно для отображения клиенту;
 *   - `duration_min` — суммарная длительность цепочки в минутах
 *     (кратна длительности слота, >= durationMin).
 *
 * Если duration_min <= 0 или слотов нет — возвращает пустой массив.
 *
 * @param {number} masterId
 * @param {string} date — 'YYYY-MM-DD'
 * @param {number} durationMin — требуемая длительность услуги в минутах
 * @returns {Promise<Array<{ id: number, slot_start: string,
 *                           slot_end_effective: string, duration_min: number }>>}
 */
async function freeForService(masterId, date, durationMin) {
  if (!Number.isFinite(durationMin) || durationMin <= 0) return [];

  const slots = await listForMasterOnDate(masterId, date);
  if (slots.length === 0) return [];

  const result = [];

  for (let i = 0; i < slots.length; i++) {
    const startSlot = slots[i];
    if (startSlot.status !== 'free') continue;

    const stepMin = minutesBetween(startSlot.slot_start, startSlot.slot_end);
    if (stepMin <= 0) continue;

    const required = Math.ceil(durationMin / stepMin);

    // Набираем цепочку подряд идущих free-слотов длины required.
    let ok = true;
    let lastEnd = startSlot.slot_end;
    for (let k = 1; k < required; k++) {
      const next = slots[i + k];
      if (
        !next ||
        next.status !== 'free' ||
        next.slot_start !== lastEnd
      ) {
        ok = false;
        break;
      }
      lastEnd = next.slot_end;
    }
    if (!ok) continue;

    result.push({
      id: startSlot.id,
      slot_start: startSlot.slot_start,
      slot_end_effective: lastEnd,
      duration_min: required * stepMin,
    });
  }

  return result;
}

/**
 * Возвращает один слот по id или null, если не найден.
 *
 * @param {number} id
 * @returns {Promise<object|null>}
 */
async function findById(id) {
  const [rows] = await db.query(
    `SELECT id, schedule_id, master_id, slot_date, slot_start, slot_end, status
       FROM time_slots
      WHERE id = ?
      LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

/**
 * Возвращает цепочку подряд идущих id слотов одного мастера на одной дате,
 * начинающуюся с `startSlotId` и покрывающую не менее `durationMin` минут.
 *
 * Используется в `Appointment.create`/`reschedule` (при необходимости — вне
 * транзакции, для предварительной проверки). Сама операция бронирования
 * должна дополнительно брать блокировки через `lockForUpdate` внутри
 * транзакции — эта функция не гарантирует, что слоты останутся `free` после
 * возврата значения.
 *
 * Возвращает `{ ids, total_min }`, где `ids` — массив id слотов в порядке
 * возрастания `slot_start`, а `total_min` — суммарная длительность цепочки
 * (>= durationMin). Если начального слота нет, он не `free`, либо цепочки
 * достаточной длины набрать не удалось (разрыв, занят соседний слот,
 * недостаточно слотов до конца дня) — возвращает null.
 *
 * @param {number} startSlotId
 * @param {number} durationMin
 * @returns {Promise<{ ids: number[], total_min: number }|null>}
 */
async function getChainStartingAt(startSlotId, durationMin) {
  if (!Number.isFinite(durationMin) || durationMin <= 0) return null;

  const start = await findById(startSlotId);
  if (!start) return null;
  if (start.status !== 'free') return null;

  const stepMin = minutesBetween(start.slot_start, start.slot_end);
  if (stepMin <= 0) return null;
  const required = Math.ceil(durationMin / stepMin);

  // Берём с запасом: required слотов, начиная со стартового (slot_start >= start).
  const [rows] = await db.query(
    `SELECT id, slot_start, slot_end, status
       FROM time_slots
      WHERE master_id = ? AND slot_date = ? AND slot_start >= ?
      ORDER BY slot_start
      LIMIT ?`,
    [start.master_id, start.slot_date, start.slot_start, required]
  );

  if (rows.length < required) return null;

  const ids = [];
  let lastEnd = null;
  let total = 0;
  for (let k = 0; k < required; k++) {
    const cur = rows[k];
    if (cur.status !== 'free') return null;
    if (lastEnd !== null && cur.slot_start !== lastEnd) return null;
    ids.push(cur.id);
    total += minutesBetween(cur.slot_start, cur.slot_end);
    lastEnd = cur.slot_end;
  }

  if (total < durationMin) return null;
  return { ids, total_min: total };
}

/**
 * Обновляет статус указанных слотов. Используется `Appointment.create` для
 * перевода слотов в `busy` и `Appointment.cancel`/`reschedule` — для возврата
 * в `free`. Если `ids` пустой — no-op (возвращает 0).
 *
 * @param {number[]} ids
 * @param {'free'|'busy'} status
 * @returns {Promise<number>} число фактически обновлённых строк
 */
async function setStatus(ids, status) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  if (status !== 'free' && status !== 'busy') {
    throw new Error(`Unsupported time_slot status: ${status}`);
  }
  const [res] = await db.query(
    `UPDATE time_slots SET status = ? WHERE id IN (?)`,
    [status, ids]
  );
  return res.affectedRows || 0;
}

/**
 * Блокирует строки слотов в рамках транзакции (`SELECT ... FOR UPDATE`).
 * Используется в `Appointment.create`/`reschedule`: сначала блокируем
 * стартовые слоты, затем перепроверяем их статус и целостность цепочки.
 *
 * При пустом массиве возвращает пустой массив (без обращения к БД).
 *
 * @param {import('mysql2/promise').PoolConnection} conn
 *        соединение, на котором открыта транзакция
 * @param {number[]} ids
 * @returns {Promise<Array<{ id: number, status: 'free'|'busy' }>>}
 */
async function lockForUpdate(conn, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const [rows] = await conn.query(
    `SELECT id, status FROM time_slots WHERE id IN (?) FOR UPDATE`,
    [ids]
  );
  return rows;
}

// Доменные исключения `SlotUnavailableError`/`NotFoundError` импортируются
// согласно спецификации задачи. Реально TimeSlot их не бросает: операции
// обнаружения отсутствующих/занятых слотов возвращают `null` или пустые
// массивы, а решение о выбросе исключения принимает вызывающая сторона
// (Appointment.create/reschedule/cancel), где доступен контекст транзакции.
module.exports = {
  listForMasterOnDate,
  freeForService,
  findById,
  getChainStartingAt,
  setStatus,
  lockForUpdate,
};
