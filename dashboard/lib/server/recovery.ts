import 'server-only';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export type RecoveryOperatorRole = 'super_admin' | 'supervisor';

export interface RecoveryOperator {
  userId: string | null;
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

export function getSuperAdminEmail(): string {
  return (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
}

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  const configured = getSuperAdminEmail();
  if (!configured || !email) return false;
  return email.trim().toLowerCase() === configured;
}

/**
 * Verifies that the caller is either the exclusive Super Admin (`SUPER_ADMIN_EMAIL`
 * or `x-super-admin-key` matching `SUPER_ADMIN_SECRET_KEY`) or an active supervisor
 * in `public.recovery_supervisors`. Regular users always return `null`.
 */
export async function verifyRecoveryOperator(
  request: Request
): Promise<RecoveryOperator | null> {
  const secretHeader = request.headers.get('x-super-admin-key')?.trim();
  const configuredSecret = process.env.SUPER_ADMIN_SECRET_KEY?.trim();
  if (configuredSecret && secretHeader && secretHeader === configuredSecret) {
    return {
      userId: null,
      email: getSuperAdminEmail() || 'superadmin@paidx.cc',
      role: 'super_admin',
    };
  }

  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  const supabase = getRecoveryAdminClient();
  const { data: userData, error } = await supabase.auth.getUser(token);
  if (error || !userData?.user?.email) {
    return null;
  }

  const email = userData.user.email.trim().toLowerCase();
  if (isSuperAdminEmail(email)) {
    return {
      userId: userData.user.id,
      email,
      role: 'super_admin',
    };
  }

  const { data: supervisor } = await supabase
    .from('recovery_supervisors')
    .select('id, is_active')
    .eq('email', email)
    .eq('is_active', true)
    .maybeSingle();

  if (supervisor) {
    return {
      userId: userData.user.id,
      email,
      role: 'supervisor',
    };
  }

  return null;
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
