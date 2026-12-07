'use strict';

require('dotenv').config();
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const { query, closePool } = require('../src/config/db');
const { identityService } = require('../src/modules/identity');

function randomIndianPhone() {
  const firstDigit = ['6', '7', '8', '9'][crypto.randomInt(0, 4)];
  const rest = String(crypto.randomInt(100000000, 999999999));
  return `${firstDigit}${rest}`;
}

async function startTestServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function api(baseUrl, method, path, { token, headers = {}, body } = {}) {
  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json };
}

async function assertZeroSum(label) {
  const res = await query(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END), 0)::BIGINT AS net_sum
       FROM ledger_entries`
  );
  assert.strictEqual(
    res.rows[0].net_sum,
    0n,
    `Zero-sum ledger violated at [${label}]: net_sum=${res.rows[0].net_sum}`
  );
}

async function runRole2Verification() {
  console.log('\n🔐 Role 2 (Identity, MPIN Vault, Refresh Rotation & RBAC) Verification Suite\n');
  const { server, baseUrl } = await startTestServer();

  try {
    const custPhone = randomIndianPhone();
    const merchPhone = randomIndianPhone();
    const adminPhone = randomIndianPhone();
    const cust2Phone = randomIndianPhone();

    // =========================================================================
    // 1. REGISTRATION + ₹10,000 DOUBLE-ENTRY BALANCE + DEFAULT VPA
    // =========================================================================
    console.log('▶ 1. User Registration, Default VPA & ₹10,000 Double-Entry Initial Balance');

    // Invalid input checks
    const badMpinReg = await api(baseUrl, 'POST', '/api/v1/auth/register', {
      body: {
        fullName: 'Bad Mpin',
        phone: randomIndianPhone(),
        password: 'Password123!',
        mpin: '1234', // 4 digits must fail
      },
    });
    assert.strictEqual(badMpinReg.status, 400);
    assert.strictEqual(badMpinReg.body.error.code, 'INVALID_MPIN_FORMAT');

    const regCust = await api(baseUrl, 'POST', '/api/v1/auth/register', {
      body: {
        fullName: 'Ananya Sharma',
        phone: custPhone,
        email: `ananya.${crypto.randomUUID().slice(0, 6)}@mudhra.test`,
        password: 'StrongPassword@123',
        mpin: '654321',
        role: 'CUSTOMER',
      },
    });
    assert.strictEqual(regCust.status, 201, `Expected 201, got ${regCust.status}: ${JSON.stringify(regCust.body)}`);
    assert.strictEqual(regCust.body.account.cachedBalancePaise, '1000000');
    assert.strictEqual(regCust.body.account.type, 'USER_SAVINGS');
    assert.ok(regCust.body.vpa.handle.endsWith('@mudhra'));
    assert.strictEqual(regCust.body.vpa.isPrimary, true);
    assert.ok(regCust.body.tokens.accessToken);
    assert.ok(regCust.body.tokens.refreshToken);
    assert.ok(regCust.body.initialDepositJournalId);

    // Verify double-entry deposit ledger entries exist
    const depEntries = await query(
      `SELECT direction, amount_paise FROM ledger_entries WHERE journal_id = $1`,
      [regCust.body.initialDepositJournalId]
    );
    assert.strictEqual(depEntries.rows.length, 2);
    await assertZeroSum('After Customer Registration');

    const regCust2 = await api(baseUrl, 'POST', '/api/v1/auth/register', {
      body: {
        fullName: 'Vikram Rao',
        phone: cust2Phone,
        password: 'StrongPassword@123',
        mpin: '112233',
        role: 'CUSTOMER',
      },
    });
    assert.strictEqual(regCust2.status, 201);

    const regMerch = await api(baseUrl, 'POST', '/api/v1/auth/register', {
      body: {
        fullName: 'Chai Point',
        phone: merchPhone,
        password: 'StrongPassword@123',
        mpin: '223344',
        role: 'MERCHANT',
      },
    });
    assert.strictEqual(regMerch.status, 201);
    assert.strictEqual(regMerch.body.account.type, 'MERCHANT_CURRENT');

    const regAdmin = await api(baseUrl, 'POST', '/api/v1/auth/register', {
      body: {
        fullName: 'Mudhra Admin',
        phone: adminPhone,
        password: 'StrongPassword@123',
        mpin: '998877',
        role: 'ADMIN',
      },
    });
    assert.strictEqual(regAdmin.status, 201);
    console.log('  ✅ Registration created users, ₹10,000 double-entry deposits, and default VPAs');

    const customer = regCust.body;
    const customer2 = regCust2.body;
    const admin = regAdmin.body;

    // =========================================================================
    // 2. LOGIN & ACCOUNT LIFECYCLE (BALANCE + FREEZE/UNFREEZE)
    // =========================================================================
    console.log('▶ 2. Login, Balance Inquiry & Account Freeze/Unfreeze');

    const badLogin = await api(baseUrl, 'POST', '/api/v1/auth/login', {
      body: { phone: custPhone, password: 'WrongPassword!' },
    });
    assert.strictEqual(badLogin.status, 401);
    assert.strictEqual(badLogin.body.error.code, 'INVALID_CREDENTIALS');

    const loginRes = await api(baseUrl, 'POST', '/api/v1/auth/login', {
      body: { phone: custPhone, password: 'StrongPassword@123' },
    });
    assert.strictEqual(loginRes.status, 200);
    let custAccess = loginRes.body.tokens.accessToken;
    let custRefresh = loginRes.body.tokens.refreshToken;

    const balRes = await api(baseUrl, 'GET', `/api/v1/accounts/${customer.account.id}/balance`, {
      token: custAccess,
    });
    assert.strictEqual(balRes.status, 200);
    assert.strictEqual(balRes.body.cachedBalancePaise, '1000000');

    // Customer cannot freeze someone else's account (Edge Case C7)
    const freezeOther = await api(baseUrl, 'POST', `/api/v1/accounts/${customer2.account.id}/freeze`, {
      token: custAccess,
      body: { mpin: '654321' },
    });
    assert.strictEqual(freezeOther.status, 403);
    assert.strictEqual(freezeOther.body.error.code, 'NOT_ACCOUNT_OWNER');

    // Customer freezes & unfreezes own account with valid MPIN
    const freezeOwn = await api(baseUrl, 'POST', `/api/v1/accounts/${customer.account.id}/freeze`, {
      token: custAccess,
      body: { mpin: '654321', reason: 'Lost phone' },
    });
    assert.strictEqual(freezeOwn.status, 200);
    assert.strictEqual(freezeOwn.body.account.status, 'SUSPENDED');

    const unfreezeOwn = await api(baseUrl, 'POST', `/api/v1/accounts/${customer.account.id}/unfreeze`, {
      token: custAccess,
      body: { mpin: '654321', reason: 'Found phone' },
    });
    assert.strictEqual(unfreezeOwn.status, 200);
    assert.strictEqual(unfreezeOwn.body.account.status, 'ACTIVE');
    console.log('  ✅ Login, ownership check, and self-freeze/unfreeze verified');

    // =========================================================================
    // 3. 3-STRIKE MPIN LOCKOUT (Edge Cases C1-C5) + PAYMENT BLOCK
    // =========================================================================
    console.log('▶ 3. 3-Strike MPIN Lockout (C1-C5) & Idempotency Pre-Check');

    // 2 wrong attempts via payment endpoint -> 401 INVALID_MPIN, no idempotency key saved
    for (let attempt = 1; attempt <= 2; attempt++) {
      const idemKey = crypto.randomUUID();
      const badPay = await api(baseUrl, 'POST', '/api/v1/payments/vpa', {
        token: custAccess,
        headers: { 'Idempotency-Key': idemKey },
        body: {
          senderAccountId: customer.account.id,
          receiverVpa: customer2.vpa.handle,
          amountPaise: 5000,
          mpin: '000000',
        },
      });
      assert.strictEqual(badPay.status, 401, `Attempt ${attempt} expected 401, got ${badPay.status}`);
      assert.strictEqual(badPay.body.error.code, 'INVALID_MPIN');

      const idemRows = await query(`SELECT 1 FROM idempotency_keys WHERE key = $1`, [idemKey]);
      assert.strictEqual(idemRows.rows.length, 0, 'Wrong MPIN must NOT pollute idempotency_keys');
    }

    // Valid payment succeeds, AND Edge Case C2: failed_mpin_attempts stays 2!
    const validPayKey = crypto.randomUUID();
    const validPay = await api(baseUrl, 'POST', '/api/v1/payments/vpa', {
      token: custAccess,
      headers: { 'Idempotency-Key': validPayKey },
      body: {
        senderAccountId: customer.account.id,
        receiverVpa: customer2.vpa.handle,
        amountPaise: 5000,
        mpin: '654321',
        note: 'Verify C2 counter preservation',
      },
    });
    assert.strictEqual(validPay.status, 201, `Valid payment failed: ${JSON.stringify(validPay.body)}`);

    const uAfterValid = await query(
      `SELECT failed_mpin_attempts FROM users WHERE id = $1`,
      [customer.user.id]
    );
    assert.strictEqual(
      uAfterValid.rows[0].failed_mpin_attempts,
      2,
      'Edge Case C2: valid MPIN must NOT reset failed_mpin_attempts before 24h or explicit reset'
    );

    // 3rd wrong MPIN -> 403 ACCOUNT_FROZEN_MPIN_LOCKED
    const thirdStrike = await api(baseUrl, 'POST', '/api/v1/payments/vpa', {
      token: custAccess,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: {
        senderAccountId: customer.account.id,
        receiverVpa: customer2.vpa.handle,
        amountPaise: 5000,
        mpin: '000000',
      },
    });
    assert.strictEqual(thirdStrike.status, 403);
    assert.strictEqual(thirdStrike.body.error.code, 'ACCOUNT_FROZEN_MPIN_LOCKED');

    const acctLocked = await query(`SELECT status FROM accounts WHERE id = $1`, [customer.account.id]);
    assert.strictEqual(acctLocked.rows[0].status, 'FROZEN_MPIN_LOCKED');

    // Subsequent attempt even with CORRECT MPIN is blocked (Edge Case C1/C5)
    try {
      await identityService.verifyMpin(customer.user.id, customer.account.id, '654321');
      assert.fail('Expected MPIN_LOCKED error');
    } catch (err) {
      assert.strictEqual(err.code, 'MPIN_LOCKED');
      assert.strictEqual(err.httpStatus, 403);
    }

    // Edge Case C3: Simulate >24h elapsed -> auto-unlock on next verifyMpin
    await query(
      `UPDATE users SET mpin_locked_until = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [customer.user.id]
    );
    const unlockedOk = await identityService.verifyMpin(customer.user.id, customer.account.id, '654321');
    assert.strictEqual(unlockedOk, true);

    const acctAfter24h = await query(`SELECT status FROM accounts WHERE id = $1`, [customer.account.id]);
    assert.strictEqual(acctAfter24h.rows[0].status, 'ACTIVE');

    // Also test explicit MPIN reset unfreezing a locked account
    for (let i = 0; i < 3; i++) {
      await identityService.verifyMpin(customer.user.id, customer.account.id, '999999').catch(() => {});
    }
    const resetRes = await api(baseUrl, 'POST', '/api/v1/auth/reset-mpin', {
      token: custAccess,
      body: { currentPassword: 'StrongPassword@123', newMpin: '777888' },
    });
    assert.strictEqual(resetRes.status, 200);
    assert.strictEqual(resetRes.body.reset, true);
    assert.ok(resetRes.body.unfrozenAccountIds.includes(customer.account.id));
    console.log('  ✅ 3-strike lockout, C2 preservation, 24h auto-unlock, and MPIN reset verified');

    // =========================================================================
    // 4. REFRESH TOKEN ROTATION & REPLAY DETECTION (Edge Case L6)
    // =========================================================================
    console.log('▶ 4. Refresh Token One-Time-Use Rotation & Replay Detection (L6)');

    const refresh1 = await api(baseUrl, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: custRefresh },
    });
    assert.strictEqual(refresh1.status, 200);
    const rotatedRefresh = refresh1.body.tokens.refreshToken;
    assert.notStrictEqual(rotatedRefresh, custRefresh);

    // Replay the already-used custRefresh -> 401 REFRESH_TOKEN_REUSED + revoke ALL sessions!
    const replayRes = await api(baseUrl, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: custRefresh },
    });
    assert.strictEqual(replayRes.status, 401);
    assert.strictEqual(replayRes.body.error.code, 'REFRESH_TOKEN_REUSED');

    // Now the legitimate rotatedRefresh must ALSO be revoked!
    const afterReplayRes = await api(baseUrl, 'POST', '/api/v1/auth/refresh', {
      body: { refreshToken: rotatedRefresh },
    });
    assert.strictEqual(afterReplayRes.status, 401);
    assert.strictEqual(afterReplayRes.body.error.code, 'REFRESH_TOKEN_REUSED');

    // Logout test (L7)
    const login2 = await api(baseUrl, 'POST', '/api/v1/auth/login', {
      body: { phone: custPhone, password: 'StrongPassword@123' },
    });
    custAccess = login2.body.tokens.accessToken;
    const logoutRes = await api(baseUrl, 'POST', '/api/v1/auth/logout', {
      body: { refreshToken: login2.body.tokens.refreshToken },
    });
    assert.strictEqual(logoutRes.status, 200);
    assert.strictEqual(logoutRes.body.loggedOut, true);
    console.log('  ✅ Refresh rotation, replay revocation cascade, and logout verified');

    // =========================================================================
    // 5. RBAC & JWT SECURITY (Edge Cases L1-L5, C7)
    // =========================================================================
    console.log('▶ 5. RBAC Enforcement & JWT Validation (L1-L5, C7)');

    // L3: Missing JWT -> 401
    const noJwt = await api(baseUrl, 'GET', '/api/v1/accounts');
    assert.strictEqual(noJwt.status, 401);
    assert.strictEqual(noJwt.body.error.code, 'UNAUTHORIZED');

    // L4: Expired JWT -> 401
    const expiredJwt = jwt.sign(
      { sub: customer.user.id, role: 'CUSTOMER', phone: custPhone, type: 'access' },
      process.env.JWT_ACCESS_SECRET || 'dev_jwt_access_secret_only',
      { algorithm: 'HS256', expiresIn: -10 }
    );
    const expRes = await api(baseUrl, 'GET', '/api/v1/accounts', { token: expiredJwt });
    assert.strictEqual(expRes.status, 401);
    assert.strictEqual(expRes.body.error.code, 'UNAUTHORIZED');

    // L5: Forged JWT -> 401
    const forgedJwt = jwt.sign(
      { sub: customer.user.id, role: 'ADMIN', phone: custPhone, type: 'access' },
      'wrong_attacker_secret',
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    const forgedRes = await api(baseUrl, 'GET', '/api/v1/admin/users', { token: forgedJwt });
    assert.strictEqual(forgedRes.status, 401);
    assert.strictEqual(forgedRes.body.error.code, 'UNAUTHORIZED');

    // L1: CUSTOMER hitting /admin/users -> 403 FORBIDDEN
    const custAdminRes = await api(baseUrl, 'GET', '/api/v1/admin/users', { token: custAccess });
    assert.strictEqual(custAdminRes.status, 403);
    assert.strictEqual(custAdminRes.body.error.code, 'FORBIDDEN');

    // C7: CUSTOMER hitting merchant endpoint -> 403 FORBIDDEN
    const custMerchRes = await api(baseUrl, 'POST', '/api/v1/qr/merchant/dynamic', {
      token: custAccess,
      body: { merchantAccountId: customer.account.id, amountPaise: 1000, orderRef: 'BAD-1' },
    });
    assert.strictEqual(custMerchRes.status, 403);
    assert.strictEqual(custMerchRes.body.error.code, 'FORBIDDEN');

    // L2: ADMIN hitting /admin/users, /admin/accounts/:id/freeze, /admin/audit-logs -> 200 OK
    const adminUsers = await api(baseUrl, 'GET', `/api/v1/admin/users?search=${custPhone}`, {
      token: admin.tokens.accessToken,
    });
    assert.strictEqual(adminUsers.status, 200);
    assert.strictEqual(adminUsers.body.users.length, 1);

    const adminFreeze = await api(baseUrl, 'POST', `/api/v1/admin/accounts/${customer2.account.id}/freeze`, {
      token: admin.tokens.accessToken,
      body: { freeze: true, reason: 'AML review' },
    });
    assert.strictEqual(adminFreeze.status, 200);
    assert.strictEqual(adminFreeze.body.account.status, 'SUSPENDED');

    const adminAudit = await api(
      baseUrl,
      'GET',
      `/api/v1/admin/audit-logs?actorUserId=${customer.user.id}`,
      { token: admin.tokens.accessToken }
    );
    assert.strictEqual(adminAudit.status, 200);
    const actions = adminAudit.body.auditLogs.map((l) => l.action);
    assert.ok(actions.includes('USER_REGISTERED'));
    assert.ok(actions.includes('MPIN_LOCKOUT_FREEZE'));
    assert.ok(actions.includes('REFRESH_TOKEN_REUSE_DETECTED'));
    assert.ok(actions.includes('MPIN_RESET'));

    await assertZeroSum('Final Global Ledger Check');
    console.log('  ✅ RBAC, JWT expiration/forgery checks, Admin controls, and audit trail verified');

    console.log('\n🎉 ALL ROLE 2 VERIFICATION CHECKS PASSED!\n');
  } finally {
    server.close();
    await closePool();
  }
}

runRole2Verification().catch((err) => {
  console.error('\n❌ Role 2 Verification FAILED:', err);
  process.exit(1);
});
