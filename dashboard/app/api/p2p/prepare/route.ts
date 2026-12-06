import { NextRequest, NextResponse } from 'next/server';
import { getAddress, isAddress, parseEther } from 'viem';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '@/lib/base';
import { getServerPublicClient } from '@/lib/chain';
import { ERC20_ABI } from '@/lib/contracts';
import { validateAndParseUsdcAmount } from '@/lib/amount';
import { resolveRecipient } from '@/lib/ens/resolve';
import { EnsResolutionError } from '@/lib/ens/types';
import { parsePaymentQrPayload } from '@/lib/p2p/qr';
import { releaseP2pLimit, reserveP2pLimit } from '@/lib/p2p/limits';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import {
  buildEip3009TypedData,
  EIP3009_AUTHORIZATION_WINDOW_SECONDS,
  generateEip3009Nonce,
  getOnChainEip3009Domain,
} from '@/lib/server/eip3009';
import {
  checkUserRateLimit,
  sanitizeP2pError,
  writeP2pAuditLog,
} from '@/lib/server/p2pSecurity';
import { getSessionAccount, getSessionAccountAddress } from '@/lib/server/sessionAccount';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const PREPARE_RATE_LIMIT_MAX = 10;
const PREPARE_RATE_LIMIT_WINDOW_SEC = 60;

function sanitizeNote(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 140) : null;
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const supabase = createServerSupabaseClient();
    const rate = await checkUserRateLimit({
      supabase,
      userId: user.id,
      endpoint: 'prepare',
      maxRequests: PREPARE_RATE_LIMIT_MAX,
      windowSeconds: PREPARE_RATE_LIMIT_WINDOW_SEC,
    });

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: 'Too many transfer attempts. Please wait a moment before trying again.',
          code: 'RATE_LIMITED',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawIdempotencyKey =
      req.headers.get('idempotency-key') ||
      req.headers.get('x-idempotency-key') ||
      body?.idempotencyKey;

    const idempotencyKey =
      typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';

    if (!idempotencyKey) {
      return NextResponse.json(
        { error: 'Missing required Idempotency-Key header.', code: 'MISSING_IDEMPOTENCY_KEY' },
        { status: 400 }
      );
    }

    const mode =
      body?.mode === 'eip3009_relayed'
        ? 'eip3009_relayed'
        : body?.mode === 'direct_tx'
          ? 'direct_tx'
          : null;

    if (!mode) {
      return NextResponse.json(
        { error: 'mode must be either "direct_tx" or "eip3009_relayed".', code: 'INVALID_MODE' },
        { status: 400 }
      );
    }

    const rawRecipientInput =
      typeof body?.recipientInput === 'string' ? body.recipientInput.trim() : '';
    if (!rawRecipientInput) {
      return NextResponse.json(
        { error: 'recipientInput is required.', code: 'INVALID_RECIPIENT' },
        { status: 400 }
      );
    }

    const expectedAddressRaw =
      typeof body?.expectedAddress === 'string' ? body.expectedAddress.trim() : '';
    if (expectedAddressRaw && !isAddress(expectedAddressRaw, { strict: false })) {
      return NextResponse.json(
        { error: 'expectedAddress is invalid.', code: 'INVALID_RECIPIENT' },
        { status: 400 }
      );
    }

    const senderAddressRaw =
      typeof body?.senderAddress === 'string' ? body.senderAddress.trim() : '';
    if (!senderAddressRaw || !isAddress(senderAddressRaw, { strict: false })) {
      return NextResponse.json(
        { error: 'Valid senderAddress is required.', code: 'INVALID_SENDER' },
        { status: 400 }
      );
    }

    const senderChecksum = getAddress(senderAddressRaw);
    const senderLower = senderChecksum.toLowerCase();

    const parsedAmount = validateAndParseUsdcAmount(body?.amount);
    if (!parsedAmount.ok) {
      return NextResponse.json(
        { error: parsedAmount.error, code: parsedAmount.code },
        { status: 400 }
      );
    }

    // Idempotent replay check
    const { data: existingTransfer } = await supabase
      .from('p2p_transfers')
      .select('*')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingTransfer) {
      if (existingTransfer.sender_user_id !== user.id) {
        return NextResponse.json(
          { error: 'Idempotency key belongs to another user.', code: 'IDEMPOTENCY_CONFLICT' },
          { status: 409 }
        );
      }

      let typedData = null;
      if (
        existingTransfer.mode === 'eip3009_relayed' &&
        existingTransfer.status === 'awaiting_signature' &&
        existingTransfer.nonce &&
        existingTransfer.valid_after &&
        existingTransfer.valid_before
      ) {
        const publicClient = getServerPublicClient();
        const domain = await getOnChainEip3009Domain(
          publicClient,
          getAddress(existingTransfer.token_address),
          existingTransfer.chain_id
        );
        typedData = buildEip3009TypedData({
          domain,
          from: getAddress(existingTransfer.sender_address),
          to: getAddress(existingTransfer.recipient_address),
          value: BigInt(existingTransfer.amount),
          validAfter: BigInt(Math.floor(new Date(existingTransfer.valid_after).getTime() / 1000)),
          validBefore: BigInt(Math.floor(new Date(existingTransfer.valid_before).getTime() / 1000)),
          nonce: existingTransfer.nonce as `0x${string}`,
        });
      }

      return NextResponse.json({
        transfer: existingTransfer,
        typedData,
        directTx:
          existingTransfer.mode === 'direct_tx'
            ? {
                tokenAddress: existingTransfer.token_address,
                recipient: existingTransfer.recipient_address,
                amountAtomic: existingTransfer.amount,
                chainId: existingTransfer.chain_id,
              }
            : null,
        isIdempotentReplay: true,
      });
    }

    // Strict check: sender MUST equal authenticated user's PRIMARY Sepolia wallet
    const { data: primaryWallet } = await supabase
      .from('wallets')
      .select('id, address, is_primary')
      .eq('user_id', user.id)
      .eq('chain_id', CHAIN_ID)
      .eq('is_primary', true)
      .limit(1)
      .maybeSingle();

    if (!primaryWallet || primaryWallet.address.toLowerCase() !== senderLower) {
      return NextResponse.json(
        {
          error: 'Sender wallet must match your primary linked Ethereum Sepolia wallet.',
          code: 'WALLET_NOT_LINKED',
        },
        { status: 403 }
      );
    }

    // Fresh uncached resolution against ENS (rejecting self & relayer)
    const relayerAddress = getSessionAccountAddress();
    const parsedQr = parsePaymentQrPayload(rawRecipientInput);
    const targetForResolve = parsedQr?.recipient || rawRecipientInput;
    const resolved = await resolveRecipient(targetForResolve, {
      bypassCache: true,
      senderAddress: senderChecksum,
      rejectSelfTransfer: true,
      extraBlockedAddresses: relayerAddress ? [relayerAddress] : [],
    });

    if (
      expectedAddressRaw &&
      resolved.address.toLowerCase() !== expectedAddressRaw.toLowerCase()
    ) {
      return NextResponse.json(
        {
          error: 'ENS resolution changed since preview. Please review the updated recipient address before sending.',
          code: 'ENS_CHANGED',
          updatedRecipient: resolved,
        },
        { status: 409 }
      );
    }

    const publicClient = getServerPublicClient();
    const tokenAddress = getAddress(PAYMENT_TOKEN_ADDRESS);

    const senderBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [senderChecksum],
    });

    if (senderBalance < parsedAmount.atomic) {
      return NextResponse.json(
        {
          error: 'Insufficient Sepolia USDC balance in connected wallet.',
          code: 'INSUFFICIENT_BALANCE',
        },
        { status: 400 }
      );
    }

    if (mode === 'eip3009_relayed') {
      let relayerAddr;
      try {
        relayerAddr = getSessionAccount().address;
      } catch {
        return NextResponse.json(
          {
            error: 'Gasless relayer is not configured. Use Direct MetaMask mode instead.',
            code: 'RELAYER_UNAVAILABLE',
          },
          { status: 503 }
        );
      }
      const relayerEth = await publicClient.getBalance({ address: relayerAddr });
      const minEth = parseEther(process.env.P2P_MIN_RELAYER_ETH || '0.0005');
      if (relayerEth < minEth) {
        return NextResponse.json(
          {
            error: 'Relayer gas balance is too low. Please switch to Direct MetaMask transfer.',
            code: 'RELAYER_LOW_GAS',
          },
          { status: 503 }
        );
      }
    }

    const limitRes = await reserveP2pLimit(supabase, user.id, parsedAmount.atomic);
    if (!limitRes.allowed) {
      return NextResponse.json(
        { error: limitRes.reason, code: limitRes.code },
        { status: 400 }
      );
    }

    const { data: recipientWallet } = await supabase
      .from('wallets')
      .select('user_id')
      .eq('chain_id', CHAIN_ID)
      .eq('address', resolved.address.toLowerCase())
      .limit(1)
      .maybeSingle();

    let nonce: `0x${string}` | null = null;
    let validAfterIso: string | null = null;
    let validBeforeIso: string | null = null;
    let typedData = null;

    if (mode === 'eip3009_relayed') {
      nonce = generateEip3009Nonce();
      const nowSec = BigInt(Math.floor(Date.now() / 1000));
      const validAfter = nowSec - 30n;
      const validBefore = nowSec + BigInt(EIP3009_AUTHORIZATION_WINDOW_SECONDS);
      validAfterIso = new Date(Number(validAfter) * 1000).toISOString();
      validBeforeIso = new Date(Number(validBefore) * 1000).toISOString();

      const domain = await getOnChainEip3009Domain(publicClient, tokenAddress, CHAIN_ID);
      typedData = buildEip3009TypedData({
        domain,
        from: senderChecksum,
        to: resolved.address,
        value: parsedAmount.atomic,
        validAfter,
        validBefore,
        nonce,
      });
    }

    const note = sanitizeNote(body?.note);

    const { data: createdTransfer, error: insertError } = await supabase
      .from('p2p_transfers')
      .insert({
        idempotency_key: idempotencyKey,
        sender_user_id: user.id,
        sender_address: senderLower,
        recipient_user_id: recipientWallet?.user_id ?? null,
        recipient_input: rawRecipientInput,
        recipient_ens_name: resolved.ensNormalized,
        recipient_address: resolved.address.toLowerCase(),
        ens_network: resolved.network,
        ens_verified: resolved.reverseMatch,
        ens_resolved_via: resolved.resolvedVia,
        chain_id: CHAIN_ID,
        token_address: tokenAddress.toLowerCase(),
        amount: parsedAmount.atomic.toString(),
        mode,
        status: mode === 'eip3009_relayed' ? 'awaiting_signature' : 'reserved',
        limit_state: 'reserved',
        nonce,
        valid_after: validAfterIso,
        valid_before: validBeforeIso,
        note,
      })
      .select('*')
      .single();

    if (insertError || !createdTransfer) {
      await releaseP2pLimit(supabase, user.id, parsedAmount.atomic);
      return NextResponse.json(
        {
          error: sanitizeP2pError(insertError, 'Failed to prepare P2P transfer.'),
          code: 'PREPARE_FAILED',
        },
        { status: 500 }
      );
    }

    await writeP2pAuditLog(supabase, {
      actorId: user.id,
      action: 'p2p.create',
      entityId: createdTransfer.id,
      meta: {
        mode,
        amount: parsedAmount.atomic.toString(),
        recipientAddress: resolved.address.toLowerCase(),
        ensName: resolved.ensNormalized,
        requiresExtraConfirm: resolved.requiresExtraConfirm,
      },
    });

    return NextResponse.json(
      {
        transfer: createdTransfer,
        recipient: resolved,
        requiresExtraConfirm: resolved.requiresExtraConfirm,
        typedData,
        directTx:
          mode === 'direct_tx'
            ? {
                tokenAddress,
                recipient: resolved.address,
                amountAtomic: parsedAmount.atomic.toString(),
                chainId: CHAIN_ID,
              }
            : null,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof EnsResolutionError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    console.error('[api/p2p/prepare] Unexpected error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to prepare P2P transfer.', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
