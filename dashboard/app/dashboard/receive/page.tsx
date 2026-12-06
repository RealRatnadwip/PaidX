'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { QrCodeDisplay } from '@/components/ui/QrCodeDisplay';
import { getRealUserSession, type UserSession } from '@/lib/auth';
import { CHAIN_ID, PAYMENT_TOKEN_ADDRESS, getExplorerAddressUrl, truncateAddress } from '@/lib/base';
import { isAddress } from 'viem';
import { validateAndParseUsdcAmount } from '@/lib/amount';
import { buildP2pEip681Uri } from '@/lib/p2p/qr';
import { p2pApiFetch } from '@/lib/p2p/clientApi';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Link2,
  QrCode,
  Send,
  ShieldCheck,
  Unlink,
  Wallet,
} from 'lucide-react';

export default function ReceiveP2pPage() {
  const [session, setSession] = useState<UserSession | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);

  const [linkedEns, setLinkedEns] = useState<string | null>(null);
  const [ensInput, setEnsInput] = useState('');
  const [isLinkingEns, setIsLinkingEns] = useState(false);
  const [ensError, setEnsError] = useState<string | null>(null);
  const [ensSuccess, setEnsSuccess] = useState<string | null>(null);

  const [requestAmount, setRequestAmount] = useState('');
  const [requestNote, setRequestNote] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const loadEnsProfile = useCallback(async () => {
    try {
      const res = await p2pApiFetch<{
        ensName: string | null;
        ensVerifiedAt: string | null;
        wallets: Array<{ address: string; is_primary: boolean; chain_id?: number }>;
      }>('/api/p2p/ens/link');
      setLinkedEns(res.ensName);
      if (res.ensName) setEnsInput(res.ensName);
      const sepoliaWallets = (res.wallets ?? []).filter(
        (w) => (w.chain_id === undefined || Number(w.chain_id) === CHAIN_ID) && isAddress(w.address)
      );
      const dbPrimary =
        sepoliaWallets.find((w) => w.is_primary)?.address ?? sepoliaWallets[0]?.address ?? null;
      if (dbPrimary) {
        setWalletAddress(dbPrimary);
      }
    } catch {
      // Ignored if still authenticating
    }
  }, []);

  useEffect(() => {
    async function init() {
      const s = await getRealUserSession();
      setSession(s);
      const addr = s?.eoaAddress || s?.smartAccountAddress || null;
      if (addr) setWalletAddress(addr);
      await loadEnsProfile();
    }
    init();
  }, [loadEnsProfile]);

  const parsedAmount = useMemo(() => {
    if (!requestAmount.trim()) return null;
    const res = validateAndParseUsdcAmount(requestAmount);
    return res.ok ? res.atomic : null;
  }, [requestAmount]);

  const qrUri = useMemo(() => {
    if (!walletAddress) return '';
    return buildP2pEip681Uri({
      address: walletAddress,
      amountUsdcAtomic: parsedAmount,
      ensName: linkedEns,
      note: requestNote,
      chainId: CHAIN_ID,
      tokenAddress: PAYMENT_TOKEN_ADDRESS,
    });
  }, [linkedEns, parsedAmount, requestNote, walletAddress]);

  const shareSendUrl = useMemo(() => {
    if (!walletAddress || typeof window === 'undefined') return '';
    const url = new URL('/dashboard/send', window.location.origin);
    url.searchParams.set('to', linkedEns || walletAddress);
    if (parsedAmount && requestAmount.trim()) {
      url.searchParams.set('amount', requestAmount.trim());
    }
    if (requestNote.trim()) {
      url.searchParams.set('note', requestNote.trim());
    }
    return url.toString();
  }, [linkedEns, parsedAmount, requestAmount, requestNote, walletAddress]);

  const handleLinkEns = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walletAddress || !ensInput.trim()) return;
    setIsLinkingEns(true);
    setEnsError(null);
    setEnsSuccess(null);

    try {
      const res = await p2pApiFetch<{ ensName: string }>('/api/p2p/ens/link', {
        method: 'POST',
        body: JSON.stringify({
          ensName: ensInput.trim(),
          walletAddress,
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
      setEnsSuccess('ENS domain unlinked from Receive QR.');
    } catch (err) {
      setEnsError(err instanceof Error ? err.message : 'Failed to unlink ENS.');
    } finally {
      setIsLinkingEns(false);
    }
  };

  const handleDownloadQr = async () => {
    if (!qrUri) return;
    try {
      const pngDataUrl = await QRCode.toDataURL(qrUri, {
        width: 512,
        margin: 2,
        color: { dark: '#111111', light: '#FFFFFF' },
      });
      const a = document.createElement('a');
      a.href = pngDataUrl;
      a.download = `paidx-receive-${linkedEns || truncateAddress(walletAddress || '')}.png`;
      a.click();
    } catch {
      // Ignore
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8 max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-[#E2E8F0] dark:border-white/10">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <h1 className="text-2xl sm:text-3xl font-semibold font-archivo tracking-tight text-[#111111] dark:text-[#F5F8FF]">
              Receive Money
            </h1>
            <Badge variant="active" dot>EIP-681 QR</Badge>
          </div>
          <p className="text-xs sm:text-sm font-archivo text-[#64748B] dark:text-[#94A3B8]">
            Share your personal Sepolia USDC QR code or verified ENS handle to receive instant transfers
          </p>
        </div>

        <Link href="/dashboard/send">
          <Button variant="primary" size="sm">
            <Send className="w-4 h-4 mr-1.5" />
            Send USDC
          </Button>
        </Link>
      </div>

      {!walletAddress && session ? (
        <Card className="text-center py-12 space-y-4">
          <Wallet className="w-10 h-10 text-[#1749F5] mx-auto" />
          <div className="space-y-1">
            <h2 className="text-lg font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
              No Wallet Linked Yet
            </h2>
            <p className="text-xs sm:text-sm font-archivo text-[#64748B] dark:text-[#94A3B8]">
              Link your MetaMask wallet first to generate your personal Receive QR and verify your ENS name.
            </p>
          </div>
          <Link href="/dashboard/wallet">
            <Button>Go to Wallet Setup</Button>
          </Link>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Left: Receive QR Card */}
          <Card className="flex flex-col items-center text-center space-y-5">
            <div className="space-y-1">
              <div className="flex items-center justify-center gap-2">
                {linkedEns ? (
                  <Badge variant="active" dot>{linkedEns}</Badge>
                ) : (
                  <Badge variant="info">Ethereum Sepolia ({CHAIN_ID})</Badge>
                )}
              </div>
              <p className="font-mono text-xs text-[#64748B] dark:text-[#94A3B8] break-all pt-1">
                {walletAddress || 'Loading wallet...'}
              </p>
            </div>

            {qrUri && <QrCodeDisplay value={qrUri} size={230} />}

            <div className="w-full space-y-2 text-left pt-2">
              <p className="text-[11px] font-archivo text-[#64748B] dark:text-[#94A3B8] text-center">
                {parsedAmount
                  ? `Requests $${requestAmount.trim()} USDC on Ethereum Sepolia`
                  : 'Open-amount EIP-681 QR (sender enters amount)'}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!walletAddress) return;
                    navigator.clipboard?.writeText(linkedEns || walletAddress);
                    setCopiedAddr(true);
                    setTimeout(() => setCopiedAddr(false), 1800);
                  }}
                >
                  {copiedAddr ? <Check className="w-3.5 h-3.5 mr-1 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                  {linkedEns ? 'Copy ENS' : 'Copy Address'}
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!shareSendUrl) return;
                    navigator.clipboard?.writeText(shareSendUrl);
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 1800);
                  }}
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5 mr-1 text-[#10B981]" /> : <Link2 className="w-3.5 h-3.5 mr-1" />}
                  Copy Link
                </Button>

                <Button type="button" variant="outline" size="sm" onClick={handleDownloadQr}>
                  <Download className="w-3.5 h-3.5 mr-1" />
                  Save PNG
                </Button>
              </div>
            </div>

            {walletAddress && (
              <a
                href={getExplorerAddressUrl(walletAddress)}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-archivo text-[#1749F5] dark:text-[#5B8EFF] hover:underline inline-flex items-center gap-1"
              >
                <span>View Wallet on Sepolia Etherscan</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </Card>

          {/* Right: Customize Amount & Verified ENS Link */}
          <div className="space-y-6">
            <Card className="space-y-4">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#1749F5]" />
                <h2 className="text-base font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                  Customize QR Payment Payload
                </h2>
              </div>

              <Input
                label="Specific USDC Amount (optional)"
                placeholder="e.g. 12.50 (leave blank for open amount)"
                inputMode="decimal"
                value={requestAmount}
                onChange={(e) => setRequestAmount(e.target.value)}
                error={
                  requestAmount.trim() && parsedAmount === null
                    ? 'Enter a valid positive USDC amount (up to 6 decimals).'
                    : undefined
                }
              />

              <Input
                label="Payment Note (optional)"
                placeholder="Coffee split, invoice #42..."
                maxLength={140}
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
              />
            </Card>

            <Card className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                  <h2 className="text-base font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                    Link Verified ENS Domain
                  </h2>
                </div>
                {linkedEns && <Badge variant="active">Verified</Badge>}
              </div>

              <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8]">
                Bind an ENS domain (Sepolia, Mainnet, or Base-linked ENSIP-11 record) that resolves to{' '}
                <span className="font-mono">{walletAddress ? truncateAddress(walletAddress) : 'your wallet'}</span>.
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
                    disabled={!ensInput.trim() || !walletAddress}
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
          </div>
        </div>
      )}
    </div>
  );
}
