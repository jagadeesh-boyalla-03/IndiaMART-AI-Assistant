/**
 * Database setup used by `npm run db:init`, `npm run start:prod` and the integration tests.
 * Safe to run on every boot:
 *  1. Creates the database (DB_NAME) if the user is allowed to.
 *  2. Detects TiDB vector support and creates all tables (CREATE TABLE IF NOT EXISTS).
 *  3. Loads sample data only when the suppliers table is empty.
 *  4. Creates/updates the test admin login and one login per supplier from env passwords.
 *  5. Registers the sample website sitemap as a Knowledge Brain source.
 *  6. Runs the matching script for requirements that have no matches yet.
 *  7. Copies AI keys from env (GEMINI_API_KEY, OPENROUTER_API_KEY) into the encrypted ai_keys table,
 *     only for a provider that has no saved key yet. After that, manage keys in Admin > AI Keys.
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { baseConfig, databaseName } = require('../src/dbConfig');
const { matchRequirement } = require('../src/services/matchingService');
const { addKey } = require('../src/services/aiProviderService');

const SITEMAP_TITLE = 'IndiaMART Sample Website Sitemap';

function publicBaseUrl() {
  const url = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 8000}`;
  return url.replace(/\/+$/, '');
}

async function supportsTiDBVector(conn) {
  try {
    const [rows] = await conn.query("SELECT VEC_COSINE_DISTANCE('[1,0]', '[0,1]') AS d");
    return rows.length > 0 && rows[0].d !== undefined && rows[0].d !== null;
  } catch {
    return false;
  }
}

async function seedAccounts(conn, log) {
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@imas.test';
  const adminPass = process.env.SEED_ADMIN_PASSWORD;
  const supplierPass = process.env.SEED_SUPPLIER_PASSWORD;

  if (adminPass) {
    const hash = await bcrypt.hash(adminPass, 10);
    await conn.execute(
      `INSERT INTO auth_users (email, password_hash, role, supplier_id) VALUES (?, ?, 'admin', NULL)
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'admin', supplier_id = NULL`,
      [adminEmail, hash]
    );
    log(`Admin login ready: ${adminEmail}`);
  } else {
    log('SEED_ADMIN_PASSWORD not set: admin login not created.');
  }

  if (supplierPass) {
    const hash = await bcrypt.hash(supplierPass, 10);
    const [suppliers] = await conn.execute('SELECT supplier_id, email FROM suppliers');
    for (const s of suppliers) {
      await conn.execute(
        `INSERT INTO auth_users (email, password_hash, role, supplier_id) VALUES (?, ?, 'supplier', ?)
         ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = 'supplier', supplier_id = VALUES(supplier_id)`,
        [s.email, hash, s.supplier_id]
      );
    }
    log(`Supplier logins ready for ${suppliers.length} suppliers (login = supplier email).`);
  } else {
    log('SEED_SUPPLIER_PASSWORD not set: supplier logins not created.');
  }
}

async function registerSitemap(conn, log) {
  const url = `${publicBaseUrl()}/sitemap.xml`;
  const [rows] = await conn.execute(
    `SELECT source_id FROM knowledge_sources WHERE source_type = 'sitemap' AND title = ?`,
    [SITEMAP_TITLE]
  );
  if (rows.length === 0) {
    await conn.execute(
      `INSERT INTO knowledge_sources (source_type, title, source_url, is_included, last_synced_at)
       VALUES ('sitemap', ?, ?, TRUE, NULL)`,
      [SITEMAP_TITLE, url]
    );
  } else {
    await conn.execute(`UPDATE knowledge_sources SET source_url = ? WHERE source_id = ?`, [url, rows[0].source_id]);
  }
  log(`Sitemap knowledge source: ${url}`);
}

async function matchUnmatchedRequirements(conn, log) {
  const [reqs] = await conn.execute(
    `SELECT r.requirement_id FROM requirements r
     WHERE NOT EXISTS (SELECT 1 FROM requirement_matches rm WHERE rm.requirement_id = r.requirement_id)
     ORDER BY r.requirement_id`
  );
  let total = 0;
  for (const r of reqs) {
    const created = await matchRequirement(conn, r.requirement_id);
    total += created.length;
  }
  if (reqs.length) log(`Matched ${reqs.length} requirements (${total} matches created).`);
}

// Order here is the fallback order: Gemini is the main key, OpenRouter is used if Gemini fails.
const ENV_KEYS = [
  { provider: 'gemini', keyVar: 'GEMINI_API_KEY', modelVar: 'GEMINI_MODEL', defaultModel: 'gemini-3.1-flash-lite' },
  { provider: 'openrouter', keyVar: 'OPENROUTER_API_KEY', modelVar: 'OPENROUTER_MODEL', defaultModel: 'openrouter/free' },
  { provider: 'groq', keyVar: 'GROQ_API_KEY', modelVar: 'GROQ_MODEL', defaultModel: 'openai/gpt-oss-120b' },
];

async function seedEnvAIKeys(conn, log) {
  for (const k of ENV_KEYS) {
    const apiKey = (process.env[k.keyVar] || '').trim();
    if (!apiKey) continue;
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM ai_keys WHERE provider = ?', [k.provider]);
    if (Number(n) > 0) continue;
    const modelName = (process.env[k.modelVar] || '').trim() || k.defaultModel;
    await addKey(conn, { provider: k.provider, modelName, apiKey });
    log(`Saved ${k.provider} key (${modelName}) encrypted in ai_keys.`);
  }
}

// Older copies of the schema had excluded_pages.page_url VARCHAR(1000) UNIQUE, which MySQL 8 rejects
// (index over 3072 bytes). Databases created by that version (MariaDB/TiDB accepted it) get page_hash added.
async function upgradeExcludedPages(conn, dbName) {
  const [cols] = await conn.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'excluded_pages'`,
    [dbName]
  );
  if (!cols.length || cols.some((c) => (c.COLUMN_NAME || c.column_name) === 'page_hash')) return;
  await conn.query('ALTER TABLE excluded_pages ADD COLUMN page_hash CHAR(64) NULL');
  await conn.query('UPDATE excluded_pages SET page_hash = SHA2(page_url, 256)');
  await conn.query('ALTER TABLE excluded_pages MODIFY page_hash CHAR(64) NOT NULL, ADD UNIQUE KEY uq_excluded_page_hash (page_hash)');
}

// Adds columns introduced after a database was first created (safe to run every boot).
async function addMissingColumns(conn, dbName) {
  const wanted = [['emails', 'gmail_thread_id', 'VARCHAR(32) NULL AFTER thread_id']];
  for (const [table, column, definition] of wanted) {
    const [rows] = await conn.query(
      'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [dbName, table, column]
    );
    if (!rows.length) await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  }
}

// Older databases created ai_keys.provider without 'groq'; widen the ENUM in place.
async function upgradeProviderEnum(conn, dbName) {
  const [rows] = await conn.query(
    "SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'ai_keys' AND COLUMN_NAME = 'provider'",
    [dbName]
  );
  if (rows.length && !String(rows[0].t).includes("'groq'")) {
    await conn.query("ALTER TABLE ai_keys MODIFY provider ENUM('gemini', 'openrouter', 'groq', 'openai', 'claude') NOT NULL");
  }
}

async function initDatabase({ dbName = databaseName(), log = console.log, withAccounts = true } = {}) {
  try {
    const admin = await mysql.createConnection(baseConfig());
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``);
    await admin.end();
  } catch (err) {
    log(`Could not create database ${dbName} (it may already exist): ${err.message}`);
  }

  const conn = await mysql.createConnection(baseConfig({ database: dbName, multipleStatements: true }));
  try {
    const vector = await supportsTiDBVector(conn);
    let schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    if (vector) schemaSql = schemaSql.replace('embedding JSON NULL', 'embedding VECTOR(64) NULL');
    await conn.query(schemaSql);
    await upgradeExcludedPages(conn, dbName);
    await addMissingColumns(conn, dbName);
    await upgradeProviderEnum(conn, dbName);
    log(`Schema ready (${vector ? 'TiDB VECTOR(64)' : 'JSON'} embeddings).`);

    const [[{ count }]] = await conn.query('SELECT COUNT(*) AS count FROM suppliers');
    if (Number(count) === 0) {
      await conn.query(fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8'));
      log('Sample data loaded.');
    }

    if (withAccounts) await seedAccounts(conn, log);
    await registerSitemap(conn, log);
    await matchUnmatchedRequirements(conn, log);
    await seedEnvAIKeys(conn, log);
  } finally {
    await conn.end();
  }
}

module.exports = { initDatabase, publicBaseUrl, seedEnvAIKeys, upgradeProviderEnum, SITEMAP_TITLE };
