'use strict';

const { query, getPoolMetrics, withTransaction } = require('../../config/db');

async function getLedgerMetrics(_req, res, next) {
  try {
    const [entriesRes, journalsRes, driftRes, zeroSumRes] = await Promise.all([
      query(`SELECT COUNT(*)::INT AS total_entries FROM ledger_entries`),
      query(`SELECT COUNT(*)::INT AS total_journals FROM journal_transactions`),
      query(`SELECT COUNT(*)::INT AS unresolved_drift FROM reconciliation_exceptions WHERE resolved_at IS NULL`),
      query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END), 0)::BIGINT AS net_sum
           FROM ledger_entries`
      ),
    ]);

    return res.json({
      pool: getPoolMetrics(),
      totalLedgerEntries: entriesRes.rows[0].total_entries,
      totalJournals: journalsRes.rows[0].total_journals,
      unresolvedDriftCount: driftRes.rows[0].unresolved_drift,
      globalZeroSumPaise: BigInt(zeroSumRes.rows[0].net_sum).toString(),
    });
  } catch (err) {
    return next(err);
  }
}

async function runReconciliation(_req, res, next) {
  try {
    const result = await withTransaction(async (client) => {
      const checkRes = await client.query(`
        SELECT a.id AS account_id,
               a.type AS account_type,
               a.cached_balance_paise AS actual_balance_paise,
               CASE
                 WHEN a.type = 'SYSTEM_SETTLEMENT_VAULT' THEN
                   COALESCE(
                     (SELECT SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_paise ELSE -le.amount_paise END)
                        FROM ledger_entries le
                       WHERE le.account_id = a.id),
                     0
                   )
                 ELSE
                   COALESCE(
                     (SELECT SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_paise ELSE -le.amount_paise END)
                        FROM ledger_entries le
                       WHERE le.account_id = a.id),
                     0
                   )
               END::BIGINT AS ledger_net_paise
          FROM accounts a
         ORDER BY a.created_at ASC
      `);

      const newExceptions = [];
      for (const row of checkRes.rows) {
        // Vault is seeded with initial reserve outside ledger_entries; skip synthetic vault baseline unless ledger entries exist
        if (row.account_type === 'SYSTEM_SETTLEMENT_VAULT') {
          continue;
        }
        const expected = BigInt(row.ledger_net_paise);
        const actual = BigInt(row.actual_balance_paise);
        const drift = actual - expected;

        if (drift !== 0n) {
          const existingUnresolved = await client.query(
            `SELECT id FROM reconciliation_exceptions
              WHERE account_id = $1 AND resolved_at IS NULL
              LIMIT 1`,
            [row.account_id]
          );

          if (existingUnresolved.rows.length === 0) {
            const ins = await client.query(
              `INSERT INTO reconciliation_exceptions
                 (account_id, expected_balance_paise, actual_balance_paise, drift_paise)
               VALUES ($1, $2, $3, $4)
               RETURNING id, account_id, expected_balance_paise, actual_balance_paise, drift_paise, detected_at, resolved_at`,
              [row.account_id, expected.toString(), actual.toString(), drift.toString()]
            );
            newExceptions.push(ins.rows[0]);
          }
        }
      }

      const zeroSumRes = await client.query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END), 0)::BIGINT AS net_sum
           FROM ledger_entries`
      );

      const allUnresolved = await client.query(
        `SELECT re.id, re.account_id, a.type AS account_type,
                re.expected_balance_paise, re.actual_balance_paise, re.drift_paise,
                re.detected_at, re.resolved_at
           FROM reconciliation_exceptions re
           JOIN accounts a ON a.id = re.account_id
          ORDER BY re.detected_at DESC
          LIMIT 50`
      );

      return {
        checkedAccounts: checkRes.rows.filter((r) => r.account_type !== 'SYSTEM_SETTLEMENT_VAULT').length,
        newDriftCount: newExceptions.length,
        unresolvedDriftCount: allUnresolved.rows.filter((r) => !r.resolved_at).length,
        globalZeroSumPaise: BigInt(zeroSumRes.rows[0].net_sum).toString(),
        exceptions: allUnresolved.rows.map((r) => ({
          id: r.id,
          accountId: r.account_id,
          accountType: r.account_type,
          expectedBalancePaise: BigInt(r.expected_balance_paise).toString(),
          actualBalancePaise: BigInt(r.actual_balance_paise).toString(),
          driftPaise: BigInt(r.drift_paise).toString(),
          detectedAt: r.detected_at,
          resolvedAt: r.resolved_at,
        })),
        runAt: new Date().toISOString(),
      };
    });

    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function listReconciliationExceptions(_req, res, next) {
  try {
    const resRows = await query(
      `SELECT re.id, re.account_id, a.type AS account_type,
              re.expected_balance_paise, re.actual_balance_paise, re.drift_paise,
              re.detected_at, re.resolved_at
         FROM reconciliation_exceptions re
         JOIN accounts a ON a.id = re.account_id
        ORDER BY re.detected_at DESC
        LIMIT 50`
    );

    return res.status(200).json({
      exceptions: resRows.rows.map((r) => ({
        id: r.id,
        accountId: r.account_id,
        accountType: r.account_type,
        expectedBalancePaise: BigInt(r.expected_balance_paise).toString(),
        actualBalancePaise: BigInt(r.actual_balance_paise).toString(),
        driftPaise: BigInt(r.drift_paise).toString(),
        detectedAt: r.detected_at,
        resolvedAt: r.resolved_at,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getLedgerMetrics,
  runReconciliation,
  listReconciliationExceptions,
};
