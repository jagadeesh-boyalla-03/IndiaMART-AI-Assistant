require('dotenv').config();
const { initDatabase } = require('./setup');

initDatabase()
  .then(() => console.log('Database init complete.'))
  .catch((err) => {
    console.error('Database init failed:', err.message);
    process.exit(1);
  });
