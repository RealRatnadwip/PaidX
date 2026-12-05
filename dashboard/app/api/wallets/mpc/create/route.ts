import { NextRequest, NextResponse } from 'next/server';
import { defaultMpcEngine, defaultMpcSigner, type MpcCurve } from '@/lib/hedera/signing/mpcSigner';
import { createNativeHederaAccount } from '@/lib/hedera/nativeAccount';
import { verifyPasskeyAuthorizationOrThrow } from '@/lib/auth/passkey';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { requireAuthenticatedUser } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    // 1. Require authentic Supabase user session (never accept client-supplied userId)
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }
    const user = auth.user;

    const body = await req.json().catch(() => ({}));
    const {
      curve = 'secp256k1',
      passkeyAssertion,
    } = body;

    // 2. Server-side WebAuthn cryptographic verification (never trust client flags)
    const verifiedPasskey = await verifyPasskeyAuthorizationOrThrow(user.id, passkeyAssertion);

    // 3. Distributed MPC Key Generation (2-of-3 Shamir Threshold Scheme)
    const selectedCurve: MpcCurve = curve === 'ed25519' ? 'ed25519' : 'secp256k1';
    const initialKey = defaultMpcEngine.generateThresholdKey('0.0.pending', selectedCurve);

    // 4. Create Native Hedera Testnet Account
    const createdAccount = await createNativeHederaAccount({
      publicKeyHex: initialKey.publicKeyHex,
      curve: selectedCurve,
      initialBalanceHbar: 0.5,
    });

    // 5. Bind Account ID to Threshold Key
    const finalKey = {
      ...initialKey,
      accountId: createdAccount.accountId,
    };

    const supabase = createServerSupabaseClient();

    // 6. Persist Native MPC Wallet in Database
    await supabase
      .from('wallets')
      .update({ is_primary: false })
      .eq('user_id', user.id);

    const { data: walletRow, error: walletErr } = await supabase
      .from('wallets')
      .insert({
        user_id: user.id,
        address: createdAccount.accountId,
        evm_address: createdAccount.evmAddress,
        chain_id: 296,
        kind: 'hedera',
        network: 'hedera:testnet',
        public_key: finalKey.publicKeyHex,
        verified: true,
        is_primary: true,
        smart_account_upgraded: true,
        verification_metadata: {
          signer_type: 'native_mpc',
          smart_account_upgraded: true,
          mpc_enrolled: true,
          passkey_enrolled: true,
          curve: selectedCurve,
          threshold: '2-of-3',
          passkey_credential_id: verifiedPasskey.credentialId,
          recovery_share_fingerprint: finalKey.userRecoveryShare.fingerprint,
          created_at: new Date().toISOString(),
        },
      })
      .select()
      .maybeSingle();

    if (walletErr) {
      return NextResponse.json(
        { success: false, error: `Failed to persist native MPC wallet: ${walletErr.message}` },
        { status: 500 }
      );
    }

    // 7. Persist Encrypted MPC Key Shares in PostgreSQL (Share 1 & Share 2 encrypted; Share 3 never stored)
    const persistRes = await defaultMpcSigner.persistMpcKey(finalKey, {
      userId: user.id,
      walletId: (walletRow as any)?.id || null,
    });

    if (!persistRes.persisted && persistRes.error) {
      return NextResponse.json(
        { success: false, error: `Failed to persist encrypted MPC shares: ${persistRes.error}` },
        { status: 500 }
      );
    }

    // 8. Return Native Wallet Credentials (Exposing Share 3 once to User for offline cold recovery)
    return NextResponse.json({
      success: true,
      walletId: (walletRow as any)?.id || null,
      accountId: createdAccount.accountId,
      evmAddress: createdAccount.evmAddress,
      publicKeyHex: finalKey.publicKeyHex,
      threshold: finalKey.threshold,
      totalShares: finalKey.totalShares,
      userRecoveryShare: finalKey.userRecoveryShare,
      status: 'active',
      signerType: 'native_mpc',
      network: 'hedera:testnet',
      chainId: 296,
      hashScanUrl: `https://hashscan.io/testnet/account/${createdAccount.accountId}`,
      notice: 'Native MPC Hedera Wallet created successfully with Passkey protection. No browser extension required.',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to create native MPC wallet';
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
