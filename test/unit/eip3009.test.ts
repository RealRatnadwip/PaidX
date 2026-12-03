import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  buildEip3009TypedData,
  DEFAULT_EIP3009_TOKEN_NAME,
  DEFAULT_EIP3009_TOKEN_VERSION,
  generateEip3009Nonce,
  parseEip3009Signature,
  verifyEip3009AuthorizationSignature,
} from '../../dashboard/lib/server/eip3009.ts';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';

const req = createRequire(new URL('../../dashboard/package.json', import.meta.url));
const { domainSeparator, getAddress } = req('viem') as typeof import('../../dashboard/node_modules/viem');
const { privateKeyToAccount } = req('viem/accounts') as typeof import('../../dashboard/node_modules/viem/accounts');

// Verified live against Sepolia Circle USDC (0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238)
const EXPECTED_SEPOLIA_USDC_DOMAIN_SEPARATOR =
  '0xb90e5057db141a932946e64d09ccb7ffc9b00bd79fec26f698d29af0c83320a6';

test('EIP-3009 TransferWithAuthorization Typed Data & Signatures', async (t) => {
  const testAccount = privateKeyToAccount(
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
  );
  const recipient = getAddress('0x70997970c51812dc3a010c7d01b50e0d17dc79c8');
  const domain = {
    name: DEFAULT_EIP3009_TOKEN_NAME,
    version: DEFAULT_EIP3009_TOKEN_VERSION,
    chainId: BigInt(CHAIN_ID),
    verifyingContract: getAddress(PAYMENT_TOKEN_ADDRESS),
  };

  await t.test('matches live on-chain Sepolia USDC DOMAIN_SEPARATOR', () => {
    const computed = domainSeparator({
      domain: {
        name: domain.name,
        version: domain.version,
        chainId: Number(domain.chainId),
        verifyingContract: domain.verifyingContract,
      },
    });
    assert.equal(computed.toLowerCase(), EXPECTED_SEPOLIA_USDC_DOMAIN_SEPARATOR);
  });

  await t.test('signs, extracts (v, r, s), and verifies valid EIP-3009 authorization', async () => {
    const nonce = generateEip3009Nonce();
    const now = 1_800_000_000n;
    const validAfter = now - 30n;
    const validBefore = now + 300n;
    const value = 15_000_000n; // 15 USDC

    const typedData = buildEip3009TypedData({
      domain,
      from: testAccount.address,
      to: recipient,
      value,
      validAfter,
      validBefore,
      nonce,
    });

    const signature = await testAccount.signTypedData({
      domain: typedData.domain,
      types: typedData.types,
      primaryType: typedData.primaryType,
      message: {
        from: testAccount.address,
        to: recipient,
        value,
        validAfter,
        validBefore,
        nonce,
      },
    });

    const sigParts = parseEip3009Signature(signature);
    assert.ok(sigParts.v === 27 || sigParts.v === 28);
    assert.equal(sigParts.r.length, 66);
    assert.equal(sigParts.s.length, 66);

    const verified = await verifyEip3009AuthorizationSignature({
      domain,
      message: {
        from: testAccount.address,
        to: recipient,
        value,
        validAfter,
        validBefore,
        nonce,
      },
      signature,
      expectedFrom: testAccount.address,
      expectedTo: recipient,
      expectedValue: value,
      nowSeconds: now,
    });

    assert.equal(verified.ok, true);
  });

  await t.test('rejects expired window, tampered amount, and wrong recipient', async () => {
    const nonce = generateEip3009Nonce();
    const now = 1_800_000_000n;
    const validAfter = now - 30n;
    const validBefore = now + 300n;
    const value = 10_000_000n;

    const signature = await testAccount.signTypedData({
      domain: {
        name: domain.name,
        version: domain.version,
        chainId: Number(domain.chainId),
        verifyingContract: domain.verifyingContract,
      },
      types: {
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      message: {
        from: testAccount.address,
        to: recipient,
        value,
        validAfter,
        validBefore,
        nonce,
      },
    });

    const expired = await verifyEip3009AuthorizationSignature({
      domain,
      message: { from: testAccount.address, to: recipient, value, validAfter, validBefore, nonce },
      signature,
      expectedFrom: testAccount.address,
      expectedTo: recipient,
      expectedValue: value,
      nowSeconds: validBefore + 1n,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.code, 'AUTH_EXPIRED');

    const tamperedValue = await verifyEip3009AuthorizationSignature({
      domain,
      message: { from: testAccount.address, to: recipient, value: 99_000_000n, validAfter, validBefore, nonce },
      signature,
      expectedFrom: testAccount.address,
      expectedTo: recipient,
      expectedValue: 10_000_000n,
      nowSeconds: now,
    });
    assert.equal(tamperedValue.ok, false);

    const wrongSignerSig = await verifyEip3009AuthorizationSignature({
      domain,
      message: { from: recipient, to: testAccount.address, value, validAfter, validBefore, nonce },
      signature,
      expectedFrom: recipient,
      expectedTo: testAccount.address,
      expectedValue: value,
      nowSeconds: now,
    });
    assert.equal(wrongSignerSig.ok, false);
  });
});
