import test from 'node:test';
import assert from 'node:assert';
import { PrivateKey, AccountId, TokenId, TransferTransaction, Hbar } from '@hiero-ledger/sdk';
import {
  validateTransactionBytesAgainstRequirements,
  checkFacilitatorCapabilities,
  normalizeSupportedCapabilities,
  setTestFacilitatorMock,
  verifyPaymentPayload,
  settlePaymentPayload,
} from '../../dashboard/lib/hedera/x402/facilitator.ts';
import {
  buildTransferTransaction,
  assertAuthorizedTransactionPayer,
} from '../../dashboard/lib/hedera/hts.ts';
import { setTestMirrorMock, pollTransactionConsensus } from '../../dashboard/lib/hedera/mirrorNode.ts';
import { closeHederaClient } from '../../dashboard/lib/hedera/client.ts';
import type { X402PaymentRequirements, X402PaymentPayload } from '../../dashboard/lib/hedera/types.ts';

test('Phase 3 / Test Cases 11, 12, 13, 19: x402 Protocol, Verification, Settlement & Mirror Node', async (t) => {
  const payerAccountId = '0.0.123456';
  const recipientAccountId = '0.0.654321';
  const assetId = '0.0.5449156'; // USDC Token
  const requiredAmount = '5000000'; // 5 USDC
  const testKey = PrivateKey.generateED25519();

  const validRequirements: X402PaymentRequirements = {
    scheme: 'exact',
    network: 'hedera:testnet',
    amount: requiredAmount,
    asset: assetId,
    payTo: recipientAccountId,
    maxTimeoutSeconds: 180,
  };

  function createSignedPayload(tx: TransferTransaction): X402PaymentPayload {
    testKey.signTransaction(tx);
    return {
      scheme: 'exact',
      network: 'hedera:testnet',
      transactionBytes: Buffer.from(tx.toBytes()).toString('base64'),
    };
  }

  t.afterEach(() => {
    setTestFacilitatorMock(null);
    setTestMirrorMock(null);
  });

  t.after(() => {
    closeHederaClient();
  });

  await t.test('Test Case 11: verifies valid payload matching exact requirements', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: requiredAmount,
    });

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.details?.payer, payerAccountId);
    assert.strictEqual(result.details?.recipient, recipientAccountId);
    assert.strictEqual(result.details?.amount, requiredAmount);
  });

  await t.test('Test Case 11: rejects unsigned payload (fails closed on missing signature structure)', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: requiredAmount,
    });

    const payload: X402PaymentPayload = {
      scheme: 'exact',
      network: 'hedera:testnet',
      transactionBytes: Buffer.from(tx.toBytes()).toString('base64'), // NOT signed
    };

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /No cryptographic signatures/i);
  });

  await t.test('Test Case 11: rejects payload with amount mismatch (greater amount)', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: '6000000', // 6 USDC instead of 5
    });

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /Exact amount mismatch/i);
  });

  await t.test('Test Case 11: rejects payload with amount mismatch (lesser amount)', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: '4000000', // 4 USDC instead of 5
    });

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /Exact amount mismatch/i);
  });

  await t.test('Test Case 11: rejects payload with wrong recipient', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId: '0.0.999999', // Wrong recipient
      assetId,
      atomicAmount: requiredAmount,
    });

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /no transfer of token/i);
  });

  await t.test('Test Case 11: rejects payload with wrong asset', () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId: '0.0.777777', // Different token
      atomicAmount: requiredAmount,
    });

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /does not transfer required token asset/i);
  });

  await t.test('Security Zero-Tolerance: rejects extra transfers to third-party accounts', () => {
    const tx = new TransferTransaction();
    const payer = AccountId.fromString(payerAccountId);
    const rec = AccountId.fromString(recipientAccountId);
    const hacker = AccountId.fromString('0.0.666666');
    const token = TokenId.fromString(assetId);

    // Adds unauthorized 3rd party transfer
    tx.setTransactionId(require('@hiero-ledger/sdk').TransactionId.generate(payer));
    tx.addTokenTransfer(token, payer, -6000000n);
    tx.addTokenTransfer(token, rec, 5000000n);
    tx.addTokenTransfer(token, hacker, 1000000n); // Extra unauthorized transfer!
    tx.setNodeAccountIds([AccountId.fromString('0.0.3')]);
    tx.freeze();

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /Expected exactly 2 token transfer entries/i);
  });

  await t.test('Security Zero-Tolerance: rejects unauthorized HBAR transfer inside token payment', () => {
    const payer = AccountId.fromString(payerAccountId);
    const rec = AccountId.fromString(recipientAccountId);
    const token = TokenId.fromString(assetId);

    const tx = new TransferTransaction()
      .setTransactionId(require('@hiero-ledger/sdk').TransactionId.generate(payer))
      .addTokenTransfer(token, payer, -5000000n)
      .addTokenTransfer(token, rec, 5000000n)
      .addHbarTransfer(payer, Hbar.fromTinybars(-100))
      .addHbarTransfer(AccountId.fromString('0.0.666666'), Hbar.fromTinybars(100))
      .setNodeAccountIds([AccountId.fromString('0.0.3')])
      .freeze();

    const payload = createSignedPayload(tx);

    const result = validateTransactionBytesAgainstRequirements(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /unauthorized HBAR transfers in a token payment/i);
  });

  await t.test('Facilitator Capabilities: rejects unsupported network, scheme, or asset', async () => {
    setTestFacilitatorMock({
      supported: async () => ({
        networks: ['hedera:mainnet'], // Only mainnet supported
        schemes: ['exact'],
        assets: ['0.0.5449156'],
        methods: ['cryptoTransfer'],
      }),
    });

    await assert.rejects(
      async () => {
        await checkFacilitatorCapabilities(undefined, {
          network: 'hedera:testnet', // Requests testnet
          scheme: 'exact',
          asset: '0.0.5449156',
        });
      },
      /does not support network "hedera:testnet"/i
    );
  });

  await t.test('Facilitator Verification: requires facilitator response valid === true', async () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: requiredAmount,
    });
    const payload = createSignedPayload(tx);

    setTestFacilitatorMock({
      verify: async () => ({
        valid: false,
        error: 'Facilitator rejected: Signature verification failed on facilitator node',
      }),
    });

    const result = await verifyPaymentPayload(payload, validRequirements);
    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /Signature verification failed/i);
  });

  await t.test('Facilitator Verification: FAILS CLOSED when facilitator is unavailable', async () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: requiredAmount,
    });
    const payload = createSignedPayload(tx);

    // Clear facilitator URL to simulate missing facilitator
    const prevUrl = process.env.HEDERA_FACILITATOR_URL;
    delete process.env.HEDERA_FACILITATOR_URL;

    try {
      const result = await verifyPaymentPayload(payload, validRequirements);
      assert.strictEqual(result.valid, false);
      assert.match(result.error || '', /facilitator is required/i);
    } finally {
      if (prevUrl) process.env.HEDERA_FACILITATOR_URL = prevUrl;
    }
  });

  await t.test('Facilitator Settlement: captures network timeouts without fake settlement', async () => {
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId,
      atomicAmount: requiredAmount,
    });
    const payload = createSignedPayload(tx);

    setTestFacilitatorMock({
      settle: async () => ({
        success: false,
        error: 'Facilitator settlement network error: fetch failed ETIMEDOUT',
      }),
    });

    const result = await settlePaymentPayload(payload, validRequirements);
    assert.strictEqual(result.success, false);
    assert.match(result.error || '', /network error.*ETIMEDOUT/i);
  });

  await t.test('Mirror Node Polling: polls and returns transaction when SUCCESS reached', async () => {
    const expectedTxId = `${payerAccountId}@1700000000.123456789`;

    setTestMirrorMock({
      getTransaction: async (txId) => {
        if (txId === expectedTxId) {
          return {
            transaction_id: expectedTxId,
            consensus_timestamp: '1700000000.123456789',
            result: 'SUCCESS',
            charged_tx_fee: 100000,
            transfers: [],
            token_transfers: [
              { token_id: assetId, account: recipientAccountId, amount: 5000000 },
              { token_id: assetId, account: payerAccountId, amount: -5000000 },
            ],
          };
        }
        return null;
      },
    });

    const tx = await pollTransactionConsensus(expectedTxId, 2, 50);
    assert.ok(tx);
    assert.strictEqual(tx.result, 'SUCCESS');
    assert.strictEqual(tx.transaction_id, expectedTxId);
  });

  await t.test('Mirror Node Polling: returns null when transaction not yet indexed', async () => {
    setTestMirrorMock({
      getTransaction: async () => null,
    });

    const tx = await pollTransactionConsensus('0.0.123456@9999999999.000000000', 2, 50);
    assert.strictEqual(tx, null);
  });

  await t.test('x402 v2 /supported: parses kinds + signers schema and extracts Hedera feePayer', async () => {
    const x402V2Supported = {
      kinds: [
        { x402Version: 2, scheme: 'upto', network: 'eip155:84532', extra: { facilitatorAddress: '0xabc' } },
        { x402Version: 2, scheme: 'exact', network: 'hedera:testnet', extra: { feePayer: '0.0.9185802' } },
      ],
      extensions: ['builder-code'],
      signers: {
        'hedera:*': ['0.0.9185802'],
      },
    };

    const parsed = normalizeSupportedCapabilities(x402V2Supported, {
      network: 'hedera:testnet',
      scheme: 'exact',
      asset: '0.0.0',
    });

    assert.ok(parsed.networks.includes('hedera:testnet'));
    assert.deepStrictEqual(parsed.schemes, ['exact']);
    assert.deepStrictEqual(parsed.assets, ['*']);
    assert.strictEqual(parsed.feePayerAccount, '0.0.9185802');

    // Fails closed if required network is missing or kinds is empty
    const emptyParsed = normalizeSupportedCapabilities({ kinds: [] }, { network: 'hedera:testnet' });
    assert.deepStrictEqual(emptyParsed.networks, []);
  });

  await t.test('x402 v2 Fee-Sponsored Transaction: uses feePayerAccountId in TransactionId while validating debit payer', () => {
    const feePayerAccountId = '0.0.9185802';
    const tx = buildTransferTransaction({
      payerAccountId,
      recipientAccountId,
      assetId: '0.0.0',
      atomicAmount: '500000000',
      feePayerAccountId,
    });

    assert.strictEqual(tx.transactionId?.accountId?.toString(), feePayerAccountId);

    // Authorized signer check allows fee-sponsored txId when debit payer matches authorized account
    assert.doesNotThrow(() => {
      assertAuthorizedTransactionPayer(tx, payerAccountId, '[Security Exception]');
    });

    // Rejects signing if debit payer does not match authorized account
    assert.throws(
      () => assertAuthorizedTransactionPayer(tx, '0.0.777777', '[Security Exception]'),
      /Transaction payer mismatch/i
    );

    const payload = createSignedPayload(tx);
    const hbarReqs: X402PaymentRequirements = {
      scheme: 'exact',
      network: 'hedera:testnet',
      amount: '500000000',
      asset: '0.0.0',
      payTo: recipientAccountId,
      maxTimeoutSeconds: 180,
      extra: { feePayer: feePayerAccountId },
    };

    const validation = validateTransactionBytesAgainstRequirements(payload, hbarReqs);
    assert.strictEqual(validation.valid, true);
    assert.strictEqual(validation.details?.payer, payerAccountId);

    // Rejects unexpected fee payer in transactionId
    const mismatchReqs: X402PaymentRequirements = {
      ...hbarReqs,
      extra: { feePayer: '0.0.9999999' },
    };
    const mismatch = validateTransactionBytesAgainstRequirements(payload, mismatchReqs);
    assert.strictEqual(mismatch.valid, false);
    assert.match(mismatch.error || '', /fee payer mismatch/i);
  });

  await t.test('x402 v2 HTTP Wire Format: /supported, /verify, and /settle interoperate with x402.org schema', async () => {
    const feePayerAccountId = '0.0.9185802';
    const prevUrl = process.env.HEDERA_FACILITATOR_URL;
    const prevFetch = globalThis.fetch;
    process.env.HEDERA_FACILITATOR_URL = 'https://mock-x402.example/facilitator';

    const recordedCalls: Array<{ url: string; body?: any }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      recordedCalls.push({ url, body: parsedBody });

      if (url.endsWith('/supported')) {
        return new Response(
          JSON.stringify({
            kinds: [
              { x402Version: 2, scheme: 'exact', network: 'hedera:testnet', extra: { feePayer: feePayerAccountId } },
            ],
            signers: { 'hedera:*': [feePayerAccountId] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/verify')) {
        return new Response(
          JSON.stringify({ isValid: true, payer: payerAccountId }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/settle')) {
        return new Response(
          JSON.stringify({
            success: true,
            transaction: `${feePayerAccountId}@1700000000.123456789`,
            network: 'hedera:testnet',
            payer: payerAccountId,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    try {
      const caps = await checkFacilitatorCapabilities(undefined, {
        network: 'hedera:testnet',
        scheme: 'exact',
        asset: '0.0.0',
      });
      assert.strictEqual(caps.feePayerAccount, feePayerAccountId);

      const tx = buildTransferTransaction({
        payerAccountId,
        recipientAccountId,
        assetId: '0.0.0',
        atomicAmount: '500000000',
        feePayerAccountId,
      });
      const payload = createSignedPayload(tx);
      const reqs: X402PaymentRequirements = {
        scheme: 'exact',
        network: 'hedera:testnet',
        amount: '500000000',
        asset: '0.0.0',
        payTo: recipientAccountId,
        maxTimeoutSeconds: 180,
        extra: { feePayer: feePayerAccountId },
      };

      const verifyRes = await verifyPaymentPayload(payload, reqs);
      assert.strictEqual(verifyRes.valid, true);

      const settleRes = await settlePaymentPayload(payload, reqs);
      assert.strictEqual(settleRes.success, true);
      assert.strictEqual(settleRes.transactionId, `${feePayerAccountId}@1700000000.123456789`);

      const verifyCall = recordedCalls.find((c) => c.url.endsWith('/verify'));
      assert.strictEqual(verifyCall?.body?.x402Version, 2);
      assert.strictEqual(verifyCall?.body?.paymentPayload?.x402Version, 2);
      assert.strictEqual(verifyCall?.body?.paymentPayload?.payload?.transaction, payload.transactionBytes);
      assert.deepStrictEqual(verifyCall?.body?.paymentRequirements, reqs);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevUrl !== undefined) process.env.HEDERA_FACILITATOR_URL = prevUrl;
      else delete process.env.HEDERA_FACILITATOR_URL;
    }
  });
});
