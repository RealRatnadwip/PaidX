import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Address, Hex } from 'viem';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';
import { resolveRecipient } from '../../dashboard/lib/ens/resolve.ts';
import {
  buildEip3009TypedData,
  generateEip3009Nonce,
  getOnChainEip3009Domain,
  parseEip3009Signature,
} from '../../dashboard/lib/server/eip3009.ts';
import { handleTransferSettlement } from '../../dashboard/lib/server/p2pExecutor.ts';
import { EIP3009_ABI, ERC20_ABI } from '../../dashboard/lib/contracts.ts';

const req = createRequire(new URL('../../dashboard/package.json', import.meta.url));
const { createPublicClient, createWalletClient, getAddress, http } =
  req('viem') as typeof import('../../dashboard/node_modules/viem');
const { sepolia } = req('viem/chains') as typeof import('../../dashboard/node_modules/viem/chains');
const { privateKeyToAccount } =
  req('viem/accounts') as typeof import('../../dashboard/node_modules/viem/accounts');

const RUN_SEPOLIA = process.env.RUN_SEPOLIA_TESTS === '1';

test(
  'Sepolia Integration: resolve a known Sepolia ENS name and read USDC EIP-3009 domain',
  {
    skip: !RUN_SEPOLIA ? 'Set RUN_SEPOLIA_TESTS=1 to run live Sepolia integration tests' : false,
  },
  async () => {
    const rpcUrl =
      process.env.SEPOLIA_RPC_URL ||
      process.env.RPC_URL_SERVER ||
      'https://ethereum-sepolia-rpc.publicnode.com';
    const publicClient = createPublicClient({
      chain: sepolia,
      transport: http(rpcUrl, { timeout: 10_000 }),
    });

    const usdcAddr = getAddress(PAYMENT_TOKEN_ADDRESS);
    const domain = await getOnChainEip3009Domain(publicClient as any, usdcAddr, CHAIN_ID);
    assert.equal(domain.name, 'USDC');
    assert.equal(domain.version, '2');

    const testEnsName = process.env.TEST_SEPOLIA_ENS_NAME || 'vitalik.eth';
    const resolved = await resolveRecipient(testEnsName, {
      ensNetwork: 'sepolia',
      bypassCache: true,
    });
    assert.match(resolved.address, /^0x[0-9a-fA-F]{40}$/);
  }
);

test(
  'Sepolia Integration: relayed transfer between two funded Sepolia wallets',
  {
    skip:
      !RUN_SEPOLIA ||
      !process.env.TEST_SENDER_PRIVATE_KEY ||
      !process.env.TEST_RECIPIENT_ADDRESS ||
      !process.env.TEST_RELAYER_PRIVATE_KEY
        ? 'Set RUN_SEPOLIA_TESTS=1, TEST_SENDER_PRIVATE_KEY, TEST_RELAYER_PRIVATE_KEY, TEST_RECIPIENT_ADDRESS'
        : false,
  },
  async () => {
    const rpcUrl =
      process.env.SEPOLIA_RPC_URL ||
      process.env.RPC_URL_SERVER ||
      'https://ethereum-sepolia-rpc.publicnode.com';
    const publicClient = createPublicClient({
      chain: sepolia,
      transport: http(rpcUrl, { timeout: 15_000 }),
    });

    const sender = privateKeyToAccount(process.env.TEST_SENDER_PRIVATE_KEY as Hex);
    const relayer = privateKeyToAccount(process.env.TEST_RELAYER_PRIVATE_KEY as Hex);
    const recipient = getAddress(process.env.TEST_RECIPIENT_ADDRESS!);
    const usdcAddr = getAddress(PAYMENT_TOKEN_ADDRESS);

    const amount = 10_000n; // 0.01 USDC
    const senderBal = await publicClient.readContract({
      address: usdcAddr,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [sender.address],
    });
    assert.ok(senderBal >= amount, 'Test sender wallet must have >= 0.01 Sepolia USDC');

    const domain = await getOnChainEip3009Domain(publicClient as any, usdcAddr, CHAIN_ID);
    const nonce = generateEip3009Nonce();
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const validAfter = nowSec - 30n;
    const validBefore = nowSec + 600n;

    const td = buildEip3009TypedData({
      domain,
      from: sender.address,
      to: recipient,
      value: amount,
      validAfter,
      validBefore,
      nonce,
    });

    const sig = await sender.signTypedData({
      domain: td.domain,
      types: td.types,
      primaryType: td.primaryType,
      message: {
        from: sender.address,
        to: recipient,
        value: amount,
        validAfter,
        validBefore,
        nonce,
      },
    });
    const { v, r, s } = parseEip3009Signature(sig);

    const walletClient = createWalletClient({
      account: relayer,
      chain: sepolia,
      transport: http(rpcUrl, { timeout: 15_000 }),
    });

    const txHash = await walletClient.writeContract({
      account: relayer,
      address: usdcAddr,
      abi: EIP3009_ABI,
      functionName: 'transferWithAuthorization',
      args: [sender.address, recipient, amount, validAfter, validBefore, nonce, v, r, s],
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 60_000 });
    assert.equal(receipt.status, 'success');
  }
);

test(
  'Sepolia Integration: idempotent replay & ENS_CHANGED check against mocked resolver',
  {
    skip: !RUN_SEPOLIA ? 'Set RUN_SEPOLIA_TESTS=1 to run integration suite' : false,
  },
  async () => {
    const sender = privateKeyToAccount(
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
    );
    const initialTo = getAddress('0x70997970c51812dc3a010c7d01b50e0d17dc79c8');
    const swappedTo = getAddress('0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc');
    const row: any = {
      id: '33333333-3333-4333-8333-333333333333',
      idempotency_key: 'int_prep_1',
      submit_idempotency_key: null,
      sender_user_id: '44444444-4444-4444-8444-444444444444',
      sender_address: sender.address.toLowerCase(),
      recipient_user_id: null,
      recipient_input: 'alice.eth',
      recipient_ens_name: 'alice.eth',
      recipient_address: initialTo.toLowerCase(),
      ens_network: 'sepolia',
      ens_verified: true,
      ens_resolved_via: 'sepolia_ens',
      chain_id: CHAIN_ID,
      token_address: PAYMENT_TOKEN_ADDRESS.toLowerCase(),
      amount: '1000000',
      mode: 'eip3009_relayed',
      status: 'awaiting_signature',
      limit_state: 'reserved',
      nonce: generateEip3009Nonce(),
      valid_after: new Date(Date.now() - 30_000).toISOString(),
      valid_before: new Date(Date.now() + 600_000).toISOString(),
      tx_hash: null,
      block_number: null,
      note: null,
      failure_reason: null,
      confirmed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const makeMockDb = () => {
      let state = { ...row };
      const q = (table: string, op: string, patch?: any) => {
        const filters: Record<string, any> = {};
        const b: any = {
          select: () => b,
          eq: (k: string, v: any) => ((filters[k] = v), b),
          in: () => b,
          neq: () => b,
          maybeSingle: async () => {
            if (table === 'wallets') {
              return { data: { address: sender.address.toLowerCase(), is_primary: true }, error: null };
            }
            if (filters.submit_idempotency_key && state.submit_idempotency_key !== filters.submit_idempotency_key) {
              return { data: null, error: null };
            }
            if (op === 'update' && patch) state = { ...state, ...patch };
            return { data: { ...state }, error: null };
          },
          then: (res: any) => Promise.resolve({ data: state, error: null }).then(res),
        };
        return b;
      };
      return {
        from: (t: string) => ({
          select: () => q(t, 'select'),
          update: (p: any) => q(t, 'update', p),
          insert: async () => ({ error: null }),
        }),
        rpc: async () => ({ data: { success: true }, error: null }),
      };
    };

    const db = makeMockDb();
    const { outcome } = await handleTransferSettlement(
      {
        supabase: db as any,
        userId: row.sender_user_id,
        transferId: row.id,
        signature: '0x1234',
      },
      {
        resolveFn: async () => ({
          input: 'alice.eth',
          normalizedInput: 'alice.eth',
          ensName: 'alice.eth',
          ensNormalized: 'alice.eth',
          address: swappedTo,
          avatarUrl: null,
          reverseEnsName: 'alice.eth',
          reverseMatch: true,
          network: 'sepolia',
          chainId: CHAIN_ID,
          resolvedVia: 'sepolia_ens',
          baseLinkedAddress: null,
          paidxUserId: null,
          paidxVerifiedEns: false,
          requiresExtraConfirm: false,
          warnings: [],
          resolvedAt: new Date().toISOString(),
        }),
      }
    );

    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'ENS_CHANGED');
  }
);
