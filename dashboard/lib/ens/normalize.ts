import { getAddress, isAddress, type Address } from 'viem';
import { normalize } from 'viem/ens';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../base';
import { getCardRegistryAddress, getMerchantRegistryAddress } from '../contracts';
import { EnsResolutionError } from './types';

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const BURN_DEAD_ADDRESS = '0x000000000000000000000000000000000000dead';

/**
 * ENSIP-11 coinType for Base Mainnet (8453): 0x80000000 | 8453 = 2147492101
 * ENSIP-11 coinType for Base Sepolia (84532): 0x80000000 | 84532 = 2147568180
 */
export const BASE_MAINNET_COINTYPE = 2147492101n;
export const BASE_SEPOLIA_COINTYPE = 2147568180n;

export type ClassifiedRecipientInput =
  | { kind: 'address'; address: Address; original: string }
  | { kind: 'ens'; rawName: string; normalized: string; hadConfusables: boolean };

/**
 * Detects non-ASCII characters or mixed scripts inside an ENS name that could
 * indicate homoglyph / confusable lookalike impersonation.
 */
export function hasSuspiciousConfusables(value: string): boolean {
  if (!value) return false;
  // Non-ASCII characters (even valid ENSIP-15 normalized unicode) trigger an explicit user warning.
  return /[^\x00-\x7F]/.test(value);
}

/**
 * Applies ENSIP-15 UTS-46 normalization using viem/ens and enforces basic label
 * and length sanity checks before hitting any RPC.
 */
export function normalizeAndValidateEnsName(rawInput: string): {
  normalized: string;
  hadConfusables: boolean;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'Recipient input cannot be empty.', 400);
  }
  if (trimmed.length > 255) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'ENS name exceeds maximum length of 255 characters.', 400);
  }
  if (/\s/.test(trimmed)) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'ENS name must not contain whitespace.', 400);
  }
  if (!trimmed.includes('.')) {
    throw new EnsResolutionError(
      'INVALID_RECIPIENT',
      'Recipient must be a valid 0x address or ENS name (e.g. alice.eth).',
      400
    );
  }

  let normalized: string;
  try {
    normalized = normalize(trimmed);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Invalid ENSIP-15 domain characters';
    throw new EnsResolutionError('INVALID_RECIPIENT', `Invalid ENS name: ${reason}`, 400);
  }

  const labels = normalized.split('.');
  if (labels.length < 2 || labels.some((label) => label.length === 0)) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'Malformed ENS domain labels.', 400);
  }

  const tld = labels[labels.length - 1];
  if (tld.length < 2) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'ENS top-level domain is invalid.', 400);
  }

  const hadConfusables =
    hasSuspiciousConfusables(trimmed) || hasSuspiciousConfusables(normalized);

  return { normalized, hadConfusables };
}

/**
 * Classifies a raw string as a checksummed EVM address or normalized ENS name.
 */
export function classifyRecipientInput(rawInput: string): ClassifiedRecipientInput {
  if (typeof rawInput !== 'string') {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'Recipient must be a string.', 400);
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new EnsResolutionError('INVALID_RECIPIENT', 'Recipient address or ENS name is required.', 400);
  }

  if (/^0x/i.test(trimmed)) {
    if (!isAddress(trimmed, { strict: false })) {
      throw new EnsResolutionError('INVALID_RECIPIENT', 'Invalid 0x Ethereum address format.', 400);
    }
    return {
      kind: 'address',
      address: getAddress(trimmed),
      original: trimmed,
    };
  }

  const { normalized, hadConfusables } = normalizeAndValidateEnsName(trimmed);
  return {
    kind: 'ens',
    rawName: trimmed,
    normalized,
    hadConfusables,
  };
}

/**
 * Checks whether an address is zero, burn, or a system/token contract that must
 * never be funded via P2P transfer.
 */
export function isBlockedRecipientAddress(address: string, extraBlocked: string[] = []): boolean {
  const lower = address.toLowerCase();
  const blocked = new Set<string>([
    ZERO_ADDRESS,
    BURN_DEAD_ADDRESS,
    PAYMENT_TOKEN_ADDRESS.toLowerCase(),
    getCardRegistryAddress().toLowerCase(),
    getMerchantRegistryAddress().toLowerCase(),
    ...extraBlocked.map((a) => a.toLowerCase()),
  ]);
  return blocked.has(lower);
}

/**
 * Ensures an integer chainId matches Sepolia or returns true when omitted.
 */
export function isSupportedSettlementChainId(chainId?: number | null): boolean {
  if (chainId === undefined || chainId === null) return true;
  return chainId === CHAIN_ID;
}
