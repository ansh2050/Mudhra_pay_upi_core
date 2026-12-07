'use strict';

const { query } = require('../../config/db');
const ledgerService = require('../ledger-core/ledger.service');
const identityService = require('../identity/identity.service');
const { UpiSwitchError } = require('./upi.errors');
const vpaService = require('./vpa.service');
const qrService = require('./qr.service');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertUuid(value, code, fieldName) {
  if (!value || !UUID_REGEX.test(value)) {
    throw new UpiSwitchError(code, `${fieldName} must be a valid UUID.`, 400);
  }
}

function parsePositivePaise(value) {
  const parsed = ledgerService.parseAmountPaise(value);
  if (parsed === null || parsed <= 0n) {
    throw new UpiSwitchError('INVALID_AMOUNT', 'Amount must be a positive integer in paise.', 400);
  }
  return parsed;
}

/**
 * Resolves and verifies sender account ownership BEFORE calling Role 1.
 */
async function resolveSenderAccount(senderUserId, senderAccountId) {
  assertUuid(senderUserId, 'INVALID_USER_ID', 'senderUserId');

  if (senderAccountId) {
    assertUuid(senderAccountId, 'INVALID_ACCOUNT_ID', 'senderAccountId');
    const res = await query(
      `SELECT id, user_id, type, status FROM accounts WHERE id = $1`,
      [senderAccountId]
    );
    if (res.rows.length === 0) {
      throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Sender account not found.', 404);
    }
    const acct = res.rows[0];
    if (acct.user_id !== senderUserId) {
      throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own the sending account.', 403);
    }
    if (acct.status !== 'ACTIVE') {
      throw new UpiSwitchError('ACCOUNT_FROZEN', `Sender account is not active (${acct.status}).`, 403);
    }
    return acct.id;
  }

  const fallbackRes = await query(
    `SELECT id, status
       FROM accounts
      WHERE user_id = $1 AND type = 'USER_SAVINGS'
      ORDER BY created_at ASC
      LIMIT 1`,
    [senderUserId]
  );
  if (fallbackRes.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'No savings account found for user.', 404);
  }
  if (fallbackRes.rows[0].status !== 'ACTIVE') {
    throw new UpiSwitchError(
      'ACCOUNT_FROZEN',
      `Sender account is not active (${fallbackRes.rows[0].status}).`,
      403
    );
  }
  return fallbackRes.rows[0].id;
}

/**
 * Edge Case C6: Always verify MPIN OUTSIDE Role 1's database lock window.
 * Supports both Role 2's current 2-arg stub (userId, mpin) and 3-arg (userId, accountId, mpin).
 */
async function verifySenderMpin(senderUserId, senderAccountId, mpin) {
  const ok =
    identityService.verifyMpin.length >= 3
      ? await identityService.verifyMpin(senderUserId, senderAccountId, mpin)
      : await identityService.verifyMpin(senderUserId, mpin);

  if (!ok) {
    throw new UpiSwitchError('INVALID_MPIN', 'Incorrect MPIN.', 403);
  }
}

async function executeResolvedTransfer({
  senderUserId,
  senderAccountId,
  receiverAccountId,
  amountPaise,
  journalType,
  mpin,
  note = null,
  idempotencyKeyId = null,
}) {
  const resolvedSenderAccountId = await resolveSenderAccount(senderUserId, senderAccountId);

  if (resolvedSenderAccountId.toLowerCase() === receiverAccountId.toLowerCase()) {
    throw new UpiSwitchError(
      'SELF_TRANSFER_NOT_ALLOWED',
      'Sender and receiver accounts cannot be the same.',
      422
    );
  }

  const amount = parsePositivePaise(amountPaise);

  // Verify MPIN BEFORE acquiring Role 1 row locks
  await verifySenderMpin(senderUserId, resolvedSenderAccountId, mpin);

  return ledgerService.executeJournalTransfer({
    debitAccountId: resolvedSenderAccountId,
    creditAccountId: receiverAccountId,
    amountPaise: amount,
    journalType,
    createdByUserId: senderUserId,
    idempotencyKeyId,
    referenceNote: note,
    enforceDailyLimit: true,
  });
}

async function payByVpa({
  senderUserId,
  senderAccountId,
  receiverVpa,
  amountPaise,
  mpin,
  note = null,
  idempotencyKeyId = null,
}) {
  const receiver = await vpaService.resolveVpa(receiverVpa);
  const transfer = await executeResolvedTransfer({
    senderUserId,
    senderAccountId,
    receiverAccountId: receiver.accountId,
    amountPaise,
    journalType: 'P2P_TRANSFER',
    mpin,
    note,
    idempotencyKeyId,
  });

  return {
    ...transfer,
    receiverVpa: receiver.handle,
  };
}

async function payByPhone({
  senderUserId,
  senderAccountId,
  receiverPhone,
  amountPaise,
  mpin,
  note = null,
  idempotencyKeyId = null,
}) {
  const receiver = await vpaService.resolveByPhone(receiverPhone);
  const transfer = await executeResolvedTransfer({
    senderUserId,
    senderAccountId,
    receiverAccountId: receiver.accountId,
    amountPaise,
    journalType: 'P2P_TRANSFER',
    mpin,
    note,
    idempotencyKeyId,
  });

  return {
    ...transfer,
    receiverVpa: receiver.handle,
  };
}

async function payByAccount({
  senderUserId,
  senderAccountId,
  receiverAccountId,
  amountPaise,
  mpin,
  note = null,
  idempotencyKeyId = null,
}) {
  const receiver = await vpaService.resolveByAccountId(receiverAccountId);
  const transfer = await executeResolvedTransfer({
    senderUserId,
    senderAccountId,
    receiverAccountId: receiver.accountId,
    amountPaise,
    journalType: 'P2P_TRANSFER',
    mpin,
    note,
    idempotencyKeyId,
  });

  return {
    ...transfer,
    receiverVpa: receiver.handle,
  };
}

async function payByQr({
  senderUserId,
  senderAccountId,
  upiUri,
  customAmountPaise = null,
  mpin,
  note = null,
  idempotencyKeyId = null,
}) {
  const qr = await qrService.verifyQrPayload({ upiUri });
  const resolvedSenderAccountId = await resolveSenderAccount(senderUserId, senderAccountId);

  if (resolvedSenderAccountId.toLowerCase() === qr.accountId.toLowerCase()) {
    throw new UpiSwitchError(
      'SELF_TRANSFER_NOT_ALLOWED',
      'Sender and receiver accounts cannot be the same.',
      422
    );
  }

  let amount;
  if (qr.mode === 'DYNAMIC') {
    amount = BigInt(qr.amountPaise);
    if (customAmountPaise !== null && customAmountPaise !== undefined) {
      const provided = parsePositivePaise(customAmountPaise);
      if (provided !== amount) {
        throw new UpiSwitchError(
          'QR_AMOUNT_MISMATCH',
          'Custom amount cannot override a signed dynamic QR amount.',
          422
        );
      }
    }
  } else {
    const rawAmount = qr.amountPaise !== null ? qr.amountPaise : customAmountPaise;
    amount = parsePositivePaise(rawAmount);
  }

  const journalType =
    qr.mode === 'DYNAMIC' || qr.accountType === 'MERCHANT_CURRENT'
      ? 'QR_MERCHANT_PAY'
      : 'P2P_TRANSFER';

  // Verify MPIN BEFORE claiming qr_orders or calling Role 1
  await verifySenderMpin(senderUserId, resolvedSenderAccountId, mpin);

  if (qr.mode === 'STATIC') {
    const transfer = await ledgerService.executeJournalTransfer({
      debitAccountId: resolvedSenderAccountId,
      creditAccountId: qr.accountId,
      amountPaise: amount,
      journalType,
      createdByUserId: senderUserId,
      idempotencyKeyId,
      referenceNote: note || qr.note || null,
      enforceDailyLimit: true,
    });
    return {
      ...transfer,
      qrMode: 'STATIC',
      receiverVpa: qr.merchantVpa,
    };
  }

  // DYNAMIC QR: Atomically claim active qr_order row to block double-pay replay (Edge Case F4)
  const claimRes = await query(
    `UPDATE qr_orders
        SET status = 'PAID'
      WHERE order_ref = $1
        AND status = 'ACTIVE'
        AND expires_at > CURRENT_TIMESTAMP
      RETURNING id, order_ref, amount_paise`,
    [qr.orderRef]
  );

  if (claimRes.rows.length === 0) {
    const existingRes = await query(
      `SELECT status, expires_at FROM qr_orders WHERE order_ref = $1`,
      [qr.orderRef]
    );
    if (existingRes.rows.length === 0) {
      throw new UpiSwitchError('QR_ORDER_NOT_FOUND', `Dynamic QR order '${qr.orderRef}' not found.`, 404);
    }
    const existing = existingRes.rows[0];
    if (existing.status === 'PAID') {
      throw new UpiSwitchError('QR_ORDER_ALREADY_PAID', 'This dynamic QR order has already been paid.', 422);
    }
    throw new UpiSwitchError('QR_EXPIRED', 'This dynamic QR order has expired.', 410);
  }

  const claimedOrder = claimRes.rows[0];

  try {
    const transfer = await ledgerService.executeJournalTransfer({
      debitAccountId: resolvedSenderAccountId,
      creditAccountId: qr.accountId,
      amountPaise: amount,
      journalType: 'QR_MERCHANT_PAY',
      createdByUserId: senderUserId,
      idempotencyKeyId,
      referenceNote: note || qr.note || `QR Order ${qr.orderRef}`,
      enforceDailyLimit: true,
    });

    await query(`UPDATE qr_orders SET journal_id = $2 WHERE id = $1`, [claimedOrder.id, transfer.journalId]);

    return {
      ...transfer,
      qrMode: 'DYNAMIC',
      orderRef: qr.orderRef,
      receiverVpa: qr.merchantVpa,
    };
  } catch (err) {
    // Release claim if ledger transfer failed before producing a journal
    await query(
      `UPDATE qr_orders SET status = 'ACTIVE' WHERE id = $1 AND journal_id IS NULL`,
      [claimedOrder.id]
    ).catch((releaseErr) => {
      console.error('[CRITICAL] Failed to release qr_order claim:', releaseErr.message);
    });
    throw err;
  }
}

async function getPaymentStatus(journalId, requestingUserId) {
  assertUuid(journalId, 'INVALID_JOURNAL_ID', 'journalId');
  assertUuid(requestingUserId, 'INVALID_USER_ID', 'requestingUserId');

  let journal;
  if (typeof ledgerService.getJournalById === 'function') {
    journal = await ledgerService.getJournalById(journalId);
  } else {
    const jRes = await query(
      `SELECT id, idempotency_key_id, type, status, reversal_of_id, created_by_user_id, reference_note, created_at, updated_at
         FROM journal_transactions
        WHERE id = $1`,
      [journalId]
    );
    if (jRes.rows.length === 0) {
      throw new UpiSwitchError('JOURNAL_NOT_FOUND', 'Journal transaction not found.', 404);
    }
    const j = jRes.rows[0];
    const eRes = await query(
      `SELECT id, account_id, direction, amount_paise, running_balance_paise, created_at
         FROM ledger_entries
        WHERE journal_id = $1
        ORDER BY direction ASC, created_at ASC`,
      [journalId]
    );
    journal = {
      journalId: j.id,
      idempotencyKeyId: j.idempotency_key_id,
      type: j.type,
      status: j.status,
      reversalOfId: j.reversal_of_id,
      createdByUserId: j.created_by_user_id,
      referenceNote: j.reference_note,
      createdAt: j.created_at,
      updatedAt: j.updated_at,
      entries: eRes.rows.map((e) => ({
        entryId: e.id,
        accountId: e.account_id,
        direction: e.direction,
        amountPaise: e.amount_paise.toString(),
        runningBalancePaise: e.running_balance_paise.toString(),
        createdAt: e.created_at,
      })),
    };
  }

  const accountIds = journal.entries.map((e) => e.accountId);
  const ownerRes = await query(
    `SELECT COUNT(*)::INT AS match_count
       FROM accounts
      WHERE id = ANY($1::uuid[]) AND user_id = $2`,
    [accountIds, requestingUserId]
  );

  if (journal.createdByUserId !== requestingUserId && ownerRes.rows[0].match_count === 0) {
    throw new UpiSwitchError('FORBIDDEN', 'You do not have access to this payment.', 403);
  }

  return journal;
}

module.exports = {
  payByVpa,
  payByPhone,
  payByAccount,
  payByQr,
  getPaymentStatus,
};
