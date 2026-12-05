import 'server-only';
import crypto from 'crypto';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import type {
  MpcThresholdKey,
  MpcCurve,
  MpcShare,
} from './mpcSigner';
import type { EncryptedKeyShare } from './keyStore';

export interface MpcKeyPersistenceMeta {
  userId?: string | null;
  walletId?: string | null;
}

/**
 * Persists an MPC threshold key record to PostgreSQL (`mpc_keys`).
 * Encrypts Share 1 (agentSessionShare) using AES-256-GCM before storage.
 * Share 3 (userRecoveryShare) is NEVER stored on the server; only its fingerprint is persisted.
 */
export async function saveMpcKeyToDb(
  key: MpcThresholdKey,
  encryptFn: (plaintextHex: string) => EncryptedKeyShare,
  meta?: MpcKeyPersistenceMeta
): Promise<{ persisted: boolean; error?: string }> {
  const supabase = createServerSupabaseClient();
  const cleanAccountId = key.accountId.trim();

  // Never persist Share 1 in plaintext
  const encryptedAgentShare = encryptFn(key.agentSessionShare.value);

  const payload: Record<string, any> = {
    account_id: cleanAccountId,
    curve: key.curve,
    public_key_hex: key.publicKeyHex,
    public_key_der: key.publicKeyDer,
    threshold: key.threshold,
    total_shares: key.totalShares,
    encrypted_agent_share: encryptedAgentShare,
    agent_share_fingerprint: key.agentSessionShare.fingerprint,
    encrypted_server_share: key.encryptedServerShare,
    recovery_share_fingerprint: key.userRecoveryShare.fingerprint,
    status: key.status,
    key_rotation_count: key.keyRotationCount,
    updated_at: new Date().toISOString(),
  };

  if (meta?.userId) payload.user_id = meta.userId;
  if (meta?.walletId) payload.wallet_id = meta.walletId;

  // Check if record exists so minimal mocks without upsert() still behave deterministically
  const { data: existing, error: findErr } = await supabase
    .from('mpc_keys')
    .select('id')
    .eq('account_id', cleanAccountId)
    .maybeSingle();

  if (findErr) {
    return { persisted: false, error: findErr.message };
  }

  if (existing && (existing as any).id) {
    const { error: updateErr } = await supabase
      .from('mpc_keys')
      .update(payload)
      .eq('account_id', cleanAccountId);

    if (updateErr) {
      return { persisted: false, error: updateErr.message };
    }
    return { persisted: true };
  }

  const { error: insertErr } = await supabase
    .from('mpc_keys')
    .insert({
      ...payload,
      created_at: key.createdAt || new Date().toISOString(),
    });

  if (insertErr) {
    return { persisted: false, error: insertErr.message };
  }

  return { persisted: true };
}

/**
 * Hydrates an MPC threshold key from PostgreSQL (`mpc_keys`).
 * Returns `status: 'revoked'` if the key was revoked so callers fail closed
 * even when an in-memory cache still holds a stale copy.
 */
export async function loadMpcKeyFromDb(
  accountId: string,
  decryptFn: (encrypted: EncryptedKeyShare) => string
): Promise<{
  found: boolean;
  revoked: boolean;
  key?: MpcThresholdKey;
  userId?: string | null;
  walletId?: string | null;
}> {
  const supabase = createServerSupabaseClient();
  const cleanId = accountId.trim();

  const { data: row, error } = await supabase
    .from('mpc_keys')
    .select('*')
    .eq('account_id', cleanId)
    .maybeSingle();

  if (error || !row) {
    return { found: false, revoked: false };
  }

  const r = row as any;
  if (r.status !== 'active') {
    return {
      found: true,
      revoked: true,
      userId: r.user_id ?? null,
      walletId: r.wallet_id ?? null,
    };
  }

  // Decrypt Share 1 inside server keystore boundary
  const agentShareHex = decryptFn(r.encrypted_agent_share as EncryptedKeyShare);
  const agentFingerprint = crypto
    .createHash('sha256')
    .update(agentShareHex)
    .digest('hex')
    .slice(0, 16);

  if (r.agent_share_fingerprint && agentFingerprint !== r.agent_share_fingerprint) {
    throw new Error('[MPC Security Exception] Agent share fingerprint mismatch upon hydration.');
  }

  const agentSessionShare: MpcShare = {
    index: 1,
    value: agentShareHex,
    fingerprint: agentFingerprint,
  };

  // Share 3 is never stored on the server; reconstruct metadata stub with fingerprint only
  const userRecoveryShareStub: MpcShare = {
    index: 3,
    value: '',
    fingerprint: r.recovery_share_fingerprint,
  };

  const hydrated: MpcThresholdKey = {
    accountId: r.account_id,
    curve: r.curve as MpcCurve,
    publicKeyHex: r.public_key_hex,
    publicKeyDer: r.public_key_der,
    threshold: Number(r.threshold ?? 2),
    totalShares: Number(r.total_shares ?? 3),
    agentSessionShare,
    encryptedServerShare: r.encrypted_server_share as EncryptedKeyShare,
    userRecoveryShare: userRecoveryShareStub,
    status: 'active',
    keyRotationCount: Number(r.key_rotation_count ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

  return {
    found: true,
    revoked: false,
    key: hydrated,
    userId: r.user_id ?? null,
    walletId: r.wallet_id ?? null,
  };
}

/**
 * Revokes an MPC key in PostgreSQL (`mpc_keys`) across all serverless instances.
 */
export async function revokeMpcKeyInDb(accountId: string): Promise<void> {
  const supabase = createServerSupabaseClient();
  const cleanId = accountId.trim();
  const nowIso = new Date().toISOString();

  await supabase
    .from('mpc_keys')
    .update({
      status: 'revoked',
      revoked_at: nowIso,
      updated_at: nowIso,
    })
    .eq('account_id', cleanId);
}

/**
 * Records and checks an MPC signing intent nonce in PostgreSQL to prevent replays across instances.
 */
export async function recordMpcIntentNonceInDb(
  nonceHash: string,
  accountId: string
): Promise<{ replayDetected: boolean }> {
  const supabase = createServerSupabaseClient();

  const { data: existing } = await supabase
    .from('mpc_intent_nonces')
    .select('nonce_hash')
    .eq('nonce_hash', nonceHash)
    .maybeSingle();

  if (existing) {
    return { replayDetected: true };
  }

  const { error } = await supabase
    .from('mpc_intent_nonces')
    .insert({
      nonce_hash: nonceHash,
      account_id: accountId.trim(),
    });

  if (error && (error as any).code === '23505') {
    return { replayDetected: true };
  }

  return { replayDetected: false };
}

/**
 * Persists an encrypted delegated agent session key to PostgreSQL (`delegated_agent_sessions`).
 */
export async function saveDelegatedSessionToDb(params: {
  agentId: string;
  userId: string;
  walletId: string;
  accountId: string;
  publicKeyHex: string;
  encryptedSessionKey: EncryptedKeyShare;
}): Promise<void> {
  const supabase = createServerSupabaseClient();
  const { data: existing } = await supabase
    .from('delegated_agent_sessions')
    .select('id')
    .eq('agent_id', params.agentId)
    .maybeSingle();

  const payload = {
    agent_id: params.agentId,
    user_id: params.userId,
    wallet_id: params.walletId,
    account_id: params.accountId.trim(),
    public_key_hex: params.publicKeyHex,
    encrypted_session_key: params.encryptedSessionKey,
    status: 'active',
    revoked_at: null,
    updated_at: new Date().toISOString(),
  };

  if (existing && (existing as any).id) {
    await supabase
      .from('delegated_agent_sessions')
      .update(payload)
      .eq('agent_id', params.agentId);
  } else {
    await supabase
      .from('delegated_agent_sessions')
      .insert(payload);
  }
}

/**
 * Loads active delegated agent session keys for an account from PostgreSQL.
 */
export async function loadActiveDelegatedSessionsForAccount(
  accountId: string
): Promise<
  Array<{
    agentId: string;
    accountId: string;
    encryptedSessionKey: EncryptedKeyShare;
    status: string;
  }>
> {
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('delegated_agent_sessions')
    .select('agent_id, account_id, encrypted_session_key, status')
    .eq('account_id', accountId.trim())
    .eq('status', 'active');

  if (error || !Array.isArray(data)) {
    return [];
  }

  return data.map((row: any) => ({
    agentId: row.agent_id,
    accountId: row.account_id,
    encryptedSessionKey: row.encrypted_session_key,
    status: row.status,
  }));
}

/**
 * Revokes a delegated agent session in PostgreSQL.
 */
export async function revokeDelegatedSessionInDb(agentId: string): Promise<void> {
  const supabase = createServerSupabaseClient();
  const nowIso = new Date().toISOString();
  await supabase
    .from('delegated_agent_sessions')
    .update({
      status: 'revoked',
      revoked_at: nowIso,
      updated_at: nowIso,
    })
    .eq('agent_id', agentId);
}
