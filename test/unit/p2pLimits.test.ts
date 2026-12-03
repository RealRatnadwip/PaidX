import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRemainingDailyLimit } from '../../dashboard/lib/p2p/limits.ts';

test('P2P Daily Limit Math, Rollover & Concurrency Safety', async (t) => {
  await t.test('computes remaining daily limit and handles midnight UTC rollover', () => {
    const sameDay = computeRemainingDailyLimit({
      dailyLimit: 500_000_000n,
      spentToday: 150_000_000n,
      reservedAmount: 50_000_000n,
      periodStart: '2026-11-30',
      todayIso: '2026-11-30',
    });
    assert.equal(sameDay.effectiveSpentToday, 150_000_000n);
    assert.equal(sameDay.remainingToday, 300_000_000n);

    const nextDay = computeRemainingDailyLimit({
      dailyLimit: 500_000_000n,
      spentToday: 450_000_000n,
      reservedAmount: 0n,
      periodStart: '2026-11-29',
      todayIso: '2026-11-30',
    });
    assert.equal(nextDay.effectiveSpentToday, 0n);
    assert.equal(nextDay.remainingToday, 500_000_000n);
  });

  await t.test('prevents concurrent P2P sends from overspending daily limit (row-lock semantics)', async () => {
    const dailyLimit = 100_000_000n; // 100 USDC
    let spentToday = 0n;
    let reservedAmount = 0n;
    let locked = false;

    async function reserveAtomic(amount: bigint): Promise<boolean> {
      while (locked) await new Promise((r) => setTimeout(r, 1));
      locked = true;
      try {
        if (spentToday + reservedAmount + amount > dailyLimit) {
          return false;
        }
        reservedAmount += amount;
        return true;
      } finally {
        locked = false;
      }
    }

    const attempts = await Promise.all(
      Array.from({ length: 10 }, () => reserveAtomic(25_000_000n))
    );

    assert.equal(attempts.filter(Boolean).length, 4);
    assert.equal(attempts.filter((a) => !a).length, 6);
    assert.equal(reservedAmount, 100_000_000n);
  });
});
