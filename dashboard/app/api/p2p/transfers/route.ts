import { NextRequest, NextResponse } from 'next/server';
import { getExplorerTxUrl } from '@/lib/base';
import { getUserP2pLimitStatus } from '@/lib/p2p/limits';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import {
  handleTransferSettlement,
  type P2pTransferRow,
} from '@/lib/server/p2pExecutor';
import { redactTransferForViewer, sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const { searchParams } = req.nextUrl;
    const rawLimit = Number(searchParams.get('limit') || '50');
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 50;
    const statusFilter = searchParams.get('status')?.trim() || null;
    const direction = searchParams.get('direction')?.trim() || 'all';

    const supabase = createServerSupabaseClient();

    // Two separate .eq() queries instead of .or() so both Supabase and Neon work identically
    const sentPromise =
      direction === 'received'
        ? Promise.resolve({ data: [] as P2pTransferRow[], error: null })
        : supabase
            .from('p2p_transfers')
            .select('*')
            .eq('sender_user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(limit);

    const receivedPromise =
      direction === 'sent'
        ? Promise.resolve({ data: [] as P2pTransferRow[], error: null })
        : supabase
            .from('p2p_transfers')
            .select('*')
            .eq('recipient_user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(limit);

    const [sentRes, receivedRes, limits] = await Promise.all([
      sentPromise,
      receivedPromise,
      getUserP2pLimitStatus(supabase, user.id),
    ]);

    if (sentRes.error || receivedRes.error) {
      return NextResponse.json(
        { error: 'Failed to load transfers.' },
        { status: 500 }
      );
    }

    const mergedMap = new Map<string, P2pTransferRow>();
    for (const row of sentRes.data ?? []) {
      mergedMap.set(row.id, row);
    }
    for (const row of receivedRes.data ?? []) {
      if (!mergedMap.has(row.id)) {
        mergedMap.set(row.id, redactTransferForViewer(row, user.id));
      }
    }

    let transfers = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    if (statusFilter && statusFilter !== 'all') {
      transfers = transfers.filter((t) => t.status === statusFilter);
    }

    transfers = transfers.slice(0, limit);

    return NextResponse.json({
      transfers,
      limits,
    });
  } catch (err) {
    console.error('[api/p2p/transfers GET] Unexpected error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to load P2P transfers.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const body = await req.json().catch(() => ({}));
    const transferId = typeof body?.transferId === 'string' ? body.transferId.trim() : '';
    const txHash = typeof body?.txHash === 'string' ? body.txHash.trim() : '';
    const signature = typeof body?.signature === 'string' ? body.signature.trim() : '';
    const rawSubmitIdemp =
      req.headers.get('idempotency-key') ||
      req.headers.get('x-idempotency-key') ||
      body?.idempotencyKey;
    const submitIdempotencyKey =
      typeof rawSubmitIdemp === 'string' ? rawSubmitIdemp.trim() : undefined;

    if (!transferId && !submitIdempotencyKey) {
      return NextResponse.json(
        { error: 'transferId is required.', code: 'MISSING_TRANSFER_ID' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const { outcome, transfer } = await handleTransferSettlement({
      supabase,
      userId: user.id,
      transferId,
      txHash,
      signature,
      signedMessage: body?.signedMessage,
      submitIdempotencyKey,
    });

    if (!outcome.ok && outcome.status !== 'uncertain') {
      return NextResponse.json(
        {
          error: outcome.error,
          code: outcome.code,
          status: outcome.status,
          transfer,
        },
        { status: outcome.httpStatus }
      );
    }

    return NextResponse.json(
      {
        success: outcome.ok,
        status: outcome.status,
        txHash: outcome.txHash ?? null,
        explorerUrl: outcome.txHash ? getExplorerTxUrl(outcome.txHash) : null,
        blockNumber: outcome.ok ? (outcome.blockNumber ?? null) : null,
        code: outcome.ok ? undefined : outcome.code,
        error: outcome.ok ? undefined : outcome.error,
        isIdempotentReplay: outcome.ok ? Boolean(outcome.isIdempotentReplay) : false,
        transfer,
      },
      { status: outcome.httpStatus }
    );
  } catch (err) {
    console.error('[api/p2p/transfers POST] Unexpected error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to settle P2P transfer.', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
