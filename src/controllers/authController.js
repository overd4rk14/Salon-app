'use strict';

/**
 * Контроллер аутентификации и регистрации.
 *
 * Обслуживает два пути:
 *   - серверный рендеринг HTML-форм входа и регистрации под `/auth/*`;
 *   - REST-эндпоинты под `/api/auth/*`, принимающие и возвращающие JSON.
 *
 * Обе ветки переиспользуют общие helper-функции (валидация, построение
 * сессии, выбор редиректа по роли). Отличие фиксируется флагом `wantsJson(req)`:
 *   - для JSON-клиентов ошибки уходят в `next(err)` и обрабатываются глобальным
 *     хэндлером в `src/app.js` (формат `{ error, message, details }` по
 *     `err.httpStatus`);
 *   - для HTML-клиентов форма перерисовывается с человеко-читаемым сообщением
 *     в `error` и сохранённым (без паролей) значением `form`.
 *
 * Соответствие требованиям: 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 13.6.
 */

const db = require('../config/db');
const User = require('../models/User');
const Client = require('../models/Client');
const {
  validateEmail,
  validatePhone,
  validatePassword,
  normalizeString,
  requireFields,
} = require('../utils/validators');
const {
  ValidationError,
  AuthError,
  ConflictError,
} = require('../errors');

// --- Private helpers ---------------------------------------------------------

/**
 * Определяет, ожидает ли клиент JSON-ответ.
 *
 * Порядок проверок:
 *   1. `req.originalUrl` либо `req.path` начинается с `/api` — REST-маршрут.
 *      `originalUrl` учитывает префикс монтирования роутера `/api`, тогда как
 *      `req.path` в рамках подмонтированного роутера уже обрезан до
 *      `/auth/login`.
 *   2. Клиент явно просит JSON через `Accept: application/json`.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function wantsJson(req) {
  const originalUrl = req.originalUrl || '';
  const path = req.path || '';
  if (originalUrl.startsWith('/api') || path.startsWith('/api')) return true;
  const accept = (req.headers && req.headers.accept) || '';
  return typeof accept === 'string' && accept.includes('application/json');
}

/**
 * Возвращает дефолтный маршрут кабинета по роли пользователя. Поддерживает
 * обе формы DTO: вложенный справочник `role.code` (как у `User.mapRow`) и
 * плоское поле `role_code` (как у `req.session.user`).
 *
 * @param {object} user
 * @returns {string}
 */
function defaultRedirect(user) {
  const code = (user && user.role && user.role.code) || (user && user.role_code);
  if (code === 'admin') return '/admin';
  if (code === 'master') return '/account/master';
  return '/account';
}

/**
 * Преобразует модельный объект пользователя в безопасный сессионный DTO.
 * Пароль-хэш и прочие приватные поля исключаются. В объект добавляется
 * плоский `role_code` — требование layout.pug и обратная совместимость с
 * ранее написанными частями UI.
 *
 * @param {object} user
 * @returns {object}
 */
function buildSessionUser(user) {
  const role = user.role
    || { id: user.role_id, code: user.role_code, name: user.role_name };
  return {
    id: user.id,
    login: user.login,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    role,
    role_code: (user.role && user.role.code) || user.role_code,
  };
}

/**
 * Кешированный id роли `client`. Таблица `roles` заполняется `scripts/seed.js`
 * и не меняется при работе приложения, поэтому один раз прочитанный id можно
 * хранить на уровне модуля.
 */
let _clientRoleId = null;
async function getClientRoleId() {
  if (_clientRoleId) return _clientRoleId;
  const [rows] = await db.query(
    'SELECT id FROM roles WHERE code = ? LIMIT 1',
    ['client']
  );
  if (!rows.length) {
    throw new Error('Role "client" missing — run seed.js');
  }
  _clientRoleId = rows[0].id;
  return _clientRoleId;
}

/**
 * Возвращает копию тела запроса без пароля и его подтверждения — безопасно
 * передавать в Pug для перерисовки формы после ошибки.
 *
 * @param {object} body
 * @returns {object}
 */
function sanitizeForm(body) {
  const source = body && typeof body === 'object' ? body : {};
  const { password, password2, ...rest } = source;
  return rest;
}

// --- Controllers -------------------------------------------------------------

/**
 * GET /auth/login — страница входа.
 * Уже залогиненного пользователя переадресует в его кабинет.
 */
function showLogin(req, res) {
  if (req.session && req.session.user) {
    return res.redirect(defaultRedirect(req.session.user));
  }
  return res.render('auth/login', {
    title: 'Вход',
    error: null,
    form: {},
  });
}

/**
 * GET /auth/register — страница регистрации.
 * Уже залогиненного пользователя переадресует в его кабинет.
 */
function showRegister(req, res) {
  if (req.session && req.session.user) {
    return res.redirect(defaultRedirect(req.session.user));
  }
  return res.render('auth/register', {
    title: 'Регистрация',
    error: null,
    form: {},
  });
}

/**
 * POST /auth/register (HTML) или POST /api/auth/register (JSON).
 *
 * Полный цикл:
 *   1) Нормализация строковых полей (trim + ограничение длины).
 *   2) Валидация через `src/utils/validators`:
 *      - обязательные поля заполнены;
 *      - login 3..64 символов;
 *      - пароль удовлетворяет `validatePassword`;
 *      - email — `validateEmail`; телефон — `validatePhone`;
 *      - ФИО длиной ≥ 2;
 *      - если передано подтверждение пароля (HTML-форма), оно совпадает с
 *        паролем.
 *   3) Создание пользователя с ролью `client`; перехват `ConflictError`
 *      из `User.create` (дубликат логина/email/телефона) — HTTP 409.
 *   4) Создание связанного профиля в таблице `clients`.
 *   5) Автологин: запись безопасного DTO в `req.session.user`.
 *   6) Ответ: JSON 201 или редирект в личный кабинет клиента.
 */
async function register(req, res, next) {
  const isJson = wantsJson(req);
  const body = req.body || {};

  const login = normalizeString(body.login, { maxLen: 64 }) || '';
  const password = typeof body.password === 'string' ? body.password : '';
  const password2 = typeof body.password2 === 'string' ? body.password2 : undefined;
  const full_name = normalizeString(body.full_name, { maxLen: 128 }) || '';
  const email = normalizeString(body.email, { maxLen: 128 }) || '';
  const phone = normalizeString(body.phone, { maxLen: 32 }) || '';

  const errors = [];
  const missing = requireFields(
    { login, password, full_name, email, phone },
    ['login', 'password', 'full_name', 'email', 'phone']
  );
  for (const field of missing) {
    errors.push({ field, message: 'Поле обязательно для заполнения' });
  }
  if (!missing.includes('login') && (login.length < 3 || login.length > 64)) {
    errors.push({ field: 'login', message: 'Логин должен быть от 3 до 64 символов' });
  }
  if (!missing.includes('password') && !validatePassword(password)) {
    errors.push({ field: 'password', message: 'Пароль должен содержать 8..128 символов без пробелов' });
  }
  if (password2 !== undefined && password2 !== password) {
    errors.push({ field: 'password2', message: 'Пароли не совпадают' });
  }
  if (!missing.includes('full_name') && full_name.length < 2) {
    errors.push({ field: 'full_name', message: 'Укажите корректное ФИО' });
  }
  if (!missing.includes('email') && !validateEmail(email)) {
    errors.push({ field: 'email', message: 'Некорректный email' });
  }
  if (!missing.includes('phone') && !validatePhone(phone)) {
    errors.push({ field: 'phone', message: 'Некорректный номер телефона' });
  }

  if (errors.length > 0) {
    if (isJson) {
      return next(new ValidationError('Ошибка валидации', { errors }));
    }
    return res.status(400).render('auth/register', {
      title: 'Регистрация',
      error: errors[0].message,
      form: sanitizeForm(body),
    });
  }

  try {
    const roleId = await getClientRoleId();
    const user = await User.create({
      login,
      password,
      role_id: roleId,
      full_name,
      email,
      phone,
    });
    await Client.create(user.id, { birth_date: null, notes: null });

    req.session.user = buildSessionUser(user);
    req.session.userId = user.id;

    if (isJson) {
      return res.status(201).json({ user: req.session.user });
    }
    return res.redirect('/account');
  } catch (err) {
    if (err instanceof ConflictError) {
      if (isJson) return next(err);
      return res.status(409).render('auth/register', {
        title: 'Регистрация',
        error: 'Логин, email или телефон уже заняты',
        form: sanitizeForm(body),
      });
    }
    return next(err);
  }
}

/**
 * POST /auth/login (HTML) или POST /api/auth/login (JSON).
 *
 * Требование 2.2: при любой ошибке аутентификации (нет такого логина,
 * деактивирован, неверный пароль) возвращаем единое сообщение «Неверный логин
 * или пароль», не раскрывая, какое именно поле ошибочно.
 */
async function login(req, res, next) {
  const isJson = wantsJson(req);
  const body = req.body || {};
  const loginValue = typeof body.login === 'string' ? body.login.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const unifiedMsg = 'Неверный логин или пароль';

  try {
    const user = loginValue ? await User.findByLogin(loginValue) : null;
    const ok = user && user.is_active && User.verifyPassword(user, password);

    if (!ok) {
      if (isJson) return next(new AuthError(unifiedMsg));
      return res.status(401).render('auth/login', {
        title: 'Вход',
        error: unifiedMsg,
        form: { login: loginValue },
      });
    }

    req.session.user = buildSessionUser(user);
    req.session.userId = user.id;

    const returnTo = req.session.returnTo;
    delete req.session.returnTo;

    if (isJson) {
      return res.json({ user: req.session.user });
    }
    return res.redirect(returnTo || defaultRedirect(user));
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /auth/logout (HTML) или POST /api/auth/logout (JSON).
 * Уничтожает серверную сессию независимо от предыдущего состояния.
 */
function logout(req, res) {
  const isJson = wantsJson(req);

  const finalize = () => {
    if (isJson) return res.status(204).end();
    return res.redirect('/');
  };

  if (!req.session || typeof req.session.destroy !== 'function') {
    return finalize();
  }
  req.session.destroy(() => finalize());
}

/**
 * GET /api/auth/me — текущий пользователь из сессии.
 * Для неаутентифицированных возвращает HTTP 401 (AuthError) — глобальный
 * обработчик отдаст JSON `{error, message}`.
 */
function me(req, res, next) {
  if (req.session && req.session.user) {
    return res.json({ user: req.session.user });
  }
  return next(new AuthError());
}

module.exports = {
  showLogin,
  showRegister,
  register,
  login,
  logout,
  me,
};
