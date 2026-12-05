import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/server/auth';
import { reconcileSingleP2pTransfer } from '@/lib/server/p2pExecutor';
import { sanitizeP2pError } from '@/lib/server/p2pSecurity';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function timingSafeBearerMatch(incomingBearer: string, secret: string): boolean {
  if (!incomingBearer || !secret) return false;
  const a = Buffer.from(incomingBearer, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function runReconcile(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim() || '';
    const authHeader = req.headers.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    const isCronAuthorized = timingSafeBearerMatch(bearer, cronSecret);
    const user = isCronAuthorized ? null : await getAuthenticatedUser(req);

    if (!isCronAuthorized && !user) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid session or CRON_SECRET required.' },
        { status: 401 }
      );
    }

    const supabase = createServerSupabaseClient();
    let query = supabase
      .from('p2p_transfers')
      .select('*')
      .in('status', ['submitted', 'uncertain', 'awaiting_signature', 'reserved'])
      .order('created_at', { ascending: true })
      .limit(25);

    if (user) {
      query = query.eq('sender_user_id', user.id);
    }

    const { data: candidates, error } = await query;
    if (error) {
      return NextResponse.json(
        { error: sanitizeP2pError(error, 'Failed to query pending P2P transfers.') },
        { status: 500 }
      );
    }

    const updated = [];
    for (const row of candidates ?? []) {
      const res = await reconcileSingleP2pTransfer(supabase, row);
      updated.push({
        id: res.id,
        previousStatus: row.status,
        status: res.status,
        txHash: res.tx_hash,
      });
    }

    return NextResponse.json({
      reconciledCount: updated.length,
      transfers: updated,
    });
  } catch (err) {
    console.error('[api/p2p/reconcile] Error:', sanitizeP2pError(err));
    return NextResponse.json(
      { error: 'Failed to reconcile P2P transfers.' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return runReconcile(req);
}

export async function POST(req: NextRequest) {
  return runReconcile(req);
}
