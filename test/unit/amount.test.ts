import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatUsdcAtomic,
  formatUsdcDisplay,
  validateAndParseUsdcAmount,
} from '../../dashboard/lib/amount.ts';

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
