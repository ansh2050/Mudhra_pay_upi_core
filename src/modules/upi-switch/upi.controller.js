'use strict';

const { executeJournalTransfer, LedgerError } = require('../ledger-core/ledger.service');
const vpaService = require('./vpa.service');
const qrService = require('./qr.service');
const paymentService = require('./payment.service');
const collectService = require('./collect.service');
const statementService = require('./statement.service');

const ALLOWED_CLIENT_JOURNAL_TYPES = new Set(['P2P_TRANSFER', 'QR_MERCHANT_PAY']);

// ---------------------------------------------------------------------------
// Legacy / Direct Ledger Transfer endpoint (POST /api/v1/ledger/transfer)
// ---------------------------------------------------------------------------
async function transfer(req, res, next) {
  try {
    const {
      debitAccountId,
      creditAccountId,
      amountPaise,
      journalType,
      referenceNote,
    } = req.body || {};

    if (!ALLOWED_CLIENT_JOURNAL_TYPES.has(journalType)) {
      throw new LedgerError(
        'INVALID_JOURNAL_TYPE',
        `Client transfers only allow: ${Array.from(ALLOWED_CLIENT_JOURNAL_TYPES).join(', ')}`,
        400
      );
    }

    const result = await executeJournalTransfer({
      debitAccountId,
      creditAccountId,
      amountPaise,
      journalType,
      createdByUserId: req.user.id,
      idempotencyKeyId: req.idempotencyKeyId || null,
      referenceNote: referenceNote || null,
    });

    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// VPA Directory Handlers
// ---------------------------------------------------------------------------
async function createVpaHandler(req, res, next) {
  try {
    const { accountId, handle, baseName } = req.body || {};
    const vpa = handle
      ? await vpaService.addSecondaryVpa({ userId: req.user.id, accountId, handle })
      : await vpaService.createDefaultVpa({ userId: req.user.id, accountId, baseName });

    return res.status(201).json(vpa);
  } catch (err) {
    return next(err);
  }
}

async function listVpasHandler(req, res, next) {
  try {
    const vpas = await vpaService.listUserVpas(req.user.id);
    return res.status(200).json({ vpas });
  } catch (err) {
    return next(err);
  }
}

async function setPrimaryVpaHandler(req, res, next) {
  try {
    const { handle } = req.body || {};
    const updated = await vpaService.setPrimaryVpa({ userId: req.user.id, handle });
    return res.status(200).json(updated);
  } catch (err) {
    return next(err);
  }
}

async function deleteVpaHandler(req, res, next) {
  try {
    const result = await vpaService.deleteVpa({ userId: req.user.id, handle: req.params.handle });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function resolveVpaHandler(req, res, next) {
  try {
    const resolved = await vpaService.resolveVpa(req.params.handle);
    return res.status(200).json(resolved);
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// QR Handlers
// ---------------------------------------------------------------------------
async function getPersonalQrHandler(req, res, next) {
  try {
    const qr = await qrService.generatePersonalQr({ userId: req.user.id });
    return res.status(200).json(qr);
  } catch (err) {
    return next(err);
  }
}

async function createMerchantDynamicQrHandler(req, res, next) {
  try {
    const { merchantAccountId, amountPaise, orderRef, note, expiresInMinutes } = req.body || {};
    const qr = await qrService.generateMerchantDynamicQr({
      merchantUserId: req.user.id,
      merchantAccountId,
      amountPaise,
      orderRef,
      note: note ?? null,
      expiresInMinutes: expiresInMinutes ?? 15,
    });
    return res.status(201).json(qr);
  } catch (err) {
    return next(err);
  }
}

async function verifyQrHandler(req, res, next) {
  try {
    const { upiUri } = req.body || {};
    const verified = await qrService.verifyQrPayload({ upiUri });
    return res.status(200).json(verified);
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Payment Orchestration Handlers
// ---------------------------------------------------------------------------
async function payByVpaHandler(req, res, next) {
  try {
    const { senderAccountId, receiverVpa, amountPaise, mpin, note } = req.body || {};
    const result = await paymentService.payByVpa({
      senderUserId: req.user.id,
      senderAccountId,
      receiverVpa,
      amountPaise,
      mpin,
      note: note ?? null,
      idempotencyKeyId: req.idempotencyKeyId || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

async function payByPhoneHandler(req, res, next) {
  try {
    const { senderAccountId, receiverPhone, amountPaise, mpin, note } = req.body || {};
    const result = await paymentService.payByPhone({
      senderUserId: req.user.id,
      senderAccountId,
      receiverPhone,
      amountPaise,
      mpin,
      note: note ?? null,
      idempotencyKeyId: req.idempotencyKeyId || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

async function payByAccountHandler(req, res, next) {
  try {
    const { senderAccountId, receiverAccountId, amountPaise, mpin, note } = req.body || {};
    const result = await paymentService.payByAccount({
      senderUserId: req.user.id,
      senderAccountId,
      receiverAccountId,
      amountPaise,
      mpin,
      note: note ?? null,
      idempotencyKeyId: req.idempotencyKeyId || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

async function payByQrHandler(req, res, next) {
  try {
    const { senderAccountId, upiUri, customAmountPaise, mpin, note } = req.body || {};
    const result = await paymentService.payByQr({
      senderUserId: req.user.id,
      senderAccountId,
      upiUri,
      customAmountPaise: customAmountPaise ?? null,
      mpin,
      note: note ?? null,
      idempotencyKeyId: req.idempotencyKeyId || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

async function getPaymentStatusHandler(req, res, next) {
  try {
    const status = await paymentService.getPaymentStatus(req.params.journalId, req.user.id);
    return res.status(200).json(status);
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Collect Request ("Request Money") Handlers
// ---------------------------------------------------------------------------
async function createCollectHandler(req, res, next) {
  try {
    const { requesterAccountId, payerVpa, amountPaise, note } = req.body || {};
    const collect = await collectService.createCollectRequest({
      requesterUserId: req.user.id,
      requesterAccountId,
      payerVpa,
      amountPaise,
      note: note ?? null,
    });
    return res.status(201).json(collect);
  } catch (err) {
    return next(err);
  }
}

async function listIncomingCollectsHandler(req, res, next) {
  try {
    const collects = await collectService.listIncomingCollects(req.user.id);
    return res.status(200).json({ collectRequests: collects });
  } catch (err) {
    return next(err);
  }
}

async function listOutgoingCollectsHandler(req, res, next) {
  try {
    const collects = await collectService.listOutgoingCollects(req.user.id);
    return res.status(200).json({ collectRequests: collects });
  } catch (err) {
    return next(err);
  }
}

async function approveCollectHandler(req, res, next) {
  try {
    const { mpin } = req.body || {};
    const result = await collectService.approveCollectRequest({
      collectId: req.params.id,
      payerUserId: req.user.id,
      mpin,
      idempotencyKeyId: req.idempotencyKeyId || null,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function declineCollectHandler(req, res, next) {
  try {
    const result = await collectService.declineCollectRequest({
      collectId: req.params.id,
      payerUserId: req.user.id,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function cancelCollectHandler(req, res, next) {
  try {
    const result = await collectService.cancelCollectRequest({
      collectId: req.params.id,
      requesterUserId: req.user.id,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Statements & Merchant Dashboard / Refund Handlers
// ---------------------------------------------------------------------------
async function getCursorStatementHandler(req, res, next) {
  try {
    const { limit, cursorCreatedAt, cursorId, direction, type, searchNote } = req.query || {};
    const statement = await statementService.getCursorPaginatedStatement({
      accountId: req.params.accountId,
      userId: req.user.id,
      limit: limit !== undefined ? Number(limit) : 25,
      cursorCreatedAt: cursorCreatedAt || null,
      cursorId: cursorId || null,
      direction: direction || null,
      type: type || null,
      searchNote: searchNote || null,
    });
    return res.status(200).json(statement);
  } catch (err) {
    return next(err);
  }
}

async function getMonthlyStatementHandler(req, res, next) {
  try {
    const now = new Date();
    const year = req.query.year !== undefined ? Number(req.query.year) : now.getUTCFullYear();
    const month = req.query.month !== undefined ? Number(req.query.month) : now.getUTCMonth() + 1;
    const statement = await statementService.getMonthlyStatement({
      accountId: req.params.accountId,
      userId: req.user.id,
      year,
      month,
    });
    return res.status(200).json(statement);
  } catch (err) {
    return next(err);
  }
}

async function getMerchantDashboardHandler(req, res, next) {
  try {
    const merchantAccountId = req.query.merchantAccountId || req.query.accountId;
    const dashboard = await statementService.getMerchantDashboard({
      merchantAccountId,
      merchantUserId: req.user.id,
    });
    return res.status(200).json(dashboard);
  } catch (err) {
    return next(err);
  }
}

async function issueMerchantRefundHandler(req, res, next) {
  try {
    const { merchantAccountId, originalJournalId, reason } = req.body || {};
    const refund = await statementService.issueMerchantRefund({
      merchantUserId: req.user.id,
      merchantAccountId,
      originalJournalId,
      idempotencyKeyId: req.idempotencyKeyId || null,
      reason: reason ?? null,
    });
    return res.status(201).json(refund);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  transfer,
  createVpaHandler,
  listVpasHandler,
  setPrimaryVpaHandler,
  deleteVpaHandler,
  resolveVpaHandler,
  getPersonalQrHandler,
  createMerchantDynamicQrHandler,
  verifyQrHandler,
  payByVpaHandler,
  payByPhoneHandler,
  payByAccountHandler,
  payByQrHandler,
  getPaymentStatusHandler,
  createCollectHandler,
  listIncomingCollectsHandler,
  listOutgoingCollectsHandler,
  approveCollectHandler,
  declineCollectHandler,
  cancelCollectHandler,
  getCursorStatementHandler,
  getMonthlyStatementHandler,
  getMerchantDashboardHandler,
  issueMerchantRefundHandler,
};
