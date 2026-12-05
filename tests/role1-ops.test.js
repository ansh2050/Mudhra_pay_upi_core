'use strict';

const request = require('supertest');
const crypto = require('crypto');
const app = require('../src/app');
const { pool, query } = require('../src/config/db');
const {
  ledgerService,
  LedgerError,
  reconciliationWorker,
} = require('../src/modules/ledger-core');
const { createUser, createAccount, createIdempotencyKeyRow } = require('./helpers/fixtures');

afterAll(async () => {
  reconciliationWorker.stopBackgroundWorkers();
  await pool.end();
});

describe('Role 1 ledger helpers and reversal API', () => {
  test('reverseJournalTransaction reverses COMPLETED transfer and blocks duplicate/FAILED reversals', async () => {
    const admin = await createUser();
    const sender = await createAccount({ balance: 5000n });
    const receiver = await createAccount({ type: 'MERCHANT_CURRENT', balance: 0n });

    const transfer = await ledgerService.executeJournalTransfer({
      debitAccountId: sender.id,
      creditAccountId: receiver.id,
      amountPaise: 2500n,
      journalType: 'QR_MERCHANT_PAY',
      createdByUserId: sender.userId,
      referenceNote: 'Order #101',
    });

    const revKeyId = await createIdempotencyKeyRow(admin);
    const reversal = await ledgerService.reverseJournalTransaction({
      originalJournalId: transfer.journalId,
      actorUserId: admin,
      idempotencyKeyId: revKeyId,
      reason: 'Customer refund',
    });

    expect(reversal.status).toBe('COMPLETED');
    expect(reversal.type).toBe('REVERSAL');
    expect(reversal.reversalOfId).toBe(transfer.journalId);

    // Idempotent retry with same idempotencyKeyId returns same reversal
    const retry = await ledgerService.reverseJournalTransaction({
      originalJournalId: transfer.journalId,
      actorUserId: admin,
      idempotencyKeyId: revKeyId,
      reason: 'Customer refund',
    });
    expect(retry.journalId).toBe(reversal.journalId);

    // Second reversal without same key throws ALREADY_REVERSED
    await expect(
      ledgerService.reverseJournalTransaction({
        originalJournalId: transfer.journalId,
        actorUserId: admin,
        reason: 'Second refund',
      })
    ).rejects.toMatchObject({ code: 'ALREADY_REVERSED', httpStatus: 409 });

    // FAILED journal throws CANNOT_REVERSE_FAILED
    const failedJournalId = crypto.randomUUID();
    await query(
      `INSERT INTO journal_transactions (id, type, status, created_by_user_id)
       VALUES ($1, 'P2P_TRANSFER', 'FAILED', $2)`,
      [failedJournalId, sender.userId]
    );
    await expect(
      ledgerService.reverseJournalTransaction({
        originalJournalId: failedJournalId,
        actorUserId: admin,
      })
    ).rejects.toMatchObject({ code: 'CANNOT_REVERSE_FAILED', httpStatus: 422 });
  });

  test('getAccountBalance and getJournalById return expected serialized data', async () => {
    const sender = await createAccount({ balance: 1500n });
    const receiver = await createAccount({ balance: 0n });

    const transfer = await ledgerService.executeJournalTransfer({
      debitAccountId: sender.id,
      creditAccountId: receiver.id,
      amountPaise: 500n,
      journalType: 'P2P_TRANSFER',
      createdByUserId: sender.userId,
    });

    const bal = await ledgerService.getAccountBalance(sender.id);
    expect(bal.balancePaise).toBe('1000');
    expect(bal.cachedBalancePaise).toBe('1000');

    const journal = await ledgerService.getJournalById(transfer.journalId);
    expect(journal.journalId).toBe(transfer.journalId);
    expect(journal.entries).toHaveLength(2);
    expect(journal.entries.map((e) => e.direction).sort()).toEqual(['CREDIT', 'DEBIT']);
  });
});

describe('Role 1 reconciliation & stale-lock workers + Admin Ops endpoints', () => {
  test('stale idempotency recovery and 30-day expired key cleanup work cleanly', async () => {
    const userId = await createUser();
    const staleKey = `stale-${crypto.randomUUID()}`;
    const expiredKey = `expired-${crypto.randomUUID()}`;

    await query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash, status, locked_at)
       VALUES ($1, $2, $3, 'IN_PROGRESS', NOW() - INTERVAL '10 minutes')`,
      [userId, staleKey, 'b'.repeat(64)]
    );

    await query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash, status, status_code, created_at, expires_at)
       VALUES ($1, $2, $3, 'COMPLETED', 201, NOW() - INTERVAL '31 days', NOW() - INTERVAL '1 day')`,
      [userId, expiredKey, 'c'.repeat(64)]
    );

    const recovered = await reconciliationWorker.recoverStaleIdempotencyKeys();
    expect(recovered.recoveredCount).toBeGreaterThanOrEqual(1);

    const staleRow = await query(
      `SELECT status, status_code, response_payload FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
      [userId, staleKey]
    );
    expect(staleRow.rows[0].status).toBe('FAILED');
    expect(staleRow.rows[0].status_code).toBe(408);
    expect(staleRow.rows[0].response_payload).toEqual({ error: 'REQUEST_TIMED_OUT' });

    const cleaned = await reconciliationWorker.cleanupExpiredIdempotencyKeys();
    expect(cleaned.deletedCount).toBeGreaterThanOrEqual(1);

    const expiredRow = await query(
      `SELECT id FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
      [userId, expiredKey]
    );
    expect(expiredRow.rows).toHaveLength(0);
  });

  test('Admin routes: run reconciliation, list, resolve exception, and fetch metrics', async () => {
    const adminId = await createUser();
    const acct = await createAccount({ balance: 0n });

    // Tamper cached balance by 1 paisa without ledger entry
    await query(`UPDATE accounts SET cached_balance_paise = 1 WHERE id = $1`, [acct.id]);

    // Non-admin role is rejected
    const forbidden = await request(app)
      .get('/admin/reconciliation')
      .set('x-user-id', adminId)
      .set('x-user-role', 'USER');
    expect(forbidden.status).toBe(403);

    // Run audit via POST /admin/reconcile/run
    const runRes = await request(app)
      .post('/admin/reconcile/run')
      .set('x-user-id', adminId)
      .set('x-user-role', 'ADMIN');
    expect(runRes.status).toBe(200);
    expect(runRes.body.driftCount).toBeGreaterThanOrEqual(1);

    // Re-running audit does NOT insert duplicate unresolved alerts for same drift
    const runRes2 = await request(app)
      .post('/admin/reconcile/run')
      .set('x-user-id', adminId)
      .set('x-user-role', 'ADMIN');
    expect(runRes2.status).toBe(200);
    expect(runRes2.body.newExceptions.filter((e) => e.accountId === acct.id)).toHaveLength(0);

    // List exceptions via GET /admin/reconciliation
    const listRes = await request(app)
      .get('/admin/reconciliation?status=unresolved')
      .set('x-user-id', adminId)
      .set('x-user-role', 'ADMIN');
    expect(listRes.status).toBe(200);
    const acctEx = listRes.body.exceptions.find((e) => e.accountId === acct.id);
    expect(acctEx).toBeDefined();
    expect(acctEx.driftPaise).toBe('1');

    // Resolve via PATCH /admin/reconciliation/:id/resolve
    const resolveRes = await request(app)
      .patch(`/admin/reconciliation/${acctEx.id}/resolve`)
      .set('x-user-id', adminId)
      .set('x-user-role', 'ADMIN');
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.exception.resolvedByUserId).toBe(adminId);

    // Restore account balance
    await query(`UPDATE accounts SET cached_balance_paise = 0 WHERE id = $1`, [acct.id]);

    // Fetch metrics via GET /admin/metrics
    const metricsRes = await request(app)
      .get('/admin/metrics')
      .set('x-user-id', adminId)
      .set('x-user-role', 'ADMIN');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.pool).toHaveProperty('totalConnections');
    expect(metricsRes.body.ledger).toHaveProperty('totalVolumePaise');
    expect(metricsRes.body.ledger).toHaveProperty('journalsByStatus');
    expect(metricsRes.body.ledger).toHaveProperty('unresolvedDriftCount');
  });
});
