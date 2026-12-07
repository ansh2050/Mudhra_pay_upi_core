-- ============================================================================
-- 002_identity_schema.sql — Role 2: Identity, MPIN Vault, Refresh Tokens & Audit Trail
-- ============================================================================

-- 1. User Role Enum
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
        CREATE TYPE user_role AS ENUM ('CUSTOMER', 'MERCHANT', 'ADMIN');
    END IF;
END $$;

-- 2. Users Table (extends base users table created in 000_base_schema.sql)
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS full_name VARCHAR(120),
    ADD COLUMN IF NOT EXISTS phone VARCHAR(15),
    ADD COLUMN IF NOT EXISTS email VARCHAR(150),
    ADD COLUMN IF NOT EXISTS password_hash TEXT,
    ADD COLUMN IF NOT EXISTS mpin_hash TEXT,
    ADD COLUMN IF NOT EXISTS failed_mpin_attempts INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS mpin_locked_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS role user_role NOT NULL DEFAULT 'CUSTOMER',
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- Backfill any pre-existing stub user rows (from Role 1/3 pre-Role-2 runs) safely
WITH legacy AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS rn
      FROM users
     WHERE full_name IS NULL
        OR phone IS NULL
        OR password_hash IS NULL
        OR mpin_hash IS NULL
)
UPDATE users u
   SET full_name = COALESCE(u.full_name, 'Legacy User ' || left(u.id::text, 8)),
       phone = COALESCE(u.phone, '6' || lpad(legacy.rn::text, 9, '0')),
       password_hash = COALESCE(u.password_hash, '!LEGACY_UNSET!'),
       mpin_hash = COALESCE(u.mpin_hash, '!LEGACY_UNSET!')
  FROM legacy
 WHERE u.id = legacy.id;

ALTER TABLE users
    ALTER COLUMN full_name SET NOT NULL,
    ALTER COLUMN phone SET NOT NULL,
    ALTER COLUMN password_hash SET NOT NULL,
    ALTER COLUMN mpin_hash SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_failed_mpin_attempts_check'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users
            ADD CONSTRAINT users_failed_mpin_attempts_check
            CHECK (failed_mpin_attempts >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_phone_key'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_phone_key UNIQUE (phone);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'users_email_key'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);
    END IF;
END $$;

DROP TRIGGER IF EXISTS trg_users_touch_updated_at ON users;
CREATE TRIGGER trg_users_touch_updated_at
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 3. Foreign Key Link to Role 1's accounts Table
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_accounts_user_id'
          AND conrelid = 'accounts'::regclass
    ) THEN
        ALTER TABLE accounts
            ADD CONSTRAINT fk_accounts_user_id
            FOREIGN KEY (user_id) REFERENCES users(id);
    END IF;
END $$;

-- 4. Refresh Tokens Table (One-Time-Use Rotation — Edge Case L6)
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) UNIQUE NOT NULL,
    is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);

-- 5. Audit Logs Table (Append-Only Security Trail)
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES users(id),
    target_account_id UUID REFERENCES accounts(id),
    action VARCHAR(80) NOT NULL,
    metadata JSONB,
    ip_address VARCHAR(45),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_time ON audit_logs(actor_user_id, created_at DESC);

CREATE OR REPLACE FUNCTION block_audit_log_modifications()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'CRITICAL: Audit log immutability violation. Cannot % on audit_logs.', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutability_row ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutability_row
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION block_audit_log_modifications();
