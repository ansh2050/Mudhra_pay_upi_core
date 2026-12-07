const STORAGE_KEY = 'mudhra_pay_session_v1';
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

let telemetryListener = null;
let sessionChangeListener = null;
let refreshPromise = null;

export function setTelemetryListener(fn) {
  telemetryListener = fn;
}

export function setSessionChangeListener(fn) {
  sessionChangeListener = fn;
}

export function getStoredSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredSession(session) {
  if (!session) {
    localStorage.removeItem(STORAGE_KEY);
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  }
  if (sessionChangeListener) {
    sessionChangeListener(session);
  }
}

export function clearStoredSession() {
  saveStoredSession(null);
}

export class ApiError extends Error {
  constructor({ status, code, message, details, idempotencyKey, replayed }) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'REQUEST_FAILED';
    this.details = details;
    this.idempotencyKey = idempotencyKey || null;
    this.replayed = Boolean(replayed);
  }
}

async function performRefresh() {
  const current = getStoredSession();
  if (!current?.tokens?.refreshToken) {
    clearStoredSession();
    return null;
  }

  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: current.tokens.refreshToken }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.tokens) {
          clearStoredSession();
          return null;
        }
        const updated = { ...current, tokens: data.tokens };
        saveStoredSession(updated);
        return updated;
      } catch {
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }

  return refreshPromise;
}

function redactSecrets(body) {
  if (!body || typeof body !== 'object') return body;
  const copy = { ...body };
  for (const key of ['password', 'currentPassword', 'mpin', 'newMpin']) {
    if (key in copy && copy[key]) copy[key] = '••••••';
  }
  return copy;
}

export async function apiRequest(
  method,
  path,
  { body, idempotencyKey = null, skipAuth = false, silentTelemetry = false, _retried = false } = {}
) {
  const startedAt = performance.now();
  const session = getStoredSession();
  const headers = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!skipAuth && session?.tokens?.accessToken) {
    headers.Authorization = `Bearer ${session.tokens.accessToken}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const replayed = res.headers.get('x-idempotent-replayed') === 'true';
  const durationMs = Math.round(performance.now() - startedAt);

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  const errCode = data?.error?.code;

  // Silent 401 refresh ONLY for expired/missing JWT (never for INVALID_MPIN or auth endpoints)
  if (
    res.status === 401 &&
    errCode === 'UNAUTHORIZED' &&
    !_retried &&
    !skipAuth &&
    !path.startsWith('/api/v1/auth/login') &&
    !path.startsWith('/api/v1/auth/refresh')
  ) {
    const refreshed = await performRefresh();
    if (refreshed?.tokens?.accessToken) {
      return apiRequest(method, path, { body, idempotencyKey, skipAuth, silentTelemetry, _retried: true });
    }
  }

  const journalId =
    data?.journalId ||
    data?.transfer?.journalId ||
    data?.initialDepositJournalId ||
    null;

  if (telemetryListener && !silentTelemetry) {
    telemetryListener({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      method,
      path,
      status: res.status,
      ok: res.ok,
      durationMs,
      idempotencyKey,
      replayed,
      journalId,
      errorCode: errCode || null,
      errorMessage: data?.error?.message || null,
      requestBody: redactSecrets(body),
      responseBody: data,
    });
  }

  if (!res.ok) {
    throw new ApiError({
      status: res.status,
      code: errCode || 'HTTP_ERROR',
      message: data?.error?.message || `Request failed with status ${res.status}`,
      details: data?.error?.details,
      idempotencyKey,
      replayed,
    });
  }

  return { data, status: res.status, replayed, idempotencyKey, durationMs };
}

export const api = {
  auth: {
    register: (payload) => apiRequest('POST', '/api/v1/auth/register', { body: payload, skipAuth: true }),
    login: (payload) => apiRequest('POST', '/api/v1/auth/login', { body: payload, skipAuth: true }),
    refresh: (refreshToken) =>
      apiRequest('POST', '/api/v1/auth/refresh', { body: { refreshToken }, skipAuth: true }),
    logout: (refreshToken) => apiRequest('POST', '/api/v1/auth/logout', { body: { refreshToken } }),
    resetMpin: (payload) => apiRequest('POST', '/api/v1/auth/reset-mpin', { body: payload }),
  },
  accounts: {
    list: () => apiRequest('GET', '/api/v1/accounts', { silentTelemetry: true }),
    getBalance: (id) => apiRequest('GET', `/api/v1/accounts/${id}/balance`, { silentTelemetry: true }),
    freeze: (id, payload) => apiRequest('POST', `/api/v1/accounts/${id}/freeze`, { body: payload }),
    unfreeze: (id, payload) => apiRequest('POST', `/api/v1/accounts/${id}/unfreeze`, { body: payload }),
    resolveDirectory: ({ handle, phone }) => {
      const qs = new URLSearchParams();
      if (handle) qs.set('handle', handle);
      if (phone) qs.set('phone', phone);
      return apiRequest('GET', `/api/v1/directory/resolve?${qs.toString()}`);
    },
  },
  vpa: {
    list: () => apiRequest('GET', '/api/v1/vpa', { silentTelemetry: true }),
    create: (payload) => apiRequest('POST', '/api/v1/vpa', { body: payload }),
    setPrimary: (handle) => apiRequest('PATCH', '/api/v1/vpa/primary', { body: { handle } }),
    remove: (handle) => apiRequest('DELETE', `/api/v1/vpa/${encodeURIComponent(handle)}`),
    resolve: (handle) => apiRequest('GET', `/api/v1/vpa/resolve/${encodeURIComponent(handle)}`),
  },
  qr: {
    getPersonal: () => apiRequest('GET', '/api/v1/qr/personal', { silentTelemetry: true }),
    createMerchantDynamic: (payload) => apiRequest('POST', '/api/v1/qr/merchant/dynamic', { body: payload }),
    verify: (upiUri) => apiRequest('POST', '/api/v1/qr/verify', { body: { upiUri } }),
  },
  payments: {
    payByVpa: (payload, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', '/api/v1/payments/vpa', { body: payload, idempotencyKey }),
    payByPhone: (payload, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', '/api/v1/payments/phone', { body: payload, idempotencyKey }),
    payByAccount: (payload, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', '/api/v1/payments/account', { body: payload, idempotencyKey }),
    payByQr: (payload, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', '/api/v1/payments/qr', { body: payload, idempotencyKey }),
    getStatus: (journalId, { silentTelemetry = true } = {}) =>
      apiRequest('GET', `/api/v1/payments/${journalId}/status`, { silentTelemetry }),
  },
  collect: {
    create: (payload) => apiRequest('POST', '/api/v1/collect', { body: payload }),
    listIncoming: () => apiRequest('GET', '/api/v1/collect/incoming', { silentTelemetry: true }),
    listOutgoing: () => apiRequest('GET', '/api/v1/collect/outgoing', { silentTelemetry: true }),
    approve: (id, mpin, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', `/api/v1/collect/${id}/approve`, { body: { mpin }, idempotencyKey }),
    decline: (id) => apiRequest('POST', `/api/v1/collect/${id}/decline`),
    cancel: (id) => apiRequest('POST', `/api/v1/collect/${id}/cancel`),
  },
  statements: {
    getCursor: (accountId, params = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
      });
      return apiRequest('GET', `/api/v1/statements/${accountId}?${qs.toString()}`, { silentTelemetry: true });
    },
    getMonthly: (accountId, year, month) =>
      apiRequest('GET', `/api/v1/statements/${accountId}/monthly?year=${year}&month=${month}`, {
        silentTelemetry: true,
      }),
  },
  merchant: {
    getDashboard: (merchantAccountId) =>
      apiRequest('GET', `/api/v1/merchant/dashboard?merchantAccountId=${merchantAccountId}`, {
        silentTelemetry: true,
      }),
    issueRefund: (payload, idempotencyKey = crypto.randomUUID()) =>
      apiRequest('POST', '/api/v1/merchant/refund', { body: payload, idempotencyKey }),
  },
  admin: {
    getMetrics: () => apiRequest('GET', '/api/v1/admin/metrics', { silentTelemetry: true }),
    runReconcile: () => apiRequest('POST', '/api/v1/admin/reconcile/run'),
    getExceptions: () => apiRequest('GET', '/api/v1/admin/reconcile/exceptions', { silentTelemetry: true }),
    listUsers: (params = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
      });
      return apiRequest('GET', `/api/v1/admin/users?${qs.toString()}`, { silentTelemetry: true });
    },
    freezeAccount: (id, payload) => apiRequest('POST', `/api/v1/admin/accounts/${id}/freeze`, { body: payload }),
    listAuditLogs: (params = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== null && v !== undefined && v !== '') qs.set(k, String(v));
      });
      return apiRequest('GET', `/api/v1/admin/audit-logs?${qs.toString()}`, { silentTelemetry: true });
    },
  },
};
