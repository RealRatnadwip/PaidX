-- ==============================================================================
-- PaidX Database Reset & Blank Slate Script (drop.sql)
-- WARNING: DESTRUCTIVE! Drops ALL tables, views, triggers, functions, sequences,
--          types in `public` AND deletes ALL users in `auth.users`.
--          Idempotent: safe to run multiple times.
--
-- Usage:
--   1. Run this script in Supabase Dashboard SQL Editor to create a blank slate.
--   2. Run `master.sql` immediately after to recreate the full schema & seeds.
-- ==============================================================================

-- 1. Remove Auth Signup Trigger on auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

-- 2. Delete ALL Supabase Auth Users (cascades to identities, sessions, tokens)
DELETE FROM auth.users;

-- 3. Drop All PaidX Tables (reverse dependency order + CASCADE)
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

-- 4. Drop All PaidX Functions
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

-- 5. Catch-all Sweep: Drop any remaining user-created objects in `public`
--    (skips objects owned by installed Postgres extensions)
DO $$
DECLARE
  r RECORD;
BEGIN
  -- Drop any remaining views
  FOR r IN (
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('v', 'm')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'
      )
  ) LOOP
    EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE;', r.name);
  END LOOP;

  -- Drop any remaining tables
  FOR r IN (
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'
      )
  ) LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE;', r.name);
  END LOOP;

  -- Drop any remaining sequences
  FOR r IN (
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'S'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'
      )
  ) LOOP
    EXECUTE format('DROP SEQUENCE IF EXISTS public.%I CASCADE;', r.name);
  END LOOP;

  -- Drop any remaining custom functions/procedures
  FOR r IN (
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
      )
  ) LOOP
    EXECUTE format('DROP ROUTINE IF EXISTS %s CASCADE;', r.sig);
  END LOOP;

  -- Drop any remaining custom types/enums
  FOR r IN (
    SELECT t.typname AS name
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typtype IN ('e', 'c', 'd')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e'
      )
  ) LOOP
    EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE;', r.name);
  END LOOP;
END $$;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  RAISE NOTICE 'Blank slate created: all public objects dropped and all auth.users deleted. Run master.sql to recreate.';
END $$;
