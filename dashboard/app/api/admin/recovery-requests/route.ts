import { NextResponse } from 'next/server';
import {
  getRecoveryAdminClient,
  maskEmail,
  maskPhone,
  verifyRecoveryOperator,
} from '@/lib/server/recovery';

export async function GET(request: Request) {
  const operator = await verifyRecoveryOperator(request);
  if (!operator) {
    return NextResponse.json(
      { error: 'Forbidden: Super Admin or Supervisor access required.' },
      { status: 403 }
    );
  }

  const supabase = getRecoveryAdminClient();
  const { data: tickets, error } = await supabase
    .from('account_recovery_requests')
    .select(
      'id, reference_code, request_type, identifier_hint, wallet_address, contact_channel, contact_value, user_note, matched_user_id, status, assigned_to_email, resolution_action, resolution_message, created_at, updated_at'
    )
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('[Admin Recovery List Error]:', error);
    return NextResponse.json({ error: 'Failed to load recovery requests.' }, { status: 500 });
  }

  interface TicketRow {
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
    assigned_to_email: string | null;
    resolution_action: string | null;
    resolution_message: string | null;
    created_at: string;
    updated_at: string;
  }

  const typedTickets = (tickets || []) as TicketRow[];
  const matchedIds = typedTickets
    .map((t) => t.matched_user_id)
    .filter((id): id is string => Boolean(id));

  const profileMap = new Map<string, { id: string; email: string | null; phone: string | null; display_name: string | null; role: string }>();
  if (matchedIds.length > 0) {
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, email, phone, display_name, role')
      .in('id', matchedIds);

    for (const p of (profiles || []) as Array<{ id: string; email: string | null; phone: string | null; display_name: string | null; role: string }>) {
      profileMap.set(p.id, p);
    }
  }

  const enriched = typedTickets.map((ticket) => {
    const profile = ticket.matched_user_id ? profileMap.get(ticket.matched_user_id) : null;
    return {
      ...ticket,
      matchedProfile: profile
        ? {
            id: profile.id,
            displayName: profile.display_name,
            maskedEmail: maskEmail(profile.email),
            maskedPhone: maskPhone(profile.phone),
            role: profile.role,
          }
        : null,
    };
  });

  return NextResponse.json({
    operatorRole: operator.role,
    operatorEmail: operator.email,
    tickets: enriched,
  });
}
