'use strict';

const { Router } = require('express');
const { authMiddleware, requireRole } = require('../../middlewares/auth.middleware');
const controller = require('./identity.controller');

const router = Router();

// Public Auth Routes
router.post('/auth/register', controller.registerHandler);
router.post('/auth/login', controller.loginHandler);
router.post('/auth/refresh', controller.refreshHandler);
router.post('/auth/logout', controller.logoutHandler);

// Protected Auth Route
router.post('/auth/reset-mpin', authMiddleware, controller.resetMpinHandler);

// Protected Account Lifecycle Routes
router.get('/accounts', authMiddleware, controller.listAccountsHandler);
router.get('/accounts/:id/balance', authMiddleware, controller.getAccountBalanceHandler);
router.post('/accounts/:id/freeze', authMiddleware, controller.freezeAccountHandler);
router.post('/accounts/:id/unfreeze', authMiddleware, controller.unfreezeAccountHandler);
router.get('/directory/resolve', authMiddleware, controller.resolveDirectoryHandler);

// Admin RBAC Routes
router.get('/admin/users', authMiddleware, requireRole('ADMIN'), controller.adminListUsersHandler);
router.post('/admin/accounts/:id/freeze', authMiddleware, requireRole('ADMIN'), controller.adminFreezeAccountHandler);
router.get('/admin/audit-logs', authMiddleware, requireRole('ADMIN'), controller.adminListAuditLogsHandler);

module.exports = router;
