'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { pool, query, closePool } = require('../src/config/db');
const {
  executeJournalTransfer,
  reverseJournalTransaction,
  getAccountBalance,
  LedgerError,
} = require('../src/modules/ledger-core/ledger.service');
const { runReconciliationAudit } = require('../src/workers/reconciliation.worker');

async function createUser() {
  const id = crypto.randomUUID();
  await query('INSERT INTO users (id) VALUES ($1)', [id]);
  return id;
}

async function createAccount({ type = 'USER_SAVINGS', balance = 0n, userId } = {}) {
  const owner = userId || (await createUser());
  const id = crypto.randomUUID();
  await query(
    `INSERT INTO accounts (id, user_id, type, cached_balance_paise, status)
     VALUES ($1, $2, $3, $4, 'ACTIVE')`,
    [id, owner, type, balance.toString()]
  );
  return { id, userId: owner };
}

async function getRawBalance(accountId) {
  const res = await query('SELECT cached_balance_paise FROM accounts WHERE id = $1', [accountId]);
  return BigInt(res.rows[0].cached_balance_paise);
}

async function runStressTest() {
  console.log('\n====================================================================');
  console.log('Mudhra_Pay Role 1 Concurrency, Chaos & Invariant Stress Suite');
  console.log('====================================================================\n');

  try {
    // 1. Seed SYSTEM_SETTLEMENT_VAULT and test accounts
    console.log('1. Seeding SYSTEM_SETTLEMENT_VAULT, Alice (₹100), Bob (₹100), Merchant (₹0)...');
    const adminUser = await createUser();
    const vault = await createAccount({
      type: 'SYSTEM_SETTLEMENT_VAULT',
      balance: 100_000_000_00n,
      userId: adminUser,
    });
    const alice = await createAccount({ type: 'USER_SAVINGS', balance: 0n });
    const bob = await createAccount({ type: 'USER_SAVINGS', balance: 0n });
    const merchant = await createAccount({ type: 'MERCHANT_CURRENT', balance: 0n });

    await executeJournalTransfer({
      debitAccountId: vault.id,
      creditAccountId: alice.id,
      amountPaise: 10_000n, // ₹100.00
      journalType: 'DEPOSIT',
      createdByUserId: adminUser,
      referenceNote: 'Stress test seed: Alice ₹100',
    });

    await executeJournalTransfer({
      debitAccountId: vault.id,
      creditAccountId: bob.id,
      amountPaise: 10_000n, // ₹100.00
      journalType: 'DEPOSIT',
      createdByUserId: adminUser,
      referenceNote: 'Stress test seed: Bob ₹100',
    });

    assert.strictEqual(await getRawBalance(alice.id), 10_000n);
    assert.strictEqual(await getRawBalance(bob.id), 10_000n);
    assert.strictEqual(await getRawBalance(merchant.id), 0n);
    console.log('   OK: Seeded Alice=10000n, Bob=10000n, Merchant=0n.\n');

    // 2. Overdraft Concurrency Attack (Edge Case A4)
    console.log('2. Overdraft Concurrency Attack: 5 concurrent ₹30 transfers from Alice (₹100)...');
    const overdraftAttempts = Array.from({ length: 5 }, (_, i) =>
      executeJournalTransfer({
        debitAccountId: alice.id,
        creditAccountId: merchant.id,
        amountPaise: 3_000n, // ₹30
        journalType: 'QR_MERCHANT_PAY',
        createdByUserId: alice.userId,
        referenceNote: `Overdraft race #${i + 1}`,
      })
    );

    const overdraftResults = await Promise.allSettled(overdraftAttempts);
    const overdraftSucceeded = overdraftResults.filter((r) => r.status === 'fulfilled');
    const overdraftFailed = overdraftResults.filter((r) => r.status === 'rejected');

    assert.strictEqual(
      overdraftSucceeded.length,
      3,
      `Expected exactly 3 succeeded transfers, got ${overdraftSucceeded.length}`
    );
    assert.strictEqual(
      overdraftFailed.length,
      2,
      `Expected exactly 2 failed transfers, got ${overdraftFailed.length}`
    );
    for (const fail of overdraftFailed) {
      assert.strictEqual(
        fail.reason.code,
        'INSUFFICIENT_FUNDS',
        `Expected INSUFFICIENT_FUNDS, got ${fail.reason.code || fail.reason.message}`
      );
    }
    const aliceAfterOverdraft = await getRawBalance(alice.id);
    const merchantAfterOverdraft = await getRawBalance(merchant.id);
    assert.strictEqual(aliceAfterOverdraft, 1_000n, `Expected Alice balance 1000n, got ${aliceAfterOverdraft}`);
    assert.strictEqual(merchantAfterOverdraft, 9_000n, `Expected Merchant balance 9000n, got ${merchantAfterOverdraft}`);
    console.log('   OK: Exactly 3 succeeded, 2 rejected with INSUFFICIENT_FUNDS, Alice=1000n (₹10).\n');

    // 3. Bidirectional Deadlock Test (Edge Case A3)
    console.log('3. Bidirectional Deadlock Test: 20 simultaneous Alice <-> Bob transfers...');
    const initialPairSum = (await getRawBalance(alice.id)) + (await getRawBalance(bob.id));
    const bidirectionalCalls = [];
    for (let i = 0; i < 20; i++) {
      const aliceToBob = i % 2 === 0;
      bidirectionalCalls.push(
        executeJournalTransfer({
          debitAccountId: aliceToBob ? alice.id : bob.id,
          creditAccountId: aliceToBob ? bob.id : alice.id,
          amountPaise: 50n,
          journalType: 'P2P_TRANSFER',
          createdByUserId: aliceToBob ? alice.userId : bob.userId,
          referenceNote: `Bidirectional #${i + 1}`,
        })
      );
    }

    const biResults = await Promise.allSettled(bidirectionalCalls);
    const deadlocks = biResults.filter((r) => r.status === 'rejected' && r.reason?.code === '40P01');
    const biFailures = biResults.filter((r) => r.status === 'rejected');

    assert.strictEqual(deadlocks.length, 0, `Detected ${deadlocks.length} PostgreSQL deadlocks (40P01)!`);
    assert.strictEqual(
      biFailures.length,
      0,
      `Expected all 20 bidirectional transfers to succeed, failures: ${biFailures
        .map((f) => `${f.reason?.code}:${f.reason?.message}`)
        .join('; ')}`
    );

    const finalPairSum = (await getRawBalance(alice.id)) + (await getRawBalance(bob.id));
    assert.strictEqual(
      finalPairSum,
      initialPairSum,
      `Money conservation violated! Expected ${initialPairSum}, got ${finalPairSum}`
    );
    console.log(`   OK: 20/20 simultaneous A<->B transfers succeeded, 0 deadlocks, sum conserved (${finalPairSum}n).\n`);

    // 4. Zero-Sum & Immutability Verification
    console.log('4. Zero-Sum & Ledger Immutability Verification...');
    const sampleJournalId = overdraftSucceeded[0].value.journalId;

    let updateBlocked = false;
    try {
      await pool.query('UPDATE ledger_entries SET amount_paise = 999999 WHERE journal_id = $1', [sampleJournalId]);
    } catch (err) {
      if (err.message.includes('Ledger immutability')) {
        updateBlocked = true;
      } else {
        throw err;
      }
    }
    assert.strictEqual(updateBlocked, true, 'Raw UPDATE on ledger_entries should be blocked by immutability trigger');

    let deleteBlocked = false;
    try {
      await pool.query('DELETE FROM ledger_entries WHERE journal_id = $1', [sampleJournalId]);
    } catch (err) {
      if (err.message.includes('Ledger immutability')) {
        deleteBlocked = true;
      } else {
        throw err;
      }
    }
    assert.strictEqual(deleteBlocked, true, 'Raw DELETE on ledger_entries should be blocked by immutability trigger');

    const zeroSumRes = await query(`
      SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END), 0)::BIGINT AS net_sum
        FROM ledger_entries
    `);
    assert.strictEqual(zeroSumRes.rows[0].net_sum, 0n, `Global ledger zero-sum violated: ${zeroSumRes.rows[0].net_sum}`);
    console.log('   OK: UPDATE & DELETE blocked by triggers; global SUM(Credits) - SUM(Debits) === 0n.\n');

    // 5. Reversal & Reconciliation Drift Detection
    console.log('5. Reversal & Reconciliation 1-Paise Drift Detection...');
    const bobBefore = await getRawBalance(bob.id);
    const merchantBefore = await getRawBalance(merchant.id);

    const paymentToReverse = await executeJournalTransfer({
      debitAccountId: bob.id,
      creditAccountId: merchant.id,
      amountPaise: 500n,
      journalType: 'QR_MERCHANT_PAY',
      createdByUserId: bob.userId,
      referenceNote: 'Payment to be reversed',
    });

    const reversal = await reverseJournalTransaction({
      originalJournalId: paymentToReverse.journalId,
      actorUserId: adminUser,
      reason: 'Merchant refund via stress test',
    });
    assert.strictEqual(reversal.status, 'COMPLETED');
    assert.strictEqual(reversal.type, 'REVERSAL');

    const bobBalObj = await getAccountBalance(bob.id);
    assert.strictEqual(BigInt(bobBalObj.cachedBalancePaise), bobBefore);
    assert.strictEqual(await getRawBalance(merchant.id), merchantBefore);

    let duplicateReversalBlocked = false;
    try {
      await reverseJournalTransaction({
        originalJournalId: paymentToReverse.journalId,
        actorUserId: adminUser,
        reason: 'Duplicate reversal attempt',
      });
    } catch (err) {
      if (err instanceof LedgerError && err.code === 'ALREADY_REVERSED' && err.httpStatus === 409) {
        duplicateReversalBlocked = true;
      } else {
        throw err;
      }
    }
    assert.strictEqual(duplicateReversalBlocked, true, 'Second reversal must reject with ALREADY_REVERSED');

    // Manually tamper Merchant cached_balance_paise by +1 paise
    await query('UPDATE accounts SET cached_balance_paise = cached_balance_paise + 1 WHERE id = $1', [merchant.id]);

    const auditReport = await runReconciliationAudit();
    assert.ok(auditReport.driftCount >= 1, 'Expected reconciliation audit to detect at least 1 drift');

    const exceptionRes = await query(
      `SELECT id, account_id, expected_balance_paise, actual_balance_paise, drift_paise, resolved_at
         FROM reconciliation_exceptions
        WHERE account_id = $1 AND resolved_at IS NULL`,
      [merchant.id]
    );
    assert.strictEqual(exceptionRes.rows.length, 1, 'Expected 1 unresolved reconciliation_exceptions row for Merchant');
    assert.strictEqual(BigInt(exceptionRes.rows[0].drift_paise), 1n, 'Expected drift_paise === 1n');

    // Restore tamper and mark the synthetic test exception resolved so DB stays clean
    await query('UPDATE accounts SET cached_balance_paise = cached_balance_paise - 1 WHERE id = $1', [merchant.id]);
    await query(
      `UPDATE reconciliation_exceptions
          SET resolved_at = CURRENT_TIMESTAMP, resolved_by_user_id = $2
        WHERE id = $1`,
      [exceptionRes.rows[0].id, adminUser]
    );

    console.log('   OK: Reversal restored balances, duplicate reversal blocked (ALREADY_REVERSED), 1-paise drift detected!\n');
    console.log('====================================================================');
    console.log('ALL 5 ROLE 1 CHAOS & STRESS TEST SCENARIOS PASSED');
    console.log('====================================================================\n');
  } finally {
    await closePool();
  }
}

runStressTest().catch((err) => {
  console.error('\nSTRESS TEST FAILED:', err);
  process.exit(1);
});
