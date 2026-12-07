'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../../config/db');
const { UpiSwitchError } = require('./upi.errors');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VPA_REGEX = /^[a-z0-9._-]{3,50}@mudhra$/;
const PHONE_REGEX = /^\+?[1-9][0-9]{9,14}$/;

function normalizeVpa(handle) {
  if (typeof handle !== 'string') {
    throw new UpiSwitchError('INVALID_VPA_FORMAT', 'VPA handle must be a string.', 400);
  }
  const normalized = handle.trim().toLowerCase();
  if (!VPA_REGEX.test(normalized)) {
    throw new UpiSwitchError(
      'INVALID_VPA_FORMAT',
      'VPA handle must match /^[a-z0-9._-]{3,50}@mudhra$/.',
      400
    );
  }
  return normalized;
}

function assertUuid(value, code, fieldName) {
  if (!value || !UUID_REGEX.test(value)) {
    throw new UpiSwitchError(code, `${fieldName} must be a valid UUID.`, 400);
  }
}

function sanitizeBaseName(baseName) {
  const raw = String(baseName || 'user').split('@')[0].trim().toLowerCase();
  let cleaned = raw.replace(/[^a-z0-9._-]/g, '');
  if (cleaned.length < 3) {
    cleaned = `${cleaned || 'user'}${crypto.randomInt(100, 999)}`;
  }
  return cleaned.slice(0, 46);
}

function formatVpaRow(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    userId: row.user_id,
    handle: row.handle,
    isPrimary: row.is_primary,
    createdAt: row.created_at,
  };
}

/**
 * Generates <sanitized_name>@mudhra (with random 3-digit suffix fallback if taken)
 * and registers it as the primary VPA for the account. Exported for Role 2 registration.
 */
async function createDefaultVpa({ userId, accountId, baseName }) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');

  const acctRes = await query(
    `SELECT id, user_id, status FROM accounts WHERE id = $1`,
    [accountId]
  );
  if (acctRes.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Account not found.', 404);
  }
  if (acctRes.rows[0].user_id !== userId) {
    throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own this account.', 403);
  }

  const base = sanitizeBaseName(baseName);

  for (let attempt = 0; attempt < 10; attempt++) {
    const localPart = attempt === 0 ? base : `${base.slice(0, 46)}${crypto.randomInt(100, 1000)}`;
    const candidate = normalizeVpa(`${localPart}@mudhra`);

    try {
      const inserted = await query(
        `INSERT INTO vpa_handles (account_id, user_id, handle, is_primary)
         VALUES ($1, $2, $3, TRUE)
         RETURNING id, account_id, user_id, handle, is_primary, created_at`,
        [accountId, userId, candidate]
      );
      return formatVpaRow(inserted.rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        if (err.constraint === 'idx_vpa_one_primary_per_account') {
          throw new UpiSwitchError(
            'PRIMARY_VPA_ALREADY_EXISTS',
            'Account already has a primary VPA.',
            409
          );
        }
        continue;
      }
      throw err;
    }
  }

  throw new UpiSwitchError('VPA_GENERATION_FAILED', 'Could not allocate a unique VPA handle.', 500);
}

/**
 * Creates an additional (non-primary) VPA pointing to the same accountId.
 */
async function addSecondaryVpa({ userId, accountId, handle }) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');
  const normalized = normalizeVpa(handle);

  const acctRes = await query(
    `SELECT id, user_id, status FROM accounts WHERE id = $1`,
    [accountId]
  );
  if (acctRes.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Account not found.', 404);
  }
  if (acctRes.rows[0].user_id !== userId) {
    throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own this account.', 403);
  }
  if (acctRes.rows[0].status !== 'ACTIVE') {
    throw new UpiSwitchError('ACCOUNT_FROZEN', `Account is not active (${acctRes.rows[0].status}).`, 403);
  }

  try {
    const inserted = await query(
      `INSERT INTO vpa_handles (account_id, user_id, handle, is_primary)
       VALUES ($1, $2, $3, FALSE)
       RETURNING id, account_id, user_id, handle, is_primary, created_at`,
      [accountId, userId, normalized]
    );
    return formatVpaRow(inserted.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      throw new UpiSwitchError('VPA_ALREADY_EXISTS', `VPA '${normalized}' is already taken.`, 409);
    }
    throw err;
  }
}

/**
 * Atomically swaps is_primary to the specified VPA handle for its account.
 */
async function setPrimaryVpa({ userId, handle }) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  const normalized = normalizeVpa(handle);

  return withTransaction(async (client) => {
    const targetRes = await client.query(
      `SELECT id, account_id, user_id, handle, is_primary, created_at
         FROM vpa_handles
        WHERE handle = $1
        FOR UPDATE`,
      [normalized]
    );
    if (targetRes.rows.length === 0) {
      throw new UpiSwitchError('VPA_NOT_FOUND', `VPA '${normalized}' does not exist.`, 404);
    }

    const target = targetRes.rows[0];
    if (target.user_id !== userId) {
      throw new UpiSwitchError('NOT_VPA_OWNER', 'You do not own this VPA handle.', 403);
    }
    if (target.is_primary) {
      return formatVpaRow(target);
    }

    await client.query(
      `UPDATE vpa_handles
          SET is_primary = FALSE
        WHERE account_id = $1 AND is_primary = TRUE`,
      [target.account_id]
    );

    const updated = await client.query(
      `UPDATE vpa_handles
          SET is_primary = TRUE
        WHERE id = $1
        RETURNING id, account_id, user_id, handle, is_primary, created_at`,
      [target.id]
    );

    return formatVpaRow(updated.rows[0]);
  });
}

async function listUserVpas(userId) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  const res = await query(
    `SELECT id, account_id, user_id, handle, is_primary, created_at
       FROM vpa_handles
      WHERE user_id = $1
      ORDER BY is_primary DESC, created_at ASC`,
    [userId]
  );
  return res.rows.map(formatVpaRow);
}

/**
 * Deletes a VPA handle. Blocks deleting the primary VPA if other VPAs exist on the account.
 */
async function deleteVpa({ userId, handle }) {
  assertUuid(userId, 'INVALID_USER_ID', 'userId');
  const normalized = normalizeVpa(handle);

  return withTransaction(async (client) => {
    const targetRes = await client.query(
      `SELECT id, account_id, user_id, handle, is_primary
         FROM vpa_handles
        WHERE handle = $1
        FOR UPDATE`,
      [normalized]
    );
    if (targetRes.rows.length === 0) {
      throw new UpiSwitchError('VPA_NOT_FOUND', `VPA '${normalized}' does not exist.`, 404);
    }

    const target = targetRes.rows[0];
    if (target.user_id !== userId) {
      throw new UpiSwitchError('NOT_VPA_OWNER', 'You do not own this VPA handle.', 403);
    }

    if (target.is_primary) {
      const othersRes = await client.query(
        `SELECT COUNT(*)::INT AS other_count
           FROM vpa_handles
          WHERE account_id = $1 AND id <> $2`,
        [target.account_id, target.id]
      );
      if (othersRes.rows[0].other_count > 0) {
        throw new UpiSwitchError(
          'CANNOT_DELETE_PRIMARY_VPA',
          'Cannot delete primary VPA while other VPAs exist. Set another primary VPA first.',
          422
        );
      }
    }

    await client.query(`DELETE FROM vpa_handles WHERE id = $1`, [target.id]);
    return { deleted: true, handle: normalized };
  });
}

/**
 * Resolves a VPA handle to an active account.
 */
async function resolveVpa(handle) {
  const normalized = normalizeVpa(handle);

  const res = await query(
    `SELECT vh.id, vh.account_id, vh.user_id, vh.handle, vh.is_primary,
            a.status AS account_status, a.type AS account_type
       FROM vpa_handles vh
       JOIN accounts a ON a.id = vh.account_id
      WHERE vh.handle = $1`,
    [normalized]
  );

  if (res.rows.length === 0) {
    throw new UpiSwitchError('VPA_NOT_FOUND', `VPA '${normalized}' does not exist.`, 404);
  }

  const row = res.rows[0];
  if (row.account_status !== 'ACTIVE') {
    throw new UpiSwitchError(
      'ACCOUNT_FROZEN',
      `Account for VPA '${normalized}' is not active (${row.account_status}).`,
      403
    );
  }

  return {
    accountId: row.account_id,
    userId: row.user_id,
    handle: row.handle,
    accountStatus: row.account_status,
    accountType: row.account_type,
  };
}

/**
 * Resolves a receiver by phone number (requires Role 2's users.phone column).
 */
async function resolveByPhone(phone) {
  if (typeof phone !== 'string') {
    throw new UpiSwitchError('INVALID_PHONE', 'Phone number must be a string.', 400);
  }
  const normalizedPhone = phone.trim().replace(/[\s-]/g, '');
  if (!PHONE_REGEX.test(normalizedPhone)) {
    throw new UpiSwitchError('INVALID_PHONE', 'Phone number must contain 10-15 digits.', 400);
  }

  let userRes;
  try {
    userRes = await query(`SELECT id FROM users WHERE phone = $1`, [normalizedPhone]);
  } catch (err) {
    if (err.code === '42703') {
      throw new UpiSwitchError(
        'PHONE_RESOLUTION_UNAVAILABLE',
        'Phone directory requires Role 2 users.phone column.',
        501
      );
    }
    throw err;
  }

  if (userRes.rows.length === 0) {
    throw new UpiSwitchError('USER_NOT_FOUND', 'No user found for that phone number.', 404);
  }

  const targetUserId = userRes.rows[0].id;
  const acctRes = await query(
    `SELECT a.id AS account_id, a.user_id, a.status AS account_status, a.type AS account_type,
            vh.handle
       FROM accounts a
       LEFT JOIN vpa_handles vh ON vh.account_id = a.id AND vh.is_primary = TRUE
      WHERE a.user_id = $1
        AND a.type IN ('USER_SAVINGS', 'MERCHANT_CURRENT')
      ORDER BY CASE WHEN a.type = 'USER_SAVINGS' THEN 0 ELSE 1 END, a.created_at ASC
      LIMIT 1`,
    [targetUserId]
  );

  if (acctRes.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Recipient does not have an eligible account.', 404);
  }

  const row = acctRes.rows[0];
  if (row.account_status !== 'ACTIVE') {
    throw new UpiSwitchError(
      'ACCOUNT_FROZEN',
      `Recipient account is not active (${row.account_status}).`,
      403
    );
  }

  return {
    accountId: row.account_id,
    userId: row.user_id,
    handle: row.handle || null,
    accountStatus: row.account_status,
    accountType: row.account_type,
  };
}

/**
 * Resolves a receiver directly by account UUID.
 */
async function resolveByAccountId(accountId) {
  assertUuid(accountId, 'INVALID_ACCOUNT_ID', 'accountId');

  const res = await query(
    `SELECT a.id AS account_id, a.user_id, a.status AS account_status, a.type AS account_type,
            vh.handle
       FROM accounts a
       LEFT JOIN vpa_handles vh ON vh.account_id = a.id AND vh.is_primary = TRUE
      WHERE a.id = $1`,
    [accountId]
  );

  if (res.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Recipient account not found.', 404);
  }

  const row = res.rows[0];
  if (row.account_status !== 'ACTIVE') {
    throw new UpiSwitchError(
      'ACCOUNT_FROZEN',
      `Recipient account is not active (${row.account_status}).`,
      403
    );
  }

  return {
    accountId: row.account_id,
    userId: row.user_id,
    handle: row.handle || null,
    accountStatus: row.account_status,
    accountType: row.account_type,
  };
}

module.exports = {
  normalizeVpa,
  createDefaultVpa,
  addSecondaryVpa,
  setPrimaryVpa,
  listUserVpas,
  deleteVpa,
  resolveVpa,
  resolveByPhone,
  resolveByAccountId,
};
