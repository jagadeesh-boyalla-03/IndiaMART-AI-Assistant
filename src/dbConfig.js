/**
 * Shared MySQL connection settings (used by the app pool, setup script and tests).
 * - TiDB Serverless / Aiven: set DB_SSL=true (and DB_SSL_CA for a custom CA).
 * - Local MySQL 8 (localhost): MySQL 8 logs in with caching_sha2_password, which needs the server's
 *   RSA key when TLS is off. On localhost there is no network to intercept, so the key is fetched
 *   automatically. For any other host without TLS this stays off (safe default).
 */
const fs = require('fs');

function sslOptions() {
  if (String(process.env.DB_SSL || '').toLowerCase() !== 'true') return undefined;
  // DB_SSL_VERIFY=false accepts a self-signed certificate (e.g. a local MySQL); keep it true for cloud hosts.
  const verify = String(process.env.DB_SSL_VERIFY || 'true').toLowerCase() !== 'false';
  const ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: verify };
  const ca = process.env.DB_SSL_CA;
  if (ca) ssl.ca = ca.includes('BEGIN CERTIFICATE') ? ca : fs.readFileSync(ca, 'utf8');
  return ssl;
}

function isLocalHost(host) {
  return ['localhost', '127.0.0.1', '::1'].includes(String(host).toLowerCase());
}

function baseConfig(overrides = {}) {
  const host = process.env.DB_HOST || 'localhost';
  const ssl = sslOptions();
  const allowKey = String(process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL || '').toLowerCase();
  return {
    host,
    // Needed for MySQL 8 without TLS; automatic on localhost only.
    allowPublicKeyRetrieval: !ssl && (allowKey === 'true' || (allowKey !== 'false' && isLocalHost(host))),
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    ssl,
    ...overrides,
  };
}

function databaseName() {
  return process.env.DB_NAME || 'indiamart_ai';
}

module.exports = { baseConfig, databaseName };
