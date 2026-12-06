import { NextRequest, NextResponse } from 'next/server';
import { CHAIN_ID } from '@/lib/base';
import { isSupportedSettlementChainId } from '@/lib/ens/normalize';
import { resolveRecipient } from '@/lib/ens/resolve';
import { EnsResolutionError } from '@/lib/ens/types';
import { getUserP2pLimitStatus } from '@/lib/p2p/limits';
import { parsePaymentQrPayload } from '@/lib/p2p/qr';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import { checkUserRateLimit, sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { getSessionAccountAddress } from '@/lib/server/sessionAccount';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const RESOLVE_RATE_LIMIT_MAX = 30;
const RESOLVE_RATE_LIMIT_WINDOW_SEC = 60;

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const supabase = createServerSupabaseClient();
    const rate = await checkUserRateLimit({
      supabase,
      userId: user.id,
      endpoint: 'resolve',
      maxRequests: RESOLVE_RATE_LIMIT_MAX,
      windowSeconds: RESOLVE_RATE_LIMIT_WINDOW_SEC,
    });

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: 'Too many recipient lookups. Please wait before trying again.',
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
    const rawInput = typeof body?.input === 'string' ? body.input.trim() : '';
    const bypassCache = body?.bypassCache === true;

    if (!rawInput) {
      return NextResponse.json(
        { error: 'Recipient ENS name, 0x address, or QR URI is required.', code: 'INVALID_RECIPIENT' },
        { status: 400 }
      );
    }

    const parsedQr = parsePaymentQrPayload(rawInput);
    if (parsedQr && !isSupportedSettlementChainId(parsedQr.chainId)) {
      return NextResponse.json(
        {
          error: `Unsupported QR chain ID (${parsedQr.chainId}). PaidX P2P settles USDC on Ethereum Sepolia (${CHAIN_ID}).`,
          code: 'UNSUPPORTED_CHAIN',
        },
        { status: 400 }
      );
    }

    const targetForResolve = parsedQr?.recipient || rawInput;

    const { data: primaryWalletRow } = await supabase
      .from('wallets')
      .select('address')
      .eq('user_id', user.id)
      .eq('chain_id', CHAIN_ID)
      .eq('is_primary', true)
      .limit(1)
      .maybeSingle();

    const relayerAddress = getSessionAccountAddress();
    const resolved = await resolveRecipient(targetForResolve, {
      bypassCache,
      senderAddress: primaryWalletRow?.address ?? null,
      rejectSelfTransfer: true,
      extraBlockedAddresses: relayerAddress ? [relayerAddress] : [],
    });

    const { data: matchedWallet } = await supabase
      .from('wallets')
      .select('user_id')
      .eq('chain_id', CHAIN_ID)
      .eq('address', resolved.address.toLowerCase())
      .limit(1)
      .maybeSingle();

    if (matchedWallet?.user_id) {
      resolved.paidxUserId = matchedWallet.user_id;
      const { data: recipientProfile } = await supabase
        .from('profiles')
        .select('ens_name, ens_verified_at')
        .eq('id', matchedWallet.user_id)
        .maybeSingle();

      if (
        recipientProfile?.ens_name &&
        recipientProfile.ens_verified_at &&
        (!resolved.ensNormalized ||
          recipientProfile.ens_name.toLowerCase() === resolved.ensNormalized.toLowerCase())
      ) {
        resolved.paidxVerifiedEns = true;
        if (!resolved.ensName) {
          resolved.ensName = recipientProfile.ens_name;
          resolved.ensNormalized = recipientProfile.ens_name;
        }
      }
    }

    const limits = await getUserP2pLimitStatus(supabase, user.id);

    return NextResponse.json({
      recipient: resolved,
      requiresExtraConfirm: resolved.requiresExtraConfirm,
      prefill: parsedQr
        ? {
            amount: parsedQr.amountDecimal,
            note: parsedQr.note,
            sourceKind: parsedQr.sourceKind,
          }
        : null,
      limits,
    });
  } catch (err) {
    if (err instanceof EnsResolutionError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    console.error('[api/p2p/resolve] Unexpected error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to resolve recipient.', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
