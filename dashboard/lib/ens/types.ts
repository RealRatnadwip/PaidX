import type { Address } from 'viem';

export type EnsNetwork = 'sepolia' | 'mainnet';

export type ResolvedVia =
  | 'address'
  | 'sepolia_ens'
  | 'mainnet_ens'
  | 'base_coin_type';

export type RecipientWarning =
  | 'REVERSE_RECORD_UNSET'
  | 'REVERSE_RECORD_MISMATCH'
  | 'ZERO_OR_BLOCKED_ADDRESS'
  | 'SUSPICIOUS_CONFUSABLE'
  | 'SELF_TRANSFER'
  | 'RESOLVED_VIA_BASE_RECORD'
  | 'MAINNET_ENS_FALLBACK'
  | 'CROSS_CHAIN_ENS_WARNING'
  | 'UNVERIFIED_CACHE';

export interface ResolvedRecipient {
  input: string;
  normalizedInput: string;
  ensName: string | null;
  ensNormalized: string | null;
  address: Address;
  avatarUrl: string | null;
  reverseEnsName: string | null;
  reverseMatch: boolean;
  network: EnsNetwork | null;
  chainId: number;
  resolvedVia: ResolvedVia;
  baseLinkedAddress: Address | null;
  paidxUserId: string | null;
  paidxVerifiedEns: boolean;
  requiresExtraConfirm: boolean;
  warnings: RecipientWarning[];
  resolvedAt: string;
}

export class EnsResolutionError extends Error {
  public readonly code:
    | 'INVALID_RECIPIENT'
    | 'ENS_NOT_FOUND'
    | 'BLOCKED_ADDRESS'
    | 'SELF_TRANSFER'
    | 'ENS_RPC_UNAVAILABLE';
  public readonly status: number;

  constructor(
    code:
      | 'INVALID_RECIPIENT'
      | 'ENS_NOT_FOUND'
      | 'BLOCKED_ADDRESS'
      | 'SELF_TRANSFER'
      | 'ENS_RPC_UNAVAILABLE',
    message: string,
    status = 400
  ) {
    super(message);
    this.name = 'EnsResolutionError';
    this.code = code;
    this.status = status;
  }
}
