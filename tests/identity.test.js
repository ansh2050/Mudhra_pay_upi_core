'use strict';

const request = require('supertest');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const { pool, query } = require('../src/config/db');
const { identityService } = require('../src/modules/identity');

function randomIndianPhone() {
  const firstDigit = ['6', '7', '8', '9'][crypto.randomInt(0, 4)];
  const rest = String(crypto.randomInt(100000000, 999999999));
  return `${firstDigit}${rest}`;
}

afterAll(async () => {
  await pool.end();
});

describe('Role 2 Identity, Session Security, MPIN Vault & RBAC', () => {
  test('registration grants ₹10,000 double-entry balance, default VPA, and rejects invalid inputs', async () => {
    const badMpin = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Bad Mpin User',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '1234',
    });
    expect(badMpin.status).toBe(400);
    expect(badMpin.body.error.code).toBe('INVALID_MPIN_FORMAT');

    const phone = randomIndianPhone();
    const res = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Priya Nair',
      phone,
      email: `priya.${crypto.randomUUID().slice(0, 6)}@mudhra.test`,
      password: 'StrongPassword@123',
      mpin: '654321',
    });

    expect(res.status).toBe(201);
    expect(res.body.account.cachedBalancePaise).toBe('1000000');
    expect(res.body.account.type).toBe('USER_SAVINGS');
    expect(res.body.vpa.handle).toMatch(/@mudhra$/);
    expect(res.body.vpa.isPrimary).toBe(true);
    expect(res.body.tokens.accessToken).toBeTruthy();
    expect(res.body.tokens.refreshToken).toBeTruthy();

    const entries = await query(
      `SELECT direction, amount_paise FROM ledger_entries WHERE journal_id = $1`,
      [res.body.initialDepositJournalId]
    );
    expect(entries.rows).toHaveLength(2);

    // Duplicate phone -> 409
    const dup = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Duplicate Phone',
      phone,
      password: 'StrongPassword@123',
      mpin: '654321',
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('USER_ALREADY_EXISTS');
  });

  test('C1-C5: 3-strike MPIN lockout, C2 preservation on valid attempt, 24h expiry unlock, and reset-mpin', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Lockout Tester',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '456789',
    });
    expect(reg.status).toBe(201);
    const { user, account, tokens } = reg.body;

    // 2 wrong attempts
    for (let i = 0; i < 2; i++) {
      await expect(
        identityService.verifyMpin(user.id, account.id, '000000')
      ).rejects.toMatchObject({ code: 'INVALID_MPIN', httpStatus: 401 });
    }

    // Valid check succeeds but does NOT clear strike counter (Edge Case C2)
    await expect(identityService.verifyMpin(user.id, account.id, '456789')).resolves.toBe(true);
    const uRow = await query(`SELECT failed_mpin_attempts FROM users WHERE id = $1`, [user.id]);
    expect(uRow.rows[0].failed_mpin_attempts).toBe(2);

    // 3rd wrong attempt freezes account for 24h
    await expect(
      identityService.verifyMpin(user.id, account.id, '000000')
    ).rejects.toMatchObject({ code: 'ACCOUNT_FROZEN_MPIN_LOCKED', httpStatus: 403 });

    const acctLocked = await query(`SELECT status FROM accounts WHERE id = $1`, [account.id]);
    expect(acctLocked.rows[0].status).toBe('FROZEN_MPIN_LOCKED');

    // Correct MPIN still blocked while locked (C1/C5)
    await expect(
      identityService.verifyMpin(user.id, account.id, '456789')
    ).rejects.toMatchObject({ code: 'MPIN_LOCKED', httpStatus: 403 });

    // Simulate 24h elapsed -> auto-unlocks (C3)
    await query(
      `UPDATE users SET mpin_locked_until = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [user.id]
    );
    await expect(identityService.verifyMpin(user.id, account.id, '456789')).resolves.toBe(true);
    const acctUnlocked = await query(`SELECT status FROM accounts WHERE id = $1`, [account.id]);
    expect(acctUnlocked.rows[0].status).toBe('ACTIVE');

    // Lock again and test explicit reset-mpin endpoint
    for (let i = 0; i < 3; i++) {
      await identityService.verifyMpin(user.id, account.id, '111111').catch(() => {});
    }
    const resetRes = await request(app)
      .post('/api/v1/auth/reset-mpin')
      .set('Authorization', `Bearer ${tokens.accessToken}`)
      .send({ currentPassword: 'StrongPassword@123', newMpin: '246810' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.reset).toBe(true);
    expect(resetRes.body.unfrozenAccountIds).toContain(account.id);
    await expect(identityService.verifyMpin(user.id, account.id, '246810')).resolves.toBe(true);
  });

  test('L6 & L7: refresh token one-time rotation, replay revocation cascade, and logout', async () => {
    const phone = randomIndianPhone();
    const reg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Token Rotation Tester',
      phone,
      password: 'StrongPassword@123',
      mpin: '135790',
    });
    const r1 = reg.body.tokens.refreshToken;

    const rotated = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: r1 });
    expect(rotated.status).toBe(200);
    const r2 = rotated.body.tokens.refreshToken;
    expect(r2).not.toBe(r1);

    // Replay r1 -> 401 REFRESH_TOKEN_REUSED and revokes ALL sessions (including r2)
    const replay = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: r1 });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    const r2AfterReplay = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: r2 });
    expect(r2AfterReplay.status).toBe(401);
    expect(r2AfterReplay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Fresh login + logout
    const login = await request(app).post('/api/v1/auth/login').send({
      phone,
      password: 'StrongPassword@123',
    });
    expect(login.status).toBe(200);

    const logout = await request(app).post('/api/v1/auth/logout').send({
      refreshToken: login.body.tokens.refreshToken,
    });
    expect(logout.status).toBe(200);
    expect(logout.body.loggedOut).toBe(true);
  });

  test('L1-L5 & C7-C8: JWT enforcement, RBAC, account freeze/unfreeze, and admin controls', async () => {
    const custReg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'RBAC Customer',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '112233',
      role: 'CUSTOMER',
    });
    const adminReg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'RBAC Admin',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '445566',
      role: 'ADMIN',
    });

    const custToken = custReg.body.tokens.accessToken;
    const custAccountId = custReg.body.account.id;
    const adminToken = adminReg.body.tokens.accessToken;

    // L3: Missing JWT -> 401
    const noJwt = await request(app).get('/api/v1/accounts');
    expect(noJwt.status).toBe(401);

    // L4: Expired JWT -> 401
    const expiredJwt = jwt.sign(
      { sub: custReg.body.user.id, role: 'CUSTOMER', phone: custReg.body.user.phone, type: 'access' },
      process.env.JWT_ACCESS_SECRET || 'dev_jwt_access_secret_only',
      { algorithm: 'HS256', expiresIn: -5 }
    );
    const expRes = await request(app)
      .get('/api/v1/accounts')
      .set('Authorization', `Bearer ${expiredJwt}`);
    expect(expRes.status).toBe(401);

    // L5: Forged JWT -> 401
    const forgedJwt = jwt.sign(
      { sub: custReg.body.user.id, role: 'ADMIN', phone: custReg.body.user.phone, type: 'access' },
      'forged_secret',
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    const forgedRes = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${forgedJwt}`);
    expect(forgedRes.status).toBe(401);

    // L1: CUSTOMER hitting /admin/users -> 403
    const custAdmin = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${custToken}`);
    expect(custAdmin.status).toBe(403);
    expect(custAdmin.body.error.code).toBe('FORBIDDEN');

    // C8: Self-freeze/unfreeze with MPIN
    const freezeRes = await request(app)
      .post(`/api/v1/accounts/${custAccountId}/freeze`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ mpin: '112233', reason: 'Card misplaced' });
    expect(freezeRes.status).toBe(200);
    expect(freezeRes.body.account.status).toBe('SUSPENDED');

    const unfreezeRes = await request(app)
      .post(`/api/v1/accounts/${custAccountId}/unfreeze`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ mpin: '112233' });
    expect(unfreezeRes.status).toBe(200);
    expect(unfreezeRes.body.account.status).toBe('ACTIVE');

    // L2: ADMIN listing users, freezing account without MPIN, and querying audit logs
    const adminUsers = await request(app)
      .get(`/api/v1/admin/users?search=${custReg.body.user.phone}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminUsers.status).toBe(200);
    expect(adminUsers.body.users).toHaveLength(1);

    const adminFreeze = await request(app)
      .post(`/api/v1/admin/accounts/${custAccountId}/freeze`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ freeze: true, reason: 'Risk review' });
    expect(adminFreeze.status).toBe(200);
    expect(adminFreeze.body.account.status).toBe('SUSPENDED');

    const adminLogs = await request(app)
      .get(`/api/v1/admin/audit-logs?targetAccountId=${custAccountId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminLogs.status).toBe(200);
    expect(adminLogs.body.auditLogs.length).toBeGreaterThanOrEqual(3);
  });

  test('CORS headers, directory resolution, ledger metrics, and admin reconciliation endpoints', async () => {
    const custReg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Directory Target',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '112233',
      role: 'CUSTOMER',
    });
    const adminReg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Reconcile Admin',
      phone: randomIndianPhone(),
      password: 'StrongPassword@123',
      mpin: '445566',
      role: 'ADMIN',
    });

    // CORS preflight & exposed x-idempotent-replayed header
    const preflight = await request(app)
      .options('/api/v1/payments/vpa')
      .set('Origin', 'http://localhost:5173');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(preflight.headers['access-control-expose-headers']).toContain('x-idempotent-replayed');

    // Directory lookup by VPA and Phone
    const byVpa = await request(app)
      .get(`/api/v1/directory/resolve?handle=${encodeURIComponent(custReg.body.vpa.handle)}`)
      .set('Authorization', `Bearer ${adminReg.body.tokens.accessToken}`);
    expect(byVpa.status).toBe(200);
    expect(byVpa.body.fullName).toBe('Directory Target');

    const byPhone = await request(app)
      .get(`/api/v1/directory/resolve?phone=${custReg.body.user.phone}`)
      .set('Authorization', `Bearer ${adminReg.body.tokens.accessToken}`);
    expect(byPhone.status).toBe(200);
    expect(byPhone.body.accountId).toBe(custReg.body.account.id);

    // Admin metrics & reconciliation
    const metricsRes = await request(app).get('/api/v1/admin/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.pool).toBeDefined();
    expect(typeof metricsRes.body.totalLedgerEntries).toBe('number');
    expect(metricsRes.body.globalZeroSumPaise).toBe('0');

    const custBlockedReconcile = await request(app)
      .post('/api/v1/admin/reconcile/run')
      .set('Authorization', `Bearer ${custReg.body.tokens.accessToken}`);
    expect(custBlockedReconcile.status).toBe(403);

    const reconcileRes = await request(app)
      .post('/api/v1/admin/reconcile/run')
      .set('Authorization', `Bearer ${adminReg.body.tokens.accessToken}`);
    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body.globalZeroSumPaise).toBe('0');
    expect(reconcileRes.body.checkedAccounts).toBeGreaterThanOrEqual(2);
    expect(typeof reconcileRes.body.unresolvedDriftCount).toBe('number');

    const exRes = await request(app)
      .get('/api/v1/admin/reconcile/exceptions')
      .set('Authorization', `Bearer ${adminReg.body.tokens.accessToken}`);
    expect(exRes.status).toBe(200);
    expect(Array.isArray(exRes.body.exceptions)).toBe(true);
  });
});
