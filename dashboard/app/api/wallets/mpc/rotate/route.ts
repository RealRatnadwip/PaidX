import { NextRequest, NextResponse } from 'next/server';
import { defaultMpcEngine, defaultMpcSigner } from '@/lib/hedera/signing/mpcSigner';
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
    const { accountId, passkeyAssertion } = body;

    if (!accountId || typeof accountId !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Missing accountId for share rotation.' },
        { status: 400 }
      );
    }

    const cleanId = accountId.trim();

    // 2. Verify wallet ownership
    const supabase = createServerSupabaseClient();
    const { data: wallet } = await supabase
      .from('wallets')
      .select('id, user_id, address, verification_metadata')
      .eq('address', cleanId.toLowerCase())
      .maybeSingle();

    // Check case-exact if lowercased lookup didn't match (Hedera IDs are numeric, so same, but safe)
    const ownedWallet =
      wallet ||
      (
        await supabase
          .from('wallets')
          .select('id, user_id, address, verification_metadata')
          .eq('address', cleanId)
          .maybeSingle()
      ).data;

    if (ownedWallet && (ownedWallet as any).user_id !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Wallet does not belong to authenticated user.' },
        { status: 403 }
      );
    }

    // 3. Server-side WebAuthn verification
    await verifyPasskeyAuthorizationOrThrow(user.id, passkeyAssertion);

    // 4. Hydrate active MPC key from PostgreSQL (or warm cache)
    const key = await defaultMpcSigner.getKeyAsync(cleanId);
    if (!key) {
      return NextResponse.json(
        { success: false, error: `No active MPC key configuration found for account "${cleanId}".` },
        { status: 404 }
      );
    }

    // 5. Proactive Secret Sharing (PSS): Update shares with zero-constant polynomial
    const rotatedKey = defaultMpcEngine.rotateThresholdShares(key);
    const persistRes = await defaultMpcSigner.persistMpcKey(rotatedKey, {
      userId: user.id,
      walletId: (ownedWallet as any)?.id || null,
    });

    if (!persistRes.persisted && persistRes.error) {
      return NextResponse.json(
        { success: false, error: `Failed to persist rotated MPC shares: ${persistRes.error}` },
        { status: 500 }
      );
    }

    const existingMeta = ((ownedWallet as any)?.verification_metadata || {}) as Record<string, any>;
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
          last_rotated_at: new Date().toISOString(),
        },
      })
      .eq('address', cleanId);

    return NextResponse.json({
      success: true,
      accountId: cleanId,
      publicKeyHex: rotatedKey.publicKeyHex,
      keyRotationCount: rotatedKey.keyRotationCount,
      newUserRecoveryShare: rotatedKey.userRecoveryShare,
      message: 'Proactive share rotation completed successfully. Old key shares are rendered obsolete.',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Share rotation failed';
    const isSecurityViolation =
      msg.includes('Security Invariant') ||
      msg.includes('Passkey Security Exception') ||
      msg.includes('Passkey Error');
    return NextResponse.json(
      { success: false, error: msg },
      { status: isSecurityViolation ? 403 : 500 }
    );
  }
}
