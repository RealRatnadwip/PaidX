# PaidX Hedera Testnet Setup & Configuration Guide

This guide documents all environment variables and database migrations required to run the PaidX Agentic Wallet end-to-end on Hedera Testnet.

## 1. Database Migrations

Apply all migrations in `supabase/migrations/` in chronological order (including `20261206000000_persistent_mpc_webauthn_oauth.sql`) using `supabase db push` or the Supabase SQL Editor.

## 2. Two-Deployment URL & Secret Architecture

PaidX runs two independent deployments that communicate server-to-server:

1. **Dashboard / Orchestrator Backend (`dashboard/` → Vercel `https://console.paidx.cc`)**
   - Hosts UI, Supabase/Neon persistence, Hedera MPC signing, `/api/mcp`, and internal `/api/mcp/oauth`.
2. **Standalone Public MCP Server (`mcp-server/` → `https://agents.paidx.cc`)**
   - Serves external AI clients on `/mcp`, `/.well-known/oauth-*`, and `/oauth/{register,authorize,token,revoke}`.
   - Calls `${PAIDX_BACKEND_URL}` (`https://console.paidx.cc/api/mcp`) and derives `${PAIDX_BACKEND_URL}/oauth` (`https://console.paidx.cc/api/mcp/oauth`) internally. It does **not** host `/api/mcp/oauth`.

## 3. Required Vercel Dashboard Environment Variables (`dashboard/`)

| Variable | Required For | Description |
|---|---|---|
| `PAIDX_MPC_SERVER_KEY` | MPC Signing & Delegated Sessions | High-entropy secret (>= 32 characters) used for AES-256-GCM encryption of server/agent shares. Fails closed if omitted. |
| `HEDERA_OPERATOR_ID` | Native Account Creation, MPC Enrollment, HCS | Hedera Testnet operator account ID (`0.0.x`). |
| `HEDERA_OPERATOR_KEY` | Native Account Creation, MPC Enrollment, HCS | Hedera Testnet operator private key (DER or `0x` ECDSA hex). |
| `HEDERA_FACILITATOR_URL` | x402 Payments | Base URL of a compliant Hedera x402 facilitator exposing `/supported`, `/verify`, and `/settle`. |
| `HEDERA_HCS_TOPIC_ID` | HCS Audit Trail | Hedera Consensus Service topic ID (`0.0.x`). If omitted, `getOrCreateAuditTopicId` attempts to create one when operator credentials are present. |
| `HEDERA_MIRROR_NODE_URL` | Consensus & Account Verification | Defaults to `https://testnet.mirrornode.hedera.com`. |
| `HEDERA_USDC_TOKEN_ID` | HTS USDC Transfers | Defaults to `0.0.5449156` on Hedera Testnet. |
| `NEXT_PUBLIC_MCP_SERVER_URL` | Dashboard MCP Client Config UI | Set to `https://agents.paidx.cc/mcp` in production (`http://localhost:3002/mcp` locally). |
| `MCP_SESSION_SECRET` | Internal OAuth Store Auth (`/api/mcp/oauth`) | High-entropy shared secret validating `x-paidx-mcp-secret` via constant-time comparison. Server-only; never expose to browser or fall back to `SUPABASE_SECRET_KEY`. |
| `SUPABASE_JWT_SECRET` | Neon DB Adapter Auth | Optional when `NEXT_PUBLIC_SUPABASE_URL` is configured (falls back to Supabase JWKS verification). |
| `WEBAUTHN_RP_ID` | Passkey / WebAuthn | Relying Party ID matching the browser domain (e.g. `localhost` or `console.paidx.cc`). |
| `WEBAUTHN_ALLOWED_ORIGINS` | Passkey / WebAuthn | Comma-separated trusted origins (e.g. `https://console.paidx.cc`). |

## 4. Required Public MCP Server Variables (`mcp-server/` → `https://agents.paidx.cc`)

- `PAIDX_BACKEND_URL`: `https://console.paidx.cc/api/mcp` in production (`http://localhost:3000/api/mcp` locally). Used directly for MCP tool calls and normalized to `https://console.paidx.cc/api/mcp/oauth` for OAuth state persistence.
- `MCP_SESSION_SECRET`: Must match the exact `MCP_SESSION_SECRET` configured on the Dashboard (Vercel) deployment so `x-paidx-mcp-secret` requests to `/api/mcp/oauth` authenticate and fail closed if mismatched or missing.
- `HEDERA_NETWORK`: `testnet`.
- `HEDERA_MIRROR_NODE_URL`: `https://testnet.mirrornode.hedera.com`.
- (Do **not** deploy `PAIDX_MPC_SERVER_KEY` or `SUPABASE_SECRET_KEY` onto the public MCP server.)

## 5. Running Live Hedera Integration Tests

Live network tests are strictly opt-in and never run without explicit operator authorization:

```bash
RUN_HEDERA_INTEGRATION_TESTS=true \
HEDERA_OPERATOR_ID=0.0.<your-account> \
HEDERA_OPERATOR_KEY=<your-key> \
HEDERA_AUDIT_TOPIC_ID=0.0.<your-topic> \
npm test --prefix dashboard
```
