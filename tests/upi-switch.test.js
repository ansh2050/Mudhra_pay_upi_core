'use strict';

const request = require('supertest');
const crypto = require('crypto');
const app = require('../src/app');
const { pool, query } = require('../src/config/db');
const {
  vpaService,
  qrService,
  paymentService,
  collectService,
  statementService,
  collectWorker,
} = require('../src/modules/upi-switch');
const { createUser, createAccount, TEST_MPIN, signAuthToken } = require('./helpers/fixtures');

const DEV_MPIN = TEST_MPIN;
const newKey = () => crypto.randomUUID();

afterAll(async () => {
  collectWorker.stopCollectWorker();
  await pool.end();
});

describe('Role 3 VPA Directory & Resolution (E1-E6)', () => {
  test('createDefaultVpa, collision suffix, secondary VPA, primary swap, and delete guard', async () => {
    const user1 = await createUser();
    const acct1 = await createAccount({ userId: user1, balance: 1000n });
    const user2 = await createUser();
    const acct2 = await createAccount({ userId: user2, balance: 1000n });

    const base = `alice_${crypto.randomUUID().slice(0, 6)}`;
    const primary1 = await vpaService.createDefaultVpa({
      userId: user1,
      accountId: acct1.id,
      baseName: base,
    });
    expect(primary1.handle).toBe(`${base}@mudhra`);
    expect(primary1.isPrimary).toBe(true);

    // Collision appends random 3-digit suffix
    const primary2 = await vpaService.createDefaultVpa({
      userId: user2,
      accountId: acct2.id,
      baseName: base,
    });
    expect(primary2.handle).toMatch(new RegExp(`^${base}\\d{3}@mudhra$`));
    expect(primary2.isPrimary).toBe(true);

    // Add secondary VPA
    const secHandle = `shop_${crypto.randomUUID().slice(0, 6)}@mudhra`;
    const sec = await vpaService.addSecondaryVpa({
      userId: user1,
      accountId: acct1.id,
      handle: secHandle,
    });
    expect(sec.isPrimary).toBe(false);

    // Cannot delete primary while secondary exists
    await expect(
      vpaService.deleteVpa({ userId: user1, handle: primary1.handle })
    ).rejects.toMatchObject({ code: 'CANNOT_DELETE_PRIMARY_VPA', httpStatus: 422 });

    // Swap primary then delete old primary
    const swapped = await vpaService.setPrimaryVpa({ userId: user1, handle: secHandle });
    expect(swapped.isPrimary).toBe(true);

    const deleted = await vpaService.deleteVpa({ userId: user1, handle: primary1.handle });
    expect(deleted.deleted).toBe(true);

    const list = await vpaService.listUserVpas(user1);
    expect(list).toHaveLength(1);
    expect(list[0].handle).toBe(secHandle);
  });

  test('E1/E2/E4/E5/E6: normalization, invalid format, missing VPA, and frozen account checks', async () => {
    const user = await createUser();
    const activeAcct = await createAccount({ userId: user, balance: 500n });
    const frozenAcct = await createAccount({ status: 'FROZEN_MPIN_LOCKED', balance: 500n });

    const handle = `norm.${crypto.randomUUID().slice(0, 6)}@mudhra`;
    await vpaService.addSecondaryVpa({ userId: user, accountId: activeAcct.id, handle });

    // E4 & E6: trim + lowercase normalization
    const resolved = await vpaService.resolveVpa(`  ${handle.toUpperCase()}  `);
    expect(resolved.accountId).toBe(activeAcct.id);
    expect(resolved.handle).toBe(handle);

    // E5: invalid formats
    await expect(vpaService.resolveVpa('bad@upi')).rejects.toMatchObject({
      code: 'INVALID_VPA_FORMAT',
      httpStatus: 400,
    });
    await expect(vpaService.resolveVpa('ab@mudhra')).rejects.toMatchObject({
      code: 'INVALID_VPA_FORMAT',
      httpStatus: 400,
    });

    // E1: nonexistent VPA
    await expect(
      vpaService.resolveVpa(`nonexistent_${crypto.randomUUID().slice(0, 6)}@mudhra`)
    ).rejects.toMatchObject({ code: 'VPA_NOT_FOUND', httpStatus: 404 });

    // E2: frozen account VPA
    const frozenHandle = `frozen_${crypto.randomUUID().slice(0, 6)}@mudhra`;
    await query(
      `INSERT INTO vpa_handles (account_id, user_id, handle, is_primary) VALUES ($1, $2, $3, TRUE)`,
      [frozenAcct.id, frozenAcct.userId, frozenHandle]
    );
    await expect(vpaService.resolveVpa(frozenHandle)).rejects.toMatchObject({
      code: 'ACCOUNT_FROZEN',
      httpStatus: 403,
    });
  });
});

describe('Role 3 Dynamic HMAC QR Engine & Anti-Replay (F1-F7)', () => {
  test('personal static QR, dynamic QR signing, and tampering/expiry rejection (F1-F7)', async () => {
    const merchant = await createAccount({ type: 'MERCHANT_CURRENT', balance: 0n });
    const merchantVpa = await vpaService.createDefaultVpa({
      userId: merchant.userId,
      accountId: merchant.id,
      baseName: `chai_${crypto.randomUUID().slice(0, 6)}`,
    });

    const personal = await qrService.generatePersonalQr({ userId: merchant.userId });
    expect(personal.mode).toBe('STATIC');
    expect(personal.upiUri).toContain(encodeURIComponent(merchantVpa.handle));

    const orderRef = `ORD-${crypto.randomUUID().slice(0, 8)}`;
    const dyn = await qrService.generateMerchantDynamicQr({
      merchantUserId: merchant.userId,
      merchantAccountId: merchant.id,
      amountPaise: 15_000n,
      orderRef,
      note: 'Masala Chai x10',
    });

    const verified = await qrService.verifyQrPayload({ upiUri: dyn.upiUri });
    expect(verified.mode).toBe('DYNAMIC');
    expect(verified.amountPaise).toBe('15000');
    expect(verified.orderRef).toBe(orderRef);

    // F1: tampered amount
    const tamperedAmt = dyn.upiUri.replace('am=15000', 'am=1');
    await expect(qrService.verifyQrPayload({ upiUri: tamperedAmt })).rejects.toMatchObject({
      code: 'INVALID_QR_SIGNATURE',
      httpStatus: 401,
    });

    // F2: tampered payee VPA
    const tamperedPa = dyn.upiUri.replace(
      `pa=${encodeURIComponent(merchantVpa.handle)}`,
      'pa=attacker%40mudhra'
    );
    await expect(qrService.verifyQrPayload({ upiUri: tamperedPa })).rejects.toMatchObject({
      code: 'INVALID_QR_SIGNATURE',
      httpStatus: 401,
    });

    // F3: missing signature
    const uNoSig = new URL(dyn.upiUri);
    uNoSig.searchParams.delete('sig');
    await expect(qrService.verifyQrPayload({ upiUri: uNoSig.toString() })).rejects.toMatchObject({
      code: 'UNSIGNED_QR',
      httpStatus: 400,
    });

    // F6 & F7: truncated / wrong-length signature does not crash timingSafeEqual
    const uShortSig = new URL(dyn.upiUri);
    uShortSig.searchParams.set('sig', 'abcd1234');
    await expect(qrService.verifyQrPayload({ upiUri: uShortSig.toString() })).rejects.toMatchObject({
      code: 'INVALID_QR_SIGNATURE',
      httpStatus: 401,
    });

    // F5: validly signed expired QR -> 410 QR_EXPIRED
    const pastExp = Math.floor(Date.now() / 1000) - 120;
    const secret = process.env.QR_HMAC_SECRET || 'dev_qr_hmac_secret_mudhra_pay';
    const canonical = qrService.buildCanonicalPayload({
      merchantVpa: merchantVpa.handle,
      amountPaise: 1000n,
      orderRef: `EXP-${crypto.randomUUID().slice(0, 6)}`,
      expiresAtUnix: pastExp,
    });
    const expSig = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
    const expiredUri = `mudhra://pay?${canonical}&mode=DYNAMIC&sig=${expSig}`;
    await expect(qrService.verifyQrPayload({ upiUri: expiredUri })).rejects.toMatchObject({
      code: 'QR_EXPIRED',
      httpStatus: 410,
    });
  });

  test('F4: dynamic QR anti-replay blocks concurrent double-pay and releases claim on INSUFFICIENT_FUNDS', async () => {
    const merchant = await createAccount({ type: 'MERCHANT_CURRENT', balance: 0n });
    await vpaService.createDefaultVpa({
      userId: merchant.userId,
      accountId: merchant.id,
      baseName: `store_${crypto.randomUUID().slice(0, 6)}`,
    });

    const poorPayer = await createAccount({ balance: 100n });
    const richPayer1 = await createAccount({ balance: 10_000n });
    const richPayer2 = await createAccount({ balance: 10_000n });

    const dyn = await qrService.generateMerchantDynamicQr({
      merchantUserId: merchant.userId,
      merchantAccountId: merchant.id,
      amountPaise: 2_500n,
      orderRef: `ANTI-${crypto.randomUUID().slice(0, 8)}`,
    });

    // First attempt with insufficient funds fails, releasing claim
    await expect(
      paymentService.payByQr({
        senderUserId: poorPayer.userId,
        senderAccountId: poorPayer.id,
        upiUri: dyn.upiUri,
        mpin: DEV_MPIN,
      })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });

    // Two concurrent funded payers scan the same dynamic QR: exactly 1 succeeds, 1 gets QR_ORDER_ALREADY_PAID
    const results = await Promise.allSettled([
      paymentService.payByQr({
        senderUserId: richPayer1.userId,
        senderAccountId: richPayer1.id,
        upiUri: dyn.upiUri,
        mpin: DEV_MPIN,
      }),
      paymentService.payByQr({
        senderUserId: richPayer2.userId,
        senderAccountId: richPayer2.id,
        upiUri: dyn.upiUri,
        mpin: DEV_MPIN,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.code).toBe('QR_ORDER_ALREADY_PAID');
  });
});

describe('Role 3 Payment Orchestration, Collect State Machine & Statements (HTTP + Service)', () => {
  test('HTTP VPA payment, idempotent replay, self-transfer block, wrong MPIN, and status check', async () => {
    const alice = await createAccount({ balance: 20_000n });
    const bob = await createAccount({ balance: 0n });
    const carol = await createUser();

    const aliceVpa = await vpaService.createDefaultVpa({
      userId: alice.userId,
      accountId: alice.id,
      baseName: `alice_${crypto.randomUUID().slice(0, 6)}`,
    });
    const bobVpa = await vpaService.createDefaultVpa({
      userId: bob.userId,
      accountId: bob.id,
      baseName: `bob_${crypto.randomUUID().slice(0, 6)}`,
    });

    const aliceToken = signAuthToken({ userId: alice.userId, role: 'CUSTOMER' });
    const bobToken = signAuthToken({ userId: bob.userId, role: 'CUSTOMER' });
    const carolToken = signAuthToken({ userId: carol, role: 'CUSTOMER' });

    // Wrong MPIN -> 401 without polluting idempotency_keys; retry with same key & valid MPIN succeeds
    const badMpinKey = newKey();
    const badMpinRes = await request(app)
      .post('/api/v1/payments/vpa')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', badMpinKey)
      .send({
        senderAccountId: alice.id,
        receiverVpa: bobVpa.handle,
        amountPaise: 1000,
        mpin: '999999',
      });
    expect(badMpinRes.status).toBe(401);
    expect(badMpinRes.body.error.code).toBe('INVALID_MPIN');

    const badMpinIdemRows = await query('SELECT * FROM idempotency_keys WHERE key = $1', [badMpinKey]);
    expect(badMpinIdemRows.rows).toHaveLength(0);

    const retryAfterBadMpin = await request(app)
      .post('/api/v1/payments/vpa')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', badMpinKey)
      .send({
        senderAccountId: alice.id,
        receiverVpa: bobVpa.handle,
        amountPaise: 1000,
        mpin: DEV_MPIN,
      });
    expect(retryAfterBadMpin.status).toBe(201);
    expect(retryAfterBadMpin.headers['x-idempotent-replayed']).toBeUndefined();

    // E3: Self-transfer -> 422
    const selfRes = await request(app)
      .post('/api/v1/payments/vpa')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', newKey())
      .send({
        senderAccountId: alice.id,
        receiverVpa: aliceVpa.handle,
        amountPaise: 1000,
        mpin: DEV_MPIN,
      });
    expect(selfRes.status).toBe(422);
    expect(selfRes.body.error.code).toBe('SELF_TRANSFER_NOT_ALLOWED');

    // Valid P2P payment + idempotent replay
    const key = newKey();
    const payRes1 = await request(app)
      .post('/api/v1/payments/vpa')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({
        senderAccountId: alice.id,
        receiverVpa: bobVpa.handle,
        amountPaise: 5000,
        mpin: DEV_MPIN,
        note: 'Dinner split',
      });
    expect(payRes1.status).toBe(201);
    expect(payRes1.body.amountPaise).toBe('5000');

    const payRes2 = await request(app)
      .post('/api/v1/payments/vpa')
      .set('Authorization', `Bearer ${aliceToken}`)
      .set('Idempotency-Key', key)
      .send({
        senderAccountId: alice.id,
        receiverVpa: bobVpa.handle,
        amountPaise: 5000,
        mpin: DEV_MPIN,
        note: 'Dinner split',
      });
    expect(payRes2.status).toBe(201);
    expect(payRes2.headers['x-idempotent-replayed']).toBe('true');
    expect(payRes2.body.journalId).toBe(payRes1.body.journalId);

    // Status check allowed for receiver, blocked for unrelated carol
    const statusOk = await request(app)
      .get(`/api/v1/payments/${payRes1.body.journalId}/status`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(statusOk.status).toBe(200);
    expect(statusOk.body.journalId).toBe(payRes1.body.journalId);

    const statusForbidden = await request(app)
      .get(`/api/v1/payments/${payRes1.body.journalId}/status`)
      .set('Authorization', `Bearer ${carolToken}`);
    expect(statusForbidden.status).toBe(403);
  });

  test('I1-I6: collect lifecycle, concurrent double-approve/cancel races, decline, and expiry worker', async () => {
    const requester = await createAccount({ balance: 0n });
    const payer = await createAccount({ balance: 20_000n });

    const reqVpa = await vpaService.createDefaultVpa({
      userId: requester.userId,
      accountId: requester.id,
      baseName: `req_${crypto.randomUUID().slice(0, 6)}`,
    });
    const payerVpa = await vpaService.createDefaultVpa({
      userId: payer.userId,
      accountId: payer.id,
      baseName: `pay_${crypto.randomUUID().slice(0, 6)}`,
    });

    // I5: self-collect blocked
    await expect(
      collectService.createCollectRequest({
        requesterUserId: requester.userId,
        requesterAccountId: requester.id,
        payerVpa: reqVpa.handle,
        amountPaise: 500n,
      })
    ).rejects.toMatchObject({ code: 'SELF_TRANSFER_NOT_ALLOWED', httpStatus: 422 });

    // I3: concurrent double-approval race -> only 1 wins
    const collect1 = await collectService.createCollectRequest({
      requesterUserId: requester.userId,
      requesterAccountId: requester.id,
      payerVpa: payerVpa.handle,
      amountPaise: 3_000n,
      note: 'Rent share',
    });

    const approveRace = await Promise.allSettled([
      collectService.approveCollectRequest({
        collectId: collect1.id,
        payerUserId: payer.userId,
        mpin: DEV_MPIN,
      }),
      collectService.approveCollectRequest({
        collectId: collect1.id,
        payerUserId: payer.userId,
        mpin: DEV_MPIN,
      }),
    ]);
    expect(approveRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(approveRace.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(approveRace.find((r) => r.status === 'rejected').reason.code).toBe('COLLECT_NOT_PENDING');

    // I2: concurrent cancel vs approve race -> only 1 wins
    const collect2 = await collectService.createCollectRequest({
      requesterUserId: requester.userId,
      requesterAccountId: requester.id,
      payerVpa: payerVpa.handle,
      amountPaise: 1_000n,
    });
    const cancelVsApprove = await Promise.allSettled([
      collectService.cancelCollectRequest({ collectId: collect2.id, requesterUserId: requester.userId }),
      collectService.approveCollectRequest({ collectId: collect2.id, payerUserId: payer.userId, mpin: DEV_MPIN }),
    ]);
    expect(cancelVsApprove.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(cancelVsApprove.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // I6: decline flow
    const collect3 = await collectService.createCollectRequest({
      requesterUserId: requester.userId,
      requesterAccountId: requester.id,
      payerVpa: payerVpa.handle,
      amountPaise: 500n,
    });
    const declined = await collectService.declineCollectRequest({
      collectId: collect3.id,
      payerUserId: payer.userId,
    });
    expect(declined.status).toBe('DECLINED');

    // I1 + collectWorker: overdue collect expires
    const collect4 = await collectService.createCollectRequest({
      requesterUserId: requester.userId,
      requesterAccountId: requester.id,
      payerVpa: payerVpa.handle,
      amountPaise: 500n,
    });
    await query(
      `UPDATE collect_requests SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1`,
      [collect4.id]
    );
    await expect(
      collectService.approveCollectRequest({
        collectId: collect4.id,
        payerUserId: payer.userId,
        mpin: DEV_MPIN,
      })
    ).rejects.toMatchObject({ code: 'COLLECT_EXPIRED', httpStatus: 410 });

    const collect5 = await collectService.createCollectRequest({
      requesterUserId: requester.userId,
      requesterAccountId: requester.id,
      payerVpa: payerVpa.handle,
      amountPaise: 500n,
    });
    await query(
      `UPDATE collect_requests SET expires_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE id = $1`,
      [collect5.id]
    );
    const workerRes = await collectWorker.expireStaleCollectRequests();
    expect(workerRes.expiredIds).toContain(collect5.id);
  });

  test('cursor statements, monthly summary, merchant dashboard, and merchant refund', async () => {
    const customer = await createAccount({ balance: 50_000n });
    const merchant = await createAccount({ type: 'MERCHANT_CURRENT', balance: 0n });

    await vpaService.createDefaultVpa({
      userId: customer.userId,
      accountId: customer.id,
      baseName: `cust_${crypto.randomUUID().slice(0, 6)}`,
    });
    await vpaService.createDefaultVpa({
      userId: merchant.userId,
      accountId: merchant.id,
      baseName: `merch_${crypto.randomUUID().slice(0, 6)}`,
    });

    // Generate 3 merchant QR payments
    const journals = [];
    for (let i = 1; i <= 3; i++) {
      const dyn = await qrService.generateMerchantDynamicQr({
        merchantUserId: merchant.userId,
        merchantAccountId: merchant.id,
        amountPaise: BigInt(i * 1000),
        orderRef: `STMT-${i}-${crypto.randomUUID().slice(0, 6)}`,
        note: `Coffee order #${i}`,
      });
      const paid = await paymentService.payByQr({
        senderUserId: customer.userId,
        senderAccountId: customer.id,
        upiUri: dyn.upiUri,
        mpin: DEV_MPIN,
      });
      journals.push(paid.journalId);
    }

    const customerToken = signAuthToken({ userId: customer.userId, role: 'CUSTOMER' });
    const merchantToken = signAuthToken({ userId: merchant.userId, role: 'MERCHANT' });
    const merchantAsCustomerToken = signAuthToken({ userId: merchant.userId, role: 'CUSTOMER' });

    // Cursor pagination page 1 (limit=2) -> page 2
    const page1 = await request(app)
      .get(`/api/v1/statements/${customer.id}?limit=2`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.entries).toHaveLength(2);
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await request(app)
      .get(
        `/api/v1/statements/${customer.id}?limit=2&cursorCreatedAt=${encodeURIComponent(
          page1.body.nextCursor.cursorCreatedAt
        )}&cursorId=${page1.body.nextCursor.cursorId}`
      )
      .set('Authorization', `Bearer ${customerToken}`);
    expect(page2.status).toBe(200);
    expect(page2.body.entries).toHaveLength(1);
    expect(page2.body.hasMore).toBe(false);

    // Monthly statement in current IST month
    const istNow = new Date(Date.now() + 330 * 60 * 1000);
    const monthly = await statementService.getMonthlyStatement({
      accountId: merchant.id,
      userId: merchant.userId,
      year: istNow.getUTCFullYear(),
      month: istNow.getUTCMonth() + 1,
    });
    expect(monthly.totalCreditsPaise).toBe('6000');
    expect(monthly.totalDebitsPaise).toBe('0');
    expect(monthly.netChangePaise).toBe('6000');

    // Merchant dashboard (RBAC check + metrics)
    const dashForbidden = await request(app)
      .get(`/api/v1/merchant/dashboard?merchantAccountId=${merchant.id}`)
      .set('Authorization', `Bearer ${merchantAsCustomerToken}`);
    expect(dashForbidden.status).toBe(403);

    const dashRes = await request(app)
      .get(`/api/v1/merchant/dashboard?merchantAccountId=${merchant.id}`)
      .set('Authorization', `Bearer ${merchantToken}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.todaySalesPaise).toBe('6000');
    expect(dashRes.body.todayTransactionCount).toBe(3);

    // Merchant refund via HTTP + idempotency
    const refundRes = await request(app)
      .post('/api/v1/merchant/refund')
      .set('Authorization', `Bearer ${merchantToken}`)
      .set('Idempotency-Key', newKey())
      .send({
        merchantAccountId: merchant.id,
        originalJournalId: journals[0],
        reason: 'Customer cancelled item',
      });
    expect(refundRes.status).toBe(201);
    expect(refundRes.body.type).toBe('REVERSAL');
    expect(refundRes.body.amountPaise).toBe('1000');
  });

  test('requireMpin runs before idempotencyMiddleware on /payments/phone, /payments/account, /payments/qr, and /collect/:id/approve', async () => {
    const sender1 = await createAccount({ balance: 30_000n });
    const sender2 = await createAccount({ balance: 30_000n });
    const receiver = await createAccount({ balance: 0n });
    const sender1Token = signAuthToken({ userId: sender1.userId, role: 'CUSTOMER' });
    const sender2Token = signAuthToken({ userId: sender2.userId, role: 'CUSTOMER' });

    await vpaService.createDefaultVpa({
      userId: sender1.userId,
      accountId: sender1.id,
      baseName: `mpin_s1_${crypto.randomUUID().slice(0, 6)}`,
    });
    await vpaService.createDefaultVpa({
      userId: sender2.userId,
      accountId: sender2.id,
      baseName: `mpin_s2_${crypto.randomUUID().slice(0, 6)}`,
    });
    await vpaService.createDefaultVpa({
      userId: receiver.userId,
      accountId: receiver.id,
      baseName: `mpin_r_${crypto.randomUUID().slice(0, 6)}`,
    });

    // 1. /payments/phone: invalid MPIN -> 401 and no idempotency_keys row
    const phoneKey = newKey();
    const badPhoneRes = await request(app)
      .post('/api/v1/payments/phone')
      .set('Authorization', `Bearer ${sender1Token}`)
      .set('Idempotency-Key', phoneKey)
      .send({
        senderAccountId: sender1.id,
        receiverPhone: '9876543210',
        amountPaise: 500,
        mpin: '999999',
      });
    expect(badPhoneRes.status).toBe(401);
    expect(badPhoneRes.body.error.code).toBe('INVALID_MPIN');
    expect((await query('SELECT 1 FROM idempotency_keys WHERE key = $1', [phoneKey])).rows).toHaveLength(0);

    // 2. /payments/account: invalid MPIN -> 401 without caching, then same key + valid MPIN -> 201
    const acctKey = newKey();
    const badAcctRes = await request(app)
      .post('/api/v1/payments/account')
      .set('Authorization', `Bearer ${sender1Token}`)
      .set('Idempotency-Key', acctKey)
      .send({
        senderAccountId: sender1.id,
        receiverAccountId: receiver.id,
        amountPaise: 500,
        mpin: '999999',
      });
    expect(badAcctRes.status).toBe(401);
    expect(badAcctRes.body.error.code).toBe('INVALID_MPIN');
    expect((await query('SELECT 1 FROM idempotency_keys WHERE key = $1', [acctKey])).rows).toHaveLength(0);

    const okAcctRes = await request(app)
      .post('/api/v1/payments/account')
      .set('Authorization', `Bearer ${sender1Token}`)
      .set('Idempotency-Key', acctKey)
      .send({
        senderAccountId: sender1.id,
        receiverAccountId: receiver.id,
        amountPaise: 500,
        mpin: DEV_MPIN,
      });
    expect(okAcctRes.status).toBe(201);

    // 3. /payments/qr: invalid MPIN -> 401 without caching, then same key + valid MPIN -> 201
    const qr = await qrService.generatePersonalQr({ userId: receiver.userId });
    const qrKey = newKey();
    const badQrRes = await request(app)
      .post('/api/v1/payments/qr')
      .set('Authorization', `Bearer ${sender2Token}`)
      .set('Idempotency-Key', qrKey)
      .send({
        senderAccountId: sender2.id,
        upiUri: qr.upiUri,
        customAmountPaise: 500,
        mpin: '999999',
      });
    expect(badQrRes.status).toBe(401);
    expect(badQrRes.body.error.code).toBe('INVALID_MPIN');
    expect((await query('SELECT 1 FROM idempotency_keys WHERE key = $1', [qrKey])).rows).toHaveLength(0);

    const okQrRes = await request(app)
      .post('/api/v1/payments/qr')
      .set('Authorization', `Bearer ${sender2Token}`)
      .set('Idempotency-Key', qrKey)
      .send({
        senderAccountId: sender2.id,
        upiUri: qr.upiUri,
        customAmountPaise: 500,
        mpin: DEV_MPIN,
      });
    expect(okQrRes.status).toBe(201);

    // 4. /collect/:id/approve: invalid MPIN -> 401 without caching, then same key + valid MPIN -> 200
    const sender2Vpa = (await vpaService.listUserVpas(sender2.userId))[0];
    const collect = await collectService.createCollectRequest({
      requesterUserId: receiver.userId,
      requesterAccountId: receiver.id,
      payerVpa: sender2Vpa.handle,
      amountPaise: 500n,
    });
    const collectKey = newKey();
    const badCollectRes = await request(app)
      .post(`/api/v1/collect/${collect.id}/approve`)
      .set('Authorization', `Bearer ${sender2Token}`)
      .set('Idempotency-Key', collectKey)
      .send({ mpin: '999999' });
    expect(badCollectRes.status).toBe(401);
    expect(badCollectRes.body.error.code).toBe('INVALID_MPIN');
    expect((await query('SELECT 1 FROM idempotency_keys WHERE key = $1', [collectKey])).rows).toHaveLength(0);

    const okCollectRes = await request(app)
      .post(`/api/v1/collect/${collect.id}/approve`)
      .set('Authorization', `Bearer ${sender2Token}`)
      .set('Idempotency-Key', collectKey)
      .send({ mpin: DEV_MPIN });
    expect(okCollectRes.status).toBe(200);
    expect(okCollectRes.body.collectRequest.status).toBe('APPROVED');
  });
});
