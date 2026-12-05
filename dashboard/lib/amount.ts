import { formatUnits, parseUnits } from 'viem';

export const USDC_DECIMALS = 6;

const STRICT_USDC_DECIMAL_REGEX = /^\d+(\.\d{1,6})?$/;

export type AmountValidationResult =
  | { ok: true; clean: string; atomic: bigint }
  | { ok: false; code: 'INVALID_AMOUNT'; error: string };

/**
 * Validates and parses a user-entered USDC decimal string using strict
 * fixed-point parsing (6 decimals). Never uses floating-point arithmetic.
 */
export function validateAndParseUsdcAmount(
  input: unknown,
  options: { requirePositive?: boolean } = {}
): AmountValidationResult {
  const { requirePositive = true } = options;

  if (input === null || input === undefined) {
    return { ok: false, code: 'INVALID_AMOUNT', error: 'Amount is required.' };
  }

  const raw = typeof input === 'string' ? input.trim() : String(input).trim();
  if (!raw) {
    return { ok: false, code: 'INVALID_AMOUNT', error: 'Amount is required.' };
  }

  if (raw.startsWith('-')) {
    return { ok: false, code: 'INVALID_AMOUNT', error: 'Negative amounts are not permitted.' };
  }

  if (/[eE]/.test(raw)) {
    return { ok: false, code: 'INVALID_AMOUNT', error: 'Scientific notation is not permitted.' };
  }

  const decimalParts = raw.split('.');
  if (decimalParts.length === 2 && decimalParts[1].length > USDC_DECIMALS && /^\d+$/.test(decimalParts[0]) && /^\d+$/.test(decimalParts[1])) {
    return {
      ok: false,
      code: 'INVALID_AMOUNT',
      error: `Amount exceeds maximum allowed precision of ${USDC_DECIMALS} decimal places.`,
    };
  }

  if (!STRICT_USDC_DECIMAL_REGEX.test(raw)) {
    return {
      ok: false,
      code: 'INVALID_AMOUNT',
      error: 'Invalid amount format. Use a positive decimal with up to 6 decimals (e.g. 1.50).',
    };
  }

  let atomic: bigint;
  try {
    atomic = parseUnits(raw, USDC_DECIMALS);
  } catch {
    return {
      ok: false,
      code: 'INVALID_AMOUNT',
      error: 'Invalid USDC decimal amount.',
    };
  }

  if (requirePositive && atomic <= 0n) {
    return {
      ok: false,
      code: 'INVALID_AMOUNT',
      error: 'Transfer amount must be strictly greater than zero.',
    };
  }

  return { ok: true, clean: raw, atomic };
}

/**
 * Formats 6-decimal atomic USDC units into an exact canonical decimal string
 * with insignificant trailing fractional zeros stripped.
 */
export function formatUsdcAtomic(atomic: bigint | string | number): string {
  const value = typeof atomic === 'bigint' ? atomic : BigInt(String(atomic));
  return formatUnits(value, USDC_DECIMALS);
}

/**
 * Formats 6-decimal atomic USDC units for UI display with at least 2 decimal
 * places when whole or cents, up to 6 decimals for micro-transfers.
 */
export function formatUsdcDisplay(atomic: bigint | string | number): string {
  const exact = formatUsdcAtomic(atomic);
  const [whole, frac = ''] = exact.split('.');
  if (!frac) return `${whole}.00`;
  if (frac.length === 1) return `${whole}.${frac}0`;
  return `${whole}.${frac}`;
}
