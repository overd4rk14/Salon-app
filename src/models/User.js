'use strict';

const db = require('../config/db');
const bcrypt = require('bcryptjs');
const { ConflictError, NotFoundError, ValidationError } = require('../errors');
const { buildIlikeFilter, validateQuery } = require('../services/Search_Service');

// Количество раундов bcrypt для хэширования паролей. Согласно требованию 13.1
// cost должен быть ≥ 10; используем 12 как разумный баланс безопасности и
// производительности на современном оборудовании.
const BCRYPT_COST = 12;

// Поля для поиска по сущности User (Requirement 9.2 в salon-enhancements).
const USER_SEARCH_FIELDS = [
  'u.login',
  'u.full_name',
  'u.email',
  'u.phone',
  'r.code',
];

/**
 * Преобразует плоскую строку из JOIN users + roles в структурированный
 * объект пользователя. Поле `role` представляет собой вложенный справочник
 * роли ({ id, code, name }). Поле `password_hash` сохраняется — оно нужно
 * для проверки пароля через `verifyPassword`; для REST-ответов используйте
 * `publicView`, чтобы удалить секрет.
 *
 * @param {object} row
 * @returns {object|null}
 */
function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    login: row.login,
    role_id: row.role_id,
    role: {
      id: row.role_id,
      code: row.role_code,
      name: row.role_name,
    },
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    is_active: row.is_active === 1 || row.is_active === true,
    created_at: row.created_at,
    password_hash: row.password_hash,
  };
}

/**
 * Возвращает пользователя по логину вместе с ролью. LIMIT 1 обеспечивает
 * единичный результат (login — UNIQUE). Возвращает `null`, если пользователя
 * не существует.
 *
 * Требования: 1.3, 2.1.
 * @param {string} login
 * @returns {Promise<object|null>}
 */
async function findByLogin(login) {
  const [rows] = await db.query(
    `SELECT u.id, u.login, u.role_id, u.full_name, u.email, u.phone,
            u.is_active, u.created_at, u.password_hash,
            r.code AS role_code, r.name AS role_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.login = ?
      LIMIT 1`,
    [login]
  );
  return mapRow(rows[0]);
}

/**
 * Возвращает пользователя по идентификатору вместе с ролью.
 *
 * Требования: 1.3, 2.1.
 * @param {number} id
 * @returns {Promise<object|null>}
 */
async function findById(id) {
  const [rows] = await db.query(
    `SELECT u.id, u.login, u.role_id, u.full_name, u.email, u.phone,
            u.is_active, u.created_at, u.password_hash,
            r.code AS role_code, r.name AS role_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
      LIMIT 1`,
    [id]
  );
  return mapRow(rows[0]);
}

/**
 * Создаёт нового пользователя. Предварительно одним SELECT проверяет
 * уникальность полей login/email/phone (см. UNIQUE-ограничения в schema.sql).
 * При обнаружении совпадений бросает `ConflictError` с перечислением
 * конфликтующих полей в `details.duplicate` — это позволяет формам
 * регистрации подсвечивать конкретные поля.
 *
 * Пароль хэшируется bcryptjs (cost = 12). Поле is_active инициализируется
 * единицей (требование 1.2). Возвращаемое значение — результат `findById`
 * по свежевставленной записи, что исключает расхождения между in-memory
 * DTO и БД.
 *
 * Требования: 1.2, 1.5, 1.7, 13.1.
 *
 * @param {{ login: string, password: string, role_id: number,
 *           full_name: string, email: string, phone: string }} data
 * @returns {Promise<object>}
 */
async function create({ login, password, role_id, full_name, email, phone }) {
  // Проверка дубликатов одним запросом по всем трём уникальным столбцам.
  const [dupRows] = await db.query(
    `SELECT login, email, phone
       FROM users
      WHERE login = ? OR email = ? OR phone = ?`,
    [login, email, phone]
  );

  if (dupRows.length > 0) {
    const duplicate = [];
    for (const row of dupRows) {
      if (row.login === login && !duplicate.includes('login')) duplicate.push('login');
      if (row.email === email && !duplicate.includes('email')) duplicate.push('email');
      if (row.phone === phone && !duplicate.includes('phone')) duplicate.push('phone');
    }
    throw new ConflictError('Логин, email или телефон уже заняты', {
      code: 'duplicate_user',
      details: { duplicate },
    });
  }

  const password_hash = bcrypt.hashSync(password, BCRYPT_COST);

  const [res] = await db.query(
    `INSERT INTO users (login, password_hash, role_id, full_name, email, phone, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [login, password_hash, role_id, full_name, email, phone]
  );

  return findById(res.insertId);
}

/**
 * Проверяет, является ли пользователь единственным активным администратором.
 * Возвращает true ⇔ ровно один кортеж (admin, is_active=1) и его id равен
 * переданному. Используется для блокировки операций deactivate/remove/setRole
 * (Requirements 10.1, 10.2, 10.3 salon-enhancements).
 *
 * @param {number} id
 * @returns {Promise<boolean>}
 */
async function isLastActiveAdmin(id) {
  const [rows] = await db.query(
    `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'admin' AND u.is_active = 1`
  );
  return rows.length === 1 && Number(rows[0].id) === Number(id);
}

/**
 * Мягкая деактивация учётной записи (требование 1.7). После вызова
 * пользователь не сможет пройти аутентификацию в authController, но данные
 * и связанные записи (appointments, clients/masters) сохраняются ради
 * целостности истории.
 *
 * Salon-enhancements Requirement 10.1: запрещено деактивировать последнего
 * активного администратора — выбрасывается ConflictError.
 *
 * @param {number} id
 * @returns {Promise<void>}
 */
async function deactivate(id) {
  if (await isLastActiveAdmin(id)) {
    throw new ConflictError(
      'Невозможно деактивировать единственного активного администратора',
      { code: 'last_active_admin' }
    );
  }
  await db.query('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
}

/**
 * Мягкое удаление пользователя — алиас к deactivate с тем же guard'ом.
 * (Жёсткое DELETE недоступно из-за RESTRICT-FK на appointments и др.)
 *
 * Salon-enhancements Requirement 10.2.
 *
 * @param {number} id
 * @returns {Promise<void>}
 */
async function remove(id) {
  if (await isLastActiveAdmin(id)) {
    throw new ConflictError(
      'Невозможно удалить единственного активного администратора',
      { code: 'last_active_admin' }
    );
  }
  await db.query('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
}

/**
 * Обратная операция к `deactivate`: повторно разрешает пользователю вход
 * в систему. Идемпотентна (повторный вызов не меняет состояние).
 *
 * @param {number} id
 * @returns {Promise<void>}
 */
async function activate(id) {
  await db.query('UPDATE users SET is_active = 1 WHERE id = ?', [id]);
}

/**
 * Переназначение роли пользователю (требование 1.7: «Администратор при
 * необходимости может изменить роль зарегистрированного пользователя»).
 * Валидность role_id обеспечивается FK users.role_id → roles.id.
 *
 * Salon-enhancements Requirement 10.3: запрещено снимать роль admin с
 * последнего активного администратора.
 *
 * @param {number} id
 * @param {number} role_id
 * @returns {Promise<void>}
 */
async function setRole(id, role_id) {
  // Определяем code целевой роли — guard срабатывает, только если назначаем
  // роль, отличную от admin.
  const [roleRows] = await db.query('SELECT code FROM roles WHERE id = ? LIMIT 1', [role_id]);
  if (roleRows.length === 0) {
    throw new NotFoundError('Роль не найдена');
  }
  const targetCode = roleRows[0].code;
  if (targetCode !== 'admin' && (await isLastActiveAdmin(id))) {
    throw new ConflictError(
      'Невозможно снять роль администратора с последнего активного администратора',
      { code: 'last_active_admin' }
    );
  }
  await db.query('UPDATE users SET role_id = ? WHERE id = ?', [role_id, id]);
}

/**
 * Возвращает список пользователей с поиском по подстроке и булевым флагом
 * is_last_active_admin для каждой строки. Используется в админ-CRUD
 * страницах (Requirements 9.1, 9.2, 10.4, 17.1 salon-enhancements).
 *
 * @param {{ q?: string }} [opts]
 * @returns {Promise<Array<object>>}
 */
async function list({ q } = {}) {
  const trimmed = validateQuery(q);
  const filter = buildIlikeFilter(trimmed, USER_SEARCH_FIELDS);
  const sql = `
    SELECT u.id, u.login, u.role_id, u.full_name, u.email, u.phone,
           u.is_active, u.created_at,
           r.code AS role_code, r.name AS role_name,
           (
             r.code = 'admin' AND u.is_active = 1 AND
             NOT EXISTS (
               SELECT 1 FROM users u2
                 JOIN roles r2 ON r2.id = u2.role_id
               WHERE r2.code = 'admin' AND u2.is_active = 1 AND u2.id <> u.id
             )
           ) AS is_last_active_admin
      FROM users u
      JOIN roles r ON r.id = u.role_id
     WHERE 1 = 1 ${filter.where}
     ORDER BY u.full_name`;
  const [rows] = await db.query(sql, filter.params);
  return rows.map((row) => ({
    id: row.id,
    login: row.login,
    role_id: row.role_id,
    role_code: row.role_code,
    role_name: row.role_name,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    is_active: row.is_active === 1 || row.is_active === true,
    is_last_active_admin: row.is_last_active_admin === 1 || row.is_last_active_admin === true,
    created_at: row.created_at,
  }));
}

/**
 * Обновление пользователя из админки (Requirement 17.3 salon-enhancements).
 * Допустимые поля: full_name, email, phone, role_id, password (опц.).
 * Если меняется role_id — срабатывает last-admin guard внутри setRole.
 *
 * @param {number} id
 * @param {object} patch
 * @returns {Promise<object|null>}
 */
async function update(id, patch = {}) {
  const sets = [];
  const params = [];
  if (patch.full_name !== undefined) { sets.push('full_name = ?'); params.push(String(patch.full_name).trim().slice(0, 128)); }
  if (patch.email     !== undefined) { sets.push('email = ?');     params.push(String(patch.email).trim().slice(0, 128)); }
  if (patch.phone     !== undefined) { sets.push('phone = ?');     params.push(String(patch.phone).trim().slice(0, 32)); }
  if (patch.password) {
    if (typeof patch.password !== 'string' || patch.password.length < 6) {
      throw new ValidationError('Пароль должен содержать не менее 6 символов', { fields: { password: 'invalid' } });
    }
    sets.push('password_hash = ?');
    params.push(bcrypt.hashSync(patch.password, BCRYPT_COST));
  }
  if (sets.length > 0) {
    params.push(id);
    try {
      await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new ConflictError('Логин, email или телефон уже заняты', { code: 'duplicate_user' });
      }
      throw err;
    }
  }
  // Смена роли — отдельный путь, чтобы пройти через guard.
  if (patch.role_id !== undefined) {
    await setRole(id, Number(patch.role_id));
  }
  return findById(id);
}

/**
 * Синхронная проверка пароля. Используется authController на шаге login.
 * Применяется bcryptjs.compareSync — безопасное сравнение со встроенной
 * защитой от timing-атак.
 *
 * @param {{ password_hash: string }} user
 * @param {string} password
 * @returns {boolean}
 */
function verifyPassword(user, password) {
  if (!user || !user.password_hash || typeof password !== 'string') return false;
  return bcrypt.compareSync(password, user.password_hash);
}

/**
 * Возвращает копию объекта пользователя без `password_hash` — безопасный
 * view для сериализации в JSON/шаблоны.
 *
 * @param {object|null} user
 * @returns {object|null}
 */
function publicView(user) {
  if (!user) return null;
  const { password_hash: _ignored, ...safe } = user;
  return safe;
}

module.exports = {
  findByLogin,
  findById,
  create,
  update,
  list,
  deactivate,
  remove,
  activate,
  setRole,
  isLastActiveAdmin,
  verifyPassword,
  publicView,
};
