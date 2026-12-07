'use strict';

const { spawn } = require('child_process');
const path = require('path');
require('dotenv').config();

const rootDir = path.join(__dirname, '..');
const frontendDir = path.join(rootDir, 'frontend');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const backendPort = process.env.PORT || '4000';

const backend = spawn(process.execPath, ['src/server.js'], {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env, PORT: backendPort },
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
