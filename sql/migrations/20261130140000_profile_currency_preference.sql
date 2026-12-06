-- ==============================================================================
-- PaidX Profile Display Currency Preference
-- Migration: 20261130140000_profile_currency_preference.sql
-- Additive, idempotent migration (safe on Supabase & Neon Postgres).
-- Does not alter profiles.onboarding_step.
-- ==============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS currency_preference TEXT NOT NULL DEFAULT 'USDC';

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_currency_preference_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_currency_preference_check
  CHECK (currency_preference IN ('USDC', 'USD', 'EUR', 'INR', 'GBP'));
