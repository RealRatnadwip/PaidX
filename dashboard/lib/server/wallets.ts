import type { SupabaseClient } from '@supabase/supabase-js';

export interface WalletUpsertPayload {
  user_id: string;
  address: string;
  chain_id: number;
  kind: 'eoa' | 'metamask_smart_account' | 'hedera';
  is_primary: boolean;
  smart_account_upgraded: boolean;
  network?: string;
  public_key?: string | null;
  evm_address?: string | null;
  verified?: boolean;
  verification_metadata?: Record<string, unknown>;
}

export interface WalletSaveResult {
  wallet: any | null;
  error: { message: string; code?: string } | null;
  conflict?: boolean;
}

/**
 * Saves or updates a wallet keyed by `(chain_id, address)` without requiring
 * a PostgreSQL `ON CONFLICT (chain_id, address)` constraint to exist.
 * Handles same-user updates, new inserts, and rare unique-index race conditions (`23505`).
 */
export async function saveWalletByChainAndAddress(
  supabase: SupabaseClient<any, any, any>,
  payload: WalletUpsertPayload,
  existingOwnedWalletId?: string | null
): Promise<WalletSaveResult> {
  const normalizedAddress = payload.address.toLowerCase();
  const rowPayload: WalletUpsertPayload = {
    ...payload,
    address: normalizedAddress,
  };

  let targetId = existingOwnedWalletId ?? null;
  if (!targetId) {
    const { data: existing } = await supabase
      .from('wallets')
      .select('id, user_id')
      .eq('chain_id', rowPayload.chain_id)
      .eq('address', normalizedAddress)
      .maybeSingle();

    if (existing) {
      if (existing.user_id !== rowPayload.user_id) {
        return {
          wallet: null,
          conflict: true,
          error: {
            message: 'This wallet address is already linked to another user account',
            code: 'WALLET_CONFLICT',
          },
        };
      }
      targetId = existing.id;
    }
  }

  if (targetId) {
    const { data, error } = await supabase
      .from('wallets')
      .update({
        ...rowPayload,
        updated_at: new Date().toISOString(),
      })
      .eq('id', targetId)
      .eq('user_id', rowPayload.user_id)
      .select()
      .single();

    return { wallet: data ?? null, error: error ? { message: error.message, code: error.code } : null };
  }

  const { data: inserted, error: insertError } = await supabase
    .from('wallets')
    .insert(rowPayload)
    .select()
    .single();

  if (!insertError) {
    return { wallet: inserted ?? null, error: null };
  }

  // Handle concurrent insert race cleanly when unique index is present.
  if (insertError.code === '23505') {
    const { data: raced } = await supabase
      .from('wallets')
      .select('id, user_id')
      .eq('chain_id', rowPayload.chain_id)
      .eq('address', normalizedAddress)
      .maybeSingle();

    if (raced && raced.user_id === rowPayload.user_id) {
      const { data: updated, error: updateErr } = await supabase
        .from('wallets')
        .update({
          ...rowPayload,
          updated_at: new Date().toISOString(),
        })
        .eq('id', raced.id)
        .eq('user_id', rowPayload.user_id)
        .select()
        .single();

      return {
        wallet: updated ?? null,
        error: updateErr ? { message: updateErr.message, code: updateErr.code } : null,
      };
    }

    if (raced && raced.user_id !== rowPayload.user_id) {
      return {
        wallet: null,
        conflict: true,
        error: {
          message: 'This wallet address is already linked to another user account',
          code: 'WALLET_CONFLICT',
        },
      };
    }
  }

  return {
    wallet: null,
    error: { message: insertError.message, code: insertError.code },
  };
}
