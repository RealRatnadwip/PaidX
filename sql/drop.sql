-- ==============================================================================
-- PaidX Database Reset & Drop Script (drop.sql)
-- WARNING: DESTRUCTIVE! Drops all PaidX tables, triggers, functions, and data
--          in the `public` schema so you can run `master.sql` from a clean slate.
--          Idempotent: safe to run multiple times.
--
-- Usage:
--   1. Run this script in Supabase Dashboard SQL Editor to wipe PaidX objects.
--   2. Run `master.sql` immediately after to recreate the full schema & seeds.
-- ==============================================================================

-- 1. Remove Auth Signup Trigger on auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

-- 2. Drop All PaidX Tables (reverse dependency order + CASCADE)
DROP TABLE IF EXISTS public.account_recovery_audit_log CASCADE;
DROP TABLE IF EXISTS public.account_recovery_requests CASCADE;
DROP TABLE IF EXISTS public.recovery_supervisors CASCADE;

DROP TABLE IF EXISTS public.oauth_revoked_tokens CASCADE;
DROP TABLE IF EXISTS public.oauth_authorization_codes CASCADE;
DROP TABLE IF EXISTS public.oauth_clients CASCADE;
DROP TABLE IF EXISTS public.passkey_credentials CASCADE;
DROP TABLE IF EXISTS public.passkey_challenges CASCADE;
DROP TABLE IF EXISTS public.mpc_intent_nonces CASCADE;
DROP TABLE IF EXISTS public.delegated_agent_sessions CASCADE;
DROP TABLE IF EXISTS public.mpc_keys CASCADE;

DROP TABLE IF EXISTS public.hcs_audit_events CASCADE;
DROP TABLE IF EXISTS public.agent_payments CASCADE;
DROP TABLE IF EXISTS public.agent_spending_reservations CASCADE;
DROP TABLE IF EXISTS public.agent_policies CASCADE;
DROP TABLE IF EXISTS public.agent_connections CASCADE;

DROP TABLE IF EXISTS public.p2p_rate_limits CASCADE;
DROP TABLE IF EXISTS public.p2p_limits CASCADE;
DROP TABLE IF EXISTS public.p2p_payees CASCADE;
DROP TABLE IF EXISTS public.p2p_transfers CASCADE;

DROP TABLE IF EXISTS public.waitlist_subscribers CASCADE;
DROP TABLE IF EXISTS public.audit_log CASCADE;
DROP TABLE IF EXISTS public.chain_events CASCADE;
DROP TABLE IF EXISTS public.indexer_cursors CASCADE;
DROP TABLE IF EXISTS public.contract_deployments CASCADE;
DROP TABLE IF EXISTS public.payments CASCADE;
DROP TABLE IF EXISTS public.permissions CASCADE;
DROP TABLE IF EXISTS public.cards CASCADE;
DROP TABLE IF EXISTS public.pos_devices CASCADE;
DROP TABLE IF EXISTS public.merchants CASCADE;
DROP TABLE IF EXISTS public.wallet_challenges CASCADE;
DROP TABLE IF EXISTS public.wallets CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;

-- 3. Drop All PaidX Functions
DROP FUNCTION IF EXISTS public.prevent_client_role_escalation() CASCADE;
DROP FUNCTION IF EXISTS public.handle_new_user() CASCADE;
DROP FUNCTION IF EXISTS public.set_updated_at() CASCADE;
DROP FUNCTION IF EXISTS public.sync_cards_tx_hash() CASCADE;
DROP FUNCTION IF EXISTS public.sync_permissions_columns() CASCADE;
DROP FUNCTION IF EXISTS public.get_waitlist_count() CASCADE;

DROP FUNCTION IF EXISTS public.reserve_p2p_limit(UUID, NUMERIC, NUMERIC, NUMERIC) CASCADE;
DROP FUNCTION IF EXISTS public.commit_p2p_limit(UUID, NUMERIC) CASCADE;
DROP FUNCTION IF EXISTS public.release_p2p_limit(UUID, NUMERIC) CASCADE;
DROP FUNCTION IF EXISTS public.upsert_p2p_payee(UUID, TEXT, TEXT, TEXT, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.check_p2p_rate_limit(TEXT, INT, INT) CASCADE;

DROP FUNCTION IF EXISTS public.reserve_agent_budget(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.reserve_agent_budget(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TIMESTAMPTZ) CASCADE;
DROP FUNCTION IF EXISTS public.commit_agent_reservation(UUID, UUID, NUMERIC) CASCADE;
DROP FUNCTION IF EXISTS public.release_agent_reservation(UUID, TEXT) CASCADE;

-- 4. Optional: Uncomment the line below to ALSO delete all Supabase Auth users.
-- DELETE FROM auth.users;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  RAISE NOTICE 'PaidX database objects dropped. Run master.sql to recreate the schema.';
END $$;
