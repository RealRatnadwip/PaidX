'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PaidXLogo } from '@/components/ui/PaidXLogo';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { AlertCircle, CheckCircle2, Loader2, Lock } from 'lucide-react';

type ResetViewState = 'verifying' | 'ready' | 'invalid' | 'success';

export default function ResetPasswordPage() {
  const router = useRouter();
  const supabase = createBrowserSupabaseClient();

  const [viewState, setViewState] = useState<ResetViewState>('verifying');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verificationStartedRef = useRef(false);

  useEffect(() => {
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_IN' && session)) {
        setError(null);
        setViewState((prev) => (prev === 'success' ? prev : 'ready'));
      }
    });

    if (!verificationStartedRef.current) {
      verificationStartedRef.current = true;

      const verifyRecoverySession = async () => {
        try {
          // Check existing session BEFORE redeeming single-use tokens
          const { data: existingData, error: sessionErr } = await supabase.auth.getSession();
          if (sessionErr) {
            console.warn('[Reset Password] getSession warning:', sessionErr.message);
          }
          if (existingData?.session) {
            if (typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
              window.history.replaceState(null, '', window.location.pathname);
            }
            setViewState('ready');
            return;
          }

          if (typeof window === 'undefined') {
            setError('Recovery session could not be verified.');
            setViewState('invalid');
            return;
          }

          const searchParams = new URLSearchParams(window.location.search);
          const hashRaw = window.location.hash.startsWith('#')
            ? window.location.hash.slice(1)
            : window.location.hash;
          const hashParams = new URLSearchParams(hashRaw);

          const errorDesc =
            hashParams.get('error_description') ||
            searchParams.get('error_description') ||
            hashParams.get('error') ||
            searchParams.get('error');

          if (errorDesc) {
            window.history.replaceState(null, '', window.location.pathname);
            setError(errorDesc);
            setViewState('invalid');
            return;
          }

          const code = searchParams.get('code');
          const tokenHash = searchParams.get('token_hash');
          const type = searchParams.get('type');

          if (code) {
            const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
            window.history.replaceState(null, '', window.location.pathname);
            if (exchangeErr || !data?.session) {
              setError(
                exchangeErr?.message ||
                  'This password reset link is invalid or has already been used.'
              );
              setViewState('invalid');
              return;
            }
            setViewState('ready');
            return;
          }

          if (tokenHash && type === 'recovery') {
            const { data, error: verifyErr } = await supabase.auth.verifyOtp({
              type: 'recovery',
              token_hash: tokenHash,
            });
            window.history.replaceState(null, '', window.location.pathname);
            if (verifyErr || !data?.session) {
              setError(
                verifyErr?.message || 'This password reset link is invalid or has expired.'
              );
              setViewState('invalid');
              return;
            }
            setViewState('ready');
            return;
          }

          if (hashParams.get('access_token')) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            const { data: retryData } = await supabase.auth.getSession();
            window.history.replaceState(null, '', window.location.pathname);
            if (retryData?.session) {
              setViewState('ready');
              return;
            }
          }

          setError('No active password recovery session found. Please request a new reset link.');
          setViewState('invalid');
        } catch (err: unknown) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not verify your password recovery link.'
          );
          setViewState('invalid');
        }
      };

      void verifyRecoverySession();
    }

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, [supabase]);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (viewState !== 'ready') return;
    setError(null);

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsLoading(true);
    try {
      const { error: updateErr } = await supabase.auth.updateUser({ password });
      if (updateErr) throw updateErr;
      setViewState('success');
      setTimeout(() => router.push('/auth'), 1800);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not update password. Your recovery link may have expired.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#050B1B] flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center space-y-2">
          <PaidXLogo size={40} />
          <h1 className="text-xl font-archivo font-bold text-[#090B12] dark:text-white">
            Set New Password
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#94A3B8]">
            Enter a new password for your PaidX account
          </p>
        </div>

        <div className="bg-white dark:bg-[#0D1326] border border-[#E2E8F0] dark:border-white/10 rounded-2xl p-6 shadow-xl space-y-4">
          {viewState === 'verifying' && (
            <div className="py-6 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="w-7 h-7 animate-spin text-[#1749F5]" />
              <p className="text-xs text-[#667085] dark:text-[#94A3B8]">
                Verifying your password recovery link...
              </p>
            </div>
          )}

          {viewState === 'invalid' && (
            <div className="space-y-4">
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {error || 'This password reset link is invalid or has expired. Please request a new one.'}
                </span>
              </div>
              <Link href="/auth" className="block w-full">
                <Button type="button" variant="primary" className="w-full">
                  Return to Sign In
                </Button>
              </Link>
            </div>
          )}

          {viewState === 'ready' && (
            <>
              {error && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleReset} className="space-y-4">
                <Input
                  label="New Password"
                  type="password"
                  required
                  disabled={isLoading}
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Input
                  label="Confirm New Password"
                  type="password"
                  required
                  disabled={isLoading}
                  placeholder="••••••••••••"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
                  <Lock className="w-4 h-4 mr-1.5" />
                  Update Password
                </Button>
              </form>
            </>
          )}

          {viewState === 'success' && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Password updated! Redirecting you to Sign In...</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
