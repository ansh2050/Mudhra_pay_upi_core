'use strict';

const { LedgerError } = require('../modules/ledger-core/ledger.service');
const { UpiSwitchError } = require('../modules/upi-switch/upi.errors');
const { IdentityError } = require('../modules/identity/identity.errors');

// Must be registered LAST in app.js. Responding through res.json lets the idempotency
// wrapper cache deterministic 4xx and release 5xx.
// eslint-disable-next-line no-unused-vars
module.exports = (err, req, res, next) => {
  if (err instanceof LedgerError || err instanceof UpiSwitchError || err instanceof IdentityError) {
    const errorBody = { code: err.code, message: err.message };
    if (err.details !== undefined) {
      errorBody.details = err.details;
    }
    return res.status(err.httpStatus).json({ error: errorBody });
  }
  console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
};
