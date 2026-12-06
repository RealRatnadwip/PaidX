-- ==============================================================================
-- PaidX P2P Transfers, ENS Identity, Saved Payees & Spending Limits
-- Migration: 20261130090000_p2p_transfers.sql
-- Target Chain: Ethereum Sepolia (Chain ID 11155111)
-- ==============================================================================

-- 1. Verified ENS Identity on Profiles
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_name TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ens_verified_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_ens_name_uidx
  ON public.profiles (lower(ens_name))
  WHERE ens_name IS NOT NULL;

-- 2. Peer-to-Peer Transfers Ledger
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

-- 3. Saved & Recent Payees Address Book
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

-- 4. Per-User Daily & Per-Transaction P2P Limits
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

-- 5. Row-Level Security (RLS)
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

-- 6. Atomic P2P Limit Reservation, Commit & Release RPCs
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
