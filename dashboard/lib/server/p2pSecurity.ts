import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../supabase/types';

export type P2pAuditAction =
  | 'p2p.create'
  | 'p2p.submit'
  | 'p2p.confirm'
  | 'p2p.fail'
  | 'p2p.expire'
  | 'p2p.uncertain';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  check(rateKey: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult>;
}

const memoryWindows = new Map<string, { windowStartMs: number; count: number }>();

/**
 * In-memory fixed-window fallback store used when DB RPC is unavailable in
 * unit tests or prior to migration deployment.
 */
export function createMemoryRateLimitStore(nowFn: () => number = Date.now): RateLimitStore {
  return {
    async check(
      rateKey: string,
      maxRequests: number,
      windowSeconds: number
    ): Promise<RateLimitResult> {
      const now = nowFn();
      const windowMs = Math.max(1, windowSeconds) * 1000;
      const existing = memoryWindows.get(rateKey);

      if (!existing || existing.windowStartMs + windowMs <= now) {
        memoryWindows.set(rateKey, { windowStartMs: now, count: 1 });
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - 1),
          retryAfterSeconds: 0,
        };
      }

      if (existing.count >= maxRequests) {
        const retrySecs = Math.max(
          1,
          Math.ceil((existing.windowStartMs + windowMs - now) / 1000)
        );
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: retrySecs,
        };
      }

      existing.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - existing.count),
        retryAfterSeconds: 0,
      };
    },
  };
}

export function clearMemoryRateLimits(): void {
  memoryWindows.clear();
}

/**
 * Enforces a per-user fixed-window rate limit backed by `check_p2p_rate_limit`
 * in Postgres (Supabase/Neon), with automatic in-memory fallback if an older DB
 * does not yet have the RPC deployed.
 */
export async function checkUserRateLimit(params: {
  supabase?: SupabaseClient<Database> | null;
  userId: string;
  endpoint: 'resolve' | 'prepare' | 'transfers';
  maxRequests: number;
  windowSeconds: number;
  store?: RateLimitStore;
}): Promise<RateLimitResult> {
  const rateKey = `p2p:${params.endpoint}:${params.userId}`;

  if (params.store) {
    return params.store.check(rateKey, params.maxRequests, params.windowSeconds);
  }

  if (params.supabase) {
    // Positional order MUST match check_p2p_rate_limit(p_rate_key, p_max_requests, p_window_seconds)
    const { data, error } = await (params.supabase as any).rpc('check_p2p_rate_limit', {
      p_rate_key: rateKey,
      p_max_requests: params.maxRequests,
      p_window_seconds: params.windowSeconds,
    });

    if (!error && data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      return {
        allowed: Boolean(obj.allowed),
        remaining: Number(obj.remaining ?? 0),
        retryAfterSeconds: Number(obj.retry_after_seconds ?? 0),
      };
    }

    const msg = error?.message || '';
    const code = (error as { code?: string } | null)?.code || '';
    const isMissingFn =
      code === '42883' ||
      code === 'PGRST202' ||
      msg.includes('could not find function') ||
      msg.includes('does not exist');

    if (!isMissingFn) {
      console.warn('[p2p/rateLimit] Falling back to local limiter:', sanitizeP2pError(error, 'RPC unavailable'));
    }
  }

  return createMemoryRateLimitStore().check(rateKey, params.maxRequests, params.windowSeconds);
}

/**
 * Writes structured P2P audit events into `public.audit_log`. Never logs
 * secrets or private keys.
 */
export async function writeP2pAuditLog(
  supabase: Pick<SupabaseClient<Database>, 'from'>,
  params: {
    actorId: string | null;
    action: P2pAuditAction;
    entityId?: string | null;
    meta?: Record<string, Json | undefined>;
  }
): Promise<void> {
  try {
    const cleanMeta: Record<string, Json> = {};
    if (params.meta) {
      for (const [k, v] of Object.entries(params.meta)) {
        if (v !== undefined) {
          cleanMeta[k] = typeof v === 'string' ? sanitizeP2pError(v, '') : v;
        }
      }
    }

    const { error } = await supabase.from('audit_log').insert({
      actor_id: params.actorId,
      action: params.action,
      entity: 'p2p_transfer',
      entity_id: params.entityId ?? null,
      meta: cleanMeta,
    });

    if (error) {
      console.warn('[p2p/audit] Failed to record audit_log event:', error.code || error.message);
    }
  } catch (err) {
    console.warn('[p2p/audit] Unexpected audit error:', sanitizeP2pError(err));
  }
}

/**
 * Strips URLs, credentials, private hex strings, stack traces, and raw SQL /
 * RPC internals from errors before returning API responses or logging.
 */
export function sanitizeP2pError(
  err: unknown,
  fallback = 'Transfer processing error. Please retry.'
): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : err && typeof err === 'object' && 'message' in err && typeof (err as any).message === 'string'
          ? String((err as any).message)
          : '';

  if (!raw) return fallback;

  let cleaned = raw
    .split('\n')[0]
    .replace(/https?:\/\/[^\s"'`)]+/gi, '[rpc-endpoint]')
    .replace(/(sb_secret_|sb_publishable_|paidx_agt_|psk_|eyJ)[A-Za-z0-9._-]+/g, '[redacted]')
    .replace(/\b(private[_-]?key|secret|password|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .trim();

  if (
    /relation\s+"|column\s+"|DETAIL:|syntax error at|violates\s+check\s+constraint|JWT|ECONNREFUSED/i.test(
      cleaned
    )
  ) {
    return fallback;
  }

  return cleaned.slice(0, 220) || fallback;
}

/**
 * Redacts private sender notes when a transfer is viewed by someone other than
 * the sender (even the recipient).
 */
export function redactTransferForViewer<
  T extends { sender_user_id: string; note: string | null }
>(transfer: T, viewerUserId: string): T {
  if (transfer.sender_user_id === viewerUserId) {
    return transfer;
  }
  return {
    ...transfer,
    note: null,
  };
}
