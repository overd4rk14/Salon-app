'use strict';

const db = require('../config/db');
const { ConflictError } = require('../errors');
const { buildIlikeFilter, validateQuery } = require('../services/Search_Service');

const MASTER_SEARCH_FIELDS = [
  'u.full_name',
  'u.email',
  'u.phone',
  'm.specialization',
  'm.bio',
];

/**
 * Модель профиля мастера. Таблица `masters` связана с `users` отношением
 * 1:0..1 с PK = user_id; идентификатором мастера служит user_id пользователя.
 * Для читаемости публичных API во всех выборках user_id переименован в `id`.
 *
 * Требования: 1.6, 4.6, 6.2.
 */

/**
 * Возвращает список мастеров с JOIN users.
 *
 * По умолчанию (activeOnly = true) возвращает только мастеров, у которых
 * активна и учётка (users.is_active = 1), и профиль (masters.is_active = 1).
 * Это гарантирует, что деактивированные записи не утекают в публичные каталоги
 * (см. Property 5 в design.md).
 *
 * При activeOnly = false флаг masters.is_active игнорируется, но users.is_active
 * всё ещё обязателен: отключённый пользователь не должен попадать ни в какие
 * списки, включая админские (требование 1.7).
 *
 * @param {{ activeOnly?: boolean }} [opts]
 * @returns {Promise<Array<{ id: number, full_name: string,
 *          specialization: string|null, bio: string|null, is_active: boolean }>>}
 */
async function list({ activeOnly = true, q = '' } = {}) {
  const trimmed = validateQuery(q);
  const filter = buildIlikeFilter(trimmed, MASTER_SEARCH_FIELDS);
  const where = activeOnly
    ? 'u.is_active = 1 AND m.is_active = 1'
    : 'u.is_active = 1';
  const [rows] = await db.query(
    `SELECT m.user_id       AS id,
            u.full_name,
            u.email,
            u.phone,
            m.specialization,
            m.bio,
            m.photo_url,
            m.is_active
       FROM masters m
       JOIN users u ON u.id = m.user_id
      WHERE ${where} ${filter.where}
      ORDER BY u.full_name`,
    filter.params
  );
  return rows.map((row) => ({
    ...row,
    is_active: row.is_active === 1 || row.is_active === true,
  }));
}

/**
 * Возвращает одного мастера вместе с базовыми данными пользователя.
 * Возвращает `null`, если мастера с таким id нет.
 *
 * @param {number} id — идентификатор пользователя-мастера
 * @returns {Promise<object|null>}
 */
async function findById(id) {
  const [rows] = await db.query(
    `SELECT m.user_id       AS id,
            u.full_name,
            u.email,
            u.phone,
            m.specialization,
            m.bio,
            m.photo_url,
            m.is_active,
            u.is_active     AS user_is_active
       FROM masters m
       JOIN users u ON u.id = m.user_id
      WHERE m.user_id = ?
      LIMIT 1`,
    [id]
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    is_active: rows[0].is_active === 1 || rows[0].is_active === true,
    user_is_active:
      rows[0].user_is_active === 1 || rows[0].user_is_active === true,
  };
}

/**
 * Возвращает активных мастеров, оказывающих указанную услугу. Используется
 * на шаге «выбор мастера» в мастере записи (требование 6.2). Показываются
 * только мастера с активной учёткой и активным профилем.
 *
 * @param {number} serviceId
 * @returns {Promise<Array<object>>}
 */
async function findByService(serviceId) {
  const [rows] = await db.query(
    `SELECT m.user_id       AS id,
            u.full_name,
            m.specialization,
            m.bio,
            m.photo_url,
            m.is_active
       FROM masters m
       JOIN users u ON u.id = m.user_id
       JOIN master_services ms ON ms.master_id = m.user_id
      WHERE ms.service_id = ?
        AND u.is_active = 1
        AND m.is_active = 1
      ORDER BY u.full_name`,
    [serviceId]
  );
  return rows.map((row) => ({
    ...row,
    is_active: row.is_active === 1 || row.is_active === true,
  }));
}

/**
 * Создаёт профиль мастера для существующего пользователя. Поля опциональны;
 * is_active инициализируется единицей (значение DEFAULT 1 в DDL).
 *
 * @param {number} userId
 * @param {{ specialization?: string|null, bio?: string|null, photo_url?: string|null }} [data]
 * @returns {Promise<{ user_id: number, specialization: string|null,
 *          bio: string|null, photo_url: string|null, is_active: boolean }>}
 */
async function create(userId, { specialization = null, bio = null, photo_url = null } = {}) {
  await db.query(
    `INSERT INTO masters (user_id, specialization, bio, photo_url) VALUES (?, ?, ?, ?)`,
    [userId, specialization, bio, photo_url]
  );
  return { user_id: userId, specialization, bio, photo_url, is_active: true };
}

/**
 * Частично обновляет профиль мастера. Допустимые поля: specialization, bio,
 * photo_url. Возвращает true, если строка была обновлена.
 *
 * @param {number} userId
 * @param {{ specialization?: string|null, bio?: string|null, photo_url?: string|null }} patch
 * @returns {Promise<boolean>}
 */
async function updateProfile(userId, patch = {}) {
  const sets = [];
  const params = [];
  if (patch.specialization !== undefined) {
    sets.push('specialization = ?');
    params.push(patch.specialization === null ? null : String(patch.specialization).slice(0, 128));
  }
  if (patch.bio !== undefined) {
    sets.push('bio = ?');
    params.push(patch.bio === null ? null : String(patch.bio).slice(0, 2000));
  }
  if (patch.photo_url !== undefined) {
    sets.push('photo_url = ?');
    params.push(patch.photo_url === null ? null : String(patch.photo_url).slice(0, 512));
  }
  if (sets.length === 0) return false;
  params.push(userId);
  const [res] = await db.query(
    `UPDATE masters SET ${sets.join(', ')} WHERE user_id = ?`,
    params
  );
  return res.affectedRows > 0;
}

/**
 * Привязывает услугу к мастеру. Дубликаты (PRIMARY KEY master_id, service_id)
 * отлавливаются двумя способами: предварительным SELECT и обработкой
 * MySQL-кода ER_DUP_ENTRY на случай гонки. В обоих случаях бросается
 * `ConflictError` с машиночитаемым кодом `duplicate_master_service`
 * (Property 7 в design.md, требование 4.6).
 *
 * @param {number} masterId
 * @param {number} serviceId
 * @returns {Promise<{ master_id: number, service_id: number }>}
 */
async function attachService(masterId, serviceId) {
  const [exists] = await db.query(
    `SELECT 1 FROM master_services WHERE master_id = ? AND service_id = ? LIMIT 1`,
    [masterId, serviceId]
  );
  if (exists.length > 0) {
    throw new ConflictError('Мастер уже оказывает эту услугу', {
      code: 'duplicate_master_service',
    });
  }

  try {
    await db.query(
      `INSERT INTO master_services (master_id, service_id) VALUES (?, ?)`,
      [masterId, serviceId]
    );
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new ConflictError('Мастер уже оказывает эту услугу', {
        code: 'duplicate_master_service',
      });
    }
    throw err;
  }

  return { master_id: masterId, service_id: serviceId };
}

/**
 * Снимает привязку услуги. Возвращает true, если строка была удалена, иначе
 * false (связи не существовало) — контроллер может отдать 404 в таком случае.
 *
 * @param {number} masterId
 * @param {number} serviceId
 * @returns {Promise<boolean>}
 */
async function detachService(masterId, serviceId) {
  const [res] = await db.query(
    `DELETE FROM master_services WHERE master_id = ? AND service_id = ?`,
    [masterId, serviceId]
  );
  return res.affectedRows > 0;
}

/**
 * Возвращает активные услуги, оказываемые мастером. Неактивные услуги
 * (services.is_active = 0) скрываются, чтобы клиентский UI мастера записи
 * не показывал услуги, снятые с продажи.
 *
 * @param {number} masterId
 * @returns {Promise<Array<object>>}
 */
async function listServices(masterId) {
  const [rows] = await db.query(
    `SELECT s.id,
            s.category_id,
            s.name,
            s.description,
            s.duration_min,
            s.base_price,
            s.is_active
       FROM services s
       JOIN master_services ms ON ms.service_id = s.id
      WHERE ms.master_id = ?
        AND s.is_active = 1
      ORDER BY s.name`,
    [masterId]
  );
  return rows;
}

/**
 * Включает или отключает профиль мастера. Деактивация скрывает мастера из
 * публичного каталога и из выборок `list()`/`findByService()` с activeOnly.
 *
 * @param {number} id — идентификатор пользователя-мастера
 * @param {boolean} isActive
 * @returns {Promise<void>}
 */
async function setActive(id, isActive) {
  await db.query(
    `UPDATE masters SET is_active = ? WHERE user_id = ?`,
    [isActive ? 1 : 0, id]
  );
}

module.exports = {
  list,
  findById,
  findByService,
  create,
  updateProfile,
  attachService,
  detachService,
  listServices,
  setActive,
};
