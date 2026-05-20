'use strict';

/**
 * Утилиты валидации и нормализации пользовательского ввода.
 *
 * Правила соответствуют требованиям 13.3 (валидация входных данных),
 * 14.6 (единообразная обработка ошибок), 16.4 (защита от некорректных
 * значений на уровне UI и API). Функции возвращают `true`/`false` и не
 * бросают исключений — вызывающая сторона сама решает, когда нужно
 * преобразовать ошибку в `ValidationError` из `src/errors`.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d\s\-()]+$/;
const PHONE_DIGITS_RE = /[^\d]/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Проверить, что значение — непустая строка.
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Проверить корректность email (упрощённо, по требованиям TЗ).
 * @param {unknown} value
 * @returns {boolean}
 */
function validateEmail(value) {
  if (!isNonEmptyString(value)) return false;
  if (value.length > 128) return false;
  return EMAIL_RE.test(value);
}

/**
 * Проверить номер телефона: ведущий `+`, цифры, пробелы, дефисы и скобки.
 * Общая длина от 7 до 32 символов.
 * @param {unknown} value
 * @returns {boolean}
 */
function validatePhone(value) {
  if (!isNonEmptyString(value)) return false;
  if (value.length < 7 || value.length > 32) return false;
  if (!PHONE_RE.test(value)) return false;
  // Должна быть хотя бы одна цифра — просто символы "+-() " не считаются.
  const digits = value.replace(PHONE_DIGITS_RE, '');
  return digits.length > 0;
}

/**
 * Проверить пароль: длина 8..128, только non-whitespace символы.
 * @param {unknown} value
 * @returns {boolean}
 */
function validatePassword(value) {
  if (typeof value !== 'string') return false;
  if (value.length < 8 || value.length > 128) return false;
  return !/\s/.test(value);
}

/**
 * Проверить, что значение — положительное целое (> 0).
 * @param {unknown} value
 * @returns {boolean}
 */
function isPositiveInt(value) {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value > 0;
}

/**
 * Проверить, что значение — конечное неотрицательное число.
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonNegativeNumber(value) {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= 0;
}

/**
 * Проверить, что значение — положительное целое, кратное 15.
 * Используется для длительности услуг и шага расписания (см. Req 4.3, 5.1).
 * @param {unknown} value
 * @returns {boolean}
 */
function isSlotStep15(value) {
  return isPositiveInt(value) && value % 15 === 0;
}

/**
 * Проверить, что строка соответствует формату `YYYY-MM-DD` и парсится в
 * валидную календарную дату.
 * @param {unknown} value
 * @returns {boolean}
 */
function isIsoDate(value) {
  if (!isNonEmptyString(value)) return false;
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return false;
  return date.getUTCFullYear() === y
    && date.getUTCMonth() === m - 1
    && date.getUTCDate() === d;
}

/**
 * Нормализовать строку: trim и обрезание до `maxLen`. Если значение не
 * строка — возвращает `undefined`, чтобы вызывающая сторона могла отличить
 * «передано, но невалидно» от «не передано».
 * @param {unknown} value
 * @param {{ maxLen?: number }} [options]
 * @returns {string | undefined}
 */
function normalizeString(value, options = {}) {
  const { maxLen = 255 } = options;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return trimmed.slice(0, maxLen);
}

/**
 * Вернуть массив недостающих/пустых полей. Поле считается заполненным,
 * если значение не `undefined`, не `null`, и (для строк) не пусто после trim.
 * @param {Record<string, unknown>} obj
 * @param {string[]} fields
 * @returns {string[]}
 */
function requireFields(obj, fields) {
  const source = obj && typeof obj === 'object' ? obj : {};
  const missing = [];
  for (const field of fields) {
    const value = source[field];
    if (value === undefined || value === null) {
      missing.push(field);
      continue;
    }
    if (typeof value === 'string' && value.trim() === '') {
      missing.push(field);
    }
  }
  return missing;
}

/**
 * Опциональный хелпер: применить объект-схему `{ field: validatorFn }` и
 * собрать набор ошибок. Возвращает `{}` если ошибок нет.
 * @param {Record<string, (value: unknown) => boolean>} schema
 * @param {Record<string, unknown>} input
 * @returns {Record<string, string>}
 */
function collectErrors(schema, input) {
  const errors = {};
  const source = input && typeof input === 'object' ? input : {};
  for (const [field, validator] of Object.entries(schema || {})) {
    if (typeof validator !== 'function') continue;
    if (!validator(source[field])) {
      errors[field] = 'invalid';
    }
  }
  return errors;
}

module.exports = {
  validateEmail,
  validatePhone,
  validatePassword,
  isPositiveInt,
  isNonNegativeNumber,
  isSlotStep15,
  isIsoDate,
  normalizeString,
  requireFields,
  collectErrors,
};
