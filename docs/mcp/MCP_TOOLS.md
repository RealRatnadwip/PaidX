# PaidX Model Context Protocol (MCP) Tools Catalog

The PaidX MCP Server exposes 15 tools across 4 functional domains. External AI agents (such as Claude Desktop, Cursor, or custom OpenAI agents) connect via Streamable HTTP (`POST /mcp` on port 3002 or `/api/mcp` on port 3000) using JSON-RPC 2.0.

---

## Security & Authentication Rule for All Tools
* Every tool execution requires `Authorization: Bearer <paidx_agent_token>`.
* The server computes `SHA-256(token)` and matches it against `agent_connections.api_key_hash`.
* The authenticated `userId`, `walletId`, and `walletAddress` are resolved strictly by the backend — **never** trusted from agent inputs.

---

## 1. Wallet Tools

### `get_connected_wallet`
- **Description**: Retrieves metadata about the currently connected PaidX wallet authorized for this AI agent.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Reads `ctx.walletId`, `ctx.walletAddress`, `ctx.agentName`.
- **Response**: `{ "walletId": "...", "walletAddress": "0.0.5449100", "network": "hedera:testnet", "status": "connected" }`

### `get_wallet_address`
- **Description**: Returns the Hedera Account ID of the connected PaidX wallet.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Returns `{ "address": ctx.walletAddress, "network": "hedera:testnet" }`

### `get_wallet_balance`
- **Description**: Queries on-chain HBAR and token balances for the connected wallet via Hedera Mirror Node.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "asset": { "type": "string", "description": "Optional symbol (USDC, HBAR) or token ID" }
    }
  }
  ```
- **Handler**: Calls `getAccountBalances(ctx.walletAddress)` in `dashboard/lib/hedera/hts.ts`.
- **Response**: `{ "account": "0.0.5449100", "hbarBalance": "15.4200", "tokenBalances": { "0.0.5449156": "50000000" } }`

### `get_supported_assets`
- **Description**: Returns the list of assets supported by the PaidX Hedera x402 payment facilitator.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Returns `SUPPORTED_HEDERA_ASSETS` (USDC with 6 decimals, HBAR with 8 decimals).

### `get_supported_networks`
- **Description**: Returns the blockchain networks supported for agent payments.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Returns `[{ "id": "hedera:testnet", "name": "Hedera Testnet", "chainId": 296, "explorer": "https://hashscan.io/testnet" }]`

---

## 2. Payment Tools

### `prepare_wallet_payment`
- **Description**: Prepares a recipient-directed payment estimate, validating the recipient address, atomic amount, and payment requirements before execution.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "recipient": { "type": "string" },
      "amount": { "type": "string" },
      "asset": { "type": "string" }
    },
    "required": ["recipient", "amount"]
  }
  ```
- **Handler**: Calls `createRecipientPaymentRequirements()` in `dashboard/lib/hedera/x402/requirements.ts`.
- **Response**: `{ "valid": true, "recipient": "0.0.123456", "amountDisplay": "5 USDC", "atomicAmount": "5000000", "feePayer": "0.0.facilitator" }`

### `execute_wallet_payment` *(Core Execution Tool)*
- **Description**: Executes a real recipient-directed payment using the connected PaidX wallet via the Hedera x402 payment protocol. The recipient receives exactly the requested amount.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "recipient": { "type": "string", "description": "Recipient Hedera Account ID (e.g. 0.0.123456)" },
      "amount": { "type": "string", "description": "Amount to send (e.g. '5')" },
      "asset": { "type": "string", "description": "Asset symbol (USDC, HBAR)" },
      "network": { "type": "string", "description": "Network (hedera:testnet)" },
      "paymentReference": { "type": "string", "description": "Optional client memo" }
    },
    "required": ["recipient", "amount"]
  }
  ```
- **Handler**: Calls `orchestrateAgentPayment(ctx, args)` in `dashboard/lib/agent/orchestrator.ts`.
- **Response**:
  ```json
  {
    "success": true,
    "paymentId": "payment_uuid",
    "transactionId": "0.0.123456@1700000000.000000000",
    "hashScanUrl": "https://hashscan.io/testnet/transaction/...",
    "recipient": "0.0.123456",
    "amount": "5000000",
    "amountDisplay": "5 USDC",
    "hcsTopicId": "0.0.5449200",
    "hcsSequenceNumber": 42,
    "status": "confirmed"
  }
  ```

### `get_payment_status`
- **Description**: Retrieves the status of an agent payment by payment ID or transaction ID.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "paymentId": { "type": "string" },
      "transactionId": { "type": "string" }
    }
  }
  ```
- **Handler**: Queries `agent_payments` in Supabase.

### `get_transaction_details`
- **Description**: Fetches on-chain settlement details for a Hedera transaction from the Mirror Node.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "transactionId": { "type": "string" }
    },
    "required": ["transactionId"]
  }
  ```
- **Handler**: Calls `getMirrorTransaction()` in `dashboard/lib/hedera/mirrorNode.ts`.

### `get_payment_history`
- **Description**: Returns historical payments settled by this connected AI agent.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "limit": { "type": "number" }
    }
  }
  ```
- **Handler**: Queries `agent_payments` where `agent_id = ctx.agentId`.

---

## 3. Agent Policy Tools

### `get_agent_permissions`
- **Description**: Returns the capability flags and allowed parameters configured for this agent.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Queries `agent_policies` where `agent_id = ctx.agentId`.
- **Response**: `{ "autonomousPaymentsEnabled": true, "allowedNetworks": ["hedera:testnet"], "allowedAssets": ["USDC", "HBAR"] }`

### `get_agent_spending_limit`
- **Description**: Returns the spending limits, daily budget, monthly budget, and remaining allowance.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Calculates remaining daily budget (`daily_budget - spent_today`).
- **Response**: `{ "maxPerTransaction": "5000000", "dailyBudget": "20000000", "spentToday": "5000000", "remainingToday": "15000000" }`

### `get_agent_spending_history`
- **Description**: Returns active spending reservations and recent budget deductions.
- **Input Schema**: `{ "type": "object", "properties": {} }`
- **Handler**: Queries `agent_spending_reservations` where `agent_id = ctx.agentId`.

### `request_payment_approval`
- **Description**: Queues a payment for human review when limits or policy requires approval.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "recipient": { "type": "string" },
      "amount": { "type": "string" },
      "asset": { "type": "string" },
      "reason": { "type": "string" }
    },
    "required": ["recipient", "amount", "reason"]
  }
  ```
- **Handler**: Inserts a `pending` row in `agent_payments` flagged for console authorization.

---

## 4. Audit Tools (Hedera Native Services Track)

### `get_hedera_payment_audit`
- **Description**: Retrieves immutable audit messages published to the PaidX HCS topic.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "topicId": { "type": "string" },
      "limit": { "type": "number" }
    }
  }
  ```
- **Handler**: Calls `getMirrorTopicMessages(topicId)` in `dashboard/lib/hedera/mirrorNode.ts`.

### `verify_hedera_payment`
- **Description**: Cross-verifies an x402 payment settlement against both the Mirror Node and HCS audit trail.
- **Input Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "transactionId": { "type": "string" }
    },
    "required": ["transactionId"]
  }
  ```
- **Handler**: Checks `tx.result === 'SUCCESS'` from Mirror Node and correlates with HCS sequence logs.
