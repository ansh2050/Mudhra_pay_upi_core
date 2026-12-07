'use strict';

const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { query, withTransaction } = require('../../config/db');
const ledgerService = require('../ledger-core/ledger.service');
const vpaService = require('../upi-switch/vpa.service');
const { IdentityError } = require('./identity.errors');

// ============================================================================
// CONSTANTS
// ============================================================================
const SALT_ROUNDS = 10;
const INITIAL_DEPOSIT_PAISE = 1_000_000n; // ₹10,000.00
const VAULT_RESERVE_PAISE = 100_000_000_00n; // ₹100 Crore
const MAX_MPIN_ATTEMPTS = 3;
const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_TTL_DAYS = 7;

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEFAULT_VAULT_ACCOUNT_ID = '00000000-0000-4000-8000-000000000010';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE_REGEX = /^[6-9]\d{9}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MPIN_REGEX = /^\d{6}$/;
const ALLOWED_ROLES = new Set(['CUSTOMER', 'MERCHANT', 'ADMIN']);

// ============================================================================
// HELPERS
// ============================================================================
function getAccessSecret() {
  if (process.env.JWT_ACCESS_SECRET) return process.env.JWT_ACCESS_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new IdentityError('CONFIG_ERROR', 'JWT_ACCESS_SECRET is required in production.', 500);
  }
  return 'dev_jwt_access_secret_only';
}

function assertUuid(value, code, fieldName) {
  if (!value || !UUID_REGEX.test(value)) {
    throw new IdentityError(code, `${fieldName} must be a valid UUID.`, 400);
  }
}

function normalizePhone(phone) {
  if (typeof phone !== 'string') {
    throw new IdentityError('INVALID_PHONE', 'Phone must be a 10-digit Indian mobile number.', 400);
  }
  const trimmed = phone.trim();
  if (!PHONE_REGEX.test(trimmed)) {
    throw new IdentityError('INVALID_PHONE', 'Phone must be a valid 10-digit Indian mobile number starting with 6-9.', 400);
  }
  return trimmed;
}

function validateMpinFormat(mpin) {
  if (typeof mpin !== 'string' || !MPIN_REGEX.test(mpin)) {
    throw new IdentityError('INVALID_MPIN_FORMAT', 'MPIN must be exactly 6 digits.', 400);
  }
  return mpin;
}

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      phone: user.phone,
      type: 'access',
    },
    getAccessSecret(),
    { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_EXPIRY }
  );
}

async function issueTokenPair(user, db = { query }) {
  const accessToken = signAccessToken(user);
  const rawRefreshToken = crypto.randomBytes(48).toString('hex');
  const tokenHash = sha256Hex(rawRefreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

  await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [user.id, tokenHash, expiresAt.toISOString()]
  );

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    tokenType: 'Bearer',
    expiresIn: ACCESS_TOKEN_EXPIRY,
    refreshExpiresAt: expiresAt.toISOString(),
  };
}

async function writeAuditLog(
  { actorUserId = null, targetAccountId = null, action, metadata = null, ipAddress = null },
  db = { query }
) {
  await db.query(
    `INSERT INTO audit_logs (actor_user_id, target_account_id, action, metadata, ip_address)
     VALUES ($1, $2, $3, $4, $5)`,
    [actorUserId, targetAccountId, action, metadata ? JSON.stringify(metadata) : null, ipAddress]
  );
}

function formatUser(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email || null,
    role: row.role,
    isActive: row.is_active,
    failedMpinAttempts: row.failed_mpin_attempts ?? 0,
    mpinLockedUntil: row.mpin_locked_until || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
  };
}

function formatAccount(row) {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    cachedBalancePaise: BigInt(row.cached_balance_paise).toString(),
    status: row.status,
    primaryVpa: row.primary_vpa || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
  };
}

/**
 * Finds an active SYSTEM_SETTLEMENT_VAULT with sufficient reserve, or provisions
 * the deterministic system user & vault if the database has not been seeded yet.
 */
async function ensureSystemSettlementVault() {
  const existing = await query(
    `SELECT id, user_id, cached_balance_paise
       FROM accounts
      WHERE type = 'SYSTEM_SETTLEMENT_VAULT' AND status = 'ACTIVE'
      ORDER BY created_at ASC
      LIMIT 1`
  );

  if (existing.rows.length > 0 && BigInt(existing.rows[0].cached_balance_paise) >= INITIAL_DEPOSIT_PAISE) {
    return { id: existing.rows[0].id, userId: existing.rows[0].user_id };
  }

  // Provision system user & vault if missing
  const sysPwdHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), SALT_ROUNDS);
  const sysMpinHash = await bcrypt.hash('000000', SALT_ROUNDS);

  await query(
    `INSERT INTO users (id, full_name, phone, email, password_hash, mpin_hash, role, is_active)
     VALUES ($1, 'Mudhra System Settlement', '9000000000', 'system@mudhra.internal', $2, $3, 'ADMIN', TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [SYSTEM_USER_ID, sysPwdHash, sysMpinHash]
  );

  await query(
    `INSERT INTO accounts (id, user_id, type, cached_balance_paise, status)
     VALUES ($1, $2, 'SYSTEM_SETTLEMENT_VAULT', $3, 'ACTIVE')
     ON CONFLICT (id) DO NOTHING`,
    [DEFAULT_VAULT_ACCOUNT_ID, SYSTEM_USER_ID, VAULT_RESERVE_PAISE.toString()]
  );

  const created = await query(
    `SELECT id, user_id, cached_balance_paise
       FROM accounts
      WHERE type = 'SYSTEM_SETTLEMENT_VAULT' AND status = 'ACTIVE'
      ORDER BY created_at ASC
      LIMIT 1`
  );

  if (created.rows.length === 0 || BigInt(created.rows[0].cached_balance_paise) < INITIAL_DEPOSIT_PAISE) {
    throw new IdentityError(
      'VAULT_UNAVAILABLE',
      'System settlement vault does not have sufficient reserve for initial deposit.',
      500
    );
  }

  return { id: created.rows[0].id, userId: created.rows[0].user_id };
}

// ============================================================================
// 1. REGISTER USER
// ============================================================================
async function registerUser({
  fullName,
  phone,
  email = null,
  password,
  mpin,
  role = 'CUSTOMER',
  ipAddress = null,
}) {
  if (typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.trim().length > 120) {
    throw new IdentityError('INVALID_FULL_NAME', 'fullName must be between 2 and 120 characters.', 400);
  }
  const cleanName = fullName.trim();
  const cleanPhone = normalizePhone(phone);

  let cleanEmail = null;
  if (email !== null && email !== undefined && String(email).trim() !== '') {
    cleanEmail = String(email).trim().toLowerCase();
    if (cleanEmail.length > 150 || !EMAIL_REGEX.test(cleanEmail)) {
      throw new IdentityError('INVALID_EMAIL', 'Invalid email address.', 400);
    }
  }

  if (typeof password !== 'string' || password.length < 8) {
    throw new IdentityError('WEAK_PASSWORD', 'Password must be at least 8 characters long.', 400);
  }

  validateMpinFormat(mpin);

  const normalizedRole = String(role || 'CUSTOMER').trim().toUpperCase();
  if (!ALLOWED_ROLES.has(normalizedRole)) {
    throw new IdentityError('INVALID_ROLE', 'role must be CUSTOMER, MERCHANT, or ADMIN.', 400);
  }

  // Hash password and MPIN outside DB transaction
  const [passwordHash, mpinHash] = await Promise.all([
    bcrypt.hash(password, SALT_ROUNDS),
    bcrypt.hash(mpin, SALT_ROUNDS),
  ]);

  const accountType = normalizedRole === 'MERCHANT' ? 'MERCHANT_CURRENT' : 'USER_SAVINGS';

  let createdUser;
  let createdAccount;

  try {
    const txRes = await withTransaction(async (client) => {
      const userRes = await client.query(
        `INSERT INTO users (full_name, phone, email, password_hash, mpin_hash, role)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, full_name, phone, email, role, is_active, failed_mpin_attempts, mpin_locked_until, created_at, updated_at`,
        [cleanName, cleanPhone, cleanEmail, passwordHash, mpinHash, normalizedRole]
      );
      const u = userRes.rows[0];

      const acctRes = await client.query(
        `INSERT INTO accounts (user_id, type, cached_balance_paise, status)
         VALUES ($1, $2, 0, 'ACTIVE')
         RETURNING id, user_id, type, cached_balance_paise, status, created_at, updated_at`,
        [u.id, accountType]
      );
      const a = acctRes.rows[0];

      await writeAuditLog(
        {
          actorUserId: u.id,
          targetAccountId: a.id,
          action: 'USER_REGISTERED',
          metadata: { role: normalizedRole, accountType },
          ipAddress,
        },
        client
      );

      return { user: u, account: a };
    });

    createdUser = txRes.user;
    createdAccount = txRes.account;
  } catch (err) {
    if (err.code === '23505') {
      const msg =
        err.constraint && err.constraint.includes('email')
          ? 'An account with this email already exists.'
          : 'An account with this phone number already exists.';
      throw new IdentityError('USER_ALREADY_EXISTS', msg, 409);
    }
    throw err;
  }

  // Cross-module handshakes after user + account commit:
  // 1. Role 3: create default VPA
  const vpa = await vpaService.createDefaultVpa({
    userId: createdUser.id,
    accountId: createdAccount.id,
    baseName: cleanName,
  });

  // 2. Role 1: fund ₹10,000 (1,000,000 paise) via double-entry ledger from SYSTEM_SETTLEMENT_VAULT
  const vault = await ensureSystemSettlementVault();
  const deposit = await ledgerService.executeJournalTransfer({
    debitAccountId: vault.id,
    creditAccountId: createdAccount.id,
    amountPaise: INITIAL_DEPOSIT_PAISE,
    journalType: 'DEPOSIT',
    createdByUserId: vault.userId,
    referenceNote: 'Initial ₹10,000 welcome balance',
  });

  // 3. Issue access + refresh token pair
  const tokens = await issueTokenPair(createdUser);

  return {
    user: formatUser(createdUser),
    account: {
      ...formatAccount(createdAccount),
      cachedBalancePaise: deposit.receiverClosingBalancePaise,
      primaryVpa: vpa.handle,
    },
    vpa,
    initialDepositJournalId: deposit.journalId,
    tokens,
  };
}

// ============================================================================
// 2. LOGIN USER
// ============================================================================
async function loginUser({ phone, password, ipAddress = null }) {
  const cleanPhone = normalizePhone(phone);
  if (typeof password !== 'string' || password.length === 0) {
    throw new IdentityError('INVALID_CREDENTIALS', 'Phone and password are required.', 401);
  }

  const userRes = await query(
    `SELECT id, full_name, phone, email, password_hash, role, is_active,
            failed_mpin_attempts, mpin_locked_until, created_at, updated_at
       FROM users
      WHERE phone = $1`,
    [cleanPhone]
  );

  if (userRes.rows.length === 0) {
    throw new IdentityError('INVALID_CREDENTIALS', 'Invalid phone or password.', 401);
  }

  const user = userRes.rows[0];
  if (!user.is_active) {
    throw new IdentityError('USER_INACTIVE', 'User account is deactivated.', 403);
  }

  const passwordMatch = await bcrypt.compare(password, user.password_hash);
  if (!passwordMatch) {
    await writeAuditLog({
      actorUserId: user.id,
      action: 'LOGIN_FAILED',
      metadata: { reason: 'INVALID_PASSWORD' },
      ipAddress,
    });
    throw new IdentityError('INVALID_CREDENTIALS', 'Invalid phone or password.', 401);
  }

  const accounts = await listUserAccounts(user.id);
  const tokens = await issueTokenPair(user);

  await writeAuditLog({
    actorUserId: user.id,
    targetAccountId: accounts[0]?.id || null,
    action: 'USER_LOGGED_IN',
    ipAddress,
  });

  return {
    user: formatUser(user),
    account: accounts[0] || null,
    accounts,
    tokens,
  };
}

// ============================================================================
// 3. REFRESH TOKEN ROTATION + REPLAY DETECTION (Edge Case L6)
// ============================================================================
async function refreshAccessToken({ refreshToken, ipAddress = null }) {
  if (typeof refreshToken !== 'string' || refreshToken.trim().length === 0) {
    throw new IdentityError('INVALID_REFRESH_TOKEN', 'Refresh token is required.', 400);
  }

  const tokenHash = sha256Hex(refreshToken.trim());

  const txOutcome = await withTransaction(async (client) => {
    const res = await client.query(
      `SELECT rt.id, rt.user_id, rt.is_revoked, rt.expires_at,
              u.role, u.phone, u.is_active
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
        WHERE rt.token_hash = $1
        FOR UPDATE`,
      [tokenHash]
    );

    if (res.rows.length === 0) {
      return { error: new IdentityError('INVALID_REFRESH_TOKEN', 'Invalid refresh token.', 401) };
    }

    const row = res.rows[0];

    // Edge Case L6: Replay attack on an already-revoked refresh token -> revoke ALL user sessions!
    if (row.is_revoked) {
      await client.query(
        `UPDATE refresh_tokens
            SET is_revoked = TRUE
          WHERE user_id = $1 AND is_revoked = FALSE`,
        [row.user_id]
      );

      await writeAuditLog(
        {
          actorUserId: row.user_id,
          action: 'REFRESH_TOKEN_REUSE_DETECTED',
          metadata: { replayedTokenId: row.id },
          ipAddress,
        },
        client
      );

      return {
        error: new IdentityError(
          'REFRESH_TOKEN_REUSED',
          'Refresh token reuse detected. All active sessions have been revoked.',
          401
        ),
      };
    }

    if (new Date(row.expires_at) <= new Date()) {
      await client.query(`UPDATE refresh_tokens SET is_revoked = TRUE WHERE id = $1`, [row.id]);
      return { error: new IdentityError('REFRESH_TOKEN_EXPIRED', 'Refresh token has expired.', 401) };
    }

    if (!row.is_active) {
      await client.query(`UPDATE refresh_tokens SET is_revoked = TRUE WHERE id = $1`, [row.id]);
      return { error: new IdentityError('USER_INACTIVE', 'User account is deactivated.', 403) };
    }

    // One-time-use rotation: revoke current token and issue a fresh pair
    await client.query(`UPDATE refresh_tokens SET is_revoked = TRUE WHERE id = $1`, [row.id]);
    const tokens = await issueTokenPair(
      { id: row.user_id, role: row.role, phone: row.phone },
      client
    );

    await writeAuditLog(
      {
        actorUserId: row.user_id,
        action: 'TOKEN_REFRESHED',
        ipAddress,
      },
      client
    );

    return { tokens };
  });

  if (txOutcome.error) {
    throw txOutcome.error;
  }
  return txOutcome.tokens;
}

// ============================================================================
// 4. LOGOUT
// ============================================================================
async function logoutUser({ refreshToken, userId = null, ipAddress = null }) {
  if (typeof refreshToken !== 'string' || refreshToken.trim().length === 0) {
    throw new IdentityError('INVALID_REFRESH_TOKEN', 'Refresh token is required.', 400);
  }

  const tokenHash = sha256Hex(refreshToken.trim());
  const res = await query(
    `UPDATE refresh_tokens
        SET is_revoked = TRUE
      WHERE token_hash = $1
      RETURNING id, user_id`,
    [tokenHash]
  );

  const actorId = res.rows[0]?.user_id || (UUID_REGEX.test(userId || '') ? userId : null);
  if (actorId) {
    await writeAuditLog({
      actorUserId: actorId,
      action: 'USER_LOGGED_OUT',
      ipAddress,
    });
  }

  return { loggedOut: true };
}

// ============================================================================
// 5. VERIFY 6-DIGIT MPIN (CRITICAL SECURITY CONTRACT — Edge Cases C1-C6)
// ============================================================================
async function verifyMpin(userId, accountId, rawMpin) {
  // Backward-compatible 2-arg call support while keeping verifyMpin.length === 3
  if (arguments.length === 2 && rawMpin === undefined) {
    rawMpin = accountId;
    accountId = null;
  }

  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  if (accountId !== null && accountId !== undefined) {
    assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');
  }
  validateMpinFormat(rawMpin);

  // Fast read WITHOUT holding any row lock on accounts or users during bcrypt.compare() (Edge Case C6)
  const userRes = await query(
    `SELECT id, mpin_hash, failed_mpin_attempts, mpin_locked_until, is_active
       FROM users
      WHERE id = $1`,
    [userId]
  );

  if (userRes.rows.length === 0) {
    throw new IdentityError('USER_NOT_FOUND', 'User not found.', 404);
  }

  const user = userRes.rows[0];
  if (!user.is_active) {
    throw new IdentityError('USER_INACTIVE', 'User account is deactivated.', 403);
  }

  const now = new Date();
  if (user.mpin_locked_until) {
    const lockedUntil = new Date(user.mpin_locked_until);
    if (lockedUntil > now) {
      throw new IdentityError(
        'MPIN_LOCKED',
        `MPIN is locked due to multiple failed attempts until ${lockedUntil.toISOString()}.`,
        403,
        { lockedUntil: lockedUntil.toISOString() }
      );
    }

    // Edge Case C3: > 24h lockout window has elapsed -> reset counter & unfreeze MPIN-locked accounts
    await query(
      `UPDATE users
          SET failed_mpin_attempts = 0, mpin_locked_until = NULL
        WHERE id = $1 AND mpin_locked_until IS NOT NULL AND mpin_locked_until <= NOW()`,
      [userId]
    );
    await query(
      `UPDATE accounts
          SET status = 'ACTIVE'
        WHERE user_id = $1 AND status = 'FROZEN_MPIN_LOCKED'`,
      [userId]
    );
    await writeAuditLog({
      actorUserId: userId,
      targetAccountId: accountId || null,
      action: 'MPIN_LOCKOUT_EXPIRED',
    });
  }

  // CPU-bound bcrypt comparison executed OUTSIDE any DB lock (Edge Case C6)
  const isMatch = await bcrypt.compare(rawMpin, user.mpin_hash);

  if (isMatch) {
    // Edge Case C2: Do NOT reset failed_mpin_attempts on a valid check;
    // counter resets only after 24h lockout expiry or explicit resetMpin().
    return true;
  }

  // Invalid MPIN: atomically increment attempt counter & lock on 3rd strike
  const updateRes = await query(
    `UPDATE users
        SET failed_mpin_attempts = CASE
              WHEN mpin_locked_until IS NOT NULL AND mpin_locked_until <= NOW() THEN 1
              ELSE failed_mpin_attempts + 1
            END,
            mpin_locked_until = CASE
              WHEN (CASE
                      WHEN mpin_locked_until IS NOT NULL AND mpin_locked_until <= NOW() THEN 1
                      ELSE failed_mpin_attempts + 1
                    END) >= $2
              THEN NOW() + INTERVAL '24 hours'
              ELSE NULL
            END
      WHERE id = $1
      RETURNING failed_mpin_attempts, mpin_locked_until`,
    [userId, MAX_MPIN_ATTEMPTS]
  );

  const updated = updateRes.rows[0];

  if (updated.failed_mpin_attempts >= MAX_MPIN_ATTEMPTS) {
    await query(
      `UPDATE accounts
          SET status = 'FROZEN_MPIN_LOCKED'
        WHERE user_id = $1 AND status = 'ACTIVE'`,
      [userId]
    );

    const lockedUntilIso = new Date(updated.mpin_locked_until).toISOString();
    await writeAuditLog({
      actorUserId: userId,
      targetAccountId: accountId || null,
      action: 'MPIN_LOCKOUT_FREEZE',
      metadata: {
        failedAttempts: updated.failed_mpin_attempts,
        lockedUntil: lockedUntilIso,
      },
    });

    throw new IdentityError(
      'ACCOUNT_FROZEN_MPIN_LOCKED',
      `Incorrect MPIN. Account frozen for 24 hours until ${lockedUntilIso}.`,
      403,
      { failedAttempts: updated.failed_mpin_attempts, lockedUntil: lockedUntilIso }
    );
  }

  const remainingAttempts = MAX_MPIN_ATTEMPTS - updated.failed_mpin_attempts;
  await writeAuditLog({
    actorUserId: userId,
    targetAccountId: accountId || null,
    action: 'MPIN_FAILED',
    metadata: {
      failedAttempts: updated.failed_mpin_attempts,
      remainingAttempts,
    },
  });

  throw new IdentityError(
    'INVALID_MPIN',
    `Incorrect MPIN. ${remainingAttempts} attempt(s) remaining before 24-hour lockout.`,
    401,
    { failedAttempts: updated.failed_mpin_attempts, remainingAttempts }
  );
}

// ============================================================================
// 6. RESET MPIN
// ============================================================================
async function resetMpin({ userId, currentPassword, newMpin, ipAddress = null }) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    throw new IdentityError('INVALID_CREDENTIALS', 'Current password is required.', 400);
  }
  validateMpinFormat(newMpin);

  const userRes = await query(
    `SELECT id, password_hash, is_active FROM users WHERE id = $1`,
    [userId]
  );
  if (userRes.rows.length === 0) {
    throw new IdentityError('USER_NOT_FOUND', 'User not found.', 404);
  }
  const user = userRes.rows[0];
  if (!user.is_active) {
    throw new IdentityError('USER_INACTIVE', 'User account is deactivated.', 403);
  }

  const passwordMatch = await bcrypt.compare(currentPassword, user.password_hash);
  if (!passwordMatch) {
    throw new IdentityError('INVALID_CREDENTIALS', 'Current password is incorrect.', 401);
  }

  const newMpinHash = await bcrypt.hash(newMpin, SALT_ROUNDS);

  const unfrozenAccountIds = await withTransaction(async (client) => {
    await client.query(
      `UPDATE users
          SET mpin_hash = $2,
              failed_mpin_attempts = 0,
              mpin_locked_until = NULL
        WHERE id = $1`,
      [userId, newMpinHash]
    );

    const unfrozenRes = await client.query(
      `UPDATE accounts
          SET status = 'ACTIVE'
        WHERE user_id = $1 AND status = 'FROZEN_MPIN_LOCKED'
        RETURNING id`,
      [userId]
    );

    const ids = unfrozenRes.rows.map((r) => r.id);

    await writeAuditLog(
      {
        actorUserId: userId,
        targetAccountId: ids[0] || null,
        action: 'MPIN_RESET',
        metadata: { unfrozenAccountIds: ids },
        ipAddress,
      },
      client
    );

    return ids;
  });

  return { reset: true, unfrozenAccountIds };
}

// ============================================================================
// 7. ACCOUNT FREEZE / UNFREEZE LIFECYCLE
// ============================================================================
async function freezeAccount({
  accountId,
  actorUserId,
  actorRole = 'CUSTOMER',
  mpin = null,
  freeze = true,
  reason = null,
  ipAddress = null,
}) {
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');
  assertUuid(actorUserId, 'INVALID_USER_ID', 'actorUserId');

  const acctRes = await query(
    `SELECT id, user_id, type, cached_balance_paise, status, created_at, updated_at
       FROM accounts
      WHERE id = $1`,
    [accountId]
  );

  if (acctRes.rows.length === 0) {
    throw new IdentityError('ACCOUNT_NOT_FOUND', 'Account not found.', 404);
  }

  const account = acctRes.rows[0];
  if (account.type === 'SYSTEM_SETTLEMENT_VAULT' || account.type === 'PLATFORM_FEE_REVENUE') {
    throw new IdentityError('FORBIDDEN', 'System accounts cannot be frozen or unfrozen via this endpoint.', 403);
  }
  if (account.status === 'CLOSED') {
    throw new IdentityError('ACCOUNT_CLOSED', 'Closed accounts cannot change freeze status.', 422);
  }

  const normalizedRole = String(actorRole || 'CUSTOMER').toUpperCase();
  const isAdmin = normalizedRole === 'ADMIN';

  if (!isAdmin) {
    if (account.user_id !== actorUserId) {
      throw new IdentityError('NOT_ACCOUNT_OWNER', 'You do not own this account.', 403);
    }
    await verifyMpin(actorUserId, accountId, mpin);
  }

  const targetStatus = freeze ? 'SUSPENDED' : 'ACTIVE';

  const updated = await withTransaction(async (client) => {
    const res = await client.query(
      `UPDATE accounts
          SET status = $2
        WHERE id = $1
        RETURNING id, user_id, type, cached_balance_paise, status, created_at, updated_at`,
      [accountId, targetStatus]
    );

    if (!freeze && account.status === 'FROZEN_MPIN_LOCKED') {
      await client.query(
        `UPDATE users
            SET failed_mpin_attempts = 0, mpin_locked_until = NULL
          WHERE id = $1`,
        [account.user_id]
      );
    }

    await writeAuditLog(
      {
        actorUserId,
        targetAccountId: accountId,
        action: freeze ? 'ACCOUNT_FROZEN' : 'ACCOUNT_UNFROZEN',
        metadata: {
          previousStatus: account.status,
          newStatus: targetStatus,
          actorRole: normalizedRole,
          reason: reason || null,
        },
        ipAddress,
      },
      client
    );

    return res.rows[0];
  });

  return formatAccount(updated);
}

// ============================================================================
// 8. ACCOUNT QUERIES & ADMIN CONTROLS
// ============================================================================
async function listUserAccounts(userId) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');

  const res = await query(
    `SELECT a.id, a.user_id, a.type, a.cached_balance_paise, a.status, a.created_at, a.updated_at,
            vh.handle AS primary_vpa
       FROM accounts a
       LEFT JOIN vpa_handles vh ON vh.account_id = a.id AND vh.is_primary = TRUE
      WHERE a.user_id = $1
      ORDER BY a.created_at ASC`,
    [userId]
  );

  return res.rows.map(formatAccount);
}

async function getAccountDetails(accountId, userId, actorRole = 'CUSTOMER') {
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');
  assertUuid(userId, 'INVALID_USER_ID', 'userId');

  const res = await query(
    `SELECT a.id, a.user_id, a.type, a.cached_balance_paise, a.status, a.created_at, a.updated_at,
            vh.handle AS primary_vpa
       FROM accounts a
       LEFT JOIN vpa_handles vh ON vh.account_id = a.id AND vh.is_primary = TRUE
      WHERE a.id = $1`,
    [accountId]
  );

  if (res.rows.length === 0) {
    throw new IdentityError('ACCOUNT_NOT_FOUND', 'Account not found.', 404);
  }

  const account = res.rows[0];
  if (account.user_id !== userId && String(actorRole).toUpperCase() !== 'ADMIN') {
    throw new IdentityError('NOT_ACCOUNT_OWNER', 'You do not own this account.', 403);
  }

  return formatAccount(account);
}

async function adminListUsers({ search = '', page = 1, limit = 20 } = {}) {
  const parsedPage = Number.isInteger(Number(page)) && Number(page) >= 1 ? Number(page) : 1;
  const parsedLimit =
    Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 100 ? Number(limit) : 20;
  const offset = (parsedPage - 1) * parsedLimit;

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  const params = [];
  let whereClause = '';

  if (trimmedSearch) {
    params.push(`%${trimmedSearch}%`);
    whereClause = `WHERE (u.full_name ILIKE $1 OR u.phone ILIKE $1 OR COALESCE(u.email, '') ILIKE $1)`;
  }

  const countRes = await query(
    `SELECT COUNT(*)::INT AS total FROM users u ${whereClause}`,
    params
  );

  const listParams = [...params, parsedLimit, offset];
  const rowsRes = await query(
    `SELECT u.id, u.full_name, u.phone, u.email, u.role, u.is_active,
            u.failed_mpin_attempts, u.mpin_locked_until, u.created_at, u.updated_at,
            COUNT(a.id)::INT AS account_count,
            (ARRAY_AGG(a.id ORDER BY a.created_at ASC) FILTER (WHERE a.id IS NOT NULL))[1] AS primary_account_id,
            (ARRAY_AGG(a.status ORDER BY a.created_at ASC) FILTER (WHERE a.id IS NOT NULL))[1] AS primary_account_status
       FROM users u
       LEFT JOIN accounts a ON a.user_id = u.id
       ${whereClause}
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    listParams
  );

  return {
    users: rowsRes.rows.map((r) => ({
      ...formatUser(r),
      accountCount: r.account_count,
      primaryAccountId: r.primary_account_id || null,
      primaryAccountStatus: r.primary_account_status || null,
    })),
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total: countRes.rows[0].total,
    },
  };
}

async function adminListAuditLogs({ actorUserId = null, targetAccountId = null, action = null, page = 1, limit = 50 } = {}) {
  const parsedPage = Number.isInteger(Number(page)) && Number(page) >= 1 ? Number(page) : 1;
  const parsedLimit =
    Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 100 ? Number(limit) : 50;
  const offset = (parsedPage - 1) * parsedLimit;

  const conditions = [];
  const params = [];

  if (actorUserId) {
    assertUuid(actorUserId, 'INVALID_USER_ID', 'actorUserId');
    params.push(actorUserId);
    conditions.push(`actor_user_id = $${params.length}`);
  }
  if (targetAccountId) {
    assertUuid(targetAccountId, 'INVALID_ACCOUNT_ID', 'targetAccountId');
    params.push(targetAccountId);
    conditions.push(`target_account_id = $${params.length}`);
  }
  if (action && typeof action === 'string' && action.trim()) {
    params.push(action.trim());
    conditions.push(`action = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await query(`SELECT COUNT(*)::INT AS total FROM audit_logs ${whereClause}`, params);
  const rowsRes = await query(
    `SELECT id, actor_user_id, target_account_id, action, metadata, ip_address, created_at
       FROM audit_logs
       ${whereClause}
      ORDER BY created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, parsedLimit, offset]
  );

  return {
    auditLogs: rowsRes.rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      targetAccountId: r.target_account_id,
      action: r.action,
      metadata: r.metadata,
      ipAddress: r.ip_address,
      createdAt: r.created_at,
    })),
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total: countRes.rows[0].total,
    },
  };
}

async function resolveDirectoryRecipient({ handle = null, phone = null } = {}) {
  let resolved;
  if (handle && String(handle).trim()) {
    resolved = await vpaService.resolveVpa(String(handle).trim());
  } else if (phone && String(phone).trim()) {
    resolved = await vpaService.resolveByPhone(String(phone).trim());
  } else {
    throw new IdentityError('INVALID_LOOKUP', 'Provide either handle or phone to resolve recipient.', 400);
  }

  const userRes = await query(`SELECT full_name, role FROM users WHERE id = $1`, [resolved.userId]);
  const owner = userRes.rows[0] || {};

  return {
    accountId: resolved.accountId,
    userId: resolved.userId,
    fullName: owner.full_name || 'Verified Mudhra User',
    role: owner.role || 'CUSTOMER',
    handle: resolved.handle,
    accountStatus: resolved.accountStatus,
    accountType: resolved.accountType,
  };
}

module.exports = {
  IdentityError,
  registerUser,
  loginUser,
  refreshAccessToken,
  logoutUser,
  verifyMpin,
  resetMpin,
  freezeAccount,
  listUserAccounts,
  getAccountDetails,
  adminListUsers,
  adminListAuditLogs,
  resolveDirectoryRecipient,
};
