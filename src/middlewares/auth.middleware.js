'use strict';

const jwt = require('jsonwebtoken');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getAccessSecret() {
  if (process.env.JWT_ACCESS_SECRET) {
    return process.env.JWT_ACCESS_SECRET;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_ACCESS_SECRET is required in production.');
  }
  return 'dev_jwt_access_secret_only';
}

function unauthorized(res, message = 'Authentication required.') {
  return res.status(401).json({
    error: { code: 'UNAUTHORIZED', message },
  });
}

/**
 * Verifies Bearer JWT access token and attaches req.user = { id, role, phone }.
 * Rejects missing, expired, or forged tokens with 401 UNAUTHORIZED (Edge Cases L3, L4, L5).
 */
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') {
    return unauthorized(res, 'Missing Authorization header.');
  }

  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return unauthorized(res, 'Authorization header must use Bearer <token> format.');
  }

  const token = match[1];
  let secret;
  try {
    secret = getAccessSecret();
  } catch (err) {
    return next(err);
  }

  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    const userId = payload.sub || payload.id;

    if (!userId || !UUID_REGEX.test(userId) || !payload.role || payload.type !== 'access') {
      return unauthorized(res, 'Invalid access token claims.');
    }

    req.user = {
      id: userId,
      role: payload.role,
      phone: payload.phone || null,
    };
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return unauthorized(res, 'Access token has expired.');
    }
    return unauthorized(res, 'Invalid or forged access token.');
  }
}

/**
 * Enforces RBAC by checking req.user.role against allowedRoles (Edge Cases C7, L1, L2).
 */
function requireRole(...allowedRoles) {
  const allowed = new Set(allowedRoles.map((r) => String(r).toUpperCase()));
  return (req, res, next) => {
    if (!req.user || !req.user.role || !allowed.has(String(req.user.role).toUpperCase())) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: `Access denied. Required role: ${Array.from(allowed).join(' or ')}.`,
        },
      });
    }
    return next();
  };
}

module.exports = {
  authMiddleware,
  authenticate: authMiddleware,
  requireRole,
};
