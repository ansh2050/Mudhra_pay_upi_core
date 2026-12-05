'use strict';

const { query } = require('../../config/db');

const DEFAULT_COLLECT_INTERVAL_MS = Number(process.env.COLLECT_EXPIRY_INTERVAL_MS) || 60 * 1000;

let collectTimer = null;

/**
 * Transitions expired PENDING collect_requests to EXPIRED.
 */
async function expireStaleCollectRequests() {
  const res = await query(
    `UPDATE collect_requests
        SET status = 'EXPIRED',
            updated_at = CURRENT_TIMESTAMP
      WHERE status = 'PENDING'
        AND expires_at <= CURRENT_TIMESTAMP
      RETURNING id`
  );

  return {
    expiredCount: res.rowCount,
    expiredIds: res.rows.map((r) => r.id),
  };
}

function startCollectWorker(intervalMs = DEFAULT_COLLECT_INTERVAL_MS) {
  if (collectTimer) {
    return collectTimer;
  }

  collectTimer = setInterval(async () => {
    try {
      await expireStaleCollectRequests();
    } catch (err) {
      console.error('[WORKER:collect-expiry] Background run failed:', err.message);
    }
  }, intervalMs);

  if (typeof collectTimer.unref === 'function') {
    collectTimer.unref();
  }

  return collectTimer;
}

function stopCollectWorker() {
  if (collectTimer) {
    clearInterval(collectTimer);
    collectTimer = null;
  }
}

module.exports = {
  expireStaleCollectRequests,
  startCollectWorker,
  stopCollectWorker,
};
