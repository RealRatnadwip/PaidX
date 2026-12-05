import test from 'node:test';
import assert from 'node:assert';
import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import { PrivateKey, PublicKey, TransferTransaction, AccountId, TransactionId, Hbar } from '@hiero-ledger/sdk';

import { PAIDX_MCP_TOOLS } from '../../dashboard/lib/mcp/tools.ts';
import { setTestMirrorMock } from '../../dashboard/lib/hedera/mirrorNode.ts';
import { setTestSupabaseClient } from '../../dashboard/lib/supabase/server.ts';
import { setTestFacilitatorMock } from '../../dashboard/lib/hedera/x402/facilitator.ts';
import { setTestHcsMock } from '../../dashboard/lib/hedera/hcs.ts';
import { setTestPriceOracleMock, resetTestPriceOracleMock } from '../../dashboard/lib/agent/priceOracle.ts';
import { setTestQueryExecutor } from '../../dashboard/lib/db/neon.ts';
import { NeonDatabaseClient, setTestJwtVerifier } from '../../dashboard/lib/db/neonAdapter.ts';
import { MpcKeyStore } from '../../dashboard/lib/hedera/signing/keyStore.ts';
import { defaultMpcEngine, defaultMpcSigner } from '../../dashboard/lib/hedera/signing/mpcSigner.ts';
import { delegatedSigner } from '../../dashboard/lib/hedera/signing/delegatedSigner.ts';
import {
  prepareMpcAccountAuthorization,
  finalizeMpcAccountAuthorization,
  setTestMpcEnrollmentExecutor,
  clearSubmittedEnrollmentTxIds,
} from '../../dashboard/lib/hedera/signing/mpcEnrollment.ts';
import {
  generatePasskeyRegistrationOptions,
  verifyPasskeyRegistration,
  generatePasskeyAuthenticationOptions,
  verifyPasskeyAuthentication,
  resetPasskeyStore,
} from '../../dashboard/lib/auth/passkey.ts';
import { createNativeHederaAccount } from '../../dashboard/lib/hedera/nativeAccount.ts';
import { validateHederaRuntimeConfig, assertHederaRuntimeConfig } from '../../dashboard/lib/hedera/config.ts';

import { POST as approveRoute } from '../../dashboard/app/api/approvals/approve/route.ts';
import { POST as executeRoute } from '../../dashboard/app/api/approvals/execute/route.ts';
import { POST as reconcileRoute } from '../../dashboard/app/api/payments/reconcile/route.ts';
import { POST as createMpcWalletRoute } from '../../dashboard/app/api/wallets/mpc/create/route.ts';
import { POST as rotateMpcWalletRoute } from '../../dashboard/app/api/wallets/mpc/rotate/route.ts';
import { POST as recoverMpcWalletRoute } from '../../dashboard/app/api/wallets/mpc/recover/route.ts';
import { POST as revokeAgentRoute } from '../../dashboard/app/api/agents/revoke/route.ts';
import { POST as mcpOAuthStateRoute } from '../../dashboard/app/api/mcp/oauth/route.ts';

function createStatefulMockDb() {
  const tables: Record<string, any[]> = {
    wallets: [],
    agent_connections: [],
    agent_policies: [],
    agent_payments: [],
    agent_spending_reservations: [],
    mpc_keys: [],
    delegated_agent_sessions: [],
    mpc_intent_nonces: [],
    passkey_challenges: [],
    passkey_credentials: [],
    oauth_clients: [],
    oauth_authorization_codes: [],
    oauth_revoked_tokens: [],
    hcs_audit_events: [],
  };

  const client: any = {
    tables,
    auth: {
      getUser: async (token?: string) => {
        if (token && token.startsWith('user_')) {
          return { data: { user: { id: token, email: `${token}@paidx.test` } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Unauthorized' } };
      },
    },
    from: (table: string) => {
      const filters: Array<(row: any) => boolean> = [];
      let pendingInsert: any[] | null = null;
      let pendingUpdate: any = null;
      let limitVal: number | null = null;

      const execRows = () => {
        if (!tables[table]) tables[table] = [];
        if (pendingInsert) return pendingInsert;
        let rows = tables[table].filter((r) => filters.every((f) => f(r)));
        if (pendingUpdate) {
          for (const r of rows) Object.assign(r, pendingUpdate);
        }
        if (limitVal !== null) rows = rows.slice(0, limitVal);

        if (table === 'agent_payments') {
          return rows.map((r) => {
            const conn = tables.agent_connections.find((c) => c.id === r.agent_id);
            const wallet = conn ? tables.wallets.find((w) => w.id === conn.wallet_id) : null;
            return {
              ...r,
              agent_connections: conn ? { ...conn, wallets: wallet || null } : null,
            };
          });
        }
        return rows;
      };

      const builder: any = {
        select: () => builder,
        eq: (col: string, val: any) => {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in: (col: string, vals: any[]) => {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        is: (col: string, val: any) => {
          filters.push((r) => (val === null ? r[col] == null : r[col] === val));
          return builder;
        },
        order: () => builder,
        limit: (n: number) => {
          limitVal = n;
          return builder;
        },
        insert: (record: any) => {
          if (!tables[table]) tables[table] = [];
          const items = (Array.isArray(record) ? record : [record]).map((r, i) => ({
            id: r.id || `${table}-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            created_at: r.created_at || new Date().toISOString(),
            updated_at: r.updated_at || new Date().toISOString(),
            ...r,
          }));
          tables[table].push(...items);
          pendingInsert = items;
          return builder;
        },
        update: (updates: any) => {
          pendingUpdate = updates;
          return builder;
        },
        maybeSingle: async () => {
          const rows = execRows();
          return { data: rows[0] || null, error: null };
        },
        single: async () => {
          const rows = execRows();
          return rows[0]
            ? { data: rows[0], error: null }
            : { data: null, error: { message: 'Not found', code: 'PGRST116' } };
        },
        then: (resolve: any, reject: any) => {
          try {
            return Promise.resolve({ data: execRows(), error: null }).then(resolve, reject);
          } catch (e) {
            return Promise.reject(e).then(resolve, reject);
          }
        },
      };

      return builder;
    },
    rpc: async (fn: string, params: any) => {
      if (fn === 'reserve_agent_budget') {
        const resId = `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        tables.agent_spending_reservations.push({
          id: resId,
          agent_id: params.p_agent_id,
          amount: params.p_atomic_amount,
          amount_usd_micro: params.p_amount_usd_micro,
          status: 'reserved',
          expires_at: new Date(Date.now() + 600000).toISOString(),
        });
        return {
          data: JSON.stringify({
            allowed: true,
            requires_human_approval: false,
            reservation_id: resId,
            normalized_amount_usd_micro: params.p_amount_usd_micro,
          }),
          error: null,
        };
      }
      if (fn === 'commit_agent_reservation') {
        const r = tables.agent_spending_reservations.find((x) => x.id === params.p_reservation_id);
        if (r) r.status = 'settled';
        return { data: JSON.stringify({ success: true }), error: null };
      }
      if (fn === 'release_agent_reservation') {
        const r = tables.agent_spending_reservations.find((x) => x.id === params.p_reservation_id);
        if (r && r.status === 'reserved') r.status = 'released';
        return { data: JSON.stringify({ success: true }), error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
  };

  return client;
}

function buildAuthData(rpId: string, signCount: number, flagsByte = 0x05): Buffer {
  const rpIdHash = crypto.createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([flagsByte]);
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  return Buffer.concat([rpIdHash, flags, counter]);
}

function createSignedAssertion(params: {
  challenge: string;
  credentialId: string;
  privateKey: crypto.KeyObject;
  signCount: number;
  rpId?: string;
  origin?: string;
}) {
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: params.challenge,
      origin: params.origin || 'http://localhost:3000',
    })
  ).toString('base64url');
  const authData = buildAuthData(params.rpId || 'localhost', params.signCount);
  const clientHash = crypto.createHash('sha256').update(Buffer.from(clientDataJSON, 'base64url')).digest();
  const signedData = Buffer.concat([authData, clientHash]);
  const signature = crypto.sign('sha256', signedData, params.privateKey).toString('base64url');
  return {
    credentialId: params.credentialId,
    clientDataJSON,
    authenticatorData: authData.toString('base64url'),
    signature,
  };
}

test('PaidX Agentic Wallet Stabilization & Security Regression Suite', async (t) => {
  const prevMpcKey = process.env.PAIDX_MPC_SERVER_KEY;
  const prevJwtSecret = process.env.SUPABASE_JWT_SECRET;
  const prevSupaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevMcpSecret = process.env.MCP_SESSION_SECRET;

  process.env.PAIDX_MPC_SERVER_KEY = 'regression-suite-mpc-server-key-at-least-32-chars!';

  t.after(() => {
    setTestSupabaseClient(null);
    setTestMirrorMock(null);
    setTestFacilitatorMock(null);
    setTestHcsMock(null);
    resetTestPriceOracleMock();
    setTestQueryExecutor(null);
    setTestJwtVerifier(null);
    setTestMpcEnrollmentExecutor(null);
    clearSubmittedEnrollmentTxIds();
    resetPasskeyStore();
    defaultMpcSigner.clearWarmCache();
    delegatedSigner.clearWarmCache();

    if (prevMpcKey !== undefined) process.env.PAIDX_MPC_SERVER_KEY = prevMpcKey;
    else delete process.env.PAIDX_MPC_SERVER_KEY;
    if (prevJwtSecret !== undefined) process.env.SUPABASE_JWT_SECRET = prevJwtSecret;
    else delete process.env.SUPABASE_JWT_SECRET;
    if (prevSupaUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupaUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (prevMcpSecret !== undefined) process.env.MCP_SESSION_SECRET = prevMcpSecret;
    else delete process.env.MCP_SESSION_SECRET;
  });

  // --------------------------------------------------------------------------
  // Phase 1: get_wallet_status Balance & Policy Accuracy
  // --------------------------------------------------------------------------
  await t.test('Phase 1: get_wallet_status returns accurate hbar/usdc balances, policy status, and surfaces errors', async () => {
    const db = createStatefulMockDb();
    db.tables.wallets.push({
      id: 'w-p1',
      user_id: 'user_p1',
      address: '0.0.10001',
      kind: 'hedera',
      verification_metadata: { passkey_enrolled: true },
    });
    db.tables.agent_policies.push({
      agent_id: 'agt-p1',
      max_amount_per_tx: '5000000',
      daily_budget: '20000000',
      monthly_budget: '100000000',
      spent_today: '0',
      spent_this_month: '0',
      autonomous_payments_enabled: false,
      period_start_date: new Date().toISOString().split('T')[0],
    });
    setTestSupabaseClient(db);

    setTestMirrorMock({
      getBalance: async () => ({
        balance: 250000000, // 2.5 HBAR
        tokens: [{ token_id: '0.0.5449156', balance: 12500000 }], // 12.5 USDC
      }),
    });

    const tool = PAIDX_MCP_TOOLS.find((t) => t.name === 'get_wallet_status')!;
    const res = await tool.handler(
      { agentId: 'agt-p1', agentName: 'A1', userId: 'user_p1', walletId: 'w-p1', walletAddress: '0.0.10001' },
      {}
    );

    assert.strictEqual(res.balanceStatus, 'ok');
    assert.strictEqual(res.balances.hbar, '2.5000');
    assert.strictEqual(res.balances.usdc, '12.5');
    assert.strictEqual(res.autonomousPaymentsEnabled, false);
    assert.strictEqual(res.passkeySecured, true);

    // Mirror node error must not be silently reported as zero balance without error metadata
    setTestMirrorMock({
      getBalance: async () => {
        throw new Error('Mirror node offline');
      },
    });
    const errRes = await tool.handler(
      { agentId: 'agt-p1', agentName: 'A1', userId: 'user_p1', walletId: 'w-p1', walletAddress: '0.0.10001' },
      {}
    );
    assert.strictEqual(errRes.balanceStatus, 'unavailable');
    assert.match(errRes.balanceError, /Mirror node offline/);
  });

  // --------------------------------------------------------------------------
  // Phase 2: Approval Execution State Machine (No Double-CAS, No Stuck State)
  // --------------------------------------------------------------------------
  await t.test('Phase 2: Approval execution lifecycle, concurrency, failure rollback, uncertain timeout & reconciliation', async () => {
    const db = createStatefulMockDb();
    const userId = 'user_approver_1';
    const payerAcc = '0.0.70001';
    const recipientAcc = '0.0.70002';

    const mpcKey = defaultMpcEngine.generateThresholdKey(payerAcc, 'secp256k1');
    setTestSupabaseClient(db);
    await defaultMpcSigner.persistMpcKey(mpcKey, { userId, walletId: 'w-app-1' });

    db.tables.wallets.push({ id: 'w-app-1', user_id: userId, address: payerAcc, kind: 'hedera' });
    db.tables.agent_connections.push({ id: 'agt-app-1', user_id: userId, wallet_id: 'w-app-1', agent_name: 'ApproverBot', status: 'active' });
    db.tables.agent_policies.push({
      agent_id: 'agt-app-1',
      max_amount_per_tx: '5000000',
      daily_budget: '20000000',
      monthly_budget: '100000000',
      spent_today: '0',
      spent_this_month: '0',
      autonomous_payments_enabled: true,
    });

    setTestMirrorMock({
      getAccount: async (acc) => ({
        account: acc,
        alias: null,
        auto_renew_period: 7776000,
        balance: { balance: 1000000000, timestamp: '1', tokens: [] },
        deleted: false,
        evm_address: '0x1111111111111111111111111111111111111111',
        key: { _type: 'ECDSA_SECP256K1', key: '0x' + mpcKey.publicKeyHex },
      }),
      getTransaction: async (txId) => ({
        transaction_id: txId,
        consensus_timestamp: '1730000000.000000001',
        result: 'SUCCESS',
        charged_tx_fee: 100000,
        transfers: [
          { account: payerAcc, amount: -50000000 },
          { account: recipientAcc, amount: 50000000 },
        ],
      }),
    });

    setTestPriceOracleMock(async () => ({
      assetSymbol: 'HBAR',
      priceUsd: '0.100000',
      priceMicroUsd: 100000n,
      source: 'test_oracle',
      timestamp: Date.now(),
      decimals: 6,
    }));

    setTestHcsMock({
      publish: async () => ({ success: true, topicId: '0.0.99999', sequenceNumber: 42 }),
    });

    setTestFacilitatorMock({
      supported: async () => ({ networks: ['hedera:testnet'], schemes: ['exact'], assets: ['0.0.0', '0.0.5449156'], methods: ['cryptoTransfer'], feePayerAccount: '0.0.5449100' }),
      verify: async () => ({ valid: true }),
      settle: async (payload) => {
        const tx = TransferTransaction.fromBytes(Buffer.from(payload.transactionBytes, 'base64'));
        return { success: true, transactionId: tx.transactionId!.toString(), hashScanUrl: 'https://hashscan.io/testnet/tx/1' };
      },
    });

    // 1. Happy path: approval_required -> approved -> confirmed
    db.tables.agent_payments.push({
      id: 'pay-happy-1',
      agent_id: 'agt-app-1',
      user_id: userId,
      wallet_id: 'w-app-1',
      recipient: recipientAcc,
      amount_atomic: '50000000', // 0.5 HBAR
      amount_display: '0.5 HBAR',
      asset: 'HBAR',
      asset_id: '0.0.0',
      network: 'hedera:testnet',
      status: 'approval_required',
      idempotency_key: 'agt-app-1:intent-happy-1',
      price_timestamp: new Date().toISOString(),
    });

    const appRes = await approveRoute(
      new NextRequest('http://localhost:3000/api/approvals/approve', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: 'pay-happy-1' }),
      })
    );
    assert.strictEqual(appRes.status, 200);

    // Concurrent execution attempt: two simultaneous calls -> exactly 1 succeeds, 1 gets 409 Conflict
    const [exec1, exec2] = await Promise.all([
      executeRoute(
        new NextRequest('http://localhost:3000/api/approvals/execute', {
          method: 'POST',
          headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId: 'pay-happy-1' }),
        })
      ),
      executeRoute(
        new NextRequest('http://localhost:3000/api/approvals/execute', {
          method: 'POST',
          headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId: 'pay-happy-1' }),
        })
      ),
    ]);

    const statuses = [exec1.status, exec2.status].sort();
    assert.deepStrictEqual(statuses, [200, 409], 'One concurrent execution must succeed (200) and the other must get 409 Conflict');
    const settledRecord = db.tables.agent_payments.find((p: any) => p.id === 'pay-happy-1');
    assert.strictEqual(settledRecord.status, 'confirmed');
    const settledRes = db.tables.agent_spending_reservations.find((r: any) => r.id === settledRecord.reservation_id);
    assert.strictEqual(settledRes.status, 'settled');

    // Duplicate execution after confirmation must be rejected cleanly
    const dupRes = await executeRoute(
      new NextRequest('http://localhost:3000/api/approvals/execute', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: 'pay-happy-1' }),
      })
    );
    assert.strictEqual(dupRes.status, 400);

    // 2. Facilitator failure -> must NOT leave payment stuck in 'submitting', must release reservation & mark 'failed'
    setTestFacilitatorMock({
      supported: async () => {
        throw new Error('Facilitator down');
      },
    });
    db.tables.agent_payments.push({
      id: 'pay-fail-fac',
      agent_id: 'agt-app-1',
      user_id: userId,
      wallet_id: 'w-app-1',
      recipient: recipientAcc,
      amount_atomic: '50000000',
      amount_display: '0.5 HBAR',
      asset: 'HBAR',
      asset_id: '0.0.0',
      network: 'hedera:testnet',
      status: 'approved',
      idempotency_key: 'agt-app-1:intent-fail-fac',
      price_timestamp: new Date().toISOString(),
    });

    const facFailRes = await executeRoute(
      new NextRequest('http://localhost:3000/api/approvals/execute', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: 'pay-fail-fac' }),
      })
    );
    assert.strictEqual(facFailRes.status, 502);
    const failedRow = db.tables.agent_payments.find((p: any) => p.id === 'pay-fail-fac');
    assert.strictEqual(failedRow.status, 'failed');
    const releasedRes = db.tables.agent_spending_reservations.find((r: any) => r.id === failedRow.reservation_id);
    assert.strictEqual(releasedRes.status, 'released');

    // 3. Payment already submitted -> returns 409 without re-submitting
    db.tables.agent_payments.push({
      id: 'pay-submitted',
      agent_id: 'agt-app-1',
      user_id: userId,
      wallet_id: 'w-app-1',
      recipient: recipientAcc,
      amount_atomic: '50000000',
      amount_display: '0.5 HBAR',
      asset: 'HBAR',
      asset_id: '0.0.0',
      network: 'hedera:testnet',
      status: 'submitted',
      idempotency_key: 'agt-app-1:intent-submitted',
    });
    const subRes = await executeRoute(
      new NextRequest('http://localhost:3000/api/approvals/execute', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: 'pay-submitted' }),
      })
    );
    assert.strictEqual(subRes.status, 409);

    // 4. Interrupted execution recovery via /api/payments/reconcile
    const staleResId = 'res-stale-1';
    db.tables.agent_spending_reservations.push({
      id: staleResId,
      agent_id: 'agt-app-1',
      amount_usd_micro: '50000',
      status: 'reserved',
    });
    db.tables.agent_payments.push({
      id: 'pay-interrupted-no-tx',
      agent_id: 'agt-app-1',
      user_id: userId,
      wallet_id: 'w-app-1',
      recipient: recipientAcc,
      amount_atomic: '50000000',
      amount_display: '0.5 HBAR',
      asset: 'HBAR',
      asset_id: '0.0.0',
      network: 'hedera:testnet',
      status: 'submitting',
      reservation_id: staleResId,
      tx_id: null,
      created_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
      updated_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    });
    const recRes = await reconcileRoute(
      new NextRequest('http://localhost:3000/api/payments/reconcile', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: 'pay-interrupted-no-tx' }),
      })
    );
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(db.tables.agent_payments.find((p: any) => p.id === 'pay-interrupted-no-tx').status, 'failed');
    assert.strictEqual(db.tables.agent_spending_reservations.find((r: any) => r.id === staleResId).status, 'released');
  });

  // --------------------------------------------------------------------------
  // Phase 3: Neon Adapter JWT Verification, maybeSingle(), and agent_policies Shape
  // --------------------------------------------------------------------------
  await t.test('Phase 3: Neon adapter enforces strict JWT verification and accurate update().maybeSingle()', async () => {
    const jwtSecret = 'super-secret-supabase-jwt-signing-key-32-bytes';
    process.env.SUPABASE_JWT_SECRET = jwtSecret;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';

    const validSub = '11111111-2222-4333-8444-555555555555';
    const encodedSecret = new TextEncoder().encode(jwtSecret);

    const validJwt = await new SignJWT({ email: 'verified@paidx.cc', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(validSub)
      .setIssuer('https://example.supabase.co/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('10m')
      .sign(encodedSecret);

    const expiredJwt = await new SignJWT({ email: 'verified@paidx.cc' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(validSub)
      .setIssuer('https://example.supabase.co/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('-5m')
      .sign(encodedSecret);

    const wrongSigJwt = await new SignJWT({ email: 'attacker@paidx.cc' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(validSub)
      .setIssuer('https://example.supabase.co/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode('wrong-secret'));

    const wrongIssJwt = await new SignJWT({ email: 'attacker@paidx.cc' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(validSub)
      .setIssuer('https://evil.example.com/auth/v1')
      .setAudience('authenticated')
      .setExpirationTime('10m')
      .sign(encodedSecret);

    let authUsersInsertAttempted = false;
    setTestQueryExecutor(async (sql, params = []) => {
      if (sql.includes('INSERT INTO auth.users')) {
        authUsersInsertAttempted = true;
      }
      if (sql.includes('FROM auth.users')) {
        return [{ id: validSub, email: 'verified@paidx.cc', phone: null, raw_user_meta_data: {}, created_at: '2026-01-01' }] as any;
      }
      if (sql.startsWith('UPDATE "agent_payments"')) {
        // Simulate CAS failure when status !== 'approved'
        return (params.includes('pay-none') ? [] : [{ id: 'pay-one', status: 'submitting' }]) as any;
      }
      if (sql.startsWith('SELECT * FROM "agent_connections"')) {
        return [{ id: 'conn-1', wallet_id: 'w-1', agent_name: 'NeonAgent' }] as any;
      }
      if (sql.includes('FROM "agent_policies"')) {
        return [{ agent_id: 'conn-1', max_amount_per_tx: '5000000', daily_budget: '20000000' }] as any;
      }
      return [] as any;
    });

    const neonClient = new NeonDatabaseClient();

    // 1. Valid JWT succeeds
    const validRes = await neonClient.auth.getUser(validJwt);
    assert.strictEqual(validRes.data.user?.id, validSub);
    assert.strictEqual(validRes.error, null);

    // 2. Expired, wrong-sig, wrong-issuer, malformed, and raw UUID tokens all fail closed
    for (const badToken of [expiredJwt, wrongSigJwt, wrongIssJwt, 'not.a.jwt', validSub]) {
      const res = await neonClient.auth.getUser(badToken);
      assert.strictEqual(res.data.user, null);
      assert.ok(res.error);
    }
    assert.strictEqual(authUsersInsertAttempted, false, 'Unverified tokens must never insert into auth.users');

    // 3. update().maybeSingle() returns null on 0 rows and row on 1 row
    const noMatch = await neonClient.from('agent_payments').update({ status: 'submitting' }).eq('id', 'pay-none').select().maybeSingle();
    assert.strictEqual(noMatch.data, null, '0 matching rows on update().maybeSingle() must return null, never []');
    assert.strictEqual(noMatch.error, null);

    const oneMatch = await neonClient.from('agent_payments').update({ status: 'submitting' }).eq('id', 'pay-one').select().maybeSingle();
    assert.deepStrictEqual(oneMatch.data, { id: 'pay-one', status: 'submitting' });

    // 4. agent_policies shape
    const connRes = await neonClient.from('agent_connections').select('*, agent_policies(*)').eq('id', 'conn-1').maybeSingle();
    assert.strictEqual(connRes.data?.agent_policies?.max_amount_per_tx, '5000000');

    setTestQueryExecutor(null);
  });

  // --------------------------------------------------------------------------
  // Phase 4: MPC Persistence Across Restarts, KeyStore Security, Rotation & Revocation
  // --------------------------------------------------------------------------
  await t.test('Phase 4: MPC KeyStore fails closed without key & hydrates/rotates/recovers across restarts', async () => {
    const prevKey = process.env.PAIDX_MPC_SERVER_KEY;
    delete process.env.PAIDX_MPC_SERVER_KEY;
    const unconfiguredStore = new MpcKeyStore();
    assert.throws(() => unconfiguredStore.encryptShare('abcdef'), /PAIDX_MPC_SERVER_KEY is required/);
    process.env.PAIDX_MPC_SERVER_KEY = prevKey;

    const db = createStatefulMockDb();
    setTestSupabaseClient(db);

    const accountId = '0.0.88881';
    const key = defaultMpcEngine.generateThresholdKey(accountId, 'secp256k1');
    const origShare3 = { ...key.userRecoveryShare };

    await defaultMpcSigner.persistMpcKey(key, { userId: 'user_mpc_1', walletId: 'w-mpc-1' });

    // Ensure DB never stores plaintext Share 1 or Share 3 value
    const storedRow = db.tables.mpc_keys[0];
    assert.ok(storedRow.encrypted_agent_share.ciphertext);
    assert.ok(!JSON.stringify(storedRow).includes(origShare3.value), 'Share 3 secret must never be stored in DB');
    assert.ok(!JSON.stringify(storedRow).includes(key.agentSessionShare.value), 'Plaintext Share 1 must never be stored in DB');

    // Simulate serverless cold start / process restart by wiping warm cache
    defaultMpcSigner.clearWarmCache();
    assert.strictEqual(defaultMpcSigner.getKey(accountId), undefined);

    // Hydrates from PostgreSQL on canSign / getKeyAsync / signTransaction
    assert.strictEqual(await defaultMpcSigner.canSign(accountId), true);
    const hydrated = await defaultMpcSigner.getKeyAsync(accountId);
    assert.ok(hydrated);
    assert.strictEqual(hydrated.publicKeyHex, key.publicKeyHex);

    // Wrong PAIDX_MPC_SERVER_KEY fails decryption closed
    process.env.PAIDX_MPC_SERVER_KEY = 'wrong-server-key-with-sufficient-length-0000000';
    defaultMpcSigner.clearWarmCache();
    await assert.rejects(async () => {
      await defaultMpcSigner.getKeyAsync(accountId);
    }, /Unsupported state or unable to authenticate data/);
    process.env.PAIDX_MPC_SERVER_KEY = 'regression-suite-mpc-server-key-at-least-32-chars!';

    // Rotate shares AFTER cold-start hydration (Share 3 is not stored in DB!)
    const hydratedForRotate = (await defaultMpcSigner.getKeyAsync(accountId))!;
    const rotated = defaultMpcEngine.rotateThresholdShares(hydratedForRotate);
    await defaultMpcSigner.persistMpcKey(rotated, { userId: 'user_mpc_1', walletId: 'w-mpc-1' });
    assert.strictEqual(rotated.keyRotationCount, 1);

    // Old Share 3 fails recovery after rotation; new Share 3 succeeds!
    defaultMpcSigner.clearWarmCache();
    const afterRotateHydrated = (await defaultMpcSigner.getKeyAsync(accountId))!;
    assert.throws(
      () => defaultMpcEngine.recoverKeyWithUserShare(afterRotateHydrated, origShare3),
      /MPC Security Exception/
    );
    const recoveredHex = defaultMpcEngine.recoverKeyWithUserShare(afterRotateHydrated, rotated.userRecoveryShare);
    assert.strictEqual(recoveredHex.length, 64);

    // Concurrent signing requests succeed cleanly
    setTestMirrorMock({
      getAccount: async () => ({
        account: accountId,
        alias: null,
        auto_renew_period: 7776000,
        balance: { balance: 1000000000, timestamp: '1', tokens: [] },
        deleted: false,
        evm_address: '0x1111111111111111111111111111111111111111',
        key: { _type: 'ECDSA_SECP256K1', key: '0x' + key.publicKeyHex },
      }),
    });

    const tx1 = new TransferTransaction()
      .setTransactionId(TransactionId.generate(AccountId.fromString(accountId)))
      .setNodeAccountIds([AccountId.fromString('0.0.3')])
      .addHbarTransfer(AccountId.fromString(accountId), Hbar.fromTinybars(-1000))
      .addHbarTransfer(AccountId.fromString('0.0.88882'), Hbar.fromTinybars(1000))
      .freeze();
    const tx2 = new TransferTransaction()
      .setTransactionId(TransactionId.generate(AccountId.fromString(accountId)))
      .setNodeAccountIds([AccountId.fromString('0.0.3')])
      .addHbarTransfer(AccountId.fromString(accountId), Hbar.fromTinybars(-1000))
      .addHbarTransfer(AccountId.fromString('0.0.88882'), Hbar.fromTinybars(1000))
      .freeze();

    const [s1, s2] = await Promise.all([
      defaultMpcSigner.signTransaction(accountId, tx1),
      defaultMpcSigner.signTransaction(accountId, tx2),
    ]);
    assert.ok(s1.toBytes().length > 0 && s2.toBytes().length > 0);

    // Revocation in DB blocks signing even if another instance has a warm cache entry
    defaultMpcSigner.registerMpcKey(rotated); // simulate stale warm cache on Instance B
    db.tables.mpc_keys[0].status = 'revoked'; // revoked on Instance A
    assert.strictEqual(await defaultMpcSigner.canSign(accountId), false);
  });

  // --------------------------------------------------------------------------
  // Phase 5 & 6: WebAuthn Signature Verification, Anti-Cloning & Route Ownership
  // --------------------------------------------------------------------------
  await t.test('Phase 5 & 6: WebAuthn rejects tampered signatures, signCount regressions, and cross-user MPC access', async () => {
    const db = createStatefulMockDb();
    setTestSupabaseClient(db);
    resetPasskeyStore();

    const ownerId = 'user_owner_webauthn';
    const attackerId = 'user_attacker_webauthn';
    const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const spkiB64 = (kp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url');
    const credId = 'cred_real_p256';

    const regOpts = await generatePasskeyRegistrationOptions(ownerId, 'owner@paidx.cc');
    await verifyPasskeyRegistration({
      userId: ownerId,
      credentialId: credId,
      clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: regOpts.challenge, origin: 'http://localhost:3000' })).toString('base64url'),
      publicKeySpkiB64: spkiB64,
    });

    // Valid assertion at signCount = 5
    const a1Opts = await generatePasskeyAuthenticationOptions(ownerId);
    const assertion1 = createSignedAssertion({ challenge: a1Opts.challenge, credentialId: credId, privateKey: kp.privateKey, signCount: 5 });
    const v1 = await verifyPasskeyAuthentication({ userId: ownerId, ...assertion1 });
    assert.strictEqual(v1.signCount, 5);

    // SignCount regression (5 -> 4) must be rejected as cloned authenticator
    const a2Opts = await generatePasskeyAuthenticationOptions(ownerId);
    const assertionRegression = createSignedAssertion({ challenge: a2Opts.challenge, credentialId: credId, privateKey: kp.privateKey, signCount: 4 });
    await assert.rejects(
      async () => verifyPasskeyAuthentication({ userId: ownerId, ...assertionRegression }),
      /signCount regression/
    );

    // Tampered signature must be rejected
    const a3Opts = await generatePasskeyAuthenticationOptions(ownerId);
    const assertionBadSig = createSignedAssertion({ challenge: a3Opts.challenge, credentialId: credId, privateKey: kp.privateKey, signCount: 6 });
    assertionBadSig.signature = Buffer.from('tampered-signature').toString('base64url');
    await assert.rejects(
      async () => verifyPasskeyAuthentication({ userId: ownerId, ...assertionBadSig }),
      /signature verification failed/
    );

    // Unauthenticated MPC route calls return 401
    const unauthCreate = await createMpcWalletRoute(new NextRequest('http://localhost:3000/api/wallets/mpc/create', { method: 'POST', body: JSON.stringify({}) }));
    assert.strictEqual(unauthCreate.status, 401);

    // Cross-user rotate/recover returns 403
    db.tables.wallets.push({ id: 'w-owned', user_id: ownerId, address: '0.0.55511', kind: 'hedera' });
    const crossRotate = await rotateMpcWalletRoute(
      new NextRequest('http://localhost:3000/api/wallets/mpc/rotate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${attackerId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '0.0.55511', passkeyAssertion: assertion1 }),
      })
    );
    assert.strictEqual(crossRotate.status, 403);

    const crossRecover = await recoverMpcWalletRoute(
      new NextRequest('http://localhost:3000/api/wallets/mpc/recover', {
        method: 'POST',
        headers: { Authorization: `Bearer ${attackerId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '0.0.55511', userRecoveryShare: { index: 3, value: 'aa'.repeat(32) }, passkeyAssertion: assertion1 }),
      })
    );
    assert.strictEqual(crossRecover.status, 403);

    // Agent revoke selects wallet_id and revokes delegated session + MPC key
    const agtPriv = PrivateKey.generateED25519();
    await delegatedSigner.persistAgentSessionKey({
      agentId: 'agt-rev-1',
      userId: ownerId,
      walletId: 'w-owned',
      accountId: '0.0.55511',
      keyDerOrHex: agtPriv.toStringDer(),
    });
    db.tables.agent_connections.push({ id: 'agt-rev-1', user_id: ownerId, wallet_id: 'w-owned', status: 'active' });
    db.tables.agent_policies.push({ agent_id: 'agt-rev-1', autonomous_payments_enabled: true });

    const revRes = await revokeAgentRoute(
      new NextRequest('http://localhost:3000/api/agents/revoke', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerId}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'agt-rev-1' }),
      })
    );
    assert.strictEqual(revRes.status, 200);
    assert.strictEqual(db.tables.delegated_agent_sessions[0].status, 'revoked');
    assert.strictEqual(await delegatedSigner.canSign('0.0.55511'), false);
  });

  // --------------------------------------------------------------------------
  // Phase 7: Hedera MPC Enrollment Submission & Mirror Node Verification
  // --------------------------------------------------------------------------
  await t.test('Phase 7: finalizeMpcAccountAuthorization fails closed on missing executor, failed receipt, or Mirror Node mismatch', async () => {
    clearSubmittedEnrollmentTxIds();
    const userPriv = PrivateKey.generateECDSA();
    const userPub = userPriv.publicKey;
    const accId = '0.0.66601';

    setTestMirrorMock({
      getAccount: async () => ({
        account: accId,
        alias: null,
        auto_renew_period: 7776000,
        balance: { balance: 100000000, timestamp: '1', tokens: [] },
        deleted: false,
        evm_address: '0x2222222222222222222222222222222222222222',
        key: { _type: 'ECDSA_SECP256K1', key: userPub.toStringRaw() },
      }),
    });

    const { thresholdKey, preparedUpdate } = await prepareMpcAccountAuthorization({
      accountId: accId,
      evmAddress: '0x2222222222222222222222222222222222222222',
    });

    // 1. No operator & no executor -> fails closed (never fakes onChainVerified: true)
    const prevOpId = process.env.HEDERA_OPERATOR_ID;
    const prevOpKey = process.env.HEDERA_OPERATOR_KEY;
    delete process.env.HEDERA_OPERATOR_ID;
    delete process.env.HEDERA_OPERATOR_KEY;
    setTestMpcEnrollmentExecutor(null);

    const noExecRes = await finalizeMpcAccountAuthorization({ thresholdKey, preparedUpdate });
    assert.strictEqual(noExecRes.success, false);
    assert.strictEqual(noExecRes.onChainVerified, false);

    // 2. Failed receipt -> fails closed
    const prepFail = await prepareMpcAccountAuthorization({
      accountId: accId,
      evmAddress: '0x2222222222222222222222222222222222222222',
    });
    setTestMpcEnrollmentExecutor(async () => ({ transactionId: prepFail.preparedUpdate.transactionId, receiptStatus: 'INVALID_SIGNATURE' }));
    const failedReceiptRes = await finalizeMpcAccountAuthorization({
      thresholdKey: prepFail.thresholdKey,
      preparedUpdate: prepFail.preparedUpdate,
    });
    assert.strictEqual(failedReceiptRes.success, false);
    assert.strictEqual(failedReceiptRes.onChainVerified, false);

    // 3. Timeout / ambiguous outcome -> status: 'uncertain', onChainVerified: false
    const prepTimeout = await prepareMpcAccountAuthorization({
      accountId: accId,
      evmAddress: '0x2222222222222222222222222222222222222222',
    });
    setTestMpcEnrollmentExecutor(async () => {
      throw new Error('Request timed out waiting for consensus');
    });
    const timeoutRes = await finalizeMpcAccountAuthorization({
      thresholdKey: prepTimeout.thresholdKey,
      preparedUpdate: prepTimeout.preparedUpdate,
    });
    assert.strictEqual(timeoutRes.success, false);
    assert.strictEqual(timeoutRes.onChainVerified, false);
    assert.strictEqual(timeoutRes.status, 'uncertain');

    // Duplicate submission of same preparedUpdate.transactionId is rejected
    const dupRes = await finalizeMpcAccountAuthorization({
      thresholdKey: prepTimeout.thresholdKey,
      preparedUpdate: prepTimeout.preparedUpdate,
    });
    assert.strictEqual(dupRes.success, false);
    assert.match(dupRes.error || '', /Duplicate submission/);

    // 4. Receipt SUCCESS but Mirror Node does NOT show MPC key -> fails closed
    clearSubmittedEnrollmentTxIds();
    setTestMpcEnrollmentExecutor(async () => ({ transactionId: preparedUpdate.transactionId, receiptStatus: 'SUCCESS' }));
    const mismatchRes = await finalizeMpcAccountAuthorization({ thresholdKey, preparedUpdate });
    assert.strictEqual(mismatchRes.success, false);
    assert.strictEqual(mismatchRes.onChainVerified, false);

    if (prevOpId) process.env.HEDERA_OPERATOR_ID = prevOpId;
    if (prevOpKey) process.env.HEDERA_OPERATOR_KEY = prevOpKey;
  });

  // --------------------------------------------------------------------------
  // Phase 8 & 10: MCP OAuth State Endpoint & Hedera Config Validation
  // --------------------------------------------------------------------------
  await t.test('Phase 8 & 10: Persistent MCP OAuth store enforces single-use codes & token revocation, and Hedera config fails closed', async () => {
    const db = createStatefulMockDb();
    setTestSupabaseClient(db);
    process.env.MCP_SESSION_SECRET = 'test-mcp-oauth-secret-0123456789';

    // Unauthorized request rejected
    const unauth = await mcpOAuthStateRoute(
      new NextRequest('http://localhost:3000/api/mcp/oauth', {
        method: 'POST',
        body: JSON.stringify({ action: 'consume_auth_code', codeId: 'c1' }),
      })
    );
    assert.strictEqual(unauth.status, 401);

    // Store & consume single-use auth code
    await mcpOAuthStateRoute(
      new NextRequest('http://localhost:3000/api/mcp/oauth', {
        method: 'POST',
        headers: { 'x-paidx-mcp-secret': process.env.MCP_SESSION_SECRET, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'store_auth_code',
          codeId: 'code-single-1',
          clientId: 'client-1',
          codeChallenge: 'chal',
          expiresAt: Date.now() + 60000,
        }),
      })
    );

    const firstConsume = await (
      await mcpOAuthStateRoute(
        new NextRequest('http://localhost:3000/api/mcp/oauth', {
          method: 'POST',
          headers: { 'x-paidx-mcp-secret': process.env.MCP_SESSION_SECRET, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'consume_auth_code', codeId: 'code-single-1' }),
        })
      )
    ).json();
    assert.strictEqual(firstConsume.consumed, true);

    const secondConsume = await (
      await mcpOAuthStateRoute(
        new NextRequest('http://localhost:3000/api/mcp/oauth', {
          method: 'POST',
          headers: { 'x-paidx-mcp-secret': process.env.MCP_SESSION_SECRET, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'consume_auth_code', codeId: 'code-single-1' }),
        })
      )
    ).json();
    assert.strictEqual(secondConsume.consumed, false);

    // Revoke token & check revocation
    await mcpOAuthStateRoute(
      new NextRequest('http://localhost:3000/api/mcp/oauth', {
        method: 'POST',
        headers: { 'x-paidx-mcp-secret': process.env.MCP_SESSION_SECRET, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke_token', tokenId: 'tok-rev-1', tokenType: 'access' }),
      })
    );
    const revCheck = await (
      await mcpOAuthStateRoute(
        new NextRequest('http://localhost:3000/api/mcp/oauth', {
          method: 'POST',
          headers: { 'x-paidx-mcp-secret': process.env.MCP_SESSION_SECRET, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'is_token_revoked', tokenId: 'tok-rev-1' }),
        })
      )
    ).json();
    assert.strictEqual(revCheck.revoked, true);

    // Hedera config validator & nativeAccount fail closed when operator creds missing
    const prevOpId = process.env.HEDERA_OPERATOR_ID;
    const prevOpKey = process.env.HEDERA_OPERATOR_KEY;
    const prevFac = process.env.HEDERA_FACILITATOR_URL;
    delete process.env.HEDERA_OPERATOR_ID;
    delete process.env.HEDERA_OPERATOR_KEY;
    delete process.env.HEDERA_FACILITATOR_URL;

    const cfg = validateHederaRuntimeConfig();
    assert.strictEqual(cfg.valid, false);
    assert.ok(cfg.missing.includes('HEDERA_OPERATOR_ID'));
    assert.ok(cfg.missing.includes('HEDERA_FACILITATOR_URL'));
    assert.throws(() => assertHederaRuntimeConfig(), /Hedera Configuration Error/);

    await assert.rejects(
      async () => createNativeHederaAccount({ publicKeyHex: '02'.padEnd(66, 'a') }),
      /HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY are required/
    );

    if (prevOpId) process.env.HEDERA_OPERATOR_ID = prevOpId;
    if (prevOpKey) process.env.HEDERA_OPERATOR_KEY = prevOpKey;
    if (prevFac) process.env.HEDERA_FACILITATOR_URL = prevFac;
  });
});
