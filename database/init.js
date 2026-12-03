require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

async function initDatabase() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });

  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await connection.query(schemaSql);
  console.log('Schema created successfully.');

  const seedSql = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8');
  await connection.query(seedSql);
  console.log('Sample data seeded successfully.');

  await connection.end();
}

initDatabase().catch((err) => {
  console.error('Database init failed:', err.message);
  process.exit(1);
});
