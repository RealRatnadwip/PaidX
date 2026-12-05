import { randomBytes } from 'node:crypto';
import {
  getAddress,
  parseSignature,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../base';
import { EIP3009_ABI } from '../contracts';

/**
 * Empirically verified on Sepolia Circle USDC
 * (0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238):
 *   name() = "USDC", version() = "2"
 */
export const DEFAULT_EIP3009_TOKEN_NAME = 'USDC';
export const DEFAULT_EIP3009_TOKEN_VERSION = '2';
export const EIP3009_AUTHORIZATION_WINDOW_SECONDS = 600; // 10 minutes

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export interface Eip3009Domain {
  name: string;
  version: string;
  chainId: bigint;
  verifyingContract: Address;
}

export interface Eip3009Message {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export interface SerializedEip3009TypedData {
  domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: Address;
  };
  types: typeof TRANSFER_WITH_AUTHORIZATION_TYPES;
  primaryType: 'TransferWithAuthorization';
  message: {
    from: Address;
    to: Address;
    value: string;
    validAfter: string;
    validBefore: string;
    nonce: Hex;
  };
}

const domainCache = new Map<string, { name: string; version: string; expiresAt: number }>();
const DOMAIN_CACHE_TTL_MS = 10 * 60_000;

/**
 * Reads on-chain EIP-712 `name()` and `version()` from the settlement USDC
 * contract (with 10-minute in-memory caching) so EIP-3009 typed data always
 * matches the deployed token domain.
 */
export async function getOnChainEip3009Domain(
  publicClient: Pick<PublicClient, 'readContract'>,
  tokenAddress: Address = getAddress(PAYMENT_TOKEN_ADDRESS),
  chainId: number = CHAIN_ID
): Promise<Eip3009Domain> {
  const cacheKey = `${chainId}:${tokenAddress.toLowerCase()}`;
  const cached = domainCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      name: cached.name,
      version: cached.version,
      chainId: BigInt(chainId),
      verifyingContract: tokenAddress,
    };
  }

  const [name, version] = await Promise.all([
    publicClient.readContract({
      address: tokenAddress,
      abi: EIP3009_ABI,
      functionName: 'name',
    }),
    publicClient.readContract({
      address: tokenAddress,
      abi: EIP3009_ABI,
      functionName: 'version',
    }),
  ]);

  domainCache.set(cacheKey, {
    name,
    version,
    expiresAt: Date.now() + DOMAIN_CACHE_TTL_MS,
  });

  return {
    name,
    version,
    chainId: BigInt(chainId),
    verifyingContract: tokenAddress,
  };
}

export function generateEip3009Nonce(): Hex {
  return `0x${randomBytes(32).toString('hex')}` as Hex;
}

export function buildEip3009TypedData(params: {
  domain: Eip3009Domain;
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}): SerializedEip3009TypedData {
  return {
    domain: {
      name: params.domain.name,
      version: params.domain.version,
      chainId: Number(params.domain.chainId),
      verifyingContract: getAddress(params.domain.verifyingContract),
    },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: 'TransferWithAuthorization',
    message: {
      from: getAddress(params.from),
      to: getAddress(params.to),
      value: params.value.toString(),
      validAfter: params.validAfter.toString(),
      validBefore: params.validBefore.toString(),
      nonce: params.nonce,
    },
  };
}

export function parseEip3009Signature(signature: Hex): { v: number; r: Hex; s: Hex } {
  const parsed = parseSignature(signature);
  let v: number;
  if (parsed.v !== undefined) {
    v = Number(parsed.v);
  } else if (parsed.yParity !== undefined) {
    v = parsed.yParity + 27;
  } else {
    throw new Error('Signature is missing recovery parameter (v / yParity).');
  }

  if (v === 0 || v === 1) {
    v += 27;
  }
  if (v !== 27 && v !== 28) {
    throw new Error(`Unexpected EIP-3009 signature v value: ${v}`);
  }

  return { v, r: parsed.r, s: parsed.s };
}

export async function verifyEip3009AuthorizationSignature(params: {
  domain: Eip3009Domain;
  message: Eip3009Message;
  signature: Hex;
  expectedFrom: Address;
  expectedTo: Address;
  expectedValue: bigint;
  nowSeconds?: bigint;
}): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
  const nowSec = params.nowSeconds ?? BigInt(Math.floor(Date.now() / 1000));

  if (getAddress(params.message.from) !== getAddress(params.expectedFrom)) {
    return { ok: false, code: 'SIGNATURE_MISMATCH', error: 'Authorization signer does not match sender address.' };
  }
  if (getAddress(params.message.to) !== getAddress(params.expectedTo)) {
    return { ok: false, code: 'SIGNATURE_MISMATCH', error: 'Authorization recipient does not match resolved payee.' };
  }
  if (params.message.value !== params.expectedValue) {
    return { ok: false, code: 'SIGNATURE_MISMATCH', error: 'Authorization value does not match prepared amount.' };
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(params.message.nonce)) {
    return { ok: false, code: 'INVALID_NONCE', error: 'EIP-3009 nonce must be 32-byte hex.' };
  }
  if (nowSec < params.message.validAfter) {
    return { ok: false, code: 'AUTH_NOT_YET_VALID', error: 'Authorization validAfter timestamp is in the future.' };
  }
  if (nowSec >= params.message.validBefore) {
    return { ok: false, code: 'AUTH_EXPIRED', error: 'Authorization signature has expired. Please re-prepare transfer.' };
  }

  try {
    parseEip3009Signature(params.signature);
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      error: err instanceof Error ? err.message : 'Malformed EIP-3009 signature.',
    };
  }

  let valid = false;
  try {
    valid = await verifyTypedData({
      address: getAddress(params.expectedFrom),
      domain: {
        name: params.domain.name,
        version: params.domain.version,
        chainId: Number(params.domain.chainId),
        verifyingContract: getAddress(params.domain.verifyingContract),
      },
      types: TRANSFER_WITH_AUTHORIZATION_TYPES,
      primaryType: 'TransferWithAuthorization',
      message: {
        from: getAddress(params.message.from),
        to: getAddress(params.message.to),
        value: params.message.value,
        validAfter: params.message.validAfter,
        validBefore: params.message.validBefore,
        nonce: params.message.nonce,
      },
      signature: params.signature,
    });
  } catch {
    valid = false;
  }

  if (!valid) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      error: 'EIP-712 TransferWithAuthorization signature verification failed.',
    };
  }

  return { ok: true };
}

export async function isEip3009NonceUsed(
  publicClient: Pick<PublicClient, 'readContract'>,
  tokenAddress: Address,
  authorizer: Address,
  nonce: Hex
): Promise<boolean> {
  return await publicClient.readContract({
    address: tokenAddress,
    abi: EIP3009_ABI,
    functionName: 'authorizationState',
    args: [authorizer, nonce],
  });
}
