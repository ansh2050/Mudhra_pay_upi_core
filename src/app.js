'use strict';

const express = require('express');
const { getPoolMetrics } = require('./config/db');
const { identityRoutes } = require('./modules/identity');
const { upiRoutes } = require('./modules/upi-switch');
const errorHandler = require('./middlewares/error.middleware');

const app = express();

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
// Admin metrics
// ---------------------------------------------------------------------------
app.get('/admin/metrics', (_req, res) => {
  res.json({ pool: getPoolMetrics() });
});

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
