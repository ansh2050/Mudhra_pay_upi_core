'use strict';

const { Router } = require('express');
const { authMiddleware, requireRole } = require('../../middlewares/auth.middleware');
const controller = require('./ledger.controller');

const router = Router();

router.post('/admin/reconcile/run', authMiddleware, requireRole('ADMIN'), controller.runReconciliation);
router.get('/admin/reconcile/exceptions', authMiddleware, requireRole('ADMIN'), controller.listReconciliationExceptions);

module.exports = router;
