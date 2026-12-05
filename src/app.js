'use strict';

const express = require('express');
const { ledgerRoutes } = require('./modules/ledger-core');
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
// Role 1: Core Ledger Admin & Reconciliation Ops
// ---------------------------------------------------------------------------
app.use(ledgerRoutes);

// ---------------------------------------------------------------------------
// Exactly one money-moving endpoint (Role 3: UPI Switch)
// ---------------------------------------------------------------------------
app.use('/api/v1/ledger/transfer', require('./modules/upi-switch/upi.routes'));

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
