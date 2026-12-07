'use strict';

const express = require('express');
const { identityRoutes } = require('./modules/identity');
const { upiRoutes } = require('./modules/upi-switch');
const ledgerRoutes = require('./modules/ledger-core/ledger.routes');
const ledgerController = require('./modules/ledger-core/ledger.controller');
const errorHandler = require('./middlewares/error.middleware');

const app = express();

// ---------------------------------------------------------------------------
// CORS for Vite frontend dev server (http://localhost:5173) & configured origins
// ---------------------------------------------------------------------------
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://localhost:4000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.has(origin) || process.env.NODE_ENV !== 'production')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Idempotency-Key');
  res.setHeader('Access-Control-Expose-Headers', 'x-idempotent-replayed');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
});

// ---------------------------------------------------------------------------
// express.json() registered before routes
// ---------------------------------------------------------------------------
app.use(express.json());

// ---------------------------------------------------------------------------
// BigInt → string serialization for JSON responses
// ---------------------------------------------------------------------------
app.set('json replacer', (k, v) => (typeof v === 'bigint' ? v.toString() : v));

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Admin metrics & Ledger Ops
// ---------------------------------------------------------------------------
app.get('/admin/metrics', ledgerController.getLedgerMetrics);
app.get('/api/v1/admin/metrics', ledgerController.getLedgerMetrics);
app.use('/api/v1', ledgerRoutes);
app.use(ledgerRoutes);

// ---------------------------------------------------------------------------
// Role 2: Identity, Session Security, MPIN Vault, Account Lifecycle & RBAC
// ---------------------------------------------------------------------------
app.use('/api/v1', identityRoutes);
app.use(identityRoutes);

// ---------------------------------------------------------------------------
// Role 3: UPI Switch (VPA, QR, Payments, Collect, Statements, Merchant & Transfer)
// ---------------------------------------------------------------------------
app.use('/api/v1', upiRoutes);

// ---------------------------------------------------------------------------
// 404 catch-all
// ---------------------------------------------------------------------------
app.use((_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
});

// ---------------------------------------------------------------------------
// Global error handler (must be last)
// ---------------------------------------------------------------------------
app.use(errorHandler);

module.exports = app;
