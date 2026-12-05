-- ==============================================================================
-- PaidX Isolated Account Recovery & Super Admin Schema
-- Dedicated ONLY to account recovery & supervisor management (no MCP tables).
-- ==============================================================================

-- 1. Extend profiles.role check to allow 'supervisor' (never 'super_admin' in client rows)
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_role_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('user', 'merchant', 'supervisor', 'admin'));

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

-- 2. Approved Supervisors Allowlist (managed strictly by Super Admin via service_role)
CREATE TABLE IF NOT EXISTS public.recovery_supervisors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  added_by_email TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.recovery_supervisors ENABLE ROW LEVEL SECURITY;

-- 3. Account Recovery Requests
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

ALTER TABLE public.account_recovery_requests ENABLE ROW LEVEL SECURITY;

-- 4. Immutable Audit Log for Super Admin / Supervisor Actions
CREATE TABLE IF NOT EXISTS public.account_recovery_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.account_recovery_requests(id) ON DELETE CASCADE,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('super_admin', 'supervisor')),
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recovery_audit_request
  ON public.account_recovery_audit_log(request_id, created_at DESC);

ALTER TABLE public.account_recovery_audit_log ENABLE ROW LEVEL SECURITY;
