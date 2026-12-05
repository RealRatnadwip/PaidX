import { NextRequest, NextResponse } from 'next/server';
import {
  generatePasskeyRegistrationOptions,
  generatePasskeyAuthenticationOptions,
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
    const { action } = body;

    if (action === 'register') {
      const displayName = user.email || user.phone || user.id;
      const options = await generatePasskeyRegistrationOptions(user.id, displayName);
      return NextResponse.json({ success: true, options, userId: user.id });
    } else {
      const options = await generatePasskeyAuthenticationOptions(user.id);
      return NextResponse.json({ success: true, options, userId: user.id });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to generate passkey challenge';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
