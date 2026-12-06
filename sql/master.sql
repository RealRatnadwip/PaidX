-- ==============================================================================
-- PaidX Master Idempotent Database Schema & Migrations
-- Combines all Supabase migrations & SQL Editor scripts into one idempotent file.
-- Safe to run multiple times (100% idempotent, zero table/trigger/policy conflicts).
--
-- Target: Supabase Dashboard SQL Editor (https://supabase.com/dashboard/project/_/sql)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Shared Helper Functions
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------------------
-- 2. Profiles Table, Auth Integration & Role Escalation Guard
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  onboarding_step INT NOT NULL DEFAULT 1,
  ens_name TEXT,
  ens_verified_at TIMESTAMPTZ,
  currency_preference TEXT NOT NULL DEFAULT 'USDC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS display_name TEXT;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email TEXT;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS phone TEXT;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS onboarding_step INT NOT NULL DEFAULT 1;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_name TEXT;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_verified_at TIMESTAMPTZ;
  ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS currency_preference TEXT NOT NULL DEFAULT 'USDC';
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('user', 'merchant', 'admin', 'payer', 'normal_user'));

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_onboarding_step_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_onboarding_step_check
  CHECK (onboarding_step BETWEEN 1 AND 5);

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_currency_preference_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_currency_preference_check
  CHECK (currency_preference IN ('USDC', 'USD', 'EUR', 'INR', 'GBP'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_ens_name_uidx
  ON public.profiles (lower(ens_name))
  WHERE ens_name IS NOT NULL;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent any non-service_role caller from escalating their own or another user's role
CREATE OR REPLACE FUNCTION public.prevent_client_role_escalation()
RETURNS TRIGGER AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF TG_OP = 'INSERT' AND NEW.role IS DISTINCT FROM 'user' THEN
      RAISE EXCEPTION 'Only service_role may assign elevated roles';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Only service_role may modify profile roles';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

DROP TRIGGER IF EXISTS trg_block_client_role_escalation ON public.profiles;
CREATE TRIGGER trg_block_client_role_escalation
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_client_role_escalation();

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
-- 3. Wallets & Wallet Challenges Tables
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
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  verification_metadata JSONB DEFAULT '{}'::jsonb,
  evm_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS chain_id BIGINT NOT NULL DEFAULT 11155111;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'eoa';
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS smart_account_upgraded BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS network TEXT DEFAULT 'sepolia';
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS public_key TEXT;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT FALSE;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS verification_metadata JSONB DEFAULT '{}'::jsonb;
  ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS evm_address TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

ALTER TABLE public.wallets DROP CONSTRAINT IF EXISTS wallets_kind_check;
ALTER TABLE public.wallets ADD CONSTRAINT wallets_kind_check
  CHECK (kind IN ('eoa', 'metamask_smart_account', 'hedera'));

-- Remove any duplicate (chain_id, address) rows before enforcing uniqueness so re-runs stay idempotent.
DELETE FROM public.wallets a
USING public.wallets b
WHERE a.chain_id = b.chain_id
  AND a.address = b.address
  AND a.ctid < b.ctid;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wallets_chain_id_address ON public.wallets(chain_id, address);
CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON public.wallets(user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_address ON public.wallets(lower(address));
CREATE INDEX IF NOT EXISTS idx_wallets_user_kind_primary ON public.wallets(user_id, kind, is_primary);

DROP TRIGGER IF EXISTS trg_wallets_updated_at ON public.wallets;
CREATE TRIGGER trg_wallets_updated_at
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Single-use expiring wallet ownership challenges (MetaMask Hedera Testnet linking)
CREATE TABLE IF NOT EXISTS public.wallet_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'hedera:testnet',
  chain_id BIGINT NOT NULL DEFAULT 296,
  action TEXT NOT NULL DEFAULT 'link-metamask-hedera',
  challenge_text TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  used BOOLEAN NOT NULL DEFAULT FALSE,
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_challenges_nonce ON public.wallet_challenges(nonce);
CREATE INDEX IF NOT EXISTS idx_wallet_challenges_user_id ON public.wallet_challenges(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_challenges_address ON public.wallet_challenges(wallet_address);

-- ------------------------------------------------------------------------------
-- 4. Merchants Table & Default System Retail Merchant (#001)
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
  registration_tx_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.merchants ALTER COLUMN owner_user_id DROP NOT NULL;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS business_name TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS slug TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS receiving_address TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS chain_id BIGINT DEFAULT 11155111;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS register_tx_hash TEXT;
  ALTER TABLE public.merchants ADD COLUMN IF NOT EXISTS registration_tx_hash TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

UPDATE public.merchants
SET registration_tx_hash = register_tx_hash
WHERE registration_tx_hash IS NULL AND register_tx_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_merchants_owner_user_id ON public.merchants(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_merchants_owner_user_id ON public.merchants(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_merchants_slug ON public.merchants(slug);
CREATE INDEX IF NOT EXISTS idx_merchants_status ON public.merchants(status);
CREATE INDEX IF NOT EXISTS idx_merchants_payout_address ON public.merchants(lower(payout_address));

DROP TRIGGER IF EXISTS trg_merchants_updated_at ON public.merchants;
CREATE TRIGGER trg_merchants_updated_at
  BEFORE UPDATE ON public.merchants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed Default Retail Merchant (#001 - Apex Retail); omit is_active so generated or regular column both work
INSERT INTO public.merchants (
  id,
  owner_user_id,
  name,
  business_name,
  slug,
  payout_address,
  receiving_address,
  chain_id,
  status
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
  'active'
)
ON CONFLICT (id) DO UPDATE SET
  name = 'Apex Retail',
  business_name = 'Apex Retail',
  slug = '#001',
  payout_address = '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  receiving_address = '0x7B52dcb074EF9C189BDFb0c19bE7094C277a94F6',
  status = 'active',
  updated_at = NOW();

-- ------------------------------------------------------------------------------
-- 5. POS Devices Table & Hardware Terminal (#001)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_uuid TEXT UNIQUE NOT NULL,
  token_hash TEXT,
  device_token_hash TEXT,
  merchant_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'POS Terminal',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.pos_devices ADD COLUMN IF NOT EXISTS token_hash TEXT;
  ALTER TABLE public.pos_devices ADD COLUMN IF NOT EXISTS device_token_hash TEXT;
  ALTER TABLE public.pos_devices ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT 'POS Terminal';
  ALTER TABLE public.pos_devices ALTER COLUMN token_hash DROP NOT NULL;
  ALTER TABLE public.pos_devices ALTER COLUMN device_token_hash DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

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
CREATE INDEX IF NOT EXISTS idx_cards_wallet_id ON public.cards(wallet_id);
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
  grant_payload JSONB DEFAULT '{}'::jsonb,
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
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS grant_payload JSONB DEFAULT '{}'::jsonb;
  ALTER TABLE public.permissions ADD COLUMN IF NOT EXISTS revocation_tx_hash TEXT;
  ALTER TABLE public.permissions ALTER COLUMN period_amount DROP NOT NULL;
  ALTER TABLE public.permissions ALTER COLUMN expiry DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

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
CREATE INDEX IF NOT EXISTS idx_payments_permission_id ON public.payments(permission_id);
CREATE INDEX IF NOT EXISTS idx_payments_idempotency ON public.payments(idempotency_key);

DROP TRIGGER IF EXISTS trg_payments_updated_at ON public.payments;
CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 9. Contract Deployments, Indexer Cursors, Chain Events & Audit Log
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contract_deployments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  deploy_tx_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (chain_id, name)
);

DROP TRIGGER IF EXISTS trg_contract_deployments_updated_at ON public.contract_deployments;
CREATE TRIGGER trg_contract_deployments_updated_at
  BEFORE UPDATE ON public.contract_deployments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.indexer_cursors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address TEXT,
  cursor_name TEXT,
  last_block BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.indexer_cursors ADD COLUMN IF NOT EXISTS cursor_name TEXT;
  ALTER TABLE public.indexer_cursors ADD COLUMN IF NOT EXISTS contract_address TEXT;
  ALTER TABLE public.indexer_cursors ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE public.indexer_cursors ALTER COLUMN contract_address DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_indexer_cursors_chain_contract
  ON public.indexer_cursors(chain_id, COALESCE(contract_address, cursor_name, 'default'));

DROP TRIGGER IF EXISTS trg_indexer_cursors_updated_at ON public.indexer_cursors;
CREATE TRIGGER trg_indexer_cursors_updated_at
  BEFORE UPDATE ON public.indexer_cursors
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.chain_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address TEXT NOT NULL,
  event_name TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index BIGINT,
  block_number BIGINT NOT NULL,
  block_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  args JSONB DEFAULT '{}'::jsonb,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.chain_events ADD COLUMN IF NOT EXISTS log_index BIGINT;
  ALTER TABLE public.chain_events ADD COLUMN IF NOT EXISTS block_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW();
  ALTER TABLE public.chain_events ADD COLUMN IF NOT EXISTS payload JSONB;
  ALTER TABLE public.chain_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_chain_events_tx_hash ON public.chain_events(tx_hash);
CREATE INDEX IF NOT EXISTS idx_chain_events_event_name ON public.chain_events(event_name);

DROP TRIGGER IF EXISTS trg_chain_events_updated_at ON public.chain_events;
CREATE TRIGGER trg_chain_events_updated_at
  BEFORE UPDATE ON public.chain_events
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id UUID,
  meta JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_actor_id ON public.audit_log(actor_id);

DROP TRIGGER IF EXISTS trg_audit_log_updated_at ON public.audit_log;
CREATE TRIGGER trg_audit_log_updated_at
  BEFORE UPDATE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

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
-- 11. Peer-to-Peer (P2P) Transfers, Payees, Limits & Rate Limiting
-- ------------------------------------------------------------------------------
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
  status TEXT NOT NULL DEFAULT 'reserved',
  limit_state TEXT NOT NULL DEFAULT 'reserved'
    CHECK (limit_state IN ('none', 'reserved', 'committed', 'released')),
  nonce TEXT,
  valid_after TIMESTAMPTZ,
  valid_before TIMESTAMPTZ,
  tx_hash TEXT,
  block_number BIGINT,
  note TEXT,
  failure_reason TEXT,
  submit_idempotency_key TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.p2p_transfers ADD COLUMN IF NOT EXISTS submit_idempotency_key TEXT;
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_nonce
  ON public.p2p_transfers (chain_id, sender_address, nonce)
  WHERE nonce IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_tx_hash
  ON public.p2p_transfers (lower(tx_hash))
  WHERE tx_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_submit_idemp
  ON public.p2p_transfers (submit_idempotency_key)
  WHERE submit_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_sender
  ON public.p2p_transfers (sender_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_recipient
  ON public.p2p_transfers (recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_recipient_address
  ON public.p2p_transfers (recipient_address);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_status
  ON public.p2p_transfers (status);

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_active_reconcile
  ON public.p2p_transfers (status, created_at)
  WHERE status IN ('submitted', 'uncertain', 'awaiting_signature', 'reserved');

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

-- P2P Atomic RPCs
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
    user_id, daily_limit, per_tx_limit, spent_today, reserved_amount, period_start
  )
  VALUES (
    p_user_id,
    COALESCE(p_default_daily_limit, 500000000),
    COALESCE(p_default_per_tx_limit, 100000000),
    0, 0, v_today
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
    user_id, address, ens_name, label, avatar_url, last_sent_at, send_count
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

REVOKE ALL ON FUNCTION public.reserve_p2p_limit(UUID, NUMERIC, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_p2p_limit(UUID, NUMERIC, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.commit_p2p_limit(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_p2p_limit(UUID, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.release_p2p_limit(UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_p2p_limit(UUID, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_p2p_payee(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_p2p_payee(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.check_p2p_rate_limit(TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_p2p_rate_limit(TEXT, INT, INT) TO service_role;

-- ------------------------------------------------------------------------------
-- 12. Hedera Agentic Wallet, Spending Policies, Reservations & HCS Audit
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL,
  api_key_hash TEXT UNIQUE NOT NULL,
  api_key_prefix TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_connections_user_id ON public.agent_connections(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_connections_wallet_id ON public.agent_connections(wallet_id);
CREATE INDEX IF NOT EXISTS idx_agent_connections_api_key_hash ON public.agent_connections(api_key_hash);

DROP TRIGGER IF EXISTS trg_agent_connections_updated_at ON public.agent_connections;
CREATE TRIGGER trg_agent_connections_updated_at
  BEFORE UPDATE ON public.agent_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.agent_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID UNIQUE NOT NULL REFERENCES public.agent_connections(id) ON DELETE CASCADE,
  max_amount_per_tx NUMERIC(78, 0) NOT NULL,
  daily_budget NUMERIC(78, 0) NOT NULL,
  monthly_budget NUMERIC(78, 0) NOT NULL,
  spent_today NUMERIC(78, 0) NOT NULL DEFAULT 0,
  spent_this_month NUMERIC(78, 0) NOT NULL DEFAULT 0,
  period_start_date DATE NOT NULL DEFAULT CURRENT_DATE,
  autonomous_payments_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  require_approval_above NUMERIC(78, 0),
  allowed_networks TEXT[] NOT NULL DEFAULT ARRAY['hedera:testnet', 'hedera-testnet'],
  allowed_assets TEXT[] NOT NULL DEFAULT ARRAY['USDC', 'HBAR'],
  allowed_recipients TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_policies_agent_id ON public.agent_policies(agent_id);

DROP TRIGGER IF EXISTS trg_agent_policies_updated_at ON public.agent_policies;
CREATE TRIGGER trg_agent_policies_updated_at
  BEFORE UPDATE ON public.agent_policies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.agent_spending_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES public.agent_connections(id) ON DELETE CASCADE,
  idempotency_key TEXT UNIQUE NOT NULL,
  amount NUMERIC(78, 0) NOT NULL,
  amount_usd_micro NUMERIC(78, 0),
  asset TEXT NOT NULL,
  network TEXT NOT NULL,
  recipient TEXT NOT NULL,
  price_source TEXT,
  price_usd TEXT,
  price_timestamp TIMESTAMPTZ,
  release_reason TEXT,
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.agent_spending_reservations ADD COLUMN IF NOT EXISTS amount_usd_micro NUMERIC(78, 0);
  ALTER TABLE public.agent_spending_reservations ADD COLUMN IF NOT EXISTS price_source TEXT;
  ALTER TABLE public.agent_spending_reservations ADD COLUMN IF NOT EXISTS price_usd TEXT;
  ALTER TABLE public.agent_spending_reservations ADD COLUMN IF NOT EXISTS price_timestamp TIMESTAMPTZ;
  ALTER TABLE public.agent_spending_reservations ADD COLUMN IF NOT EXISTS release_reason TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

UPDATE public.agent_spending_reservations
SET amount_usd_micro = amount
WHERE amount_usd_micro IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_spending_reservations_agent_id ON public.agent_spending_reservations(agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_spending_reservations_idempotency ON public.agent_spending_reservations(idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_spending_reservations_agent_idemp
  ON public.agent_spending_reservations(agent_id, idempotency_key);

DROP TRIGGER IF EXISTS trg_agent_spending_reservations_updated_at ON public.agent_spending_reservations;
CREATE TRIGGER trg_agent_spending_reservations_updated_at
  BEFORE UPDATE ON public.agent_spending_reservations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.agent_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES public.agent_connections(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  reservation_id UUID REFERENCES public.agent_spending_reservations(id) ON DELETE SET NULL,
  recipient TEXT NOT NULL,
  amount_atomic NUMERIC(78, 0) NOT NULL,
  amount_usd_micro NUMERIC(78, 0),
  amount_display TEXT NOT NULL,
  asset TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'hedera:testnet',
  payment_scheme TEXT NOT NULL DEFAULT 'exact',
  price_source TEXT,
  price_usd TEXT,
  price_timestamp TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending',
  hcs_status TEXT NOT NULL DEFAULT 'pending',
  idempotency_key TEXT UNIQUE NOT NULL,
  tx_id TEXT,
  hashscan_url TEXT,
  hcs_topic_id TEXT,
  hcs_sequence_number BIGINT,
  failure_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE public.agent_payments ADD COLUMN IF NOT EXISTS amount_usd_micro NUMERIC(78, 0);
  ALTER TABLE public.agent_payments ADD COLUMN IF NOT EXISTS price_source TEXT;
  ALTER TABLE public.agent_payments ADD COLUMN IF NOT EXISTS price_usd TEXT;
  ALTER TABLE public.agent_payments ADD COLUMN IF NOT EXISTS price_timestamp TIMESTAMPTZ;
  ALTER TABLE public.agent_payments ADD COLUMN IF NOT EXISTS hcs_status TEXT NOT NULL DEFAULT 'pending';
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

ALTER TABLE public.agent_payments DROP CONSTRAINT IF EXISTS agent_payments_status_check;
ALTER TABLE public.agent_payments ADD CONSTRAINT agent_payments_status_check
  CHECK (status IN (
    'pending', 'reserved', 'signing', 'submitting', 'submitted',
    'confirmed', 'failed', 'declined', 'uncertain', 'approval_required', 'approved'
  ));

ALTER TABLE public.agent_payments DROP CONSTRAINT IF EXISTS agent_payments_hcs_status_check;
ALTER TABLE public.agent_payments ADD CONSTRAINT agent_payments_hcs_status_check
  CHECK (hcs_status IN ('pending', 'published', 'pending_retry', 'failed'));

UPDATE public.agent_payments
SET amount_usd_micro = amount_atomic
WHERE amount_usd_micro IS NULL AND upper(asset) = 'USDC';

CREATE INDEX IF NOT EXISTS idx_agent_payments_agent_id ON public.agent_payments(agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_payments_user_id ON public.agent_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_payments_wallet_id ON public.agent_payments(wallet_id);
CREATE INDEX IF NOT EXISTS idx_agent_payments_tx_id ON public.agent_payments(tx_id);
CREATE INDEX IF NOT EXISTS idx_agent_payments_idempotency_key ON public.agent_payments(idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_payments_agent_idemp
  ON public.agent_payments(agent_id, idempotency_key);

DROP TRIGGER IF EXISTS trg_agent_payments_updated_at ON public.agent_payments;
CREATE TRIGGER trg_agent_payments_updated_at
  BEFORE UPDATE ON public.agent_payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.hcs_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES public.agent_payments(id) ON DELETE SET NULL,
  topic_id TEXT NOT NULL,
  sequence_number BIGINT,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  running_hash TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hcs_audit_events_payment_id ON public.hcs_audit_events(payment_id);
CREATE INDEX IF NOT EXISTS idx_hcs_audit_events_topic_id ON public.hcs_audit_events(topic_id);

-- Drop legacy 6-param overload if it exists so 10-param version is unambiguous
DROP FUNCTION IF EXISTS public.reserve_agent_budget(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.reserve_agent_budget(
  p_agent_id UUID,
  p_idempotency_key TEXT,
  p_atomic_amount NUMERIC(78, 0),
  p_asset_symbol TEXT,
  p_network TEXT,
  p_recipient TEXT,
  p_amount_usd_micro NUMERIC(78, 0) DEFAULT NULL,
  p_price_source TEXT DEFAULT NULL,
  p_price_usd TEXT DEFAULT NULL,
  p_price_timestamp TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_agent public.agent_connections%ROWTYPE;
  v_policy public.agent_policies%ROWTYPE;
  v_existing_reservation public.agent_spending_reservations%ROWTYPE;
  v_today DATE := CURRENT_DATE;
  v_current_month DATE := date_trunc('month', CURRENT_DATE)::DATE;
  v_policy_month DATE;
  v_spent_today NUMERIC(78, 0);
  v_spent_this_month NUMERIC(78, 0);
  v_active_reserved NUMERIC(78, 0) := 0;
  v_daily_remaining NUMERIC(78, 0);
  v_normalized_amount NUMERIC(78, 0);
  v_requires_approval BOOLEAN := FALSE;
  v_reservation_id UUID;
BEGIN
  SELECT * INTO v_existing_reservation
  FROM public.agent_spending_reservations
  WHERE agent_id = p_agent_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_reservation.amount <> p_atomic_amount OR
       v_existing_reservation.recipient <> p_recipient OR
       upper(v_existing_reservation.asset) <> upper(p_asset_symbol) OR
       lower(v_existing_reservation.network) <> lower(p_network) THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'code', 'IDEMPOTENCY_CONFLICT',
        'reason', 'Idempotency key was previously used with different payment parameters (amount, recipient, asset, or network).'
      );
    END IF;

    IF v_existing_reservation.status = 'reserved' THEN
      RETURN jsonb_build_object(
        'allowed', TRUE,
        'requires_human_approval', FALSE,
        'reservation_id', v_existing_reservation.id,
        'idempotent_replay', TRUE,
        'normalized_amount_usd_micro', COALESCE(v_existing_reservation.amount_usd_micro, v_existing_reservation.amount)::TEXT
      );
    ELSIF v_existing_reservation.status = 'settled' THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'requires_human_approval', FALSE,
        'code', 'ALREADY_SETTLED',
        'reason', 'This payment intent has already settled on-chain.'
      );
    ELSIF v_existing_reservation.status = 'released' THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'requires_human_approval', FALSE,
        'code', 'ALREADY_RELEASED',
        'reason', 'This payment intent was previously released.'
      );
    END IF;
  END IF;

  SELECT * INTO v_agent
  FROM public.agent_connections
  WHERE id = p_agent_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', FALSE, 'code', 'AGENT_NOT_FOUND', 'reason', 'Agent connection does not exist.');
  END IF;

  IF v_agent.status <> 'active' THEN
    RETURN jsonb_build_object('allowed', FALSE, 'code', 'AGENT_REVOKED', 'reason', 'Agent connection is ' || v_agent.status || '.');
  END IF;

  IF v_agent.expires_at IS NOT NULL AND v_agent.expires_at < NOW() THEN
    RETURN jsonb_build_object('allowed', FALSE, 'code', 'AGENT_EXPIRED', 'reason', 'Agent connection token has expired.');
  END IF;

  SELECT * INTO v_policy
  FROM public.agent_policies
  WHERE agent_id = p_agent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', FALSE, 'code', 'POLICY_NOT_FOUND', 'reason', 'No spending policy configured for this agent.');
  END IF;

  IF v_policy.allowed_networks IS NOT NULL AND array_length(v_policy.allowed_networks, 1) > 0 THEN
    IF NOT (lower(p_network) = ANY (SELECT lower(unnest(v_policy.allowed_networks)))) THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'code', 'NETWORK_NOT_ALLOWED',
        'reason', 'Network ' || p_network || ' is not in allowed networks: [' || array_to_string(v_policy.allowed_networks, ', ') || ']'
      );
    END IF;
  END IF;

  IF v_policy.allowed_assets IS NOT NULL AND array_length(v_policy.allowed_assets, 1) > 0 THEN
    IF NOT (upper(p_asset_symbol) = ANY (SELECT upper(unnest(v_policy.allowed_assets)))) THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'code', 'ASSET_NOT_ALLOWED',
        'reason', 'Asset ' || p_asset_symbol || ' is not in allowed assets: [' || array_to_string(v_policy.allowed_assets, ', ') || ']'
      );
    END IF;
  END IF;

  IF v_policy.allowed_recipients IS NOT NULL AND array_length(v_policy.allowed_recipients, 1) > 0 THEN
    IF NOT (lower(p_recipient) = ANY (SELECT lower(unnest(v_policy.allowed_recipients)))) THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'requires_human_approval', TRUE,
        'code', 'RECIPIENT_NOT_ALLOWLISTED',
        'reason', 'Recipient ' || p_recipient || ' is not in the authorized allowlist.'
      );
    END IF;
  END IF;

  v_normalized_amount := COALESCE(p_amount_usd_micro, p_atomic_amount);

  IF v_normalized_amount > v_policy.max_amount_per_tx THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'requires_human_approval', TRUE,
      'code', 'MAX_AMOUNT_EXCEEDED',
      'reason', 'Normalized amount (' || v_normalized_amount || ' micro-USD) exceeds maximum per-transaction limit (' || v_policy.max_amount_per_tx || ' micro-USD)'
    );
  END IF;

  v_spent_today := v_policy.spent_today;
  v_spent_this_month := v_policy.spent_this_month;
  v_policy_month := date_trunc('month', v_policy.period_start_date)::DATE;

  IF v_policy.period_start_date < v_today THEN
    v_spent_today := 0;
  END IF;

  IF v_policy_month < v_current_month THEN
    v_spent_this_month := 0;
  END IF;

  SELECT COALESCE(SUM(COALESCE(amount_usd_micro, amount)), 0) INTO v_active_reserved
  FROM public.agent_spending_reservations
  WHERE agent_id = p_agent_id
    AND status = 'reserved'
    AND expires_at > NOW();

  IF (v_spent_today + v_active_reserved + v_normalized_amount) > v_policy.daily_budget THEN
    v_daily_remaining := GREATEST(v_policy.daily_budget - (v_spent_today + v_active_reserved), 0);
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'requires_human_approval', TRUE,
      'code', 'DAILY_BUDGET_EXCEEDED',
      'reason', 'Transaction would exceed daily spending budget. Available: ' || v_daily_remaining || ' micro-USD',
      'daily_budget_remaining', v_daily_remaining::TEXT
    );
  END IF;

  IF (v_spent_this_month + v_active_reserved + v_normalized_amount) > v_policy.monthly_budget THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'requires_human_approval', TRUE,
      'code', 'MONTHLY_BUDGET_EXCEEDED',
      'reason', 'Transaction would exceed monthly spending budget.'
    );
  END IF;

  IF NOT v_policy.autonomous_payments_enabled THEN
    v_requires_approval := TRUE;
  ELSIF v_policy.require_approval_above IS NOT NULL AND v_normalized_amount > v_policy.require_approval_above THEN
    v_requires_approval := TRUE;
  END IF;

  IF v_requires_approval THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'requires_human_approval', TRUE,
      'code', 'APPROVAL_REQUIRED',
      'reason', 'Payment requires human approval per agent spending policy.'
    );
  END IF;

  INSERT INTO public.agent_spending_reservations (
    agent_id, idempotency_key, amount, amount_usd_micro, asset, network, recipient,
    price_source, price_usd, price_timestamp, status, expires_at
  ) VALUES (
    p_agent_id, p_idempotency_key, p_atomic_amount, v_normalized_amount, p_asset_symbol,
    p_network, p_recipient, p_price_source, p_price_usd, p_price_timestamp, 'reserved',
    NOW() + INTERVAL '10 minutes'
  )
  RETURNING id INTO v_reservation_id;

  IF v_policy.period_start_date < v_today THEN
    UPDATE public.agent_policies
    SET spent_today = 0,
        spent_this_month = v_spent_this_month,
        period_start_date = v_today,
        updated_at = NOW()
    WHERE agent_id = p_agent_id;
  END IF;

  v_daily_remaining := v_policy.daily_budget - (v_spent_today + v_active_reserved + v_normalized_amount);

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'requires_human_approval', FALSE,
    'reservation_id', v_reservation_id,
    'daily_budget_remaining', v_daily_remaining::TEXT,
    'normalized_amount_usd_micro', v_normalized_amount::TEXT
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_agent_reservation(
  p_agent_id UUID,
  p_reservation_id UUID,
  p_atomic_amount NUMERIC(78, 0)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_today DATE := CURRENT_DATE;
  v_current_month DATE := date_trunc('month', CURRENT_DATE)::DATE;
  v_policy public.agent_policies%ROWTYPE;
  v_reservation public.agent_spending_reservations%ROWTYPE;
  v_spent_today NUMERIC(78, 0);
  v_spent_this_month NUMERIC(78, 0);
  v_deduct_amount NUMERIC(78, 0);
BEGIN
  SELECT * INTO v_reservation
  FROM public.agent_spending_reservations
  WHERE id = p_reservation_id AND agent_id = p_agent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'code', 'RESERVATION_NOT_FOUND', 'reason', 'Spending reservation does not exist for this agent.');
  END IF;

  IF v_reservation.status = 'settled' THEN
    RETURN jsonb_build_object('success', TRUE, 'idempotent', TRUE, 'status', 'already_settled');
  END IF;

  IF v_reservation.status <> 'reserved' THEN
    RETURN jsonb_build_object('success', FALSE, 'code', 'INVALID_RESERVATION_STATUS', 'reason', 'Cannot commit reservation with status: ' || v_reservation.status);
  END IF;

  UPDATE public.agent_spending_reservations
  SET status = 'settled',
      updated_at = NOW()
  WHERE id = p_reservation_id;

  v_deduct_amount := COALESCE(v_reservation.amount_usd_micro, p_atomic_amount);

  SELECT * INTO v_policy
  FROM public.agent_policies
  WHERE agent_id = p_agent_id
  FOR UPDATE;

  IF FOUND THEN
    v_spent_today := v_policy.spent_today;
    v_spent_this_month := v_policy.spent_this_month;

    IF v_policy.period_start_date < v_today THEN
      v_spent_today := 0;
    END IF;

    IF date_trunc('month', v_policy.period_start_date)::DATE < v_current_month THEN
      v_spent_this_month := 0;
    END IF;

    UPDATE public.agent_policies
    SET spent_today = v_spent_today + v_deduct_amount,
        spent_this_month = v_spent_this_month + v_deduct_amount,
        period_start_date = v_today,
        updated_at = NOW()
    WHERE agent_id = p_agent_id;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent', FALSE,
    'status', 'settled',
    'deducted_amount_usd_micro', v_deduct_amount::TEXT
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_agent_reservation(
  p_reservation_id UUID,
  p_reason TEXT DEFAULT 'Payment execution aborted'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_reservation public.agent_spending_reservations%ROWTYPE;
BEGIN
  SELECT * INTO v_reservation
  FROM public.agent_spending_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'code', 'RESERVATION_NOT_FOUND', 'reason', 'Reservation does not exist');
  END IF;

  IF v_reservation.status = 'released' THEN
    RETURN jsonb_build_object('success', TRUE, 'idempotent', TRUE, 'status', 'already_released');
  END IF;

  IF v_reservation.status = 'settled' THEN
    RETURN jsonb_build_object('success', FALSE, 'code', 'CANNOT_RELEASE_SETTLED', 'reason', 'Settled reservations cannot be released');
  END IF;

  UPDATE public.agent_spending_reservations
  SET status = 'released',
      release_reason = p_reason,
      updated_at = NOW()
  WHERE id = p_reservation_id;

  RETURN jsonb_build_object('success', TRUE, 'idempotent', FALSE, 'status', 'released');
END;
$$;

-- ------------------------------------------------------------------------------
-- 13. Persistent MPC, WebAuthn Passkeys, Delegated Sessions & OAuth 2.1 State
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mpc_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID REFERENCES public.wallets(id) ON DELETE CASCADE,
  account_id TEXT UNIQUE NOT NULL,
  curve TEXT NOT NULL CHECK (curve IN ('secp256k1', 'ed25519')),
  public_key_hex TEXT NOT NULL,
  public_key_der TEXT NOT NULL,
  threshold INT NOT NULL DEFAULT 2,
  total_shares INT NOT NULL DEFAULT 3,
  encrypted_agent_share JSONB NOT NULL,
  agent_share_fingerprint TEXT NOT NULL,
  encrypted_server_share JSONB NOT NULL,
  recovery_share_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'rotated')),
  key_rotation_count INT NOT NULL DEFAULT 0,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mpc_keys_account_id ON public.mpc_keys(account_id);
CREATE INDEX IF NOT EXISTS idx_mpc_keys_user_id ON public.mpc_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_mpc_keys_wallet_id ON public.mpc_keys(wallet_id);

DROP TRIGGER IF EXISTS trg_mpc_keys_updated_at ON public.mpc_keys;
CREATE TRIGGER trg_mpc_keys_updated_at
  BEFORE UPDATE ON public.mpc_keys
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.delegated_agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID UNIQUE NOT NULL REFERENCES public.agent_connections(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  public_key_hex TEXT NOT NULL,
  encrypted_session_key JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delegated_agent_sessions_agent_id ON public.delegated_agent_sessions(agent_id);
CREATE INDEX IF NOT EXISTS idx_delegated_agent_sessions_account_id ON public.delegated_agent_sessions(account_id);

DROP TRIGGER IF EXISTS trg_delegated_agent_sessions_updated_at ON public.delegated_agent_sessions;
CREATE TRIGGER trg_delegated_agent_sessions_updated_at
  BEFORE UPDATE ON public.delegated_agent_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.mpc_intent_nonces (
  nonce_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mpc_intent_nonces_account_id ON public.mpc_intent_nonces(account_id);

CREATE TABLE IF NOT EXISTS public.passkey_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('registration', 'authentication')),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_passkey_challenges_user_id ON public.passkey_challenges(user_id);

CREATE TABLE IF NOT EXISTS public.passkey_credentials (
  credential_id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  public_key_spki_b64 TEXT NOT NULL,
  public_key_cose_b64 TEXT,
  algorithm TEXT NOT NULL,
  sign_count BIGINT NOT NULL DEFAULT 0,
  transports TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_passkey_credentials_user_id ON public.passkey_credentials(user_id);

CREATE TABLE IF NOT EXISTS public.oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT,
  redirect_uris TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  grant_types TEXT[] NOT NULL DEFAULT ARRAY['authorization_code', 'refresh_token'],
  response_types TEXT[] NOT NULL DEFAULT ARRAY['code'],
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
  client_id_issued_at BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.oauth_authorization_codes (
  code_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL DEFAULT '',
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL DEFAULT 'S256',
  scope TEXT NOT NULL DEFAULT 'mcp:tools',
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.oauth_revoked_tokens (
  token_id TEXT PRIMARY KEY,
  token_type TEXT NOT NULL CHECK (token_type IN ('access', 'refresh')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 14. Isolated Account Recovery Schema
-- ------------------------------------------------------------------------------
-- Drop deprecated legacy allowlist table if previously created
DROP TABLE IF EXISTS public.recovery_supervisors;

CREATE TABLE IF NOT EXISTS public.account_recovery_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code TEXT UNIQUE NOT NULL,
  status_token_hash TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('forgot_password', 'lost_email', 'forgot_email')),
  identifier_hint TEXT NOT NULL,
  wallet_address TEXT,
  contact_channel TEXT NOT NULL CHECK (contact_channel IN ('in_app', 'email', 'phone', 'telegram')),
  contact_value TEXT,
  user_note TEXT,
  matched_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'approved', 'rejected', 'completed')),
  assigned_to_email TEXT,
  resolution_action TEXT,
  resolution_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recovery_requests_status
  ON public.account_recovery_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_recovery_requests_ref
  ON public.account_recovery_requests(reference_code);

CREATE TABLE IF NOT EXISTS public.account_recovery_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.account_recovery_requests(id) ON DELETE CASCADE,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin')),
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.account_recovery_audit_log
  DROP CONSTRAINT IF EXISTS account_recovery_audit_log_actor_role_check;
ALTER TABLE public.account_recovery_audit_log
  ADD CONSTRAINT account_recovery_audit_log_actor_role_check
  CHECK (actor_role IN ('admin'));

CREATE INDEX IF NOT EXISTS idx_recovery_audit_request
  ON public.account_recovery_audit_log(request_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 15. Row-Level Security (RLS), Grants & Access Policies
-- ------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role, postgres;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role, postgres;

-- Enable RLS on ALL public tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.indexer_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chain_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waitlist_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_payees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.p2p_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_spending_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hcs_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mpc_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delegated_agent_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mpc_intent_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passkey_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passkey_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_revoked_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_recovery_audit_log ENABLE ROW LEVEL SECURITY;

-- Strict anon revokes on sensitive tables
REVOKE ALL ON TABLE public.p2p_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.p2p_transfers, public.p2p_payees, public.p2p_limits FROM anon;
REVOKE ALL ON public.agent_connections, public.agent_policies, public.agent_spending_reservations, public.agent_payments, public.hcs_audit_events FROM anon;
REVOKE ALL ON public.mpc_keys, public.delegated_agent_sessions, public.mpc_intent_nonces, public.passkey_challenges, public.passkey_credentials, public.oauth_clients, public.oauth_authorization_codes, public.oauth_revoked_tokens FROM anon;

-- Profiles policies
DROP POLICY IF EXISTS "Public profiles read" ON public.profiles;
CREATE POLICY "Public profiles read" ON public.profiles FOR SELECT USING (true);

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id);

-- Wallets policies
DROP POLICY IF EXISTS "Users can read own wallets" ON public.wallets;
CREATE POLICY "Users can read own wallets" ON public.wallets FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own wallets" ON public.wallets;
CREATE POLICY "Users can manage own wallets" ON public.wallets FOR ALL USING (auth.uid() = user_id);

-- Wallet Challenges policies
DROP POLICY IF EXISTS challenges_select_own ON public.wallet_challenges;
CREATE POLICY challenges_select_own ON public.wallet_challenges FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS challenges_insert_own ON public.wallet_challenges;
CREATE POLICY challenges_insert_own ON public.wallet_challenges FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS challenges_update_own ON public.wallet_challenges;
CREATE POLICY challenges_update_own ON public.wallet_challenges FOR UPDATE USING (auth.uid() = user_id);

-- Merchants policies
DROP POLICY IF EXISTS "Public can view active merchants" ON public.merchants;
CREATE POLICY "Public can view active merchants" ON public.merchants FOR SELECT USING (status = 'active' OR is_active = true);

DROP POLICY IF EXISTS "Merchants can manage own records" ON public.merchants;
CREATE POLICY "Merchants can manage own records" ON public.merchants FOR ALL USING (auth.uid() = owner_user_id);

-- Cards policies
DROP POLICY IF EXISTS "Users can manage own cards" ON public.cards;
CREATE POLICY "Users can manage own cards" ON public.cards FOR ALL USING (auth.uid() = user_id);

-- Permissions policies
DROP POLICY IF EXISTS "Users can manage own permissions" ON public.permissions;
CREATE POLICY "Users can manage own permissions" ON public.permissions FOR ALL USING (auth.uid() = user_id);

-- Payments policies
DROP POLICY IF EXISTS "Users can view own payments" ON public.payments;
CREATE POLICY "Users can view own payments" ON public.payments FOR SELECT USING (
  auth.uid() = user_id OR
  EXISTS (SELECT 1 FROM public.merchants m WHERE m.id::text = payments.merchant_id::text AND m.owner_user_id = auth.uid())
);

-- POS Devices policies
DROP POLICY IF EXISTS "Service role can manage pos_devices" ON public.pos_devices;
CREATE POLICY "Service role can manage pos_devices" ON public.pos_devices FOR ALL USING (true);

-- Contract Deployments, Chain Events & Audit Log policies
DROP POLICY IF EXISTS "contract_deployments_select_authenticated" ON public.contract_deployments;
CREATE POLICY "contract_deployments_select_authenticated"
  ON public.contract_deployments FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "chain_events_select_authenticated" ON public.chain_events;
CREATE POLICY "chain_events_select_authenticated"
  ON public.chain_events FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "audit_log_select_own" ON public.audit_log;
CREATE POLICY "audit_log_select_own"
  ON public.audit_log FOR SELECT TO authenticated USING (actor_id = (SELECT auth.uid()));

-- Waitlist policies
DROP POLICY IF EXISTS "Allow public waitlist registration" ON public.waitlist_subscribers;
CREATE POLICY "Allow public waitlist registration"
  ON public.waitlist_subscribers FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow service_role full management on waitlist" ON public.waitlist_subscribers;
CREATE POLICY "Allow service_role full management on waitlist"
  ON public.waitlist_subscribers FOR ALL TO service_role USING (true) WITH CHECK (true);

-- P2P policies
DROP POLICY IF EXISTS "p2p_transfers_select_own" ON public.p2p_transfers;
CREATE POLICY "p2p_transfers_select_own"
  ON public.p2p_transfers FOR SELECT TO authenticated
  USING (sender_user_id = (SELECT auth.uid()) OR recipient_user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "p2p_transfers_service_all" ON public.p2p_transfers;
CREATE POLICY "p2p_transfers_service_all"
  ON public.p2p_transfers FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "p2p_payees_manage_own" ON public.p2p_payees;
CREATE POLICY "p2p_payees_manage_own"
  ON public.p2p_payees FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "p2p_payees_service_all" ON public.p2p_payees;
CREATE POLICY "p2p_payees_service_all"
  ON public.p2p_payees FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "p2p_limits_select_own" ON public.p2p_limits;
CREATE POLICY "p2p_limits_select_own"
  ON public.p2p_limits FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "p2p_limits_service_all" ON public.p2p_limits;
CREATE POLICY "p2p_limits_service_all"
  ON public.p2p_limits FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "p2p_rate_limits_service_all" ON public.p2p_rate_limits;
CREATE POLICY "p2p_rate_limits_service_all"
  ON public.p2p_rate_limits FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Hedera Agentic Wallet policies
DROP POLICY IF EXISTS "agent_connections_select_own" ON public.agent_connections;
CREATE POLICY "agent_connections_select_own"
  ON public.agent_connections FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "agent_connections_insert_own" ON public.agent_connections;
CREATE POLICY "agent_connections_insert_own"
  ON public.agent_connections FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "agent_connections_update_own" ON public.agent_connections;
CREATE POLICY "agent_connections_update_own"
  ON public.agent_connections FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "agent_policies_select_own" ON public.agent_policies;
CREATE POLICY "agent_policies_select_own"
  ON public.agent_policies FOR SELECT TO authenticated
  USING (agent_id IN (SELECT id FROM public.agent_connections WHERE user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS "agent_spending_reservations_select_own" ON public.agent_spending_reservations;
CREATE POLICY "agent_spending_reservations_select_own"
  ON public.agent_spending_reservations FOR SELECT TO authenticated
  USING (agent_id IN (SELECT id FROM public.agent_connections WHERE user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS "agent_payments_select_own" ON public.agent_payments;
CREATE POLICY "agent_payments_select_own"
  ON public.agent_payments FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "hcs_audit_events_select_own" ON public.hcs_audit_events;
CREATE POLICY "hcs_audit_events_select_own"
  ON public.hcs_audit_events FOR SELECT TO authenticated
  USING (payment_id IN (SELECT id FROM public.agent_payments WHERE user_id = (SELECT auth.uid())));

-- Passkey Credentials policies
DROP POLICY IF EXISTS "passkey_credentials_select_own" ON public.passkey_credentials;
CREATE POLICY "passkey_credentials_select_own"
  ON public.passkey_credentials FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  RAISE NOTICE 'PaidX master.sql applied successfully (idempotent).';
END $$;
