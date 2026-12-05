import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedUser } from '@/lib/server/auth';
import { defaultMpcEngine, defaultMpcSigner, type MpcShare } from '@/lib/hedera/signing/mpcSigner';
import { verifyPasskeyAuthorizationOrThrow } from '@/lib/auth/passkey';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/mpc/recover
 * Verifies key recovery and proactive share rotation using User Recovery Share (Share 3)
 * and server-verified WebAuthn authorization.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }
    const user = auth.user;

    const body = await req.json().catch(() => ({}));
    const { action, accountId, userRecoveryShare, passkeyAssertion } = body;

    if (!accountId || typeof accountId !== 'string') {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 });
    }

    const cleanId = accountId.trim();

    // 1. Verify wallet ownership
    const supabase = createServerSupabaseClient();
    const { data: wallet } = await supabase
      .from('wallets')
      .select('id, user_id, address')
      .eq('address', cleanId)
      .maybeSingle();

    if (wallet && (wallet as any).user_id !== user.id) {
      return NextResponse.json(
        { error: 'Forbidden: Wallet does not belong to authenticated user.' },
        { status: 403 }
      );
    }

    // 2. Require server-verified WebAuthn assertion for recovery & rotation
    await verifyPasskeyAuthorizationOrThrow(user.id, passkeyAssertion);

    const existingKey = await defaultMpcSigner.getKeyAsync(cleanId);
    if (!existingKey) {
      return NextResponse.json({ error: `No active MPC key found for account "${cleanId}"` }, { status: 404 });
    }

    if (!userRecoveryShare || typeof userRecoveryShare !== 'object') {
      return NextResponse.json({ error: 'userRecoveryShare is required' }, { status: 400 });
    }

    // 3. Action: Test Recovery
    if (action === 'test_recovery' || !action) {
      defaultMpcEngine.recoverKeyWithUserShare(
        existingKey,
        userRecoveryShare as MpcShare
      );

      return NextResponse.json({
        success: true,
        accountId: cleanId,
        recovered: true,
        publicKeyHex: existingKey.publicKeyHex,
        notice: 'Key recovery verified successfully: Share 3 and Share 2 reconstruct the exact master public key.',
      });
    }

    // 4. Action: Proactive Share Rotation (requires verified Share 3 first)
    if (action === 'rotate') {
      defaultMpcEngine.recoverKeyWithUserShare(existingKey, userRecoveryShare as MpcShare);
      const rotatedKey = defaultMpcEngine.rotateThresholdShares(existingKey);
      await defaultMpcSigner.persistMpcKey(rotatedKey, {
        userId: user.id,
        walletId: (wallet as any)?.id || null,
      });

      return NextResponse.json({
        success: true,
        accountId: cleanId,
        rotated: true,
        keyRotationCount: rotatedKey.keyRotationCount,
        publicKeyHex: rotatedKey.publicKeyHex,
        newRecoveryShare: rotatedKey.userRecoveryShare,
        notice: 'Proactive key rotation completed. All 3 shares refreshed without modifying the on-chain public key.',
      });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Server error';
    const isSecurity =
      msg.includes('Security Invariant') ||
      msg.includes('Passkey Security Exception') ||
      msg.includes('MPC Security Exception');
    return NextResponse.json({ error: msg }, { status: isSecurity ? 403 : 500 });
  }
}
