'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatUnits, type Address, type Hex } from 'viem';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { getRealUserSession, type UserSession } from '@/lib/auth';
import {
  CHAIN_ID,
  PAYMENT_TOKEN_ADDRESS,
  getExplorerAddressUrl,
  getExplorerTxUrl,
  truncateAddress,
} from '@/lib/base';
import { getBrowserPublicClient, getBrowserWalletClient, sepolia } from '@/lib/chain';
import { ERC20_ABI } from '@/lib/contracts';
import { formatUsdcDisplay, validateAndParseUsdcAmount } from '@/lib/amount';
import type { ResolvedRecipient } from '@/lib/ens/types';
import type { P2pLimitStatus } from '@/lib/p2p/limits';
import { p2pApiFetch, P2pApiError } from '@/lib/p2p/clientApi';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  Send as SendIcon,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
  UserCheck,
  Wallet,
  Zap,
} from 'lucide-react';

interface PayeeRecord {
  id: string;
  ens_name: string | null;
  address: string;
  label: string | null;
  avatar_url: string | null;
  last_sent_at: string | null;
  send_count: number;
}

interface PrepareResponse {
  transfer: {
    id: string;
    status: string;
    mode: 'direct_tx' | 'eip3009_relayed';
    amount: string;
    recipient_address: string;
    recipient_ens_name: string | null;
  };
  recipient: ResolvedRecipient;
  typedData: {
    domain: {
      name: string;
      version: string;
      chainId: number;
      verifyingContract: Address;
    };
    types: {
      TransferWithAuthorization: readonly [
        { name: 'from'; type: 'address' },
        { name: 'to'; type: 'address' },
        { name: 'value'; type: 'uint256' },
        { name: 'validAfter'; type: 'uint256' },
        { name: 'validBefore'; type: 'uint256' },
        { name: 'nonce'; type: 'bytes32' },
      ];
    };
    primaryType: 'TransferWithAuthorization';
    message: {
      from: Address;
      to: Address;
      value: string;
      validAfter: string;
      validBefore: string;
      nonce: Hex;
    };
  } | null;
  directTx: {
    tokenAddress: Address;
    recipient: Address;
    amountAtomic: string;
    chainId: number;
  } | null;
}

interface SettleResponse {
  success: boolean;
  status: 'confirmed' | 'submitted' | 'failed' | 'expired';
  txHash?: string | null;
  explorerUrl?: string | null;
  blockNumber?: number | null;
  transfer: {
    id: string;
    status: string;
    tx_hash: string | null;
    block_number: number | null;
    failure_reason: string | null;
    amount: string;
    recipient_address: string;
    recipient_ens_name: string | null;
    mode: 'direct_tx' | 'eip3009_relayed';
  };
}

type TransferMode = 'eip3009_relayed' | 'direct_tx';
type FlowStep = 'lookup' | 'amount' | 'review' | 'result';

const QUICK_AMOUNTS = ['1', '5', '10', '25'];

export default function SendP2pPage() {
  const [session, setSession] = useState<UserSession | null>(null);
  const [senderAddress, setSenderAddress] = useState<Address | null>(null);
  const [usdcBalance, setUsdcBalance] = useState<bigint>(0n);
  const [ethBalance, setEthBalance] = useState<bigint>(0n);
  const [limits, setLimits] = useState<P2pLimitStatus | null>(null);
  const [payees, setPayees] = useState<PayeeRecord[]>([]);

  const [step, setStep] = useState<FlowStep>('lookup');
  const [recipientInput, setRecipientInput] = useState('');
  const [resolvedRecipient, setResolvedRecipient] = useState<ResolvedRecipient | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [mode, setMode] = useState<TransferMode>('eip3009_relayed');
  const [amountError, setAmountError] = useState<string | null>(null);

  const [isEnsPanelOpen, setIsEnsPanelOpen] = useState(false);
  const [linkedEns, setLinkedEns] = useState<string | null>(null);
  const [ensInput, setEnsInput] = useState('');
  const [isLinkingEns, setIsLinkingEns] = useState(false);
  const [ensError, setEnsError] = useState<string | null>(null);
  const [ensSuccess, setEnsSuccess] = useState<string | null>(null);
  const [isSavingContact, setIsSavingContact] = useState(false);
  const [contactSavedFeedback, setContactSavedFeedback] = useState(false);

  const [prepared, setPrepared] = useState<PrepareResponse | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionStage, setExecutionStage] = useState<string>('');
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [resultData, setResultData] = useState<SettleResponse['transfer'] | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadBalances = useCallback(async (addr: Address) => {
    try {
      const client = getBrowserPublicClient();
      const [eth, usdc] = await Promise.all([
        client.getBalance({ address: addr }),
        client.readContract({
          address: PAYMENT_TOKEN_ADDRESS as Address,
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [addr],
        }),
      ]);
      setEthBalance(eth);
      setUsdcBalance(usdc);
    } catch (err) {
      console.warn('[Send] Balance load warning:', err);
    }
  }, []);

  const loadPayeesAndLimits = useCallback(async () => {
    try {
      const [payeesRes, ensRes] = await Promise.all([
        p2pApiFetch<{ payees: PayeeRecord[]; limits: P2pLimitStatus }>('/api/p2p/payees'),
        p2pApiFetch<{ ensName: string | null }>('/api/p2p/ens/link').catch(() => ({ ensName: null })),
      ]);
      setPayees(payeesRes.payees ?? []);
      setLimits(payeesRes.limits ?? null);
      setLinkedEns(ensRes.ensName ?? null);
      if (ensRes.ensName) setEnsInput(ensRes.ensName);
    } catch {
      // Handled gracefully if user session is still loading
    }
  }, []);

  const handleResolve = useCallback(
    async (
      rawTarget: string,
      opts?: { prefillAmount?: string | null; prefillNote?: string | null }
    ) => {
      const cleaned = rawTarget.trim();
      if (!cleaned) {
        setResolveError('Enter an ENS domain (e.g. alice.eth) or a 0x Ethereum address.');
        return;
      }

      setIsResolving(true);
      setResolveError(null);
      setPrepared(null);
      try {
        const res = await p2pApiFetch<{
          recipient: ResolvedRecipient;
          prefill: { amount: string | null; note: string | null } | null;
          limits: P2pLimitStatus;
        }>('/api/p2p/resolve', {
          method: 'POST',
          body: JSON.stringify({ input: cleaned }),
        });

        setResolvedRecipient(res.recipient);
        setLimits(res.limits);

        const nextAmount = opts?.prefillAmount ?? res.prefill?.amount ?? null;
        const nextNote = opts?.prefillNote ?? res.prefill?.note ?? null;
        if (nextAmount) setAmountInput(nextAmount);
        if (nextNote) setNoteInput(nextNote);

        setStep('amount');
      } catch (err) {
        setResolveError(err instanceof Error ? err.message : 'Unable to resolve recipient.');
      } finally {
        setIsResolving(false);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    async function init() {
      const s = await getRealUserSession();
      if (!active) return;
      setSession(s);
      const addr = (s?.eoaAddress || s?.smartAccountAddress) as Address | undefined;
      if (addr) {
        setSenderAddress(addr);
        loadBalances(addr);
      }
      await loadPayeesAndLimits();

      if (typeof window !== 'undefined') {
        const sp = new URLSearchParams(window.location.search);
        const toParam = sp.get('to')?.trim();
        const amtParam = sp.get('amount')?.trim();
        const noteParam = sp.get('note')?.trim();
        if (toParam) {
          setRecipientInput(toParam);
          handleResolve(toParam, { prefillAmount: amtParam, prefillNote: noteParam });
        }
      }
    }
    init();
    return () => {
      active = false;
      stopPolling();
    };
  }, [handleResolve, loadBalances, loadPayeesAndLimits, stopPolling]);

  const handleLinkEns = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!senderAddress || !ensInput.trim()) return;
    setIsLinkingEns(true);
    setEnsError(null);
    setEnsSuccess(null);
    try {
      const res = await p2pApiFetch<{ ensName: string }>('/api/p2p/ens/link', {
        method: 'POST',
        body: JSON.stringify({
          ensName: ensInput.trim(),
          walletAddress: senderAddress,
        }),
      });
      setLinkedEns(res.ensName);
      setEnsSuccess(`Verified! "${res.ensName}" resolves to your PaidX wallet.`);
    } catch (err) {
      setEnsError(err instanceof Error ? err.message : 'Unable to verify ENS domain.');
    } finally {
      setIsLinkingEns(false);
    }
  };

  const handleUnlinkEns = async () => {
    setIsLinkingEns(true);
    setEnsError(null);
    setEnsSuccess(null);
    try {
      await p2pApiFetch('/api/p2p/ens/link', { method: 'DELETE' });
      setLinkedEns(null);
      setEnsInput('');
      setEnsSuccess('ENS domain unlinked from your profile.');
    } catch (err) {
      setEnsError(err instanceof Error ? err.message : 'Failed to unlink ENS.');
    } finally {
      setIsLinkingEns(false);
    }
  };

  const handleSaveContact = async () => {
    if (!resolvedRecipient) return;
    setIsSavingContact(true);
    try {
      await p2pApiFetch('/api/p2p/payees', {
        method: 'POST',
        body: JSON.stringify({
          input: resolvedRecipient.ensNormalized || resolvedRecipient.address,
        }),
      });
      setContactSavedFeedback(true);
      setTimeout(() => setContactSavedFeedback(false), 2000);
      await loadPayeesAndLimits();
    } catch {
      // Ignore transient save error
    } finally {
      setIsSavingContact(false);
    }
  };

  const handleDeleteContact = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await p2pApiFetch(`/api/p2p/payees?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      setPayees((prev) => prev.filter((p) => p.id !== id));
    } catch {
      // Ignore
    }
  };

  const handleProceedToReview = () => {
    setAmountError(null);
    const parsed = validateAndParseUsdcAmount(amountInput);
    if (!parsed.ok) {
      setAmountError(parsed.error);
      return;
    }

    if (parsed.atomic > usdcBalance) {
      setAmountError(
        `Insufficient USDC balance (available: $${formatUsdcDisplay(usdcBalance)} USDC).`
      );
      return;
    }

    if (limits) {
      const perTx = BigInt(limits.perTxLimit);
      const remDaily = BigInt(limits.remainingToday);
      if (parsed.atomic > perTx) {
        setAmountError(
          `Exceeds your per-transaction limit of $${formatUsdcDisplay(perTx)} USDC.`
        );
        return;
      }
      if (parsed.atomic > remDaily) {
        setAmountError(
          `Exceeds your remaining daily limit of $${formatUsdcDisplay(remDaily)} USDC.`
        );
        return;
      }
    }

    setExecutionError(null);
    setStep('review');
  };

  const startStatusPolling = (transferId: string) => {
    stopPolling();
    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await p2pApiFetch<{ transfer: SettleResponse['transfer'] }>(
          `/api/p2p/transfers/${transferId}?sync=1`
        );
        setResultData(res.transfer);
        if (
          res.transfer.status === 'confirmed' ||
          res.transfer.status === 'failed' ||
          res.transfer.status === 'expired'
        ) {
          stopPolling();
          if (senderAddress) loadBalances(senderAddress);
          loadPayeesAndLimits();
        }
      } catch {
        // Keep polling gracefully on transient error
      }
    }, 2200);
  };

  const handleConfirmAndSend = async () => {
    if (!resolvedRecipient || !senderAddress) return;
    setIsExecuting(true);
    setExecutionError(null);

    try {
      setExecutionStage('Verifying ENS & reserving P2P allowance...');
      let activePrepared = prepared;

      const parsedAmount = validateAndParseUsdcAmount(amountInput);
      if (!parsedAmount.ok) {
        throw new Error(parsedAmount.error);
      }

      if (
        !activePrepared ||
        activePrepared.transfer.mode !== mode ||
        activePrepared.transfer.amount !== parsedAmount.atomic.toString() ||
        activePrepared.transfer.recipient_address.toLowerCase() !==
          resolvedRecipient.address.toLowerCase()
      ) {
        const idempotencyKey =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? `p2p_${crypto.randomUUID()}`
            : `p2p_${Date.now()}_${Math.random().toString(36).slice(2)}`;

        activePrepared = await p2pApiFetch<PrepareResponse>('/api/p2p/prepare', {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({
            recipientInput: resolvedRecipient.ensNormalized || resolvedRecipient.address,
            expectedAddress: resolvedRecipient.address,
            senderAddress,
            amount: parsedAmount.clean,
            mode,
            note: noteInput.trim() || null,
          }),
        });
        setPrepared(activePrepared);
      }

      setExecutionStage('Connecting MetaMask on Ethereum Sepolia...');
      const walletClient = await getBrowserWalletClient(senderAddress);
      const walletAddresses = await walletClient.getAddresses();
      const activeWallet = walletAddresses[0];
      if (!activeWallet || activeWallet.toLowerCase() !== senderAddress.toLowerCase()) {
        throw new Error(
          `Switch MetaMask account to ${truncateAddress(senderAddress)} before signing.`
        );
      }

      if (mode === 'eip3009_relayed') {
        if (!activePrepared.typedData) {
          throw new Error('Server did not return EIP-3009 typed authorization.');
        }

        setExecutionStage('Approve gasless USDC authorization in MetaMask...');
        const td = activePrepared.typedData;
        const signature = await walletClient.signTypedData({
          account: senderAddress,
          domain: td.domain,
          types: td.types,
          primaryType: 'TransferWithAuthorization',
          message: {
            from: td.message.from,
            to: td.message.to,
            value: BigInt(td.message.value),
            validAfter: BigInt(td.message.validAfter),
            validBefore: BigInt(td.message.validBefore),
            nonce: td.message.nonce,
          },
        });

        setExecutionStage('Relaying to Ethereum Sepolia...');
        const settleRes = await p2pApiFetch<SettleResponse>('/api/p2p/transfers', {
          method: 'POST',
          body: JSON.stringify({
            transferId: activePrepared.transfer.id,
            signature,
          }),
        });

        setResultData(settleRes.transfer);
        setStep('result');
        if (settleRes.status === 'submitted') {
          startStatusPolling(activePrepared.transfer.id);
        } else {
          loadBalances(senderAddress);
          loadPayeesAndLimits();
        }
      } else {
        if (!activePrepared.directTx) {
          throw new Error('Server did not return direct transfer parameters.');
        }

        setExecutionStage('Confirm USDC transfer in MetaMask...');
        const txHash = await walletClient.writeContract({
          account: senderAddress,
          address: activePrepared.directTx.tokenAddress,
          abi: ERC20_ABI,
          functionName: 'transfer',
          args: [
            activePrepared.directTx.recipient,
            BigInt(activePrepared.directTx.amountAtomic),
          ],
          chain: sepolia,
        });

        setExecutionStage('Verifying transaction receipt on Sepolia...');
        const settleRes = await p2pApiFetch<SettleResponse>('/api/p2p/transfers', {
          method: 'POST',
          body: JSON.stringify({
            transferId: activePrepared.transfer.id,
            txHash,
          }),
        });

        setResultData(settleRes.transfer);
        setStep('result');
        if (settleRes.status === 'submitted') {
          startStatusPolling(activePrepared.transfer.id);
        } else {
          loadBalances(senderAddress);
          loadPayeesAndLimits();
        }
      }
    } catch (err) {
      if (err instanceof P2pApiError && err.code === 'ENS_CHANGED' && err.data?.updatedRecipient) {
        setResolvedRecipient(err.data.updatedRecipient as ResolvedRecipient);
        setPrepared(null);
        setStep('amount');
        setResolveError(err.message);
      } else {
        const msg = err instanceof Error ? err.message : 'Transfer failed.';
        setExecutionError(
          msg.includes('User rejected') || msg.includes('denied transaction')
            ? 'Wallet signature was cancelled in MetaMask. No funds were moved.'
            : msg
        );
      }
    } finally {
      setIsExecuting(false);
      setExecutionStage('');
    }
  };

  const resetForNewSend = () => {
    stopPolling();
    setStep('lookup');
    setRecipientInput('');
    setResolvedRecipient(null);
    setAmountInput('');
    setNoteInput('');
    setPrepared(null);
    setResultData(null);
    setExecutionError(null);
    setResolveError(null);
    setAmountError(null);
  };

  const copyAddress = () => {
    if (!resolvedRecipient) return;
    navigator.clipboard?.writeText(resolvedRecipient.address);
    setCopiedAddr(true);
    setTimeout(() => setCopiedAddr(false), 1800);
  };

  return (
    <div className="space-y-6 sm:space-y-8 max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-[#E2E8F0] dark:border-white/10">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <h1 className="text-2xl sm:text-3xl font-semibold font-archivo tracking-tight text-[#111111] dark:text-[#F5F8FF]">
              Send Money
            </h1>
            <Badge variant="info" dot>SEPOLIA USDC</Badge>
          </div>
          <p className="text-xs sm:text-sm font-archivo text-[#64748B] dark:text-[#94A3B8]">
            Pay friends instantly by ENS domain (Sepolia, Mainnet &amp; Base-linked) or 0x address
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setIsEnsPanelOpen((prev) => !prev)}
        >
          <ShieldCheck className="w-4 h-4 mr-1.5" />
          {linkedEns ? linkedEns : 'Link My ENS'}
        </Button>
      </div>

      {isEnsPanelOpen && (
        <Card className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
              <h2 className="text-base font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                Link Verified ENS Domain
              </h2>
            </div>
            {linkedEns && <Badge variant="active">Verified</Badge>}
          </div>
          <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
            Bind an ENS domain that resolves on-chain to{' '}
            <span className="font-mono">{senderAddress ? truncateAddress(senderAddress) : 'your wallet'}</span>.
          </p>
          <form onSubmit={handleLinkEns} className="space-y-3">
            <Input
              placeholder="yourname.eth or yourname.base.eth"
              value={ensInput}
              onChange={(e) => setEnsInput(e.target.value)}
            />
            {ensError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{ensError}</span>
              </div>
            )}
            {ensSuccess && (
              <div className="p-3 rounded-xl bg-[#ECFDF5] dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-xs font-archivo text-[#047857] dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{ensSuccess}</span>
              </div>
            )}
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                isLoading={isLinkingEns}
                disabled={!ensInput.trim() || !senderAddress}
              >
                Verify &amp; Link ENS
              </Button>
              {linkedEns && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isLinkingEns}
                  onClick={handleUnlinkEns}
                >
                  <Unlink className="w-3.5 h-3.5 mr-1" />
                  Unlink
                </Button>
              )}
            </div>
          </form>
        </Card>
      )}

      {/* Wallet & Limit Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card variant="subtle" className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
            <span>Linked Sender Wallet</span>
            <Wallet className="w-3.5 h-3.5 text-[#1749F5]" />
          </div>
          {senderAddress ? (
            <p className="font-mono text-sm font-semibold text-[#111111] dark:text-[#F5F8FF] mt-1">
              {truncateAddress(senderAddress)}
            </p>
          ) : (
            <Link href="/dashboard/wallet" className="text-xs text-[#1749F5] underline mt-1 inline-block">
              Link MetaMask Wallet
            </Link>
          )}
        </Card>

        <Card variant="subtle" className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
            <span>Available Balance</span>
            <Sparkles className="w-3.5 h-3.5 text-[#10B981]" />
          </div>
          <p className="text-lg font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] mt-0.5">
            ${formatUsdcDisplay(usdcBalance)} <span className="text-xs text-[#64748B]">USDC</span>
          </p>
          <p className="text-[11px] font-mono text-[#64748B] dark:text-[#94A3B8]">
            {Number(formatUnits(ethBalance, 18)).toFixed(4)} ETH gas
          </p>
        </Card>

        <Card variant="subtle" className="p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
            <span>Remaining Daily P2P Limit</span>
            <ShieldCheck className="w-3.5 h-3.5 text-[#1749F5]" />
          </div>
          <p className="text-lg font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] mt-0.5">
            {limits ? `$${formatUsdcDisplay(limits.remainingToday)}` : '—'}{' '}
            <span className="text-xs text-[#64748B]">USDC</span>
          </p>
          {limits && (
            <p className="text-[11px] font-archivo text-[#64748B] dark:text-[#94A3B8]">
              Max ${formatUsdcDisplay(limits.perTxLimit)} / tx
            </p>
          )}
        </Card>
      </div>

      {/* Step 1: Lookup & Recent Payees */}
      {step === 'lookup' && (
        <div className="space-y-6">
          <Card>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleResolve(recipientInput);
              }}
              className="space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base sm:text-lg font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                  Who are you paying?
                </h2>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                <div className="flex-1">
                  <Input
                    placeholder="Enter ENS (alice.eth, bob.base.eth) or 0x address..."
                    value={recipientInput}
                    onChange={(e) => setRecipientInput(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  isLoading={isResolving}
                  disabled={!recipientInput.trim() || !senderAddress}
                  className="h-11 sm:h-12 px-6 shrink-0"
                >
                  <Search className="w-4 h-4 mr-1.5" />
                  Find Payee
                </Button>
              </div>

              {resolveError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{resolveError}</span>
                </div>
              )}

              {!senderAddress && session && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 text-xs font-archivo text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
                  <span>Connect and link your MetaMask wallet before sending P2P USDC transfers.</span>
                  <Link href="/dashboard/wallet">
                    <Button size="sm" variant="outline">Open Wallet</Button>
                  </Link>
                </div>
              )}
            </form>
          </Card>

          {/* Recent & Saved Contacts */}
          <Card>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-archivo font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#94A3B8]">
                Recent &amp; Saved Payees
              </h3>
              <span className="text-xs font-archivo text-[#64748B]">
                {payees.length} contact{payees.length === 1 ? '' : 's'}
              </span>
            </div>

            {payees.length === 0 ? (
              <p className="text-xs sm:text-sm font-archivo text-[#64748B] dark:text-[#94A3B8] py-4 text-center">
                Recipients you pay will appear here for one-tap repeat transfers.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {payees.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => {
                      const target = p.ens_name || p.address;
                      setRecipientInput(target);
                      handleResolve(target);
                    }}
                    className="group flex items-center justify-between p-3.5 rounded-2xl border border-[#E2E8F0] dark:border-white/10 bg-[#F8FAFC] dark:bg-white/[0.02] hover:border-[#1749F5] cursor-pointer transition-all"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-[#ECEEFF] dark:bg-white/10 text-[#1749F5] dark:text-[#5B8EFF] flex items-center justify-center font-semibold text-sm shrink-0 overflow-hidden">
                        {p.avatar_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.avatar_url} alt={p.ens_name || p.address} className="w-full h-full object-cover" />
                        ) : (
                          (p.ens_name || p.label || p.address.slice(2, 4)).slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] truncate">
                          {p.ens_name || p.label || truncateAddress(p.address)}
                        </p>
                        <p className="text-[11px] font-mono text-[#64748B] dark:text-[#94A3B8]">
                          {truncateAddress(p.address)} • {p.send_count} sent
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteContact(p.id, e)}
                      aria-label="Remove saved payee"
                      className="opacity-0 group-hover:opacity-100 p-1.5 text-[#94A3B8] hover:text-[#EF4444] transition-opacity"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Step 2: Verified Recipient Card & Amount */}
      {step === 'amount' && resolvedRecipient && (
        <div className="space-y-5">
          <button
            type="button"
            onClick={() => {
              setStep('lookup');
              setAmountError(null);
            }}
            className="inline-flex items-center gap-1.5 text-xs font-archivo font-medium text-[#64748B] hover:text-[#111111] dark:text-[#94A3B8] dark:hover:text-white"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Change Recipient
          </button>

          {/* Verified Recipient Banner */}
          <Card variant="lavender" className="p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start sm:items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-white dark:bg-[#09152D] border border-[#DFE3F8] dark:border-white/10 flex items-center justify-center font-semibold text-[#1749F5] dark:text-[#5B8EFF] overflow-hidden shrink-0">
                  {resolvedRecipient.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={resolvedRecipient.avatarUrl}
                      alt={resolvedRecipient.ensNormalized || resolvedRecipient.address}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <UserCheck className="w-6 h-6" />
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                      {resolvedRecipient.ensNormalized || truncateAddress(resolvedRecipient.address)}
                    </h2>
                    {resolvedRecipient.reverseMatch ? (
                      <Badge variant="active" dot>ENS Verified</Badge>
                    ) : resolvedRecipient.ensNormalized ? (
                      <Badge variant="warning">Unverified Reverse</Badge>
                    ) : (
                      <Badge variant="default">Raw Address</Badge>
                    )}
                    {resolvedRecipient.resolvedVia === 'base_coin_type' || resolvedRecipient.baseLinkedAddress ? (
                      <Badge variant="purple">Base-Linked ENS</Badge>
                    ) : null}
                    {resolvedRecipient.paidxUserId && (
                      <Badge variant="info">PaidX User</Badge>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-[#334155] dark:text-[#A9B9D5] break-all">
                      {resolvedRecipient.address}
                    </span>
                    <button
                      type="button"
                      onClick={copyAddress}
                      className="text-[#1749F5] dark:text-[#5B8EFF] hover:opacity-80"
                      title="Copy address"
                    >
                      {copiedAddr ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleSaveContact}
                isLoading={isSavingContact}
                className="shrink-0"
              >
                {contactSavedFeedback ? (
                  <>
                    <Check className="w-3.5 h-3.5 mr-1.5 text-[#10B981]" />
                    Saved
                  </>
                ) : (
                  <>
                    <Bookmark className="w-3.5 h-3.5 mr-1.5" />
                    Save Payee
                  </>
                )}
              </Button>
            </div>

            {resolvedRecipient.warnings.length > 0 && (
              <div className="mt-4 pt-4 border-t border-[#DFE3F8] dark:border-white/10 space-y-1.5">
                {resolvedRecipient.warnings.map((w) => (
                  <p
                    key={w}
                    className="text-xs font-archivo text-amber-800 dark:text-amber-300 flex items-center gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {w === 'REVERSE_RECORD_UNSET' &&
                        'Forward ENS matched, but no reverse ENS record is set for this address.'}
                      {w === 'REVERSE_RECORD_MISMATCH' &&
                        `Caution: reverse ENS record points to "${resolvedRecipient.reverseEnsName}". Verify the hex address carefully.`}
                      {w === 'SUSPICIOUS_CONFUSABLE' &&
                        'Caution: domain contains non-ASCII / unicode characters. Verify lookalike characters carefully.'}
                      {w === 'SELF_TRANSFER' &&
                        'You are sending funds to your own linked address.'}
                      {w === 'RESOLVED_VIA_BASE_RECORD' &&
                        'Resolved via Base ENSIP-11 record; USDC will settle to this address on Ethereum Sepolia.'}
                    </span>
                  </p>
                ))}
              </div>
            )}
          </Card>

          {/* Amount & Mode Form */}
          <Card className="space-y-6">
            <div>
              <label className="block text-xs sm:text-[13px] font-archivo font-medium text-[#090B12] dark:text-[#F5F8FF] mb-2">
                Amount (USDC on Ethereum Sepolia)
              </label>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-archivo font-semibold text-[#64748B]">
                  $
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setAmountError(null);
                  }}
                  className="w-full h-16 bg-[#F8FAFC] dark:bg-white/5 border border-[#E2E8F0] dark:border-white/15 rounded-2xl pl-10 pr-20 text-3xl font-archivo font-semibold text-[#111111] dark:text-white focus:outline-none focus:border-[#1749F5] focus:ring-2 focus:ring-[#1749F5]/20"
                />
                <span className="absolute right-4 top-1/2 -translate-y-1/2 text-xs font-archivo font-semibold uppercase tracking-wider text-[#64748B]">
                  USDC
                </span>
              </div>
              <div className="flex flex-wrap gap-2 mt-3">
                {QUICK_AMOUNTS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setAmountInput(preset);
                      setAmountError(null);
                    }}
                    className="px-3.5 py-1.5 rounded-full text-xs font-archivo font-medium border border-[#E2E8F0] dark:border-white/15 bg-[#F8FAFC] dark:bg-white/5 hover:border-[#1749F5] text-[#334155] dark:text-[#D3DEF1] transition-colors"
                  >
                    ${preset} USDC
                  </button>
                ))}
              </div>
            </div>

            <Input
              label="Note (optional, max 140 chars)"
              placeholder="Dinner split, rent share..."
              maxLength={140}
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
            />

            {/* Execution Mode Toggle */}
            <div className="space-y-2">
              <label className="block text-xs sm:text-[13px] font-archivo font-medium text-[#090B12] dark:text-[#F5F8FF]">
                Settlement Mode
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setMode('eip3009_relayed')}
                  className={`p-4 rounded-2xl border text-left transition-all ${
                    mode === 'eip3009_relayed'
                      ? 'border-[#1749F5] bg-[#ECEEFF]/60 dark:bg-white/10'
                      : 'border-[#E2E8F0] dark:border-white/10 hover:border-[#1749F5]/40'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] flex items-center gap-1.5">
                      <Zap className="w-4 h-4 text-[#1749F5]" />
                      Gasless Relayed
                    </span>
                    <Badge variant="active">0 ETH Fee</Badge>
                  </div>
                  <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
                    Sign EIP-3009 authorization off-chain; PaidX pays Sepolia gas.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setMode('direct_tx')}
                  className={`p-4 rounded-2xl border text-left transition-all ${
                    mode === 'direct_tx'
                      ? 'border-[#1749F5] bg-[#ECEEFF]/60 dark:bg-white/10'
                      : 'border-[#E2E8F0] dark:border-white/10 hover:border-[#1749F5]/40'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] flex items-center gap-1.5">
                      <Wallet className="w-4 h-4 text-[#10B981]" />
                      Direct MetaMask
                    </span>
                    <Badge variant="default">Self-Broadcast</Badge>
                  </div>
                  <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
                    Broadcast ERC-20 USDC.transfer directly from MetaMask (~Sepolia ETH).
                  </p>
                </button>
              </div>
            </div>

            {amountError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{amountError}</span>
              </div>
            )}

            <Button
              type="button"
              size="lg"
              className="w-full"
              disabled={!amountInput.trim()}
              onClick={handleProceedToReview}
            >
              Review Transfer
              <ArrowRight className="w-4 h-4 ml-1.5" />
            </Button>
          </Card>
        </div>
      )}

      {/* Step 3: Review & Sign */}
      {step === 'review' && resolvedRecipient && (
        <Card className="space-y-6">
          <div className="flex items-center justify-between pb-4 border-b border-[#E2E8F0] dark:border-white/10">
            <button
              type="button"
              disabled={isExecuting}
              onClick={() => setStep('amount')}
              className="inline-flex items-center gap-1.5 text-xs font-archivo font-medium text-[#64748B] hover:text-[#111111] dark:text-[#94A3B8]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Edit Amount
            </button>
            <Badge variant="info">Review Before Signing</Badge>
          </div>

          <div className="text-center py-2">
            <p className="text-xs font-archivo uppercase tracking-wider text-[#64748B]">
              Sending Exactly
            </p>
            <p className="text-4xl font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF] mt-1">
              ${amountInput} <span className="text-lg text-[#64748B]">USDC</span>
            </p>
          </div>

          <div className="rounded-2xl bg-[#F8FAFC] dark:bg-white/5 border border-[#E2E8F0] dark:border-white/10 divide-y divide-[#E2E8F0] dark:divide-white/10 text-xs sm:text-sm font-archivo">
            <div className="p-4 flex justify-between gap-4">
              <span className="text-[#64748B]">Recipient</span>
              <div className="text-right">
                {resolvedRecipient.ensNormalized && (
                  <div className="font-semibold text-[#111111] dark:text-[#F5F8FF]">
                    {resolvedRecipient.ensNormalized}
                  </div>
                )}
                <div className="font-mono text-xs text-[#334155] dark:text-[#A9B9D5] break-all">
                  {resolvedRecipient.address}
                </div>
              </div>
            </div>
            <div className="p-4 flex justify-between gap-4">
              <span className="text-[#64748B]">Settlement Chain</span>
              <span className="font-medium text-[#111111] dark:text-[#F5F8FF]">
                Ethereum Sepolia ({CHAIN_ID})
              </span>
            </div>
            <div className="p-4 flex justify-between gap-4">
              <span className="text-[#64748B]">Execution Path</span>
              <span className="font-medium text-[#111111] dark:text-[#F5F8FF]">
                {mode === 'eip3009_relayed'
                  ? 'Gasless EIP-3009 Authorization'
                  : 'Direct MetaMask USDC.transfer'}
              </span>
            </div>
            {noteInput.trim() && (
              <div className="p-4 flex justify-between gap-4">
                <span className="text-[#64748B]">Note</span>
                <span className="text-[#111111] dark:text-[#F5F8FF]">{noteInput.trim()}</span>
              </div>
            )}
          </div>

          {executionError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{executionError}</span>
            </div>
          )}

          {isExecuting && executionStage && (
            <div className="p-3.5 rounded-xl bg-[#ECEEFF] dark:bg-white/5 border border-[#DFE3F8] dark:border-white/10 text-xs font-archivo text-[#1749F5] dark:text-[#5B8EFF] flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
              <span>{executionStage}</span>
            </div>
          )}

          <Button
            type="button"
            size="lg"
            className="w-full"
            isLoading={isExecuting}
            onClick={handleConfirmAndSend}
          >
            <SendIcon className="w-4 h-4 mr-2" />
            {mode === 'eip3009_relayed'
              ? 'Sign & Send Gasless USDC'
              : 'Confirm & Broadcast via MetaMask'}
          </Button>
        </Card>
      )}

      {/* Step 4: Live Settlement Receipt */}
      {step === 'result' && resultData && (
        <Card className="text-center space-y-6 py-8">
          <div className="flex justify-center">
            {resultData.status === 'confirmed' ? (
              <div className="w-16 h-16 rounded-full bg-[#ECFDF5] dark:bg-emerald-950/40 text-[#10B981] flex items-center justify-center">
                <CheckCircle2 className="w-9 h-9" />
              </div>
            ) : resultData.status === 'failed' || resultData.status === 'expired' ? (
              <div className="w-16 h-16 rounded-full bg-[#FEF2F2] dark:bg-red-950/40 text-[#EF4444] flex items-center justify-center">
                <AlertCircle className="w-9 h-9" />
              </div>
            ) : (
              <div className="w-16 h-16 rounded-full bg-[#ECEEFF] dark:bg-blue-950/40 text-[#1749F5] dark:text-[#5B8EFF] flex items-center justify-center">
                <Clock className="w-8 h-8 animate-pulse" />
              </div>
            )}
          </div>

          <div className="space-y-1">
            <h2 className="text-2xl font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
              {resultData.status === 'confirmed'
                ? 'USDC Transfer Confirmed!'
                : resultData.status === 'failed'
                  ? 'Transfer Failed'
                  : resultData.status === 'expired'
                    ? 'Authorization Expired'
                    : 'Broadcast Submitted — Confirming on Sepolia...'}
            </h2>
            <p className="text-sm font-archivo text-[#64748B] dark:text-[#94A3B8]">
              ${formatUsdcDisplay(resultData.amount)} USDC to{' '}
              {resultData.recipient_ens_name || truncateAddress(resultData.recipient_address)}
            </p>
            {resultData.failure_reason && (
              <p className="text-xs font-archivo text-[#EF4444] mt-2">
                {resultData.failure_reason}
              </p>
            )}
          </div>

          {resultData.tx_hash && (
            <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono">
              <a
                href={getExplorerTxUrl(resultData.tx_hash)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#ECEEFF] dark:bg-white/10 text-[#1749F5] dark:text-[#5B8EFF] hover:underline"
              >
                <span>View on Sepolia Etherscan ({truncateAddress(resultData.tx_hash)})</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <a
                href={getExplorerAddressUrl(resultData.recipient_address)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[#64748B] hover:text-[#111111] dark:hover:text-white"
              >
                <span>Recipient Explorer</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}

          <div className="flex flex-col sm:flex-row justify-center gap-3 pt-2">
            <Button type="button" onClick={resetForNewSend}>
              Send Another Payment
            </Button>
            <Link href="/dashboard/transactions">
              <Button type="button" variant="outline" className="w-full sm:w-auto">
                View Transaction Ledger
              </Button>
            </Link>
          </div>
        </Card>
      )}

    </div>
  );
}
