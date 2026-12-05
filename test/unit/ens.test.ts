import test from 'node:test';
import assert from 'node:assert/strict';
import type { Address } from 'viem';
import {
  BASE_MAINNET_COINTYPE,
  classifyRecipientInput,
  isBlockedRecipientAddress,
  normalizeAndValidateEnsName,
} from '../../dashboard/lib/ens/normalize.ts';
import { resolveRecipient, type EnsClientAdapter } from '../../dashboard/lib/ens/resolve.ts';
import { EnsResolutionError, type EnsNetwork } from '../../dashboard/lib/ens/types.ts';
import { PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';

const ALICE_ADDR = '0xa2e3a301159bea4429c56417ab0856a3f4569efa' as Address;
const BOB_ADDR = '0x7b52dcb074ef9c189bdfb0c19be7094c277a94f6' as Address;
const RELAYER_ADDR = '0x08ac38a8655a8cb9841582cea092df0f65ff0009' as Address;

function makeMockAdapter(handlers: {
  sepolia?: {
    addresses?: Record<string, Address | null>;
    baseAddresses?: Record<string, Address | null>;
    reverse?: Record<string, string | null>;
    avatars?: Record<string, string | null>;
  };
  mainnet?: {
    addresses?: Record<string, Address | null>;
    baseAddresses?: Record<string, Address | null>;
    reverse?: Record<string, string | null>;
    avatars?: Record<string, string | null>;
  };
}): EnsClientAdapter {
  return {
    getClient(network: EnsNetwork) {
      const cfg = handlers[network] ?? {};
      return {
        async getEnsAddress({ name, coinType }) {
          if (coinType === BASE_MAINNET_COINTYPE) {
            return cfg.baseAddresses?.[name] ?? null;
          }
          return cfg.addresses?.[name] ?? null;
        },
        async getEnsName({ address }) {
          return cfg.reverse?.[address.toLowerCase()] ?? null;
        },
        async getEnsAvatar({ name }) {
          return cfg.avatars?.[name] ?? null;
        },
      };
    },
  };
}

test('ENSIP-15 Normalization & Address Blocking', async (t) => {
  await t.test('normalizes uppercase ENS names cleanly', () => {
    const res = normalizeAndValidateEnsName('  Alice.ETH  ');
    assert.equal(res.normalized, 'alice.eth');
    assert.equal(res.hadConfusables, false);
  });

  await t.test('rejects invalid ENS domains and malformed 0x strings', () => {
    assert.throws(() => classifyRecipientInput('notadomain'), EnsResolutionError);
    assert.throws(() => classifyRecipientInput('0x1234'), EnsResolutionError);
    assert.throws(() => classifyRecipientInput('alice..eth'), EnsResolutionError);
    assert.throws(() => classifyRecipientInput(''), EnsResolutionError);
  });

  await t.test('blocks zero, burn, USDC token contract, and relayer addresses', () => {
    assert.equal(isBlockedRecipientAddress('0x0000000000000000000000000000000000000000'), true);
    assert.equal(isBlockedRecipientAddress('0x000000000000000000000000000000000000dead'), true);
    assert.equal(isBlockedRecipientAddress(PAYMENT_TOKEN_ADDRESS), true);
    assert.equal(isBlockedRecipientAddress(RELAYER_ADDR, [RELAYER_ADDR]), true);
    assert.equal(isBlockedRecipientAddress(ALICE_ADDR, [RELAYER_ADDR]), false);
  });
});

test('ENS Forward & Reverse Resolution + Safety Defaults (Offline Mock Adapter)', async (t) => {
  await t.test('verifies matching forward + reverse ENS on Sepolia without extra-confirm flag', async () => {
    const adapter = makeMockAdapter({
      sepolia: {
        addresses: { 'alice.eth': ALICE_ADDR },
        reverse: { [ALICE_ADDR.toLowerCase()]: 'alice.eth' },
        avatars: { 'alice.eth': 'https://example.com/alice.png' },
      },
    });

    const resolved = await resolveRecipient('Alice.ETH', {
      ensNetwork: 'sepolia',
      clientAdapter: adapter,
    });

    assert.equal(resolved.address.toLowerCase(), ALICE_ADDR.toLowerCase());
    assert.equal(resolved.ensNormalized, 'alice.eth');
    assert.equal(resolved.reverseMatch, true);
    assert.equal(resolved.requiresExtraConfirm, false);
    assert.equal(resolved.resolvedVia, 'sepolia_ens');
    assert.equal(resolved.avatarUrl, 'https://example.com/alice.png');
    assert.deepEqual(resolved.warnings, []);
  });

  await t.test('flags REVERSE_RECORD_UNSET and REVERSE_RECORD_MISMATCH accurately', async () => {
    const adapterUnset = makeMockAdapter({
      sepolia: {
        addresses: { 'alice.eth': ALICE_ADDR },
      },
    });
    const r1 = await resolveRecipient('alice.eth', { ensNetwork: 'sepolia', clientAdapter: adapterUnset });
    assert.equal(r1.reverseMatch, false);
    assert.ok(r1.warnings.includes('REVERSE_RECORD_UNSET'));

    const adapterMismatch = makeMockAdapter({
      sepolia: {
        addresses: { 'alice.eth': ALICE_ADDR },
        reverse: { [ALICE_ADDR.toLowerCase()]: 'impostor.eth' },
      },
    });
    const r2 = await resolveRecipient('alice.eth', { ensNetwork: 'sepolia', clientAdapter: adapterMismatch });
    assert.equal(r2.reverseMatch, false);
    assert.equal(r2.requiresExtraConfirm, true);
    assert.ok(r2.warnings.includes('REVERSE_RECORD_MISMATCH'));
  });

  await t.test('Mainnet fallback and Base ENSIP-11 lookup are OFF by default', async () => {
    const adapter = makeMockAdapter({
      sepolia: {},
      mainnet: {
        addresses: { 'bob.eth': BOB_ADDR },
        baseAddresses: { 'bob.base.eth': BOB_ADDR },
        reverse: { [BOB_ADDR.toLowerCase()]: 'bob.base.eth' },
      },
    });

    await assert.rejects(
      resolveRecipient('bob.eth', {
        ensNetwork: 'sepolia',
        clientAdapter: adapter,
      }),
      (err: unknown) => err instanceof EnsResolutionError && err.code === 'ENS_NOT_FOUND'
    );

    await assert.rejects(
      resolveRecipient('bob.base.eth', {
        ensNetwork: 'sepolia',
        allowMainnetFallback: true,
        // allowBaseCoinType still default false
        clientAdapter: adapter,
      }),
      (err: unknown) => err instanceof EnsResolutionError && err.code === 'ENS_NOT_FOUND'
    );
  });

  await t.test('opt-in Base ENSIP-11 + Mainnet fallback emits explicit cross-chain warning & requiresExtraConfirm', async () => {
    const adapter = makeMockAdapter({
      sepolia: {},
      mainnet: {
        baseAddresses: { 'bob.base.eth': BOB_ADDR },
        reverse: { [BOB_ADDR.toLowerCase()]: 'bob.base.eth' },
      },
    });

    const resolved = await resolveRecipient('bob.base.eth', {
      ensNetwork: 'sepolia',
      allowMainnetFallback: true,
      allowBaseCoinType: true,
      senderAddress: ALICE_ADDR,
      clientAdapter: adapter,
    });

    assert.equal(resolved.address.toLowerCase(), BOB_ADDR.toLowerCase());
    assert.equal(resolved.network, 'mainnet');
    assert.equal(resolved.resolvedVia, 'base_coin_type');
    assert.equal(resolved.requiresExtraConfirm, true);
    assert.ok(resolved.warnings.includes('MAINNET_ENS_FALLBACK'));
    assert.ok(resolved.warnings.includes('RESOLVED_VIA_BASE_RECORD'));
    assert.ok(resolved.warnings.includes('CROSS_CHAIN_ENS_WARNING'));
  });

  await t.test('rejects SELF_TRANSFER and relayer address strictly by default', async () => {
    const adapter = makeMockAdapter({
      sepolia: {
        addresses: {
          'alice.eth': ALICE_ADDR,
          'relayer.eth': RELAYER_ADDR,
        },
      },
    });

    await assert.rejects(
      resolveRecipient('alice.eth', {
        ensNetwork: 'sepolia',
        senderAddress: ALICE_ADDR,
        clientAdapter: adapter,
      }),
      (err: unknown) => err instanceof EnsResolutionError && err.code === 'SELF_TRANSFER'
    );

    await assert.rejects(
      resolveRecipient('relayer.eth', {
        ensNetwork: 'sepolia',
        extraBlockedAddresses: [RELAYER_ADDR],
        clientAdapter: adapter,
      }),
      (err: unknown) => err instanceof EnsResolutionError && err.code === 'BLOCKED_ADDRESS'
    );
  });

  await t.test('throws ENS_NOT_FOUND for unregistered domain', async () => {
    const adapter = makeMockAdapter({ sepolia: {}, mainnet: {} });
    await assert.rejects(
      resolveRecipient('nobody-registered.eth', {
        ensNetwork: 'sepolia',
        clientAdapter: adapter,
      }),
      (err: unknown) => err instanceof EnsResolutionError && err.code === 'ENS_NOT_FOUND'
    );
  });
});
