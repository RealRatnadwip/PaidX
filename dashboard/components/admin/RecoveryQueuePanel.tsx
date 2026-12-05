'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import {
  RefreshCw,
  ShieldCheck,
  Link2,
  Mail,
  Eye,
  XCircle,
  UserPlus,
  Copy,
} from 'lucide-react';

interface RecoveryTicket {
  id: string;
  reference_code: string;
  request_type: string;
  identifier_hint: string;
  wallet_address: string | null;
  contact_channel: string;
  contact_value: string | null;
  user_note: string | null;
  matched_user_id: string | null;
  status: string;
  resolution_action: string | null;
  resolution_message: string | null;
  created_at: string;
  matchedProfile: {
    id: string;
    displayName: string | null;
    maskedEmail: string;
    maskedPhone: string;
    role: string;
  } | null;
}

interface SupervisorRecord {
  id: string;
  email: string;
  added_by_email: string;
  is_active: boolean;
}

export function RecoveryQueuePanel() {
  const supabase = createBrowserSupabaseClient();
  const [tickets, setTickets] = useState<RecoveryTicket[]>([]);
  const [operatorRole, setOperatorRole] = useState<'super_admin' | 'supervisor' | null>(null);
  const [supervisors, setSupervisors] = useState<SupervisorRecord[]>([]);
  const [newSupervisorEmail, setNewSupervisorEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [emailInputs, setEmailInputs] = useState<Record<string, string>>({});

  const getToken = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token || '';
  }, [supabase]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setFeedback(null);
    try {
      const token = await getToken();
      const res = await fetch('/api/admin/recovery-requests', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || 'Not authorized as Super Admin or Supervisor.');
        return;
      }
      setTickets(data.tickets || []);
      setOperatorRole(data.operatorRole || null);

      if (data.operatorRole === 'super_admin') {
        const supRes = await fetch('/api/admin/recovery-requests/supervisors', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (supRes.ok) {
          const supData = await supRes.json();
          setSupervisors(supData.supervisors || []);
        }
      }
    } catch {
      setFeedback('Failed to load recovery queue.');
    } finally {
      setIsLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const resolveTicket = async (
    ticketId: string,
    action: 'generate_recovery_link' | 'update_email' | 'send_masked_hint' | 'reject'
  ) => {
    setFeedback(null);
    setGeneratedLink(null);
    const token = await getToken();
    const res = await fetch(`/api/admin/recovery-requests/${ticketId}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action,
        newEmail: emailInputs[ticketId] || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error || 'Failed to resolve ticket.');
      return;
    }
    setFeedback(data.resolutionMessage || 'Ticket updated.');
    if (data.generatedLink) setGeneratedLink(data.generatedLink);
    await loadData();
  };

  const handleAddSupervisor = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getToken();
    const res = await fetch('/api/admin/recovery-requests/supervisors', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email: newSupervisorEmail, isActive: true }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(data.error || 'Failed to add supervisor.');
      return;
    }
    setNewSupervisorEmail('');
    setFeedback(`Added supervisor: ${data.email}`);
    await loadData();
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#1749F5]" />
          <h2 className="text-lg font-archivo font-bold">Account Recovery Queue</h2>
          {operatorRole && (
            <Badge variant="info" className="font-mono text-[10px] uppercase">
              {operatorRole}
            </Badge>
          )}
        </div>
        <Button size="sm" variant="outline" onClick={loadData} isLoading={isLoading}>
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
        </Button>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl border border-[#1749F5]/30 bg-[#1749F5]/10 text-xs">
          {feedback}
        </div>
      )}

      {generatedLink && (
        <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs space-y-1.5">
          <div className="font-semibold text-emerald-700 dark:text-emerald-300">
            One-Time Recovery Link (share only with verified owner):
          </div>
          <div className="font-mono break-all text-[11px]">{generatedLink}</div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigator.clipboard.writeText(generatedLink)}
          >
            <Copy className="w-3 h-3 mr-1" /> Copy Link
          </Button>
        </div>
      )}

      {operatorRole === 'super_admin' && (
        <Card className="p-4 space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-[#1749F5]" />
            <span>Manage Approved Supervisors (Super Admin Only)</span>
          </div>
          <form onSubmit={handleAddSupervisor} className="flex gap-2">
            <Input
              placeholder="supervisor@paidx.cc"
              type="email"
              value={newSupervisorEmail}
              onChange={(e) => setNewSupervisorEmail(e.target.value)}
            />
            <Button type="submit" variant="primary" size="sm">
              Add Supervisor
            </Button>
          </form>
          {supervisors.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {supervisors.map((s) => (
                <Badge key={s.id} variant={s.is_active ? 'active' : 'default'}>
                  {s.email}
                </Badge>
              ))}
            </div>
          )}
        </Card>
      )}

      <div className="space-y-3">
        {tickets.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[#64748B]">
            No account recovery tickets found.
          </Card>
        ) : (
          tickets.map((t) => (
            <Card key={t.id} className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-sm">{t.reference_code}</span>
                  <Badge variant="info">{t.request_type}</Badge>
                  <Badge variant={t.status === 'rejected' ? 'revoked' : 'active'}>
                    {t.status}
                  </Badge>
                </div>
                <span className="text-[11px] text-[#64748B]">
                  {new Date(t.created_at).toLocaleString()}
                </span>
              </div>

              <div className="grid sm:grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[#64748B]">Hint:</span> {t.identifier_hint}
                </div>
                <div>
                  <span className="text-[#64748B]">Wallet:</span> {t.wallet_address || '—'}
                </div>
                <div>
                  <span className="text-[#64748B]">Contact:</span> {t.contact_channel}{' '}
                  {t.contact_value ? `(${t.contact_value})` : ''}
                </div>
                <div>
                  <span className="text-[#64748B]">Matched Profile:</span>{' '}
                  {t.matchedProfile
                    ? `${t.matchedProfile.maskedEmail} / ${t.matchedProfile.maskedPhone}`
                    : 'No auto-match'}
                </div>
              </div>

              {t.user_note && (
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] bg-black/5 dark:bg-white/5 p-2.5 rounded-lg">
                  {t.user_note}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => resolveTicket(t.id, 'generate_recovery_link')}
                >
                  <Link2 className="w-3.5 h-3.5 mr-1" /> Generate Recovery Link
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resolveTicket(t.id, 'send_masked_hint')}
                >
                  <Eye className="w-3.5 h-3.5 mr-1" /> Send Masked Hint
                </Button>
                <div className="flex items-center gap-1.5">
                  <input
                    type="email"
                    placeholder="new-email@domain.com"
                    value={emailInputs[t.id] || ''}
                    onChange={(e) =>
                      setEmailInputs((prev) => ({ ...prev, [t.id]: e.target.value }))
                    }
                    className="rounded-lg border border-[#E2E8F0] dark:border-white/10 bg-transparent px-2 py-1 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => resolveTicket(t.id, 'update_email')}
                  >
                    <Mail className="w-3.5 h-3.5 mr-1" /> Update Email
                  </Button>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resolveTicket(t.id, 'reject')}
                >
                  <XCircle className="w-3.5 h-3.5 mr-1" /> Reject
                </Button>
              </div>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
