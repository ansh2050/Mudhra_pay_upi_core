'use strict';

require('dotenv').config();
const app = require('./app');
const { closePool } = require('./config/db');
const { collectWorker } = require('./modules/upi-switch');

const PORT = process.env.PORT || 4000;

const server = app.listen(PORT, () => {
  collectWorker.startCollectWorker();
  console.log(`Mudhra_pay server listening on port ${PORT}`);
});

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  collectWorker.stopCollectWorker();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
