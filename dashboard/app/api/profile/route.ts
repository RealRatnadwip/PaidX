import { NextRequest, NextResponse } from 'next/server';
import { CHAIN_ID } from '@/lib/base';
import {
  buildSafeProfileResponse,
  validateProfilePatch,
} from '@/lib/onboarding/progress';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import { sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

async function loadSafeUserProfile(user: {
  id: string;
  email?: string;
  phone?: string;
  created_at?: string;
}) {
  const supabase = createServerSupabaseClient();

  const [profileRes, walletsRes, limitsRes, firstTransferRes] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, display_name, email, phone, role, currency_preference, ens_name, ens_verified_at, created_at')
      .eq('id', user.id)
      .maybeSingle(),
    supabase
      .from('wallets')
      .select('address, kind, smart_account_upgraded, is_primary, chain_id, created_at')
      .eq('user_id', user.id),
    supabase
      .from('p2p_limits')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle(),
    supabase
      .from('p2p_transfers')
      .select('created_at')
      .eq('sender_user_id', user.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);

  const profileRow = profileRes.data;
  const sepoliaWallets = (walletsRes.data ?? []).filter(
    (w: any) => Number(w.chain_id) === CHAIN_ID
  );
  const primaryWalletRow =
    sepoliaWallets.find((w: any) => Boolean(w.is_primary)) ?? null;

  return buildSafeProfileResponse({
    id: user.id,
    displayName: profileRow?.display_name ?? null,
    email: profileRow?.email ?? user.email ?? null,
    phone: profileRow?.phone ?? user.phone ?? null,
    role: profileRow?.role ?? 'user',
    currencyPreference: profileRow?.currency_preference ?? 'USDC',
    ensName: profileRow?.ens_name ?? null,
    ensVerifiedAt: profileRow?.ens_verified_at ?? null,
    accountCreatedAt: profileRow?.created_at ?? user.created_at ?? null,
    primaryWallet: primaryWalletRow
      ? {
          address: String(primaryWalletRow.address),
          kind: primaryWalletRow.kind ?? null,
          smartAccountUpgraded: Boolean(primaryWalletRow.smart_account_upgraded),
          createdAt: primaryWalletRow.created_at ?? null,
        }
      : null,
    hasP2pLimits: Boolean(limitsRes.data),
    firstTransferSentAt: firstTransferRes.data?.created_at ?? null,
  });
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;

    const safeProfile = await loadSafeUserProfile(auth.user);
    return NextResponse.json(safeProfile);
  } catch (err) {
    console.error('[api/profile GET] Error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to load profile.', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const body = await req.json().catch(() => null);
    const validation = validateProfilePatch(body);

    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.error, code: validation.code },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const { error: updateErr } = await supabase
      .from('profiles')
      .update(validation.updates)
      .eq('id', user.id);

    if (updateErr) {
      return NextResponse.json(
        { error: sanitizeP2pError(updateErr, 'Failed to update profile.'), code: 'UPDATE_FAILED' },
        { status: 500 }
      );
    }

    const updatedProfile = await loadSafeUserProfile(user);
    return NextResponse.json(updatedProfile);
  } catch (err) {
    console.error('[api/profile PATCH] Error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to update profile.', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
