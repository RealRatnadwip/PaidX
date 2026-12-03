export type OnboardingStageId =
  | 'account_created'
  | 'profile_completed'
  | 'wallet_connected'
  | 'smart_account_upgraded'
  | 'ens_linked'
  | 'p2p_limits_reviewed'
  | 'first_transfer_sent';

export type OnboardingStageStatus = 'done' | 'pending' | 'optional';

export interface OnboardingStage {
  id: OnboardingStageId;
  title: string;
  required: boolean;
  status: OnboardingStageStatus;
  completedAt: string | null;
  unlocks: string;
  cta: {
    label: string;
    href: string;
  };
}

export interface OnboardingProgressSnapshot {
  accountExists: boolean;
  accountCreatedAt: string | null;
  displayName: string | null;
  hasContactInfo: boolean;
  primaryWallet: {
    address: string;
    kind: string | null;
    smartAccountUpgraded: boolean;
    createdAt: string | null;
  } | null;
  ensName: string | null;
  ensVerifiedAt: string | null;
  hasP2pLimits: boolean;
  firstTransferSentAt: string | null;
}

export interface OnboardingProgressResult {
  stages: OnboardingStage[];
  requiredDone: number;
  requiredTotal: number;
  percent: number;
  nextStage: OnboardingStage | null;
}

export interface SafeProfileResponse {
  id: string;
  displayName: string | null;
  maskedEmail: string | null;
  maskedPhone: string | null;
  role: string;
  currencyPreference: string;
  ensName: string | null;
  ensVerifiedAt: string | null;
  primaryWallet: {
    address: string;
    kind: string | null;
    smartAccountUpgraded: boolean;
    createdAt: string | null;
  } | null;
  onboarding: OnboardingProgressResult;
}

export const SUPPORTED_PROFILE_CURRENCIES = ['USDC', 'USD', 'EUR', 'INR', 'GBP'] as const;
export type ProfileCurrencyPreference = (typeof SUPPORTED_PROFILE_CURRENCIES)[number];

const FORBIDDEN_PATCH_FIELDS = new Set([
  'id',
  'role',
  'email',
  'phone',
  'ens_name',
  'ensName',
  'ens_verified_at',
  'ensVerifiedAt',
  'onboarding_step',
  'onboardingStep',
  'created_at',
  'updated_at',
]);

/**
 * Pure deterministic onboarding progress calculator for P2P & wallet users.
 * Zero DB calls, zero network calls. A P2P-only user reaches 100% after completing
 * the 3 required stages (account, profile, primary Sepolia wallet).
 */
export function computeOnboardingProgress(
  snapshot: OnboardingProgressSnapshot
): OnboardingProgressResult {
  const accountDone = Boolean(snapshot.accountExists);
  const profileDone =
    Boolean(snapshot.displayName?.trim()) && Boolean(snapshot.hasContactInfo);
  const walletDone = Boolean(snapshot.primaryWallet?.address);
  const smartAccountDone = Boolean(
    snapshot.primaryWallet &&
      (snapshot.primaryWallet.smartAccountUpgraded ||
        snapshot.primaryWallet.kind === 'metamask_smart_account')
  );
  const ensDone = Boolean(snapshot.ensName?.trim() && snapshot.ensVerifiedAt);
  const limitsDone = Boolean(snapshot.hasP2pLimits);
  const transferDone = Boolean(snapshot.firstTransferSentAt);

  const stages: OnboardingStage[] = [
    {
      id: 'account_created',
      title: 'Account created',
      required: true,
      status: accountDone ? 'done' : 'pending',
      completedAt: accountDone ? snapshot.accountCreatedAt : null,
      unlocks: 'Authenticated PaidX console session',
      cta: { label: 'Sign In', href: '/auth' },
    },
    {
      id: 'profile_completed',
      title: 'Profile completed',
      required: true,
      status: profileDone ? 'done' : 'pending',
      completedAt: null, // Follow-up: profiles.profile_completed_at column does not exist yet
      unlocks: 'Personalized console identity & receipt formatting',
      cta: { label: 'Complete Profile', href: '/onboarding' },
    },
    {
      id: 'wallet_connected',
      title: 'Primary Sepolia wallet connected',
      required: true,
      status: walletDone ? 'done' : 'pending',
      completedAt: walletDone ? snapshot.primaryWallet?.createdAt ?? null : null,
      unlocks: 'Non-custodial P2P send, receive QR, and signing',
      cta: { label: 'Connect Wallet', href: '/dashboard/wallet' },
    },
    {
      id: 'smart_account_upgraded',
      title: 'MetaMask smart account upgraded',
      required: false,
      status: smartAccountDone ? 'done' : 'optional',
      completedAt: null, // Follow-up: wallets.smart_account_upgraded_at column does not exist yet
      unlocks: 'Optional EIP-7702 smart account features',
      cta: { label: 'Review Wallet', href: '/dashboard/wallet' },
    },
    {
      id: 'ens_linked',
      title: 'Verified ENS domain linked',
      required: false,
      status: ensDone ? 'done' : 'optional',
      completedAt: ensDone ? snapshot.ensVerifiedAt : null,
      unlocks: 'Human-readable ENS handle on your Receive QR',
      cta: { label: 'Link ENS', href: '/dashboard/receive' },
    },
    {
      id: 'p2p_limits_reviewed',
      title: 'P2P transfer limits active',
      required: false,
      status: limitsDone ? 'done' : 'optional',
      completedAt: null, // Follow-up: p2p_limits has updated_at only, no created_at/reviewed_at column
      unlocks: 'Per-tx & daily P2P spend protection',
      cta: { label: 'Start Transfer', href: '/dashboard/send' },
    },
    {
      id: 'first_transfer_sent',
      title: 'First P2P transfer sent',
      required: false,
      status: transferDone ? 'done' : 'optional',
      completedAt: transferDone ? snapshot.firstTransferSentAt : null,
      unlocks: 'Instant peer settlement & recent payee shortcut',
      cta: { label: 'Send USDC', href: '/dashboard/send' },
    },
  ];

  const requiredStages = stages.filter((s) => s.required);
  const requiredTotal = requiredStages.length;
  const requiredDone = requiredStages.filter((s) => s.status === 'done').length;
  const percent = requiredTotal > 0 ? Math.round((requiredDone / requiredTotal) * 100) : 100;

  const nextStage =
    stages.find((s) => s.status === 'pending') ??
    stages.find((s) => s.status === 'optional') ??
    null;

  return {
    stages,
    requiredDone,
    requiredTotal,
    percent,
    nextStage,
  };
}

export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes('@')) return null;
  const [local, domain] = email.trim().split('@');
  if (!local || !domain) return null;
  if (local.length <= 2) {
    return `${local[0]}*@${domain}`;
  }
  return `${local[0]}${'*'.repeat(Math.min(5, local.length - 2))}${local[local.length - 1]}@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `***-***-${digits.slice(-4)}`;
}

export function buildSafeProfileResponse(params: {
  id: string;
  displayName: string | null;
  email: string | null;
  phone: string | null;
  role: string;
  currencyPreference?: string | null;
  ensName: string | null;
  ensVerifiedAt: string | null;
  accountCreatedAt: string | null;
  primaryWallet: {
    address: string;
    kind: string | null;
    smartAccountUpgraded: boolean;
    createdAt: string | null;
  } | null;
  hasP2pLimits: boolean;
  firstTransferSentAt: string | null;
}): SafeProfileResponse {
  const onboarding = computeOnboardingProgress({
    accountExists: Boolean(params.id),
    accountCreatedAt: params.accountCreatedAt,
    displayName: params.displayName,
    hasContactInfo: Boolean(params.email?.trim() || params.phone?.trim()),
    primaryWallet: params.primaryWallet,
    ensName: params.ensName,
    ensVerifiedAt: params.ensVerifiedAt,
    hasP2pLimits: params.hasP2pLimits,
    firstTransferSentAt: params.firstTransferSentAt,
  });

  return {
    id: params.id,
    displayName: params.displayName ?? null,
    maskedEmail: maskEmail(params.email),
    maskedPhone: maskPhone(params.phone),
    role: params.role || 'user',
    currencyPreference: params.currencyPreference || 'USDC',
    ensName: params.ensName ?? null,
    ensVerifiedAt: params.ensVerifiedAt ?? null,
    primaryWallet: params.primaryWallet
      ? {
          address: params.primaryWallet.address.toLowerCase(),
          kind: params.primaryWallet.kind,
          smartAccountUpgraded: params.primaryWallet.smartAccountUpgraded,
          createdAt: params.primaryWallet.createdAt,
        }
      : null,
    onboarding,
  };
}

export type ProfilePatchValidationResult =
  | {
      ok: true;
      updates: {
        display_name?: string;
        currency_preference?: ProfileCurrencyPreference;
      };
    }
  | {
      ok: false;
      code: 'FORBIDDEN_PROFILE_FIELD' | 'INVALID_PROFILE_UPDATE';
      error: string;
    };

/**
 * Validates PATCH /api/profile payload. Strictly allows only `display_name`
 * and `currency_preference`, rejecting role, email, phone, and ENS edits.
 */
export function validateProfilePatch(
  rawBody: unknown
): ProfilePatchValidationResult {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      ok: false,
      code: 'INVALID_PROFILE_UPDATE',
      error: 'Request body must be a JSON object.',
    };
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_PATCH_FIELDS.has(key)) {
      return {
        ok: false,
        code: 'FORBIDDEN_PROFILE_FIELD',
        error:
          key === 'ens_name' || key === 'ensName'
            ? 'ENS name can only be modified after verification via POST /api/p2p/ens/link.'
            : `Field "${key}" cannot be modified via PATCH /api/profile.`,
      };
    }
    if (
      key !== 'display_name' &&
      key !== 'displayName' &&
      key !== 'currency_preference' &&
      key !== 'currencyPreference'
    ) {
      return {
        ok: false,
        code: 'FORBIDDEN_PROFILE_FIELD',
        error: `Unsupported field "${key}" in PATCH /api/profile.`,
      };
    }
  }

  const rawDisplay = body.display_name ?? body.displayName;
  const rawCurrency = body.currency_preference ?? body.currencyPreference;
  const updates: {
    display_name?: string;
    currency_preference?: ProfileCurrencyPreference;
  } = {};

  if (rawDisplay !== undefined) {
    if (typeof rawDisplay !== 'string') {
      return {
        ok: false,
        code: 'INVALID_PROFILE_UPDATE',
        error: 'display_name must be a non-empty string.',
      };
    }
    const cleanName = rawDisplay.replace(/[\r\n\t]+/g, ' ').trim();
    if (cleanName.length < 1 || cleanName.length > 64) {
      return {
        ok: false,
        code: 'INVALID_PROFILE_UPDATE',
        error: 'display_name must be between 1 and 64 characters.',
      };
    }
    updates.display_name = cleanName;
  }

  if (rawCurrency !== undefined) {
    if (typeof rawCurrency !== 'string') {
      return {
        ok: false,
        code: 'INVALID_PROFILE_UPDATE',
        error: 'currency_preference must be a supported currency string.',
      };
    }
    const upper = rawCurrency.trim().toUpperCase();
    if (!SUPPORTED_PROFILE_CURRENCIES.includes(upper as ProfileCurrencyPreference)) {
      return {
        ok: false,
        code: 'INVALID_PROFILE_UPDATE',
        error: `Unsupported currency_preference "${rawCurrency}". Allowed: ${SUPPORTED_PROFILE_CURRENCIES.join(', ')}.`,
      };
    }
    updates.currency_preference = upper as ProfileCurrencyPreference;
  }

  if (!updates.display_name && !updates.currency_preference) {
    return {
      ok: false,
      code: 'INVALID_PROFILE_UPDATE',
      error: 'Provide at least display_name or currency_preference to update.',
    };
  }

  return { ok: true, updates };
}
