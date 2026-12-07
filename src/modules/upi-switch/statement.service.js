'use strict';

const { query } = require('../../config/db');
const ledgerService = require('../ledger-core/ledger.service');
const { UpiSwitchError } = require('./upi.errors');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_DIRECTIONS = new Set(['CREDIT', 'DEBIT']);
const VALID_JOURNAL_TYPES = new Set([
  'P2P_TRANSFER',
  'QR_MERCHANT_PAY',
  'COLLECT_TRANSFER',
  'DEPOSIT',
  'WITHDRAWAL',
  'REVERSAL',
]);

function assertUuid(value, code, fieldName) {
  if (!value || !UUID_REGEX.test(value)) {
    throw new UpiSwitchError(code, `${fieldName} must be a valid UUID.`, 400);
  }
}

async function assertAccountOwner(accountId, userId, requiredType = null) {
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');
  assertUuid(userId, 'INVALID_USER_ID', 'userId');

  const res = await query(
    `SELECT id, user_id, type, status, cached_balance_paise FROM accounts WHERE id = $1`,
    [accountId]
  );
  if (res.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Account not found.', 404);
  }
  const acct = res.rows[0];
  if (acct.user_id !== userId) {
    throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own this account.', 403);
  }
  if (requiredType && acct.type !== requiredType) {
    throw new UpiSwitchError(
      'INVALID_MERCHANT_ACCOUNT',
      `Account must be of type ${requiredType}.`,
      403
    );
  }
  return acct;
}

function formatStatementEntry(row) {
  return {
    entryId: row.entry_id,
    journalId: row.journal_id,
    type: row.type,
    status: row.status,
    direction: row.direction,
    amountPaise: BigInt(row.amount_paise).toString(),
    runningBalancePaise: BigInt(row.running_balance_paise).toString(),
    referenceNote: row.reference_note,
    createdAt: row.created_at,
  };
}

/**
 * Keyset/cursor-paginated statement leveraging idx_ledger_entries_account_statement.
 */
async function getCursorPaginatedStatement({
  accountId,
  userId,
  limit = 25,
  cursorCreatedAt = null,
  cursorId = null,
  direction = null,
  type = null,
  searchNote = null,
}) {
  await assertAccountOwner(accountId, userId);

  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
    throw new UpiSwitchError('INVALID_LIMIT', 'limit must be an integer between 1 and 100.', 400);
  }

  if ((cursorCreatedAt && !cursorId) || (!cursorCreatedAt && cursorId)) {
    throw new UpiSwitchError(
      'INVALID_CURSOR',
      'Both cursorCreatedAt and cursorId must be provided together.',
      400
    );
  }

  if (cursorCreatedAt) {
    if (Number.isNaN(Date.parse(cursorCreatedAt))) {
      throw new UpiSwitchError('INVALID_CURSOR', 'cursorCreatedAt must be a valid ISO timestamp.', 400);
    }
    assertUuid(cursorId, 'INVALID_CURSOR', 'cursorId');
  }

  const params = [accountId];
  const conditions = ['le.account_id = $1'];

  if (cursorCreatedAt && cursorId) {
    params.push(cursorCreatedAt, cursorId);
    conditions.push(`(le.created_at, le.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }

  if (direction) {
    const dir = String(direction).toUpperCase();
    if (!VALID_DIRECTIONS.has(dir)) {
      throw new UpiSwitchError('INVALID_DIRECTION', 'direction must be CREDIT or DEBIT.', 400);
    }
    params.push(dir);
    conditions.push(`le.direction = $${params.length}`);
  }

  if (type) {
    const jType = String(type).toUpperCase();
    if (!VALID_JOURNAL_TYPES.has(jType)) {
      throw new UpiSwitchError('INVALID_JOURNAL_TYPE', `Unsupported journal type: ${type}`, 400);
    }
    params.push(jType);
    conditions.push(`jt.type = $${params.length}`);
  }

  if (searchNote && String(searchNote).trim()) {
    params.push(`%${String(searchNote).trim()}%`);
    conditions.push(`jt.reference_note ILIKE $${params.length}`);
  }

  params.push(parsedLimit + 1);

  const sql = `
    SELECT le.id AS entry_id,
           le.journal_id,
           jt.type,
           jt.status,
           le.direction,
           le.amount_paise,
           le.running_balance_paise,
           jt.reference_note,
           le.created_at
      FROM ledger_entries le
      JOIN journal_transactions jt ON jt.id = le.journal_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY le.created_at DESC, le.id DESC
     LIMIT $${params.length}
  `;

  const res = await query(sql, params);
  const hasMore = res.rows.length > parsedLimit;
  const rows = hasMore ? res.rows.slice(0, parsedLimit) : res.rows;
  const entries = rows.map(formatStatementEntry);

  const last = entries[entries.length - 1];
  const nextCursor =
    hasMore && last
      ? { cursorCreatedAt: last.createdAt, cursorId: last.entryId }
      : null;

  return {
    accountId,
    count: entries.length,
    hasMore,
    nextCursor,
    entries,
  };
}

/**
 * Returns monthly statement summary (IST month boundaries) and entries.
 */
async function getMonthlyStatement({ accountId, userId, year, month }) {
  await assertAccountOwner(accountId, userId);

  const yr = Number(year);
  const mo = Number(month);
  if (!Number.isInteger(yr) || yr < 2000 || yr > 2100) {
    throw new UpiSwitchError('INVALID_YEAR', 'year must be an integer between 2000 and 2100.', 400);
  }
  if (!Number.isInteger(mo) || mo < 1 || mo > 12) {
    throw new UpiSwitchError('INVALID_MONTH', 'month must be an integer between 1 and 12.', 400);
  }

  const [summaryRes, entriesRes] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_paise ELSE 0 END), 0)::BIGINT AS total_credits_paise,
         COALESCE(SUM(CASE WHEN le.direction = 'DEBIT'  THEN le.amount_paise ELSE 0 END), 0)::BIGINT AS total_debits_paise
       FROM ledger_entries le
      WHERE le.account_id = $1
        AND le.created_at >= make_timestamptz($2, $3, 1, 0, 0, 0, 'Asia/Kolkata')
        AND le.created_at <  make_timestamptz($2, $3, 1, 0, 0, 0, 'Asia/Kolkata') + INTERVAL '1 month'`,
      [accountId, yr, mo]
    ),
    query(
      `SELECT le.id AS entry_id,
              le.journal_id,
              jt.type,
              jt.status,
              le.direction,
              le.amount_paise,
              le.running_balance_paise,
              jt.reference_note,
              le.created_at
         FROM ledger_entries le
         JOIN journal_transactions jt ON jt.id = le.journal_id
        WHERE le.account_id = $1
          AND le.created_at >= make_timestamptz($2, $3, 1, 0, 0, 0, 'Asia/Kolkata')
          AND le.created_at <  make_timestamptz($2, $3, 1, 0, 0, 0, 'Asia/Kolkata') + INTERVAL '1 month'
        ORDER BY le.created_at DESC, le.id DESC`,
      [accountId, yr, mo]
    ),
  ]);

  const totalCredits = BigInt(summaryRes.rows[0].total_credits_paise);
  const totalDebits = BigInt(summaryRes.rows[0].total_debits_paise);
  const netChange = totalCredits - totalDebits;

  return {
    accountId,
    year: yr,
    month: mo,
    totalCreditsPaise: totalCredits.toString(),
    totalDebitsPaise: totalDebits.toString(),
    netChangePaise: netChange.toString(),
    entryCount: entriesRes.rows.length,
    entries: entriesRes.rows.map(formatStatementEntry),
  };
}

/**
 * Returns merchant sales metrics (today IST, 7d, 30d) and recent received payments.
 */
async function getMerchantDashboard({ merchantAccountId, merchantUserId }) {
  const acct = await assertAccountOwner(merchantAccountId, merchantUserId, 'MERCHANT_CURRENT');

  const [metricsRes, recentRes] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(CASE WHEN le.created_at >= date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' THEN le.amount_paise ELSE 0 END), 0)::BIGINT AS today_sales_paise,
         COUNT(*) FILTER (WHERE le.created_at >= date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::INT AS today_tx_count,
         COALESCE(SUM(CASE WHEN le.created_at >= CURRENT_TIMESTAMP - INTERVAL '7 days' THEN le.amount_paise ELSE 0 END), 0)::BIGINT AS last_7d_sales_paise,
         COALESCE(SUM(CASE WHEN le.created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days' THEN le.amount_paise ELSE 0 END), 0)::BIGINT AS last_30d_sales_paise
       FROM ledger_entries le
       JOIN journal_transactions jt ON jt.id = le.journal_id
      WHERE le.account_id = $1
        AND le.direction = 'CREDIT'
        AND jt.type = 'QR_MERCHANT_PAY'`,
      [merchantAccountId]
    ),
    query(
      `SELECT le.id AS entry_id,
              le.journal_id,
              jt.type,
              jt.status,
              le.direction,
              le.amount_paise,
              le.running_balance_paise,
              jt.reference_note,
              le.created_at
         FROM ledger_entries le
         JOIN journal_transactions jt ON jt.id = le.journal_id
        WHERE le.account_id = $1
          AND le.direction = 'CREDIT'
          AND jt.type IN ('QR_MERCHANT_PAY', 'P2P_TRANSFER', 'COLLECT_TRANSFER')
        ORDER BY le.created_at DESC, le.id DESC
        LIMIT 20`,
      [merchantAccountId]
    ),
  ]);

  const m = metricsRes.rows[0];
  return {
    merchantAccountId,
    currentBalancePaise: BigInt(acct.cached_balance_paise).toString(),
    todaySalesPaise: BigInt(m.today_sales_paise).toString(),
    todayTransactionCount: m.today_tx_count,
    last7DaysSalesPaise: BigInt(m.last_7d_sales_paise).toString(),
    last30DaysSalesPaise: BigInt(m.last_30d_sales_paise).toString(),
    recentPayments: recentRes.rows.map(formatStatementEntry),
  };
}

/**
 * Verifies the merchant received funds in originalJournalId, then delegates
 * refund execution to Role 1's ledgerService.reverseJournalTransaction().
 */
async function issueMerchantRefund({
  merchantUserId,
  merchantAccountId,
  originalJournalId,
  idempotencyKeyId = null,
  reason = null,
}) {
  await assertAccountOwner(merchantAccountId, merchantUserId, 'MERCHANT_CURRENT');
  assertUuid(originalJournalId, 'INVALID_JOURNAL_ID', 'originalJournalId');

  const entriesRes = await query(
    `SELECT le.account_id, le.direction, le.amount_paise
       FROM ledger_entries le
      WHERE le.journal_id = $1`,
    [originalJournalId]
  );

  if (entriesRes.rows.length === 0) {
    throw new UpiSwitchError('ORIGINAL_JOURNAL_NOT_FOUND', 'Original payment journal not found.', 404);
  }

  const origDebit = entriesRes.rows.find((e) => e.direction === 'DEBIT');
  const origCredit = entriesRes.rows.find((e) => e.direction === 'CREDIT');

  if (!origCredit || origCredit.account_id.toLowerCase() !== merchantAccountId.toLowerCase()) {
    throw new UpiSwitchError(
      'NOT_MERCHANT_PAYMENT',
      'This merchant account did not receive funds in the specified journal.',
      403
    );
  }

  if (typeof ledgerService.reverseJournalTransaction === 'function') {
    return ledgerService.reverseJournalTransaction({
      originalJournalId,
      actorUserId: merchantUserId,
      idempotencyKeyId,
      reason,
    });
  }

  return ledgerService.executeJournalTransfer({
    debitAccountId: origCredit.account_id,
    creditAccountId: origDebit.account_id,
    amountPaise: BigInt(origCredit.amount_paise),
    journalType: 'REVERSAL',
    reversalOfId: originalJournalId,
    createdByUserId: merchantUserId,
    idempotencyKeyId,
    referenceNote: reason,
  });
}

module.exports = {
  getCursorPaginatedStatement,
  getMonthlyStatement,
  getMerchantDashboard,
  issueMerchantRefund,
};
