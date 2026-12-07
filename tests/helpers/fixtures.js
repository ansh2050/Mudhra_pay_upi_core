'use strict';

// ADAPT THIS FILE to your schema. It is the only place tests touch table columns.
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { query } = require('../../src/config/db');

const TEST_MPIN = '123456';
let cachedTestHash = null;
async function getTestHash() {
  if (!cachedTestHash) {
    cachedTestHash = await bcrypt.hash(TEST_MPIN, 4);
  }
  return cachedTestHash;
}

function signAuthToken({ userId, role = 'CUSTOMER', phone = '9876543210' }) {
  const secret = process.env.JWT_ACCESS_SECRET || 'dev_jwt_access_secret_only';
  return jwt.sign(
    { sub: userId, role, phone, type: 'access' },
    secret,
    { algorithm: 'HS256', expiresIn: '15m' }
  );
}

async function createUser(id = crypto.randomUUID(), role = 'CUSTOMER') {
  const hash = await getTestHash();
  for (let i = 0; i < 10; i++) {
    const uniquePhone = `9${String(crypto.randomInt(100000000, 999999999))}`;
    try {
      await query(
        `INSERT INTO users (id, full_name, phone, password_hash, mpin_hash, role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, `Test User ${id.slice(0, 8)}`, uniquePhone, hash, hash, role]
      );
      return id;
    } catch (err) {
      if (err.code === '23505' && err.constraint && err.constraint.includes('phone')) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to generate unique phone for test user.');
}

async function createAccount({ type = 'USER_SAVINGS', balance = 0n, status = 'ACTIVE', userId, role } = {}) {
  const effectiveRole = role || (type === 'MERCHANT_CURRENT' ? 'MERCHANT' : 'CUSTOMER');
  const owner = userId || (await createUser(crypto.randomUUID(), effectiveRole));
  const id = crypto.randomUUID();
  // ADAPT: if only ONE vault may exist, reuse the seeded vault instead of creating a new one.
  await query(
    `INSERT INTO accounts (id, user_id, type, cached_balance_paise, status) VALUES ($1, $2, $3, $4, $5)`,
    [id, owner, type, balance.toString(), status]
  );
  return { id, userId: owner, role: effectiveRole };
}

async function createIdempotencyKeyRow(userId) {
  const r = await query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash, status)
     VALUES ($1, $2, $3, 'IN_PROGRESS') RETURNING id`,
    [userId, crypto.randomUUID(), 'a'.repeat(64)]
  );
  return r.rows[0].id;
}

module.exports = {
  TEST_MPIN,
  signAuthToken,
  createUser,
  createAccount,
  createIdempotencyKeyRow,
};
