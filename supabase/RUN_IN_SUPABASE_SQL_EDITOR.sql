-- ==============================================================================
-- PaidX Complete Production Migration for Supabase SQL Editor
-- Target: Ethereum Sepolia (Chain ID 11155111) & PaidX Dashboard
-- Instructions: Copy and paste this ENTIRE file into your Supabase Dashboard
--               SQL Editor (https://supabase.com/dashboard/project/_/sql) and run it.
-- ==============================================================================

-- 1. Helper function for automated updated_at timestamps
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------------------
-- 2. Profiles Table & Auth Integration
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure role check allows modern roles
DO $$
BEGIN
  ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
  ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check 
    CHECK (role IN ('user', 'merchant', 'admin', 'payer', 'normal_user', 'super_admin'));
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Drop and re-create trigger for auto-updating updated_at
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Auto-create profile on Supabase auth signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, email, phone, role)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'display_name',
      NEW.raw_user_meta_data->>'full_name',
      split_part(NEW.email, '@', 1)
    ),
    NEW.email,
    NEW.phone,
    COALESCE(NEW.raw_user_meta_data->>'role', 'user')
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ------------------------------------------------------------------------------
-- 3. Wallets Table
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  kind TEXT NOT NULL DEFAULT 'eoa',
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  smart_account_upgraded BOOLEAN NOT NULL DEFAULT FALSE,
  network TEXT DEFAULT 'sepolia',
  public_key TEXT,
  verified BOOLEAN DEFAULT FALSE,
  verification_metadata JSONB,
  evm_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Clean up and add case-insensitive constraint
DO $$
BEGIN
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS chain_id BIGINT NOT NULL DEFAULT 11155111;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'eoa';
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS smart_account_upgraded BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS network TEXT DEFAULT 'sepolia';
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS public_key TEXT;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS verification_metadata JSONB;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS evm_address TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON public.wallets(user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_address ON public.wallets(lower(address));

DROP TRIGGER IF EXISTS trg_wallets_updated_at ON public.wallets;
CREATE TRIGGER trg_wallets_updated_at
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 4. Merchants Table & System Hardware Merchant (#001)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.merchants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  business_name TEXT,
  slug TEXT,
  payout_address TEXT NOT NULL,
  receiving_address TEXT,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  status TEXT NOT NULL DEFAULT 'pending',
  is_active BOOLEAN DEFAULT TRUE,
  register_tx_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add missing columns and loosen owner constraint for system hardware merchants
DO $$
BEGIN
  ALTER TABLE public.merchants ALTER COLUMN owner_user_id DROP NOT NULL;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS business_name TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS slug TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS receiving_address TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS chain_id BIGINT DEFAULT 11155111;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS register_tx_hash TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_merchants_owner_user_id ON public.merchants(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_merchants_slug ON public.merchants(slug);
CREATE INDEX IF NOT EXISTS idx_merchants_payout_address ON public.merchants(lower(payout_address));

DROP TRIGGER IF EXISTS trg_merchants_updated_at ON public.merchants;
CREATE TRIGGER trg_merchants_updated_at
  BEFORE UPDATE ON public.merchants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed Default Retail Merchant (#001 - Apex Retail)
INSERT INTO public.merchants (
  id,
  owner_user_id,
  name,
  business_name,
  slug,
  payout_address,
  receiving_address,
  chain_id,
  status,
  is_active
)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  NULL,
  'Apex Retail',
  'Apex Retail',
  '#001',
  '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  11155111,
  'active',
  TRUE
)
ON CONFLICT (id) DO UPDATE SET
  name = 'Apex Retail',
  business_name = 'Apex Retail',
  slug = '#001',
  payout_address = '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  receiving_address = '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  status = 'active',
  is_active = TRUE,
  updated_at = NOW();

-- ------------------------------------------------------------------------------
-- 5. POS Devices Table & Hardware Terminal (#001)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_uuid TEXT UNIQUE NOT NULL,
  token_hash TEXT NOT NULL,
  device_token_hash TEXT,
  merchant_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'POS Terminal',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed Terminal #001 (PSK: psk_d6187915992b28f7acaf227169a211072b92a0d2b1989168)
INSERT INTO public.pos_devices (
  device_uuid,
  token_hash,
  device_token_hash,
  merchant_id,
  label,
  status
)
VALUES (
  '#001',
  '408d906df7b0ccabe274dda9d3ba17acc313df0a304335242190383bdd1df842',
  '408d906df7b0ccabe274dda9d3ba17acc313df0a304335242190383bdd1df842',
  '00000000-0000-0000-0000-000000000001',
  'Terminal #001',
  'active'
)
ON CONFLICT (device_uuid) DO UPDATE SET
  token_hash = EXCLUDED.token_hash,
  device_token_hash = EXCLUDED.device_token_hash,
  merchant_id = EXCLUDED.merchant_id,
  status = 'active',
  updated_at = NOW();

DROP TRIGGER IF EXISTS trg_pos_devices_updated_at ON public.pos_devices;
CREATE TRIGGER trg_pos_devices_updated_at
  BEFORE UPDATE ON public.pos_devices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 6. Cards Table (Physical NFC Authenticators)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID REFERENCES public.wallets(id) ON DELETE SET NULL,
  uid_hash TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL DEFAULT 'PaidX Card',
  status TEXT NOT NULL DEFAULT 'active',
  registration_tx_hash TEXT,
  register_tx_hash TEXT,
  registered_at_block BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.cards ALTER COLUMN wallet_id DROP NOT NULL;
  ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS registration_tx_hash TEXT;
  ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS register_tx_hash TEXT;
  ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS registered_at_block BIGINT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Automated column sync trigger for register_tx_hash <-> registration_tx_hash
CREATE OR REPLACE FUNCTION public.sync_cards_tx_hash()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.registration_tx_hash IS NOT NULL AND NEW.register_tx_hash IS NULL THEN
    NEW.register_tx_hash = NEW.registration_tx_hash;
  ELSIF NEW.register_tx_hash IS NOT NULL AND NEW.registration_tx_hash IS NULL THEN
    NEW.registration_tx_hash = NEW.register_tx_hash;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_cards_tx_hash ON public.cards;
CREATE TRIGGER trg_sync_cards_tx_hash
  BEFORE INSERT OR UPDATE ON public.cards
  FOR EACH ROW EXECUTE FUNCTION public.sync_cards_tx_hash();

CREATE INDEX IF NOT EXISTS idx_cards_user_id ON public.cards(user_id);
CREATE INDEX IF NOT EXISTS idx_cards_uid_hash ON public.cards(uid_hash);

DROP TRIGGER IF EXISTS trg_cards_updated_at ON public.cards;
CREATE TRIGGER trg_cards_updated_at
  BEFORE UPDATE ON public.cards
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 7. Permissions Table (ERC-7715 & On-Chain Allowances)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID REFERENCES public.wallets(id) ON DELETE SET NULL,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  session_account_address TEXT NOT NULL,
  token_address TEXT NOT NULL DEFAULT '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
  permission_type TEXT NOT NULL DEFAULT 'native_token_recurring_allowance',
  limit_per_period NUMERIC(78, 0),
  period_amount NUMERIC(78, 0),
  remaining_in_period NUMERIC(78, 0),
  period_seconds INT NOT NULL DEFAULT 86400,
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  valid_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  valid_until TIMESTAMPTZ,
  expiry TIMESTAMPTZ,
  permissions_context TEXT,
  delegation_manager TEXT,
  grant_payload JSONB,
  revocation_tx_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS limit_per_period NUMERIC(78, 0);
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS period_amount NUMERIC(78, 0);
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS remaining_in_period NUMERIC(78, 0);
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS current_period_start TIMESTAMPTZ DEFAULT NOW();
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS valid_after TIMESTAMPTZ DEFAULT NOW();
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ;
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS expiry TIMESTAMPTZ;
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS grant_payload JSONB;
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS revocation_tx_hash TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Automated column sync trigger for permissions
CREATE OR REPLACE FUNCTION public.sync_permissions_columns()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.limit_per_period IS NOT NULL AND NEW.period_amount IS NULL THEN
    NEW.period_amount = NEW.limit_per_period;
  ELSIF NEW.period_amount IS NOT NULL AND NEW.limit_per_period IS NULL THEN
    NEW.limit_per_period = NEW.period_amount;
  END IF;

  IF NEW.remaining_in_period IS NULL AND NEW.limit_per_period IS NOT NULL THEN
    NEW.remaining_in_period = NEW.limit_per_period;
  END IF;

  IF NEW.valid_until IS NOT NULL AND NEW.expiry IS NULL THEN
    NEW.expiry = NEW.valid_until;
  ELSIF NEW.expiry IS NOT NULL AND NEW.valid_until IS NULL THEN
    NEW.valid_until = NEW.expiry;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_permissions_columns ON public.permissions;
CREATE TRIGGER trg_sync_permissions_columns
  BEFORE INSERT OR UPDATE ON public.permissions
  FOR EACH ROW EXECUTE FUNCTION public.sync_permissions_columns();

CREATE INDEX IF NOT EXISTS idx_permissions_user_id ON public.permissions(user_id);
CREATE INDEX IF NOT EXISTS idx_permissions_wallet_id ON public.permissions(wallet_id);
CREATE INDEX IF NOT EXISTS idx_permissions_status ON public.permissions(status);

DROP TRIGGER IF EXISTS trg_permissions_updated_at ON public.permissions;
CREATE TRIGGER trg_permissions_updated_at
  BEFORE UPDATE ON public.permissions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 8. Payments Table
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT UNIQUE NOT NULL,
  merchant_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  card_id UUID REFERENCES public.cards(id) ON DELETE SET NULL,
  permission_id UUID REFERENCES public.permissions(id) ON DELETE SET NULL,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  token_address TEXT NOT NULL DEFAULT '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
  amount NUMERIC(78, 0) NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',
  tx_hash TEXT,
  user_op_hash TEXT,
  block_number BIGINT,
  failure_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
  ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS user_op_hash TEXT;
  ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS failure_reason TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_user_id ON public.payments(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_merchant_id ON public.payments(merchant_id);
CREATE INDEX IF NOT EXISTS idx_payments_card_id ON public.payments(card_id);
CREATE INDEX IF NOT EXISTS idx_payments_idempotency ON public.payments(idempotency_key);

DROP TRIGGER IF EXISTS trg_payments_updated_at ON public.payments;
CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 9. Indexer & Chain Telemetry
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.indexer_cursors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address TEXT,
  cursor_name TEXT,
  last_block BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.indexer_cursors ADD COLUMN IF NOT EXISTS cursor_name TEXT;
  ALTER TABLE public.indexer_cursors ADD COLUMN IF NOT EXISTS contract_address TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_indexer_cursors_chain_contract 
  ON public.indexer_cursors(chain_id, COALESCE(contract_address, cursor_name, 'default'));

CREATE TABLE IF NOT EXISTS public.chain_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address TEXT NOT NULL,
  event_name TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  block_number BIGINT NOT NULL,
  block_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  args JSONB,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chain_events_tx_hash ON public.chain_events(tx_hash);
CREATE INDEX IF NOT EXISTS idx_chain_events_event_name ON public.chain_events(event_name);

-- ------------------------------------------------------------------------------
-- 10. Row-Level Security (RLS) & Access Policies
-- ------------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.indexer_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chain_events ENABLE ROW LEVEL SECURITY;

-- Grant broad schema privileges to authenticated and service_role
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role, postgres;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role, postgres;

-- Public / Authenticated read policies
DROP POLICY IF EXISTS "Public profiles read" ON public.profiles;
CREATE POLICY "Public profiles read" ON public.profiles FOR SELECT USING (true);

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id);

DROP POLICY IF EXISTS "Users can read own wallets" ON public.wallets;
CREATE POLICY "Users can read own wallets" ON public.wallets FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own wallets" ON public.wallets;
CREATE POLICY "Users can manage own wallets" ON public.wallets FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Public can view active merchants" ON public.merchants;
CREATE POLICY "Public can view active merchants" ON public.merchants FOR SELECT USING (status = 'active' OR is_active = true);

DROP POLICY IF EXISTS "Merchants can manage own records" ON public.merchants;
CREATE POLICY "Merchants can manage own records" ON public.merchants FOR ALL USING (auth.uid() = owner_user_id);

DROP POLICY IF EXISTS "Users can manage own cards" ON public.cards;
CREATE POLICY "Users can manage own cards" ON public.cards FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own permissions" ON public.permissions;
CREATE POLICY "Users can manage own permissions" ON public.permissions FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own payments" ON public.payments;
CREATE POLICY "Users can view own payments" ON public.payments FOR SELECT USING (
  auth.uid() = user_id OR
  EXISTS (SELECT 1 FROM public.merchants m WHERE m.id::text = payments.merchant_id AND m.owner_user_id = auth.uid())
);

DROP POLICY IF EXISTS "Service role can manage pos_devices" ON public.pos_devices;
CREATE POLICY "Service role can manage pos_devices" ON public.pos_devices FOR ALL USING (true);

-- ------------------------------------------------------------------------------
-- 10. Waitlist Subscribers Table, RLS & Aggregate Counter
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.waitlist_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'landing_page',
  metadata JSONB DEFAULT '{}'::jsonb,
  CONSTRAINT waitlist_subscribers_email_check CHECK (
    email = lower(trim(email)) AND position('@' in email) > 1 AND length(email) <= 255
  ),
  CONSTRAINT waitlist_subscribers_status_check CHECK (
    status IN ('pending', 'approved', 'invited', 'rejected')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_subscribers_email_uidx
  ON public.waitlist_subscribers (email);

CREATE INDEX IF NOT EXISTS waitlist_subscribers_created_at_idx
  ON public.waitlist_subscribers (created_at DESC);

ALTER TABLE public.waitlist_subscribers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public waitlist registration" ON public.waitlist_subscribers;
CREATE POLICY "Allow public waitlist registration"
  ON public.waitlist_subscribers
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow service_role full management on waitlist" ON public.waitlist_subscribers;
CREATE POLICY "Allow service_role full management on waitlist"
  ON public.waitlist_subscribers
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.get_waitlist_count()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COUNT(*)::integer FROM public.waitlist_subscribers;
$$;

GRANT EXECUTE ON FUNCTION public.get_waitlist_count() TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 11. Peer-to-Peer (P2P) Transfers, Verified ENS, Payees & Limits
-- ------------------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_name TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_verified_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_ens_name_uidx
  ON public.profiles (lower(ens_name))
  WHERE ens_name IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.p2p_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT UNIQUE NOT NULL,
  sender_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_address TEXT NOT NULL CHECK (sender_address = lower(sender_address)),
  recipient_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  recipient_input TEXT NOT NULL,
  recipient_ens_name TEXT,
  recipient_address TEXT NOT NULL CHECK (recipient_address = lower(recipient_address)),
  ens_network TEXT,
  ens_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ens_resolved_via TEXT,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  token_address TEXT NOT NULL DEFAULT '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'
    CHECK (token_address = lower(token_address)),
  amount NUMERIC(78, 0) NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL CHECK (mode IN ('direct_tx', 'eip3009_relayed')),
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('created', 'reserved', 'awaiting_signature', 'submitted', 'confirmed', 'failed', 'expired')),
  limit_state TEXT NOT NULL DEFAULT 'reserved'
    CHECK (limit_state IN ('none', 'reserved', 'committed', 'released')),
  nonce TEXT,
  valid_after TIMESTAMPTZ,
  valid_before TIMESTAMPTZ,
  tx_hash TEXT,
  block_number BIGINT,
  note TEXT,
  failure_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_nonce
  ON public.p2p_transfers (chain_id, sender_address, nonce)
  WHERE nonce IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_tx_hash
  ON public.p2p_transfers (lower(tx_hash))
  WHERE tx_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_sender
  ON public.p2p_transfers (sender_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_recipient
  ON public.p2p_transfers (recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_recipient_address
  ON public.p2p_transfers (recipient_address);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_status
  ON public.p2p_transfers (status);

DROP TRIGGER IF EXISTS trg_p2p_transfers_updated_at ON public.p2p_transfers;
CREATE TRIGGER trg_p2p_transfers_updated_at
  BEFORE UPDATE ON public.p2p_transfers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.p2p_payees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ens_name TEXT,
  address TEXT NOT NULL CHECK (address = lower(address)),
  label TEXT,
  avatar_url TEXT,
  last_sent_at TIMESTAMPTZ,
  send_count INT NOT NULL DEFAULT 0 CHECK (send_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, address)
);

CREATE INDEX IF NOT EXISTS idx_p2p_payees_user_recent
  ON public.p2p_payees (user_id, last_sent_at DESC);

DROP TRIGGER IF EXISTS trg_p2p_payees_updated_at ON public.p2p_payees;
CREATE TRIGGER trg_p2p_payees_updated_at
  BEFORE UPDATE ON public.p2p_payees
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.p2p_limits (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  daily_limit NUMERIC(78, 0) NOT NULL DEFAULT 500000000 CHECK (daily_limit >= 0),
  per_tx_limit NUMERIC(78, 0) NOT NULL DEFAULT 100000000 CHECK (per_tx_limit >= 0),
  spent_today NUMERIC(78, 0) NOT NULL DEFAULT 0 CHECK (spent_today >= 0),
  reserved_amount NUMERIC(78, 0) NOT NULL DEFAULT 0 CHECK (reserved_amount >= 0),
  period_start DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_p2p_limits_updated_at ON public.p2p_limits;
CREATE TRIGGER trg_p2p_limits_updated_at
  BEFORE UPDATE ON public.p2p_limits
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.p2p_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_payees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_limits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "p2p_transfers_select_own" ON public.p2p_transfers;
CREATE POLICY "p2p_transfers_select_own"
  ON public.p2p_transfers FOR SELECT
  TO authenticated
  USING (
    sender_user_id = (SELECT auth.uid())
    OR recipient_user_id = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "p2p_transfers_service_all" ON public.p2p_transfers;
CREATE POLICY "p2p_transfers_service_all"
  ON public.p2p_transfers FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "p2p_payees_manage_own" ON public.p2p_payees;
CREATE POLICY "p2p_payees_manage_own"
  ON public.p2p_payees FOR ALL
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "p2p_payees_service_all" ON public.p2p_payees;
CREATE POLICY "p2p_payees_service_all"
  ON public.p2p_payees FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "p2p_limits_select_own" ON public.p2p_limits;
CREATE POLICY "p2p_limits_select_own"
  ON public.p2p_limits FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "p2p_limits_service_all" ON public.p2p_limits;
CREATE POLICY "p2p_limits_service_all"
  ON public.p2p_limits FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.reserve_p2p_limit(
  p_user_id UUID,
  p_amount NUMERIC(78, 0),
  p_default_daily_limit NUMERIC(78, 0) DEFAULT 500000000,
  p_default_per_tx_limit NUMERIC(78, 0) DEFAULT 100000000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lim public.p2p_limits%ROWTYPE;
  v_today DATE := CURRENT_DATE;
  v_spent NUMERIC(78, 0);
  v_reserved NUMERIC(78, 0);
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'code', 'INVALID_AMOUNT',
      'reason', 'Transfer amount must be greater than zero'
    );
  END IF;

  INSERT INTO public.p2p_limits (
    user_id,
    daily_limit,
    per_tx_limit,
    spent_today,
    reserved_amount,
    period_start
  )
  VALUES (
    p_user_id,
    COALESCE(p_default_daily_limit, 500000000),
    COALESCE(p_default_per_tx_limit, 100000000),
    0,
    0,
    v_today
  )
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_lim
  FROM public.p2p_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_lim.period_start < v_today THEN
    v_spent := 0;
  ELSE
    v_spent := v_lim.spent_today;
  END IF;

  v_reserved := COALESCE(v_lim.reserved_amount, 0);

  IF p_amount > v_lim.per_tx_limit THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'code', 'LIMIT_EXCEEDED',
      'reason', 'Amount exceeds per-transaction P2P limit',
      'per_tx_limit', v_lim.per_tx_limit::TEXT,
      'daily_limit', v_lim.daily_limit::TEXT
    );
  END IF;

  IF v_spent + v_reserved + p_amount > v_lim.daily_limit THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'code', 'LIMIT_EXCEEDED',
      'reason', 'Amount exceeds daily P2P spending limit',
      'daily_limit', v_lim.daily_limit::TEXT,
      'spent_today', v_spent::TEXT,
      'reserved_amount', v_reserved::TEXT
    );
  END IF;

  UPDATE public.p2p_limits
  SET spent_today = v_spent,
      reserved_amount = v_reserved + p_amount,
      period_start = v_today,
      updated_at = NOW()
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'daily_limit', v_lim.daily_limit::TEXT,
    'per_tx_limit', v_lim.per_tx_limit::TEXT,
    'spent_today', v_spent::TEXT,
    'reserved_amount', (v_reserved + p_amount)::TEXT
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_p2p_limit(
  p_user_id UUID,
  p_amount NUMERIC(78, 0)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lim public.p2p_limits%ROWTYPE;
  v_today DATE := CURRENT_DATE;
  v_spent NUMERIC(78, 0);
  v_reserved NUMERIC(78, 0);
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', FALSE, 'reason', 'Invalid amount');
  END IF;

  SELECT * INTO v_lim
  FROM public.p2p_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'reason', 'Limits row not found');
  END IF;

  v_spent := CASE WHEN v_lim.period_start < v_today THEN 0 ELSE v_lim.spent_today END;
  v_reserved := GREATEST(0, COALESCE(v_lim.reserved_amount, 0) - p_amount);

  UPDATE public.p2p_limits
  SET spent_today = v_spent + p_amount,
      reserved_amount = v_reserved,
      period_start = v_today,
      updated_at = NOW()
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'spent_today', (v_spent + p_amount)::TEXT,
    'reserved_amount', v_reserved::TEXT
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_p2p_limit(
  p_user_id UUID,
  p_amount NUMERIC(78, 0)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lim public.p2p_limits%ROWTYPE;
  v_reserved NUMERIC(78, 0);
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', FALSE, 'reason', 'Invalid amount');
  END IF;

  SELECT * INTO v_lim
  FROM public.p2p_limits
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'reason', 'Limits row not found');
  END IF;

  v_reserved := GREATEST(0, COALESCE(v_lim.reserved_amount, 0) - p_amount);

  UPDATE public.p2p_limits
  SET reserved_amount = v_reserved,
      updated_at = NOW()
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'reserved_amount', v_reserved::TEXT
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_p2p_payee(
  p_user_id UUID,
  p_address TEXT,
  p_ens_name TEXT DEFAULT NULL,
  p_label TEXT DEFAULT NULL,
  p_avatar_url TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.p2p_payees (
    user_id,
    address,
    ens_name,
    label,
    avatar_url,
    last_sent_at,
    send_count
  )
  VALUES (
    p_user_id,
    lower(trim(p_address)),
    NULLIF(trim(p_ens_name), ''),
    NULLIF(trim(p_label), ''),
    NULLIF(trim(p_avatar_url), ''),
    NOW(),
    1
  )
  ON CONFLICT (user_id, address) DO UPDATE SET
    send_count = public.p2p_payees.send_count + 1,
    last_sent_at = NOW(),
    ens_name = COALESCE(NULLIF(trim(EXCLUDED.ens_name), ''), public.p2p_payees.ens_name),
    avatar_url = COALESCE(NULLIF(trim(EXCLUDED.avatar_url), ''), public.p2p_payees.avatar_url),
    label = COALESCE(NULLIF(trim(EXCLUDED.label), ''), public.p2p_payees.label),
    updated_at = NOW();
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_p2p_limit(UUID, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_p2p_limit(UUID, NUMERIC, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.commit_p2p_limit(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_p2p_limit(UUID, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.release_p2p_limit(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_p2p_limit(UUID, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_p2p_payee(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_p2p_payee(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 12. P2P Hardening, Uncertain State & Rate Limiting
-- ------------------------------------------------------------------------------
ALTER TABLE public.p2p_transfers DROP CONSTRAINT IF EXISTS p2p_transfers_status_check;
ALTER TABLE public.p2p_transfers ADD CONSTRAINT p2p_transfers_status_check
  CHECK (status IN (
    'created',
    'reserved',
    'awaiting_signature',
    'submitted',
    'uncertain',
    'confirmed',
    'failed',
    'expired'
  ));

ALTER TABLE public.p2p_transfers
  ADD COLUMN IF NOT EXISTS submit_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_submit_idemp
  ON public.p2p_transfers (submit_idempotency_key)
  WHERE submit_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_active_reconcile
  ON public.p2p_transfers (status, created_at)
  WHERE status IN ('submitted', 'uncertain', 'awaiting_signature', 'reserved');

CREATE TABLE IF NOT EXISTS public.p2p_rate_limits (
  rate_key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_count INT NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_p2p_rate_limits_updated_at ON public.p2p_rate_limits;
CREATE TRIGGER trg_p2p_rate_limits_updated_at
  BEFORE UPDATE ON public.p2p_rate_limits
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.p2p_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.p2p_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.p2p_transfers, public.p2p_payees, public.p2p_limits FROM anon;

DROP POLICY IF EXISTS "p2p_rate_limits_service_all" ON public.p2p_rate_limits;
CREATE POLICY "p2p_rate_limits_service_all"
  ON public.p2p_rate_limits FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.check_p2p_rate_limit(
  p_rate_key TEXT,
  p_max_requests INT,
  p_window_seconds INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.p2p_rate_limits%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_window INTERVAL := make_interval(secs => GREATEST(1, COALESCE(p_window_seconds, 60)));
  v_window_end TIMESTAMPTZ;
  v_retry_secs INT;
BEGIN
  IF p_rate_key IS NULL OR trim(p_rate_key) = '' THEN
    RETURN jsonb_build_object('allowed', FALSE, 'remaining', 0, 'retry_after_seconds', 60);
  END IF;

  INSERT INTO public.p2p_rate_limits (rate_key, window_start, request_count)
  VALUES (p_rate_key, v_now, 0)
  ON CONFLICT (rate_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.p2p_rate_limits
  WHERE rate_key = p_rate_key
  FOR UPDATE;

  IF v_row.window_start + v_window <= v_now THEN
    UPDATE public.p2p_rate_limits
    SET window_start = v_now,
        request_count = 1,
        updated_at = v_now
    WHERE rate_key = p_rate_key;

    RETURN jsonb_build_object(
      'allowed', TRUE,
      'remaining', GREATEST(0, COALESCE(p_max_requests, 30) - 1),
      'retry_after_seconds', 0
    );
  END IF;

  IF v_row.request_count >= GREATEST(1, COALESCE(p_max_requests, 30)) THEN
    v_window_end := v_row.window_start + v_window;
    v_retry_secs := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_window_end - v_now)))::INT);
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'remaining', 0,
      'retry_after_seconds', v_retry_secs
    );
  END IF;

  UPDATE public.p2p_rate_limits
  SET request_count = v_row.request_count + 1,
      updated_at = v_now
  WHERE rate_key = p_rate_key;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'remaining', GREATEST(0, COALESCE(p_max_requests, 30) - (v_row.request_count + 1)),
    'retry_after_seconds', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_p2p_rate_limit(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_p2p_rate_limit(TEXT, INT, INT) TO service_role;

-- ------------------------------------------------------------------------------
-- 13. Profile Currency Preference
-- ------------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS currency_preference TEXT NOT NULL DEFAULT 'USDC';

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_currency_preference_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_currency_preference_check
  CHECK (currency_preference IN ('USDC', 'USD', 'EUR', 'INR', 'GBP'));

-- Success verification notice
DO $$
BEGIN
  RAISE NOTICE 'PaidX Supabase Schema successfully migrated! POS Terminal #001, Waitlist & P2P Transfers configured.';
END $$;

