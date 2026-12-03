import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeProfileResponse,
  computeOnboardingProgress,
  maskEmail,
  maskPhone,
  validateProfilePatch,
} from '../../dashboard/lib/onboarding/progress.ts';

test('Onboarding Progress Calculator & Profile Privacy/Patch Rules', async (t) => {
  await t.test('P2P-only user reaches 100% required progress with account, profile, and primary Sepolia wallet', () => {
    const progress = computeOnboardingProgress({
      accountExists: true,
      accountCreatedAt: '2026-11-30T00:00:00.000Z',
      displayName: 'Alice',
      hasContactInfo: true,
      primaryWallet: {
        address: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
        kind: 'eoa',
        smartAccountUpgraded: false,
        createdAt: '2026-11-30T00:01:00.000Z',
      },
      ensName: null,
      ensVerifiedAt: null,
      hasP2pLimits: false,
      firstTransferSentAt: null,
    });

    assert.equal(progress.requiredDone, 3);
    assert.equal(progress.requiredTotal, 3);
    assert.equal(progress.percent, 100);
    assert.equal(progress.stages.length, 7);
    assert.equal(progress.stages.find((s) => s.id === 'account_created')?.completedAt, '2026-11-30T00:00:00.000Z');
    assert.equal(progress.stages.find((s) => s.id === 'wallet_connected')?.completedAt, '2026-11-30T00:01:00.000Z');
    // Missing timestamp columns cleanly report null
    assert.equal(progress.stages.find((s) => s.id === 'profile_completed')?.completedAt, null);
    assert.equal(progress.nextStage?.id, 'smart_account_upgraded');
    assert.equal(progress.nextStage?.status, 'optional');
  });

  await t.test('partial progress shows next pending required stage', () => {
    const partial = computeOnboardingProgress({
      accountExists: true,
      accountCreatedAt: '2026-11-30T00:00:00.000Z',
      displayName: null,
      hasContactInfo: true,
      primaryWallet: null,
      ensName: null,
      ensVerifiedAt: null,
      hasP2pLimits: false,
      firstTransferSentAt: null,
    });

    assert.equal(partial.requiredDone, 1);
    assert.equal(partial.requiredTotal, 3);
    assert.equal(partial.percent, 33);
    assert.equal(partial.nextStage?.id, 'profile_completed');
    assert.equal(partial.nextStage?.status, 'pending');
  });

  await t.test('optional stages transition to done when completed and nextStage becomes null at 7/7', () => {
    const full = computeOnboardingProgress({
      accountExists: true,
      accountCreatedAt: '2026-11-30T00:00:00.000Z',
      displayName: 'Alice',
      hasContactInfo: true,
      primaryWallet: {
        address: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
        kind: 'metamask_smart_account',
        smartAccountUpgraded: true,
        createdAt: '2026-11-30T00:01:00.000Z',
      },
      ensName: 'alice.eth',
      ensVerifiedAt: '2026-11-30T00:02:00.000Z',
      hasP2pLimits: true,
      firstTransferSentAt: '2026-11-30T00:03:00.000Z',
    });

    assert.equal(full.requiredDone, 3);
    assert.equal(full.percent, 100);
    assert.ok(full.stages.every((s) => s.status === 'done'));
    assert.equal(full.nextStage, null);
  });

  await t.test('privacy serializer masks contact PII and omits hashes, tokens, and grant payloads', () => {
    assert.equal(maskEmail('alice.sender@example.com'), 'a*****r@example.com');
    assert.equal(maskPhone('+1 (555) 867-5309'), '***-***-5309');

    const safe = buildSafeProfileResponse({
      id: '11111111-1111-4111-8111-111111111111',
      displayName: 'Alice',
      email: 'alice.sender@example.com',
      phone: '+15558675309',
      role: 'user',
      currencyPreference: 'USD',
      ensName: 'alice.eth',
      ensVerifiedAt: '2026-11-30T00:02:00.000Z',
      accountCreatedAt: '2026-11-30T00:00:00.000Z',
      primaryWallet: {
        address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        kind: 'eoa',
        smartAccountUpgraded: false,
        createdAt: '2026-11-30T00:01:00.000Z',
      },
      hasP2pLimits: true,
      firstTransferSentAt: '2026-11-30T00:03:00.000Z',
    });

    const json = JSON.stringify(safe);
    assert.ok(!json.includes('alice.sender@example.com'));
    assert.ok(!json.includes('15558675309'));
    assert.ok(!json.includes('permissions_context'));
    assert.ok(!json.includes('grant_payload'));
    assert.ok(!json.includes('uid_hash'));
    assert.ok(!json.includes('api_key_hash'));
    assert.ok(!json.includes('sb_secret_'));
    assert.equal(safe.maskedEmail, 'a*****r@example.com');
    assert.equal(safe.maskedPhone, '***-***-5309');
    assert.equal(safe.primaryWallet?.address, '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
  });

  await t.test('PATCH /api/profile validator rejects role, email, phone, and ens_name; allows display_name and currency_preference', () => {
    const valid = validateProfilePatch({
      display_name: 'Alice Updated',
      currency_preference: 'eur',
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.updates.display_name, 'Alice Updated');
      assert.equal(valid.updates.currency_preference, 'EUR');
    }

    for (const forbidden of [
      { role: 'admin' },
      { email: 'hacked@example.com' },
      { phone: '+19999999999' },
      { ens_name: 'vitalik.eth' },
      { ensName: 'vitalik.eth' },
      { onboarding_step: 5 },
    ]) {
      const res = validateProfilePatch(forbidden);
      assert.equal(res.ok, false, `Expected ${JSON.stringify(forbidden)} to be rejected`);
      if (!res.ok) assert.equal(res.code, 'FORBIDDEN_PROFILE_FIELD');
    }

    const badCurrency = validateProfilePatch({ currency_preference: 'DOGE' });
    assert.equal(badCurrency.ok, false);

    const badLengthName = validateProfilePatch({ display_name: '   \n\t   ' });
    assert.equal(badLengthName.ok, false);

    const sanitizedName = validateProfilePatch({ display_name: '  Alice\nPaidX  ' });
    assert.equal(sanitizedName.ok, true);
    if (sanitizedName.ok) assert.equal(sanitizedName.updates.display_name, 'Alice PaidX');

    const empty = validateProfilePatch({});
    assert.equal(empty.ok, false);
  });
});
