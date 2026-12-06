import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';
import { generateEip3009Nonce } from '../../dashboard/lib/server/eip3009.ts';
import {
  cancelPreparedP2pTransfer,
  type P2pTransferRow,
} from '../../dashboard/lib/server/p2pExecutor.ts';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';

function makePreparedRow(overrides: Partial<P2pTransferRow> = {}): P2pTransferRow {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: '33333333-3333-4333-8333-333333333333',
    idempotency_key: 'prep_cancel_1',
    submit_idempotency_key: null,
    sender_user_id: USER_ID,
    sender_address: '0xa2e3a301159bea4429c56417ab0856a3f4569efa',
    recipient_user_id: null,
    recipient_input: 'alice.eth',
    recipient_ens_name: 'alice.eth',
    recipient_address: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8',
    ens_network: 'sepolia',
    ens_verified: true,
    ens_resolved_via: 'sepolia_ens',
    chain_id: CHAIN_ID,
    token_address: PAYMENT_TOKEN_ADDRESS.toLowerCase(),
    amount: '10000000',
    mode: 'eip3009_relayed',
    status: 'awaiting_signature',
    limit_state: 'reserved',
    nonce: generateEip3009Nonce(),
    valid_after: new Date((nowSec - 30) * 1000).toISOString(),
    valid_before: new Date((nowSec + 600) * 1000).toISOString(),
    tx_hash: null,
    block_number: null,
    note: null,
    failure_reason: null,
    confirmed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeMockCancelDb(initialRow: P2pTransferRow) {
  let row = { ...initialRow };
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const auditEvents: Array<{ action: string; entityId?: string | null; meta?: any }> = [];

  function builder(action: 'select' | 'update', patch?: any) {
    const filters: Record<string, unknown> = {};
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        filters[k] = v;
        return q;
      },
      maybeSingle: async () => {
        const hit = Object.entries(filters).every(([k, v]) => (row as any)[k] === v);
        if (!hit) return { data: null, error: null };
        if (action === 'update' && patch) {
          row = { ...row, ...patch };
        }
        return { data: { ...row }, error: null };
      },
    };
    return q;
  }

  return {
    get row() {
      return row;
    },
    rpcCalls,
    auditEvents,
    supabase: {
      from: (table: string) => {
        assert.equal(table, 'p2p_transfers');
        return {
          select: () => builder('select'),
          update: (patch: any) => builder('update', patch),
        };
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        return { data: { success: true }, error: null };
      },
    },
    auditFn: async (_supabase: any, params: any) => {
      auditEvents.push(params);
    },
  };
}

test('P2P Prepared Transfer Cancellation & Limit Release', async (t) => {
  await t.test('cancels unsubmitted awaiting_signature transfer and releases reserved limit', async () => {
    const mock = makeMockCancelDb(makePreparedRow({ status: 'awaiting_signature' }));
    const res = await cancelPreparedP2pTransfer(
      mock.supabase as any,
      { transferId: mock.row.id, userId: USER_ID },
      { auditFn: mock.auditFn as any }
    );

    assert.equal(res.ok, true);
    assert.equal(res.httpStatus, 200);
    assert.equal(mock.row.status, 'failed');
    assert.equal(mock.row.limit_state, 'released');
    assert.equal(mock.rpcCalls.length, 1);
    assert.equal(mock.rpcCalls[0].fn, 'release_p2p_limit');
    assert.equal(mock.rpcCalls[0].args.p_amount, '10000000');
  });

  await t.test('refuses to cancel submitted transfer with tx_hash (409)', async () => {
    const mock = makeMockCancelDb(
      makePreparedRow({
        status: 'submitted',
        tx_hash: '0x' + 'ab'.repeat(32),
      })
    );
    const res = await cancelPreparedP2pTransfer(
      mock.supabase as any,
      { transferId: mock.row.id, userId: USER_ID },
      { auditFn: mock.auditFn as any }
    );

    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, 409);
    assert.equal(res.code, 'CANNOT_CANCEL_SUBMITTED');
    assert.equal(mock.rpcCalls.length, 0);
  });

  await t.test('rejects cancellation by non-owner user (404)', async () => {
    const mock = makeMockCancelDb(makePreparedRow());
    const res = await cancelPreparedP2pTransfer(
      mock.supabase as any,
      { transferId: mock.row.id, userId: OTHER_USER_ID },
      { auditFn: mock.auditFn as any }
    );

    assert.equal(res.ok, false);
    assert.equal(res.httpStatus, 404);
    assert.equal(res.code, 'NOT_FOUND');
    assert.equal(mock.rpcCalls.length, 0);
  });
});
