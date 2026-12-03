import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Address, Hex } from 'viem';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';
import {
  buildEip3009TypedData,
  DEFAULT_EIP3009_TOKEN_NAME,
  DEFAULT_EIP3009_TOKEN_VERSION,
  generateEip3009Nonce,
} from '../../dashboard/lib/server/eip3009.ts';
import {
  handleTransferSettlement,
  reconcileSingleP2pTransfer,
  type P2pTransferRow,
} from '../../dashboard/lib/server/p2pExecutor.ts';
import {
  checkUserRateLimit,
  createMemoryRateLimitStore,
  redactTransferForViewer,
  sanitizeP2pError,
} from '../../dashboard/lib/server/p2pSecurity.ts';
import type { EnsNetwork } from '../../dashboard/lib/ens/types.ts';

const req = createRequire(new URL('../../dashboard/package.json', import.meta.url));
const { getAddress } = req('viem') as typeof import('../../dashboard/node_modules/viem');
const { privateKeyToAccount } = req('viem/accounts') as typeof import('../../dashboard/node_modules/viem/accounts');

const SENDER_ACCOUNT = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
);
const RECIPIENT_ADDR = getAddress('0x70997970c51812dc3a010c7d01b50e0d17dc79c8');
const SWAPPED_ADDR = getAddress('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
const RELAYER_ADDR = getAddress('0x08ac38a8655a8cb9841582cea092df0f65ff0009');
const USER_ID = '11111111-1111-4111-8111-111111111111';

function makeTransferRow(overrides: Partial<P2pTransferRow> = {}): P2pTransferRow {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: '22222222-2222-4222-8222-222222222222',
    idempotency_key: 'prep_key_1',
    submit_idempotency_key: null,
    sender_user_id: USER_ID,
    sender_address: SENDER_ACCOUNT.address.toLowerCase(),
    recipient_user_id: null,
    recipient_input: 'alice.eth',
    recipient_ens_name: 'alice.eth',
    recipient_address: RECIPIENT_ADDR.toLowerCase(),
    ens_network: 'sepolia',
    ens_verified: true,
    ens_resolved_via: 'sepolia_ens',
    chain_id: CHAIN_ID,
    token_address: PAYMENT_TOKEN_ADDRESS.toLowerCase(),
    amount: '10000000', // 10 USDC
    mode: 'eip3009_relayed',
    status: 'awaiting_signature',
    limit_state: 'reserved',
    nonce: generateEip3009Nonce(),
    valid_after: new Date((nowSec - 30) * 1000).toISOString(),
    valid_before: new Date((nowSec + 600) * 1000).toISOString(),
    tx_hash: null,
    block_number: null,
    note: 'Private dinner split',
    failure_reason: null,
    confirmed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeStatefulMockDb(
  initialTransfer: P2pTransferRow,
  primaryWalletAddress = SENDER_ACCOUNT.address.toLowerCase()
) {
  let row = { ...initialTransfer };
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const auditEvents: Array<{ action: string; entityId?: string | null; meta?: any }> = [];

  function makeFilterBuilder(table: string, initialAction: 'select' | 'update', patch: any = null) {
    const filters: Record<string, unknown> = {};
    const inFilters: Record<string, unknown[]> = {};
    const neqFilters: Record<string, unknown> = {};

    const matchesRow = () => {
      for (const [k, v] of Object.entries(filters)) {
        if ((row as any)[k] !== v) return false;
      }
      for (const [k, vals] of Object.entries(inFilters)) {
        if (!vals.includes((row as any)[k])) return false;
      }
      for (const [k, v] of Object.entries(neqFilters)) {
        if ((row as any)[k] === v) return false;
      }
      return true;
    };

    const executeQuery = () => {
      if (table === 'wallets') {
        if (filters.user_id === USER_ID && filters.is_primary === true) {
          return { data: { id: 'w1', address: primaryWalletAddress, is_primary: true }, error: null };
        }
        return { data: null, error: null };
      }

      if (table === 'p2p_transfers') {
        if (!matchesRow()) return { data: null, error: null };
        if (initialAction === 'update' && patch) {
          row = { ...row, ...patch, updated_at: new Date().toISOString() };
        }
        return { data: { ...row }, error: null };
      }

      return { data: null, error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters[col] = val;
        return builder;
      },
      in(col: string, vals: unknown[]) {
        inFilters[col] = vals;
        return builder;
      },
      neq(col: string, val: unknown) {
        neqFilters[col] = val;
        return builder;
      },
      async maybeSingle() {
        return executeQuery();
      },
      then(resolve: (val: any) => any, reject?: (err: any) => any) {
        return Promise.resolve(executeQuery()).then(resolve, reject);
      },
    };
    return builder;
  }

  const supabase: any = {
    from(table: string) {
      return {
        select() {
          return makeFilterBuilder(table, 'select');
        },
        update(patch: any) {
          return makeFilterBuilder(table, 'update', patch);
        },
        async insert(payload: any) {
          if (table === 'audit_log') {
            auditEvents.push({
              action: payload.action,
              entityId: payload.entity_id,
              meta: payload.meta,
            });
          }
          return { error: null };
        },
      };
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      return { data: { success: true }, error: null };
    },
  };

  return {
    supabase,
    getRow: () => row,
    rpcCalls,
    auditEvents,
  };
}

async function signTransfer(row: P2pTransferRow, targetAddress: Address = RECIPIENT_ADDR): Promise<Hex> {
  const td = buildEip3009TypedData({
    domain: {
      name: DEFAULT_EIP3009_TOKEN_NAME,
      version: DEFAULT_EIP3009_TOKEN_VERSION,
      chainId: BigInt(CHAIN_ID),
      verifyingContract: getAddress(PAYMENT_TOKEN_ADDRESS),
    },
    from: SENDER_ACCOUNT.address,
    to: targetAddress,
    value: BigInt(row.amount),
    validAfter: BigInt(Math.floor(new Date(row.valid_after!).getTime() / 1000)),
    validBefore: BigInt(Math.floor(new Date(row.valid_before!).getTime() / 1000)),
    nonce: row.nonce as Hex,
  });

  return SENDER_ACCOUNT.signTypedData({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message: {
      from: SENDER_ACCOUNT.address,
      to: targetAddress,
      value: BigInt(row.amount),
      validAfter: BigInt(td.message.validAfter),
      validBefore: BigInt(td.message.validBefore),
      nonce: td.message.nonce,
    },
  });
}

function makeMockPublicClient(overrides: Partial<Record<string, any>> = {}) {
  return {
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === 'name') return DEFAULT_EIP3009_TOKEN_NAME;
      if (functionName === 'version') return DEFAULT_EIP3009_TOKEN_VERSION;
      if (functionName === 'authorizationState') return overrides.nonceUsed ?? false;
      if (functionName === 'balanceOf') return overrides.senderBalance ?? 50_000_000n;
      throw new Error(`Unexpected readContract: ${functionName}`);
    },
    async getBalance() {
      return overrides.relayerBalance ?? 10_000_000_000_000_000n; // 0.01 ETH
    },
    async simulateContract() {
      if (overrides.simulateError) throw overrides.simulateError;
      return { result: null };
    },
    async getTransactionReceipt({ hash }: { hash: Hex }) {
      if (overrides.getReceiptError) throw overrides.getReceiptError;
      return overrides.receipt ?? { status: 'success', blockNumber: 900123n, logs: [], transactionHash: hash };
    },
    async getBlockNumber() {
      return 900150n;
    },
    async getLogs() {
      return overrides.logs ?? [];
    },
  };
}

function makeStaticResolve(address: Address, network: EnsNetwork = 'sepolia') {
  return async () => ({
    input: 'alice.eth',
    normalizedInput: 'alice.eth',
    ensName: 'alice.eth',
    ensNormalized: 'alice.eth',
    address,
    avatarUrl: null,
    reverseEnsName: 'alice.eth',
    reverseMatch: true,
    network,
    chainId: CHAIN_ID,
    resolvedVia: 'sepolia_ens' as const,
    baseLinkedAddress: null,
    paidxUserId: null,
    paidxVerifiedEns: false,
    requiresExtraConfirm: false,
    warnings: [],
    resolvedAt: new Date().toISOString(),
  });
}

test('P2P Settlement Security, Address Pinning, Idempotency & Uncertainty', async (t) => {
  await t.test('rejects POST /transfers with 409 ENS_CHANGED when ENS re-points after prepare', async () => {
    const row = makeTransferRow();
    const signature = await signTransfer(row);
    const db = makeStatefulMockDb(row);
    let writeCalled = false;

    const { outcome } = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature,
      },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(SWAPPED_ADDR),
        publicClient: makeMockPublicClient() as any,
        walletClient: {
          async writeContract() {
            writeCalled = true;
            return '0x1111111111111111111111111111111111111111111111111111111111111111';
          },
        },
      }
    );

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.code, 'ENS_CHANGED');
      assert.equal(outcome.httpStatus, 409);
    }
    assert.equal(writeCalled, false);
    assert.equal(db.getRow().status, 'failed');
    assert.equal(db.getRow().limit_state, 'released');
    assert.equal(db.rpcCalls.filter((c) => c.fn === 'release_p2p_limit').length, 1);
    assert.ok(db.auditEvents.some((e) => e.action === 'p2p.fail'));
  });

  await t.test('rejects primary wallet mismatch with 403 and releases limit', async () => {
    const row = makeTransferRow();
    const db = makeStatefulMockDb(row, SWAPPED_ADDR.toLowerCase());

    const { outcome } = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature: '0x1234',
      },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(RECIPIENT_ADDR),
      }
    );

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.code, 'PRIMARY_WALLET_MISMATCH');
      assert.equal(outcome.httpStatus, 403);
    }
    assert.equal(db.getRow().limit_state, 'released');
  });

  await t.test('rejects invalid EIP-712 signature BEFORE spending gas or simulating', async () => {
    const row = makeTransferRow();
    const forgedSig = await signTransfer(row, SWAPPED_ADDR); // signed wrong recipient
    const db = makeStatefulMockDb(row);
    let simulateCalled = false;

    const { outcome } = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature: forgedSig,
      },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(RECIPIENT_ADDR),
        publicClient: {
          ...makeMockPublicClient(),
          async simulateContract() {
            simulateCalled = true;
            return { result: null };
          },
        } as any,
      }
    );

    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'INVALID_SIGNATURE');
    assert.equal(simulateCalled, false);
    assert.equal(db.getRow().limit_state, 'released');
  });

  await t.test('rejects consumed EIP-3009 nonce and RELAYER_LOW_GAS cleanly', async () => {
    const row1 = makeTransferRow();
    const sig1 = await signTransfer(row1);
    const db1 = makeStatefulMockDb(row1);

    const res1 = await handleTransferSettlement(
      { supabase: db1.supabase, userId: USER_ID, transferId: row1.id, signature: sig1 },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(RECIPIENT_ADDR),
        publicClient: makeMockPublicClient({ nonceUsed: true }) as any,
      }
    );
    assert.equal(res1.outcome.ok, false);
    if (!res1.outcome.ok) assert.equal(res1.outcome.code, 'NONCE_ALREADY_USED');
    assert.equal(db1.getRow().limit_state, 'released');

    const row2 = makeTransferRow();
    const sig2 = await signTransfer(row2);
    const db2 = makeStatefulMockDb(row2);

    const res2 = await handleTransferSettlement(
      { supabase: db2.supabase, userId: USER_ID, transferId: row2.id, signature: sig2 },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(RECIPIENT_ADDR),
        publicClient: makeMockPublicClient({ relayerBalance: 100n }) as any,
      }
    );
    assert.equal(res2.outcome.ok, false);
    if (!res2.outcome.ok) {
      assert.equal(res2.outcome.code, 'RELAYER_LOW_GAS');
      assert.equal(res2.outcome.httpStatus, 503);
    }
    assert.equal(db2.getRow().limit_state, 'released');
  });

  await t.test('returns HTTP 202 fast with txHash, persists submit_idempotency_key, and deduplicates replay', async () => {
    const row = makeTransferRow();
    const sig = await signTransfer(row);
    const db = makeStatefulMockDb(row);
    let broadcastCount = 0;

    const deps = {
      relayerAddress: RELAYER_ADDR,
      resolveFn: makeStaticResolve(RECIPIENT_ADDR),
      publicClient: makeMockPublicClient({
        getReceiptError: new Error('not mined yet'),
      }) as any,
      walletClient: {
        async writeContract() {
          broadcastCount += 1;
          return '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Hex;
        },
      },
    };

    const first = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature: sig,
        submitIdempotencyKey: 'submit_idemp_123',
      },
      deps
    );

    assert.equal(first.outcome.ok, true);
    if (first.outcome.ok) {
      assert.equal(first.outcome.httpStatus, 202);
      assert.equal(first.outcome.status, 'submitted');
      assert.equal(first.outcome.txHash, '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    }
    assert.equal(db.getRow().limit_state, 'reserved');
    assert.ok(db.auditEvents.some((e) => e.action === 'p2p.submit'));

    // Replayed submit with same Idempotency-Key must NEVER broadcast again
    const replay = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature: sig,
        submitIdempotencyKey: 'submit_idemp_123',
      },
      deps
    );
    assert.equal(broadcastCount, 1);
    assert.equal(replay.outcome.ok, true);
    if (replay.outcome.ok) {
      assert.equal(replay.outcome.isIdempotentReplay, true);
    }
  });

  await t.test('submit timeout becomes uncertain with limit intact, then settles confirmed once nonceUsed=true', async () => {
    const row = makeTransferRow();
    const sig = await signTransfer(row);
    const db = makeStatefulMockDb(row);

    const timedOut = await handleTransferSettlement(
      {
        supabase: db.supabase,
        userId: USER_ID,
        transferId: row.id,
        signature: sig,
      },
      {
        relayerAddress: RELAYER_ADDR,
        resolveFn: makeStaticResolve(RECIPIENT_ADDR),
        publicClient: makeMockPublicClient() as any,
        walletClient: {
          async writeContract() {
            throw new Error('ETIMEDOUT while broadcasting to RPC');
          },
        },
      }
    );

    assert.equal(timedOut.outcome.ok, false);
    if (!timedOut.outcome.ok) {
      assert.equal(timedOut.outcome.status, 'uncertain');
      assert.equal(timedOut.outcome.code, 'SUBMIT_TIMEOUT');
    }
    assert.equal(db.getRow().status, 'uncertain');
    assert.equal(db.getRow().limit_state, 'reserved');
    assert.equal(db.rpcCalls.filter((c) => c.fn === 'release_p2p_limit').length, 0);
    assert.ok(db.auditEvents.some((e) => e.action === 'p2p.uncertain'));

    // Reconcile once authorizationState proves tx mined on-chain
    const reconciled = await reconcileSingleP2pTransfer(db.supabase, db.getRow(), {
      publicClient: makeMockPublicClient({
        nonceUsed: true,
        logs: [
          {
            transactionHash: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            blockNumber: 900222n,
          },
        ],
      }) as any,
    });

    assert.equal(reconciled.status, 'confirmed');
    assert.equal(reconciled.limit_state, 'committed');
    assert.equal(
      reconciled.tx_hash,
      '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    );
    assert.equal(db.rpcCalls.filter((c) => c.fn === 'commit_p2p_limit').length, 1);

    // Calling reconcile a second time never double-commits
    await reconcileSingleP2pTransfer(db.supabase, db.getRow(), {
      publicClient: makeMockPublicClient({ nonceUsed: true }) as any,
    });
    assert.equal(db.rpcCalls.filter((c) => c.fn === 'commit_p2p_limit').length, 1);
  });

  await t.test('uncertain transfer whose nonce remains unused past validBefore expires & releases once', async () => {
    const expiredRow = makeTransferRow({
      status: 'uncertain',
      valid_before: new Date(Date.now() - 60_000).toISOString(),
    });
    const db = makeStatefulMockDb(expiredRow);

    const reconciled = await reconcileSingleP2pTransfer(db.supabase, db.getRow(), {
      publicClient: makeMockPublicClient({ nonceUsed: false }) as any,
    });

    assert.equal(reconciled.status, 'expired');
    assert.equal(reconciled.limit_state, 'released');
    assert.equal(db.rpcCalls.filter((c) => c.fn === 'release_p2p_limit').length, 1);
    assert.ok(db.auditEvents.some((e) => e.action === 'p2p.expire'));
  });
});

test('P2P Rate Limiting & Error Sanitization', async (t) => {
  await t.test('enforces per-user fixed-window rate limit and returns Retry-After seconds', async () => {
    let now = 1_700_000_000_000;
    const store = createMemoryRateLimitStore(() => now);

    for (let i = 0; i < 3; i++) {
      const res = await checkUserRateLimit({
        userId: 'user-rate-1',
        endpoint: 'prepare',
        maxRequests: 3,
        windowSeconds: 60,
        store,
      });
      assert.equal(res.allowed, true);
    }

    const blocked = await checkUserRateLimit({
      userId: 'user-rate-1',
      endpoint: 'prepare',
      maxRequests: 3,
      windowSeconds: 60,
      store,
    });
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Window rolls over after 60s
    now += 61_000;
    const afterWindow = await checkUserRateLimit({
      userId: 'user-rate-1',
      endpoint: 'prepare',
      maxRequests: 3,
      windowSeconds: 60,
      store,
    });
    assert.equal(afterWindow.allowed, true);
  });

  await t.test('strips RPC URLs, tokens, private values, and SQL internals from errors', () => {
    const dirtyUrl = sanitizeP2pError(
      new Error('Fetch failed at https://eth-sepolia.g.alchemy.com/v2/secret_key_12345\n  at foo')
    );
    assert.ok(!dirtyUrl.includes('alchemy.com'));
    assert.ok(!dirtyUrl.includes('secret_key_12345'));

    const dirtySql = sanitizeP2pError(
      { message: 'relation "p2p_transfers" violates check constraint DETAIL: Key (id)' },
      'Safe fallback error'
    );
    assert.equal(dirtySql, 'Safe fallback error');

    const dirtySecret = sanitizeP2pError('Authorization failed: sb_secret_abc123xyz');
    assert.ok(!dirtySecret.includes('sb_secret_abc123xyz'));
  });

  await t.test('concurrent double-submit on same transferId broadcasts at most once', async () => {
    const row = makeTransferRow();
    const sig = await signTransfer(row);
    const db = makeStatefulMockDb(row);
    let broadcastCount = 0;

    const deps = {
      relayerAddress: RELAYER_ADDR,
      resolveFn: makeStaticResolve(RECIPIENT_ADDR),
      publicClient: makeMockPublicClient() as any,
      walletClient: {
        async writeContract() {
          broadcastCount += 1;
          await new Promise((r) => setTimeout(r, 10));
          return '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as Hex;
        },
      },
    };

    const [a, b] = await Promise.all([
      handleTransferSettlement({ supabase: db.supabase, userId: USER_ID, transferId: row.id, signature: sig }, deps),
      handleTransferSettlement({ supabase: db.supabase, userId: USER_ID, transferId: row.id, signature: sig }, deps),
    ]);

    assert.equal(broadcastCount, 1);
    const okCount = [a.outcome, b.outcome].filter((o) => o.ok).length;
    assert.ok(okCount >= 1);
  });

  await t.test('two parallel limit reservations near daily cap only allow one request', async () => {
    const dailyCap = 100_000_000n;
    let spent = 40_000_000n;
    let reserved = 0n;
    let locked = false;

    async function tryReserve(amount: bigint): Promise<boolean> {
      while (locked) await new Promise((r) => setTimeout(r, 2));
      locked = true;
      try {
        if (spent + reserved + amount > dailyCap) return false;
        reserved += amount;
        return true;
      } finally {
        locked = false;
      }
    }

    const [r1, r2] = await Promise.all([tryReserve(45_000_000n), tryReserve(45_000_000n)]);
    assert.equal([r1, r2].filter(Boolean).length, 1);
    assert.equal(spent + reserved, 85_000_000n);
  });

  await t.test('privacy & RLS policies keep notes, payees, and RPC grants locked down', () => {
    const row = makeTransferRow({ note: 'Private rent split note' });
    const senderView = redactTransferForViewer(row, USER_ID);
    const recipientView = redactTransferForViewer(row, '99999999-9999-4999-8999-999999999999');

    assert.equal(senderView.note, 'Private rent split note');
    assert.equal(recipientView.note, null);

    const mig1 = fs.readFileSync(
      path.resolve(process.cwd(), '../supabase/migrations/20261130090000_p2p_transfers.sql'),
      'utf8'
    );
    const mig2 = fs.readFileSync(
      path.resolve(process.cwd(), '../supabase/migrations/20261130120000_p2p_hardening_and_reconcile.sql'),
      'utf8'
    );

    assert.match(mig1, /ALTER TABLE public\.p2p_transfers ENABLE ROW LEVEL SECURITY/i);
    assert.match(mig1, /ALTER TABLE public\.p2p_payees ENABLE ROW LEVEL SECURITY/i);
    assert.match(mig1, /ALTER TABLE public\.p2p_limits ENABLE ROW LEVEL SECURITY/i);
    assert.match(mig1, /REVOKE ALL ON FUNCTION public\.reserve_p2p_limit.*FROM PUBLIC, anon, authenticated/i);
    assert.match(mig1, /GRANT EXECUTE ON FUNCTION public\.reserve_p2p_limit.*TO service_role/i);
    assert.match(mig2, /REVOKE ALL ON TABLE public\.p2p_transfers, public\.p2p_payees, public\.p2p_limits FROM anon/i);
    assert.match(mig2, /REVOKE ALL ON FUNCTION public\.check_p2p_rate_limit.*FROM PUBLIC, anon, authenticated/i);
    assert.match(mig2, /GRANT EXECUTE ON FUNCTION public\.check_p2p_rate_limit.*TO service_role/i);
  });

  await t.test('reconcile finalizes uncertain tx_hash from ERC-20 Transfer receipt and expires unsubmitted auth', async () => {
    const { encodeEventLogs, encodeAbiParameters, padHex, toHex } = req('viem') as typeof import('../../dashboard/node_modules/viem');
    const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as Hex;
    const fromTopic = padHex(SENDER_ACCOUNT.address, { size: 32 });
    const toTopic = padHex(RECIPIENT_ADDR, { size: 32 });
    const valueData = encodeAbiParameters([{ type: 'uint256' }], [10_000_000n]);
    void encodeEventLogs;
    void toHex;

    const uncertainWithHash = makeTransferRow({
      status: 'uncertain',
      tx_hash: '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    });
    const dbConfirm = makeStatefulMockDb(uncertainWithHash);
    const confirmed = await reconcileSingleP2pTransfer(dbConfirm.supabase, dbConfirm.getRow(), {
      publicClient: makeMockPublicClient({
        receipt: {
          status: 'success',
          blockNumber: 900500n,
          logs: [
            {
              address: PAYMENT_TOKEN_ADDRESS,
              topics: [transferTopic, fromTopic, toTopic],
              data: valueData,
            },
          ],
        },
      }) as any,
    });

    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.limit_state, 'committed');
    assert.equal(dbConfirm.rpcCalls.filter((c) => c.fn === 'commit_p2p_limit').length, 1);

    const expiredAuth = makeTransferRow({
      status: 'awaiting_signature',
      valid_before: new Date(Date.now() - 5_000).toISOString(),
    });
    const dbExpire = makeStatefulMockDb(expiredAuth);
    const expired = await reconcileSingleP2pTransfer(dbExpire.supabase, dbExpire.getRow(), {
      publicClient: makeMockPublicClient() as any,
    });
    assert.equal(expired.status, 'expired');
    assert.equal(expired.limit_state, 'released');
    assert.equal(dbExpire.rpcCalls.filter((c) => c.fn === 'release_p2p_limit').length, 1);
  });

  await t.test('direct_tx mode covers pending 202 submit, confirmed Transfer log, mismatch, and revert', async () => {
    const { encodeAbiParameters, padHex } = req('viem') as typeof import('../../dashboard/node_modules/viem');
    const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as Hex;
    const fromTopic = padHex(SENDER_ACCOUNT.address, { size: 32 });
    const toTopic = padHex(RECIPIENT_ADDR, { size: 32 });
    const validHash = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' as Hex;

    // 1. Invalid txHash -> 400
    const badRow = makeTransferRow({ mode: 'direct_tx', status: 'reserved', recipient_ens_name: null });
    const badDb = makeStatefulMockDb(badRow);
    const badRes = await handleTransferSettlement(
      { supabase: badDb.supabase, userId: USER_ID, transferId: badRow.id, txHash: '0x123' },
      { relayerAddress: RELAYER_ADDR }
    );
    assert.equal(badRes.outcome.ok, false);
    if (!badRes.outcome.ok) assert.equal(badRes.outcome.code, 'INVALID_TX_HASH');

    // 2. Pending receipt -> HTTP 202 submitted
    const pendRow = makeTransferRow({ mode: 'direct_tx', status: 'reserved', recipient_ens_name: null });
    const pendDb = makeStatefulMockDb(pendRow);
    const pendRes = await handleTransferSettlement(
      { supabase: pendDb.supabase, userId: USER_ID, transferId: pendRow.id, txHash: validHash },
      {
        relayerAddress: RELAYER_ADDR,
        publicClient: makeMockPublicClient({ getReceiptError: new Error('not indexed') }) as any,
      }
    );
    assert.equal(pendRes.outcome.ok, true);
    if (pendRes.outcome.ok) {
      assert.equal(pendRes.outcome.httpStatus, 202);
      assert.equal(pendRes.outcome.status, 'submitted');
    }
    assert.equal(pendDb.getRow().limit_state, 'reserved');
    assert.ok(pendDb.auditEvents.some((e) => e.action === 'p2p.submit'));

    // 3. Mined success matching USDC Transfer log -> 200 confirmed + commit
    const okRow = makeTransferRow({ mode: 'direct_tx', status: 'reserved', recipient_ens_name: null });
    const okDb = makeStatefulMockDb(okRow);
    const okRes = await handleTransferSettlement(
      { supabase: okDb.supabase, userId: USER_ID, transferId: okRow.id, txHash: validHash },
      {
        relayerAddress: RELAYER_ADDR,
        publicClient: makeMockPublicClient({
          receipt: {
            status: 'success',
            blockNumber: 901000n,
            logs: [
              {
                address: PAYMENT_TOKEN_ADDRESS,
                topics: [transferTopic, fromTopic, toTopic],
                data: encodeAbiParameters([{ type: 'uint256' }], [10_000_000n]),
              },
            ],
          },
        }) as any,
      }
    );
    assert.equal(okRes.outcome.ok, true);
    if (okRes.outcome.ok) {
      assert.equal(okRes.outcome.httpStatus, 200);
      assert.equal(okRes.outcome.status, 'confirmed');
    }
    assert.equal(okDb.rpcCalls.filter((c) => c.fn === 'commit_p2p_limit').length, 1);

    // 4. Receipt missing/mismatched USDC Transfer log -> 400 TRANSFER_LOG_MISMATCH + release
    const misRow = makeTransferRow({ mode: 'direct_tx', status: 'reserved', recipient_ens_name: null });
    const misDb = makeStatefulMockDb(misRow);
    const misRes = await handleTransferSettlement(
      { supabase: misDb.supabase, userId: USER_ID, transferId: misRow.id, txHash: validHash },
      {
        relayerAddress: RELAYER_ADDR,
        publicClient: makeMockPublicClient({
          receipt: { status: 'success', blockNumber: 901001n, logs: [] },
        }) as any,
      }
    );
    assert.equal(misRes.outcome.ok, false);
    if (!misRes.outcome.ok) assert.equal(misRes.outcome.code, 'TRANSFER_LOG_MISMATCH');
    assert.equal(misDb.rpcCalls.filter((c) => c.fn === 'release_p2p_limit').length, 1);
  });
});
