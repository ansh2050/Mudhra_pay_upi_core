'use strict';

const identityService = require('./identity.service');

function extractIp(req) {
  return req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || null;
}

// ============================================================================
// AUTH CONTROLLERS
// ============================================================================
async function registerHandler(req, res, next) {
  try {
    const { fullName, phone, email, password, mpin, role } = req.body || {};
    const result = await identityService.registerUser({
      fullName,
      phone,
      email: email ?? null,
      password,
      mpin,
      role: role || 'CUSTOMER',
      ipAddress: extractIp(req),
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

async function loginHandler(req, res, next) {
  try {
    const { phone, password } = req.body || {};
    const result = await identityService.loginUser({
      phone,
      password,
      ipAddress: extractIp(req),
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function refreshHandler(req, res, next) {
  try {
    const { refreshToken } = req.body || {};
    const tokens = await identityService.refreshAccessToken({
      refreshToken,
      ipAddress: extractIp(req),
    });
    return res.status(200).json({ tokens });
  } catch (err) {
    return next(err);
  }
}

async function logoutHandler(req, res, next) {
  try {
    const { refreshToken } = req.body || {};
    const result = await identityService.logoutUser({
      refreshToken,
      userId: req.user?.id || null,
      ipAddress: extractIp(req),
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function resetMpinHandler(req, res, next) {
  try {
    const { currentPassword, newMpin } = req.body || {};
    const result = await identityService.resetMpin({
      userId: req.user.id,
      currentPassword,
      newMpin,
      ipAddress: extractIp(req),
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

// ============================================================================
// ACCOUNT LIFECYCLE CONTROLLERS
// ============================================================================
async function listAccountsHandler(req, res, next) {
  try {
    const accounts = await identityService.listUserAccounts(req.user.id);
    return res.status(200).json({ accounts });
  } catch (err) {
    return next(err);
  }
}

async function getAccountBalanceHandler(req, res, next) {
  try {
    const account = await identityService.getAccountDetails(req.params.id, req.user.id, req.user.role);
    return res.status(200).json({
      accountId: account.id,
      type: account.type,
      status: account.status,
      cachedBalancePaise: account.cachedBalancePaise,
      primaryVpa: account.primaryVpa,
    });
  } catch (err) {
    return next(err);
  }
}

async function freezeAccountHandler(req, res, next) {
  try {
    const { mpin, reason } = req.body || {};
    const account = await identityService.freezeAccount({
      accountId: req.params.id,
      actorUserId: req.user.id,
      actorRole: req.user.role,
      mpin,
      freeze: true,
      reason: reason ?? null,
      ipAddress: extractIp(req),
    });
    return res.status(200).json({ account });
  } catch (err) {
    return next(err);
  }
}

async function unfreezeAccountHandler(req, res, next) {
  try {
    const { mpin, reason } = req.body || {};
    const account = await identityService.freezeAccount({
      accountId: req.params.id,
      actorUserId: req.user.id,
      actorRole: req.user.role,
      mpin,
      freeze: false,
      reason: reason ?? null,
      ipAddress: extractIp(req),
    });
    return res.status(200).json({ account });
  } catch (err) {
    return next(err);
  }
}

// ============================================================================
// ADMIN CONTROLLERS
// ============================================================================
async function adminListUsersHandler(req, res, next) {
  try {
    const { search, page, limit } = req.query || {};
    const result = await identityService.adminListUsers({ search, page, limit });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function adminFreezeAccountHandler(req, res, next) {
  try {
    const { freeze = true, reason } = req.body || {};
    const account = await identityService.freezeAccount({
      accountId: req.params.id,
      actorUserId: req.user.id,
      actorRole: req.user.role,
      freeze: Boolean(freeze),
      reason: reason ?? null,
      ipAddress: extractIp(req),
    });
    return res.status(200).json({ account });
  } catch (err) {
    return next(err);
  }
}

async function adminListAuditLogsHandler(req, res, next) {
  try {
    const { actorUserId, targetAccountId, action, page, limit } = req.query || {};
    const result = await identityService.adminListAuditLogs({
      actorUserId: actorUserId || null,
      targetAccountId: targetAccountId || null,
      action: action || null,
      page,
      limit,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function resolveDirectoryHandler(req, res, next) {
  try {
    const { handle, phone } = req.query || {};
    const recipient = await identityService.resolveDirectoryRecipient({ handle, phone });
    return res.status(200).json(recipient);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  registerHandler,
  loginHandler,
  refreshHandler,
  logoutHandler,
  resetMpinHandler,
  listAccountsHandler,
  getAccountBalanceHandler,
  freezeAccountHandler,
  unfreezeAccountHandler,
  adminListUsersHandler,
  adminFreezeAccountHandler,
  adminListAuditLogsHandler,
  resolveDirectoryHandler,
};
