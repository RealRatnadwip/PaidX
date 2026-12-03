'use client';

import React, { useState, useEffect } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { getRealUserSession } from '@/lib/auth';
import { getExplorerTxUrl, truncateAddress } from '@/lib/base';
import { formatUsdc } from '@/lib/currency';
import { p2pApiFetch } from '@/lib/p2p/clientApi';
import {
  DollarSign,
  ExternalLink,
  Filter,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Search,
  AlertCircle,
  RefreshCw,
  ArrowUpRight,
  ArrowDownLeft,
  CreditCard,
} from 'lucide-react';

interface PaymentRecord {
  id: string;
  amount: string;
  status: 'created' | 'submitted' | 'confirmed' | 'failed';
  tx_hash: string | null;
  block_number: number | null;
  created_at: string;
  merchant_id: string;
  merchants?: {
    name?: string;
    business_name?: string;
    payout_address: string;
  } | null;
}

interface P2pRecord {
  id: string;
  sender_user_id: string;
  sender_address: string;
  recipient_user_id: string | null;
  recipient_ens_name: string | null;
  recipient_address: string;
  amount: string;
  mode: 'direct_tx' | 'eip3009_relayed';
  status: 'created' | 'reserved' | 'awaiting_signature' | 'submitted' | 'confirmed' | 'failed' | 'expired';
  tx_hash: string | null;
  block_number: number | null;
  note: string | null;
  created_at: string;
}

interface UnifiedLedgerItem {
  id: string;
  kind: 'pos' | 'p2p_sent' | 'p2p_received';
  status: string;
  title: string;
  subtitle: string;
  note?: string | null;
  amount: string;
  modeBadge: string;
  txHash: string | null;
  blockNumber: number | null;
  createdAt: string;
}

export default function TransactionsPage() {
  const [filter, setFilter] = useState<'all' | 'confirmed' | 'failed'>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'pos' | 'p2p'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [items, setItems] = useState<UnifiedLedgerItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const supabase = createBrowserSupabaseClient();

  const loadPayments = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const session = await getRealUserSession();
      if (!session) return;

      const [posRes, p2pRes] = await Promise.allSettled([
        supabase
          .from('payments')
          .select('*, merchants(name, payout_address)')
          .eq('user_id', session.id)
          .order('created_at', { ascending: false }),
        p2pApiFetch<{ transfers: P2pRecord[] }>('/api/p2p/transfers?limit=100'),
      ]);

      const merged: UnifiedLedgerItem[] = [];

      if (posRes.status === 'fulfilled') {
        if (posRes.value.error) throw posRes.value.error;
        for (const p of (posRes.value.data as unknown as PaymentRecord[]) ?? []) {
          merged.push({
            id: `pos_${p.id}`,
            kind: 'pos',
            status: p.status,
            title: p.merchants?.name || p.merchants?.business_name || 'Countertop Retail Register',
            subtitle: p.merchants?.payout_address ? truncateAddress(p.merchants.payout_address) : 'POS Merchant',
            amount: p.amount,
            modeBadge: 'POS Card Tap',
            txHash: p.tx_hash,
            blockNumber: p.block_number,
            createdAt: p.created_at,
          });
        }
      }

      if (p2pRes.status === 'fulfilled') {
        for (const t of p2pRes.value.transfers ?? []) {
          const isSent = t.sender_user_id === session.id;
          merged.push({
            id: `p2p_${t.id}`,
            kind: isSent ? 'p2p_sent' : 'p2p_received',
            status: t.status,
            title: isSent
              ? t.recipient_ens_name || truncateAddress(t.recipient_address)
              : truncateAddress(t.sender_address),
            subtitle: isSent
              ? `To ${t.recipient_address}`
              : `From ${t.sender_address}`,
            note: t.note,
            amount: t.amount,
            modeBadge:
              t.mode === 'eip3009_relayed'
                ? 'P2P Gasless (EIP-3009)'
                : 'P2P Direct MetaMask',
            txHash: t.tx_hash,
            blockNumber: t.block_number,
            createdAt: t.created_at,
          });
        }
      }

      merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setItems(merged);
    } catch (err: unknown) {
      console.warn('[Transactions] Fetch error:', err);
      const msg = err instanceof Error ? err.message : 'Failed to load transaction history';
      setLoadError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPayments();
  }, []);

  const filtered = items.filter((tx) => {
    if (kindFilter === 'pos' && tx.kind !== 'pos') return false;
    if (kindFilter === 'p2p' && tx.kind === 'pos') return false;
    if (filter === 'confirmed' && tx.status !== 'confirmed') return false;
    if (filter === 'failed' && tx.status !== 'failed' && tx.status !== 'expired') return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const titleMatch = tx.title.toLowerCase().includes(q);
      const subMatch = tx.subtitle.toLowerCase().includes(q);
      const hashMatch = tx.txHash?.toLowerCase().includes(q) ?? false;
      const noteMatch = tx.note?.toLowerCase().includes(q) ?? false;
      if (!titleMatch && !subMatch && !hashMatch && !noteMatch) return false;
    }
    return true;
  });

  return (
    <div className="space-y-8 sm:space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-[#E2E8F0] dark:border-white/10">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <h1 className="text-2xl sm:text-3xl font-semibold font-archivo tracking-tight text-[#111111] dark:text-[#F5F8FF]">
              Transaction Ledger
            </h1>
            <Badge variant="active" dot>SEPOLIA USDC</Badge>
          </div>
          <p className="text-xs sm:text-sm text-[#64748B] dark:text-[#94A3B8] font-archivo">
            Unified POS card settlements and Peer-to-Peer ENS/QR USDC transfers
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-3" />
            <input
              type="text"
              placeholder="Search ENS, merchant, hash..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-[#F8FAFC] dark:bg-white/5 border border-[#E2E8F0] dark:border-white/15 rounded-xl pl-9 pr-4 py-2.5 text-xs sm:text-sm font-archivo text-[#111111] dark:text-white placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1749F5] focus:ring-1 focus:ring-[#1749F5] transition-colors"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={loadPayments}
            disabled={isLoading}
            className="text-xs shrink-0"
            title="Refresh Ledger"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {loadError && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setKindFilter('all')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              kindFilter === 'all'
                ? 'bg-[#1749F5] text-white shadow-sm'
                : 'bg-[#F8FAFC] dark:bg-white/5 text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            All Activity ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setKindFilter('p2p')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              kindFilter === 'p2p'
                ? 'bg-[#1749F5] text-white shadow-sm'
                : 'bg-[#F8FAFC] dark:bg-white/5 text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            P2P Transfers ({items.filter((i) => i.kind !== 'pos').length})
          </button>
          <button
            type="button"
            onClick={() => setKindFilter('pos')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              kindFilter === 'pos'
                ? 'bg-[#1749F5] text-white shadow-sm'
                : 'bg-[#F8FAFC] dark:bg-white/5 text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            POS Cards ({items.filter((i) => i.kind === 'pos').length})
          </button>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              filter === 'all'
                ? 'bg-[#ECEEFF] text-[#1749F5] dark:bg-white/10 dark:text-[#5B8EFF] font-semibold'
                : 'text-[#64748B] hover:text-[#111111] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            All Statuses
          </button>
          <button
            type="button"
            onClick={() => setFilter('confirmed')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              filter === 'confirmed'
                ? 'bg-[#ECEEFF] text-[#1749F5] dark:bg-white/10 dark:text-[#5B8EFF] font-semibold'
                : 'text-[#64748B] hover:text-[#111111] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            Confirmed
          </button>
          <button
            type="button"
            onClick={() => setFilter('failed')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-archivo font-medium transition-all ${
              filter === 'failed'
                ? 'bg-[#ECEEFF] text-[#1749F5] dark:bg-white/10 dark:text-[#5B8EFF] font-semibold'
                : 'text-[#64748B] hover:text-[#111111] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            Failed
          </button>
        </div>
      </div>

      {/* Transaction Table */}
      <div className="bg-white dark:bg-[#09152D] rounded-[24px] border border-[#E2E8F0] dark:border-white/10 overflow-hidden shadow-sm">
        {isLoading ? (
          <div className="p-16 text-center text-xs sm:text-sm font-archivo text-[#64748B] dark:text-[#94A3B8] flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-[#1749F5]" />
            <span>Loading transaction ledger...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-16 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-[#ECEEFF] dark:bg-white/5 text-[#1749F5] dark:text-[#5B8EFF] flex items-center justify-center mx-auto shadow-sm">
              <Clock className="w-6 h-6" />
            </div>
            <p className="text-sm font-archivo font-medium text-[#111111] dark:text-[#F5F8FF]">
              No transactions match your criteria
            </p>
            <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
              Try adjusting your search query or filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm font-archivo">
              <thead>
                <tr className="bg-[#F8FAFC] dark:bg-white/[0.02] border-b border-[#E2E8F0] dark:border-white/10 text-[12px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                  <th className="py-3.5 px-6">Status</th>
                  <th className="py-3.5 px-6">Counterparty / Location</th>
                  <th className="py-3.5 px-6">Amount</th>
                  <th className="py-3.5 px-6">Transaction Hash</th>
                  <th className="py-3.5 px-6">Block</th>
                  <th className="py-3.5 px-6 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]/70 dark:divide-white/5">
                {filtered.map((tx) => (
                  <tr
                    key={tx.id}
                    className="hover:bg-[#F8FAFC]/80 dark:hover:bg-white/[0.02] transition-colors text-[#334155] dark:text-[#A9B9D5]"
                  >
                    <td className="py-4 px-6">
                      <span
                        className={
                          tx.status === 'confirmed'
                            ? 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#ECFDF5] text-[#10B981] dark:bg-emerald-950/40 dark:text-emerald-300'
                            : tx.status === 'failed' || tx.status === 'expired'
                            ? 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#FEF2F2] text-[#EF4444] dark:bg-red-950/40 dark:text-red-300'
                            : 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#ECEEFF] text-[#1749F5] dark:bg-blue-950/40 dark:text-blue-300'
                        }
                      >
                        {tx.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="py-4 px-6">
                      <div className="flex items-center gap-2 font-semibold text-[#111111] dark:text-[#F5F8FF]">
                        {tx.kind === 'p2p_sent' ? (
                          <ArrowUpRight className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        ) : tx.kind === 'p2p_received' ? (
                          <ArrowDownLeft className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                        ) : (
                          <CreditCard className="w-3.5 h-3.5 text-[#1749F5] shrink-0" />
                        )}
                        <span>{tx.title}</span>
                      </div>
                      <div className="font-mono text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate max-w-[240px]">
                        {tx.subtitle}
                      </div>
                      {tx.note && (
                        <div className="text-[11px] text-[#1749F5] dark:text-[#5B8EFF] italic mt-0.5">
                          &ldquo;{tx.note}&rdquo;
                        </div>
                      )}
                    </td>
                    <td className="py-4 px-6">
                      <div className="font-semibold text-base text-[#111111] dark:text-[#F5F8FF]">
                        {tx.kind === 'p2p_received' ? '+' : '-'}${formatUsdc(tx.amount)} USDC
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-medium">
                        {tx.modeBadge}
                      </div>
                    </td>
                    <td className="py-4 px-6">
                      {tx.txHash ? (
                        <a
                          href={getExplorerTxUrl(tx.txHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#1749F5] dark:text-[#5B8EFF] hover:underline inline-flex items-center gap-1 font-mono text-xs font-medium"
                        >
                          <span>{truncateAddress(tx.txHash)}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-[#94A3B8]">—</span>
                      )}
                    </td>
                    <td className="py-4 px-6 font-mono text-xs text-[#64748B] dark:text-[#94A3B8]">
                      {tx.blockNumber ? `#${tx.blockNumber}` : 'Pending'}
                    </td>
                    <td className="py-4 px-6 text-right text-xs text-[#64748B] dark:text-[#94A3B8]">
                      {new Date(tx.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
