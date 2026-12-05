import { createPublicClient, getAddress, http, isAddress, type Address } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { CHAIN_ID, EXPLORER_URL } from '../base';
import {
  BASE_MAINNET_COINTYPE,
  classifyRecipientInput,
  isBlockedRecipientAddress,
} from './normalize';
import {
  EnsResolutionError,
  type EnsNetwork,
  type RecipientWarning,
  type ResolvedRecipient,
  type ResolvedVia,
} from './types';

export interface EnsNetworkClient {
  getEnsAddress(params: { name: string; coinType?: bigint }): Promise<Address | null>;
  getEnsName(params: { address: Address }): Promise<string | null>;
  getEnsAvatar(params: { name: string }): Promise<string | null>;
}

export interface EnsClientAdapter {
  getClient(network: EnsNetwork): EnsNetworkClient;
}

export interface ResolveRecipientOptions {
  ensNetwork?: EnsNetwork;
  bypassCache?: boolean;
  senderAddress?: string | null;
  rejectSelfTransfer?: boolean;
  extraBlockedAddresses?: string[];
  allowMainnetFallback?: boolean;
  allowBaseCoinType?: boolean;
  clientAdapter?: EnsClientAdapter;
  now?: () => number;
}

interface CacheEntry {
  value: ResolvedRecipient;
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;
const RPC_TIMEOUT_MS = 6_000;
const AVATAR_TIMEOUT_MS = 3_500;
const resolutionCache = new Map<string, CacheEntry>();

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export function getConfiguredEnsNetwork(): EnsNetwork {
  const configured =
    process.env.ENS_NETWORK ||
    process.env.NEXT_PUBLIC_ENS_NETWORK ||
    'sepolia';
  return configured.toLowerCase() === 'mainnet' ? 'mainnet' : 'sepolia';
}

export function isMainnetEnsFallbackEnabled(): boolean {
  return process.env.ALLOW_MAINNET_ENS_FALLBACK === 'true';
}

export function isBaseEnsCoinTypeEnabled(): boolean {
  return process.env.ALLOW_BASE_ENS_COIN_TYPE === 'true';
}

function getEnsRpcUrl(network: EnsNetwork): string {
  if (network === 'mainnet') {
    return (
      process.env.ENS_MAINNET_RPC_URL ||
      (process.env.ENS_NETWORK?.toLowerCase() === 'mainnet' ? process.env.ENS_RPC_URL : undefined) ||
      'https://ethereum-rpc.publicnode.com'
    );
  }
  return (
    process.env.ENS_RPC_URL ||
    process.env.RPC_URL_SERVER ||
    process.env.SEPOLIA_RPC_URL ||
    process.env.NEXT_PUBLIC_RPC_URL ||
    'https://ethereum-sepolia-rpc.publicnode.com'
  );
}

const defaultClients: Partial<Record<EnsNetwork, EnsNetworkClient>> = {};

export function createDefaultEnsClientAdapter(): EnsClientAdapter {
  return {
    getClient(network: EnsNetwork): EnsNetworkClient {
      if (!defaultClients[network]) {
        const chain = network === 'mainnet' ? mainnet : sepolia;
        const client = createPublicClient({
          chain,
          transport: http(getEnsRpcUrl(network), { timeout: RPC_TIMEOUT_MS }),
        });
        defaultClients[network] = {
          getEnsAddress: async ({ name, coinType }) =>
            (await client.getEnsAddress({
              name,
              ...(coinType !== undefined ? { coinType } : {}),
            })) ?? null,
          getEnsName: async ({ address }) =>
            (await client.getEnsName({ address })) ?? null,
          getEnsAvatar: async ({ name }) =>
            (await client.getEnsAvatar({ name })) ?? null,
        };
      }
      return defaultClients[network]!;
    },
  };
}

export function clearEnsResolutionCache(): void {
  resolutionCache.clear();
}

async function safeGetAvatar(client: EnsNetworkClient, name: string): Promise<string | null> {
  try {
    const avatar = await withTimeout(client.getEnsAvatar({ name }), AVATAR_TIMEOUT_MS, 'ENS avatar');
    if (!avatar || typeof avatar !== 'string') return null;
    if (/^https?:\/\//i.test(avatar) || /^data:image\//i.test(avatar)) {
      return avatar;
    }
    return null;
  } catch {
    return null;
  }
}

async function safeGetReverseName(client: EnsNetworkClient, address: Address): Promise<string | null> {
  try {
    return await withTimeout(client.getEnsName({ address }), RPC_TIMEOUT_MS, 'ENS reverse lookup');
  } catch {
    return null;
  }
}

async function resolveEnsOnNetwork(
  client: EnsNetworkClient,
  normalizedName: string,
  allowBaseCoinType: boolean
): Promise<{ ethAddress: Address | null; baseAddress: Address | null; rpcError: unknown }> {
  const ethPromise = withTimeout(
    client.getEnsAddress({ name: normalizedName }),
    RPC_TIMEOUT_MS,
    'ENS forward lookup'
  );
  const basePromise = allowBaseCoinType
    ? withTimeout(
        client.getEnsAddress({ name: normalizedName, coinType: BASE_MAINNET_COINTYPE }),
        RPC_TIMEOUT_MS,
        'ENS Base coinType lookup'
      )
    : Promise.resolve<Address | null>(null);

  const [ethRes, baseRes] = await Promise.allSettled([ethPromise, basePromise]);

  const ethAddress =
    ethRes.status === 'fulfilled' && ethRes.value && isAddress(ethRes.value)
      ? getAddress(ethRes.value)
      : null;
  const baseAddress =
    allowBaseCoinType &&
    baseRes.status === 'fulfilled' &&
    baseRes.value &&
    isAddress(baseRes.value)
      ? getAddress(baseRes.value)
      : null;

  const rpcError =
    ethRes.status === 'rejected' && (!allowBaseCoinType || baseRes.status === 'rejected')
      ? ethRes.reason
      : null;

  return { ethAddress, baseAddress, rpcError };
}

function checkBlockedAndSelf(
  address: Address,
  options: ResolveRecipientOptions,
  contextLabel: string
): boolean {
  const extraBlocked = options.extraBlockedAddresses ?? [];
  if (isBlockedRecipientAddress(address, extraBlocked)) {
    throw new EnsResolutionError(
      'BLOCKED_ADDRESS',
      `${contextLabel} cannot be zero, burn, relayer, token, or PaidX contract address.`,
      400
    );
  }

  const isSelf = Boolean(
    options.senderAddress &&
      address.toLowerCase() === options.senderAddress.toLowerCase()
  );

  if (isSelf && options.rejectSelfTransfer !== false) {
    throw new EnsResolutionError(
      'SELF_TRANSFER',
      'Sender and recipient wallet addresses cannot be the same.',
      400
    );
  }

  return isSelf;
}

/**
 * Resolves a recipient address or ENS name with ENSIP-15 normalization,
 * forward+reverse consistency checks, blocked-address & self-transfer rejection,
 * opt-in Mainnet/Base fallback warnings, and optional 60-second caching.
 *
 * Security defaults:
 * - `allowMainnetFallback` defaults to `false` (`ALLOW_MAINNET_ENS_FALLBACK=true` opt-in).
 * - `allowBaseCoinType` defaults to `false` (`ALLOW_BASE_ENS_COIN_TYPE=true` opt-in).
 * - Server transfer routes must always pass `bypassCache: true`.
 */
export async function resolveRecipient(
  rawInput: string,
  options: ResolveRecipientOptions = {}
): Promise<ResolvedRecipient> {
  const nowFn = options.now ?? Date.now;
  const primaryNetwork: EnsNetwork = options.ensNetwork ?? getConfiguredEnsNetwork();
  const allowMainnetFallback =
    options.allowMainnetFallback ?? isMainnetEnsFallbackEnabled();
  const allowBaseCoinType =
    options.allowBaseCoinType ?? isBaseEnsCoinTypeEnabled();
  const bypassCache = options.bypassCache === true;
  const adapter = options.clientAdapter ?? createDefaultEnsClientAdapter();
  const classified = classifyRecipientInput(rawInput);

  const cacheKey =
    classified.kind === 'address'
      ? `addr:${primaryNetwork}:${classified.address.toLowerCase()}`
      : `ens:${primaryNetwork}:${allowMainnetFallback}:${allowBaseCoinType}:${classified.normalized}`;

  if (!bypassCache && !options.clientAdapter) {
    const cached = resolutionCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn()) {
      const isSelf = checkBlockedAndSelf(cached.value.address, options, 'Recipient');
      const warnings = [...cached.value.warnings];
      if (isSelf && !warnings.includes('SELF_TRANSFER')) {
        warnings.push('SELF_TRANSFER');
      }
      return {
        ...cached.value,
        warnings,
      };
    }
  }

  // Path A: Raw 0x Ethereum address
  if (classified.kind === 'address') {
    const isSelf = checkBlockedAndSelf(classified.address, options, 'Recipient');

    const client = adapter.getClient(primaryNetwork);
    const reverseRaw = await safeGetReverseName(client, classified.address);
    let reverseNormalized: string | null = null;
    let reverseMatch = false;
    let avatarUrl: string | null = null;
    const warnings: RecipientWarning[] = [];

    if (reverseRaw) {
      try {
        reverseNormalized = normalize(reverseRaw);
        const forwardCheck = await withTimeout(
          client.getEnsAddress({ name: reverseNormalized }),
          RPC_TIMEOUT_MS,
          'ENS reverse forward-check'
        ).catch(() => null);

        if (forwardCheck && forwardCheck.toLowerCase() === classified.address.toLowerCase()) {
          reverseMatch = true;
          avatarUrl = await safeGetAvatar(client, reverseNormalized);
        } else {
          warnings.push('REVERSE_RECORD_MISMATCH');
        }
      } catch {
        reverseNormalized = null;
      }
    }

    if (isSelf) {
      warnings.push('SELF_TRANSFER');
    }

    const result: ResolvedRecipient = {
      input: rawInput,
      normalizedInput: classified.address,
      ensName: reverseMatch ? reverseNormalized : null,
      ensNormalized: reverseMatch ? reverseNormalized : null,
      address: classified.address,
      avatarUrl,
      reverseEnsName: reverseNormalized,
      reverseMatch,
      network: reverseRaw ? primaryNetwork : null,
      chainId: CHAIN_ID,
      resolvedVia: 'address',
      baseLinkedAddress: null,
      paidxUserId: null,
      paidxVerifiedEns: false,
      requiresExtraConfirm: warnings.includes('REVERSE_RECORD_MISMATCH'),
      warnings,
      resolvedAt: new Date(nowFn()).toISOString(),
    };

    if (!bypassCache && !options.clientAdapter) {
      resolutionCache.set(cacheKey, {
        value: result,
        expiresAt: nowFn() + CACHE_TTL_MS,
      });
    }

    return result;
  }

  // Path B: ENS domain
  const primaryClient = adapter.getClient(primaryNetwork);
  let activeNetwork: EnsNetwork = primaryNetwork;
  let activeClient = primaryClient;

  let { ethAddress, baseAddress, rpcError } = await resolveEnsOnNetwork(
    primaryClient,
    classified.normalized,
    allowBaseCoinType
  );

  // Explicit opt-in only: Mainnet fallback when not registered on Sepolia
  let usedMainnetFallback = false;
  if (
    !ethAddress &&
    !baseAddress &&
    primaryNetwork === 'sepolia' &&
    allowMainnetFallback
  ) {
    const mainnetClient = adapter.getClient('mainnet');
    const mainnetRes = await resolveEnsOnNetwork(
      mainnetClient,
      classified.normalized,
      allowBaseCoinType
    );
    if (mainnetRes.ethAddress || mainnetRes.baseAddress) {
      ethAddress = mainnetRes.ethAddress;
      baseAddress = mainnetRes.baseAddress;
      activeNetwork = 'mainnet';
      activeClient = mainnetClient;
      usedMainnetFallback = true;
      rpcError = null;
    } else if (!rpcError && mainnetRes.rpcError) {
      rpcError = mainnetRes.rpcError;
    }
  }

  if (!ethAddress && !baseAddress) {
    if (rpcError) {
      throw new EnsResolutionError(
        'ENS_RPC_UNAVAILABLE',
        `Unable to reach ${primaryNetwork} ENS resolver right now. Please try again or paste a 0x address.`,
        503
      );
    }
    throw new EnsResolutionError(
      'ENS_NOT_FOUND',
      `No address record found for "${classified.normalized}" on ENS (${primaryNetwork}).`,
      404
    );
  }

  const chosenAddress = ethAddress ?? baseAddress!;
  const usedBaseRecord = !ethAddress && Boolean(baseAddress);
  const resolvedVia: ResolvedVia = ethAddress
    ? activeNetwork === 'mainnet'
      ? 'mainnet_ens'
      : 'sepolia_ens'
    : 'base_coin_type';

  const isSelf = checkBlockedAndSelf(
    chosenAddress,
    options,
    `ENS name "${classified.normalized}" resolves to an address that`
  );

  const [reverseRaw, avatarUrl] = await Promise.all([
    safeGetReverseName(activeClient, chosenAddress),
    safeGetAvatar(activeClient, classified.normalized),
  ]);

  let reverseNormalized: string | null = null;
  let reverseMatch = false;
  const warnings: RecipientWarning[] = [];

  if (classified.hadConfusables) {
    warnings.push('SUSPICIOUS_CONFUSABLE');
  }

  if (usedMainnetFallback || activeNetwork !== 'sepolia') {
    warnings.push('MAINNET_ENS_FALLBACK');
    warnings.push('CROSS_CHAIN_ENS_WARNING');
  }

  if (usedBaseRecord) {
    warnings.push('RESOLVED_VIA_BASE_RECORD');
    if (!warnings.includes('CROSS_CHAIN_ENS_WARNING')) {
      warnings.push('CROSS_CHAIN_ENS_WARNING');
    }
  }

  if (!reverseRaw) {
    warnings.push('REVERSE_RECORD_UNSET');
  } else {
    try {
      reverseNormalized = normalize(reverseRaw);
      if (reverseNormalized === classified.normalized) {
        reverseMatch = true;
      } else {
        warnings.push('REVERSE_RECORD_MISMATCH');
      }
    } catch {
      warnings.push('REVERSE_RECORD_UNSET');
    }
  }

  if (isSelf) {
    warnings.push('SELF_TRANSFER');
  }

  const requiresExtraConfirm =
    classified.hadConfusables ||
    usedMainnetFallback ||
    usedBaseRecord ||
    activeNetwork !== 'sepolia' ||
    warnings.includes('REVERSE_RECORD_MISMATCH');

  const result: ResolvedRecipient = {
    input: rawInput,
    normalizedInput: classified.normalized,
    ensName: classified.normalized,
    ensNormalized: classified.normalized,
    address: chosenAddress,
    avatarUrl,
    reverseEnsName: reverseNormalized,
    reverseMatch,
    network: activeNetwork,
    chainId: CHAIN_ID,
    resolvedVia,
    baseLinkedAddress: baseAddress,
    paidxUserId: null,
    paidxVerifiedEns: false,
    requiresExtraConfirm,
    warnings,
    resolvedAt: new Date(nowFn()).toISOString(),
  };

  if (!bypassCache && !options.clientAdapter) {
    resolutionCache.set(cacheKey, {
      value: result,
      expiresAt: nowFn() + CACHE_TTL_MS,
    });
  }

  return result;
}

export function getEnsExplorerUrl(addressOrName: string): string {
  return `${EXPLORER_URL}/address/${addressOrName}`;
}
