import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function verifyInternalMcpSecret(req: NextRequest): boolean {
  const expected =
    process.env.MCP_SESSION_SECRET ||
    process.env.INTERNAL_MCP_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    '';

  if (!expected) {
    return false;
  }

  const provided = req.headers.get('x-paidx-mcp-secret') || '';
  const bufA = Buffer.from(provided);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * POST /api/mcp/oauth
 * Persistent PostgreSQL backing store for Remote MCP Server OAuth 2.1 state:
 *   - Client registrations (RFC 7591)
 *   - Single-use authorization codes (atomic consumption)
 *   - Token revocations (RFC 7009)
 */
export async function POST(req: NextRequest) {
  if (!verifyInternalMcpSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized internal MCP request' }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const { action } = body;
    const supabase = createServerSupabaseClient();

    if (action === 'register_client') {
      const { client } = body;
      if (!client?.client_id) {
        return NextResponse.json({ error: 'Missing client.client_id' }, { status: 400 });
      }
      const { error } = await supabase.from('oauth_clients').insert({
        client_id: client.client_id,
        client_name: client.client_name || 'Claude',
        redirect_uris: Array.isArray(client.redirect_uris) ? client.redirect_uris : [],
        grant_types: Array.isArray(client.grant_types) ? client.grant_types : ['authorization_code', 'refresh_token'],
        response_types: Array.isArray(client.response_types) ? client.response_types : ['code'],
        token_endpoint_auth_method: client.token_endpoint_auth_method || 'none',
        client_id_issued_at: Number(client.client_id_issued_at || Math.floor(Date.now() / 1000)),
      });
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'store_auth_code') {
      const { codeId, clientId, redirectUri, codeChallenge, codeChallengeMethod, scope, expiresAt } = body;
      if (!codeId || !clientId || !codeChallenge || !expiresAt) {
        return NextResponse.json({ error: 'Missing authorization code fields' }, { status: 400 });
      }
      const { error } = await supabase.from('oauth_authorization_codes').insert({
        code_id: codeId,
        client_id: clientId,
        redirect_uri: redirectUri || '',
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod || 'S256',
        scope: scope || 'mcp:tools',
        expires_at: new Date(expiresAt).toISOString(),
        consumed_at: null,
      });
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'consume_auth_code') {
      const { codeId } = body;
      if (!codeId) {
        return NextResponse.json({ error: 'Missing codeId' }, { status: 400 });
      }

      const { data: existing } = await supabase
        .from('oauth_authorization_codes')
        .select('*')
        .eq('code_id', codeId)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json({ consumed: false, reason: 'Authorization code not found' });
      }

      const row = existing as any;
      if (row.consumed_at) {
        return NextResponse.json({ consumed: false, reason: 'Authorization code has already been redeemed' });
      }
      if (new Date(row.expires_at).getTime() < Date.now()) {
        return NextResponse.json({ consumed: false, reason: 'Authorization code has expired' });
      }

      const { data: updated, error } = await supabase
        .from('oauth_authorization_codes')
        .update({ consumed_at: new Date().toISOString() })
        .eq('code_id', codeId)
        .is('consumed_at', null)
        .select()
        .maybeSingle();

      if (error || !updated) {
        return NextResponse.json({ consumed: false, reason: 'Authorization code already redeemed' });
      }

      return NextResponse.json({ consumed: true });
    }

    if (action === 'revoke_token') {
      const { tokenId, tokenType, expiresAt } = body;
      if (!tokenId || !tokenType) {
        return NextResponse.json({ error: 'Missing tokenId or tokenType' }, { status: 400 });
      }

      const { data: existing } = await supabase
        .from('oauth_revoked_tokens')
        .select('token_id')
        .eq('token_id', tokenId)
        .maybeSingle();

      if (!existing) {
        await supabase.from('oauth_revoked_tokens').insert({
          token_id: tokenId,
          token_type: tokenType,
          expires_at: new Date(expiresAt || Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        });
      }

      return NextResponse.json({ success: true });
    }

    if (action === 'is_token_revoked') {
      const { tokenId } = body;
      if (!tokenId) {
        return NextResponse.json({ revoked: false });
      }
      const { data: row } = await supabase
        .from('oauth_revoked_tokens')
        .select('token_id')
        .eq('token_id', tokenId)
        .maybeSingle();

      return NextResponse.json({ revoked: Boolean(row) });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Server error';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
