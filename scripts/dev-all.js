'use strict';

const { spawn, spawnSync } = require('child_process');
const path = require('path');
const { Client } = require('pg');
require('dotenv').config();

const rootDir = path.join(__dirname, '..');
const frontendDir = path.join(rootDir, 'frontend');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const backendPort = process.env.PORT || '4000';
const databaseUrl =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/mudhra_pay_db';

const RETRYABLE_DB_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P03']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureDatabaseExists(connectionString) {
  const targetUrl = new URL(connectionString);
  const dbName = targetUrl.pathname.slice(1);
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`Invalid database name "${dbName}" in DATABASE_URL.`);
  }

  const adminUrl = new URL(targetUrl.toString());
  adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
    console.log(`Created missing database "${dbName}".`);
  } catch (err) {
    if (err.code !== '42P04') throw err; // 42P04 = duplicate_database
  } finally {
    await admin.end();
  }
}

async function waitForDatabase(connectionString, maxAttempts = 20, delayMs = 1000) {
  let createdDb = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = new Client({ connectionString });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return;
    } catch (err) {
      if (err.code === '3D000' && !createdDb) {
        createdDb = true;
        await ensureDatabaseExists(connectionString);
        attempt--;
        continue;
      }
      if (!RETRYABLE_DB_CODES.has(err.code) || attempt === maxAttempts) {
        throw err;
      }
      if (attempt === 1) {
        console.log('Waiting for PostgreSQL to accept connections...');
      }
      await sleep(delayMs);
    } finally {
      await client.end().catch(() => {});
    }
  }
}

function runMigrations(connectionString) {
  const res = spawnSync(process.execPath, [path.join(__dirname, 'migrate.js')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: connectionString },
  });

  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

async function main() {
  await waitForDatabase(databaseUrl);
  runMigrations(databaseUrl);

  const backend = spawn(process.execPath, ['src/server.js'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, PORT: backendPort, DATABASE_URL: databaseUrl },
  });

  const frontend = spawn(npmCmd, ['run', 'dev'], {
    cwd: frontendDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      VITE_BACKEND_URL: process.env.VITE_BACKEND_URL || `http://127.0.0.1:${backendPort}`,
    },
  });

  function shutdown() {
    backend.kill('SIGINT');
    frontend.kill('SIGINT');
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  backend.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`Backend exited with code ${code}`);
      frontend.kill('SIGINT');
      process.exit(code);
    }
  });

  frontend.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`Frontend exited with code ${code}`);
      backend.kill('SIGINT');
      process.exit(code);
    }
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Failed to start Mudhra_pay dev environment:', err.message);
    process.exit(1);
  });
}

module.exports = { ensureDatabaseExists, waitForDatabase, runMigrations, main };
