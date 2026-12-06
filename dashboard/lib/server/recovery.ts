import 'server-only';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export type RecoveryOperatorRole = 'admin';

export interface RecoveryOperator {
  userId: string;
  email: string;
  role: RecoveryOperatorRole;
}

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

/**
 * Returns a server-only Supabase admin client isolated to `RECOVERY_SUPABASE_*`
 * when configured, falling back to the main server Supabase client.
 */
export function getRecoveryAdminClient() {
  const recoveryUrl = process.env.RECOVERY_SUPABASE_URL?.trim();
  const recoveryKey = process.env.RECOVERY_SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (recoveryUrl && recoveryKey) {
    return createClient(recoveryUrl, recoveryKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  return createServerSupabaseClient();
}

/**
 * Verifies that the caller presents a valid Supabase Auth Bearer JWT whose
 * `public.profiles.role` is `'admin'`. Regular users always return `null`.
 */
export async function verifyRecoveryOperator(
  request: Request
): Promise<RecoveryOperator | null> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  const supabase = getRecoveryAdminClient();
  const { data: userData, error } = await supabase.auth.getUser(token);
  if (error || !userData?.user?.id || !userData?.user?.email) {
    return null;
  }

  const email = userData.user.email.trim().toLowerCase();
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (profile?.role !== 'admin') {
    return null;
  }

  return {
    userId: userData.user.id,
    email,
    role: 'admin',
  };
}

export function generateReferenceCode(): string {
  const code = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `PX-REC-${code}`;
}

export function generateStatusToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function maskEmail(email: string | null | undefined): string {
  if (!email || !email.includes('@')) return '***';
  const [local, domain] = email.split('@');
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone || phone.length < 4) return '***';
  return `${phone.slice(0, 3)}******${phone.slice(-3)}`;
}

export function checkRecoveryRateLimit(key: string): boolean {
  const maxRequests = Number(process.env.RECOVERY_RATE_LIMIT_MAX || 5);
  const windowMin = Number(process.env.RECOVERY_RATE_LIMIT_WINDOW_MIN || 15);
  const windowMs = windowMin * 60 * 1000;
  const now = Date.now();

  const existing = rateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }

  if (existing.count >= maxRequests) {
    return false;
  }

  existing.count += 1;
  return true;
}
