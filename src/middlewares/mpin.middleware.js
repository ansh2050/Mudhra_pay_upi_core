'use strict';

const identityService = require('../modules/identity/identity.service');

// Runs BEFORE the idempotency middleware so a wrong or locked MPIN is never cached under a key.
exports.requireMpin = async (req, res, next) => {
  try {
    const accountId = req.body?.senderAccountId || req.body?.debitAccountId || null;
    const ok = await identityService.verifyMpin(req.user?.id, accountId, req.body?.mpin);
    if (!ok) {
      return res.status(401).json({ error: { code: 'INVALID_MPIN', message: 'Incorrect MPIN.' } });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
