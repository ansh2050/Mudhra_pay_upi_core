'use strict';

const { query, withTransaction } = require('../../config/db');
const ledgerService = require('../ledger-core/ledger.service');
const identityService = require('../identity/identity.service');
const { UpiSwitchError } = require('./upi.errors');
const vpaService = require('./vpa.service');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NOTE_LENGTH = 500;

function assertUuid(value, code, fieldName) {
  if (!value || !UUID_REGEX.test(value)) {
    throw new UpiSwitchError(code, `${fieldName} must be a valid UUID.`, 400);
  }
}

function formatCollectRow(row) {
  return {
    id: row.id,
    requesterUserId: row.requester_user_id,
    requesterAccountId: row.requester_account_id,
    requesterVpa: row.requester_vpa,
    payerUserId: row.payer_user_id,
    payerAccountId: row.payer_account_id,
    payerVpa: row.payer_vpa,
    amountPaise: BigInt(row.amount_paise).toString(),
    note: row.note,
    status: row.status,
    journalId: row.journal_id || null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function verifyPayerMpin(payerUserId, payerAccountId, mpin) {
  const ok =
    identityService.verifyMpin.length >= 3
      ? await identityService.verifyMpin(payerUserId, payerAccountId, mpin)
      : await identityService.verifyMpin(payerUserId, mpin);

  if (!ok) {
    throw new UpiSwitchError('INVALID_MPIN', 'Incorrect MPIN.', 403);
  }
}

/**
 * Creates a PENDING collect request ("Request Money") expiring in 15 minutes.
 */
async function createCollectRequest({
  requesterUserId,
  requesterAccountId,
  payerVpa,
  amountPaise,
  note = null,
}) {
  assertUuid(requesterUserId, 'INVALID_USER_ID', 'requesterUserId');

  const amount = ledgerService.parseAmountPaise(amountPaise);
  if (amount === null || amount <= 0n) {
    throw new UpiSwitchError('INVALID_AMOUNT', 'Amount must be a positive integer in paise.', 400);
  }

  if (note !== null && (typeof note !== 'string' || note.length > MAX_NOTE_LENGTH)) {
    throw new UpiSwitchError('INVALID_NOTE', `note must be a string up to ${MAX_NOTE_LENGTH} characters.`, 400);
  }

  // Resolve requester's account & primary VPA
  let reqAcctQuery;
  if (requesterAccountId) {
    assertUuid(requesterAccountId, 'INVALID_ACCOUNT_ID', 'requesterAccountId');
    reqAcctQuery = await query(
      `SELECT a.id AS account_id, a.user_id, a.status, vh.handle
         FROM accounts a
         LEFT JOIN vpa_handles vh ON vh.account_id = a.id
        WHERE a.id = $1
        ORDER BY vh.is_primary DESC NULLS LAST, vh.created_at ASC NULLS LAST
        LIMIT 1`,
      [requesterAccountId]
    );
  } else {
    reqAcctQuery = await query(
      `SELECT a.id AS account_id, a.user_id, a.status, vh.handle
         FROM accounts a
         JOIN vpa_handles vh ON vh.account_id = a.id
        WHERE a.user_id = $1
        ORDER BY vh.is_primary DESC, a.created_at ASC
        LIMIT 1`,
      [requesterUserId]
    );
  }

  if (reqAcctQuery.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Requester account not found.', 404);
  }
  const reqAcct = reqAcctQuery.rows[0];
  if (reqAcct.user_id !== requesterUserId) {
    throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own the requester account.', 403);
  }
  if (reqAcct.status !== 'ACTIVE') {
    throw new UpiSwitchError('ACCOUNT_FROZEN', `Requester account is not active (${reqAcct.status}).`, 403);
  }
  if (!reqAcct.handle) {
    throw new UpiSwitchError('VPA_NOT_FOUND', 'Requester account must have a registered VPA.', 404);
  }

  const payer = await vpaService.resolveVpa(payerVpa);

  // Edge Case I5: block self-collect
  if (
    reqAcct.account_id.toLowerCase() === payer.accountId.toLowerCase() ||
    requesterUserId.toLowerCase() === payer.userId.toLowerCase()
  ) {
    throw new UpiSwitchError(
      'SELF_TRANSFER_NOT_ALLOWED',
      'Cannot send a collect request to your own VPA or account.',
      422
    );
  }

  const inserted = await query(
    `INSERT INTO collect_requests
       (requester_user_id, requester_account_id, requester_vpa,
        payer_user_id, payer_account_id, payer_vpa,
        amount_paise, note, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', CURRENT_TIMESTAMP + INTERVAL '15 minutes')
     RETURNING *`,
    [
      requesterUserId,
      reqAcct.account_id,
      reqAcct.handle,
      payer.userId,
      payer.accountId,
      payer.handle,
      amount.toString(),
      note,
    ]
  );

  return formatCollectRow(inserted.rows[0]);
}

async function listIncomingCollects(userId) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  const res = await query(
    `SELECT * FROM collect_requests
      WHERE payer_user_id = $1
      ORDER BY created_at DESC`,
    [userId]
  );
  return res.rows.map(formatCollectRow);
}

async function listOutgoingCollects(userId) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  const res = await query(
    `SELECT * FROM collect_requests
      WHERE requester_user_id = $1
      ORDER BY created_at DESC`,
    [userId]
  );
  return res.rows.map(formatCollectRow);
}

/**
 * Approves a PENDING collect request, verifies MPIN outside ledger lock,
 * prevents double-approval / cancel-vs-approve races via FOR NO KEY UPDATE,
 * and delegates money movement to Role 1's executeJournalTransfer(COLLECT_TRANSFER).
 */
async function approveCollectRequest({ collectId, payerUserId, mpin, idempotencyKeyId = null }) {
  assertUuid(collectId, 'INVALID_COLLECT_ID', 'collectId');
  assertUuid(payerUserId, 'INVALID_USER_ID', 'payerUserId');

  // Pre-read so MPIN verification runs OUTSIDE any DB row lock (Edge Case C6)
  const preRes = await query(`SELECT * FROM collect_requests WHERE id = $1`, [collectId]);
  if (preRes.rows.length === 0) {
    throw new UpiSwitchError('COLLECT_NOT_FOUND', 'Collect request not found.', 404);
  }
  const pre = preRes.rows[0];
  if (pre.payer_user_id !== payerUserId) {
    throw new UpiSwitchError('FORBIDDEN', 'Only the designated payer can approve this collect request.', 403);
  }
  if (pre.status !== 'PENDING') {
    throw new UpiSwitchError(
      'COLLECT_NOT_PENDING',
      `Collect request cannot be approved because its status is ${pre.status}.`,
      409
    );
  }
  if (new Date(pre.expires_at) <= new Date()) {
    await query(
      `UPDATE collect_requests SET status = 'EXPIRED' WHERE id = $1 AND status = 'PENDING'`,
      [collectId]
    );
    throw new UpiSwitchError('COLLECT_EXPIRED', 'Collect request has expired.', 410);
  }

  await verifyPayerMpin(payerUserId, pre.payer_account_id, mpin);

  // Atomically claim PENDING -> APPROVED under FOR NO KEY UPDATE to prevent double-approval & cancel races
  const claimed = await withTransaction(async (client) => {
    const lockRes = await client.query(
      `SELECT * FROM collect_requests WHERE id = $1 FOR NO KEY UPDATE`,
      [collectId]
    );
    if (lockRes.rows.length === 0) {
      throw new UpiSwitchError('COLLECT_NOT_FOUND', 'Collect request not found.', 404);
    }
    const row = lockRes.rows[0];
    if (row.payer_user_id !== payerUserId) {
      throw new UpiSwitchError('FORBIDDEN', 'Only the designated payer can approve this collect request.', 403);
    }
    if (row.status !== 'PENDING') {
      throw new UpiSwitchError(
        'COLLECT_NOT_PENDING',
        `Collect request cannot be approved because its status is ${row.status}.`,
        409
      );
    }
    if (new Date(row.expires_at) <= new Date()) {
      await client.query(`UPDATE collect_requests SET status = 'EXPIRED' WHERE id = $1`, [collectId]);
      throw new UpiSwitchError('COLLECT_EXPIRED', 'Collect request has expired.', 410);
    }

    const updated = await client.query(
      `UPDATE collect_requests
          SET status = 'APPROVED'
        WHERE id = $1
        RETURNING *`,
      [collectId]
    );
    return updated.rows[0];
  });

  try {
    const transfer = await ledgerService.executeJournalTransfer({
      debitAccountId: claimed.payer_account_id,
      creditAccountId: claimed.requester_account_id,
      amountPaise: BigInt(claimed.amount_paise),
      journalType: 'COLLECT_TRANSFER',
      createdByUserId: payerUserId,
      idempotencyKeyId,
      referenceNote: claimed.note || `Collect from ${claimed.requester_vpa}`,
      enforceDailyLimit: true,
    });

    const finalized = await query(
      `UPDATE collect_requests
          SET journal_id = $2
        WHERE id = $1
        RETURNING *`,
      [collectId, transfer.journalId]
    );

    return {
      collectRequest: formatCollectRow(finalized.rows[0]),
      transfer,
    };
  } catch (err) {
    // Roll back claim to PENDING if ledger transfer did not succeed
    await query(
      `UPDATE collect_requests
          SET status = 'PENDING'
        WHERE id = $1 AND status = 'APPROVED' AND journal_id IS NULL`,
      [collectId]
    ).catch((releaseErr) => {
      console.error('[CRITICAL] Failed to revert collect_requests claim:', releaseErr.message);
    });
    throw err;
  }
}

async function declineCollectRequest({ collectId, payerUserId }) {
  assertUuid(collectId, 'INVALID_COLLECT_ID', 'collectId');
  assertUuid(payerUserId, 'INVALID_USER_ID', 'payerUserId');

  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM collect_requests WHERE id = $1 FOR NO KEY UPDATE`,
      [collectId]
    );
    if (res.rows.length === 0) {
      throw new UpiSwitchError('COLLECT_NOT_FOUND', 'Collect request not found.', 404);
    }
    const row = res.rows[0];
    if (row.payer_user_id !== payerUserId) {
      throw new UpiSwitchError('FORBIDDEN', 'Only the payer can decline this collect request.', 403);
    }
    if (row.status !== 'PENDING') {
      throw new UpiSwitchError(
        'COLLECT_NOT_PENDING',
        `Collect request cannot be declined because its status is ${row.status}.`,
        409
      );
    }

    const updated = await client.query(
      `UPDATE collect_requests SET status = 'DECLINED' WHERE id = $1 RETURNING *`,
      [collectId]
    );
    return formatCollectRow(updated.rows[0]);
  });
}

async function cancelCollectRequest({ collectId, requesterUserId }) {
  assertUuid(collectId, 'INVALID_COLLECT_ID', 'collectId');
  assertUuid(requesterUserId, 'INVALID_USER_ID', 'requesterUserId');

  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM collect_requests WHERE id = $1 FOR NO KEY UPDATE`,
      [collectId]
    );
    if (res.rows.length === 0) {
      throw new UpiSwitchError('COLLECT_NOT_FOUND', 'Collect request not found.', 404);
    }
    const row = res.rows[0];
    if (row.requester_user_id !== requesterUserId) {
      throw new UpiSwitchError('FORBIDDEN', 'Only the requester can cancel this collect request.', 403);
    }
    if (row.status !== 'PENDING') {
      throw new UpiSwitchError(
        'COLLECT_NOT_PENDING',
        `Collect request cannot be cancelled because its status is ${row.status}.`,
        409
      );
    }

    const updated = await client.query(
      `UPDATE collect_requests SET status = 'CANCELLED' WHERE id = $1 RETURNING *`,
      [collectId]
    );
    return formatCollectRow(updated.rows[0]);
  });
}

module.exports = {
  createCollectRequest,
  listIncomingCollects,
  listOutgoingCollects,
  approveCollectRequest,
  declineCollectRequest,
  cancelCollectRequest,
};
