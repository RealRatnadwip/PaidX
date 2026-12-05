import { NextRequest, NextResponse } from 'next/server';
import { defaultMpcEngine, defaultMpcSigner, type MpcShare } from '@/lib/hedera/signing/mpcSigner';
import { verifyPasskeyAuthorizationOrThrow } from '@/lib/auth/passkey';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { requireAuthenticatedUser } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    // 1. Require authenticated user session
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }
    const user = auth.user;

    const body = await req.json().catch(() => ({}));
    const {
      accountId,
      userRecoveryShare,
      passkeyAssertion,
    } = body;

    if (!accountId || !userRecoveryShare) {
      return NextResponse.json(
        { success: false, error: 'Missing accountId or userRecoveryShare for wallet recovery.' },
        { status: 400 }
      );
    }

    const cleanId = String(accountId).trim();

    // 2. Verify wallet ownership
    const supabase = createServerSupabaseClient();
    const { data: wallet } = await supabase
      .from('wallets')
      .select('id, user_id, address, verification_metadata')
      .eq('address', cleanId)
      .maybeSingle();

    if (wallet && (wallet as any).user_id !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Wallet does not belong to authenticated user.' },
        { status: 403 }
      );
    }

    // 3. Server-side WebAuthn verification (Email or OAuth alone must NEVER authorize recovery)
    await verifyPasskeyAuthorizationOrThrow(user.id, passkeyAssertion);

    // 4. Validate User Recovery Share (Must be Share 3)
    const recoveryShare = userRecoveryShare as MpcShare;
    if (recoveryShare.index !== 3 || !recoveryShare.value) {
      return NextResponse.json(
        { success: false, error: 'Invalid recovery share: Expected Share 3 (User Recovery Share).' },
        { status: 400 }
      );
    }

    // 5. Hydrate registered threshold key from PostgreSQL
    const existingKey = await defaultMpcSigner.getKeyAsync(cleanId);
    if (!existingKey) {
      return NextResponse.json(
        { success: false, error: `No active MPC key configuration found for account "${cleanId}".` },
        { status: 404 }
      );
    }

    // 6. Verify Share 3 + Server Share 2 reconstruct the exact registered MPC public key
    defaultMpcEngine.recoverKeyWithUserShare(existingKey, recoveryShare);

    // 7. Proactive Secret Sharing (PSS): Rotate shares immediately upon recovery and persist
    const rotatedKey = defaultMpcEngine.rotateThresholdShares(existingKey);
    const persistRes = await defaultMpcSigner.persistMpcKey(rotatedKey, {
      userId: user.id,
      walletId: (wallet as any)?.id || null,
    });

    if (!persistRes.persisted && persistRes.error) {
      return NextResponse.json(
        { success: false, error: `Failed to persist recovered MPC shares: ${persistRes.error}` },
        { status: 500 }
      );
    }

    // 8. Update wallet metadata
    const existingMeta = ((wallet as any)?.verification_metadata || {}) as Record<string, any>;
    await supabase
      .from('wallets')
      .update({
        verification_metadata: {
          ...existingMeta,
          signer_type: existingMeta.signer_type || 'native_mpc',
          smart_account_upgraded: true,
          mpc_enrolled: true,
          passkey_enrolled: true,
          key_rotation_count: rotatedKey.keyRotationCount,
          recovery_share_fingerprint: rotatedKey.userRecoveryShare.fingerprint,
          last_recovered_at: new Date().toISOString(),
        },
      })
      .eq('address', cleanId);

    return NextResponse.json({
      success: true,
      accountId: cleanId,
      status: 'active',
      publicKeyHex: rotatedKey.publicKeyHex,
      keyRotationCount: rotatedKey.keyRotationCount,
      newUserRecoveryShare: rotatedKey.userRecoveryShare,
      message: 'Wallet recovered and rotated successfully. Previous session shares have been invalidated.',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Wallet recovery failed';
    const isSecurityViolation =
      msg.includes('Security Invariant') ||
      msg.includes('Passkey Security Exception') ||
      msg.includes('Passkey Error') ||
      msg.includes('MPC Security Exception');
    return NextResponse.json(
      { success: false, error: msg },
      { status: isSecurityViolation ? 403 : 500 }
    );
  }
}
