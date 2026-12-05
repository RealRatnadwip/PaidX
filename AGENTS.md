# PaidX Workspace Agent Instructions

- Scope MCP, Agentic Wallet documentation, and server work to `mcp-server/` (including `mcp-server/src/`, `mcp-server/doc/`, and `mcp-server/.env*`) unless the user explicitly asks to modify another folder (such as `dashboard/`).
- Keep all MCP and Hedera markdown docs inside `mcp-server/doc/` (plus `mcp-server/README.md`).
- Do not reintroduce Neon DB; the project uses Supabase Postgres only.
- Production domain separation:
  - Public MCP server (`mcp-server/`): `https://agents.paidx.cc` (exposes `/mcp`, `/.well-known/*`, `/oauth/*`)
  - Dashboard / backend (`dashboard/`): `https://console.paidx.cc` (`PAIDX_BACKEND_URL=https://console.paidx.cc/api/mcp`, internal `/api/mcp/oauth` authenticated via `MCP_SESSION_SECRET`)
