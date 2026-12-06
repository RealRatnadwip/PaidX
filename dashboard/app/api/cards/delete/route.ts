import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

async function authenticateUser(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.replace('Bearer ', '').trim();
  const supabase = createServerSupabaseClient();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return null;
  return user;
}

/**
 * Permanently deletes an NFC card record after the owner has revoked it on-chain.
 * The on-chain revocation is terminal (CardRegistry) so a deleted card can never
 * be re-activated or re-registered under the same salted UID hash.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await authenticateUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { cardId } = await req.json().catch(() => ({}));

    if (!cardId || typeof cardId !== 'string') {
      return NextResponse.json({ error: 'Invalid or missing cardId' }, { status: 400 });
    }

    const supabase = createServerSupabaseClient();

    // Ownership check is explicit even though the server client bypasses RLS.
    const { data: existing, error: findError } = await supabase
      .from('cards')
      .select('id, user_id, uid_hash, status')
      .eq('id', cardId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (findError) {
      return NextResponse.json({ error: findError.message }, { status: 500 });
    }

    if (!existing) {
      return NextResponse.json({ error: 'Card not found or access denied' }, { status: 404 });
    }

    const { error: deleteError } = await supabase
      .from('cards')
      .delete()
      .eq('id', cardId)
      .eq('user_id', user.id);

    if (deleteError) {
      return NextResponse.json({ error: deleteError.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      deletedCardId: cardId,
      uidHash: existing.uid_hash,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error deleting card';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
