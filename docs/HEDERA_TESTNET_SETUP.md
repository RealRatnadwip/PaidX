# PaidX Hedera Testnet Setup & Configuration Guide

This guide documents all environment variables and database migrations required to run the PaidX Agentic Wallet end-to-end on Hedera Testnet.

## 1. Database Migrations

Apply all migrations in `supabase/migrations/` in chronological order (including `20261206000000_persistent_mpc_webauthn_oauth.sql`):

- For Neon Postgres (`USE_NEON_DB=true`):
  ```bash
  node scripts/migrate-neon.mjs
  ```
- For Supabase Postgres:
  Run `supabase db push` or apply the migrations via the Supabase SQL Editor.

## 2. Required Dashboard Environment Variables (`dashboard/.env.local`)

| Variable | Required For | Description |
|---|---|---|
| `PAIDX_MPC_SERVER_KEY` | MPC Signing & Delegated Sessions | High-entropy secret (>= 32 characters) used for AES-256-GCM encryption of server/agent shares. Fails closed if omitted. |
| `HEDERA_OPERATOR_ID` | Native Account Creation, MPC Enrollment, HCS | Hedera Testnet operator account ID (`0.0.x`). |
| `HEDERA_OPERATOR_KEY` | Native Account Creation, MPC Enrollment, HCS | Hedera Testnet operator private key (DER or `0x` ECDSA hex). |
| `HEDERA_FACILITATOR_URL` | x402 Payments | Base URL of a compliant Hedera x402 facilitator exposing `/supported`, `/verify`, and `/settle`. |
| `HEDERA_HCS_TOPIC_ID` | HCS Audit Trail | Hedera Consensus Service topic ID (`0.0.x`). If omitted, `getOrCreateAuditTopicId` attempts to create one when operator credentials are present. |
| `HEDERA_MIRROR_NODE_URL` | Consensus & Account Verification | Defaults to `https://testnet.mirrornode.hedera.com`. |
| `HEDERA_USDC_TOKEN_ID` | HTS USDC Transfers | Defaults to `0.0.5449156` on Hedera Testnet. |
| `MCP_SESSION_SECRET` | MCP OAuth 2.1 State Persistence | Shared secret between `mcp-server` and `dashboard` (`/api/mcp/oauth`). |
| `SUPABASE_JWT_SECRET` | Neon DB Adapter Auth | Optional when `NEXT_PUBLIC_SUPABASE_URL` is configured (falls back to Supabase JWKS verification). |
| `WEBAUTHN_RP_ID` | Passkey / WebAuthn | Relying Party ID matching the browser domain (e.g. `localhost` or `console.paidx.cc`). |
| `WEBAUTHN_ALLOWED_ORIGINS` | Passkey / WebAuthn | Comma-separated trusted origins (e.g. `https://console.paidx.cc`). |

## 3. Standalone MCP Server Variables (`mcp-server/.env`)

- `PAIDX_BACKEND_URL`: Backend MCP JSON-RPC URL (`https://<dashboard-domain>/api/mcp`).
- `MCP_SESSION_SECRET`: Must match the `MCP_SESSION_SECRET` configured on the dashboard so `/api/mcp/oauth` requests authenticate cleanly.
- `HEDERA_NETWORK`: `testnet`.
- `HEDERA_MIRROR_NODE_URL`: `https://testnet.mirrornode.hedera.com`.

## 4. Running Live Hedera Integration Tests

Live network tests are strictly opt-in and never run without explicit operator authorization:

```bash
RUN_HEDERA_INTEGRATION_TESTS=true \
HEDERA_OPERATOR_ID=0.0.<your-account> \
HEDERA_OPERATOR_KEY=<your-key> \
HEDERA_AUDIT_TOPIC_ID=0.0.<your-topic> \
npm test --prefix dashboard
```
