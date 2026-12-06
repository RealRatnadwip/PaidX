import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { resolveRecipient } from '@/lib/ens/resolve';
import { EnsResolutionError } from '@/lib/ens/types';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import { getSessionAccountAddress } from '@/lib/server/sessionAccount';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const supabase = createServerSupabaseClient();
    const [profileRes, walletsRes] = await Promise.all([
      supabase
        .from('profiles')
        .select('ens_name, ens_verified_at')
        .eq('id', user.id)
        .maybeSingle(),
      supabase
        .from('wallets')
        .select('address, is_primary, chain_id')
        .eq('user_id', user.id),
    ]);

    return NextResponse.json({
      ensName: profileRes.data?.ens_name ?? null,
      ensVerifiedAt: profileRes.data?.ens_verified_at ?? null,
      wallets: walletsRes.data ?? [],
    });
  } catch (err) {
    console.error('[api/p2p/ens/link GET] Error:', err);
    return NextResponse.json({ error: 'Failed to load ENS profile.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const body = await req.json().catch(() => ({}));
    const rawEns = typeof body?.ensName === 'string' ? body.ensName.trim() : '';
    const walletAddressRaw =
      typeof body?.walletAddress === 'string' ? body.walletAddress.trim() : '';

    if (!rawEns || !rawEns.includes('.')) {
      return NextResponse.json(
        { error: 'Please enter a valid ENS domain (e.g. alice.eth).', code: 'INVALID_RECIPIENT' },
        { status: 400 }
      );
    }

    if (!walletAddressRaw || !isAddress(walletAddressRaw, { strict: false })) {
      return NextResponse.json(
        { error: 'Valid linked wallet address is required.', code: 'INVALID_WALLET' },
        { status: 400 }
      );
    }

    const walletLower = walletAddressRaw.toLowerCase();
    const supabase = createServerSupabaseClient();

    const { data: ownedWallet } = await supabase
      .from('wallets')
      .select('id, address')
      .eq('user_id', user.id)
      .eq('address', walletLower)
      .limit(1)
      .maybeSingle();

    if (!ownedWallet) {
      return NextResponse.json(
        {
          error: 'This wallet address is not linked to your PaidX account.',
          code: 'WALLET_NOT_LINKED',
        },
        { status: 403 }
      );
    }

    const relayerAddress = getSessionAccountAddress();
    const resolved = await resolveRecipient(rawEns, {
      bypassCache: true,
      senderAddress: walletLower,
      rejectSelfTransfer: false,
      extraBlockedAddresses: relayerAddress ? [relayerAddress] : [],
    });

    if (resolved.address.toLowerCase() !== walletLower) {
      return NextResponse.json(
        {
          error: `ENS domain "${resolved.ensNormalized}" currently resolves to ${resolved.address}, which does not match your wallet ${walletAddressRaw}.`,
          code: 'ENS_OWNERSHIP_MISMATCH',
          resolvedAddress: resolved.address,
        },
        { status: 409 }
      );
    }

    const verifiedAt = new Date().toISOString();
    const { error: updateErr } = await supabase
      .from('profiles')
      .update({
        ens_name: resolved.ensNormalized,
        ens_verified_at: verifiedAt,
      })
      .eq('id', user.id);

    if (updateErr) {
      if (updateErr.code === '23505') {
        return NextResponse.json(
          { error: 'That ENS name is already linked to another PaidX profile.', code: 'ENS_ALREADY_CLAIMED' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: updateErr.message || 'Failed to save ENS link.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      linked: true,
      ensName: resolved.ensNormalized,
      ensVerifiedAt: verifiedAt,
      recipient: resolved,
    });
  } catch (err) {
    if (err instanceof EnsResolutionError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error('[api/p2p/ens/link POST] Error:', err);
    return NextResponse.json({ error: 'Failed to link ENS domain.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const supabase = createServerSupabaseClient();
    const { error } = await supabase
      .from('profiles')
      .update({
        ens_name: null,
        ens_verified_at: null,
      })
      .eq('id', user.id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ unlinked: true });
  } catch (err) {
    console.error('[api/p2p/ens/link DELETE] Error:', err);
    return NextResponse.json({ error: 'Failed to unlink ENS domain.' }, { status: 500 });
  }
}
