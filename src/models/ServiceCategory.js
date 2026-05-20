'use strict';

const db = require('../config/db');
const { ConflictError } = require('../errors');
const { normalizeString } = require('../utils/validators');
const { buildIlikeFilter, validateQuery } = require('../services/Search_Service');

const CATEGORY_SEARCH_FIELDS = ['c.name'];

/**
 * Модель категории услуг. Таблица `service_categories` хранит плоский список
 * категорий с уникальным именем и полем `sort_order` для управления порядком
 * вывода в каталоге. Связанная таблица `services` содержит FK с `ON DELETE
 * RESTRICT`, поэтому удалить категорию можно только когда к ней не привязано
 * ни одной услуги — это поведение воспроизведено в `remove()` через
 * обработку MySQL-кода `ER_ROW_IS_REFERENCED_2`.
 *
 * Требования: 4.1.
 */

/**
 * Возвращает все категории, отсортированные по `sort_order`, а затем по
 * алфавиту — так порядок остаётся устойчивым для категорий с одинаковым
 * приоритетом.
 *
 * @returns {Promise<Array<{ id: number, name: string, sort_order: number }>>}
 */
async function list({ q = '' } = {}) {
  const trimmed = validateQuery(q);
  const filter = buildIlikeFilter(trimmed, CATEGORY_SEARCH_FIELDS);
  const [rows] = await db.query(
    `SELECT c.id, c.name, c.sort_order,
            COUNT(s.id) AS services_count
       FROM service_categories c
       LEFT JOIN services s ON s.category_id = c.id
      WHERE 1 = 1 ${filter.where}
      GROUP BY c.id, c.name, c.sort_order
      ORDER BY c.sort_order, c.name`,
    filter.params
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sort_order: r.sort_order,
    services_count: Number(r.services_count) || 0,
  }));
}

/**
 * Возвращает категорию по идентификатору либо `null`, если такой категории нет.
 *
 * @param {number} id
 * @returns {Promise<{ id: number, name: string, sort_order: number }|null>}
 */
async function findById(id) {
  const [rows] = await db.query(
    `SELECT id, name, sort_order
       FROM service_categories
      WHERE id = ?
      LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

/**
 * Создаёт новую категорию. Имя нормализуется (trim, обрезка до 128 символов)
 * и не должно быть пустым. При нарушении UNIQUE-индекса по полю `name`
 * MySQL бросает `ER_DUP_ENTRY`; перехватываем и превращаем в доменный
 * `ConflictError('duplicate_category')`, чтобы слой API мог отдать 409
 * с машиночитаемым кодом.
 *
 * Требование: 4.1.
 *
 * @param {{ name: string, sort_order?: number }} data
 * @returns {Promise<{ id: number, name: string, sort_order: number }>}
 */
async function create({ name, sort_order = 0 } = {}) {
  const normalized = normalizeString(name, { maxLen: 128 });
  if (!normalized) {
    throw new Error('name is required');
  }
  if (!Number.isInteger(sort_order)) {
    throw new Error('sort_order must be an integer');
  }

  try {
    const [res] = await db.query(
      `INSERT INTO service_categories (name, sort_order) VALUES (?, ?)`,
      [normalized, sort_order]
    );
    return findById(res.insertId);
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new ConflictError('Категория с таким названием уже существует', {
        code: 'duplicate_category',
      });
    }
    throw err;
  }
}

/**
 * Обновляет переданные поля категории. Если `patch` пуст — просто возвращает
 * текущее состояние. При попытке задать уже занятое имя срабатывает та же
 * обработка `ER_DUP_ENTRY` → `ConflictError`.
 *
 * Требование: 4.1.
 *
 * @param {number} id
 * @param {{ name?: string, sort_order?: number }} [patch]
 * @returns {Promise<{ id: number, name: string, sort_order: number }|null>}
 */
async function update(id, patch = {}) {
  const sets = [];
  const params = [];

  if (patch.name !== undefined) {
    const normalized = normalizeString(patch.name, { maxLen: 128 });
    if (!normalized) {
      throw new Error('name must not be empty');
    }
    sets.push('name = ?');
    params.push(normalized);
  }
  if (patch.sort_order !== undefined) {
    if (!Number.isInteger(patch.sort_order)) {
      throw new Error('sort_order must be an integer');
    }
    sets.push('sort_order = ?');
    params.push(patch.sort_order);
  }

  if (sets.length === 0) {
    return findById(id);
  }

  params.push(id);
  try {
    await db.query(
      `UPDATE service_categories SET ${sets.join(', ')} WHERE id = ?`,
      params
    );
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new ConflictError('Категория с таким названием уже существует', {
        code: 'duplicate_category',
      });
    }
    throw err;
  }
  return findById(id);
}

/**
 * Жёстко удаляет категорию. Если к категории привязаны услуги, FK с ограничением
 * `RESTRICT` не даст MySQL выполнить DELETE и бросит `ER_ROW_IS_REFERENCED_2` —
 * перехватываем и транслируем в `ConflictError('category_in_use')`, чтобы
 * контроллер смог отдать 409 с понятным сообщением.
 *
 * Требование: 4.1.
 *
 * @param {number} id
 * @returns {Promise<boolean>} true, если строка была удалена
 */
async function remove(id) {
  try {
    const [res] = await db.query(
      `DELETE FROM service_categories WHERE id = ?`,
      [id]
    );
    return res.affectedRows > 0;
  } catch (err) {
    if (err && err.code === 'ER_ROW_IS_REFERENCED_2') {
      throw new ConflictError('Нельзя удалить категорию с услугами', {
        code: 'category_in_use',
      });
    }
    throw err;
  }
}

module.exports = {
  list,
  findById,
  create,
  update,
  remove,
};
