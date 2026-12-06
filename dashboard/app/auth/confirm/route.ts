import { type EmailOtpType } from '@supabase/supabase-js';
import { type NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getAuthRedirectBaseUrl } from '@/lib/base';

export const dynamic = 'force-dynamic';

function getSafeRelativePath(nextParam: string | null): string | null {
  if (!nextParam) return null;
  if (!nextParam.startsWith('/') || nextParam.startsWith('//') || nextParam.includes('\\')) {
    return null;
  }
  return nextParam;
}

/**
 * Server-side Token-Hash and PKCE confirmation redirect route.
 * Works seamlessly across devices (e.g. signup on laptop, email opened on phone).
 * Never emits localhost redirects for auth/recovery emails.
 */
export async function GET(request: NextRequest) {
  const baseUrl = getAuthRedirectBaseUrl();
  const { searchParams } = new URL(request.url);
  const token_hash = searchParams.get('token_hash');
  const rawType = searchParams.get('type');
  const code = searchParams.get('code');
  const safeNext = getSafeRelativePath(searchParams.get('next'));

  // 1. Handle PKCE authorization code handoff without consuming it on the server
  if (code) {
    if (rawType === 'recovery' || safeNext === '/auth/reset-password') {
      return NextResponse.redirect(
        `${baseUrl}/auth/reset-password?code=${encodeURIComponent(code)}`
      );
    }

    const callbackUrl = new URL(`${baseUrl}/auth/callback`);
    callbackUrl.searchParams.set('code', code);
    if (safeNext) {
      callbackUrl.searchParams.set('next', safeNext);
    }
    return NextResponse.redirect(callbackUrl.toString());
  }

  // 2. Handle password recovery token_hash in browser client so session cookies/storage persist
  if (rawType === 'recovery') {
    if (!token_hash) {
      return NextResponse.redirect(`${baseUrl}/auth/confirmed?status=error`);
    }
    return NextResponse.redirect(
      `${baseUrl}/auth/reset-password?token_hash=${encodeURIComponent(token_hash)}&type=recovery`
    );
  }

  // 3. Handle standard email/signup OTP verification on the server
  const type = (rawType || 'email') as EmailOtpType;
  if (token_hash && type) {
    try {
      const supabase = createServerSupabaseClient();
      const { error } = await supabase.auth.verifyOtp({
        type,
        token_hash,
      });

      if (!error) {
        return NextResponse.redirect(`${baseUrl}${safeNext || '/auth/confirmed'}`);
      }
      console.warn('[Auth Confirm] verifyOtp error:', error.message);
    } catch (err) {
      console.error('[Auth Confirm] Unexpected error during verification:', err);
    }
  }

  return NextResponse.redirect(`${baseUrl}/auth/confirmed?status=error`);
}

