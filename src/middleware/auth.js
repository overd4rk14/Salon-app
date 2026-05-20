'use strict';

const { AuthError, ForbiddenError } = require('../errors');

/**
 * Middleware-слой аутентификации и авторизации по ролям.
 *
 * Доменные решения:
 * - Для REST-путей `/api/**` или запросов с `Accept: application/json`
 *   пробрасываем доменные ошибки (`AuthError` / `ForbiddenError`) в глобальный
 *   обработчик `src/app.js` — он отдаст единообразный JSON по `err.httpStatus`.
 * - Для HTML-страниц отсутствие сессии → редирект на `/auth/login` с
 *   сохранением намерения через `req.session.returnTo`; несоответствие роли
 *   → рендер страницы `errors/403.pug` с кодом 403.
 *
 * Код роли читается либо из `req.session.user.role.code`, либо из
 * плоского поля `req.session.user.role_code` — так middleware совместим с
 * обеими формами DTO пользователя, встречающимися в проекте.
 *
 * Соответствие требованиям: 2.5, 2.6, 13.5, 16.2.
 */

/**
 * Возвращает `true`, если клиент ожидает JSON-ответ: это REST-путь под
 * префиксом `/api` либо явный заголовок `Accept: application/json`.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function wantsJson(req) {
  const path = req.path || req.originalUrl || req.url || '';
  if (path.startsWith('/api')) return true;
  const accept = req.headers && req.headers.accept ? String(req.headers.accept) : '';
  return accept.includes('application/json');
}

/**
 * Проверяет наличие аутентифицированного пользователя в сессии.
 *
 * - Для REST/JSON-клиентов вызывает `next(new AuthError(...))` — глобальный
 *   обработчик в `src/app.js` сформирует HTTP 401 с JSON-телом.
 * - Для HTML-клиентов сохраняет исходный URL в `req.session.returnTo`
 *   и делает редирект на `/auth/login`, чтобы после успешного логина
 *   контроллер `authController` мог вернуть пользователя к запрошенной
 *   странице.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();

  if (wantsJson(req)) {
    return next(new AuthError('Требуется аутентификация'));
  }

  if (req.session) {
    req.session.returnTo = req.originalUrl;
  }
  return res.redirect('/auth/login');
}

/**
 * Извлекает машинный код роли из объекта пользователя, поддерживая обе
 * формы DTO: вложенный справочник `role.code` (как в `User.mapRow`) и
 * плоское поле `role_code` (как в `req.session.user` из `authController`).
 *
 * @param {object|undefined|null} user
 * @returns {string|null}
 */
function readRoleCode(user) {
  if (!user) return null;
  if (user.role && typeof user.role === 'object' && user.role.code) {
    return String(user.role.code);
  }
  if (user.role_code) return String(user.role_code);
  // На случай, если когда-либо `role` станет строкой — оставляем запасной путь.
  if (typeof user.role === 'string') return user.role;
  return null;
}

/**
 * Фабрика middleware-ограничения по роли. Принимает имя роли или массив имён;
 * пропускает запрос дальше только если роль текущего пользователя входит в
 * список ожидаемых.
 *
 * - Если пользователь не аутентифицирован, поведение совпадает с
 *   `requireAuth` (401 JSON / редирект на логин).
 * - Если роль не соответствует, для `/api` возвращает `ForbiddenError`
 *   через `next`, для HTML — рендерит `errors/403.pug` с кодом 403.
 *
 * @param {string|string[]} roleOrRoles — 'admin' | 'master' | 'client' или массив.
 * @returns {import('express').RequestHandler}
 */
function requireRole(roleOrRoles) {
  const allowed = Array.isArray(roleOrRoles) ? roleOrRoles.slice() : [roleOrRoles];

  return function roleGuard(req, res, next) {
    if (!req.session || !req.session.user) {
      if (wantsJson(req)) {
        return next(new AuthError('Требуется аутентификация'));
      }
      if (req.session) {
        req.session.returnTo = req.originalUrl;
      }
      return res.redirect('/auth/login');
    }

    const code = readRoleCode(req.session.user);
    if (!code || !allowed.includes(code)) {
      if (wantsJson(req)) {
        return next(new ForbiddenError('Доступ запрещён'));
      }
      return res.status(403).render('errors/403', { title: 'Доступ запрещён' });
    }

    return next();
  };
}

/**
 * Прокидывает текущего пользователя (или `null`) в `res.locals.user`, чтобы
 * Pug-шаблоны могли рендерить шапку «вошёл / кабинет / выйти». В `src/app.js`
 * уже есть эквивалентная lambda — этот хелпер экспортируется на случай
 * переиспользования в локальных роутерах/тестах.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function attachUserToLocals(req, res, next) {
  res.locals.user = (req.session && req.session.user) || null;
  next();
}

module.exports = { requireAuth, requireRole, attachUserToLocals };
