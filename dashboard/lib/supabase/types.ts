export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          display_name: string | null;
          email: string | null;
          phone: string | null;
          role: string;
          currency_preference: string;
          ens_name: string | null;
          ens_verified_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          display_name?: string | null;
          email?: string | null;
          phone?: string | null;
          role?: string;
          currency_preference?: string;
          ens_name?: string | null;
          ens_verified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          display_name?: string | null;
          email?: string | null;
          phone?: string | null;
          role?: string;
          currency_preference?: string;
          ens_name?: string | null;
          ens_verified_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      wallets: {
        Row: {
          id: string;
          user_id: string;
          address: string;
          chain_id: number;
          kind: string;
          is_primary: boolean;
          smart_account_upgraded: boolean;
          network?: string | null;
          public_key?: string | null;
          verified?: boolean;
          verification_metadata?: Record<string, any> | null;
          evm_address?: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          address: string;
          chain_id: number;
          kind: string;
          is_primary?: boolean;
          smart_account_upgraded?: boolean;
          network?: string | null;
          public_key?: string | null;
          verified?: boolean;
          verification_metadata?: Record<string, any> | null;
          evm_address?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          address?: string;
          chain_id?: number;
          kind?: string;
          is_primary?: boolean;
          smart_account_upgraded?: boolean;
          network?: string | null;
          public_key?: string | null;
          verified?: boolean;
          verification_metadata?: Record<string, any> | null;
          evm_address?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      wallet_challenges: {
        Row: {
          id: string;
          user_id: string;
          wallet_address: string;
          network: string;
          chain_id: number;
          action: string;
          challenge_text: string;
          nonce: string;
          used: boolean;
          used_at: string | null;
          expires_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          wallet_address: string;
          network?: string;
          chain_id?: number;
          action?: string;
          challenge_text: string;
          nonce: string;
          used?: boolean;
          used_at?: string | null;
          expires_at: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          wallet_address?: string;
          network?: string;
          chain_id?: number;
          action?: string;
          challenge_text?: string;
          nonce?: string;
          used?: boolean;
          used_at?: string | null;
          expires_at?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      permissions: {
        Row: {
          id: string;
          user_id: string;
          wallet_id: string;
          chain_id: number;
          session_account_address: string;
          token_address: string;
          permission_type: string;
          period_seconds: number;
          limit_per_period: string;
          remaining_in_period: string;
          current_period_start: string;
          valid_after: string;
          valid_until: string;
          status: string;
          grant_payload: Json;
          revocation_tx_hash: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          wallet_id: string;
          chain_id: number;
          session_account_address: string;
          token_address: string;
          permission_type: string;
          period_seconds: number;
          limit_per_period: string;
          remaining_in_period: string;
          current_period_start?: string;
          valid_after: string;
          valid_until: string;
          status?: string;
          grant_payload?: Json;
          revocation_tx_hash?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          wallet_id?: string;
          chain_id?: number;
          session_account_address?: string;
          token_address?: string;
          permission_type?: string;
          period_seconds?: number;
          limit_per_period?: string;
          remaining_in_period?: string;
          current_period_start?: string;
          valid_after?: string;
          valid_until?: string;
          status?: string;
          grant_payload?: Json;
          revocation_tx_hash?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      cards: {
        Row: {
          id: string;
          user_id: string;
          uid_hash: string;
          status: string;
          registration_tx_hash: string | null;
          registered_at_block: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          uid_hash: string;
          status?: string;
          registration_tx_hash?: string | null;
          registered_at_block?: number | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          uid_hash?: string;
          status?: string;
          registration_tx_hash?: string | null;
          registered_at_block?: number | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      merchants: {
        Row: {
          id: string;
          owner_user_id: string;
          name: string;
          slug: string | null;
          payout_address: string;
          status: string;
          is_active?: boolean;
          register_tx_hash: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          owner_user_id: string;
          name: string;
          slug?: string | null;
          payout_address: string;
          status?: string;
          is_active?: boolean;
          register_tx_hash?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          owner_user_id?: string;
          name?: string;
          slug?: string | null;
          payout_address?: string;
          status?: string;
          is_active?: boolean;
          register_tx_hash?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      payments: {
        Row: {
          id: string;
          idempotency_key: string;
          merchant_id: string;
          user_id: string;
          card_id: string;
          permission_id: string;
          amount: string;
          token_address: string;
          chain_id: number;
          status: string;
          user_op_hash: string | null;
          tx_hash: string | null;
          block_number: number | null;
          failure_reason: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idempotency_key: string;
          merchant_id: string;
          user_id: string;
          card_id: string;
          permission_id: string;
          amount: string;
          token_address: string;
          chain_id: number;
          status?: string;
          user_op_hash?: string | null;
          tx_hash?: string | null;
          block_number?: number | null;
          failure_reason?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idempotency_key?: string;
          merchant_id?: string;
          user_id?: string;
          card_id?: string;
          permission_id?: string;
          amount?: string;
          token_address?: string;
          chain_id?: number;
          status?: string;
          user_op_hash?: string | null;
          tx_hash?: string | null;
          block_number?: number | null;
          failure_reason?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      chain_events: {
        Row: {
          id: string;
          chain_id: number;
          tx_hash: string;
          log_index: number;
          event_name: string;
          contract_address: string;
          block_number: number;
          payload: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          chain_id: number;
          tx_hash: string;
          log_index: number;
          event_name: string;
          contract_address: string;
          block_number: number;
          payload: Json;
          created_at?: string;
        };
        Update: {
          id?: string;
          chain_id?: number;
          tx_hash?: string;
          log_index?: number;
          event_name?: string;
          contract_address?: string;
          block_number?: number;
          payload?: Json;
          created_at?: string;
        };
        Relationships: [];
      };
      indexer_cursors: {
        Row: {
          cursor_name: string;
          chain_id: number;
          last_block: number;
          updated_at: string;
        };
        Insert: {
          cursor_name: string;
          chain_id: number;
          last_block: number;
          updated_at?: string;
        };
        Update: {
          cursor_name?: string;
          chain_id?: number;
          last_block?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      agent_connections: {
        Row: {
          id: string;
          user_id: string;
          wallet_id: string;
          agent_name: string;
          api_key_hash: string;
          api_key_prefix: string;
          status: string;
          revoked_at: string | null;
          expires_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          wallet_id: string;
          agent_name: string;
          api_key_hash: string;
          api_key_prefix: string;
          status?: string;
          revoked_at?: string | null;
          expires_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          wallet_id?: string;
          agent_name?: string;
          api_key_hash?: string;
          api_key_prefix?: string;
          status?: string;
          revoked_at?: string | null;
          expires_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_connections_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "agent_connections_wallet_id_fkey";
            columns: ["wallet_id"];
            isOneToOne: false;
            referencedRelation: "wallets";
            referencedColumns: ["id"];
          }
        ];
      };
      agent_policies: {
        Row: {
          id: string;
          agent_id: string;
          max_amount_per_tx: string;
          daily_budget: string;
          monthly_budget: string;
          spent_today: string;
          spent_this_month: string;
          period_start_date: string;
          autonomous_payments_enabled: boolean;
          require_approval_above: string | null;
          allowed_networks: string[];
          allowed_assets: string[];
          allowed_recipients: string[] | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          agent_id: string;
          max_amount_per_tx: string;
          daily_budget: string;
          monthly_budget: string;
          spent_today?: string;
          spent_this_month?: string;
          period_start_date?: string;
          autonomous_payments_enabled?: boolean;
          require_approval_above?: string | null;
          allowed_networks?: string[];
          allowed_assets?: string[];
          allowed_recipients?: string[] | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          agent_id?: string;
          max_amount_per_tx?: string;
          daily_budget?: string;
          monthly_budget?: string;
          spent_today?: string;
          spent_this_month?: string;
          period_start_date?: string;
          autonomous_payments_enabled?: boolean;
          require_approval_above?: string | null;
          allowed_networks?: string[];
          allowed_assets?: string[];
          allowed_recipients?: string[] | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_policies_agent_id_fkey";
            columns: ["agent_id"];
            isOneToOne: true;
            referencedRelation: "agent_connections";
            referencedColumns: ["id"];
          }
        ];
      };
      agent_spending_reservations: {
        Row: {
          id: string;
          agent_id: string;
          idempotency_key: string;
          amount: string;
          asset: string;
          network: string;
          recipient: string;
          status: string;
          release_reason: string | null;
          expires_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          agent_id: string;
          idempotency_key: string;
          amount: string;
          asset: string;
          network: string;
          recipient: string;
          status?: string;
          release_reason?: string | null;
          expires_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          agent_id?: string;
          idempotency_key?: string;
          amount?: string;
          asset?: string;
          network?: string;
          recipient?: string;
          status?: string;
          release_reason?: string | null;
          expires_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_spending_reservations_agent_id_fkey";
            columns: ["agent_id"];
            isOneToOne: false;
            referencedRelation: "agent_connections";
            referencedColumns: ["id"];
          }
        ];
      };
      agent_payments: {
        Row: {
          id: string;
          agent_id: string;
          user_id: string;
          wallet_id: string;
          reservation_id: string | null;
          recipient: string;
          amount_atomic: string;
          amount_display: string;
          asset: string;
          asset_id: string;
          network: string;
          payment_scheme: string;
          status: string;
          idempotency_key: string;
          tx_id: string | null;
          hashscan_url: string | null;
          hcs_topic_id: string | null;
          hcs_sequence_number: number | null;
          hcs_status: string;
          failure_reason: string | null;
          amount_usd_micro: string | null;
          price_source: string | null;
          price_usd: string | null;
          price_timestamp: string | null;
          confirmed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          agent_id: string;
          user_id: string;
          wallet_id: string;
          reservation_id?: string | null;
          recipient: string;
          amount_atomic: string;
          amount_display: string;
          asset: string;
          asset_id: string;
          network?: string;
          payment_scheme?: string;
          status?: string;
          idempotency_key: string;
          tx_id?: string | null;
          hashscan_url?: string | null;
          hcs_topic_id?: string | null;
          hcs_sequence_number?: number | null;
          hcs_status?: string;
          failure_reason?: string | null;
          amount_usd_micro?: string | null;
          price_source?: string | null;
          price_usd?: string | null;
          price_timestamp?: string | null;
          confirmed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          agent_id?: string;
          user_id?: string;
          wallet_id?: string;
          reservation_id?: string | null;
          recipient?: string;
          amount_atomic?: string;
          amount_display?: string;
          asset?: string;
          asset_id?: string;
          network?: string;
          payment_scheme?: string;
          status?: string;
          idempotency_key?: string;
          tx_id?: string | null;
          hashscan_url?: string | null;
          hcs_topic_id?: string | null;
          hcs_sequence_number?: number | null;
          hcs_status?: string;
          failure_reason?: string | null;
          amount_usd_micro?: string | null;
          price_source?: string | null;
          price_usd?: string | null;
          price_timestamp?: string | null;
          confirmed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_payments_agent_id_fkey";
            columns: ["agent_id"];
            isOneToOne: false;
            referencedRelation: "agent_connections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "agent_payments_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "agent_payments_wallet_id_fkey";
            columns: ["wallet_id"];
            isOneToOne: false;
            referencedRelation: "wallets";
            referencedColumns: ["id"];
          }
        ];
      };
      hcs_audit_events: {
        Row: {
          id: string;
          payment_id: string | null;
          topic_id: string;
          sequence_number: number | null;
          event_type: string;
          payload: Json;
          running_hash: string | null;
          published_at: string;
        };
        Insert: {
          id?: string;
          payment_id?: string | null;
          topic_id: string;
          sequence_number?: number | null;
          event_type: string;
          payload?: Json;
          running_hash?: string | null;
          published_at?: string;
        };
        Update: {
          id?: string;
          payment_id?: string | null;
          topic_id?: string;
          sequence_number?: number | null;
          event_type?: string;
          payload?: Json;
          running_hash?: string | null;
          published_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hcs_audit_events_payment_id_fkey";
            columns: ["payment_id"];
            isOneToOne: false;
            referencedRelation: "agent_payments";
            referencedColumns: ["id"];
          }
        ];
      };
      p2p_transfers: {
        Row: {
          id: string;
          idempotency_key: string;
          submit_idempotency_key: string | null;
          sender_user_id: string;
          sender_address: string;
          recipient_user_id: string | null;
          recipient_input: string;
          recipient_ens_name: string | null;
          recipient_address: string;
          ens_network: string | null;
          ens_verified: boolean;
          ens_resolved_via: string | null;
          chain_id: number;
          token_address: string;
          amount: string;
          mode: 'direct_tx' | 'eip3009_relayed';
          status: 'created' | 'reserved' | 'awaiting_signature' | 'submitted' | 'uncertain' | 'confirmed' | 'failed' | 'expired';
          limit_state: 'none' | 'reserved' | 'committed' | 'released';
          nonce: string | null;
          valid_after: string | null;
          valid_before: string | null;
          tx_hash: string | null;
          block_number: number | null;
          note: string | null;
          failure_reason: string | null;
          confirmed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idempotency_key: string;
          submit_idempotency_key?: string | null;
          sender_user_id: string;
          sender_address: string;
          recipient_user_id?: string | null;
          recipient_input: string;
          recipient_ens_name?: string | null;
          recipient_address: string;
          ens_network?: string | null;
          ens_verified?: boolean;
          ens_resolved_via?: string | null;
          chain_id?: number;
          token_address?: string;
          amount: string;
          mode: 'direct_tx' | 'eip3009_relayed';
          status?: 'created' | 'reserved' | 'awaiting_signature' | 'submitted' | 'uncertain' | 'confirmed' | 'failed' | 'expired';
          limit_state?: 'none' | 'reserved' | 'committed' | 'released';
          nonce?: string | null;
          valid_after?: string | null;
          valid_before?: string | null;
          tx_hash?: string | null;
          block_number?: number | null;
          note?: string | null;
          failure_reason?: string | null;
          confirmed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idempotency_key?: string;
          submit_idempotency_key?: string | null;
          sender_user_id?: string;
          sender_address?: string;
          recipient_user_id?: string | null;
          recipient_input?: string;
          recipient_ens_name?: string | null;
          recipient_address?: string;
          ens_network?: string | null;
          ens_verified?: boolean;
          ens_resolved_via?: string | null;
          chain_id?: number;
          token_address?: string;
          amount?: string;
          mode?: 'direct_tx' | 'eip3009_relayed';
          status?: 'created' | 'reserved' | 'awaiting_signature' | 'submitted' | 'uncertain' | 'confirmed' | 'failed' | 'expired';
          limit_state?: 'none' | 'reserved' | 'committed' | 'released';
          nonce?: string | null;
          valid_after?: string | null;
          valid_before?: string | null;
          tx_hash?: string | null;
          block_number?: number | null;
          note?: string | null;
          failure_reason?: string | null;
          confirmed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      mpc_keys: {
        Row: {
          id: string;
          user_id: string | null;
          wallet_id: string | null;
          account_id: string;
          curve: string;
          public_key_hex: string;
          public_key_der: string;
          threshold: number;
          total_shares: number;
          encrypted_agent_share: Json;
          agent_share_fingerprint: string;
          encrypted_server_share: Json;
          recovery_share_fingerprint: string;
          status: string;
          key_rotation_count: number;
          revoked_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          wallet_id?: string | null;
          account_id: string;
          curve: string;
          public_key_hex: string;
          public_key_der: string;
          threshold?: number;
          total_shares?: number;
          encrypted_agent_share: Json;
          agent_share_fingerprint: string;
          encrypted_server_share: Json;
          recovery_share_fingerprint: string;
          status?: string;
          key_rotation_count?: number;
          revoked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string | null;
          wallet_id?: string | null;
          account_id?: string;
          curve?: string;
          public_key_hex?: string;
          public_key_der?: string;
          threshold?: number;
          total_shares?: number;
          encrypted_agent_share?: Json;
          agent_share_fingerprint?: string;
          encrypted_server_share?: Json;
          recovery_share_fingerprint?: string;
          status?: string;
          key_rotation_count?: number;
          revoked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      p2p_payees: {
        Row: {
          id: string;
          user_id: string;
          ens_name: string | null;
          address: string;
          label: string | null;
          avatar_url: string | null;
          last_sent_at: string | null;
          send_count: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          ens_name?: string | null;
          address: string;
          label?: string | null;
          avatar_url?: string | null;
          last_sent_at?: string | null;
          send_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          ens_name?: string | null;
          address?: string;
          label?: string | null;
          avatar_url?: string | null;
          last_sent_at?: string | null;
          send_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      delegated_agent_sessions: {
        Row: {
          id: string;
          agent_id: string;
          user_id: string;
          wallet_id: string;
          account_id: string;
          public_key_hex: string;
          encrypted_session_key: Json;
          status: string;
          revoked_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          agent_id: string;
          user_id: string;
          wallet_id: string;
          account_id: string;
          public_key_hex: string;
          encrypted_session_key: Json;
          status?: string;
          revoked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          agent_id?: string;
          user_id?: string;
          wallet_id?: string;
          account_id?: string;
          public_key_hex?: string;
          encrypted_session_key?: Json;
          status?: string;
          revoked_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      p2p_limits: {
        Row: {
          user_id: string;
          daily_limit: string;
          per_tx_limit: string;
          spent_today: string;
          reserved_amount: string;
          period_start: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          daily_limit?: string;
          per_tx_limit?: string;
          spent_today?: string;
          reserved_amount?: string;
          period_start?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          daily_limit?: string;
          per_tx_limit?: string;
          spent_today?: string;
          reserved_amount?: string;
          period_start?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      p2p_rate_limits: {
        Row: {
          rate_key: string;
          window_start: string;
          request_count: number;
          updated_at: string;
        };
        Insert: {
          rate_key: string;
          window_start?: string;
          request_count?: number;
          updated_at?: string;
        };
        Update: {
          rate_key?: string;
          window_start?: string;
          request_count?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      audit_log: {
        Row: {
          id: string;
          actor_id: string | null;
          action: string;
          entity: string;
          entity_id: string | null;
          meta: Json | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          actor_id?: string | null;
          action: string;
          entity: string;
          entity_id?: string | null;
          meta?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          actor_id?: string | null;
          action?: string;
          entity?: string;
          entity_id?: string | null;
          meta?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      mpc_intent_nonces: {
        Row: {
          nonce_hash: string;
          account_id: string;
          created_at: string;
        };
        Insert: {
          nonce_hash: string;
          account_id: string;
          created_at?: string;
        };
        Update: {
          nonce_hash?: string;
          account_id?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      passkey_challenges: {
        Row: {
          challenge: string;
          user_id: string;
          type: string;
          expires_at: string;
          consumed_at: string | null;
          created_at: string;
        };
        Insert: {
          challenge: string;
          user_id: string;
          type: string;
          expires_at: string;
          consumed_at?: string | null;
          created_at?: string;
        };
        Update: {
          challenge?: string;
          user_id?: string;
          type?: string;
          expires_at?: string;
          consumed_at?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      passkey_credentials: {
        Row: {
          credential_id: string;
          user_id: string;
          public_key_spki_b64: string;
          public_key_cose_b64: string | null;
          algorithm: string;
          sign_count: number;
          transports: string[];
          created_at: string;
          last_used_at: string;
        };
        Insert: {
          credential_id: string;
          user_id: string;
          public_key_spki_b64: string;
          public_key_cose_b64?: string | null;
          algorithm: string;
          sign_count?: number;
          transports?: string[];
          created_at?: string;
          last_used_at?: string;
        };
        Update: {
          credential_id?: string;
          user_id?: string;
          public_key_spki_b64?: string;
          public_key_cose_b64?: string | null;
          algorithm?: string;
          sign_count?: number;
          transports?: string[];
          created_at?: string;
          last_used_at?: string;
        };
        Relationships: [];
      };
      oauth_clients: {
        Row: {
          client_id: string;
          client_name: string | null;
          redirect_uris: string[];
          grant_types: string[];
          response_types: string[];
          token_endpoint_auth_method: string;
          client_id_issued_at: number;
          created_at: string;
        };
        Insert: {
          client_id: string;
          client_name?: string | null;
          redirect_uris?: string[];
          grant_types?: string[];
          response_types?: string[];
          token_endpoint_auth_method?: string;
          client_id_issued_at: number;
          created_at?: string;
        };
        Update: {
          client_id?: string;
          client_name?: string | null;
          redirect_uris?: string[];
          grant_types?: string[];
          response_types?: string[];
          token_endpoint_auth_method?: string;
          client_id_issued_at?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      oauth_authorization_codes: {
        Row: {
          code_id: string;
          client_id: string;
          redirect_uri: string;
          code_challenge: string;
          code_challenge_method: string;
          scope: string;
          expires_at: string;
          consumed_at: string | null;
          created_at: string;
        };
        Insert: {
          code_id: string;
          client_id: string;
          redirect_uri?: string;
          code_challenge: string;
          code_challenge_method?: string;
          scope?: string;
          expires_at: string;
          consumed_at?: string | null;
          created_at?: string;
        };
        Update: {
          code_id?: string;
          client_id?: string;
          redirect_uri?: string;
          code_challenge?: string;
          code_challenge_method?: string;
          scope?: string;
          expires_at?: string;
          consumed_at?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      oauth_revoked_tokens: {
        Row: {
          token_id: string;
          token_type: string;
          expires_at: string;
          revoked_at: string;
        };
        Insert: {
          token_id: string;
          token_type: string;
          expires_at: string;
          revoked_at?: string;
        };
        Update: {
          token_id?: string;
          token_type?: string;
          expires_at?: string;
          revoked_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      check_p2p_rate_limit: {
        Args: {
          p_rate_key: string;
          p_max_requests: number;
          p_window_seconds: number;
        };
        Returns: Json;
      };
      reserve_p2p_limit: {
        Args: {
          p_user_id: string;
          p_amount: string;
          p_default_daily_limit?: string;
          p_default_per_tx_limit?: string;
        };
        Returns: Json;
      };
      commit_p2p_limit: {
        Args: {
          p_user_id: string;
          p_amount: string;
        };
        Returns: Json;
      };
      release_p2p_limit: {
        Args: {
          p_user_id: string;
          p_amount: string;
        };
        Returns: Json;
      };
      upsert_p2p_payee: {
        Args: {
          p_user_id: string;
          p_address: string;
          p_ens_name?: string | null;
          p_label?: string | null;
          p_avatar_url?: string | null;
        };
        Returns: undefined;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
