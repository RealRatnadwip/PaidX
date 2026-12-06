-- ==============================================================================
-- PaidX Persistent MPC, WebAuthn Passkeys, Delegated Sessions & OAuth 2.1 State
-- Migration: 20261206000000_persistent_mpc_webauthn_oauth.sql
--
-- Replaces process-local in-memory Maps with durable PostgreSQL storage for:
--   1. 2-of-3 MPC Threshold Keys (encrypted Share 1 & Share 2; Share 3 never stored)
--   2. Delegated Agent Session Keys (encrypted DER private key)
--   3. MPC Signing Intent Replay Nonces
--   4. WebAuthn Passkey Challenges & Credentials
--   5. OAuth 2.1 Clients, Single-Use Authorization Codes & Token Revocations
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. MPC Keys Table (2-of-3 Threshold Key Metadata & Encrypted Shares)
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

-- ------------------------------------------------------------------------------
-- 2. Delegated Agent Sessions Table (Encrypted Session Keys)
-- ------------------------------------------------------------------------------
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

-- ------------------------------------------------------------------------------
-- 3. MPC Intent Replay Nonces
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mpc_intent_nonces (
  nonce_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mpc_intent_nonces_account_id ON public.mpc_intent_nonces(account_id);

-- ------------------------------------------------------------------------------
-- 4. WebAuthn Passkey Challenges (Single-Use, Expiring)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.passkey_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('registration', 'authentication')),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_passkey_challenges_user_id ON public.passkey_challenges(user_id);

-- ------------------------------------------------------------------------------
-- 5. WebAuthn Passkey Credentials
-- ------------------------------------------------------------------------------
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

-- ------------------------------------------------------------------------------
-- 6. OAuth 2.1 Persistent State for Remote MCP Server
-- ------------------------------------------------------------------------------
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
-- 7. Security & Row Level Security (RLS)
-- ------------------------------------------------------------------------------
ALTER TABLE public.mpc_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delegated_agent_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mpc_intent_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passkey_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passkey_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_revoked_tokens ENABLE ROW LEVEL SECURITY;

-- Strict deny for anon role; service_role / server backend handles encrypted shares & OAuth state
REVOKE ALL ON public.mpc_keys FROM anon;
REVOKE ALL ON public.delegated_agent_sessions FROM anon;
REVOKE ALL ON public.mpc_intent_nonces FROM anon;
REVOKE ALL ON public.passkey_challenges FROM anon;
REVOKE ALL ON public.passkey_credentials FROM anon;
REVOKE ALL ON public.oauth_clients FROM anon;
REVOKE ALL ON public.oauth_authorization_codes FROM anon;
REVOKE ALL ON public.oauth_revoked_tokens FROM anon;

-- Passkey credentials: authenticated users may read their own credential IDs (never secret material)
DROP POLICY IF EXISTS "passkey_credentials_select_own" ON public.passkey_credentials;
CREATE POLICY "passkey_credentials_select_own"
  ON public.passkey_credentials FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));
