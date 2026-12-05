import 'server-only';
import {
  AccountUpdateTransaction,
  AccountId,
  KeyList,
  PublicKey,
  TransactionId,
  Client,
} from '@hiero-ledger/sdk';
import {
  defaultMpcEngine,
  defaultMpcSigner,
  type MpcThresholdKey,
  type MpcShare,
} from './mpcSigner';
import { getMirrorAccount, getHashScanTxUrl } from '../mirrorNode';
import { keyStructureMatches, type MirrorKeyNode } from './delegatedSigner';
import { getHederaClient } from '../client';

export interface MpcEnrollmentRequest {
  userId: string;
  accountId: string;
  evmAddress: string;
  curve?: 'secp256k1' | 'ed25519';
}

export interface PreparedAccountUpdate {
  accountId: string;
  transactionBytesBase64: string;
  transactionId: string;
  mpcPublicKeyHex: string;
  existingKeyType: string;
  proposedKeyStructure: {
    type: string;
    threshold: number;
    keys: Array<{ type: string; key: string }>;
  };
  recoveryNotice: string;
}

export interface MpcEnrollmentResult {
  success: boolean;
  accountId: string;
  mpcPublicKeyHex: string;
  userRecoveryShare: MpcShare;
  onChainVerified: boolean;
  status?: 'verified' | 'failed' | 'uncertain';
  transactionId?: string;
  hashScanUrl?: string;
  error?: string;
}

export type MpcEnrollmentExecutor = (
  tx: AccountUpdateTransaction,
  accountId: string
) => Promise<{ transactionId: string; receiptStatus: string }>;

let testEnrollmentExecutor: MpcEnrollmentExecutor | null = null;
const submittedEnrollmentTxIds = new Set<string>();

export function setTestMpcEnrollmentExecutor(executor: MpcEnrollmentExecutor | null): void {
  testEnrollmentExecutor = executor;
}

export function clearSubmittedEnrollmentTxIds(): void {
  submittedEnrollmentTxIds.clear();
}

/**
 * Prepares the Hedera AccountUpdateTransaction required to authorize MPC signing
 * without replacing the user's existing MetaMask key.
 *
 * Configures a native Hedera ThresholdKey (threshold: 1) containing:
 *   [User's Existing MetaMask Key, MPC Threshold Public Key]
 */
export async function prepareMpcAccountAuthorization({
  accountId,
  evmAddress,
  curve = 'secp256k1',
}: {
  accountId: string;
  evmAddress: string;
  curve?: 'secp256k1' | 'ed25519';
}): Promise<{
  thresholdKey: MpcThresholdKey;
  preparedUpdate: PreparedAccountUpdate;
}> {
  const cleanId = accountId.trim();

  // 1. Verify account exists on Mirror Node and retrieve current key
  const mirrorAccount = await getMirrorAccount(cleanId);
  if (!mirrorAccount) {
    throw new Error(`Hedera account "${cleanId}" not found on Hedera network.`);
  }
  if (mirrorAccount.deleted) {
    throw new Error(`Hedera account "${cleanId}" is marked as deleted on Mirror Node.`);
  }
  if (!mirrorAccount.key || !mirrorAccount.key.key) {
    throw new Error(`Hedera account "${cleanId}" has no valid leaf key registered.`);
  }

  // 2. Resolve existing user public key
  const existingKeyStr = mirrorAccount.key.key.trim();
  const existingKey = existingKeyStr.startsWith('0x')
    ? PublicKey.fromStringECDSA(existingKeyStr)
    : PublicKey.fromString(existingKeyStr);

  // 3. Generate MPC Threshold Key (2-of-3 DKG)
  const thresholdKey = defaultMpcEngine.generateThresholdKey(cleanId, curve);
  const mpcPublicKey =
    thresholdKey.curve === 'secp256k1'
      ? PublicKey.fromStringECDSA('0x' + thresholdKey.publicKeyHex)
      : PublicKey.fromStringED25519(thresholdKey.publicKeyHex);

  // 4. Construct Hedera KeyList with threshold 1 (User Key OR MPC Key)
  const thresholdKeyList = new KeyList([existingKey, mpcPublicKey], 1);

  // 5. Build explicit AccountUpdateTransaction
  const tx = new AccountUpdateTransaction()
    .setAccountId(AccountId.fromString(cleanId))
    .setTransactionId(TransactionId.generate(AccountId.fromString(cleanId)))
    .setNodeAccountIds([AccountId.fromString('0.0.3')])
    .setKey(thresholdKeyList)
    .freeze();

  const txBytes = tx.toBytes();
  const txBytesBase64 = Buffer.from(txBytes).toString('base64');
  const txIdStr = tx.transactionId?.toString() || '';

  const preparedUpdate: PreparedAccountUpdate = {
    accountId: cleanId,
    transactionBytesBase64: txBytesBase64,
    transactionId: txIdStr,
    mpcPublicKeyHex: thresholdKey.publicKeyHex,
    existingKeyType: mirrorAccount.key._type || 'ECDSA_SECP256K1',
    proposedKeyStructure: {
      type: 'ThresholdKey',
      threshold: 1,
      keys: [
        { type: mirrorAccount.key._type || 'ECDSA_SECP256K1', key: existingKeyStr },
        { type: curve === 'secp256k1' ? 'ECDSA_SECP256K1' : 'ED25519', key: thresholdKey.publicKeyHex },
      ],
    },
    recoveryNotice:
      'Your existing MetaMask key is preserved with threshold 1. You retain unilateral control to sign, update, or revoke this account directly via MetaMask at any time.',
  };

  return { thresholdKey, preparedUpdate };
}

/**
 * Completes MPC enrollment after obtaining explicit user authorization and signatures.
 * Submits AccountUpdateTransaction to Hedera, verifies receipt status, and independently
 * confirms on Mirror Node that BOTH the user's original key and MPC key are authorized
 * before persisting active MPC credentials.
 */
export async function finalizeMpcAccountAuthorization({
  thresholdKey,
  userSignatureHex,
  preparedUpdate,
  clientOverride,
  userId,
  walletId,
}: {
  thresholdKey: MpcThresholdKey;
  userSignatureHex?: string;
  preparedUpdate: PreparedAccountUpdate;
  clientOverride?: Client;
  userId?: string;
  walletId?: string;
}): Promise<MpcEnrollmentResult> {
  const cleanId = thresholdKey.accountId.trim();
  const txIdStr = preparedUpdate.transactionId;
  const hashScanUrl = getHashScanTxUrl(txIdStr);

  // Prevent duplicate submission of the same prepared transaction
  if (txIdStr && submittedEnrollmentTxIds.has(txIdStr)) {
    return {
      success: false,
      accountId: cleanId,
      mpcPublicKeyHex: thresholdKey.publicKeyHex,
      userRecoveryShare: thresholdKey.userRecoveryShare,
      onChainVerified: false,
      status: 'failed',
      transactionId: txIdStr,
      hashScanUrl,
      error: `Duplicate submission rejected for AccountUpdateTransaction "${txIdStr}".`,
    };
  }

  // 1. Re-instantiate transaction from prepared bytes
  const txBytes = Buffer.from(preparedUpdate.transactionBytesBase64, 'base64');
  const tx = AccountUpdateTransaction.fromBytes(txBytes) as AccountUpdateTransaction;

  // 2. Co-sign with MPC Threshold Signer (Share 1 + Share 2)
  const mpcPublicKey =
    thresholdKey.curve === 'secp256k1'
      ? PublicKey.fromStringECDSA('0x' + thresholdKey.publicKeyHex)
      : PublicKey.fromStringED25519(thresholdKey.publicKeyHex);

  await tx.signWith(mpcPublicKey, async (bytes: Uint8Array) => {
    return defaultMpcEngine.signThreshold(thresholdKey, bytes, thresholdKey.agentSessionShare);
  });

  // 3. Attach user signature if provided (e.g. from MetaMask)
  if (userSignatureHex) {
    const mirrorBefore = await getMirrorAccount(cleanId);
    const originalKeyStr =
      mirrorBefore?.key?.key?.trim() || preparedUpdate.proposedKeyStructure?.keys?.[0]?.key?.trim();
    if (originalKeyStr) {
      const userPublicKey = originalKeyStr.startsWith('0x')
        ? PublicKey.fromStringECDSA(originalKeyStr)
        : PublicKey.fromString(originalKeyStr);

      const userSigBytes = Buffer.from(userSignatureHex.replace(/^0x/, ''), 'hex');
      tx.addSignature(userPublicKey, userSigBytes);
    }
  }

  // 4. Submit AccountUpdateTransaction to Hedera Network (Fail closed if unconfigured)
  let submittedTxId = txIdStr;
  let receiptStatus = '';

  if (testEnrollmentExecutor) {
    if (txIdStr) submittedEnrollmentTxIds.add(txIdStr);
    try {
      const execRes = await testEnrollmentExecutor(tx, cleanId);
      submittedTxId = execRes.transactionId || txIdStr;
      receiptStatus = execRes.receiptStatus;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAmbiguous = /timeout|timed out|network|econnreset|etimedout|unavailable/i.test(msg);
      if (!isAmbiguous && txIdStr) submittedEnrollmentTxIds.delete(txIdStr);
      return {
        success: false,
        accountId: cleanId,
        mpcPublicKeyHex: thresholdKey.publicKeyHex,
        userRecoveryShare: thresholdKey.userRecoveryShare,
        onChainVerified: false,
        status: isAmbiguous ? 'uncertain' : 'failed',
        transactionId: submittedTxId,
        hashScanUrl: getHashScanTxUrl(submittedTxId),
        error: `Hedera AccountUpdateTransaction submission failed: ${msg}`,
      };
    }
  } else {
    const hasOperator = Boolean(process.env.HEDERA_OPERATOR_ID && process.env.HEDERA_OPERATOR_KEY);
    if (!clientOverride && !hasOperator) {
      return {
        success: false,
        accountId: cleanId,
        mpcPublicKeyHex: thresholdKey.publicKeyHex,
        userRecoveryShare: thresholdKey.userRecoveryShare,
        onChainVerified: false,
        status: 'failed',
        transactionId: txIdStr,
        hashScanUrl,
        error:
          '[MPC Enrollment Error] Hedera operator credentials (HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY) or clientOverride are required to submit AccountUpdateTransaction.',
      };
    }

    if (txIdStr) submittedEnrollmentTxIds.add(txIdStr);
    try {
      const client = clientOverride || getHederaClient();
      const response = await tx.execute(client);
      submittedTxId = response.transactionId?.toString() || txIdStr;
      const receipt = await response.getReceipt(client);
      receiptStatus = receipt.status.toString();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAmbiguous = /timeout|timed out|network|econnreset|etimedout|unavailable|busy/i.test(msg);
      if (!isAmbiguous && txIdStr) submittedEnrollmentTxIds.delete(txIdStr);
      return {
        success: false,
        accountId: cleanId,
        mpcPublicKeyHex: thresholdKey.publicKeyHex,
        userRecoveryShare: thresholdKey.userRecoveryShare,
        onChainVerified: false,
        status: isAmbiguous ? 'uncertain' : 'failed',
        transactionId: submittedTxId,
        hashScanUrl: getHashScanTxUrl(submittedTxId),
        error: `AccountUpdateTransaction execution failed: ${msg}`,
      };
    }
  }

  if (receiptStatus !== 'SUCCESS') {
    return {
      success: false,
      accountId: cleanId,
      mpcPublicKeyHex: thresholdKey.publicKeyHex,
      userRecoveryShare: thresholdKey.userRecoveryShare,
      onChainVerified: false,
      status: 'failed',
      transactionId: submittedTxId,
      hashScanUrl: getHashScanTxUrl(submittedTxId),
      error: `AccountUpdateTransaction rejected on-chain with status "${receiptStatus}".`,
    };
  }

  // 5. Independent Mirror Node Verification: confirm BOTH MPC key AND preserved original user key
  let mirrorAfter = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      mirrorAfter = await getMirrorAccount(cleanId);
      if (mirrorAfter?.key && keyStructureMatches(mirrorAfter.key as MirrorKeyNode, mpcPublicKey)) {
        break;
      }
    } catch {}
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  if (!mirrorAfter || mirrorAfter.deleted || !mirrorAfter.key) {
    return {
      success: false,
      accountId: cleanId,
      mpcPublicKeyHex: thresholdKey.publicKeyHex,
      userRecoveryShare: thresholdKey.userRecoveryShare,
      onChainVerified: false,
      status: 'uncertain',
      transactionId: submittedTxId,
      hashScanUrl: getHashScanTxUrl(submittedTxId),
      error: `Mirror Node verification failed: could not confirm updated key structure for "${cleanId}".`,
    };
  }

  const mpcKeyConfirmed = keyStructureMatches(mirrorAfter.key as MirrorKeyNode, mpcPublicKey);
  if (!mpcKeyConfirmed) {
    return {
      success: false,
      accountId: cleanId,
      mpcPublicKeyHex: thresholdKey.publicKeyHex,
      userRecoveryShare: thresholdKey.userRecoveryShare,
      onChainVerified: false,
      status: 'failed',
      transactionId: submittedTxId,
      hashScanUrl: getHashScanTxUrl(submittedTxId),
      error: `Mirror Node verification failed: MPC threshold public key is not present in on-chain key structure for "${cleanId}".`,
    };
  }

  const originalUserKeyStr = preparedUpdate.proposedKeyStructure?.keys?.[0]?.key?.trim();
  if (originalUserKeyStr) {
    const origPub = originalUserKeyStr.startsWith('0x')
      ? PublicKey.fromStringECDSA(originalUserKeyStr)
      : PublicKey.fromString(originalUserKeyStr);
    const userKeyPreserved = keyStructureMatches(mirrorAfter.key as MirrorKeyNode, origPub);
    if (!userKeyPreserved) {
      return {
        success: false,
        accountId: cleanId,
        mpcPublicKeyHex: thresholdKey.publicKeyHex,
        userRecoveryShare: thresholdKey.userRecoveryShare,
        onChainVerified: false,
        status: 'failed',
        transactionId: submittedTxId,
        hashScanUrl: getHashScanTxUrl(submittedTxId),
        error: `Safety violation: User's original MetaMask key was not preserved in on-chain key structure for "${cleanId}".`,
      };
    }
  }

  // 6. Persist verified MPC key in PostgreSQL & warm cache ONLY after on-chain confirmation
  await defaultMpcSigner.persistMpcKey(thresholdKey, { userId, walletId });

  return {
    success: true,
    accountId: cleanId,
    mpcPublicKeyHex: thresholdKey.publicKeyHex,
    userRecoveryShare: thresholdKey.userRecoveryShare,
    onChainVerified: true,
    status: 'verified',
    transactionId: submittedTxId,
    hashScanUrl: getHashScanTxUrl(submittedTxId),
  };
}
