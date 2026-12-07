# Mudhra_Pay Core — Double-Entry Banking, UPI Switch & Fintech Console

A high-integrity financial backend and React split-view frontend replicating the core mechanics of an Indian UPI TPAP/Switch and Core Banking Ledger.

## Architecture Pillars
- **`src/modules/ledger-core`**: Append-only double-entry bookkeeping, pessimistic row locking (`SELECT ... FOR NO KEY UPDATE`), idempotency middleware, and on-demand drift reconciliation.
- **`src/modules/identity`**: User authentication, JWT access (15m) + one-time refresh token rotation (7d), 2FA 6-digit UPI MPIN vault (3-strike 24h lockout), account lifecycle, RBAC (`CUSTOMER`, `MERCHANT`, `ADMIN`), and append-only `audit_logs`.
- **`src/modules/upi-switch`**: VPA (`@mudhra`) directory resolution, HMAC-SHA256 signed dynamic QR codes, P2P & Collect payment intents, cursor-paginated statements, and Merchant Studio refunds.
- **`frontend/`**: React + Vite + Tailwind CSS + Lucide Icons app featuring a mobile UPI stage alongside a collapsible **Core Banking & Ledger X-Ray Drawer** (live `Idempotency-Key` telemetry, double-entry `DEBIT`/`CREDIT` edge visualizer, and 5× concurrency race-condition simulator).

## Quick Start (Backend + Frontend Together)

1. **Start PostgreSQL 15 & run migrations:**
   ```bash
   docker compose up -d
   npm run migrate
   npm run seed
   ```

2. **Install frontend dependencies (first time only):**
   ```bash
   npm --prefix frontend install
   ```

3. **Run backend (`http://localhost:4000`, or `PORT` from `.env`) + frontend (`http://localhost:5173`) together:**
   ```bash
   npm run dev:all
   ```

4. **Build frontend for production:**
   ```bash
   npm --prefix frontend run build
   ```

## Verification Suites
```bash
npx jest --runInBand
npm run verify
node scripts/test-role2-identity.js
```
