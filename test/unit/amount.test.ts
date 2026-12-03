import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatUsdcAtomic,
  formatUsdcDisplay,
  validateAndParseUsdcAmount,
} from '../../dashboard/lib/amount.ts';
import { buildP2pEip681Uri, parsePaymentQrPayload } from '../../dashboard/lib/p2p/qr.ts';
import { PAYMENT_TOKEN_ADDRESS } from '../../dashboard/lib/base.ts';

test('P2P Amount Validation & Fixed-Point Parsing', async (t) => {
  await t.test('parses valid integer and 6-decimal USDC strings exactly', () => {
    const a = validateAndParseUsdcAmount('12.5');
    assert.equal(a.ok, true);
    if (a.ok) assert.equal(a.atomic, 12_500_000n);

    const min = validateAndParseUsdcAmount('0.000001');
    assert.equal(min.ok, true);
    if (min.ok) assert.equal(min.atomic, 1n);

    const whole = validateAndParseUsdcAmount('100');
    assert.equal(whole.ok, true);
    if (whole.ok) assert.equal(whole.atomic, 100_000_000n);
  });

  await t.test('rejects zero, negative, scientific notation, and >6 decimals', () => {
    for (const bad of ['0', '0.0', '0.000000', '-5', '1e-5', '0.0000001', '.5', '5.', '$10', '1,000']) {
      const res = validateAndParseUsdcAmount(bad);
      assert.equal(res.ok, false, `Expected "${bad}" to fail validation`);
    }
  });

  await t.test('formats atomic units losslessly', () => {
    assert.equal(formatUsdcAtomic(12_500_000n), '12.5');
    assert.equal(formatUsdcAtomic('1'), '0.000001');
    assert.equal(formatUsdcDisplay(12_000_000n), '12.00');
    assert.equal(formatUsdcDisplay(12_500_000n), '12.50');
    assert.equal(formatUsdcDisplay(12_345_678n), '12.345678');
  });
});

test('P2P EIP-681 & QR Payload Parser/Builder', async (t) => {
  const sampleRecipient = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';

  await t.test('round-trips EIP-681 ERC-20 USDC URI cleanly', () => {
    const uri = buildP2pEip681Uri({
      address: sampleRecipient,
      amountUsdcAtomic: 25_750_000n,
      ensName: 'alice.eth',
      note: 'Dinner split',
    });

    const parsed = parsePaymentQrPayload(uri);
    assert.ok(parsed);
    assert.equal(parsed.sourceKind, 'eip681_erc20');
    assert.equal(parsed.address?.toLowerCase(), sampleRecipient);
    assert.equal(parsed.ensName, 'alice.eth');
    assert.equal(parsed.amountDecimal, '25.75');
    assert.equal(parsed.amountAtomic, '25750000');
    assert.equal(parsed.note, 'Dinner split');
    assert.equal(parsed.chainId, 11155111);
  });

  await t.test('builds static Receive EIP-681 address URI without amount', () => {
    const uri = buildP2pEip681Uri({
      address: sampleRecipient,
      ensName: 'bob.base.eth',
    });

    const parsed = parsePaymentQrPayload(uri);
    assert.ok(parsed);
    assert.equal(parsed.sourceKind, 'eip681_native');
    assert.equal(parsed.address?.toLowerCase(), sampleRecipient);
    assert.equal(parsed.ensName, 'bob.base.eth');
    assert.equal(parsed.amountDecimal, null);
    assert.equal(parsed.chainId, 11155111);
  });

  await t.test('does not mistake native ETH wei value=1e18 for USDC', () => {
    const parsed = parsePaymentQrPayload(`ethereum:${sampleRecipient}@11155111?value=1000000000000000000`);
    assert.ok(parsed);
    assert.equal(parsed.address?.toLowerCase(), sampleRecipient);
    assert.equal(parsed.amountDecimal, null);
  });

  await t.test('ignores uint256 on non-USDC token contracts', () => {
    const parsed = parsePaymentQrPayload(
      `ethereum:0x1111111111111111111111111111111111111111@11155111/transfer?address=${sampleRecipient}&uint256=5000000`
    );
    assert.ok(parsed);
    assert.equal(parsed.amountDecimal, null);
    assert.notEqual(parsed.tokenAddress?.toLowerCase(), PAYMENT_TOKEN_ADDRESS.toLowerCase());
  });
});
