import { NextRequest, NextResponse } from 'next/server';
import { getExplorerTxUrl } from '@/lib/base';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import {
  cancelPreparedP2pTransfer,
  reconcileSingleP2pTransfer,
} from '@/lib/server/p2pExecutor';
import { redactTransferForViewer, sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const { id } = await context.params;
    const sync = req.nextUrl.searchParams.get('sync') === '1';

    const supabase = createServerSupabaseClient();
    const { data: transfer, error } = await supabase
      .from('p2p_transfers')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !transfer) {
      return NextResponse.json(
        { error: 'Transfer not found.', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    if (
      transfer.sender_user_id !== user.id &&
      transfer.recipient_user_id !== user.id
    ) {
      return NextResponse.json(
        { error: 'Forbidden', code: 'FORBIDDEN' },
        { status: 403 }
      );
    }

    const latest =
      sync &&
      (transfer.status === 'submitted' ||
        transfer.status === 'uncertain' ||
        transfer.status === 'awaiting_signature' ||
        transfer.status === 'reserved')
        ? await reconcileSingleP2pTransfer(supabase, transfer)
        : transfer;

    const redacted = redactTransferForViewer(latest, user.id);

    return NextResponse.json({
      transfer: redacted,
      explorerUrl: redacted.tx_hash ? getExplorerTxUrl(redacted.tx_hash) : null,
    });
  } catch (err) {
    console.error('[api/p2p/transfers/[id] GET] Error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to load transfer details.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const { id } = await context.params;
    const supabase = createServerSupabaseClient();
    const res = await cancelPreparedP2pTransfer(supabase, {
      transferId: id,
      userId: user.id,
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: res.error, code: res.code, transfer: res.transfer },
        { status: res.httpStatus }
      );
    }

    return NextResponse.json({
      cancelled: true,
      transfer: res.transfer ? redactTransferForViewer(res.transfer, user.id) : null,
    });
  } catch (err) {
    console.error('[api/p2p/transfers/[id] DELETE] Error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to cancel prepared transfer.' },
      { status: 500 }
    );
  }
}
