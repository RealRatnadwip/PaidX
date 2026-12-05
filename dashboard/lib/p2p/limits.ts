import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../supabase/types';

const DEFAULT_DAILY_LIMIT = 500_000_000n; // 500 USDC
const DEFAULT_PER_TX_LIMIT = 100_000_000n; // 100 USDC

export interface P2pLimitDefaults {
  dailyLimit: bigint;
  perTxLimit: bigint;
}

export interface P2pLimitStatus {
  dailyLimit: string;
  perTxLimit: string;
  spentToday: string;
  reservedAmount: string;
  remainingToday: string;
  periodStart: string;
}

export type LimitReservationResult =
  | {
      allowed: true;
      dailyLimit: string;
      perTxLimit: string;
      spentToday: string;
      reservedAmount: string;
    }
  | {
      allowed: false;
      code: 'LIMIT_EXCEEDED' | 'INVALID_AMOUNT' | 'LIMIT_CHECK_FAILED';
      reason: string;
    };

function parsePositiveBigIntEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const val = BigInt(raw.trim());
  return val >= 0n ? val : fallback;
}

export function getDefaultP2pLimits(): P2pLimitDefaults {
  return {
    dailyLimit: parsePositiveBigIntEnv(process.env.P2P_DEFAULT_DAILY_LIMIT, DEFAULT_DAILY_LIMIT),
    perTxLimit: parsePositiveBigIntEnv(process.env.P2P_DEFAULT_PER_TX_LIMIT, DEFAULT_PER_TX_LIMIT),
  };
}

/**
 * Computes effective P2P remaining quota using pure integer arithmetic,
 * handling UTC day rollover cleanly.
 */
export function computeRemainingDailyLimit(params: {
  dailyLimit: bigint;
  spentToday: bigint;
  reservedAmount: bigint;
  periodStart: string;
  todayIso?: string;
}): { effectiveSpentToday: bigint; remainingToday: bigint } {
  const today = params.todayIso ?? new Date().toISOString().slice(0, 10);
  const rolledOver = params.periodStart < today;
  const effectiveSpentToday = rolledOver ? 0n : params.spentToday;
  const used = effectiveSpentToday + params.reservedAmount;
  const remainingToday = params.dailyLimit > used ? params.dailyLimit - used : 0n;
  return { effectiveSpentToday, remainingToday };
}

/**
 * Reserves daily & per-tx P2P spending allowance atomically via row lock (`FOR UPDATE`).
 * Object property order matches SQL positional parameters 1:1 for Neon compatibility.
 */
export async function reserveP2pLimit(
  supabase: SupabaseClient<Database>,
  userId: string,
  amountAtomic: bigint
): Promise<LimitReservationResult> {
  const defaults = getDefaultP2pLimits();

  // Property insertion order MUST match reserve_p2p_limit(p_user_id, p_amount, p_default_daily_limit, p_default_per_tx_limit)
  const { data, error } = await (supabase as any).rpc('reserve_p2p_limit', {
    p_user_id: userId,
    p_amount: amountAtomic.toString(),
    p_default_daily_limit: defaults.dailyLimit.toString(),
    p_default_per_tx_limit: defaults.perTxLimit.toString(),
  });

  if (error) {
    return {
      allowed: false,
      code: 'LIMIT_CHECK_FAILED',
      reason: error.message || 'Failed to reserve P2P spending limit.',
    };
  }

  const res = (data ?? {}) as Record<string, unknown>;
  if (!res.allowed) {
    return {
      allowed: false,
      code:
        res.code === 'INVALID_AMOUNT'
          ? 'INVALID_AMOUNT'
          : 'LIMIT_EXCEEDED',
      reason:
        typeof res.reason === 'string'
          ? res.reason
          : 'Transfer exceeds configured P2P spending limits.',
    };
  }

  return {
    allowed: true,
    dailyLimit: String(res.daily_limit ?? defaults.dailyLimit.toString()),
    perTxLimit: String(res.per_tx_limit ?? defaults.perTxLimit.toString()),
    spentToday: String(res.spent_today ?? '0'),
    reservedAmount: String(res.reserved_amount ?? amountAtomic.toString()),
  };
}

/**
 * Converts a reserved P2P limit hold into spent_today upon confirmed on-chain settlement.
 * Positional arg order: (p_user_id, p_amount).
 */
export async function commitP2pLimit(
  supabase: SupabaseClient<Database>,
  userId: string,
  amountAtomic: bigint
): Promise<void> {
  const { error } = await (supabase as any).rpc('commit_p2p_limit', {
    p_user_id: userId,
    p_amount: amountAtomic.toString(),
  });
  if (error) {
    console.error('[p2p/limits] commit_p2p_limit error:', error);
  }
}

/**
 * Releases a reserved P2P limit hold when a transfer fails, expires, or is aborted.
 * Positional arg order: (p_user_id, p_amount).
 */
export async function releaseP2pLimit(
  supabase: SupabaseClient<Database>,
  userId: string,
  amountAtomic: bigint
): Promise<void> {
  const { error } = await (supabase as any).rpc('release_p2p_limit', {
    p_user_id: userId,
    p_amount: amountAtomic.toString(),
  });
  if (error) {
    console.error('[p2p/limits] release_p2p_limit error:', error);
  }
}

/**
 * Fetches current P2P limit counters for UI display, synthesizing defaults if no
 * row exists yet.
 */
export async function getUserP2pLimitStatus(
  supabase: SupabaseClient<Database>,
  userId: string
): Promise<P2pLimitStatus> {
  const defaults = getDefaultP2pLimits();
  const today = new Date().toISOString().slice(0, 10);

  const { data } = await supabase
    .from('p2p_limits')
    .select('daily_limit, per_tx_limit, spent_today, reserved_amount, period_start')
    .eq('user_id', userId)
    .maybeSingle();

  if (!data) {
    return {
      dailyLimit: defaults.dailyLimit.toString(),
      perTxLimit: defaults.perTxLimit.toString(),
      spentToday: '0',
      reservedAmount: '0',
      remainingToday: defaults.dailyLimit.toString(),
      periodStart: today,
    };
  }

  const dailyLimit = BigInt(data.daily_limit);
  const spentToday = BigInt(data.spent_today);
  const reservedAmount = BigInt(data.reserved_amount);
  const { effectiveSpentToday, remainingToday } = computeRemainingDailyLimit({
    dailyLimit,
    spentToday,
    reservedAmount,
    periodStart: String(data.period_start),
    todayIso: today,
  });

  return {
    dailyLimit: data.daily_limit,
    perTxLimit: data.per_tx_limit,
    spentToday: effectiveSpentToday.toString(),
    reservedAmount: data.reserved_amount,
    remainingToday: remainingToday.toString(),
    periodStart: today,
  };
}
