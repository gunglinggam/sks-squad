-- supabase/schema.sql
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('WARGA', 'ADMIN_BUMDES')),
  wallet_code TEXT UNIQUE NOT NULL,
  saving_goal_label TEXT DEFAULT 'Paket Sembako Bulanan',
  saving_goal_points INT DEFAULT 5000,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plastic_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL, -- Sesuaikan setelah konfirmasi istilah 'DPE' ke dosen
  label TEXT NOT NULL,
  points_per_unit INT NOT NULL,
  points_per_kg INT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS deposits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id),
  image_url TEXT NOT NULL,
  image_hash TEXT NOT NULL,
  user_note TEXT,
  detected_type TEXT,
  estimated_qty INT DEFAULT 1,
  estimated_weight_kg NUMERIC(8,2) DEFAULT 0,
  ai_confidence NUMERIC(4,3),
  ai_result JSONB DEFAULT '{}'::jsonb,
  anomaly_flag BOOLEAN DEFAULT false,
  anomaly_reason TEXT,
  awarded_points INT DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING_REVIEW'
    CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED')),
  reviewed_by UUID REFERENCES profiles(id),
  review_note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS point_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id),
  delta INT NOT NULL,
  tx_type TEXT NOT NULL CHECK (
    tx_type IN ('DEPOSIT_CREDIT', 'REDEEM_HOLD', 'REDEEM_RELEASE', 'ADJUSTMENT')
  ),
  ref_table TEXT,
  ref_id UUID,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE OR REPLACE VIEW user_point_balances AS
SELECT
  p.id AS user_id,
  p.full_name,
  p.wallet_code,
  COALESCE(SUM(l.delta), 0)::INT AS balance
FROM profiles p
LEFT JOIN point_ledger l ON l.user_id = p.id
GROUP BY p.id, p.full_name, p.wallet_code;

CREATE TABLE IF NOT EXISTS bumdes_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  point_price INT NOT NULL,
  stock_available INT NOT NULL DEFAULT 0,
  stock_reserved INT NOT NULL DEFAULT 0,
  is_active BOOLEAN DEFAULT true
);

CREATE TABLE IF NOT EXISTS redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id),
  product_id UUID NOT NULL REFERENCES bumdes_products(id),
  qty INT NOT NULL DEFAULT 1,
  total_points INT NOT NULL,
  voucher_code TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'COMPLETED', 'CANCELLED')),
  verified_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  verified_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS collectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  min_pickup_kg NUMERIC(8,2) NOT NULL DEFAULT 10,
  shipping_cost INT NOT NULL DEFAULT 0,
  price_per_kg JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS collector_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collector_id UUID NOT NULL REFERENCES collectors(id),
  plastic_type TEXT NOT NULL,
  total_weight_kg NUMERIC(8,2) NOT NULL,
  gross_value INT NOT NULL,
  shipping_cost INT NOT NULL,
  net_value INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT_PENDING_APPROVAL'
    CHECK (status IN ('DRAFT_PENDING_APPROVAL', 'APPROVED_DISPATCHED', 'REJECTED')),
  approved_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  approved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_by UUID REFERENCES profiles(id),
  scope TEXT NOT NULL CHECK (scope IN ('DEPOSIT', 'REDEMPTION', 'WAREHOUSE')),
  user_prompt TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  final_status TEXT NOT NULL DEFAULT 'RUNNING'
    CHECK (final_status IN ('RUNNING', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED')),
  related_ref_id UUID,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Aktifkan RLS agar browser tidak bisa mengubah data langsung dengan anon key.
-- Seluruh kueri & mutasi melewati API route server memakai service_role key.
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE plastic_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE point_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE bumdes_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE collectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE collector_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;

-- Beri izin penuh ke service_role agar API route server bisa membaca/menulis seluruh tabel & view.
GRANT USAGE ON SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.profiles,
  public.plastic_rates,
  public.deposits,
  public.point_ledger,
  public.bumdes_products,
  public.redemptions,
  public.collectors,
  public.collector_orders,
  public.agent_runs
TO service_role;

GRANT SELECT ON public.user_point_balances TO service_role;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;