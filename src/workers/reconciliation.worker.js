'use strict';

const { query, withTransaction } = require('../config/db');

const DEFAULT_RECONCILE_INTERVAL_MS = Number(process.env.RECONCILE_INTERVAL_MS) || 60 * 1000;
const DEFAULT_STALE_KEY_INTERVAL_MS = Number(process.env.STALE_IDEMPOTENCY_INTERVAL_MS) || 60 * 1000;
const DEFAULT_CLEANUP_INTERVAL_MS = Number(process.env.IDEMPOTENCY_CLEANUP_INTERVAL_MS) || 15 * 60 * 1000;

let activeTimers = [];

function formatExceptionRow(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    expectedBalancePaise: row.expected_balance_paise.toString(),
    actualBalancePaise: row.actual_balance_paise.toString(),
    driftPaise: row.drift_paise.toString(),
    detectedAt: row.detected_at,
    resolvedAt: row.resolved_at || null,
    resolvedByUserId: row.resolved_by_user_id || null,
  };
}

/**
 * Compares every account's cached_balance_paise against live double-entry sum from ledger_entries.
 * Never mutates ledger_entries or accounts; records new drift alerts in reconciliation_exceptions.
 */
async function runReconciliationAudit() {
  return withTransaction(async (client) => {
    const auditRes = await client.query(`
      SELECT
        a.id AS account_id,
        a.cached_balance_paise AS actual_balance_paise,
        COALESCE(
          SUM(
            CASE
              WHEN le.direction = 'CREDIT' THEN le.amount_paise
              WHEN le.direction = 'DEBIT' THEN -le.amount_paise
              ELSE 0
            END
          ),
          0
        )::BIGINT AS expected_balance_paise
      FROM accounts a
      LEFT JOIN ledger_entries le ON le.account_id = a.id
      GROUP BY a.id, a.cached_balance_paise
      ORDER BY a.id ASC
    `);

    const drifts = [];
    const newExceptions = [];

    for (const row of auditRes.rows) {
      const actual = BigInt(row.actual_balance_paise);
      const expected = BigInt(row.expected_balance_paise);
      const drift = actual - expected;

      if (drift === 0n) continue;

      drifts.push({
        accountId: row.account_id,
        expectedBalancePaise: expected.toString(),
        actualBalancePaise: actual.toString(),
        driftPaise: drift.toString(),
      });

      const existingOpen = await client.query(
        `SELECT id
           FROM reconciliation_exceptions
          WHERE account_id = $1
            AND resolved_at IS NULL
            AND expected_balance_paise = $2::BIGINT
            AND actual_balance_paise = $3::BIGINT
            AND drift_paise = $4::BIGINT
          LIMIT 1`,
        [row.account_id, expected.toString(), actual.toString(), drift.toString()]
      );

      if (existingOpen.rows.length === 0) {
        const inserted = await client.query(
          `INSERT INTO reconciliation_exceptions
             (account_id, expected_balance_paise, actual_balance_paise, drift_paise)
           VALUES ($1, $2::BIGINT, $3::BIGINT, $4::BIGINT)
           RETURNING id, account_id, expected_balance_paise, actual_balance_paise, drift_paise, detected_at, resolved_at, resolved_by_user_id`,
          [row.account_id, expected.toString(), actual.toString(), drift.toString()]
        );
        newExceptions.push(formatExceptionRow(inserted.rows[0]));
      }
    }

    return {
      auditedAccounts: auditRes.rows.length,
      driftCount: drifts.length,
      newExceptionsCount: newExceptions.length,
      drifts,
      newExceptions,
      auditedAt: new Date().toISOString(),
    };
  });
}

/**
 * Marks stale IN_PROGRESS idempotency keys (> 5 minutes old) as timed out (FAILED / 408).
 */
async function recoverStaleIdempotencyKeys() {
  const res = await query(
    `UPDATE idempotency_keys
        SET status = 'FAILED',
            status_code = 408,
            response_payload = '{"error":"REQUEST_TIMED_OUT"}'::jsonb
      WHERE status = 'IN_PROGRESS'
        AND locked_at < NOW() - INTERVAL '5 minutes'
      RETURNING id`
  );

  return {
    recoveredCount: res.rowCount,
    recoveredIds: res.rows.map((r) => r.id),
  };
}

/**
 * Deletes finalized idempotency keys older than 30 days (not referenced by journal_transactions).
 */
async function cleanupExpiredIdempotencyKeys() {
  const res = await query(
    `DELETE FROM idempotency_keys
      WHERE status IN ('COMPLETED', 'FAILED')
        AND created_at < NOW() - INTERVAL '30 days'
        AND expires_at <= NOW()
        AND NOT EXISTS (
          SELECT 1
            FROM journal_transactions jt
           WHERE jt.idempotency_key_id = idempotency_keys.id
        )`
  );

  return {
    deletedCount: res.rowCount,
  };
}

function scheduleWorker(fn, intervalMs, label) {
  const timer = setInterval(async () => {
    try {
      await fn();
    } catch (err) {
      console.error(`[WORKER:${label}] Background run failed:`, err.message);
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

function startBackgroundWorkers(options = {}) {
  if (activeTimers.length > 0) {
    return activeTimers;
  }

  const reconcileIntervalMs = options.reconcileIntervalMs || DEFAULT_RECONCILE_INTERVAL_MS;
  const staleKeyIntervalMs = options.staleKeyIntervalMs || DEFAULT_STALE_KEY_INTERVAL_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs || DEFAULT_CLEANUP_INTERVAL_MS;

  activeTimers = [
    scheduleWorker(runReconciliationAudit, reconcileIntervalMs, 'reconciliation'),
    scheduleWorker(recoverStaleIdempotencyKeys, staleKeyIntervalMs, 'stale-idempotency'),
    scheduleWorker(cleanupExpiredIdempotencyKeys, cleanupIntervalMs, 'cleanup-idempotency'),
  ];

  return activeTimers;
}

function stopBackgroundWorkers() {
  for (const timer of activeTimers) {
    clearInterval(timer);
  }
  activeTimers = [];
}

module.exports = {
  runReconciliationAudit,
  recoverStaleIdempotencyKeys,
  cleanupExpiredIdempotencyKeys,
  startBackgroundWorkers,
  stopBackgroundWorkers,
};
