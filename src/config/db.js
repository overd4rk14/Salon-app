'use strict';

const mysql = require('mysql2/promise');
const config = require('./index');

// Пул соединений MySQL. Используется во всех моделях и скриптах
// через `require('../config/db')`.
const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  dateStrings: true,
  decimalNumbers: true,
  charset: 'utf8mb4_unicode_ci',
});

/**
 * Выполняет callback в рамках одной транзакции.
 * Автоматически делает BEGIN/COMMIT; откатывает изменения и пробрасывает
 * исключение при ошибке. Соединение гарантированно освобождается.
 *
 * @template T
 * @param {(conn: import('mysql2/promise').PoolConnection) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

// Экспортируем пул "через делегирующий объект", а не сам PromisePool.
// Причина: PromisePool внутри использует собственное поле `this.pool` для
// ссылки на core pool; если мы присвоим module.exports.pool = pool, оно
// перекроет этот внутренний указатель и `pool.query(...)` уйдёт в бесконечную
// рекурсию. Поэтому наружу отдаём отдельный объект с методами, проксирующими
// вызовы к настоящему PromisePool.

const db = {
  // Ссылка на PromisePool — для моделей, которые делают
  // `const { pool } = require('../config/db')`.
  pool,
  withTransaction,
  // Делегаты основных методов — для существующих моделей, которые делают
  // `const db = require('../config/db'); db.query(...)`.
  query: pool.query.bind(pool),
  execute: pool.execute.bind(pool),
  getConnection: pool.getConnection.bind(pool),
  end: pool.end.bind(pool),
};

module.exports = db;
