# PaidX P2P Transfers, ENS Resolution & Profile API Contract

> **Target Network**: Ethereum Sepolia (`CHAIN_ID = 11155111`)  
> **Settlement Asset**: Circle Sepolia USDC (`0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`, 6 decimals)

---

## Authentication & Common Headers

- **User Auth**: Every user endpoint requires a Supabase session access token:
  ```http
  Authorization: Bearer <supabase_access_token>
  ```
  Missing or invalid credentials return `401 Unauthorized`.
- **Cron Auth (`/api/p2p/reconcile`)**: Accepts either user `Bearer <token>` or `Authorization: Bearer <CRON_SECRET>` (`GET` or `POST`).
- **Idempotency**: Pass `Idempotency-Key: <unique-client-key>` (or `X-Idempotency-Key`). `POST /api/p2p/prepare` requires it (`400 MISSING_IDEMPOTENCY_KEY`); `POST /api/p2p/transfers` accepts it for submit replay protection.
- **Amount Rules**: Request/display amounts must be decimal strings matching `/^\d+(\.\d{1,6})?$/` and strictly `> 0` (e.g., `"12.50"`). Atomic 6-decimal integer strings are used internally and inside `typedData.message.value` / `directTx.amountAtomic`.

---

## P2P Endpoints

### 1. `POST /api/p2p/resolve`

Normalizes (`ENSIP-15`) and resolves an ENS domain, `0x` address, or EIP-681 QR URI. Enforces blocked addresses (zero, `0x...dead`, USDC, PaidX system contracts, Session Relayer) and self-transfer rejection.

- **Rate Limit**: `30` requests per `60s` per user (`429 RATE_LIMITED` + `Retry-After` header).
- **ENS Chain Defaults**: `ENS_NETWORK=sepolia` by default. `ALLOW_MAINNET_ENS_FALLBACK` and `ALLOW_BASE_ENS_COIN_TYPE` (`2147492101n`) are **OFF (`false`) by default**. If explicitly enabled and triggered, `requiresExtraConfirm: true` and `MAINNET_ENS_FALLBACK` / `CROSS_CHAIN_ENS_WARNING` / `RESOLVED_VIA_BASE_RECORD` warnings are returned—frontend **must** require an explicit confirmation step before continuing.

**Request**
```json
{
  "input": "alice.eth",
  "bypassCache": false
}
```

**Response `200 OK`**
```json
{
  "recipient": {
    "input": "alice.eth",
    "normalizedInput": "alice.eth",
    "ensName": "alice.eth",
    "ensNormalized": "alice.eth",
    "address": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "avatarUrl": "https://example.com/avatar.png",
    "reverseEnsName": "alice.eth",
    "reverseMatch": true,
    "network": "sepolia",
    "chainId": 11155111,
    "resolvedVia": "sepolia_ens",
    "baseLinkedAddress": null,
    "paidxUserId": "11111111-1111-4111-8111-111111111111",
    "paidxVerifiedEns": true,
    "requiresExtraConfirm": false,
    "warnings": [],
    "resolvedAt": "2026-11-30T01:30:00.000Z"
  },
  "requiresExtraConfirm": false,
  "prefill": null,
  "limits": {
    "dailyLimit": "500000000",
    "perTxLimit": "100000000",
    "spentToday": "0",
    "reservedAmount": "0",
    "remainingToday": "500000000",
    "periodStart": "2026-11-30"
  }
}
```

---

### 2. `POST /api/p2p/prepare`

Pre-flight reservation and payload builder. Checks primary Sepolia wallet ownership (`wallets.is_primary = true`), runs live uncached ENS verification (`409 ENS_CHANGED` if address drifted from `expectedAddress`), validates USDC balance & relayer ETH floor (`RELAYER_LOW_GAS`), atomically reserves daily/per-tx limit via `reserve_p2p_limit`, inserts `p2p_transfers`, and writes `p2p.create` to `audit_log`.

- **Rate Limit**: `10` requests per `60s` per user (`429 RATE_LIMITED`).
- **Headers**: `Idempotency-Key` (required).

**Request**
```json
{
  "recipientInput": "alice.eth",
  "expectedAddress": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "senderAddress": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  "amount": "12.50",
  "mode": "eip3009_relayed",
  "note": "Dinner split"
}
```

**Response `201 Created` (`eip3009_relayed`)**
```json
{
  "transfer": {
    "id": "22222222-2222-4222-8222-222222222222",
    "status": "awaiting_signature",
    "mode": "eip3009_relayed",
    "amount": "12500000",
    "recipient_address": "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
    "recipient_ens_name": "alice.eth",
    "limit_state": "reserved"
  },
  "recipient": { "...": "ResolvedRecipient" },
  "requiresExtraConfirm": false,
  "typedData": {
    "domain": {
      "name": "USDC",
      "version": "2",
      "chainId": 11155111,
      "verifyingContract": "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
    },
    "types": {
      "TransferWithAuthorization": [
        { "name": "from", "type": "address" },
        { "name": "to", "type": "address" },
        { "name": "value", "type": "uint256" },
        { "name": "validAfter", "type": "uint256" },
        { "name": "validBefore", "type": "uint256" },
        { "name": "nonce", "type": "bytes32" }
      ]
    },
    "primaryType": "TransferWithAuthorization",
    "message": {
      "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      "to": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      "value": "12500000",
      "validAfter": "1795981770",
      "validBefore": "1795982400",
      "nonce": "0x..."
    }
  },
  "directTx": null
}
```
For `mode: "direct_tx"`, `typedData` is `null` and `directTx` is `{ tokenAddress, recipient, amountAtomic, chainId }`. Replays with the same `Idempotency-Key` return `200 OK` with `"isIdempotentReplay": true`.

---

### 3. `POST /api/p2p/transfers`

Settles a prepared transfer. Re-verifies primary wallet ownership, blocked recipients, and live cache-bypass ENS pinning (`409 ENS_CHANGED`), verifies EIP-712 signature & on-chain `authorizationState` before gas, claims an atomic execution lock, broadcasts, persists `tx_hash`, and returns **`202 Accepted`** immediately.

**Request (`eip3009_relayed`)**
```json
{
  "transferId": "22222222-2222-4222-8222-222222222222",
  "signature": "0x...",
  "signedMessage": {
    "to": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
  }
}
```
For `direct_tx`, send `{ "transferId": "...", "txHash": "0x..." }`.

**Response `202 Accepted` (Broadcast / Pending Mining)**
```json
{
  "success": true,
  "status": "submitted",
  "txHash": "0xaaaa...",
  "explorerUrl": "https://sepolia.etherscan.io/tx/0xaaaa...",
  "blockNumber": null,
  "isIdempotentReplay": false,
  "transfer": { "...": "p2p_transfers row" }
}
```

**Response `202 Accepted` (Ambiguous Submit Timeout — `uncertain`)**
```json
{
  "success": false,
  "status": "uncertain",
  "txHash": null,
  "explorerUrl": null,
  "blockNumber": null,
  "code": "SUBMIT_TIMEOUT",
  "error": "RPC timed out while submitting authorization; awaiting reconciliation.",
  "isIdempotentReplay": false,
  "transfer": { "...": "status: 'uncertain', limit_state: 'reserved'" }
}
```
If `direct_tx` has already mined with a matching `Transfer` log, returns `200 OK` with `"status": "confirmed"`.

---

### 4. `GET /api/p2p/transfers` & `GET /api/p2p/transfers/[id]`

- `GET /api/p2p/transfers?limit=50&status=all&direction=all` returns `{ transfers, limits }`.
- `GET /api/p2p/transfers/[id]?sync=1` checks receipts (or `authorizationState` for `uncertain`) on active rows and returns `{ transfer, explorerUrl }`.
- **Privacy**: Sender's private `note` is automatically redacted (`null`) whenever the authenticated caller is not `sender_user_id`.

---

### 5. `GET` / `POST /api/p2p/reconcile`

- Scheduled daily (`0 0 * * *`, Hobby-compatible) via [vercel.json](../dashboard/vercel.json); can also be called more frequently via an external scheduler or manual request.
- Authenticates via `Authorization: Bearer $CRON_SECRET` (`GET` or `POST`, platform-wide 25 rows) or user session JWT (`POST`, caller's active rows only).
- Settles `submitted` / `uncertain` transfers and expires unsubmitted authorizations whose `valid_before` elapsed, committing or releasing `p2p_limits` exact-once.

---

### 6. `GET` / `POST` / `DELETE /api/p2p/payees`

- `GET`: Returns caller's recent & saved payees (`p2p_payees`) and current `limits`.
- `POST`: `{ "input": "alice.eth", "label": "Alice" }` resolves recipient and upserts contact (`201 Created`).
- `DELETE ?id=<uuid>`: Removes a contact belonging to the caller.

---

### 7. `GET` / `POST` / `DELETE /api/p2p/ens/link`

- `GET`: Returns `{ ensName, ensVerifiedAt, wallets }`.
- `POST`: `{ "ensName": "alice.eth", "walletAddress": "0x..." }` verifies `walletAddress` is linked to the caller and currently resolves on-chain for `ensName` (`409 ENS_OWNERSHIP_MISMATCH` if not), storing `profiles.ens_name` & `ens_verified_at`.
- `DELETE`: Unlinks `profiles.ens_name`.

---

## Profile & Onboarding API

### 8. `GET` / `PATCH /api/profile`

Returns masked contact fields (never raw email/phone, never hashes, never bearer tokens or ERC-7715 grant payloads) alongside deterministic 7-stage onboarding progress (`requiredDone / requiredTotal = 3 / 3 = 100%` for P2P-only users).

**`GET` Response `200 OK`**
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "displayName": "Alice",
  "maskedEmail": "a*****e@example.com",
  "maskedPhone": "***-***-5309",
  "role": "user",
  "currencyPreference": "USDC",
  "ensName": "alice.eth",
  "ensVerifiedAt": "2026-11-30T00:02:00.000Z",
  "primaryWallet": {
    "address": "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
    "kind": "eoa",
    "smartAccountUpgraded": false,
    "createdAt": "2026-11-30T00:01:00.000Z"
  },
  "onboarding": {
    "stages": [
      {
        "id": "account_created",
        "title": "Account created",
        "required": true,
        "status": "done",
        "completedAt": "2026-11-30T00:00:00.000Z",
        "unlocks": "Authenticated PaidX console session",
        "cta": { "label": "Sign In", "href": "/auth" }
      }
    ],
    "requiredDone": 3,
    "requiredTotal": 3,
    "percent": 100,
    "nextStage": { "id": "smart_account_upgraded", "status": "optional", "..." : "..." }
  }
}
```
- **Stages**: `account_created` (req), `profile_completed` (req), `wallet_connected` (req), `smart_account_upgraded` (opt), `ens_linked` (opt), `p2p_limits_reviewed` (opt), `first_transfer_sent` (opt).
- **`PATCH /api/profile`**: Accepts **only** `display_name` (`1..64` chars) and `currency_preference` (`USDC | USD | EUR | INR | GBP`). Explicitly rejects `role`, `email`, `phone`, `ens_name`, `onboarding_step`, or `id` with `400 FORBIDDEN_PROFILE_FIELD`.

---

## Error Codes Reference

| Code | HTTP Status | Meaning |
|---|---|---|
| `UNAUTHORIZED` | `401` | Missing or expired Supabase JWT / invalid `CRON_SECRET` |
| `INVALID_RECIPIENT` / `INVALID_AMOUNT` / `UNSUPPORTED_CHAIN` / `INVALID_MODE` | `400` | Input format or chain validation failure |
| `SELF_TRANSFER` / `BLOCKED_ADDRESS` / `BLOCKED_RECIPIENT` | `400` | Attempted send to self, relayer, token contract, burn, or zero address |
| `LIMIT_EXCEEDED` / `INSUFFICIENT_BALANCE` | `400` | Exceeds per-tx/daily P2P cap or wallet USDC balance |
| `FORBIDDEN_PROFILE_FIELD` / `INVALID_PROFILE_UPDATE` | `400` | Disallowed field or invalid display name/currency on `PATCH /api/profile` |
| `WALLET_NOT_LINKED` / `PRIMARY_WALLET_MISMATCH` | `403` | Sender is not caller's `is_primary = true` Sepolia wallet |
| `ENS_NOT_FOUND` / `NOT_FOUND` | `404` | ENS domain has no matching address record or transfer ID not found |
| `ENS_CHANGED` | `409` | Live uncached ENS resolution changed after prepare/signature |
| `IDEMPOTENCY_CONFLICT` / `CONCURRENT_SUBMISSION` / `NONCE_ALREADY_USED` / `TERMINAL_STATUS` | `409` | Duplicate/competing submission or already-consumed nonce |
| `ENS_OWNERSHIP_MISMATCH` / `ENS_ALREADY_CLAIMED` | `409` | ENS domain does not resolve to user's wallet or is claimed by another profile |
| `AUTH_EXPIRED` | `410` | EIP-3009 `validBefore` timestamp elapsed before submission |
| `RATE_LIMITED` | `429` | User exceeded `/resolve` (`30/60s`) or `/prepare` (`10/60s`) window; see `Retry-After` |
| `ENS_RPC_UNAVAILABLE` / `RELAYER_LOW_GAS` / `RELAYER_UNAVAILABLE` / `BROADCAST_FAILED` | `502` / `503` | Upstream RPC or relayer gas unavailable (offer `direct_tx` fallback) |
| `SUBMIT_TIMEOUT` | `202` | Broadcast timed out; `status: "uncertain"`, reservation kept until reconciled |

---

## Client Polling Guidance

1. Call `POST /api/p2p/transfers` and transition immediately to `"Sent"` (`submitted`) or `"Pending Verification"` (`uncertain`) using the returned `txHash` / `explorerUrl`.
2. Poll `GET /api/p2p/transfers/{id}?sync=1`:
   - Poll every **2s** for the first ~20 seconds.
   - Back off to **4s** thereafter until terminal status (`confirmed`, `failed`, or `expired`).
3. If polling continues past ~30–40 seconds, surface a **"Still confirming on Sepolia — safe to leave"** state; `/api/p2p/reconcile` runs on the scheduled daily cron in [vercel.json](../dashboard/vercel.json) (`0 0 * * *`) or on demand via `GET /api/p2p/transfers/{id}?sync=1`.
4. Stop polling immediately upon any terminal status (`confirmed`, `failed`, `expired`).
