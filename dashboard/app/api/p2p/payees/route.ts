import { NextRequest, NextResponse } from 'next/server';
import { CHAIN_ID } from '@/lib/base';
import { resolveRecipient } from '@/lib/ens/resolve';
import { EnsResolutionError } from '@/lib/ens/types';
import { getUserP2pLimitStatus } from '@/lib/p2p/limits';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import { sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { getSessionAccountAddress } from '@/lib/server/sessionAccount';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function sanitizeLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 48) : null;
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const supabase = createServerSupabaseClient();
    const [payeesRes, limits] = await Promise.all([
      supabase
        .from('p2p_payees')
        .select('*')
        .eq('user_id', user.id)
        .order('last_sent_at', { ascending: false })
        .limit(30),
      getUserP2pLimitStatus(supabase, user.id),
    ]);

    if (payeesRes.error) {
      return NextResponse.json(
        { error: sanitizeP2pError(payeesRes.error, 'Failed to load payees.') },
        { status: 500 }
      );
    }

    return NextResponse.json({
      payees: payeesRes.data ?? [],
      limits,
    });
  } catch (err) {
    console.error('[api/p2p/payees GET] Error:', err);
    return NextResponse.json({ error: 'Failed to load payees.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const body = await req.json().catch(() => ({}));
    const rawInput = typeof body?.input === 'string' ? body.input.trim() : '';
    const label = sanitizeLabel(body?.label);

    if (!rawInput) {
      return NextResponse.json(
        { error: 'Payee ENS name or 0x address is required.', code: 'INVALID_RECIPIENT' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const { data: primaryWallet } = await supabase
      .from('wallets')
      .select('address')
      .eq('user_id', user.id)
      .eq('chain_id', CHAIN_ID)
      .eq('is_primary', true)
      .limit(1)
      .maybeSingle();

    const relayerAddress = getSessionAccountAddress();
    const resolved = await resolveRecipient(rawInput, {
      senderAddress: primaryWallet?.address ?? null,
      rejectSelfTransfer: true,
      extraBlockedAddresses: relayerAddress ? [relayerAddress] : [],
    });

    const { data: saved, error } = await supabase
      .from('p2p_payees')
      .upsert(
        {
          user_id: user.id,
          address: resolved.address.toLowerCase(),
          ens_name: resolved.ensNormalized,
          label,
          avatar_url: resolved.avatarUrl,
        },
        { onConflict: 'user_id, address' }
      )
      .select('*')
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message || 'Failed to save payee.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ payee: saved, recipient: resolved }, { status: 201 });
  } catch (err) {
    if (err instanceof EnsResolutionError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error('[api/p2p/payees POST] Error:', err);
    return NextResponse.json({ error: 'Failed to save payee.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const id = req.nextUrl.searchParams.get('id')?.trim();
    if (!id) {
      return NextResponse.json({ error: 'Payee id is required.' }, { status: 400 });
    }

    const supabase = createServerSupabaseClient();
    const { error } = await supabase
      .from('p2p_payees')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ deleted: true });
  } catch (err) {
    console.error('[api/p2p/payees DELETE] Error:', err);
    return NextResponse.json({ error: 'Failed to delete payee.' }, { status: 500 });
  }
}
