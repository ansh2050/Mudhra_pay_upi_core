'use strict';

const crypto = require('crypto');
const { query } = require('../../config/db');
const ledgerService = require('../ledger-core/ledger.service');
const { UpiSwitchError } = require('./upi.errors');
const { normalizeVpa, resolveVpa } = require('./vpa.service');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NOTE_LENGTH = 500;

function getHmacSecret() {
  if (process.env.QR_HMAC_SECRET) {
    return process.env.QR_HMAC_SECRET;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new UpiSwitchError('CONFIG_ERROR', 'QR_HMAC_SECRET is required in production.', 500);
  }
  return 'dev_qr_hmac_secret_mudhra_pay';
}

function buildCanonicalPayload({ merchantVpa, amountPaise, orderRef, expiresAtUnix }) {
  return `pa=${merchantVpa}&am=${amountPaise.toString()}&tr=${orderRef}&exp=${expiresAtUnix}`;
}

function signCanonicalPayload(params) {
  const canonical = buildCanonicalPayload(params);
  return crypto.createHmac('sha256', getHmacSecret()).update(canonical).digest('hex');
}

function parsePositivePaise(value) {
  const parsed = ledgerService.parseAmountPaise(value);
  if (parsed === null || parsed <= 0n) {
    throw new UpiSwitchError('INVALID_AMOUNT', 'Amount must be a positive integer in paise.', 400);
  }
  return parsed;
}

/**
 * Fetches the user's primary VPA and builds a static personal payment URI.
 */
async function generatePersonalQr({ userId }) {
  if (!userId || !UUID_REGEX.test(userId)) {
    throw new UpiSwitchError('INVALID_USER_ID', 'userId must be a valid UUID.', 400);
  }

  const res = await query(
    `SELECT vh.handle, vh.account_id, a.status AS account_status
       FROM vpa_handles vh
       JOIN accounts a ON a.id = vh.account_id
      WHERE vh.user_id = $1
      ORDER BY vh.is_primary DESC, vh.created_at ASC
      LIMIT 1`,
    [userId]
  );

  if (res.rows.length === 0) {
    throw new UpiSwitchError('VPA_NOT_FOUND', 'User does not have a registered VPA.', 404);
  }

  const row = res.rows[0];
  if (row.account_status !== 'ACTIVE') {
    throw new UpiSwitchError('ACCOUNT_FROZEN', `Account is not active (${row.account_status}).`, 403);
  }

  return {
    upiUri: `mudhra://pay?pa=${encodeURIComponent(row.handle)}&mode=STATIC`,
    vpa: row.handle,
    accountId: row.account_id,
    mode: 'STATIC',
  };
}

/**
 * Generates an HMAC-SHA256 signed dynamic merchant QR backed by qr_orders.
 */
async function generateMerchantDynamicQr({
  merchantUserId,
  merchantAccountId,
  amountPaise,
  orderRef,
  note = null,
  expiresInMinutes = 15,
}) {
  if (!merchantUserId || !UUID_REGEX.test(merchantUserId)) {
    throw new UpiSwitchError('INVALID_USER_ID', 'merchantUserId must be a valid UUID.', 400);
  }
  if (!merchantAccountId || !UUID_REGEX.test(merchantAccountId)) {
    throw new UpiSwitchError('INVALID_ACCOUNT_ID', 'merchantAccountId must be a valid UUID.', 400);
  }

  const amount = parsePositivePaise(amountPaise);

  if (typeof orderRef !== 'string' || !orderRef.trim() || orderRef.trim().length > 100) {
    throw new UpiSwitchError('INVALID_ORDER_REF', 'orderRef must be a non-empty string up to 100 chars.', 400);
  }
  const cleanOrderRef = orderRef.trim();

  if (note !== null && (typeof note !== 'string' || note.length > MAX_NOTE_LENGTH)) {
    throw new UpiSwitchError('INVALID_NOTE', `note must be a string up to ${MAX_NOTE_LENGTH} characters.`, 400);
  }

  const ttlMinutes = Number(expiresInMinutes);
  if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0 || ttlMinutes > 1440) {
    throw new UpiSwitchError('INVALID_EXPIRY', 'expiresInMinutes must be between 1 and 1440.', 400);
  }

  const acctRes = await query(
    `SELECT a.id, a.user_id, a.type, a.status, vh.handle AS merchant_vpa
       FROM accounts a
       LEFT JOIN vpa_handles vh ON vh.account_id = a.id
      WHERE a.id = $1
      ORDER BY vh.is_primary DESC NULLS LAST, vh.created_at ASC NULLS LAST
      LIMIT 1`,
    [merchantAccountId]
  );

  if (acctRes.rows.length === 0) {
    throw new UpiSwitchError('ACCOUNT_NOT_FOUND', 'Merchant account not found.', 404);
  }
  const acct = acctRes.rows[0];
  if (acct.user_id !== merchantUserId) {
    throw new UpiSwitchError('NOT_ACCOUNT_OWNER', 'You do not own this merchant account.', 403);
  }
  if (acct.type !== 'MERCHANT_CURRENT') {
    throw new UpiSwitchError(
      'INVALID_MERCHANT_ACCOUNT',
      'Dynamic merchant QR requires a MERCHANT_CURRENT account.',
      403
    );
  }
  if (acct.status !== 'ACTIVE') {
    throw new UpiSwitchError('ACCOUNT_FROZEN', `Merchant account is not active (${acct.status}).`, 403);
  }
  if (!acct.merchant_vpa) {
    throw new UpiSwitchError('VPA_NOT_FOUND', 'Merchant account does not have a registered VPA.', 404);
  }

  const expiresAt = new Date(Date.now() + Math.floor(ttlMinutes * 60 * 1000));
  const expiresAtUnix = Math.floor(expiresAt.getTime() / 1000);

  try {
    await query(
      `INSERT INTO qr_orders
         (order_ref, merchant_user_id, merchant_account_id, merchant_vpa, amount_paise, note, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7)`,
      [
        cleanOrderRef,
        merchantUserId,
        merchantAccountId,
        acct.merchant_vpa,
        amount.toString(),
        note,
        expiresAt.toISOString(),
      ]
    );
  } catch (err) {
    if (err.code === '23505') {
      throw new UpiSwitchError('DUPLICATE_ORDER_REF', `Order ref '${cleanOrderRef}' already exists.`, 409);
    }
    throw err;
  }

  const signature = signCanonicalPayload({
    merchantVpa: acct.merchant_vpa,
    amountPaise: amount,
    orderRef: cleanOrderRef,
    expiresAtUnix,
  });

  const params = new URLSearchParams({
    pa: acct.merchant_vpa,
    am: amount.toString(),
    tr: cleanOrderRef,
    exp: String(expiresAtUnix),
    mode: 'DYNAMIC',
    sig: signature,
  });
  if (note) {
    params.set('tn', note);
  }

  return {
    orderRef: cleanOrderRef,
    merchantVpa: acct.merchant_vpa,
    merchantAccountId,
    amountPaise: amount.toString(),
    upiUri: `mudhra://pay?${params.toString()}`,
    signature,
    expiresAt: expiresAt.toISOString(),
    mode: 'DYNAMIC',
  };
}

/**
 * Parses and cryptographically verifies a Mudhra UPI QR URI.
 */
async function verifyQrPayload({ upiUri }) {
  if (typeof upiUri !== 'string' || !upiUri.trim()) {
    throw new UpiSwitchError('INVALID_QR_URI', 'upiUri must be a non-empty string.', 400);
  }

  let parsed;
  try {
    parsed = new URL(upiUri.trim());
  } catch {
    throw new UpiSwitchError('INVALID_QR_URI', 'Malformed QR URI.', 400);
  }

  if (parsed.protocol !== 'mudhra:' || parsed.hostname !== 'pay') {
    throw new UpiSwitchError('INVALID_QR_URI', 'QR URI must use mudhra://pay scheme.', 400);
  }

  const sp = parsed.searchParams;
  const rawPa = sp.get('pa');
  const rawAm = sp.get('am');
  const rawTr = sp.get('tr');
  const rawExp = sp.get('exp');
  const rawSig = sp.get('sig');
  const rawMode = sp.get('mode');
  const rawTn = sp.get('tn');

  if (!rawPa) {
    throw new UpiSwitchError('INVALID_QR_URI', 'QR URI is missing payee VPA (pa).', 400);
  }

  const mode = (rawMode || (rawTr || rawExp || rawSig ? 'DYNAMIC' : 'STATIC')).toUpperCase();
  if (mode !== 'STATIC' && mode !== 'DYNAMIC') {
    throw new UpiSwitchError('INVALID_QR_MODE', `Unsupported QR mode: ${mode}`, 400);
  }

  if (mode === 'STATIC') {
    const resolved = await resolveVpa(rawPa);
    const amount = rawAm !== null ? parsePositivePaise(rawAm) : null;
    return {
      mode: 'STATIC',
      merchantVpa: resolved.handle,
      accountId: resolved.accountId,
      userId: resolved.userId,
      accountType: resolved.accountType,
      amountPaise: amount ? amount.toString() : null,
      orderRef: null,
      note: rawTn || null,
      expiresAt: null,
    };
  }

  // DYNAMIC QR verification
  if (!rawSig || !rawSig.trim()) {
    throw new UpiSwitchError('UNSIGNED_QR', 'Dynamic QR is missing HMAC signature.', 400);
  }
  if (!rawAm || !rawTr || !rawExp) {
    throw new UpiSwitchError(
      'INVALID_QR_URI',
      'Dynamic QR requires pa, am, tr, exp, and sig parameters.',
      400
    );
  }

  const expUnix = Number(rawExp);
  if (!Number.isSafeInteger(expUnix) || expUnix <= 0) {
    throw new UpiSwitchError('INVALID_QR_URI', 'Dynamic QR has invalid exp timestamp.', 400);
  }

  const normalizedPa = normalizeVpa(rawPa);
  const amount = parsePositivePaise(rawAm);

  // Constant-time HMAC verification BEFORE expiry or DB lookup?
  // Wait: Edge Case F5 checks expired QR -> 410 QR_EXPIRED; Edge Case F1/F2/F6/F7 checks invalid sig -> 401.
  // Checking signature first blocks forged expired QRs, while valid expired QRs hit 410 QR_EXPIRED!
  const expectedSig = signCanonicalPayload({
    merchantVpa: normalizedPa,
    amountPaise: amount,
    orderRef: rawTr,
    expiresAtUnix: expUnix,
  });

  const providedBuf = Buffer.from(rawSig.trim(), 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new UpiSwitchError('INVALID_QR_SIGNATURE', 'QR signature verification failed.', 401);
  }

  if (expUnix <= Math.floor(Date.now() / 1000)) {
    throw new UpiSwitchError('QR_EXPIRED', 'Dynamic QR code has expired.', 410);
  }

  const resolved = await resolveVpa(normalizedPa);

  return {
    mode: 'DYNAMIC',
    merchantVpa: resolved.handle,
    accountId: resolved.accountId,
    userId: resolved.userId,
    accountType: resolved.accountType,
    amountPaise: amount.toString(),
    orderRef: rawTr,
    note: rawTn || null,
    expiresAt: new Date(expUnix * 1000).toISOString(),
  };
}

module.exports = {
  generatePersonalQr,
  generateMerchantDynamicQr,
  verifyQrPayload,
  buildCanonicalPayload,
};
