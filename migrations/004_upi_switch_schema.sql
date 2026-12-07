-- ============================================================================
-- 004_upi_switch_schema.sql — Role 3: VPA Directory, Collect Intents & Dynamic QR Orders
-- ============================================================================

-- 1. Collect Request Lifecycle Status
CREATE TYPE collect_status AS ENUM ('PENDING', 'APPROVED', 'DECLINED', 'EXPIRED', 'CANCELLED');

-- 2. VPA Handles (Virtual Payment Addresses -> Account Resolution)
CREATE TABLE vpa_handles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id),
    user_id UUID NOT NULL,
    handle VARCHAR(100) UNIQUE NOT NULL,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX idx_vpa_one_primary_per_account
    ON vpa_handles(account_id)
    WHERE is_primary = TRUE;

CREATE INDEX idx_vpa_user_id
    ON vpa_handles(user_id);

-- 3. Collect Requests ("Request Money" Payment Intents)
CREATE TABLE collect_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_user_id UUID NOT NULL,
    requester_account_id UUID NOT NULL REFERENCES accounts(id),
    requester_vpa VARCHAR(100) NOT NULL,
    payer_user_id UUID NOT NULL,
    payer_account_id UUID NOT NULL REFERENCES accounts(id),
    payer_vpa VARCHAR(100) NOT NULL,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    note TEXT,
    status collect_status NOT NULL DEFAULT 'PENDING',
    journal_id UUID UNIQUE REFERENCES journal_transactions(id),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '15 minutes'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trg_collect_requests_touch_updated_at
BEFORE UPDATE ON collect_requests
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE INDEX idx_collect_payer_pending
    ON collect_requests(payer_user_id, created_at DESC)
    WHERE status = 'PENDING';

CREATE INDEX idx_collect_requester
    ON collect_requests(requester_user_id, created_at DESC);

CREATE INDEX idx_collect_expires_at
    ON collect_requests(expires_at)
    WHERE status = 'PENDING';

-- 4. Dynamic Merchant QR Orders (Anti-Replay & Order Binding)
CREATE TABLE qr_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_ref VARCHAR(100) UNIQUE NOT NULL,
    merchant_user_id UUID NOT NULL,
    merchant_account_id UUID NOT NULL REFERENCES accounts(id),
    merchant_vpa VARCHAR(100) NOT NULL,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    note TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAID', 'EXPIRED')),
    journal_id UUID UNIQUE REFERENCES journal_transactions(id),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_qr_orders_merchant
    ON qr_orders(merchant_user_id, created_at DESC);
