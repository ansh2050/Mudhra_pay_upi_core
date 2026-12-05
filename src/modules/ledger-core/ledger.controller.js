'use strict';

const { query, getPoolMetrics } = require('../../config/db');
const { LedgerError } = require('./ledger.service');
const { runReconciliationAudit } = require('../../workers/reconciliation.worker');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function formatException(row) {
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
 * GET /admin/reconciliation
 * Lists unresolved and historical reconciliation exceptions.
 */
async function listReconciliationExceptions(req, res, next) {
  try {
    const filter = String(req.query.status || 'all').toLowerCase();
    let whereClause = '';
    if (filter === 'unresolved') {
      whereClause = 'WHERE resolved_at IS NULL';
    } else if (filter === 'resolved') {
      whereClause = 'WHERE resolved_at IS NOT NULL';
    } else if (filter !== 'all') {
      throw new LedgerError('INVALID_FILTER', "status query must be 'all', 'unresolved', or 'resolved'.", 400);
    }

    const result = await query(
      `SELECT id, account_id, expected_balance_paise, actual_balance_paise, drift_paise,
              detected_at, resolved_at, resolved_by_user_id
         FROM reconciliation_exceptions
         ${whereClause}
        ORDER BY resolved_at NULLS FIRST, detected_at DESC`
    );

    const exceptions = result.rows.map(formatException);
    const unresolvedCount = exceptions.filter((e) => e.resolvedAt === null).length;

    return res.status(200).json({
      unresolvedCount,
      totalCount: exceptions.length,
      exceptions,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /admin/reconcile/run
 * Triggers an on-demand reconciliation audit across all accounts.
 */
async function triggerReconciliationAudit(_req, res, next) {
  try {
    const report = await runReconciliationAudit();
    return res.status(200).json(report);
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /admin/reconciliation/:id/resolve
 * Marks a reconciliation exception as resolved by the authenticated admin.
 */
async function resolveReconciliationException(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || !UUID_REGEX.test(id)) {
      throw new LedgerError('INVALID_EXCEPTION_ID', 'Exception id must be a valid UUID.', 400);
    }

    const resolverId = req.user?.id || null;
    if (!resolverId || !UUID_REGEX.test(resolverId)) {
      throw new LedgerError('UNAUTHORIZED', 'Authenticated admin user UUID is required.', 401);
    }

    const existing = await query(
      `SELECT id, resolved_at FROM reconciliation_exceptions WHERE id = $1`,
      [id]
    );
    if (existing.rows.length === 0) {
      throw new LedgerError('EXCEPTION_NOT_FOUND', 'Reconciliation exception not found.', 404);
    }
    if (existing.rows[0].resolved_at !== null) {
      throw new LedgerError('EXCEPTION_ALREADY_RESOLVED', 'Reconciliation exception is already resolved.', 409);
    }

    const updated = await query(
      `UPDATE reconciliation_exceptions
          SET resolved_at = CURRENT_TIMESTAMP,
              resolved_by_user_id = $2
        WHERE id = $1 AND resolved_at IS NULL
        RETURNING id, account_id, expected_balance_paise, actual_balance_paise, drift_paise,
                  detected_at, resolved_at, resolved_by_user_id`,
      [id, resolverId]
    );

    if (updated.rows.length === 0) {
      throw new LedgerError('EXCEPTION_ALREADY_RESOLVED', 'Reconciliation exception is already resolved.', 409);
    }

    return res.status(200).json({ exception: formatException(updated.rows[0]) });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /admin/metrics
 * Returns DB pool metrics, total ledger volume, journal status counts, and unresolved drift count.
 */
async function getAdminMetrics(_req, res, next) {
  try {
    const [volumeRes, statusRes, driftRes] = await Promise.all([
      query(
        `SELECT COALESCE(SUM(amount_paise), 0)::BIGINT AS total_volume_paise
           FROM ledger_entries
          WHERE direction = 'CREDIT'`
      ),
      query(
        `SELECT status, COUNT(*)::BIGINT AS count
           FROM journal_transactions
          GROUP BY status`
      ),
      query(
        `SELECT COUNT(*)::BIGINT AS unresolved_drift_count
           FROM reconciliation_exceptions
          WHERE resolved_at IS NULL`
      ),
    ]);

    const journalsByStatus = {
      INITIATED: 0,
      COMPLETED: 0,
      FAILED: 0,
      REVERSED: 0,
    };
    for (const row of statusRes.rows) {
      journalsByStatus[row.status] = Number(row.count);
    }

    return res.status(200).json({
      pool: getPoolMetrics(),
      ledger: {
        totalVolumePaise: BigInt(volumeRes.rows[0].total_volume_paise).toString(),
        journalsByStatus,
        unresolvedDriftCount: Number(driftRes.rows[0].unresolved_drift_count),
      },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listReconciliationExceptions,
  triggerReconciliationAudit,
  resolveReconciliationException,
  getAdminMetrics,
};
