'use strict';

require('dotenv').config();
const app = require('./app');
const { closePool } = require('./config/db');
const { startBackgroundWorkers, stopBackgroundWorkers } = require('./workers/reconciliation.worker');

const PORT = process.env.PORT || 4000;

const server = app.listen(PORT, () => {
  startBackgroundWorkers();
  console.log(`Mudhra_pay server listening on port ${PORT}`);
});

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);
  stopBackgroundWorkers();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
