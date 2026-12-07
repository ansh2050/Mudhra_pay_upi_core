# Mudhra_pay UPI Core — Live Viva Demo Guide

> **Pre-Demo Setup (1 command):**
> ```bash
> docker compose up -d && npm run dev:all
> ```
> `scripts/dev-all.js` waits for PostgreSQL, runs migrations (`000`–`004`), starts the Express backend on `:4000`, and starts the Vite React UI on `http://localhost:5173`.
> Keep the **Ledger X-Ray** drawer **OPEN** on the right side of the screen for the entire demo, and use **one browser window/profile** (because `localStorage` is shared across tabs on `http://localhost:5173`).

---

## Quick Architecture & Middleware Map

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| **Role 1: Core Ledger** | `src/modules/ledger-core/ledger.service.js` | Double-entry journals, `BigInt` paise math, `ORDER BY id ASC FOR NO KEY UPDATE` deadlock-free locking, daily ₹1,00,000 / 20-tx limits, atomic reversals |
| **Role 1: Idempotency** | `src/middlewares/idempotency.middleware.js` | SHA-256 canonical request hashing (ignoring `mpin`), `IN_PROGRESS` `409` lock, `COMPLETED`/`4xx` replay (`x-idempotent-replayed: true`), `5xx` release |
| **Role 2: Identity & Vault** | `src/modules/identity/identity.service.js` | `bcrypt` password & 6-digit MPIN hashing, JWT access (`15m`) + one-time refresh token rotation (`7d`), 3-strike 24h MPIN lockout (`C1`–`C6`), RBAC, append-only `audit_logs` |
| **Role 3: UPI Switch** | `src/modules/upi-switch/*` | `@mudhra` VPA directory, HMAC-SHA256 dynamic QR & anti-replay `qr_orders`, P2P/QR/Collect orchestration, keyset-paginated & monthly statements, merchant refunds |
| **Middleware Order** | `src/modules/upi-switch/upi.routes.js` | `authenticate` → `requireMpin` → `idempotencyMiddleware` → `controller` |

---

## Part 1: Live Browser Demo (Step-by-Step)

> **Fresh Demo Data (use unique digits if re-running):**
> - **Customer 1:** Name `Ananya Demo`, Phone `9877100001`, Email `ananya771@mudhra.in`, Password `Password@123`, MPIN `654321`
> - **Customer 2:** Name `Vikram Demo`, Phone `9877100002`, Password `Password@123`, MPIN `112233`
> - **Merchant 1:** Name `Chai Point`, Phone `9877100003`, Password `Password@123`, MPIN `223344`
> - **Admin:** Name `Mudhra Admin`, Phone `9877100004`, Password `Password@123`, MPIN `998877`

---

### Flow 1: Registration (₹10,000 Double-Entry Deposit & Default VPA) + Login

- **Where to click & what to type:**
  1. Open `http://localhost:5173/register`.
  2. Select **Customer (Savings)** → enter **Customer 1** details above → click **Register & Credit ₹10,000.00**.
  3. Note Customer 1's `@mudhra` VPA from the balance card (e.g., `ananyademo...@mudhra`), then click **Logout** (top-right).
  4. Register **Customer 2** (`CUSTOMER`, `9877100002`, `112233`) → note Customer 2's VPA → click **Logout**.
  5. Register **Merchant 1** (`MERCHANT`, `9877100003`, `223344`) → observe redirect to `/merchant` → note Merchant 1's VPA → click **Logout**.
  6. On `/login`, sign in as **Customer 1** (`9877100001` / `Password@123`).
- **What the examiner will see:**
  - Customer 1 & 2 land on `/dashboard` with **`₹10,000.00`**, status **`ACTIVE`**, and an auto-generated `@mudhra` primary VPA.
  - Merchant 1 lands on `/merchant` (**Merchant Studio**) with `Current Balance ₹10,000.00`.
  - X-Ray shows **`201 POST /api/v1/auth/register`**, and clicking the initial deposit / viewing X-Ray reveals a **`DEPOSIT`** journal with **`DEBIT -₹10,000.00`** from `SYSTEM_SETTLEMENT_VAULT` (`00000000…0010`), **`CREDIT +₹10,000.00`** to the user's account, and **`ZERO-SUM VERIFIED (Δ = ₹0.00)`**.
- **Backend tests & invariants proved:**
  - `tests/identity.test.js` → *"registration grants ₹10,000 double-entry balance, default VPA, and rejects invalid inputs"*
  - `scripts/test-role2-identity.js` → *Section 1 (Registration, Default VPA & ₹10,000 Double-Entry Balance)* & *Section 2 (Login)*
  - `migrations/001_initial_schema.sql` → `trg_enforce_zero_sum` (minimum 2 entries, credits − debits = 0 at commit)
- **What to say:**
  > *"When a user registers, we don't just set `balance = 10000` in a column—that would break accounting. Instead, `registerUser` creates the user and account in a transaction, provisions a unique `@mudhra` VPA, and calls `executeJournalTransfer` to move ₹10,000 from our `SYSTEM_SETTLEMENT_VAULT` via an immutable `DEBIT` and `CREDIT` pair, enforced at commit time by a deferred PostgreSQL constraint trigger."*

---

### Flow 2: P2P Transfer (VPA & Phone) + Double-Entry Verification

- **Where to click & what to type:**
  1. On Customer 1's `/dashboard` (**Pay UPI** tab, **VPA** mode): enter Customer 2's VPA → click **Verify** → enter **`250.00`** → Note **`Dinner split`** → click **Proceed to MPIN Authorization**.
  2. Enter MPIN **`654321`** → click **Confirm with MPIN**.
  3. On the Receipt Modal, click **Inspect Double-Entry in X-Ray**, then close the receipt (`×`).
  4. Switch the toggle from **VPA** to **Phone** → clear the input and enter **`9877100002`** → click **Verify** → enter **`50.00`** → authorize with MPIN **`654321`**.
- **What the examiner will see:**
  - **Verify** resolves Customer 2's name (`Vikram Demo`) and `ACTIVE` status via `GET /api/v1/directory/resolve`.
  - Receipt modal shows `₹250.00` settled, `Journal ID`, `Idempotency-Key`, and `Closing Balance ₹9,750.00`.
  - X-Ray displays **`P2P_TRANSFER` (`COMPLETED`)**, **`ZERO-SUM VERIFIED (Δ = ₹0.00)`**, `DEBIT EDGE -₹250.00` (`running_balance ₹9,750.00`), and `CREDIT EDGE +₹250.00` (`running_balance ₹10,250.00`).
  - After the Phone transfer (`POST /api/v1/payments/phone`), Customer 1's balance updates to **`₹9,700.00`**.
- **Backend tests & invariants proved:**
  - `tests/upi-switch.test.js` → *"HTTP VPA payment, idempotent replay, self-transfer block, wrong MPIN, and status check"*
  - `scripts/verify-ledger.js` → *Test 1: P2P Transfer*
  - `tests/ledger.test.js` → *types and serialization (BigInt paise → string JSON)*
- **What to say:**
  > *"Every payment resolves the VPA or phone number first, checks the 6-digit MPIN via `bcrypt` outside any database row lock so slow hashing never holds locks, and then settles inside `withTransaction` using `FOR NO KEY UPDATE` ordered by `account_id` ascending. Notice every rupee figure is converted to integer paise using `BigInt`—never floating point."*

---

### Flow 3: Overdraft Rejection & Self-Transfer Rejection

- **Where to click & what to type:**
  1. On **Pay UPI** (**VPA** mode): enter Customer 2's VPA → Amount **`99999.00`** → click **Proceed to MPIN Authorization** → enter MPIN **`654321`** → click **Confirm with MPIN**. Close modal (`×`).
  2. Now enter **Customer 1's own VPA** (`ananyademo...@mudhra`) → Amount **`10.00`** → click **Proceed to MPIN Authorization** → enter MPIN **`654321`** → click **Confirm with MPIN**. Close modal (`×`).
- **What the examiner will see:**
  - Overdraft attempt: red alert inside the modal and X-Ray telemetry showing **`422 INSUFFICIENT_FUNDS`** (*"Insufficient account balance to complete this transfer."*). Balance stays **`₹9,700.00`**.
  - Self-transfer attempt: **`422 SELF_TRANSFER_NOT_ALLOWED`** (*"Sender and receiver accounts cannot be the same."*).
- **Backend tests & invariants proved:**
  - `scripts/verify-ledger.js` → *Test 3: Overdraft Rejection* & *Test 4: Self-Transfer Rejection*
  - `tests/e2e-http.test.js` → *Case 8 (INSUFFICIENT_FUNDS deterministic 4xx cached by idempotency)*
  - `tests/upi-switch.test.js` → *E3: Self-transfer -> 422*
  - `migrations/001_initial_schema.sql` → `CHECK (cached_balance_paise >= 0)` DB safety net
- **What to say:**
  > *"Both overdrafts and self-transfers are blocked cleanly with HTTP 422 before writing any journal row. Even if application validation were bypassed, PostgreSQL has a `CHECK (cached_balance_paise >= 0)` constraint as a second line of defense, and deterministic 422 responses are safely finalized by our idempotency layer."*

---

### Flow 4: 3-Strike Wrong MPIN Lockout + Reset MPIN (Unfreeze)

- **Where to click & what to type:**
  1. On **Pay UPI**: enter Customer 2's VPA → Amount **`10.00`** → click **Proceed to MPIN Authorization**.
  2. Enter wrong MPIN **`000000`** → **Confirm with MPIN** **three times in a row** (do not close the modal between strikes).
  3. While still locked, enter the **correct** MPIN **`654321`** → **Confirm with MPIN**. Close modal (`×`).
  4. Click **Reset MPIN** on the Balance Card → enter login password **`Password@123`** and new MPIN **`246810`** → click **Update MPIN**.
  5. Re-submit the **`₹10.00`** transfer to Customer 2 using new MPIN **`246810`**.
- **What the examiner will see:**
  - **Strike 1:** **`401 INVALID_MPIN`** — *"Incorrect MPIN. 2 attempt(s) remaining before 24-hour lockout."*
  - **Strike 2:** **`401 INVALID_MPIN`** — *"Incorrect MPIN. 1 attempt(s) remaining before 24-hour lockout."*
  - **Strike 3:** **`403 ACCOUNT_FROZEN_MPIN_LOCKED`** — *"Incorrect MPIN. Account frozen for 24 hours until …"*.
  - In X-Ray telemetry, all 3 failed attempts show **`Fresh Execution`** (NOT cached under `Idempotency-Key`!). *(Note: refresh the page if you want to show the red `FROZEN_MPIN_LOCKED` badge on the balance card before resetting, as the modal error handler doesn't auto-call `refreshAccounts()` on failure.)*
  - Entering correct MPIN `654321` while locked returns **`403 MPIN_LOCKED`**.
  - After **Reset MPIN** (`POST /api/v1/auth/reset-mpin`), a green toast confirms *"MPIN updated and locked account unfrozen to ACTIVE"*, and the **`₹10.00`** transfer with `246810` settles (`₹9,690.00`).
- **Backend tests & invariants proved:**
  - `src/modules/upi-switch/upi.routes.js` → `authenticate → requireMpin → idempotencyMiddleware` order
  - `tests/e2e-http.test.js` → *Case 2 (wrong MPIN -> 403/401, NO `idempotency_keys` row created)*
  - `tests/identity.test.js` → *C1–C5: 3-strike MPIN lockout, C2 preservation, 24h expiry unlock, and reset-mpin*
  - `scripts/test-role2-identity.js` → *Section 3 (3-Strike MPIN Lockout & Idempotency Pre-Check)*
- **What to say:**
  > *"Notice our middleware pipeline order: `requireMpin` runs **before** `idempotencyMiddleware`. If idempotency ran first, a user who mistyped their MPIN once would get the cached 401 forever even after typing the right MPIN! Here, X-Ray proves each attempt executes freshly, locks the account on strike 3 for 24 hours, blocks even the right MPIN while locked, and unlocks immediately after password-authenticated `reset-mpin`."*

---

### Flow 5: HMAC-SHA256 Dynamic QR, Tamper Test, Payment & Anti-Replay

- **Where to click & what to type:**
  1. **Logout** → sign in as **Merchant 1** (`9877100003` / `Password@123`) on `/merchant`.
  2. Under **Dynamic Order QR Generator**, enter Amount **`150.00`**, Note **`Masala Chai`** → click **Generate Signed Dynamic QR**.
  3. Click **Tamper Amount Test (am=1)**, then click **Copy Signed URI**.
  4. **Logout** → sign in as **Customer 1** (`9877100001` / `Password@123`) → open **Scan QR** tab.
  5. Paste the copied `mudhra://pay?...` URI into the textarea → click **Verify QR Payload (HMAC-SHA256)** → click **Pay Verified QR with MPIN** → enter new MPIN **`246810`** → **Confirm with MPIN**.
  6. Close the receipt modal, paste the **same** signed URI again → click **Verify QR Payload (HMAC-SHA256)** → **Pay Verified QR with MPIN** → enter **`246810`** → **Confirm with MPIN**.
  7. Briefly click the **My QR** tab to show Customer 1's static personal QR and `@mudhra` VPA manager.
- **What the examiner will see:**
  - **Tamper Test:** Green security banner *"Tamper Blocked! Server returned `INVALID_QR_SIGNATURE`: QR signature verification failed"* (`401` in X-Ray).
  - **Valid QR Verify:** **`VALID HMAC-SHA256`**, `Signed Order Amount: ₹150.00`.
  - **QR Payment:** `201 POST /api/v1/payments/qr` → X-Ray shows **`QR_MERCHANT_PAY`** (`₹9,690.00` → **`₹9,540.00`**).
  - **Second Pay Attempt (Anti-Replay):** Rejected with **`422 QR_ORDER_ALREADY_PAID`** (*"This dynamic QR order has already been paid."*).
- **Backend tests & invariants proved:**
  - `tests/upi-switch.test.js` → *F1–F7 (tampered amount/payee, missing/truncated sig via `crypto.timingSafeEqual`, expired QR `410`, F4 atomic `qr_orders` `ACTIVE → PAID` claim blocking double-pay)*
- **What to say:**
  > *"Dynamic QRs are signed with HMAC-SHA256 over the canonical `pa`, `am`, `tr`, and `exp` parameters and verified with `crypto.timingSafeEqual`, so changing ₹150 to 1 paisa fails immediately with 401. Even if a valid signed QR is scanned twice, `payByQr` atomically claims `qr_orders` with `UPDATE ... WHERE status = 'ACTIVE' RETURNING` so a dynamic order can only ever be paid once."*

---

### Flow 6: Collect Request ("Request Money") → Approve & Decline

- **Where to click & what to type:**
  1. **Logout** → sign in as **Customer 2** (`9877100002` / `Password@123`) → click **Request** tab.
  2. Request #1: Payer VPA = **Customer 1's VPA**, Amount **`100.00`**, Note **`Rent share`** → **Send Collect Request**.
  3. Request #2: Payer VPA = **Customer 1's VPA**, Amount **`20.00`**, Note **`Snacks`** → **Send Collect Request**.
  4. **Logout** → sign in as **Customer 1** (`9877100001` / `Password@123`).
  5. In the amber **Incoming Money Requests (2)** banner:
     - Click **Approve (MPIN)** on `₹100.00` (`Rent share`) → enter MPIN **`246810`** → **Confirm with MPIN** → close receipt.
     - Click **Decline** on `₹20.00` (`Snacks`).
- **What the examiner will see:**
  - Live 15-minute countdown badges on both incoming requests.
  - Approval settles via **`COLLECT_TRANSFER`** (`200 POST /api/v1/collect/:id/approve`), dropping Customer 1's balance from `₹9,540.00` to **`₹9,440.00`**.
  - Decline removes the second banner card (`200 POST /api/v1/collect/:id/decline`) with no ledger movement.
- **Backend tests & invariants proved:**
  - `tests/upi-switch.test.js` → *I1–I6: collect lifecycle, concurrent double-approve/cancel races (`FOR NO KEY UPDATE`), decline, and expiry worker*
  - `migrations/004_upi_switch_schema.sql` & `src/modules/upi-switch/collect.worker.js`
- **What to say:**
  > *"Collect requests have a strict state machine (`PENDING` → `APPROVED` / `DECLINED` / `CANCELLED` / `EXPIRED`) with a 15-minute TTL enforced by a background worker. Approval verifies the payer's MPIN outside the lock, atomically transitions `PENDING → APPROVED` under `FOR NO KEY UPDATE` to prevent double-approval or cancel-vs-approve races, and delegates settlement to Role 1 as `COLLECT_TRANSFER`."*

---

### Flow 7: Passbook Statements, Merchant Refund & RBAC / Admin Reconciliation

- **Where to click & what to type:**
  1. Still on Customer 1's `/dashboard`, click **Passbook** tab → toggle **Credits** / **Debits** / **All** → type **`Masala`** in the search box → click the `-₹150.00` row.
  2. *(RBAC Proof)* **Logout**? No—while still logged in as **Customer 1**, manually navigate to `http://localhost:5173/merchant` in the address bar (or check RBAC). Then return to `/login`.
  3. **Logout** → sign in as **Merchant 1** (`9877100003` / `Password@123`) → on `/merchant`, inspect Today's Sales (`₹150.00`) and Received Payments → click **Issue Full Refund** next to `Masala Chai`.
  4. **Logout** → go to `/register` → register **Admin** (`ADMIN`, `9877100004`, `Password@123`, MPIN `998877`) → lands on `/admin`.
  5. Click **Run On-Demand Reconciliation**, scroll through **Users & Account Freeze Controls** and **Append-Only Security Audit Logs**.
- **What the examiner will see:**
  - **Passbook:** Keyset/cursor-paginated ledger entries (`ORDER BY created_at DESC, id DESC`), each showing exact post-tx `runningBalancePaise`; clicking a row opens its journal in X-Ray.
  - **RBAC on `/merchant` as `CUSTOMER`:** Blocked with **"Merchant Role Required — Current role is CUSTOMER"**.
  - **Merchant Refund:** `201 POST /api/v1/merchant/refund` creates an immutable **`REVERSAL`** journal in X-Ray (Merchant balance `₹10,150.00` → **`₹10,000.00`**, Customer 1 `₹9,440.00` → **`₹9,590.00`**), original payment marked **`REVERSED`**, and refund button disabled as **`Reversed`**.
  - **Admin Console (`/admin`):** Live `pg.Pool` metrics, **`Global Zero-Sum ₹0.00`**, **`Unresolved Drift 0`**, Reconciliation scan (`new drift detected: 0`), and append-only audit events (`MPIN_FAILED`, `MPIN_LOCKOUT_FREEZE`, `MPIN_RESET`, `USER_REGISTERED`).
- **Backend tests & invariants proved:**
  - `tests/upi-switch.test.js` → *cursor statements, monthly summary, merchant dashboard, and merchant refund*
  - `tests/ledger.test.js` → *reversals (reverse once OK; twice → `ALREADY_REVERSED`; reversing a reversal → `CANNOT_REVERSE_REVERSAL`)*
  - `tests/identity.test.js` & `scripts/test-role2-identity.js` → *RBAC (`L1`–`L2`, `C7`) and audit log immutability*
- **What to say:**
  > *"Passbook queries use keyset cursor pagination on `(created_at DESC, id DESC)` so performance stays O(1) at scale rather than `OFFSET` scanning. Refunds never delete or edit the original transaction—they append an inverse `REVERSAL` journal guarded by a unique constraint on `reversal_of_id`, and our Admin Reconciliation scans every account's `cached_balance_paise` against `SUM(ledger_entries)` to prove zero drift."*

---

### Flow 8: Idempotency Replay & 5× Concurrency Race Simulation

- **Where to click & what to type:**
  1. **Logout** → sign in as **Customer 1** (`9877100001` / `Password@123`).
  2. **Part A (5× Concurrent Double-Tap):** On **Pay UPI**, enter Customer 2's VPA → Amount **`10.00`** → **Proceed to MPIN Authorization** → enter MPIN **`246810`** → keep **`5× Same Key`** selected → click **Simulate Double-Tap / Race Condition (5×)**.
  3. **Part B (Receipt Replay + DevTools Network Proof):** Start another **`₹10.00`** VPA payment to Customer 2 → enter MPIN **`246810`** → click **Confirm with MPIN**.
  4. On the Receipt Modal, open Chrome DevTools (`Cmd+Option+I` → **Network** tab), then click **Replay Same Idempotency-Key (Verify Zero Double-Debit)**.
- **What the examiner will see:**
  - **Part A (X-Ray `5× Concurrency Race Result`):** Exactly **1** request returns **`201 COMPLETED`**, and **4** parallel requests return **`409 IDEMPOTENCY_IN_PROGRESS`**; Customer 1 is debited **once** (`₹9,590.00` → **`₹9,580.00`**).
  - **Part B (Replay):** Receipt modal shows **`X-Idempotent-Replay: true`**, balance stays **`₹9,570.00`** (zero double-debit), X-Ray logs `201 POST /api/v1/payments/vpa ... X-Idempotent-Replay: true`, and Chrome DevTools Network shows:
    - Request Header: `Idempotency-Key: <uuid>`
    - Response Header: `x-idempotent-replayed: true`
    - Identical `journalId` returned from PostgreSQL cache.
- **Backend tests & invariants proved:**
  - `tests/idempotency.test.js` → *same key in parallel (one `201`, one `409`, later retry replays)*
  - `tests/e2e-http.test.js` → *Case 4 (`x-idempotent-replayed: true`, debited once)*, *Case 6 (simultaneous requests)*, *Case 7 (retry after balance spent returns original result, not `INSUFFICIENT_FUNDS`)*
- **What to say:**
  > *"Every mutating payment request in `frontend/src/lib/api.js` attaches a UUID `Idempotency-Key`. On the backend, `INSERT ... ON CONFLICT DO NOTHING` atomically claims the key: concurrent double-taps get `409 IDEMPOTENCY_IN_PROGRESS`, while retries after completion replay the exact cached HTTP status and JSON body with `x-idempotent-replayed: true`—even if the user's balance has since dropped to zero."*

---

### UI Quirks to Know During Your Live Demo (Observed in Chrome Audit)

Keep these in mind so nothing surprises you in front of the examiner:
1. **Use only one tab for one logged-in user:** `localhost:5173` shares `localStorage` across tabs; switching users in a second tab overwrites the first tab's JWT.
2. **Don't type `/admin` directly into the address bar as a `CUSTOMER` to demo RBAC:** `frontend/vite.config.js` proxies `/admin` to the Express backend (`http://127.0.0.1:4000`), which only serves `/admin/metrics` and returns a `404 Route not found` JSON instead of the React RBAC screen. Demo RBAC in the browser by navigating to `/merchant` as a `CUSTOMER`, and show `/admin` RBAC via `tests/identity.test.js` or `curl` (Part 2).
3. **MPIN Lockout Badge Refresh:** Immediately after Strike 3 (`403 ACCOUNT_FROZEN_MPIN_LOCKED`), the Balance Card still displays `ACTIVE` until the page refreshes or an account-mutating action (like `Reset MPIN`) runs `refreshAccounts()`.
4. **Switching `VPA` ↔ `Phone` Tab:** The recipient input retains whatever text was typed previously; clear it before typing the phone number.
5. **Gross Sales Card After Refund:** On `/merchant`, `Current Balance` drops immediately after a full refund, while `Today's Sales` remains gross QR sales (`₹150.00`) because `getMerchantDashboard` sums `QR_MERCHANT_PAY` credits without subtracting `REVERSAL` debits.
6. **API-Only Endpoints:** `POST /api/v1/payments/account` (pay by account UUID) and `GET /api/v1/statements/:accountId/monthly` exist and are tested in Jest, but have no dedicated UI forms.

---

## Part 2: Backend & DevTools Proof (Tests That Cannot Be Clicked in UI)

Run these commands in a terminal next to your browser to prove the database-level, cryptographic, and concurrency guarantees that cannot be triggered from buttons alone.

### 1. Full Automated Test Suite (`57/57` Jest Tests)
```bash
npm test
```
- **Proves:** All 5 integration suites (`tests/identity.test.js`, `tests/idempotency.test.js`, `tests/upi-switch.test.js`, `tests/e2e-http.test.js`, `tests/ledger.test.js`) against a freshly migrated PostgreSQL database (`mudhra_test`).
- **What to say:** *"Our Jest suite rebuilds a clean PostgreSQL test database from scratch before each run and verifies 57 end-to-end and concurrency invariants across all three modules."*

---

### 2. Core Ledger 16-Test Invariant Suite (Immutability Triggers + 6-Way Concurrency + Zero-Sum)
```bash
npm run verify
```
- **Tests covered (`scripts/verify-ledger.js`):**
  - **Test 5 (6-way bidirectional concurrency):** Fires 6 simultaneous `A ↔ B` transfers → `6/6` succeed with **0 deadlocks** (because `ledger.service.js` locks accounts in `ORDER BY id ASC`).
  - **Test 6 (`6a`, `6b`, `6c` — PostgreSQL Immutability Triggers):** Attempts raw SQL `DELETE`, `UPDATE`, and `TRUNCATE` on `ledger_entries` → all 3 are blocked by `trg_ledger_immutability_row` and `trg_ledger_immutability_truncate`.
  - **Test 7 (`7a`–`7f` — BigInt & Input Validation):** Rejects floats (`10.999`), zero amounts, >500-char notes, non-UUIDs, and non-vault `DEPOSIT`s before any DB write.
  - **Test 8 (`8a`–`8d` — Reversal Edge Cases):** Blocks wrong accounts (`REVERSAL_ACCOUNT_MISMATCH`), partial refund (`REVERSAL_AMOUNT_MISMATCH`), and double reversal (`ALREADY_REVERSED`).
  - **Global Zero-Sum:** Asserts `SUM(CREDIT) - SUM(DEBIT) === 0n` after every single step.
- **What to say:** *"Even if someone gets direct SQL access to the database, PostgreSQL triggers (`BEFORE UPDATE OR DELETE` and `BEFORE TRUNCATE`) forbid mutating `ledger_entries`, and deterministic lock ordering (`ORDER BY id ASC`) guarantees zero deadlocks during bidirectional A↔B transfers."*

---

### 3. Role 2 Security Suite (JWT Forgery, Expiry, Refresh Replay Cascade, C2 Counter Preservation)
```bash
node scripts/test-role2-identity.js
```
- **Tests covered (`scripts/test-role2-identity.js` & `tests/identity.test.js`):**
  - **L3 / L4 / L5:** Missing, expired, and forged (`wrong_attacker_secret`) JWTs rejected with `401 UNAUTHORIZED`.
  - **L1:** `CUSTOMER` token calling `GET /api/v1/admin/users` rejected with `403 FORBIDDEN`.
  - **L6 (Refresh Token Replay Cascade):** Uses refresh token `R1` → rotates to `R2`; replaying `R1` returns `401 REFRESH_TOKEN_REUSED` and **revokes all active user sessions including `R2`**.
  - **C2 & C3:** Verifies valid MPIN does not reset `failed_mpin_attempts` before 24h, and `mpin_locked_until` expiry auto-unfreezes the account.
- **What to say:** *"Our refresh tokens are SHA-256 hashed in PostgreSQL and single-use. If an attacker replays an already-rotated refresh token, the server detects token reuse and immediately revokes every active refresh token for that user."*

---

### 4. Live `curl` Proofs (Idempotency Key Reuse & RBAC `403`)

#### A. Idempotency `422 IDEMPOTENCY_KEY_REUSE` & `5xx` Retry Release
*(Already covered by `tests/idempotency.test.js` — `same key + different body -> 422` and `handler returns 500 -> retry with same key re-runs`.)*
To demonstrate `422 IDEMPOTENCY_KEY_REUSE` live against the running server, copy your JWT `accessToken` from Chrome DevTools (`Application` → `Local Storage` → `mudhra_pay_session_v1`) and an `Idempotency-Key` already used for a `₹10` payment, then change `amountPaise` from `1000` to `2000`:
```bash
curl -i -X POST http://localhost:4000/api/v1/payments/vpa \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: <ALREADY_USED_KEY>" \
  -d '{"senderAccountId":"<SENDER_ACCT_ID>","receiverVpa":"<RECEIVER_VPA>","amountPaise":"2000","mpin":"246810"}'
```
- **Expected output:** `HTTP/1.1 422 Unprocessable Entity` with `{"error":{"code":"IDEMPOTENCY_KEY_REUSE",...}}`.

#### B. RBAC `403 FORBIDDEN` on `/api/v1/admin/users` Using Customer JWT
```bash
curl -i http://localhost:4000/api/v1/admin/users \
  -H "Authorization: Bearer <CUSTOMER_ACCESS_TOKEN>"
```
- **Expected output:** `HTTP/1.1 403 Forbidden` with `{"error":{"code":"FORBIDDEN","message":"Access denied. Required role: ADMIN."}}`.
- **What to say:** *"Even though the React UI hides the Admin tab for customers, RBAC is enforced server-side in `requireRole('ADMIN')` on the signed JWT claim—a direct API call with a customer token still gets `403 FORBIDDEN`."*
