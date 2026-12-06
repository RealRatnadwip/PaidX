import 'server-only';
import {
  createWalletClient,
  decodeEventLog,
  getAddress,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../base';
import { getServerPublicClient, getServerTransport, sepolia } from '../chain';
import { EIP3009_ABI, ERC20_ABI } from '../contracts';
import { isBlockedRecipientAddress } from '../ens/normalize';
import {
  isBaseEnsCoinTypeEnabled,
  isMainnetEnsFallbackEnabled,
  resolveRecipient,
} from '../ens/resolve';
import { EnsResolutionError } from '../ens/types';
import { commitP2pLimit, releaseP2pLimit } from '../p2p/limits';
import type { Database } from '../supabase/types';
import { getSessionAccount } from './sessionAccount';
import {
  getOnChainEip3009Domain,
  isEip3009NonceUsed,
  parseEip3009Signature,
  verifyEip3009AuthorizationSignature,
} from './eip3009';
import { sanitizeP2pError, writeP2pAuditLog } from './p2pSecurity';

export type P2pTransferRow = Database['public']['Tables']['p2p_transfers']['Row'];

export type P2pSettlementOutcome =
  | {
      ok: true;
      status: 'confirmed' | 'submitted';
      txHash: Hex;
      httpStatus: 200 | 202;
      blockNumber?: number | null;
      confirmedAt?: string | null;
      isIdempotentReplay?: boolean;
    }
  | {
      ok: false;
      status: 'failed' | 'expired' | 'uncertain';
      code: string;
      error: string;
      httpStatus: number;
      txHash?: Hex | null;
    };

export interface P2pExecutorDeps {
  publicClient?: Pick<
    PublicClient,
    | 'readContract'
    | 'getBalance'
    | 'simulateContract'
    | 'getTransactionReceipt'
    | 'getBlockNumber'
    | 'getLogs'
  >;
  walletClient?: {
    writeContract: (args: any) => Promise<Hex>;
  };
  relayerAddress?: Address;
  resolveFn?: typeof resolveRecipient;
  auditFn?: typeof writeP2pAuditLog;
  nowFn?: () => number;
  allowMainnetFallback?: boolean;
  allowBaseCoinType?: boolean;
}

const AUTHORIZATION_USED_EVENT = {
  type: 'event',
  name: 'AuthorizationUsed',
  inputs: [
    { name: 'authorizer', type: 'address', indexed: true },
    { name: 'nonce', type: 'bytes32', indexed: true },
  ],
} as const;

function getMinRelayerEthWei(): bigint {
  const ethStr = process.env.P2P_MIN_RELAYER_ETH || '0.0005';
  try {
    return parseEther(ethStr);
  } catch {
    return parseEther('0.0005');
  }
}

export function isAmbiguousSubmitError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : '';
  return /timeout|timed out|etimedout|econnreset|econnrefused|fetch failed|socket hang up|aborted|429|502|503|504|network/i.test(
    msg
  );
}

/**
 * Inspects an Ethereum Sepolia transaction receipt and verifies that the
 * expected ERC-20 USDC Transfer(from, to, value) log occurred.
 */
export function receiptHasMatchingUsdcTransfer(params: {
  logs: Array<{ address: string; data: Hex; topics: readonly Hex[] }>;
  tokenAddress: Address;
  expectedFrom: Address;
  expectedTo: Address;
  expectedValue: bigint;
}): boolean {
  const tokenLower = params.tokenAddress.toLowerCase();
  const fromLower = params.expectedFrom.toLowerCase();
  const toLower = params.expectedTo.toLowerCase();

  for (const log of params.logs) {
    if (log.address.toLowerCase() !== tokenLower) continue;
    try {
      const decoded = decodeEventLog({
        abi: ERC20_ABI,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (decoded.eventName === 'Transfer') {
        const args = decoded.args as { from: Address; to: Address; value: bigint };
        if (
          args.from.toLowerCase() === fromLower &&
          args.to.toLowerCase() === toLower &&
          args.value === params.expectedValue
        ) {
          return true;
        }
      }
    } catch {
      // Ignore unrelated events on the token contract (e.g. AuthorizationUsed)
    }
  }
  return false;
}

async function commitTransferIfWon(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  txHash: Hex | null,
  blockNumber: number | null,
  auditFn: typeof writeP2pAuditLog = writeP2pAuditLog
): Promise<void> {
  const nowIso = new Date().toISOString();
  const { data: won } = await supabase
    .from('p2p_transfers')
    .update({
      status: 'confirmed',
      limit_state: 'committed',
      ...(txHash ? { tx_hash: txHash.toLowerCase() } : {}),
      ...(blockNumber !== null ? { block_number: blockNumber } : {}),
      confirmed_at: nowIso,
      failure_reason: null,
    })
    .eq('id', transfer.id)
    .eq('limit_state', 'reserved')
    .select('id')
    .maybeSingle();

  if (won) {
    await commitP2pLimit(supabase, transfer.sender_user_id, BigInt(transfer.amount));
    await (supabase as any).rpc('upsert_p2p_payee', {
      p_user_id: transfer.sender_user_id,
      p_address: transfer.recipient_address,
      p_ens_name: transfer.recipient_ens_name,
      p_label: null,
      p_avatar_url: null,
    });
    await auditFn(supabase, {
      actorId: transfer.sender_user_id,
      action: 'p2p.confirm',
      entityId: transfer.id,
      meta: {
        mode: transfer.mode,
        amount: transfer.amount,
        recipientAddress: transfer.recipient_address,
        txHash: txHash?.toLowerCase() ?? transfer.tx_hash,
        blockNumber,
      },
    });
  } else {
    await supabase
      .from('p2p_transfers')
      .update({
        status: 'confirmed',
        ...(txHash ? { tx_hash: txHash.toLowerCase() } : {}),
        ...(blockNumber !== null ? { block_number: blockNumber } : {}),
        confirmed_at: nowIso,
      })
      .eq('id', transfer.id)
      .neq('status', 'confirmed');
  }
}

async function releaseTransferIfWon(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  status: 'failed' | 'expired',
  reason: string,
  code: string,
  txHash?: Hex | null,
  auditFn: typeof writeP2pAuditLog = writeP2pAuditLog
): Promise<void> {
  const cleanReason = sanitizeP2pError(reason, 'Transfer failed.');
  const { data: won } = await supabase
    .from('p2p_transfers')
    .update({
      status,
      limit_state: 'released',
      failure_reason: cleanReason,
      ...(txHash ? { tx_hash: txHash.toLowerCase() } : {}),
    })
    .eq('id', transfer.id)
    .eq('limit_state', 'reserved')
    .select('id')
    .maybeSingle();

  if (won) {
    await releaseP2pLimit(supabase, transfer.sender_user_id, BigInt(transfer.amount));
    await auditFn(supabase, {
      actorId: transfer.sender_user_id,
      action: status === 'expired' ? 'p2p.expire' : 'p2p.fail',
      entityId: transfer.id,
      meta: {
        mode: transfer.mode,
        amount: transfer.amount,
        recipientAddress: transfer.recipient_address,
        code,
        reason: cleanReason,
        txHash: txHash?.toLowerCase() ?? transfer.tx_hash,
      },
    });
  } else {
    await supabase
      .from('p2p_transfers')
      .update({
        status,
        failure_reason: cleanReason,
        ...(txHash ? { tx_hash: txHash.toLowerCase() } : {}),
      })
      .eq('id', transfer.id);
  }
}

function getRelayerAddress(deps?: P2pExecutorDeps): Address {
  if (deps?.relayerAddress) return getAddress(deps.relayerAddress);
  try {
    return getSessionAccount().address;
  } catch {
    return '0x0000000000000000000000000000000000000000';
  }
}

async function verifyPrimaryWalletAndPinning(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  userId: string,
  signedTo: string | undefined,
  deps?: P2pExecutorDeps
): Promise<
  | { ok: true }
  | { ok: false; outcome: Extract<P2pSettlementOutcome, { ok: false }> }
> {
  const auditFn = deps?.auditFn ?? writeP2pAuditLog;
  const resolveFn = deps?.resolveFn ?? resolveRecipient;
  const relayerAddr = getRelayerAddress(deps);

  // 1. Sender must equal authenticated user's PRIMARY Sepolia wallet
  const { data: primaryWallet } = await supabase
    .from('wallets')
    .select('id, address, is_primary')
    .eq('user_id', userId)
    .eq('chain_id', CHAIN_ID)
    .eq('is_primary', true)
    .maybeSingle();

  if (
    !primaryWallet ||
    primaryWallet.address.toLowerCase() !== transfer.sender_address.toLowerCase()
  ) {
    const msg = 'Sender does not match your primary Sepolia wallet.';
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      msg,
      'PRIMARY_WALLET_MISMATCH',
      null,
      auditFn
    );
    return {
      ok: false,
      outcome: {
        ok: false,
        status: 'failed',
        code: 'PRIMARY_WALLET_MISMATCH',
        error: msg,
        httpStatus: 403,
      },
    };
  }

  // 2. Reject self, relayer, token contract, burn, and zero recipient addresses
  const isSelf = transfer.recipient_address.toLowerCase() === transfer.sender_address.toLowerCase();
  if (
    isSelf ||
    isBlockedRecipientAddress(transfer.recipient_address, [relayerAddr])
  ) {
    const code = isSelf ? 'SELF_TRANSFER' : 'BLOCKED_RECIPIENT';
    const msg = isSelf
      ? 'Sender and recipient wallet addresses cannot be the same.'
      : 'Recipient cannot be zero, burn, relayer, token, or PaidX contract address.';
    await releaseTransferIfWon(supabase, transfer, 'failed', msg, code, null, auditFn);
    return {
      ok: false,
      outcome: {
        ok: false,
        status: 'failed',
        code,
        error: msg,
        httpStatus: 400,
      },
    };
  }

  // 3. Signed `to` is the source of truth when supplied
  if (signedTo && signedTo.toLowerCase() !== transfer.recipient_address.toLowerCase()) {
    const msg = 'Signed authorization recipient does not match prepared transfer.';
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      msg,
      'SIGNATURE_MISMATCH',
      null,
      auditFn
    );
    return {
      ok: false,
      outcome: {
        ok: false,
        status: 'failed',
        code: 'SIGNATURE_MISMATCH',
        error: msg,
        httpStatus: 400,
      },
    };
  }

  // 4. Fresh cache-bypass ENS re-resolve & address pinning check (ENS_CHANGED -> 409)
  const ensTarget = transfer.recipient_ens_name?.trim();
  if (ensTarget) {
    try {
      const freshResolved = await resolveFn(ensTarget, {
        bypassCache: true,
        senderAddress: transfer.sender_address,
        rejectSelfTransfer: true,
        extraBlockedAddresses: [relayerAddr],
        allowMainnetFallback:
          deps?.allowMainnetFallback ?? isMainnetEnsFallbackEnabled(),
        allowBaseCoinType:
          deps?.allowBaseCoinType ?? isBaseEnsCoinTypeEnabled(),
      });

      if (
        freshResolved.address.toLowerCase() !== transfer.recipient_address.toLowerCase()
      ) {
        const msg =
          'ENS address changed since confirmation. Transfer aborted to protect your funds.';
        await releaseTransferIfWon(
          supabase,
          transfer,
          'failed',
          msg,
          'ENS_CHANGED',
          null,
          auditFn
        );
        return {
          ok: false,
          outcome: {
            ok: false,
            status: 'failed',
            code: 'ENS_CHANGED',
            error: msg,
            httpStatus: 409,
          },
        };
      }
    } catch (err) {
      if (err instanceof EnsResolutionError) {
        await releaseTransferIfWon(
          supabase,
          transfer,
          'failed',
          err.message,
          err.code,
          null,
          auditFn
        );
        return {
          ok: false,
          outcome: {
            ok: false,
            status: 'failed',
            code: err.code,
            error: err.message,
            httpStatus: err.status === 404 ? 409 : err.status,
          },
        };
      }
      const msg = 'Failed to verify live ENS resolution prior to submission.';
      await releaseTransferIfWon(
        supabase,
        transfer,
        'failed',
        msg,
        'ENS_RPC_UNAVAILABLE',
        null,
        auditFn
      );
      return {
        ok: false,
        outcome: {
          ok: false,
          status: 'failed',
          code: 'ENS_RPC_UNAVAILABLE',
          error: msg,
          httpStatus: 503,
        },
      };
    }
  }

  return { ok: true };
}

/**
 * Orchestrates idempotent, concurrency-safe settlement for `POST /api/p2p/transfers`.
 * Returns `202` fast with `txHash` upon broadcast without waiting for slow
 * block confirmation, and handles submit timeouts cleanly as `'uncertain'`.
 */
export async function handleTransferSettlement(
  params: {
    supabase: SupabaseClient<Database>;
    userId: string;
    transferId: string;
    txHash?: string;
    signature?: string;
    signedMessage?: {
      from?: string;
      to?: string;
      value?: string | number;
      nonce?: string;
      validAfter?: string | number;
      validBefore?: string | number;
    };
    submitIdempotencyKey?: string;
  },
  deps?: P2pExecutorDeps
): Promise<{ outcome: P2pSettlementOutcome; transfer: P2pTransferRow | null }> {
  const { supabase, userId, transferId, submitIdempotencyKey } = params;
  const cleanIdempKey = submitIdempotencyKey?.trim() || null;

  if (cleanIdempKey) {
    const { data: bySubmitIdemp } = await supabase
      .from('p2p_transfers')
      .select('*')
      .eq('submit_idempotency_key', cleanIdempKey)
      .maybeSingle();

    if (bySubmitIdemp) {
      if (bySubmitIdemp.sender_user_id !== userId) {
        return {
          outcome: {
            ok: false,
            status: 'failed',
            code: 'IDEMPOTENCY_CONFLICT',
            error: 'Idempotency key belongs to another user.',
            httpStatus: 409,
          },
          transfer: null,
        };
      }

      if (bySubmitIdemp.status === 'confirmed') {
        return {
          outcome: {
            ok: true,
            status: 'confirmed',
            txHash: bySubmitIdemp.tx_hash as Hex,
            httpStatus: 200,
            blockNumber: bySubmitIdemp.block_number,
            confirmedAt: bySubmitIdemp.confirmed_at,
            isIdempotentReplay: true,
          },
          transfer: bySubmitIdemp,
        };
      }

      if (bySubmitIdemp.status === 'submitted' || bySubmitIdemp.status === 'uncertain') {
        const refreshed = await reconcileSingleP2pTransfer(supabase, bySubmitIdemp, deps);
        if (refreshed.status === 'confirmed') {
          return {
            outcome: {
              ok: true,
              status: 'confirmed',
              txHash: refreshed.tx_hash as Hex,
              httpStatus: 200,
              blockNumber: refreshed.block_number,
              confirmedAt: refreshed.confirmed_at,
              isIdempotentReplay: true,
            },
            transfer: refreshed,
          };
        }
        return {
          outcome:
            refreshed.status === 'uncertain'
              ? {
                  ok: false,
                  status: 'uncertain',
                  code: 'SUBMIT_TIMEOUT',
                  error: 'Transfer submission is uncertain and pending reconciliation.',
                  httpStatus: 202,
                  txHash: (refreshed.tx_hash as Hex | null) ?? null,
                }
              : {
                  ok: true,
                  status: 'submitted',
                  txHash: refreshed.tx_hash as Hex,
                  httpStatus: 202,
                  isIdempotentReplay: true,
                },
          transfer: refreshed,
        };
      }

      return {
        outcome: {
          ok: false,
          status: bySubmitIdemp.status === 'expired' ? 'expired' : 'failed',
          code: 'TERMINAL_STATUS',
          error: bySubmitIdemp.failure_reason || 'Transfer has already terminated.',
          httpStatus: 409,
        },
        transfer: bySubmitIdemp,
      };
    }
  }

  const { data: transfer } = await supabase
    .from('p2p_transfers')
    .select('*')
    .eq('id', transferId)
    .eq('sender_user_id', userId)
    .maybeSingle();

  if (!transfer) {
    return {
      outcome: {
        ok: false,
        status: 'failed',
        code: 'NOT_FOUND',
        error: 'Prepared transfer not found.',
        httpStatus: 404,
      },
      transfer: null,
    };
  }

  if (transfer.status === 'confirmed') {
    return {
      outcome: {
        ok: true,
        status: 'confirmed',
        txHash: transfer.tx_hash as Hex,
        httpStatus: 200,
        blockNumber: transfer.block_number,
        confirmedAt: transfer.confirmed_at,
        isIdempotentReplay: true,
      },
      transfer,
    };
  }

  if (transfer.status === 'submitted' || transfer.status === 'uncertain') {
    const updated = await reconcileSingleP2pTransfer(supabase, transfer, deps);
    if (updated.status === 'confirmed') {
      return {
        outcome: {
          ok: true,
          status: 'confirmed',
          txHash: updated.tx_hash as Hex,
          httpStatus: 200,
          blockNumber: updated.block_number,
          confirmedAt: updated.confirmed_at,
          isIdempotentReplay: true,
        },
        transfer: updated,
      };
    }
    return {
      outcome:
        updated.status === 'uncertain'
          ? {
              ok: false,
              status: 'uncertain',
              code: 'SUBMIT_TIMEOUT',
              error: 'Transfer submission is uncertain and pending reconciliation.',
              httpStatus: 202,
              txHash: (updated.tx_hash as Hex | null) ?? null,
            }
          : {
              ok: true,
              status: 'submitted',
              txHash: updated.tx_hash as Hex,
              httpStatus: 202,
              isIdempotentReplay: true,
            },
      transfer: updated,
    };
  }

  if (transfer.status === 'failed' || transfer.status === 'expired') {
    return {
      outcome: {
        ok: false,
        status: transfer.status,
        code: 'TERMINAL_STATUS',
        error: transfer.failure_reason || `Transfer is in terminal status "${transfer.status}".`,
        httpStatus: 409,
      },
      transfer,
    };
  }

  const securityCheck = await verifyPrimaryWalletAndPinning(
    supabase,
    transfer,
    userId,
    params.signedMessage?.to,
    deps
  );

  if (!securityCheck.ok) {
    const { data: latest } = await supabase
      .from('p2p_transfers')
      .select('*')
      .eq('id', transfer.id)
      .maybeSingle();
    return { outcome: securityCheck.outcome, transfer: latest ?? transfer };
  }

  const outcome =
    transfer.mode === 'direct_tx'
      ? await verifyAndSettleDirectTransfer(
          supabase,
          transfer,
          (params.txHash || '') as Hex,
          cleanIdempKey,
          deps
        )
      : await executeRelayedEip3009Transfer(
          supabase,
          transfer,
          (params.signature || '') as Hex,
          cleanIdempKey,
          deps
        );

  const { data: latest } = await supabase
    .from('p2p_transfers')
    .select('*')
    .eq('id', transfer.id)
    .maybeSingle();

  return { outcome, transfer: latest ?? transfer };
}

/**
 * Claims and checks a direct MetaMask `USDC.transfer(...)` transaction by hash.
 * Uses a single non-blocking receipt check to return `202` fast if still pending.
 */
export async function verifyAndSettleDirectTransfer(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  txHash: Hex,
  submitIdempotencyKey: string | null = null,
  deps?: P2pExecutorDeps
): Promise<P2pSettlementOutcome> {
  const auditFn = deps?.auditFn ?? writeP2pAuditLog;

  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return {
      ok: false,
      status: 'failed',
      code: 'INVALID_TX_HASH',
      error: 'Invalid transaction hash format.',
      httpStatus: 400,
    };
  }

  const normalizedHash = txHash.toLowerCase() as Hex;
  const publicClient = deps?.publicClient ?? getServerPublicClient();
  const tokenAddress = getAddress(transfer.token_address || PAYMENT_TOKEN_ADDRESS);

  const { data: claimed } = await supabase
    .from('p2p_transfers')
    .update({
      tx_hash: normalizedHash,
      status: 'submitted',
      ...(submitIdempotencyKey ? { submit_idempotency_key: submitIdempotencyKey } : {}),
    })
    .eq('id', transfer.id)
    .in('status', ['reserved', 'awaiting_signature'])
    .select('*')
    .maybeSingle();

  if (!claimed) {
    return {
      ok: false,
      status: 'failed',
      code: 'CONCURRENT_SUBMISSION',
      error: 'Transfer was already claimed or processed.',
      httpStatus: 409,
    };
  }

  let receipt: any = null;
  try {
    receipt = await publicClient.getTransactionReceipt({ hash: normalizedHash });
  } catch {
    await auditFn(supabase, {
      actorId: transfer.sender_user_id,
      action: 'p2p.submit',
      entityId: transfer.id,
      meta: {
        mode: 'direct_tx',
        amount: transfer.amount,
        recipientAddress: transfer.recipient_address,
        txHash: normalizedHash,
      },
    });
    return {
      ok: true,
      status: 'submitted',
      txHash: normalizedHash,
      httpStatus: 202,
      blockNumber: null,
      confirmedAt: null,
    };
  }

  if (receipt.status !== 'success') {
    const reason = 'Transaction reverted on-chain.';
    await releaseTransferIfWon(
      supabase,
      claimed,
      'failed',
      reason,
      'TX_REVERTED',
      normalizedHash,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'TX_REVERTED',
      error: reason,
      httpStatus: 400,
    };
  }

  const hasValidTransfer = receiptHasMatchingUsdcTransfer({
    logs: receipt.logs,
    tokenAddress,
    expectedFrom: getAddress(transfer.sender_address),
    expectedTo: getAddress(transfer.recipient_address),
    expectedValue: BigInt(transfer.amount),
  });

  if (!hasValidTransfer) {
    const reason = 'On-chain receipt does not contain the expected USDC transfer parameters.';
    await releaseTransferIfWon(
      supabase,
      claimed,
      'failed',
      reason,
      'TRANSFER_LOG_MISMATCH',
      normalizedHash,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'TRANSFER_LOG_MISMATCH',
      error: reason,
      httpStatus: 400,
    };
  }

  await commitTransferIfWon(
    supabase,
    claimed,
    normalizedHash,
    Number(receipt.blockNumber),
    auditFn
  );
  return {
    ok: true,
    status: 'confirmed',
    txHash: normalizedHash,
    httpStatus: 200,
    blockNumber: Number(receipt.blockNumber),
    confirmedAt: new Date().toISOString(),
  };
}

/**
 * Verifies EIP-3009 typed-data signature before spending gas, checks unused nonce
 * and balances, atomically claims execution lock, broadcasts tx, stores tx_hash
 * immediately, and returns HTTP `202` fast (moving timeout failures to `uncertain`).
 */
export async function executeRelayedEip3009Transfer(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  signature: Hex,
  submitIdempotencyKey: string | null = null,
  deps?: P2pExecutorDeps
): Promise<P2pSettlementOutcome> {
  const auditFn = deps?.auditFn ?? writeP2pAuditLog;
  const nowSec = deps?.nowFn ? BigInt(Math.floor(deps.nowFn() / 1000)) : undefined;

  if (!transfer.nonce || !transfer.valid_after || !transfer.valid_before) {
    return {
      ok: false,
      status: 'failed',
      code: 'INVALID_PREPARED_TRANSFER',
      error: 'Prepared EIP-3009 transfer metadata is incomplete.',
      httpStatus: 400,
    };
  }

  if (!signature || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return {
      ok: false,
      status: 'failed',
      code: 'INVALID_SIGNATURE',
      error: 'Valid EIP-712 signature hex is required.',
      httpStatus: 400,
    };
  }

  const publicClient = deps?.publicClient ?? getServerPublicClient();
  const tokenAddress = getAddress(transfer.token_address || PAYMENT_TOKEN_ADDRESS);
  const from = getAddress(transfer.sender_address);
  const to = getAddress(transfer.recipient_address);
  const value = BigInt(transfer.amount);
  const validAfter = BigInt(Math.floor(new Date(transfer.valid_after).getTime() / 1000));
  const validBefore = BigInt(Math.floor(new Date(transfer.valid_before).getTime() / 1000));
  const nonce = transfer.nonce as Hex;

  const domain = await getOnChainEip3009Domain(
    publicClient,
    tokenAddress,
    transfer.chain_id || CHAIN_ID
  );
  const sigCheck = await verifyEip3009AuthorizationSignature({
    domain,
    message: { from, to, value, validAfter, validBefore, nonce },
    signature,
    expectedFrom: from,
    expectedTo: to,
    expectedValue: value,
    ...(nowSec !== undefined ? { nowSeconds: nowSec } : {}),
  });

  if (!sigCheck.ok) {
    const terminalStatus = sigCheck.code === 'AUTH_EXPIRED' ? 'expired' : 'failed';
    await releaseTransferIfWon(
      supabase,
      transfer,
      terminalStatus,
      sigCheck.error,
      sigCheck.code,
      null,
      auditFn
    );
    return {
      ok: false,
      status: terminalStatus,
      code: sigCheck.code,
      error: sigCheck.error,
      httpStatus: sigCheck.code === 'AUTH_EXPIRED' ? 410 : 400,
    };
  }

  const { v, r, s } = parseEip3009Signature(signature);
  const relayerAddress = getRelayerAddress(deps);
  if (relayerAddress === '0x0000000000000000000000000000000000000000' && !deps?.walletClient) {
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      'Gasless relayer is unavailable. Switch to Direct MetaMask mode.',
      'RELAYER_UNAVAILABLE',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'RELAYER_UNAVAILABLE',
      error: 'Gasless relayer is unavailable. Switch to Direct MetaMask mode.',
      httpStatus: 503,
    };
  }

  const [nonceUsed, senderUsdcBalance, relayerEthBalance] = await Promise.all([
    isEip3009NonceUsed(publicClient, tokenAddress, from, nonce),
    publicClient.readContract({
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [from],
    }),
    publicClient.getBalance({ address: relayerAddress }),
  ]);

  if (nonceUsed) {
    const reason = 'EIP-3009 authorization nonce was already consumed on-chain.';
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      reason,
      'NONCE_ALREADY_USED',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'NONCE_ALREADY_USED',
      error: reason,
      httpStatus: 409,
    };
  }

  if (senderUsdcBalance < value) {
    const reason = 'Insufficient Sepolia USDC balance in sender wallet.';
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      reason,
      'INSUFFICIENT_BALANCE',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'INSUFFICIENT_BALANCE',
      error: reason,
      httpStatus: 400,
    };
  }

  if (relayerEthBalance < getMinRelayerEthWei()) {
    const reason = 'Relayer gas balance is too low. Please switch to Direct MetaMask transfer.';
    await releaseTransferIfWon(
      supabase,
      transfer,
      'failed',
      reason,
      'RELAYER_LOW_GAS',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'RELAYER_LOW_GAS',
      error: reason,
      httpStatus: 503,
    };
  }

  // Atomic execution lock claim BEFORE simulation / broadcast
  const { data: claimed } = await supabase
    .from('p2p_transfers')
    .update({
      status: 'submitted',
      failure_reason: null,
      ...(submitIdempotencyKey ? { submit_idempotency_key: submitIdempotencyKey } : {}),
    })
    .eq('id', transfer.id)
    .in('status', ['reserved', 'awaiting_signature'])
    .select('*')
    .maybeSingle();

  if (!claimed) {
    return {
      ok: false,
      status: 'failed',
      code: 'CONCURRENT_SUBMISSION',
      error: 'Transfer was already claimed or processed.',
      httpStatus: 409,
    };
  }

  const walletClient =
    deps?.walletClient ??
    createWalletClient({
      account: getSessionAccount(),
      chain: sepolia,
      transport: getServerTransport(),
    });

  try {
    await publicClient.simulateContract({
      account: relayerAddress,
      address: tokenAddress,
      abi: EIP3009_ABI,
      functionName: 'transferWithAuthorization',
      args: [from, to, value, validAfter, validBefore, nonce, v, r, s],
    });
  } catch (err) {
    const reason = `Authorization simulation failed: ${sanitizeP2pError(err, 'Contract simulation rejected.')}`;
    await releaseTransferIfWon(
      supabase,
      claimed,
      'failed',
      reason,
      'SIMULATION_FAILED',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'SIMULATION_FAILED',
      error: reason,
      httpStatus: 400,
    };
  }

  let txHash: Hex;
  try {
    txHash = await walletClient.writeContract({
      account: deps?.walletClient ? relayerAddress : getSessionAccount(),
      address: tokenAddress,
      abi: EIP3009_ABI,
      functionName: 'transferWithAuthorization',
      args: [from, to, value, validAfter, validBefore, nonce, v, r, s],
    });
  } catch (err) {
    if (isAmbiguousSubmitError(err)) {
      const reason = 'RPC timed out while submitting authorization; awaiting reconciliation.';
      await supabase
        .from('p2p_transfers')
        .update({
          status: 'uncertain',
          failure_reason: reason,
        })
        .eq('id', claimed.id);

      // IMPORTANT: keep limit_state = 'reserved' until reconciled
      await auditFn(supabase, {
        actorId: transfer.sender_user_id,
        action: 'p2p.uncertain',
        entityId: transfer.id,
        meta: {
          mode: 'eip3009_relayed',
          amount: transfer.amount,
          recipientAddress: transfer.recipient_address,
          reason,
        },
      });

      return {
        ok: false,
        status: 'uncertain',
        code: 'SUBMIT_TIMEOUT',
        error: reason,
        httpStatus: 202,
      };
    }

    const reason = `Relayer broadcast failed: ${sanitizeP2pError(err, 'RPC rejected transaction.')}`;
    await releaseTransferIfWon(
      supabase,
      claimed,
      'failed',
      reason,
      'BROADCAST_FAILED',
      null,
      auditFn
    );
    return {
      ok: false,
      status: 'failed',
      code: 'BROADCAST_FAILED',
      error: reason,
      httpStatus: 502,
    };
  }

  const normalizedHash = txHash.toLowerCase() as Hex;

  await supabase
    .from('p2p_transfers')
    .update({
      status: 'submitted',
      tx_hash: normalizedHash,
      failure_reason: null,
    })
    .eq('id', claimed.id);

  await auditFn(supabase, {
    actorId: transfer.sender_user_id,
    action: 'p2p.submit',
    entityId: transfer.id,
    meta: {
      mode: 'eip3009_relayed',
      amount: transfer.amount,
      recipientAddress: transfer.recipient_address,
      txHash: normalizedHash,
    },
  });

  return {
    ok: true,
    status: 'submitted',
    txHash: normalizedHash,
    httpStatus: 202,
    blockNumber: null,
    confirmedAt: null,
  };
}

/**
 * Reconciles `submitted`, `uncertain`, or stale `awaiting_signature` / `reserved`
 * transfers against Ethereum Sepolia receipts or EIP-3009 `authorizationState`.
 */
export async function reconcileSingleP2pTransfer(
  supabase: SupabaseClient<Database>,
  transfer: P2pTransferRow,
  deps?: P2pExecutorDeps
): Promise<P2pTransferRow> {
  const now = deps?.nowFn ? deps.nowFn() : Date.now();
  const auditFn = deps?.auditFn ?? writeP2pAuditLog;
  const publicClient = deps?.publicClient ?? getServerPublicClient();
  const tokenAddress = getAddress(transfer.token_address || PAYMENT_TOKEN_ADDRESS);

  if (
    (transfer.status === 'submitted' || transfer.status === 'uncertain') &&
    transfer.tx_hash
  ) {
    try {
      const receipt = await publicClient.getTransactionReceipt({
        hash: transfer.tx_hash as Hex,
      });
      if (receipt.status === 'success') {
        const valid = receiptHasMatchingUsdcTransfer({
          logs: receipt.logs,
          tokenAddress,
          expectedFrom: getAddress(transfer.sender_address),
          expectedTo: getAddress(transfer.recipient_address),
          expectedValue: BigInt(transfer.amount),
        });
        if (valid) {
          await commitTransferIfWon(
            supabase,
            transfer,
            transfer.tx_hash as Hex,
            Number(receipt.blockNumber),
            auditFn
          );
        } else {
          await releaseTransferIfWon(
            supabase,
            transfer,
            'failed',
            'Receipt did not contain expected USDC transfer log.',
            'TRANSFER_LOG_MISMATCH',
            transfer.tx_hash as Hex,
            auditFn
          );
        }
      } else {
        await releaseTransferIfWon(
          supabase,
          transfer,
          'failed',
          'Transaction reverted on-chain.',
          'TX_REVERTED',
          transfer.tx_hash as Hex,
          auditFn
        );
      }
    } catch {
      // Receipt not mined yet; also expire submitted/uncertain if window expired unused
      if (
        transfer.status === 'uncertain' &&
        transfer.mode === 'eip3009_relayed' &&
        transfer.nonce &&
        transfer.valid_before &&
        new Date(transfer.valid_before).getTime() < now
      ) {
        const used = await isEip3009NonceUsed(
          publicClient,
          tokenAddress,
          getAddress(transfer.sender_address),
          transfer.nonce as Hex
        ).catch(() => null);
        if (used === false) {
          await releaseTransferIfWon(
            supabase,
            transfer,
            'expired',
            'Uncertain transaction expired without consuming authorization nonce.',
            'AUTH_EXPIRED',
            transfer.tx_hash as Hex,
            auditFn
          );
        }
      }
    }
  } else if (
    transfer.status === 'uncertain' &&
    !transfer.tx_hash &&
    transfer.mode === 'eip3009_relayed' &&
    transfer.nonce
  ) {
    try {
      const used = await isEip3009NonceUsed(
        publicClient,
        tokenAddress,
        getAddress(transfer.sender_address),
        transfer.nonce as Hex
      );

      if (used) {
        let recoveredTxHash: Hex | null = null;
        let recoveredBlock: number | null = null;
        try {
          const latestBlock = await publicClient.getBlockNumber();
          const fromBlock = latestBlock > 500n ? latestBlock - 500n : 0n;
          const logs = await publicClient.getLogs({
            address: tokenAddress,
            event: AUTHORIZATION_USED_EVENT,
            args: {
              authorizer: getAddress(transfer.sender_address),
              nonce: transfer.nonce as Hex,
            },
            fromBlock,
            toBlock: latestBlock,
          });
          if (logs.length > 0) {
            recoveredTxHash = (logs[0].transactionHash as Hex) ?? null;
            recoveredBlock = logs[0].blockNumber ? Number(logs[0].blockNumber) : null;
          }
        } catch {
          // Best-effort log lookup
        }

        await commitTransferIfWon(
          supabase,
          transfer,
          recoveredTxHash,
          recoveredBlock,
          auditFn
        );
      } else {
        const expiredByWindow =
          transfer.valid_before && new Date(transfer.valid_before).getTime() < now;
        const staleTimeout =
          now - new Date(transfer.created_at).getTime() > 15 * 60_000;
        if (expiredByWindow || staleTimeout) {
          await releaseTransferIfWon(
            supabase,
            transfer,
            'expired',
            'Uncertain submission expired without settling on-chain.',
            'AUTH_EXPIRED',
            null,
            auditFn
          );
        }
      }
    } catch {
      // Retry on next reconcile cycle
    }
  } else if (
    (transfer.status === 'awaiting_signature' || transfer.status === 'reserved') &&
    transfer.valid_before &&
    new Date(transfer.valid_before).getTime() < now
  ) {
    await releaseTransferIfWon(
      supabase,
      transfer,
      'expired',
      'Signature authorization window expired before submission.',
      'AUTH_EXPIRED',
      null,
      auditFn
    );
  } else if (
    (transfer.status === 'reserved' || transfer.status === 'awaiting_signature') &&
    !transfer.tx_hash &&
    now - new Date(transfer.created_at).getTime() > 15 * 60_000
  ) {
    await releaseTransferIfWon(
      supabase,
      transfer,
      'expired',
      'Prepared transfer was not submitted within 15 minutes.',
      'PREPARE_EXPIRED',
      null,
      auditFn
    );
  }

  const { data: refreshed } = await supabase
    .from('p2p_transfers')
    .select('*')
    .eq('id', transfer.id)
    .maybeSingle();

  return refreshed ?? transfer;
}

/**
 * Cancels an unsubmitted prepared transfer (`awaiting_signature` or `reserved` with no `tx_hash`)
 * and atomically releases the sender's reserved daily P2P limit.
 */
export async function cancelPreparedP2pTransfer(
  supabase: SupabaseClient<Database>,
  params: {
    transferId: string;
    userId: string;
    reason?: string;
  },
  deps?: Pick<P2pExecutorDeps, 'auditFn'>
): Promise<{
  ok: boolean;
  httpStatus: number;
  code?: string;
  error?: string;
  transfer: P2pTransferRow | null;
}> {
  const auditFn = deps?.auditFn ?? writeP2pAuditLog;
  const { data: transfer } = await supabase
    .from('p2p_transfers')
    .select('*')
    .eq('id', params.transferId)
    .eq('sender_user_id', params.userId)
    .maybeSingle();

  if (!transfer) {
    return {
      ok: false,
      httpStatus: 404,
      code: 'NOT_FOUND',
      error: 'Transfer not found.',
      transfer: null,
    };
  }

  if (
    transfer.tx_hash ||
    (transfer.status !== 'awaiting_signature' && transfer.status !== 'reserved')
  ) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'CANNOT_CANCEL_SUBMITTED',
      error: `Transfer in status "${transfer.status}" cannot be cancelled.`,
      transfer,
    };
  }

  await releaseTransferIfWon(
    supabase,
    transfer,
    'failed',
    params.reason || 'Cancelled by sender before submission.',
    'CANCELLED_BY_SENDER',
    null,
    auditFn
  );

  const { data: latest } = await supabase
    .from('p2p_transfers')
    .select('*')
    .eq('id', transfer.id)
    .maybeSingle();

  return {
    ok: true,
    httpStatus: 200,
    transfer: latest ?? transfer,
  };
}
