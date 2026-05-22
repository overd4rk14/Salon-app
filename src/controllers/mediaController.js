'use strict';

const path = require('path');
const fs = require('fs');
const multer = require('multer');
const db = require('../config/db');
const { ValidationError, NotFoundError } = require('../errors');
const { isPositiveInt } = require('../utils/validators');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

function safeUnlink(absPath) {
  try {
    fs.unlinkSync(absPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      console.warn('[media] file already missing on unlink:', absPath);
      return false;
    }
    throw err;
  }
}

function resolvePublicPath(relUrl) {
  if (!relUrl) return null;

  const stripped = relUrl.replace(/^\/+/, '');
  return path.join(PUBLIC_DIR, stripped);
}

function normalizeMulterError(err) {
  if (!err) return null;
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return new ValidationError('Размер файла превышает 5 МБ', {
        code: 'image_too_large',
      });
    }
    return new ValidationError('Ошибка загрузки файла: ' + err.code, {
      code: 'multer_error',
    });
  }
  if (err.code === 'invalid_image_format') {
    return new ValidationError('Допустимы только изображения формата JPEG, PNG или WebP', {
      code: 'invalid_image_format',
    });
  }
  return err;
}

async function uploadImageGeneric({ subdir, urlField, table, idField }, req, res, next) {
  try {
    if (!req.file) {

      return next(new ValidationError('Файл не загружен', {
        code: 'image_missing',
      }));
    }

    const id = Number(req.params.id);
    if (!isPositiveInt(id)) {

      safeUnlink(req.file.path);
      return next(new ValidationError('Некорректный идентификатор сущности'));
    }

    const [rows] = await db.query(
      `SELECT ${idField} AS id, ${urlField} AS old_url FROM ${table} WHERE ${idField} = ? LIMIT 1`,
      [id]
    );
    if (rows.length === 0) {
      safeUnlink(req.file.path);
      return next(new NotFoundError('Сущность не найдена'));
    }
    const oldUrl = rows[0].old_url;

    const newUrl = `/uploads/${subdir}/${path.basename(req.file.path)}`;

    await db.query(
      `UPDATE ${table} SET ${urlField} = ? WHERE ${idField} = ?`,
      [newUrl, id]
    );

    if (oldUrl && oldUrl !== newUrl) {
      const oldAbs = resolvePublicPath(oldUrl);
      if (oldAbs) safeUnlink(oldAbs);
    }

    res.json({ id, [urlField]: newUrl });
  } catch (err) {

    if (req.file && req.file.path) {
      try { safeUnlink(req.file.path); } catch (_) {  }
    }
    next(err);
  }
}

async function deleteImageGeneric({ urlField, table, idField }, req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!isPositiveInt(id)) {
      return next(new ValidationError('Некорректный идентификатор сущности'));
    }
    const [rows] = await db.query(
      `SELECT ${idField} AS id, ${urlField} AS old_url FROM ${table} WHERE ${idField} = ? LIMIT 1`,
      [id]
    );
    if (rows.length === 0) return next(new NotFoundError('Сущность не найдена'));
    const oldUrl = rows[0].old_url;

    await db.query(
      `UPDATE ${table} SET ${urlField} = NULL WHERE ${idField} = ?`,
      [id]
    );

    if (oldUrl) {
      const abs = resolvePublicPath(oldUrl);
      if (abs) safeUnlink(abs);
    }

    res.json({ id, [urlField]: null });
  } catch (err) {
    next(err);
  }
}

async function uploadServiceImage(req, res, next) {
  return uploadImageGeneric(
    { subdir: 'services', urlField: 'image_url', table: 'services', idField: 'id' },
    req, res, next
  );
}
async function deleteServiceImage(req, res, next) {
  return deleteImageGeneric(
    { urlField: 'image_url', table: 'services', idField: 'id' },
    req, res, next
  );
}
async function uploadMasterPhoto(req, res, next) {
  return uploadImageGeneric(
    { subdir: 'masters', urlField: 'photo_url', table: 'masters', idField: 'user_id' },
    req, res, next
  );
}
async function deleteMasterPhoto(req, res, next) {
  return deleteImageGeneric(
    { urlField: 'photo_url', table: 'masters', idField: 'user_id' },
    req, res, next
  );
}

module.exports = {
  uploadServiceImage,
  deleteServiceImage,
  uploadMasterPhoto,
  deleteMasterPhoto,
  normalizeMulterError,
};
