import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import {
  DEFAULT_APP_URL,
  isLocalhostUrl,
  getCanonicalAppUrl,
  getAuthRedirectBaseUrl,
  getAuthRedirectUrl,
} from '../../dashboard/lib/base.ts';
import {
  getPasskeyRpId,
  getPasskeyAllowedOrigins,
  getPasskeyExpectedOrigin,
} from '../../dashboard/lib/auth/passkey.ts';
import { verifyRecoveryOperator } from '../../dashboard/lib/server/recovery.ts';
import { GET as listRecoveryRequestsRoute } from '../../dashboard/app/api/admin/recovery-requests/route.ts';
import { POST as resolveRecoveryRoute } from '../../dashboard/app/api/admin/recovery-requests/[id]/resolve/route.ts';
import { GET as authConfirmRoute } from '../../dashboard/app/auth/confirm/route.ts';
import { setTestSupabaseClient } from '../../dashboard/lib/supabase/server.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

function parseEnvFile(filePath: string): Record<string, string> {
  const raw = fs.readFileSync(filePath, 'utf8');
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function saveEnv(keys: string[]): Record<string, string | undefined> {
  const envMap = process.env as Record<string, string | undefined>;
  const snapshot: Record<string, string | undefined> = {};
  for (const k of keys) {
    snapshot[k] = envMap[k];
  }
  return snapshot;
}

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  const envMap = process.env as Record<string, string | undefined>;
  for (const [k, v] of Object.entries(snapshot)) {
    if (v === undefined) {
      delete envMap[k];
    } else {
      envMap[k] = v;
    }
  }
}

function setEnvValue(key: string, value: string | undefined): void {
  const envMap = process.env as Record<string, string | undefined>;
  if (value === undefined) {
    delete envMap[key];
  } else {
    envMap[key] = value;
  }
}

function walkActiveTextFiles(rootDir: string): string[] {
  const excludedDirs = new Set(['node_modules', '.next', 'local_test', '.git', 'dist']);
  const allowedExts = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.mjs',
    '.cjs',
    '.sql',
    '.md',
    '.local',
    '.example',
    '.json',
    '.html',
    '.toml',
    '.yaml',
    '.yml',
    '.txt',
    '.env',
  ]);
  const results: string[] = [];

  if (!fs.existsSync(rootDir)) return results;

  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!excludedDirs.has(entry.name)) {
          stack.push(fullPath);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (allowedExts.has(ext) || entry.name.startsWith('.env')) {
          results.push(fullPath);
        }
      }
    }
  }

  return results;
}

test('Auth, WebAuthn, Admin Recovery & Env Configuration Suite', async (t) => {
  const trackedEnvKeys = [
    'NEXT_PUBLIC_APP_URL',
    'NEXT_PUBLIC_SITE_URL',
    'RECOVERY_APP_URL',
    'RECOVERY_SUPABASE_URL',
    'RECOVERY_SUPABASE_SERVICE_ROLE_KEY',
    'WEBAUTHN_RP_ID',
    'WEBAUTHN_ALLOWED_ORIGINS',
    'NODE_ENV',
    'SUPER_ADMIN_EMAIL',
    'SUPER_ADMIN_SECRET_KEY',
  ];
  const initialEnv = saveEnv(trackedEnvKeys);

  t.after(() => {
    restoreEnv(initialEnv);
    setTestSupabaseClient(null);
  });

  // --------------------------------------------------------------------------
  // Group 1: dashboard/lib/base.ts canonical & localhost-safe URL helpers
  // --------------------------------------------------------------------------
  await t.test('1. dashboard/lib/base.ts resolves canonical auth redirect URLs and rejects localhost', async (st) => {
    st.afterEach(() => {
      restoreEnv(initialEnv);
    });

    assert.strictEqual(DEFAULT_APP_URL, 'https://console.paidx.cc');

    const localhostVariants = [
      'http://localhost:3000',
      'http://localhost',
      'http://127.0.0.1:3000',
      'http://0.0.0.0:3000',
      'http://[::1]:3000',
      'http://sub.localhost:3000',
    ];

    for (const url of localhostVariants) {
      assert.strictEqual(isLocalhostUrl(url), true, `Expected isLocalhostUrl(${url}) to be true`);
    }
    assert.strictEqual(isLocalhostUrl('https://console.paidx.cc'), false);
    assert.strictEqual(isLocalhostUrl('https://staging.paidx.cc'), false);

    // Localhost, invalid, trailing-slashed, and unset NEXT_PUBLIC_APP_URL all resolve to https://console.paidx.cc
    const fallbackCases: Array<string | undefined> = [
      undefined,
      '',
      '   ',
      'http://localhost:3000',
      'http://localhost:3000/',
      'http://127.0.0.1:3000',
      'http://0.0.0.0:3000',
      'http://[::1]:3000',
      'http://app.localhost:3000',
      'https://console.paidx.cc/',
      'not-a-valid-url',
      'ftp://console.paidx.cc',
    ];

    for (const candidate of fallbackCases) {
      delete process.env.RECOVERY_APP_URL;
      if (candidate === undefined) {
        delete process.env.NEXT_PUBLIC_APP_URL;
      } else {
        process.env.NEXT_PUBLIC_APP_URL = candidate;
      }

      assert.strictEqual(
        getAuthRedirectBaseUrl(),
        'https://console.paidx.cc',
        `Expected getAuthRedirectBaseUrl() to resolve to https://console.paidx.cc when NEXT_PUBLIC_APP_URL=${String(candidate)}`
      );
      assert.strictEqual(
        getAuthRedirectUrl('/auth/reset-password'),
        'https://console.paidx.cc/auth/reset-password'
      );
      assert.strictEqual(
        getAuthRedirectUrl('/auth/confirmed'),
        'https://console.paidx.cc/auth/confirmed'
      );
      assert.strictEqual(
        getAuthRedirectUrl('auth/confirmed'),
        'https://console.paidx.cc/auth/confirmed'
      );
    }

    // Honors valid non-localhost NEXT_PUBLIC_APP_URL (and strips trailing slash)
    delete process.env.RECOVERY_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = 'https://staging.paidx.cc/';
    assert.strictEqual(getCanonicalAppUrl(), 'https://staging.paidx.cc');
    assert.strictEqual(getAuthRedirectBaseUrl(), 'https://staging.paidx.cc');
    assert.strictEqual(
      getAuthRedirectUrl('/auth/reset-password'),
      'https://staging.paidx.cc/auth/reset-password'
    );

    // Honors valid non-localhost RECOVERY_APP_URL even if NEXT_PUBLIC_APP_URL is localhost
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.RECOVERY_APP_URL = 'https://recover.paidx.cc/';
    assert.strictEqual(getAuthRedirectBaseUrl(), 'https://recover.paidx.cc');
    assert.strictEqual(
      getAuthRedirectUrl('/auth/reset-password'),
      'https://recover.paidx.cc/auth/reset-password'
    );

    // Ignores localhost RECOVERY_APP_URL and uses valid NEXT_PUBLIC_APP_URL or default
    process.env.RECOVERY_APP_URL = 'http://127.0.0.1:3000';
    process.env.NEXT_PUBLIC_APP_URL = 'https://console.paidx.cc';
    assert.strictEqual(getAuthRedirectBaseUrl(), 'https://console.paidx.cc');
  });

  // --------------------------------------------------------------------------
  // Group 2: Admin recovery-request resolve route uses profiles.role === 'admin' & canonical redirectTo
  // --------------------------------------------------------------------------
  await t.test('2. POST /api/admin/recovery-requests/[id]/resolve enforces admin role, logs actor_role=admin, and passes canonical redirectTo', async (st) => {
    st.afterEach(() => {
      restoreEnv(initialEnv);
      setTestSupabaseClient(null);
    });

    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    delete process.env.RECOVERY_APP_URL;
    delete process.env.RECOVERY_SUPABASE_URL;
    delete process.env.RECOVERY_SUPABASE_SERVICE_ROLE_KEY;

    let capturedGenerateLinkParams: any = null;
    const auditInserts: any[] = [];
    const ticketUpdates: any[] = [];

    const mockSupabase = {
      auth: {
        getUser: async (jwt: string) => {
          if (jwt === 'valid-admin-jwt') {
            return {
              data: { user: { id: 'op-admin-1', email: 'admin@paidx.cc' } },
              error: null,
            };
          }
          return { data: { user: null }, error: new Error('Invalid JWT') };
        },
        admin: {
          getUserById: async (userId: string) => {
            if (userId === 'user-target-1') {
              return {
                data: { user: { id: 'user-target-1', email: 'alice@example.com' } },
                error: null,
              };
            }
            return { data: { user: null }, error: new Error('Not found') };
          },
          generateLink: async (params: any) => {
            capturedGenerateLinkParams = params;
            return {
              data: {
                properties: {
                  action_link: 'https://pzsholmpzganlpmmgyrv.supabase.co/auth/v1/verify?token=rec_tok&type=recovery',
                },
              },
              error: null,
            };
          },
        },
      },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => ({
                  data: val === 'op-admin-1' ? { role: 'admin' } : null,
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'account_recovery_requests') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'ticket-1',
                    matched_user_id: 'user-target-1',
                    contact_channel: 'email',
                  },
                  error: null,
                }),
              }),
            }),
            update: (payload: any) => {
              ticketUpdates.push(payload);
              return {
                eq: async () => ({ error: null }),
              };
            },
          };
        }
        if (table === 'account_recovery_audit_log') {
          return {
            insert: async (payload: any) => {
              auditInserts.push(payload);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    };

    setTestSupabaseClient(mockSupabase);

    const req = new Request('http://localhost:3000/api/admin/recovery-requests/ticket-1/resolve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-admin-jwt',
      },
      body: JSON.stringify({ action: 'generate_recovery_link' }),
    });

    const res = await resolveRecoveryRoute(req, {
      params: Promise.resolve({ id: 'ticket-1' }),
    });

    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.ok(capturedGenerateLinkParams, 'Expected supabase.auth.admin.generateLink to be called');
    assert.strictEqual(capturedGenerateLinkParams.type, 'recovery');
    assert.strictEqual(capturedGenerateLinkParams.email, 'alice@example.com');
    assert.strictEqual(
      capturedGenerateLinkParams.options?.redirectTo,
      'https://console.paidx.cc/auth/reset-password'
    );
    assert.strictEqual(
      String(capturedGenerateLinkParams.options?.redirectTo).includes('localhost'),
      false
    );
    assert.strictEqual(ticketUpdates.length, 1);
    assert.strictEqual(auditInserts.length, 1);
    assert.strictEqual(auditInserts[0].actor_role, 'admin');
    assert.strictEqual(auditInserts[0].actor_email, 'admin@paidx.cc');
  });

  // --------------------------------------------------------------------------
  // Group 2b: verifyRecoveryOperator & /api/admin/recovery-requests admin gating
  // --------------------------------------------------------------------------
  await t.test('2b. verifyRecoveryOperator & GET /api/admin/recovery-requests gate strictly on profiles.role === admin', async (st) => {
    st.afterEach(() => {
      restoreEnv(initialEnv);
      setTestSupabaseClient(null);
    });

    delete process.env.RECOVERY_SUPABASE_URL;
    delete process.env.RECOVERY_SUPABASE_SERVICE_ROLE_KEY;

    const usersByToken: Record<string, { id: string; email: string; role: string | null }> = {
      'valid-admin-jwt': { id: 'uid-admin', email: 'admin@paidx.cc', role: 'admin' },
      'user-role-jwt': { id: 'uid-user', email: 'user@paidx.cc', role: 'user' },
      'merchant-role-jwt': { id: 'uid-merchant', email: 'merchant@paidx.cc', role: 'merchant' },
      'missing-profile-jwt': { id: 'uid-missing', email: 'missing@paidx.cc', role: null },
    };

    const mockSupabase = {
      auth: {
        getUser: async (jwt: string) => {
          const entry = usersByToken[jwt];
          if (!entry) return { data: { user: null }, error: new Error('Invalid JWT') };
          return {
            data: { user: { id: entry.id, email: entry.email } },
            error: null,
          };
        },
      },
      from: (table: string) => {
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: (_col: string, userId: string) => ({
                maybeSingle: async () => {
                  const found = Object.values(usersByToken).find((u) => u.id === userId);
                  if (!found || found.role === null) {
                    return { data: null, error: null };
                  }
                  return { data: { role: found.role }, error: null };
                },
              }),
            }),
          };
        }
        if (table === 'account_recovery_requests') {
          return {
            select: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    };

    setTestSupabaseClient(mockSupabase);

    // 1. Admin profile succeeds (200)
    const adminReq = new Request('https://console.paidx.cc/api/admin/recovery-requests', {
      method: 'GET',
      headers: { Authorization: 'Bearer valid-admin-jwt' },
    });
    const operator = await verifyRecoveryOperator(adminReq);
    assert.deepStrictEqual(operator, {
      userId: 'uid-admin',
      email: 'admin@paidx.cc',
      role: 'admin',
    });

    const adminRes = await listRecoveryRequestsRoute(adminReq);
    assert.strictEqual(adminRes.status, 200);
    const adminBody = await adminRes.json();
    assert.strictEqual(adminBody.operatorRole, 'admin');
    assert.strictEqual(adminBody.operatorEmail, 'admin@paidx.cc');

    // 2. Non-admin roles ('user', 'merchant', missing profile) return null / 403
    for (const token of ['user-role-jwt', 'merchant-role-jwt', 'missing-profile-jwt']) {
      const nonAdminReq = new Request('https://console.paidx.cc/api/admin/recovery-requests', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.strictEqual(await verifyRecoveryOperator(nonAdminReq), null);
      const nonAdminRes = await listRecoveryRequestsRoute(nonAdminReq);
      assert.strictEqual(nonAdminRes.status, 403);
    }

    // 3. Forged x-super-admin-key header returns null / 403 even if env secret were set
    process.env.SUPER_ADMIN_SECRET_KEY = 'forged-legacy-secret-should-not-work';
    const forgedReq = new Request('https://console.paidx.cc/api/admin/recovery-requests', {
      method: 'GET',
      headers: { 'x-super-admin-key': 'forged-legacy-secret-should-not-work' },
    });
    assert.strictEqual(await verifyRecoveryOperator(forgedReq), null);
    const forgedRes = await listRecoveryRequestsRoute(forgedReq);
    assert.strictEqual(forgedRes.status, 403);
  });

  // --------------------------------------------------------------------------
  // Group 3: GET /auth/confirm route handler
  // --------------------------------------------------------------------------
  await t.test('3. GET /auth/confirm handles email, recovery, PKCE, errors, and open-redirect rejection', async (st) => {
    st.afterEach(() => {
      restoreEnv(initialEnv);
      setTestSupabaseClient(null);
    });

    const setupConfirmEnvAndMock = (verifyOtpImpl?: (args: any) => Promise<any>) => {
      process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
      delete process.env.RECOVERY_APP_URL;

      const verifyOtpCalls: any[] = [];
      const mockSupabase = {
        auth: {
          verifyOtp: async (args: any) => {
            verifyOtpCalls.push(args);
            if (verifyOtpImpl) return verifyOtpImpl(args);
            return { data: { user: { id: 'u1' } }, error: null };
          },
        },
      };
      setTestSupabaseClient(mockSupabase);
      return verifyOtpCalls;
    };

    await st.test('3a. Valid type=email + token_hash verifies OTP and redirects to https://console.paidx.cc/auth/confirmed', async () => {
      const verifyOtpCalls = setupConfirmEnvAndMock();
      const req = new NextRequest(
        'https://console.paidx.cc/auth/confirm?token_hash=email_hash_123&type=email'
      );
      const res = await authConfirmRoute(req);

      assert.strictEqual(res.status, 307);
      assert.strictEqual(verifyOtpCalls.length, 1);
      assert.deepStrictEqual(verifyOtpCalls[0], {
        type: 'email',
        token_hash: 'email_hash_123',
      });
      assert.strictEqual(res.headers.get('location'), 'https://console.paidx.cc/auth/confirmed');
    });

    await st.test('3b. type=recovery + token_hash forwards to /auth/reset-password without server verifyOtp', async () => {
      const verifyOtpCalls = setupConfirmEnvAndMock();
      const req = new NextRequest(
        'https://console.paidx.cc/auth/confirm?token_hash=rec_hash_456&type=recovery'
      );
      const res = await authConfirmRoute(req);

      assert.strictEqual(res.status, 307);
      assert.strictEqual(verifyOtpCalls.length, 0);
      assert.strictEqual(
        res.headers.get('location'),
        'https://console.paidx.cc/auth/reset-password?token_hash=rec_hash_456&type=recovery'
      );
    });

    await st.test('3c. type=recovery + PKCE code forwards to /auth/reset-password?code=... without verifyOtp', async () => {
      const verifyOtpCalls = setupConfirmEnvAndMock();
      const req = new NextRequest(
        'https://console.paidx.cc/auth/confirm?code=pkce_code_789&type=recovery'
      );
      const res = await authConfirmRoute(req);

      assert.strictEqual(res.status, 307);
      assert.strictEqual(verifyOtpCalls.length, 0);
      assert.strictEqual(
        res.headers.get('location'),
        'https://console.paidx.cc/auth/reset-password?code=pkce_code_789'
      );
    });

    await st.test('3d. type=recovery with missing token_hash and missing code redirects to error status (never token_hash=null)', async () => {
      const verifyOtpCalls = setupConfirmEnvAndMock();
      const req = new NextRequest('https://console.paidx.cc/auth/confirm?type=recovery');
      const res = await authConfirmRoute(req);

      const location = res.headers.get('location') || '';
      assert.strictEqual(res.status, 307);
      assert.strictEqual(verifyOtpCalls.length, 0);
      assert.strictEqual(location, 'https://console.paidx.cc/auth/confirmed?status=error');
      assert.strictEqual(location.includes('token_hash=null'), false);
    });

    await st.test('3e. Rejects open-redirect next=//evil.com and next=https://evil.com', async () => {
      setupConfirmEnvAndMock();

      for (const maliciousNext of ['//evil.com', 'https://evil.com/phish', '/\\evil.com']) {
        const emailReq = new NextRequest(
          `https://console.paidx.cc/auth/confirm?token_hash=tok_safe&type=email&next=${encodeURIComponent(maliciousNext)}`
        );
        const emailRes = await authConfirmRoute(emailReq);
        const emailLoc = emailRes.headers.get('location') || '';
        assert.strictEqual(emailRes.status, 307);
        assert.strictEqual(emailLoc, 'https://console.paidx.cc/auth/confirmed');
        assert.strictEqual(emailLoc.includes('evil.com'), false);

        const codeReq = new NextRequest(
          `https://console.paidx.cc/auth/confirm?code=pkce_safe&next=${encodeURIComponent(maliciousNext)}`
        );
        const codeRes = await authConfirmRoute(codeReq);
        const codeLoc = codeRes.headers.get('location') || '';
        assert.strictEqual(codeRes.status, 307);
        assert.strictEqual(codeLoc, 'https://console.paidx.cc/auth/callback?code=pkce_safe');
        assert.strictEqual(codeLoc.includes('evil.com'), false);
      }
    });

    await st.test('3f. Missing or invalid OTP redirects to https://console.paidx.cc/auth/confirmed?status=error', async () => {
      setupConfirmEnvAndMock();
      const missingReq = new NextRequest('https://console.paidx.cc/auth/confirm');
      const missingRes = await authConfirmRoute(missingReq);
      assert.strictEqual(missingRes.status, 307);
      assert.strictEqual(
        missingRes.headers.get('location'),
        'https://console.paidx.cc/auth/confirmed?status=error'
      );

      const verifyOtpCalls = setupConfirmEnvAndMock(async () => ({
        data: { user: null },
        error: { message: 'Token has expired or is invalid' },
      }));
      const invalidReq = new NextRequest(
        'https://console.paidx.cc/auth/confirm?token_hash=expired_tok&type=email'
      );
      const invalidRes = await authConfirmRoute(invalidReq);
      assert.strictEqual(invalidRes.status, 307);
      assert.strictEqual(verifyOtpCalls.length, 1);
      assert.strictEqual(
        invalidRes.headers.get('location'),
        'https://console.paidx.cc/auth/confirmed?status=error'
      );
    });
  });

  // --------------------------------------------------------------------------
  // Group 4: Static env verification (dashboard/.env.local, dashboard/.env.example, paidx-ops/env.local)
  // --------------------------------------------------------------------------
  await t.test('4. Env files configure canonical console URLs, WebAuthn, MCP secret, MPC/Hedera keys, and no Super Admin keys', () => {
    const envLocalPath = path.join(repoRoot, 'dashboard', '.env.local');
    assert.ok(fs.existsSync(envLocalPath), `Expected env file to exist: ${envLocalPath}`);
    const localEnv = parseEnvFile(envLocalPath);

    assert.strictEqual(localEnv.NEXT_PUBLIC_APP_URL, 'https://console.paidx.cc');
    assert.strictEqual(localEnv.NEXT_PUBLIC_APP_URL.includes('localhost'), false);
    assert.strictEqual(localEnv.RECOVERY_APP_URL, 'https://console.paidx.cc');
    assert.match(localEnv.MCP_SESSION_SECRET || '', /^[0-9a-f]{64}$/i);
    assert.strictEqual(localEnv.WEBAUTHN_RP_ID, 'console.paidx.cc');
    assert.strictEqual(localEnv.WEBAUTHN_ALLOWED_ORIGINS, 'https://console.paidx.cc,https://paidx.cc');
    assert.ok('PAIDX_MPC_SERVER_KEY' in localEnv, 'PAIDX_MPC_SERVER_KEY key must be present');
    assert.ok('HEDERA_OPERATOR_ID' in localEnv, 'HEDERA_OPERATOR_ID key must be present');
    assert.ok('HEDERA_OPERATOR_KEY' in localEnv, 'HEDERA_OPERATOR_KEY key must be present');
    assert.strictEqual('SUPER_ADMIN_EMAIL' in localEnv, false);
    assert.strictEqual('SUPER_ADMIN_SECRET_KEY' in localEnv, false);

    const templateFiles = [
      path.join(repoRoot, 'dashboard', '.env.example'),
      path.join(repoRoot, 'paidx-ops', 'env.local'),
    ];
    for (const templatePath of templateFiles) {
      assert.ok(fs.existsSync(templatePath), `Expected template file to exist: ${templatePath}`);
      const tpl = parseEnvFile(templatePath);

      assert.strictEqual(tpl.NEXT_PUBLIC_APP_URL, 'https://console.paidx.cc');
      assert.strictEqual(tpl.NEXT_PUBLIC_APP_URL.includes('localhost'), false);
      assert.strictEqual(tpl.RECOVERY_APP_URL, 'https://console.paidx.cc');
      assert.strictEqual(tpl.MCP_SESSION_SECRET, '');
      assert.strictEqual(tpl.WEBAUTHN_RP_ID, '');
      assert.strictEqual(tpl.WEBAUTHN_ALLOWED_ORIGINS, '');
      assert.strictEqual(tpl.PAIDX_MPC_SERVER_KEY, '');
      assert.strictEqual(tpl.HEDERA_OPERATOR_ID, '');
      assert.strictEqual(tpl.HEDERA_OPERATOR_KEY, '');
      assert.strictEqual(tpl.CRON_SECRET ?? '', '');
      assert.strictEqual(tpl.SESSION_ACCOUNT_PRIVATE_KEY ?? '', '');
      assert.strictEqual(
        Object.keys(tpl).some((k) => k.startsWith('SUPER_ADMIN_')),
        false,
        `Template ${templatePath} must not contain SUPER_ADMIN_* keys`
      );
    }
  });

  // --------------------------------------------------------------------------
  // Group 5: dashboard/lib/auth/passkey.ts production WebAuthn configuration
  // --------------------------------------------------------------------------
  await t.test('5. dashboard/lib/auth/passkey.ts honors WEBAUTHN_RP_ID, WEBAUTHN_ALLOWED_ORIGINS, and production defaults', async (st) => {
    const passkeyEnvKeys = [
      'WEBAUTHN_RP_ID',
      'WEBAUTHN_ALLOWED_ORIGINS',
      'NEXT_PUBLIC_SITE_URL',
      'NEXT_PUBLIC_APP_URL',
      'NODE_ENV',
    ];
    const passkeySnapshot = saveEnv(passkeyEnvKeys);

    st.afterEach(() => {
      restoreEnv(passkeySnapshot);
    });

    // 5a. Honors explicit WEBAUTHN_RP_ID & WEBAUTHN_ALLOWED_ORIGINS
    setEnvValue('WEBAUTHN_RP_ID', 'console.paidx.cc');
    setEnvValue('WEBAUTHN_ALLOWED_ORIGINS', 'https://console.paidx.cc,https://paidx.cc');
    setEnvValue('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
    setEnvValue('NEXT_PUBLIC_SITE_URL', 'https://paidx.cc');
    setEnvValue('NODE_ENV', 'production');

    assert.strictEqual(getPasskeyRpId(), 'console.paidx.cc');
    assert.strictEqual(getPasskeyExpectedOrigin(), 'https://console.paidx.cc');
    const explicitOrigins = getPasskeyAllowedOrigins();
    assert.ok(explicitOrigins.includes('https://console.paidx.cc'));
    assert.ok(explicitOrigins.includes('https://paidx.cc'));

    // 5b. Defaults to console.paidx.cc / https://console.paidx.cc in NODE_ENV=production when unset
    setEnvValue('WEBAUTHN_RP_ID', undefined);
    setEnvValue('WEBAUTHN_ALLOWED_ORIGINS', undefined);
    setEnvValue('NEXT_PUBLIC_APP_URL', undefined);
    setEnvValue('NEXT_PUBLIC_SITE_URL', undefined);
    setEnvValue('NODE_ENV', 'production');

    assert.strictEqual(getPasskeyRpId(), 'console.paidx.cc');
    assert.strictEqual(getPasskeyExpectedOrigin(), 'https://console.paidx.cc');
    const prodOrigins = getPasskeyAllowedOrigins();
    assert.ok(prodOrigins.includes('https://console.paidx.cc'));
    assert.ok(prodOrigins.includes('https://paidx.cc'));
    assert.strictEqual(prodOrigins.includes('http://localhost:3000'), false);

    // 5c. Defaults to localhost / http://localhost:3000 in non-production when unset
    setEnvValue('WEBAUTHN_RP_ID', undefined);
    setEnvValue('WEBAUTHN_ALLOWED_ORIGINS', undefined);
    setEnvValue('NEXT_PUBLIC_APP_URL', undefined);
    setEnvValue('NEXT_PUBLIC_SITE_URL', undefined);
    setEnvValue('NODE_ENV', 'test');

    assert.strictEqual(getPasskeyRpId(), 'localhost');
    assert.strictEqual(getPasskeyExpectedOrigin(), 'http://localhost:3000');
    const devOrigins = getPasskeyAllowedOrigins();
    assert.ok(devOrigins.includes('http://localhost:3000'));
    assert.ok(devOrigins.includes('http://127.0.0.1:3000'));

    // 5d. Falls back to NEXT_PUBLIC_APP_URL hostname/origin when WEBAUTHN_* unset
    setEnvValue('WEBAUTHN_RP_ID', undefined);
    setEnvValue('WEBAUTHN_ALLOWED_ORIGINS', undefined);
    setEnvValue('NEXT_PUBLIC_APP_URL', 'https://console.paidx.cc/');
    setEnvValue('NODE_ENV', 'development');

    assert.strictEqual(getPasskeyRpId(), 'console.paidx.cc');
    assert.strictEqual(getPasskeyExpectedOrigin(), 'https://console.paidx.cc');
  });

  // --------------------------------------------------------------------------
  // Group 6: Static Super-Admin & Supervisor removal regression scan
  // --------------------------------------------------------------------------
  await t.test('6. Active codebase has zero remaining super_admin or supervisor references', () => {
    const scanRoots = [
      path.join(repoRoot, 'dashboard'),
      path.join(repoRoot, 'sql'),
      path.join(repoRoot, 'docs', 'recovery'),
      path.join(repoRoot, 'paidx-ops'),
    ];

    const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
      { name: 'super_admin', regex: /super_admin/i },
      { name: 'superadmin', regex: /superadmin/i },
      { name: 'SUPER_ADMIN_', regex: /SUPER_ADMIN_/ },
      { name: 'isSuperAdminEmail', regex: /isSuperAdminEmail/ },
      { name: 'x-super-admin-key', regex: /x-super-admin-key/i },
      { name: 'recovery_supervisors', regex: /recovery_supervisors/ },
      { name: 'RecoveryOperatorRole supervisor', regex: /RecoveryOperatorRole.*supervisor/i },
      { name: '/api/admin/recovery-requests/supervisors', regex: /\/api\/admin\/recovery-requests\/supervisors/ },
      { name: 'supervisor', regex: /supervisor/i },
    ];

    // `paidx-ops/prompt.md` is the gitignored AI handoff doc; it must be able to
    // document the policy ("There is NO super_admin or supervisor role").
    const excludedScanFiles = new Set([path.join(repoRoot, 'paidx-ops', 'prompt.md')]);

    const violations: string[] = [];
    for (const dir of scanRoots) {
      for (const filePath of walkActiveTextFiles(dir)) {
        if (excludedScanFiles.has(filePath)) continue;
        const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/');
        const content = fs.readFileSync(filePath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx];
          // Allow the explicit idempotent cleanup DROP statement (and its drop comment) in the migration per SPEC §3.3(9)
          if (
            (rel === 'sql/migrations/20261206010000_account_recovery_isolated.sql' ||
              rel === 'sql/master.sql' ||
              rel === 'sql/drop.sql') &&
            (/^\s*DROP\s+TABLE\s+IF\s+EXISTS\s+public\.recovery_supervisors(?:\s+CASCADE)?\s*;/i.test(line) ||
              /^\s*--\s*.*(?:remove|drop)\s+.*recovery_supervisors/i.test(line))
          ) {
            continue;
          }
          for (const { name, regex } of forbiddenPatterns) {
            if (regex.test(line)) {
              violations.push(`${rel}:${idx + 1} matched [${name}]`);
            }
          }
        }
      }
    }

    assert.deepStrictEqual(
      violations,
      [],
      `Found forbidden Super Admin / Supervisor references:\n${violations.join('\n')}`
    );
  });
});
