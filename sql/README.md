# PaidX SQL & Supabase Configuration

This directory consolidates all database schemas, migrations, Edge Functions, auth templates, and reset scripts for PaidX in your **[Supabase Dashboard SQL Editor](https://supabase.com/dashboard/project/_/sql)**.

---

## Quick Start

### 1. Full Setup / Migration (`master.sql`)

Open and execute **`master.sql`** in the Supabase SQL Editor.

- **100% Idempotent:** Safe to run on a fresh database or an existing one, and safe to run multiple times without table, column, trigger, function, or policy conflicts.
- **Complete Schema:** Combines all 15 chronological migrations from `migrations/` and all standalone SQL editor patches, including:
  - **Core Auth & Profiles** (`profiles`, `handle_new_user()`, `prevent_client_role_escalation()`, `onboarding_step`, `ens_name`, `currency_preference`)
  - **Wallets & Linking** (`wallets`, `wallet_challenges` for EVM / MetaMask Smart Accounts / Hedera Testnet)
  - **Merchants & POS Hardware** (`merchants`, `pos_devices`, seeded Retail Terminal `#001` / `Apex Retail`)
  - **Cards, Permissions & Payments** (`cards`, `permissions` with ERC-7715 auto-sync triggers, `payments`)
  - **Indexer & Telemetry** (`contract_deployments`, `indexer_cursors`, `chain_events`, `audit_log`)
  - **Waitlist** (`waitlist_subscribers`, `get_waitlist_count()`)
  - **P2P Transfers** (`p2p_transfers`, `p2p_payees`, `p2p_limits`, `p2p_rate_limits`, atomic limit & rate-limit RPCs)
  - **Hedera Agentic Wallet & x402** (`agent_connections`, `agent_policies`, `agent_spending_reservations`, `agent_payments`, `hcs_audit_events`, multi-asset USD-micro `reserve_agent_budget()`, `commit_agent_reservation()`, `release_agent_reservation()`)
  - **Persistent MPC, WebAuthn & OAuth 2.1** (`mpc_keys`, `delegated_agent_sessions`, `mpc_intent_nonces`, `passkey_challenges`, `passkey_credentials`, `oauth_clients`, `oauth_authorization_codes`, `oauth_revoked_tokens`)
  - **Isolated Account Recovery** (`account_recovery_requests`, `account_recovery_audit_log`)
  - **Security & RLS** (`ENABLE ROW LEVEL SECURITY` on all tables, `anon` revokes, authenticated & `service_role` policies)

---

### 2. Full Reset (`drop.sql`)

> **WARNING:** Destructive operation! This deletes all PaidX tables, triggers, functions, and stored data in `public`.

To wipe everything and reset the database:

1. Run **`drop.sql`** in the Supabase SQL Editor.
2. Run **`master.sql`** immediately after to recreate the entire schema and seed data from a clean slate.

*(Optional: `drop.sql` also includes a commented-out `DELETE FROM auth.users;` line if you want to clear Supabase Auth users as well.)*

---

## Directory Structure

```text
sql/
├── master.sql        # Combined, idempotent schema, functions, RLS & seed script
├── drop.sql          # Idempotent teardown script to delete all PaidX objects & data
├── README.md         # This guide
├── config.toml       # Supabase local CLI configuration
├── migrations/       # Chronological Supabase migration history (15 files)
├── functions/        # Supabase Edge Functions (e.g. indexer/)
└── templates/        # Supabase Auth email templates (confirm.html)
```
