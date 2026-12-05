const mysql = require('mysql2/promise');
const { baseConfig, databaseName } = require('./dbConfig');

const pool = mysql.createPool(
  baseConfig({
    database: databaseName(),
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_LIMIT || 10),
    // Cloud databases (TiDB Serverless, Aiven) drop idle connections: keep the sockets alive.
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
  })
);

module.exports = pool;
