'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { APP_URL } from '@/lib/base';
import {
  X,
  Mail,
  ShieldAlert,
  SearchCheck,
  CheckCircle2,
  AlertCircle,
  Copy,
} from 'lucide-react';

interface AccountRecoveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultEmail?: string;
}

type RecoveryTab = 'email' | 'supervisor' | 'status';

export function AccountRecoveryModal({
  isOpen,
  onClose,
  defaultEmail = '',
}: AccountRecoveryModalProps) {
  const supabase = createBrowserSupabaseClient();
  const [tab, setTab] = useState<RecoveryTab>('email');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Tab 1: Self-service email reset
  const [resetEmail, setResetEmail] = useState(defaultEmail);

  // Tab 2: Ask Super Admin / Supervisor
  const [requestType, setRequestType] = useState<'forgot_password' | 'lost_email' | 'forgot_email'>('forgot_password');
  const [identifierHint, setIdentifierHint] = useState(defaultEmail);
  const [walletAddress, setWalletAddress] = useState('');
  const [contactChannel, setContactChannel] = useState<'in_app' | 'email' | 'phone' | 'telegram'>('in_app');
  const [contactValue, setContactValue] = useState('');
  const [userNote, setUserNote] = useState('');
  const [createdTicket, setCreatedTicket] = useState<{
    referenceCode: string;
    statusToken: string;
  } | null>(null);

  // Tab 3: Status check
  const [checkRef, setCheckRef] = useState('');
  const [checkToken, setCheckToken] = useState('');
  const [ticketStatus, setTicketStatus] = useState<{
    referenceCode: string;
    status: string;
    resolutionAction?: string | null;
    resolutionMessage?: string | null;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (defaultEmail) {
      setResetEmail(defaultEmail);
      setIdentifierHint(defaultEmail);
    }
    try {
      const saved = localStorage.getItem('paidx_last_recovery_ticket');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.referenceCode) setCheckRef(parsed.referenceCode);
        if (parsed.statusToken) setCheckToken(parsed.statusToken);
      }
    } catch {
      // Ignore invalid local storage
    }
  }, [isOpen, defaultEmail]);

  if (!isOpen) return null;

  const handleSelfReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!resetEmail.trim()) {
      setError('Please enter your registered email address.');
      return;
    }

    setIsLoading(true);
    try {
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(
        resetEmail.trim(),
        { redirectTo: `${APP_URL}/auth/reset-password` }
      );
      if (resetErr) throw resetErr;
      setSuccess(
        'If an account exists for that email, a password reset link has been sent. If you lost your email or hit rate limits, use the "Ask Admin / Supervisor" tab.'
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send reset email.';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSupervisorRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setCreatedTicket(null);

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/recovery-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestType,
          identifierHint,
          walletAddress: walletAddress || undefined,
          contactChannel,
          contactValue: contactChannel === 'in_app' ? undefined : contactValue,
          userNote,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not submit request.');

      setCreatedTicket({
        referenceCode: data.referenceCode,
        statusToken: data.statusToken,
      });
      setCheckRef(data.referenceCode);
      setCheckToken(data.statusToken);
      localStorage.setItem(
        'paidx_last_recovery_ticket',
        JSON.stringify({
          referenceCode: data.referenceCode,
          statusToken: data.statusToken,
        })
      );
      setSuccess(data.message);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit recovery request.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCheckStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setTicketStatus(null);
    setIsLoading(true);
    try {
      const params = new URLSearchParams({
        referenceCode: checkRef.trim().toUpperCase(),
        statusToken: checkToken.trim(),
      });
      const res = await fetch(`/api/auth/recovery-request?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ticket not found.');
      setTicketStatus(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not check status.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] dark:border-white/10 bg-white dark:bg-[#0D1326] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-archivo font-bold text-[#090B12] dark:text-white">
              Account Recovery & Support
            </h2>
            <p className="text-xs text-[#667085] dark:text-[#94A3B8]">
              Reset via email or connect with a PaidX Super Admin / Supervisor
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#667085] hover:text-[#090B12] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-3 gap-1.5 bg-[#F1F5F9] dark:bg-[#111936] p-1 rounded-xl border border-[#E2E8F0] dark:border-white/5 text-xs font-archivo">
          <button
            type="button"
            onClick={() => {
              setTab('email');
              setError(null);
              setSuccess(null);
            }}
            className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
              tab === 'email'
                ? 'bg-white dark:bg-[#1749F5] text-[#090B12] dark:text-white font-semibold shadow-xs'
                : 'text-[#667085] dark:text-[#94A3B8]'
            }`}
          >
            <Mail className="w-3.5 h-3.5 shrink-0" />
            <span>Email Reset</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('supervisor');
              setError(null);
              setSuccess(null);
            }}
            className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
              tab === 'supervisor'
                ? 'bg-white dark:bg-[#1749F5] text-[#090B12] dark:text-white font-semibold shadow-xs'
                : 'text-[#667085] dark:text-[#94A3B8]'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>Ask Admin</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('status');
              setError(null);
              setSuccess(null);
            }}
            className={`py-2 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all ${
              tab === 'status'
                ? 'bg-white dark:bg-[#1749F5] text-[#090B12] dark:text-white font-semibold shadow-xs'
                : 'text-[#667085] dark:text-[#94A3B8]'
            }`}
          >
            <SearchCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Check Status</span>
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{success}</span>
          </div>
        )}

        {tab === 'email' && (
          <form onSubmit={handleSelfReset} className="space-y-4">
            <Input
              label="Registered Email Address"
              type="email"
              required
              placeholder="you@domain.com"
              value={resetEmail}
              onChange={(e) => setResetEmail(e.target.value)}
            />
            <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
              Send Password Reset Link
            </Button>
          </form>
        )}

        {tab === 'supervisor' && (
          <form onSubmit={handleSupervisorRequest} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1">
                What do you need help with?
              </label>
              <select
                value={requestType}
                onChange={(e) =>
                  setRequestType(
                    e.target.value as 'forgot_password' | 'lost_email' | 'forgot_email'
                  )
                }
                className="w-full rounded-xl border border-[#E2E8F0] dark:border-white/10 bg-white dark:bg-[#090E1E] px-3 py-2 text-xs text-[#090B12] dark:text-white"
              >
                <option value="forgot_password">
                  Forgot password (reset email not working / rate-limited)
                </option>
                <option value="lost_email">
                  Lost access to my email (need email updated)
                </option>
                <option value="forgot_email">
                  Forgot which email or phone I used
                </option>
              </select>
            </div>

            <Input
              label="Account Hint (known email, phone, or display name)"
              required
              placeholder="e.g. john@example.com or +14155552671"
              value={identifierHint}
              onChange={(e) => setIdentifierHint(e.target.value)}
            />

            <Input
              label="Connected Wallet or Hedera ID (optional, speeds up verification)"
              placeholder="0x... or 0.0.12345"
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
            />

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1">
                  Reply Channel
                </label>
                <select
                  value={contactChannel}
                  onChange={(e) =>
                    setContactChannel(
                      e.target.value as 'in_app' | 'email' | 'phone' | 'telegram'
                    )
                  }
                  className="w-full rounded-xl border border-[#E2E8F0] dark:border-white/10 bg-white dark:bg-[#090E1E] px-3 py-2 text-xs text-[#090B12] dark:text-white"
                >
                  <option value="in_app">Check back here (Reference Code)</option>
                  <option value="email">Alternate Email</option>
                  <option value="phone">Phone / WhatsApp</option>
                  <option value="telegram">Telegram Handle</option>
                </select>
              </div>
              {contactChannel !== 'in_app' && (
                <Input
                  label="Contact Value"
                  required
                  placeholder="@handle or email/phone"
                  value={contactValue}
                  onChange={(e) => setContactValue(e.target.value)}
                />
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1">
                Verification Details / Note
              </label>
              <textarea
                rows={2}
                placeholder="Describe when you created the account or recent activity..."
                value={userNote}
                onChange={(e) => setUserNote(e.target.value)}
                className="w-full rounded-xl border border-[#E2E8F0] dark:border-white/10 bg-white dark:bg-[#090E1E] px-3 py-2 text-xs text-[#090B12] dark:text-white"
              />
            </div>

            <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
              Submit Request to Super Admin / Supervisor
            </Button>

            {createdTicket && (
              <div className="p-3 rounded-xl bg-[#1749F5]/10 border border-[#1749F5]/30 text-xs space-y-1.5">
                <div className="font-semibold text-[#1749F5] dark:text-[#7C9BFF]">
                  Save your Reference Code & Status Token:
                </div>
                <div className="font-mono flex items-center justify-between gap-2">
                  <span>Ref: {createdTicket.referenceCode}</span>
                  <button
                    type="button"
                    onClick={() =>
                      navigator.clipboard.writeText(
                        `Ref: ${createdTicket.referenceCode}\nToken: ${createdTicket.statusToken}`
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] underline"
                  >
                    <Copy className="w-3 h-3" /> Copy
                  </button>
                </div>
                <div className="font-mono text-[11px] break-all opacity-80">
                  Token: {createdTicket.statusToken}
                </div>
              </div>
            )}
          </form>
        )}

        {tab === 'status' && (
          <form onSubmit={handleCheckStatus} className="space-y-3">
            <Input
              label="Reference Code"
              required
              placeholder="PX-REC-XXXX"
              value={checkRef}
              onChange={(e) => setCheckRef(e.target.value)}
            />
            <Input
              label="Status Token"
              required
              placeholder="Paste your secret status token"
              value={checkToken}
              onChange={(e) => setCheckToken(e.target.value)}
            />
            <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
              Check Ticket Status
            </Button>

            {ticketStatus && (
              <div className="p-3.5 rounded-xl border border-[#E2E8F0] dark:border-white/10 bg-[#F8FAFC] dark:bg-[#090E1E] text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold">{ticketStatus.referenceCode}</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#1749F5]/15 text-[#1749F5] dark:text-[#7C9BFF] uppercase font-mono text-[10px]">
                    {ticketStatus.status}
                  </span>
                </div>
                {ticketStatus.resolutionMessage && (
                  <p className="text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                    {ticketStatus.resolutionMessage}
                  </p>
                )}
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
