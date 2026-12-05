import { getAddress, isAddress } from 'viem';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../base';
import { formatUsdcAtomic, validateAndParseUsdcAmount } from '../amount';

export interface ParsedPaymentQrPayload {
  raw: string;
  recipient: string;
  address: string | null;
  ensName: string | null;
  amountDecimal: string | null;
  amountAtomic: string | null;
  note: string | null;
  chainId: number | null;
  tokenAddress: string | null;
  sourceKind: 'address' | 'ens' | 'eip681_erc20' | 'eip681_native' | 'url' | 'json';
}

function sanitizeNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const cleaned = note.replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 140) : null;
}

/**
 * Parses a scanned QR string or pasted URI (EIP-681, paidx URL/deep link,
 * raw 0x address, JSON payload, or bare ENS name).
 *
 * Strictly distinguishes ERC-20 6-decimal USDC transfers (`uint256`) from
 * native ETH `value` (18-dec wei) so wei amounts are never misread as huge
 * USDC amounts.
 */
export function parsePaymentQrPayload(rawInput: string): ParsedPaymentQrPayload | null {
  if (typeof rawInput !== 'string') return null;
  const raw = rawInput.trim();
  if (!raw) return null;

  // 1. Raw EVM address
  if (/^0x[a-fA-F0-9]{40}$/.test(raw)) {
    const checksum = getAddress(raw);
    return {
      raw,
      recipient: checksum,
      address: checksum,
      ensName: null,
      amountDecimal: null,
      amountAtomic: null,
      note: null,
      chainId: null,
      tokenAddress: null,
      sourceKind: 'address',
    };
  }

  // 2. JSON payload { address/to/ens, amount, note, chainId }
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const candAddr = typeof parsed.address === 'string'
        ? parsed.address
        : typeof parsed.to === 'string'
          ? parsed.to
          : null;
      const candEns = typeof parsed.ens === 'string'
        ? parsed.ens
        : typeof parsed.ensName === 'string'
          ? parsed.ensName
          : null;

      const target = (candEns || candAddr || '').trim();
      if (!target) return null;

      let amountDecimal: string | null = null;
      let amountAtomic: string | null = null;
      if (parsed.amount !== undefined && parsed.amount !== null && parsed.amount !== '') {
        const amt = validateAndParseUsdcAmount(parsed.amount);
        if (amt.ok) {
          amountDecimal = amt.clean;
          amountAtomic = amt.atomic.toString();
        }
      }

      const validAddr = candAddr && isAddress(candAddr, { strict: false }) ? getAddress(candAddr) : null;

      return {
        raw,
        recipient: candEns || validAddr || target,
        address: validAddr,
        ensName: candEns || null,
        amountDecimal,
        amountAtomic,
        note: sanitizeNote(typeof parsed.note === 'string' ? parsed.note : null),
        chainId: typeof parsed.chainId === 'number' ? parsed.chainId : null,
        tokenAddress: typeof parsed.tokenAddress === 'string' ? parsed.tokenAddress : null,
        sourceKind: 'json',
      };
    } catch {
      return null;
    }
  }

  // 3. EIP-681 URI: ethereum:<target>[@<chainId>][/transfer][?params]
  if (/^ethereum:/i.test(raw)) {
    const body = raw.slice('ethereum:'.length).replace(/^\/\//, '');
    const qIdx = body.indexOf('?');
    const pathPart = qIdx >= 0 ? body.slice(0, qIdx) : body;
    const queryPart = qIdx >= 0 ? body.slice(qIdx + 1) : '';
    const params = new URLSearchParams(queryPart);

    const slashIdx = pathPart.indexOf('/');
    const targetAndChain = slashIdx >= 0 ? pathPart.slice(0, slashIdx) : pathPart;
    const fnName = slashIdx >= 0 ? pathPart.slice(slashIdx + 1).trim() : '';

    const atIdx = targetAndChain.indexOf('@');
    const targetPart = (atIdx >= 0 ? targetAndChain.slice(0, atIdx) : targetAndChain).trim();
    const chainStr = atIdx >= 0 ? targetAndChain.slice(atIdx + 1).trim() : '';
    const chainId = chainStr && /^\d+$/.test(chainStr) ? Number(chainStr) : null;

    if (fnName === 'transfer') {
      const toParam = (params.get('address') || '').trim();
      if (!toParam) return null;
      const toAddr = isAddress(toParam, { strict: false }) ? getAddress(toParam) : null;
      const ensParam = params.get('ens')?.trim() || (!toAddr && toParam.includes('.') ? toParam : null);

      let amountDecimal: string | null = null;
      let amountAtomic: string | null = null;

      const uint256Param = params.get('uint256')?.trim();
      const decParam = params.get('amount')?.trim();
      const tokenMatchesUsdc =
        targetPart.toLowerCase() === PAYMENT_TOKEN_ADDRESS.toLowerCase();

      if (uint256Param && /^\d+$/.test(uint256Param) && tokenMatchesUsdc) {
        try {
          const val = BigInt(uint256Param);
          if (val > 0n) {
            amountAtomic = val.toString();
            amountDecimal = formatUsdcAtomic(val);
          }
        } catch {
          // Ignore malformed uint256
        }
      } else if (decParam) {
        const parsed = validateAndParseUsdcAmount(decParam);
        if (parsed.ok) {
          amountDecimal = parsed.clean;
          amountAtomic = parsed.atomic.toString();
        }
      }

      return {
        raw,
        recipient: ensParam || toAddr || toParam,
        address: toAddr,
        ensName: ensParam,
        amountDecimal,
        amountAtomic,
        note: sanitizeNote(params.get('note')),
        chainId,
        tokenAddress: isAddress(targetPart, { strict: false }) ? getAddress(targetPart) : targetPart,
        sourceKind: 'eip681_erc20',
      };
    }

    // Native / general EIP-681 target: ethereum:<addressOrEns>@<chainId>
    if (!targetPart) return null;
    const addr = isAddress(targetPart, { strict: false }) ? getAddress(targetPart) : null;
    const ensParam = params.get('ens')?.trim() || (!addr && targetPart.includes('.') ? targetPart : null);

    let amountDecimal: string | null = null;
    let amountAtomic: string | null = null;
    const decParam = params.get('amount')?.trim();
    if (decParam) {
      const parsed = validateAndParseUsdcAmount(decParam);
      if (parsed.ok) {
        amountDecimal = parsed.clean;
        amountAtomic = parsed.atomic.toString();
      }
    }

    return {
      raw,
      recipient: ensParam || addr || targetPart,
      address: addr,
      ensName: ensParam,
      amountDecimal,
      amountAtomic,
      note: sanitizeNote(params.get('note')),
      chainId,
      tokenAddress: null,
      sourceKind: 'eip681_native',
    };
  }

  // 4. Web URL or paidx: link (e.g., https://console.paidx.cc/dashboard/send?to=alice.eth&amount=5)
  if (/^(https?:\/\/|paidx:)/i.test(raw)) {
    try {
      const normalizedUrl = raw.startsWith('paidx:')
        ? `https://paidx.local/${raw.slice('paidx:'.length).replace(/^\/+/, '')}`
        : raw;
      const url = new URL(normalizedUrl);
      const toParam = (url.searchParams.get('to') || url.searchParams.get('address') || '').trim();
      const ensParam = (url.searchParams.get('ens') || '').trim() || null;
      const target = ensParam || toParam;
      if (!target) return null;

      let amountDecimal: string | null = null;
      let amountAtomic: string | null = null;
      const decParam = url.searchParams.get('amount')?.trim();
      if (decParam) {
        const parsed = validateAndParseUsdcAmount(decParam);
        if (parsed.ok) {
          amountDecimal = parsed.clean;
          amountAtomic = parsed.atomic.toString();
        }
      }

      const chainParam = url.searchParams.get('chainId');
      const addr = isAddress(toParam, { strict: false }) ? getAddress(toParam) : null;

      return {
        raw,
        recipient: target,
        address: addr,
        ensName: ensParam || (!addr && target.includes('.') ? target : null),
        amountDecimal,
        amountAtomic,
        note: sanitizeNote(url.searchParams.get('note')),
        chainId: chainParam && /^\d+$/.test(chainParam) ? Number(chainParam) : null,
        tokenAddress: null,
        sourceKind: 'url',
      };
    } catch {
      return null;
    }
  }

  // 5. Bare ENS domain (e.g., alice.eth, bob.base.eth)
  if (!/\s/.test(raw) && raw.includes('.')) {
    return {
      raw,
      recipient: raw,
      address: null,
      ensName: raw,
      amountDecimal: null,
      amountAtomic: null,
      note: null,
      chainId: null,
      tokenAddress: null,
      sourceKind: 'ens',
    };
  }

  return null;
}

/**
 * Generates an EIP-681 URI for receiving USDC on Ethereum Sepolia.
 * When amountUsdcAtomic is omitted, emits a generic EIP-681 address URI
 * (`ethereum:<address>@11155111[?ens=...]`). When provided, emits a strict
 * EIP-681 ERC-20 transfer URI (`ethereum:<usdc>@11155111/transfer?address=...&uint256=...`).
 */
export function buildP2pEip681Uri(params: {
  address: string;
  amountUsdcAtomic?: bigint | null;
  ensName?: string | null;
  note?: string | null;
  chainId?: number;
  tokenAddress?: string;
}): string {
  const checksumRecipient = isAddress(params.address, { strict: false })
    ? getAddress(params.address)
    : params.address;
  const chainId = params.chainId ?? CHAIN_ID;
  const tokenAddress = getAddress(params.tokenAddress ?? PAYMENT_TOKEN_ADDRESS);

  const search = new URLSearchParams();
  if (params.amountUsdcAtomic && params.amountUsdcAtomic > 0n) {
    search.set('address', checksumRecipient);
    search.set('uint256', params.amountUsdcAtomic.toString());
    if (params.ensName?.trim()) search.set('ens', params.ensName.trim());
    const note = sanitizeNote(params.note);
    if (note) search.set('note', note);
    return `ethereum:${tokenAddress}@${chainId}/transfer?${search.toString()}`;
  }

  if (params.ensName?.trim()) search.set('ens', params.ensName.trim());
  const note = sanitizeNote(params.note);
  if (note) search.set('note', note);
  const qs = search.toString();
  return `ethereum:${checksumRecipient}@${chainId}${qs ? `?${qs}` : ''}`;
}
