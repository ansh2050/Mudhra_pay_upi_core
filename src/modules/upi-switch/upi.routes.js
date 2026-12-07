'use strict';

const { Router } = require('express');
const authModule = require('../../middlewares/auth.middleware');
const { requireMpin } = require('../../middlewares/mpin.middleware');
const { idempotencyMiddleware } = require('../../middlewares/idempotency.middleware');
const controller = require('./upi.controller');

const authenticate = authModule.authenticate || authModule.authMiddleware || authModule;

function fallbackRequireMerchant(req, res, next) {
  const role = req.user?.role || (process.env.NODE_ENV !== 'production' ? req.headers['x-user-role'] : undefined);

  if (role) {
    if (String(role).toUpperCase() !== 'MERCHANT') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'MERCHANT role is required.' },
      });
    }
    return next();
  }

  // Fallback when Role 2's real JWT + role middleware is not merged yet in dev/test
  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    return next();
  }

  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'MERCHANT role is required.' },
  });
}

const requireMerchant =
  typeof authModule.requireRole === 'function'
    ? authModule.requireRole('MERCHANT')
    : fallbackRequireMerchant;

const router = Router();

// Direct ledger transfer endpoint (preserved for existing E2E contract)
router.post('/ledger/transfer', authenticate, requireMpin, idempotencyMiddleware, controller.transfer);

// VPA Directory & Resolution
router.post('/vpa', authenticate, controller.createVpaHandler);
router.get('/vpa', authenticate, controller.listVpasHandler);
router.get('/vpa/resolve/:handle', authenticate, controller.resolveVpaHandler);
router.patch('/vpa/primary', authenticate, controller.setPrimaryVpaHandler);
router.delete('/vpa/:handle', authenticate, controller.deleteVpaHandler);

// QR Generation & Verification
router.get('/qr/personal', authenticate, controller.getPersonalQrHandler);
router.post('/qr/merchant/dynamic', authenticate, requireMerchant, controller.createMerchantDynamicQrHandler);
router.post('/qr/verify', authenticate, controller.verifyQrHandler);

// Payment Orchestration (idempotent + requireMpin before idempotencyMiddleware)
router.post('/payments/vpa', authenticate, requireMpin, idempotencyMiddleware, controller.payByVpaHandler);
router.post('/payments/phone', authenticate, requireMpin, idempotencyMiddleware, controller.payByPhoneHandler);
router.post('/payments/account', authenticate, requireMpin, idempotencyMiddleware, controller.payByAccountHandler);
router.post('/payments/qr', authenticate, requireMpin, idempotencyMiddleware, controller.payByQrHandler);
router.get('/payments/:journalId/status', authenticate, controller.getPaymentStatusHandler);

// Collect Requests ("Request Money")
router.post('/collect', authenticate, controller.createCollectHandler);
router.get('/collect/incoming', authenticate, controller.listIncomingCollectsHandler);
router.get('/collect/outgoing', authenticate, controller.listOutgoingCollectsHandler);
router.post('/collect/:id/approve', authenticate, requireMpin, idempotencyMiddleware, controller.approveCollectHandler);
router.post('/collect/:id/decline', authenticate, controller.declineCollectHandler);
router.post('/collect/:id/cancel', authenticate, controller.cancelCollectHandler);

// Statements & Merchant Dashboard / Refunds
router.get('/statements/:accountId/monthly', authenticate, controller.getMonthlyStatementHandler);
router.get('/statements/:accountId', authenticate, controller.getCursorStatementHandler);
router.get('/merchant/dashboard', authenticate, requireMerchant, controller.getMerchantDashboardHandler);
router.post('/merchant/refund', authenticate, requireMerchant, idempotencyMiddleware, controller.issueMerchantRefundHandler);

module.exports = router;
