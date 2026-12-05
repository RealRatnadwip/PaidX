import { isValidHederaAccountId, isValidHederaTokenId } from './client';

export interface HederaConfigValidation {
  valid: boolean;
  missing: string[];
  invalid: string[];
  warnings: string[];
}

/**
 * Validates required Hedera, x402 Facilitator, HCS, and MPC encryption environment variables
 * without ever exposing secret values.
 */
export function validateHederaRuntimeConfig(options?: {
  requireOperator?: boolean;
  requireFacilitator?: boolean;
  requireHcsTopic?: boolean;
  requireMpcKey?: boolean;
  requireMcpSessionSecret?: boolean;
}): HederaConfigValidation {
  const missing: string[] = [];
  const invalid: string[] = [];
  const warnings: string[] = [];

  const reqOp = options?.requireOperator ?? true;
  const reqFac = options?.requireFacilitator ?? true;
  const reqHcs = options?.requireHcsTopic ?? false;
  const reqMpc = options?.requireMpcKey ?? true;
  const reqMcpSecret = options?.requireMcpSessionSecret ?? process.env.NODE_ENV === 'production';

  const opId = process.env.HEDERA_OPERATOR_ID?.trim();
  const opKey = process.env.HEDERA_OPERATOR_KEY?.trim();
  const facUrl = process.env.HEDERA_FACILITATOR_URL?.trim();
  const hcsTopic = process.env.HEDERA_HCS_TOPIC_ID?.trim();
  const mpcKey = process.env.PAIDX_MPC_SERVER_KEY?.trim();
  const mirrorUrl = process.env.HEDERA_MIRROR_NODE_URL?.trim();
  const usdcTokenId = process.env.HEDERA_USDC_TOKEN_ID?.trim();

  if (reqOp) {
    if (!opId) missing.push('HEDERA_OPERATOR_ID');
    else if (opId === '0.0.mock' || !isValidHederaAccountId(opId)) invalid.push('HEDERA_OPERATOR_ID');

    if (!opKey) missing.push('HEDERA_OPERATOR_KEY');
    else if (opKey.length < 32) invalid.push('HEDERA_OPERATOR_KEY');
  }

  if (reqFac) {
    if (!facUrl) missing.push('HEDERA_FACILITATOR_URL');
    else {
      try {
        const parsed = new URL(facUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          invalid.push('HEDERA_FACILITATOR_URL');
        }
      } catch {
        invalid.push('HEDERA_FACILITATOR_URL');
      }
    }
  }

  if (reqHcs) {
    if (!hcsTopic) missing.push('HEDERA_HCS_TOPIC_ID');
    else if (!isValidHederaAccountId(hcsTopic)) invalid.push('HEDERA_HCS_TOPIC_ID');
  } else if (hcsTopic && !isValidHederaAccountId(hcsTopic)) {
    invalid.push('HEDERA_HCS_TOPIC_ID');
  }

  if (reqMpc) {
    if (!mpcKey) missing.push('PAIDX_MPC_SERVER_KEY');
    else if (mpcKey.length < 32) invalid.push('PAIDX_MPC_SERVER_KEY');
  }

  if (mirrorUrl) {
    try {
      const parsed = new URL(mirrorUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        invalid.push('HEDERA_MIRROR_NODE_URL');
      }
    } catch {
      invalid.push('HEDERA_MIRROR_NODE_URL');
    }
  }

  if (usdcTokenId && !isValidHederaTokenId(usdcTokenId)) {
    invalid.push('HEDERA_USDC_TOKEN_ID');
  }

  const mcpSessionSecret = process.env.MCP_SESSION_SECRET?.trim();
  if (reqMcpSecret && !mcpSessionSecret) {
    missing.push('MCP_SESSION_SECRET');
  } else if (!mcpSessionSecret) {
    warnings.push('MCP_SESSION_SECRET is not set; internal /api/mcp/oauth persistence will fail closed.');
  }

  return {
    valid: missing.length === 0 && invalid.length === 0,
    missing,
    invalid,
    warnings,
  };
}

/**
 * Asserts Hedera configuration at a feature boundary and throws an actionable error
 * without leaking any secret material.
 */
export function assertHederaRuntimeConfig(options?: Parameters<typeof validateHederaRuntimeConfig>[0]): void {
  const result = validateHederaRuntimeConfig(options);
  if (!result.valid) {
    const parts: string[] = [];
    if (result.missing.length > 0) parts.push(`Missing: ${result.missing.join(', ')}`);
    if (result.invalid.length > 0) parts.push(`Invalid: ${result.invalid.join(', ')}`);
    throw new Error(`[Hedera Configuration Error] ${parts.join(' | ')}`);
  }
}
