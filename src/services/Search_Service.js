'use strict';

/**
 * Возвращает фрагмент WHERE и параметры для подстрочного поиска по N полям.
 * Используется как добавочный AND к основному запросу.
 * SQL-диалект: MySQL 8 с регистронезависимой коллацией (utf8mb4_unicode_ci).
 * NULL-значения в полях не порождают совпадений (стандартное поведение LIKE).
 *
 * @param {string|null|undefined} query - поисковая строка
 * @param {string[]} fields - SQL-выражения колонок (например ['u.full_name', 'u.email'])
 * @param {number} [startIndex=1] - сохранён ради совместимости с дизайном (PG); в MySQL не используется
 * @returns {{ where: string, params: any[], nextIndex: number }}
 */
function buildIlikeFilter(query, fields, startIndex = 1) {
  const trimmed = (query == null ? '' : String(query)).trim();
  if (!trimmed || !fields || fields.length === 0) {
    return { where: '', params: [], nextIndex: startIndex };
  }
  // Экранирование спецсимволов LIKE: \, %, _.
  const escaped = trimmed.replace(/[\\%_]/g, (c) => '\\' + c);
  const like = `%${escaped}%`;
  const clauses = fields.map((f) => `LOWER(${f}) LIKE LOWER(?)`);
  return {
    where: ` AND (${clauses.join(' OR ')}) `,
    params: fields.map(() => like),
    nextIndex: startIndex + fields.length,
  };
}

/**
 * Валидация query-параметра q.
 * @param {unknown} q
 * @returns {string} нормализованная строка (может быть пустой)
 * @throws ValidationError-like с code='invalid_query' если q невалиден
 */
function validateQuery(q) {
  if (q === undefined || q === null || q === '') return '';
  if (typeof q !== 'string') {
    const err = new Error('Параметр q должен быть строкой');
    err.code = 'invalid_query';
    err.httpStatus = 400;
    throw err;
  }
  const trimmed = q.trim();
  if (trimmed.length > 200) {
    const err = new Error('Параметр q не должен превышать 200 символов');
    err.code = 'invalid_query';
    err.httpStatus = 400;
    throw err;
  }
  return trimmed;
}

module.exports = { buildIlikeFilter, validateQuery };
