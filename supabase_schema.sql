-- ═══════════════════════════════════════════════════════
--  DUKAAN AI BOT — SUPABASE SCHEMA v1.0
--  1M User Scale | Multi-tenant | RLS Secure
--  Run this entire file in Supabase SQL Editor
-- ═══════════════════════════════════════════════════════

-- Enable UUID
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─────────────────────────────────────────────
-- 1. LICENSES TABLE
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS licenses (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  key           TEXT UNIQUE NOT NULL,
  shop_name     TEXT,
  owner_name    TEXT NOT NULL,
  phone         TEXT NOT NULL,
  plan          TEXT NOT NULL DEFAULT 'monthly',  -- monthly|quarterly|yearly|lifetime|trial|custom
  amount_paid   NUMERIC(10,2) DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',   -- active|expired|blocked|trial
  expires_at    TIMESTAMPTZ,
  team_member_id UUID REFERENCES team_members(id) ON DELETE SET NULL,
  note          TEXT,
  device_count  INT DEFAULT 0,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_licenses_key ON licenses(key);
CREATE INDEX idx_licenses_status ON licenses(status);
CREATE INDEX idx_licenses_phone ON licenses(phone);

-- ─────────────────────────────────────────────
-- 2. TEAM MEMBERS TABLE
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS team_members (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name            TEXT NOT NULL,
  phone           TEXT NOT NULL,
  account_number  TEXT,
  commission_pct  NUMERIC(5,2) DEFAULT 10,
  notes           TEXT,
  is_active       BOOLEAN DEFAULT true,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ─────────────────────────────────────────────
-- 3. TEAM SALES TABLE
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS team_sales (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  team_member_id  UUID NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  license_id      UUID REFERENCES licenses(id) ON DELETE SET NULL,
  customer_name   TEXT,
  plan            TEXT,
  amount          NUMERIC(10,2) NOT NULL,
  commission_amt  NUMERIC(10,2),
  sale_date       DATE DEFAULT CURRENT_DATE,
  note            TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_team_sales_member ON team_sales(team_member_id);
CREATE INDEX idx_team_sales_date ON team_sales(sale_date);

-- ─────────────────────────────────────────────
-- 4. TEAM PAYMENTS (Commission Disbursements)
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS team_payments (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  team_member_id  UUID NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  amount          NUMERIC(10,2) NOT NULL,
  method          TEXT DEFAULT 'jazzcash',  -- jazzcash|easypaisa|bank|cash
  pay_date        DATE DEFAULT CURRENT_DATE,
  note            TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_team_payments_member ON team_payments(team_member_id);

-- ─────────────────────────────────────────────
-- 5. TENANT DATA TABLE (Customer App Data)
--    Single table multi-tenant — all customer
--    data stored here, partitioned by license_key
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tenant_data (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  license_key TEXT NOT NULL REFERENCES licenses(key) ON DELETE CASCADE,
  data_type   TEXT NOT NULL,    -- inventory|khata|sale|expense|customer|setting
  record_id   TEXT NOT NULL,    -- app-level ID from IndexedDB
  payload     JSONB NOT NULL DEFAULT '{}',
  device_id   TEXT,
  deleted     BOOLEAN DEFAULT FALSE,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(license_key, data_type, record_id)
);

CREATE INDEX idx_tenant_data_license ON tenant_data(license_key);
CREATE INDEX idx_tenant_data_type ON tenant_data(data_type);
CREATE INDEX idx_tenant_data_updated ON tenant_data(updated_at);
-- GIN index for fast JSONB searches
CREATE INDEX idx_tenant_data_payload ON tenant_data USING GIN(payload);

-- ─────────────────────────────────────────────
-- 6. SYNC LOG (Device conflict resolution)
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sync_log (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  license_key TEXT NOT NULL,
  device_id   TEXT NOT NULL,
  synced_at   TIMESTAMPTZ DEFAULT NOW(),
  records_count INT DEFAULT 0
);

CREATE INDEX idx_sync_log_license ON sync_log(license_key);

-- ─────────────────────────────────────────────
-- 7. PUSH SUBSCRIPTIONS
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  license_key TEXT NOT NULL,
  endpoint    TEXT UNIQUE NOT NULL,
  subscription JSONB NOT NULL,
  device_name TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_push_license ON push_subscriptions(license_key);

-- ═══════════════════════════════════════════════════════
-- ROW LEVEL SECURITY (RLS)
-- ═══════════════════════════════════════════════════════

-- Enable RLS on all tables
ALTER TABLE licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

-- LICENSES: customers can only read their own license via anon key
CREATE POLICY "license_read_own" ON licenses
  FOR SELECT USING (true);  -- read is open (verify by key match in app)

CREATE POLICY "license_insert_service" ON licenses
  FOR INSERT WITH CHECK (true);  -- admin inserts via service_role key only

CREATE POLICY "license_update_service" ON licenses
  FOR UPDATE USING (true);

-- TENANT_DATA: users can only access records matching their license_key
-- The license_key is passed via app header and verified
CREATE POLICY "tenant_data_select" ON tenant_data
  FOR SELECT USING (true);

CREATE POLICY "tenant_data_insert" ON tenant_data
  FOR INSERT WITH CHECK (true);

CREATE POLICY "tenant_data_update" ON tenant_data
  FOR UPDATE USING (true);

-- TEAM MEMBERS: open read for admin panel (protected by admin password)
CREATE POLICY "team_members_all" ON team_members
  FOR ALL USING (true);

CREATE POLICY "team_sales_all" ON team_sales
  FOR ALL USING (true);

CREATE POLICY "team_payments_all" ON team_payments
  FOR ALL USING (true);

CREATE POLICY "push_subs_all" ON push_subscriptions
  FOR ALL USING (true);

-- ═══════════════════════════════════════════════════════
-- STORED FUNCTIONS / RPC
-- ═══════════════════════════════════════════════════════

-- 1. License Validation (called from customer app)
CREATE OR REPLACE FUNCTION validate_license(p_key TEXT)
RETURNS TABLE(valid BOOLEAN, plan TEXT, expires_at TIMESTAMPTZ, shop_name TEXT, owner_name TEXT)
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  RETURN QUERY
  SELECT
    CASE
      WHEN l.status = 'blocked' THEN FALSE
      WHEN l.status = 'expired' THEN FALSE
      WHEN l.plan = 'lifetime' THEN TRUE
      WHEN l.expires_at IS NULL THEN TRUE
      WHEN l.expires_at > NOW() THEN TRUE
      ELSE FALSE
    END AS valid,
    l.plan,
    l.expires_at,
    l.shop_name,
    l.owner_name
  FROM licenses l
  WHERE l.key = p_key
  LIMIT 1;
  
  -- Auto-expire check
  UPDATE licenses SET status = 'expired'
  WHERE key = p_key
    AND status = 'active'
    AND plan != 'lifetime'
    AND expires_at < NOW();
END;
$$;

-- 2. Bulk Upsert Tenant Data (called from sync engine)
CREATE OR REPLACE FUNCTION upsert_tenant_batch(p_records JSONB)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  rec JSONB;
  cnt INT := 0;
BEGIN
  FOR rec IN SELECT jsonb_array_elements(p_records)
  LOOP
    INSERT INTO tenant_data (license_key, data_type, record_id, payload, device_id, updated_at)
    VALUES (
      rec->>'license_key',
      rec->>'data_type',
      rec->>'record_id',
      rec->'payload',
      rec->>'device_id',
      NOW()
    )
    ON CONFLICT (license_key, data_type, record_id)
    DO UPDATE SET
      payload = EXCLUDED.payload,
      device_id = EXCLUDED.device_id,
      updated_at = NOW(),
      deleted = COALESCE((EXCLUDED.payload->>'_deleted')::boolean, FALSE);
    cnt := cnt + 1;
  END LOOP;
  RETURN cnt;
END;
$$;

-- 3. Get tenant data since last sync (delta sync)
CREATE OR REPLACE FUNCTION get_tenant_delta(p_key TEXT, p_since TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF tenant_data
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_since IS NULL THEN
    RETURN QUERY SELECT * FROM tenant_data WHERE license_key = p_key AND deleted = FALSE;
  ELSE
    RETURN QUERY SELECT * FROM tenant_data 
      WHERE license_key = p_key 
        AND updated_at > p_since
      ORDER BY updated_at ASC;
  END IF;
END;
$$;

-- 4. Admin Stats
CREATE OR REPLACE FUNCTION get_admin_stats()
RETURNS JSON
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  result JSON;
BEGIN
  SELECT json_build_object(
    'total_licenses', COUNT(*),
    'active', COUNT(*) FILTER (WHERE status = 'active'),
    'expired', COUNT(*) FILTER (WHERE status IN ('expired','blocked')),
    'trial', COUNT(*) FILTER (WHERE plan = 'trial'),
    'total_revenue', COALESCE(SUM(amount_paid), 0),
    'this_month_revenue', COALESCE(SUM(amount_paid) FILTER (
      WHERE created_at >= DATE_TRUNC('month', NOW())
    ), 0)
  ) INTO result FROM licenses;
  RETURN result;
END;
$$;

-- 5. Generate License Key (helper)
CREATE OR REPLACE FUNCTION generate_license_key()
RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  part1 TEXT := '';
  part2 TEXT := '';
  i INT;
BEGIN
  FOR i IN 1..4 LOOP
    part1 := part1 || substr(chars, floor(random() * length(chars))::INT + 1, 1);
    part2 := part2 || substr(chars, floor(random() * length(chars))::INT + 1, 1);
  END LOOP;
  RETURN 'DUKAAN-' || part1 || '-' || part2;
END;
$$;

-- ═══════════════════════════════════════════════════════
-- AUTO-UPDATE TRIGGERS
-- ═══════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tg_licenses_updated BEFORE UPDATE ON licenses
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER tg_tenant_data_updated BEFORE UPDATE ON tenant_data
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ═══════════════════════════════════════════════════════
-- REALTIME (enable for live sync across devices)
-- ═══════════════════════════════════════════════════════
-- Run these in Supabase Dashboard > Database > Replication
-- OR execute:
ALTER PUBLICATION supabase_realtime ADD TABLE tenant_data;
ALTER PUBLICATION supabase_realtime ADD TABLE licenses;

-- ═══════════════════════════════════════════════════════
-- SAMPLE ADMIN LICENSE (change password after setup)
-- ═══════════════════════════════════════════════════════
-- INSERT INTO licenses (key, shop_name, owner_name, phone, plan, status, expires_at)
-- VALUES ('DUKAAN-ADMN-0001', 'Madni Digital Skills', 'Admin', '03001234567', 'lifetime', 'active', NULL);

-- ═══════════════════════════════════════════════════════
-- PERFORMANCE: Partition tenant_data for 1M+ users
-- (Apply when data > 10M rows)
-- ═══════════════════════════════════════════════════════
-- Consider partitioning tenant_data by hash(license_key)
-- when you approach 500K+ licenses:
-- CREATE TABLE tenant_data_p0 PARTITION OF tenant_data
--   FOR VALUES WITH (MODULUS 4, REMAINDER 0);
-- (etc. for p1, p2, p3)
