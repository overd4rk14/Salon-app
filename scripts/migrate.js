'use strict';

/**
 * scripts/migrate.js
 * -----------------------------------------------------------------------------
 * Применяет DDL из `scripts/schema.sql` к целевой базе MySQL.
 *
 * Алгоритм:
 *   1. Подключиться к MySQL БЕЗ выбранной БД и выполнить
 *      CREATE DATABASE IF NOT EXISTS `<DB_NAME>` ... (utf8mb4 / utf8mb4_unicode_ci).
 *   2. Переключиться на созданную БД через conn.changeUser({ database }).
 *   3. Прочитать `scripts/schema.sql` и выполнить его одним вызовом
 *      conn.query(sql) с опцией multipleStatements: true.
 *      (Ручной split по ';' ломается из-за ';' в строках/комментариях.)
 *   4. Снять отчёт по числу таблиц в БД через information_schema.
 *   5. Применить инкрементальные миграции из `scripts/migrations/`
 *      (`*.sql` в лексикографическом порядке). Каждая миграция выполняется
 *      одной транзакцией (BEGIN / COMMIT) и идемпотентна благодаря
 *      `IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS`. Если каталог
 *      `scripts/migrations/` отсутствует — шаг пропускается.
 *   6. Корректно закрыть соединение и выйти с кодом 0 на успехе, 1 на ошибке.
 *
 * Зависимости: mysql2/promise. Параметры подключения берутся из
 * `src/config/index.js`, который в свою очередь читает .env (DB_HOST, DB_PORT,
 * DB_USER, DB_PASSWORD, DB_NAME).
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const config = require('../src/config');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Применяет инкрементальные миграции из каталога `scripts/migrations/`.
 * Файлы `*.sql` сортируются по имени и выполняются в одной транзакции
 * каждый. Если каталога нет — функция тихо завершает работу: для свежей
 * установки достаточно `schema.sql`.
 *
 * @param {import('mysql2/promise').Connection} conn
 */
async function applyMigrations(conn) {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    return;
  }

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.toLowerCase().endsWith('.sql'))
    .sort();

  let applied = 0;
  for (const name of files) {
    const filePath = path.join(MIGRATIONS_DIR, name);
    const sql = fs.readFileSync(filePath, 'utf8');

    console.log(`Applying migration: ${name}`);
    await conn.query('START TRANSACTION;');
    try {
      await conn.query(sql);
      await conn.query('COMMIT;');
    } catch (err) {
      // ROLLBACK не должен затирать исходную ошибку — глотаем его внутреннюю.
      try {
        await conn.query('ROLLBACK;');
      } catch (_rollbackErr) {
        // ignore
      }
      const wrapped = new Error(
        `Migration ${name} failed: ${err && err.message ? err.message : err}`
      );
      wrapped.cause = err;
      throw wrapped;
    }
    applied += 1;
  }

  console.log(`Applied ${applied} migrations`);
}

async function run() {
  const { host, port, user, password, database } = config.db;

  if (!database) {
    throw new Error('DB_NAME is not set in environment (.env)');
  }

  console.log(`Connecting to MySQL at ${host}:${port}`);

  // Шаг 1: соединение без выбранной БД — чтобы иметь право создать её.
  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    multipleStatements: true,
  });

  try {
    // Шаг 2: создать БД, если её ещё нет.
    console.log(`Ensuring database \`${database}\` exists`);
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${database}\` `
        + `DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
    );

    // Шаг 3: переключиться на целевую БД.
    await conn.changeUser({ database });

    // Шаг 4: применить schema.sql одним батчем.
    // FOREIGN_KEY_CHECKS отключаем на время DROP/CREATE — в противном случае
    // старые таблицы (в т.ч. оставшиеся от прежних схем) могут держать FK на
    // наши таблицы и DROP упадёт.
    console.log('Applying schema.sql');
    const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
    await conn.query('SET FOREIGN_KEY_CHECKS = 0;');
    try {
      await conn.query(sql);
    } finally {
      await conn.query('SET FOREIGN_KEY_CHECKS = 1;');
    }

    // Отчёт: сколько таблиц оказалось в БД после миграции.
    const [rows] = await conn.query(
      'SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ?;',
      [database]
    );
    const tableCount = rows && rows[0] ? rows[0].cnt : 0;
    console.log(`Done. ${tableCount} tables created`);

    // Шаг 5: применить инкрементальные миграции из scripts/migrations/.
    // Файлы выполняются в лексикографическом порядке, каждый — в отдельной
    // транзакции. Все миграции идемпотентны (IF NOT EXISTS), поэтому
    // повторный запуск безопасен.
    await applyMigrations(conn);
  } finally {
    await conn.end();
  }
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('Migration failed:', err && err.message ? err.message : err);
    process.exit(1);
  });
