'use strict';

const { Router } = require('express');
const authModule = require('../../middlewares/auth.middleware');
const {
  listReconciliationExceptions,
  triggerReconciliationAudit,
  resolveReconciliationException,
  getAdminMetrics,
} = require('./ledger.controller');

const authMiddleware = authModule.authenticate || authModule.authMiddleware || authModule;

function fallbackRequireAdmin(req, res, next) {
  const role = req.user?.role || (process.env.NODE_ENV !== 'production' ? req.headers['x-user-role'] : undefined);

  if (role) {
    if (String(role).toUpperCase() !== 'ADMIN') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'ADMIN role is required.' },
      });
    }
    return next();
  }

  // Fallback when Role 2's real JWT + role middleware is not merged yet in dev/test
  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    return next();
  }

  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'ADMIN role is required.' },
  });
}

const requireAdmin =
  typeof authModule.requireRole === 'function'
    ? authModule.requireRole('ADMIN')
    : fallbackRequireAdmin;

const router = Router();

router.get('/admin/reconciliation', authMiddleware, requireAdmin, listReconciliationExceptions);
router.post('/admin/reconcile/run', authMiddleware, requireAdmin, triggerReconciliationAudit);
router.patch('/admin/reconciliation/:id/resolve', authMiddleware, requireAdmin, resolveReconciliationException);
router.get('/admin/metrics', authMiddleware, requireAdmin, getAdminMetrics);

module.exports = router;
