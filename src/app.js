'use strict';

const path = require('path');
const express = require('express');
const session = require('express-session');

const config = require('./config');
const indexRoutes = require('./routes/index');
const apiRoutes = require('./routes/api');

const app = express();

app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'pug');

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use(express.static(path.join(__dirname, '..', 'public')));

app.use(session({
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 8,
  },
}));

app.use((req, res, next) => {
  res.locals.user = (req.session && req.session.user) || null;
  res.locals.path = req.path;
  next();
});

app.use('/', indexRoutes);
app.use('/api', apiRoutes);

app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'NotFound', message: 'Ресурс не найден' });
  }
  res.status(404).render('errors/404', { title: 'Не найдено' });
});

app.use((err, req, res, _next) => {
  console.error('[error]', err && err.stack ? err.stack : err);

  const status = Number(err && (err.httpStatus || err.status)) || 500;

  if (req.path.startsWith('/api')) {
    const body = {
      error: err && err.code ? err.code : 'internal_error',
      message: err && err.message && status < 500
        ? err.message
        : 'Внутренняя ошибка сервера',
    };
    if (err && err.details !== undefined) {
      body.details = err.details;
    }
    return res.status(status).json(body);
  }

  if (status === 404) {
    return res.status(404).render('errors/404', { title: 'Не найдено' });
  }
  if (status === 403) {
    return res.status(403).render('errors/403', { title: 'Доступ запрещён' });
  }

  return res.status(status >= 500 ? 500 : status).render('errors/500', {
    title: 'Ошибка',
  });
});

if (require.main === module) {
  app.listen(config.port, () => {

    console.log(`Salon app listening on http://localhost:${config.port}`);
  });
}

module.exports = app;
