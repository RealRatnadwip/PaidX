-- ==============================================================================
-- PaidX Step 9: Profile Display Currency Preference
-- Standalone idempotent script for Supabase Dashboard SQL Editor.
-- ==============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS currency_preference TEXT NOT NULL DEFAULT 'USDC';

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_currency_preference_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_currency_preference_check
  CHECK (currency_preference IN ('USDC', 'USD', 'EUR', 'INR', 'GBP'));
