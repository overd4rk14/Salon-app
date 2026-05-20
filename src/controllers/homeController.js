'use strict';

const Service = require('../models/Service');
const ServiceCategory = require('../models/ServiceCategory');
const Master = require('../models/Master');

/**
 * Главная страница. Показывает список категорий, 6 популярных услуг и
 * 4 мастеров. Все выборки строятся на публичных списках моделей, которые уже
 * фильтруют неактивные сущности — поэтому публичный промо-блок не показывает
 * ничего из архива (Property 5 в design.md).
 *
 * Требования: 3.1, 3.2, 3.3, 3.4, 3.5.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
exports.index = async (req, res, next) => {
  try {
    const [categories, services, masters] = await Promise.all([
      ServiceCategory.list(),
      Service.list({ activeOnly: true }),
      Master.list(),
    ]);
    res.render('home', {
      title: 'Салон-парикмахерская',
      categories,
      featuredServices: services.slice(0, 6),
      featuredMasters: masters.slice(0, 4),
    });
  } catch (err) {
    next(err);
  }
};
