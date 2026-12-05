import { NextRequest, NextResponse } from 'next/server';
import {
  verifyPasskeyRegistration,
  verifyPasskeyAuthentication,
} from '@/lib/auth/passkey';
import { requireAuthenticatedUser } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser(req);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }
    const user = auth.user;

    const body = await req.json().catch(() => ({}));
    const {
      action,
      credentialId,
      clientDataJSON,
      attestationObject,
      publicKeySpkiB64,
      transports,
      authenticatorData,
      signature,
    } = body;

    if (!credentialId || !clientDataJSON) {
      return NextResponse.json(
        { success: false, error: 'Missing required Passkey parameters (credentialId, clientDataJSON)' },
        { status: 400 }
      );
    }

    if (action === 'register') {
      const result = await verifyPasskeyRegistration({
        userId: user.id,
        credentialId,
        clientDataJSON,
        attestationObject,
        publicKeySpkiB64,
        transports,
      });
      return NextResponse.json({ success: true, credential: result.credential });
    } else {
      if (!authenticatorData || !signature) {
        return NextResponse.json(
          { success: false, error: 'Missing authenticatorData or signature for WebAuthn assertion' },
          { status: 400 }
        );
      }
      const result = await verifyPasskeyAuthentication({
        userId: user.id,
        credentialId,
        clientDataJSON,
        authenticatorData,
        signature,
      });
      return NextResponse.json({ success: true, result });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Passkey verification failed';
    return NextResponse.json({ success: false, error: msg }, { status: 403 });
  }
}
