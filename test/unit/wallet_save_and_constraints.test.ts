import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveWalletByChainAndAddress } from '../../dashboard/lib/server/wallets.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

function createMockWalletsSupabase(initialRows: any[] = [], options?: { simulateInsertRace23505?: boolean }) {
  const rows = initialRows.map((r) => ({ ...r }));
  let raceTriggered = false;

  return {
    rows,
    from(table: string) {
      assert.equal(table, 'wallets');
      const eqFilters: Array<[string, any]> = [];
      let pendingUpdate: any = null;
      let pendingInsert: any = null;
      let insertError: any = null;

      function matched() {
        return rows.filter((r) => eqFilters.every(([col, val]) => r[col] === val));
      }

      const builder: any = {
        select: () => builder,
        eq: (col: string, val: any) => {
          eqFilters.push([col, val]);
          return builder;
        },
        upsert: () => {
          throw new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification');
        },
        insert: (data: any) => {
          if (options?.simulateInsertRace23505 && !raceTriggered) {
            raceTriggered = true;
            rows.push({
              id: 'wallet-raced-1',
              created_at: new Date().toISOString(),
              ...data,
            });
            insertError = { message: 'duplicate key value violates unique constraint', code: '23505' };
            pendingInsert = null;
            return builder;
          }
          const newRow = {
            id: data.id || `wallet-${rows.length + 1}`,
            created_at: new Date().toISOString(),
            ...data,
          };
          rows.push(newRow);
          pendingInsert = newRow;
          return builder;
        },
        update: (data: any) => {
          pendingUpdate = data;
          return builder;
        },
        maybeSingle: async () => {
          const hit = matched()[0] ?? null;
          return { data: hit, error: null };
        },
        single: async () => {
          if (insertError) {
            return { data: null, error: insertError };
          }
          if (pendingInsert) {
            return { data: pendingInsert, error: null };
          }
          const matches = matched();
          if (matches.length === 0) {
            return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
          }
          if (pendingUpdate) {
            Object.assign(matches[0], pendingUpdate);
          }
          return { data: matches[0], error: null };
        },
      };
      return builder;
    },
  };
}

test('Wallet persistence & SQL constraint guards', async (t) => {
  await t.test('inserts new wallet without calling ON CONFLICT upsert', async () => {
    const supabase = createMockWalletsSupabase();
    const res = await saveWalletByChainAndAddress(supabase as any, {
      user_id: 'user-1',
      address: '0xAbCd000000000000000000000000000000000001',
      chain_id: 11155111,
      kind: 'eoa',
      is_primary: true,
      smart_account_upgraded: false,
    });

    assert.equal(res.error, null);
    assert.ok(res.wallet);
    assert.equal(res.wallet.address, '0xabcd000000000000000000000000000000000001');
    assert.equal(res.wallet.user_id, 'user-1');
    assert.equal(supabase.rows.length, 1);
  });

  await t.test('updates existing same-user wallet without ON CONFLICT upsert', async () => {
    const supabase = createMockWalletsSupabase([
      {
        id: 'wallet-existing-1',
        user_id: 'user-1',
        address: '0xabcd000000000000000000000000000000000001',
        chain_id: 11155111,
        kind: 'eoa',
        is_primary: false,
        smart_account_upgraded: false,
      },
    ]);

    const res = await saveWalletByChainAndAddress(supabase as any, {
      user_id: 'user-1',
      address: '0xABCD000000000000000000000000000000000001',
      chain_id: 11155111,
      kind: 'metamask_smart_account',
      is_primary: true,
      smart_account_upgraded: true,
    });

    assert.equal(res.error, null);
    assert.equal(res.wallet.id, 'wallet-existing-1');
    assert.equal(res.wallet.kind, 'metamask_smart_account');
    assert.equal(res.wallet.smart_account_upgraded, true);
    assert.equal(res.wallet.is_primary, true);
    assert.equal(supabase.rows.length, 1);
  });

  await t.test('rejects wallet owned by another user with conflict=true', async () => {
    const supabase = createMockWalletsSupabase([
      {
        id: 'wallet-other-1',
        user_id: 'user-other',
        address: '0xabcd000000000000000000000000000000000001',
        chain_id: 11155111,
        kind: 'eoa',
        is_primary: true,
        smart_account_upgraded: false,
      },
    ]);

    const res = await saveWalletByChainAndAddress(supabase as any, {
      user_id: 'user-1',
      address: '0xabcd000000000000000000000000000000000001',
      chain_id: 11155111,
      kind: 'eoa',
      is_primary: true,
      smart_account_upgraded: false,
    });

    assert.equal(res.conflict, true);
    assert.equal(res.wallet, null);
    assert.equal(res.error?.code, 'WALLET_CONFLICT');
  });

  await t.test('recovers cleanly from concurrent insert 23505 race for same user', async () => {
    const supabase = createMockWalletsSupabase([], { simulateInsertRace23505: true });
    const res = await saveWalletByChainAndAddress(supabase as any, {
      user_id: 'user-1',
      address: '0xabcd000000000000000000000000000000000001',
      chain_id: 11155111,
      kind: 'metamask_smart_account',
      is_primary: true,
      smart_account_upgraded: true,
    });

    assert.equal(res.error, null);
    assert.equal(res.wallet?.id, 'wallet-raced-1');
    assert.equal(res.wallet?.smart_account_upgraded, true);
  });

  await t.test('sql/master.sql defines unique indexes for wallets(chain_id, address) and merchants(owner_user_id)', () => {
    const masterSql = fs.readFileSync(path.join(repoRoot, 'sql', 'master.sql'), 'utf8');
    assert.match(masterSql, /uq_wallets_chain_id_address\s+ON\s+public\.wallets\s*\(\s*chain_id\s*,\s*address\s*\)/i);
    assert.match(masterSql, /uq_merchants_owner_user_id\s+ON\s+public\.merchants\s*\(\s*owner_user_id\s*\)/i);
  });
});
