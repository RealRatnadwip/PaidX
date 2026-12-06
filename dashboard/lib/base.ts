/**
 * Testnet Chain Configuration for PaidX
 * Reads exclusively from environment variables with Ethereum Sepolia (11155111) default.
 * Hard rule: Never hardcode chain ID or explorer URLs.
 */

export const CHAIN_ID = parseInt(process.env.NEXT_PUBLIC_CHAIN_ID || '11155111', 10);
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || '';
export const EXPLORER_URL = (process.env.NEXT_PUBLIC_EXPLORER_URL || 'https://sepolia.etherscan.io').replace(/\/$/, '');
export const PAYMENT_TOKEN_ADDRESS = (process.env.NEXT_PUBLIC_PAYMENT_TOKEN_ADDRESS || '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238').toLowerCase();
export const DEFAULT_APP_URL = 'https://console.paidx.cc';

function normalizeHttpUrl(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname === '[::1]' ||
      hostname.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

export function getCanonicalAppUrl(): string {
  return normalizeHttpUrl(process.env.NEXT_PUBLIC_APP_URL) || DEFAULT_APP_URL;
}

export function getAuthRedirectBaseUrl(): string {
  const candidates = [process.env.RECOVERY_APP_URL, process.env.NEXT_PUBLIC_APP_URL];
  for (const candidate of candidates) {
    const normalized = normalizeHttpUrl(candidate);
    if (normalized && !isLocalhostUrl(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_APP_URL;
}

export function getAuthRedirectUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getAuthRedirectBaseUrl()}${normalizedPath}`;
}

export const APP_URL = getCanonicalAppUrl();
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://paidx.cc').replace(/\/$/, '');

export function getExplorerTxUrl(txHash: string): string {
  if (!txHash) return '#';
  return `${EXPLORER_URL}/tx/${txHash}`;
}

export function getExplorerAddressUrl(address: string): string {
  if (!address) return '#';
  return `${EXPLORER_URL}/address/${address}`;
}

export function getBaseScanTxUrl(txHash: string): string {
  return getExplorerTxUrl(txHash);
}

export function getBaseScanAddressUrl(address: string): string {
  return getExplorerAddressUrl(address);
}

export function generateEip681PaymentUri(
  recipientAddress: string,
  amountWei: string | bigint,
  chainId: number = CHAIN_ID
): string {
  return `ethereum:${recipientAddress}@${chainId}?value=${amountWei.toString()}`;
}

export function truncateAddress(address?: string | null): string {
  if (!address || address.length < 10) return address || '';
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}
