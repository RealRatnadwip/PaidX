-- ==============================================================================
-- PaidX P2P Hardening, Uncertain State & Rate Limiting Migration
-- Migration: 20261130120000_p2p_hardening_and_reconcile.sql
-- Additive, idempotent migration (safe on Supabase & Neon Postgres).
-- ==============================================================================

-- 1. Extend p2p_transfers status enum to include 'uncertain' for ambiguous submit timeouts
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

-- 2. Dedicated idempotency column for POST /api/p2p/transfers submission replays
ALTER TABLE public.p2p_transfers
  ADD COLUMN IF NOT EXISTS submit_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_transfers_submit_idemp
  ON public.p2p_transfers (submit_idempotency_key)
  WHERE submit_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_p2p_transfers_active_reconcile
  ON public.p2p_transfers (status, created_at)
  WHERE status IN ('submitted', 'uncertain', 'awaiting_signature', 'reserved');

-- 3. Server-only Rate Limit Counter Table for /api/p2p/resolve & /api/p2p/prepare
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

-- 4. Atomic Fixed-Window Rate Limiter RPC (service_role only)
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
