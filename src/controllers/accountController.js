'use strict';

/**
 * Контроллер личных кабинетов. Обслуживает две страницы:
 *   - GET /account        → кабинет клиента (требования 8.5, 10.1, 10.3, 10.4);
 *   - GET /account/master → кабинет мастера (требования 9.1, 9.2, 9.3, 9.4, 14.4).
 *
 * Оба кабинета строятся из одного источника истины — модели `Appointment`:
 *   - `listForClient(userId, { status: 'active'|'history' })` для клиента,
 *   - `listForMaster(userId, { status })` для мастера.
 *
 * Идентификатор пользователя совпадает с PK таблиц `clients`/`masters`
 * (`user_id`), поэтому в качестве аргумента моделям передаётся
 * `req.session.user.id` напрямую — без дополнительного поиска профиля.
 * Сам профиль (`Client.findByUserId` / `Master.findById`) нужен только для
 * вывода шапки кабинета (ФИО, email/телефон, специализация).
 *
 * Если профиль не найден (роль ещё не «обустроена» миграцией/seed'ом) —
 * возвращаем `ForbiddenError`, чтобы глобальный обработчик отрендерил 403:
 * это согласуется с поведением middleware `requireRole`.
 */

const Appointment = require('../models/Appointment');
const Client = require('../models/Client');
const Master = require('../models/Master');
const { ForbiddenError } = require('../errors');

/**
 * GET /account — кабинет клиента. Показывает две секции: активные записи
 * и историю. Данные читаются из `Appointment.listForClient` с фильтром
 * статусов. Обе выборки выполняются параллельно (`Promise.all`), чтобы
 * не складывать задержки БД.
 *
 * Требования: 8.5, 10.1, 10.3, 10.4.
 */
async function clientDashboard(req, res, next) {
  try {
    const user = req.session.user;
    const client = await Client.findByUserId(user.id);
    if (!client) return next(new ForbiddenError('Профиль клиента не найден'));

    const [active, history] = await Promise.all([
      Appointment.listForClient(user.id, { status: 'active' }),
      Appointment.listForClient(user.id, { status: 'history' }),
    ]);

    res.render('account/client', {
      title: 'Личный кабинет клиента',
      client,
      active,
      history,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /account/master — кабинет мастера. Активные записи группируются по
 * датам (YYYY-MM-DD по локальному полю `start_at`), чтобы шаблон мог
 * отрендерить блоки «день за днём». История отдаётся без группировки —
 * таблица со сквозной сортировкой (самые свежие первыми из listForMaster).
 *
 * `start_at` приходит из БД как строка ('YYYY-MM-DD HH:MM:SS',
 * dateStrings: true в db.js), поэтому безопасно брать первые 10 символов
 * как дату без переконвертаций в Date.
 *
 * Требования: 9.1, 9.2, 9.3, 9.4, 14.4.
 */
async function masterDashboard(req, res, next) {
  try {
    const user = req.session.user;
    const master = await Master.findById(user.id);
    if (!master) return next(new ForbiddenError('Профиль мастера не найден'));

    const q = String(req.query.q || '').trim();

    const [active, history] = await Promise.all([
      Appointment.listForMaster(user.id, { status: 'active' }),
      Appointment.listForMaster(user.id, { status: 'history' }),
    ]);

    // Salon-enhancements Requirement 8.1: фильтр по q (substring,
    // case-insensitive) по полям client_name, service_name, start_at.
    function filterQ(rows) {
      if (!q) return rows;
      const needle = q.toLowerCase();
      return rows.filter((r) => {
        return (r.client_name || '').toLowerCase().includes(needle)
            || (r.service_name || '').toLowerCase().includes(needle)
            || String(r.start_at || '').toLowerCase().includes(needle);
      });
    }
    const activeF = filterQ(active);
    const historyF = filterQ(history);

    const activeByDate = new Map();
    for (const ap of activeF) {
      const date = String(ap.start_at).slice(0, 10);
      if (!activeByDate.has(date)) activeByDate.set(date, []);
      activeByDate.get(date).push(ap);
    }
    const activeGrouped = Array.from(activeByDate.entries()).map(
      ([date, items]) => ({ date, items })
    );

    res.render('account/master', {
      title: 'Личный кабинет мастера',
      master,
      activeGrouped,
      history: historyF,
      q,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { clientDashboard, masterDashboard };
