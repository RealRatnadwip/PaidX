import { NextResponse } from 'next/server';
import {
  getRecoveryAdminClient,
  maskEmail,
  maskPhone,
  verifyRecoveryOperator,
} from '@/lib/server/recovery';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const operator = await verifyRecoveryOperator(request);
  if (!operator) {
    return NextResponse.json(
      { error: 'Forbidden: Super Admin or Supervisor access required.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  const body = await request.json();
  const action = String(body.action || '').trim();
  const newEmail = String(body.newEmail || '').trim();
  const note = String(body.note || '').trim();
  const targetUserIdOverride = String(body.targetUserId || '').trim() || null;

  const supabase = getRecoveryAdminClient();
  const { data: ticket, error: fetchError } = await supabase
    .from('account_recovery_requests')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (fetchError || !ticket) {
    return NextResponse.json({ error: 'Recovery ticket not found.' }, { status: 404 });
  }

  const targetUserId: string | null = targetUserIdOverride || ticket.matched_user_id;
  let generatedLink: string | null = null;
  let resolutionMessage = note || 'Processed by PaidX Support.';
  let nextStatus: 'approved' | 'rejected' | 'completed' = 'approved';

  if (action === 'generate_recovery_link') {
    if (!targetUserId) {
      return NextResponse.json(
        { error: 'No matched user profile. Provide targetUserId or update email first.' },
        { status: 400 }
      );
    }

    const { data: userRes, error: userErr } = await supabase.auth.admin.getUserById(targetUserId);
    const targetEmail = userRes?.user?.email;
    if (userErr || !targetEmail) {
      return NextResponse.json(
        { error: 'Target user does not have an email address in Supabase Auth.' },
        { status: 400 }
      );
    }

    const appUrl = (process.env.RECOVERY_APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://console.paidx.cc').replace(/\/+$/, '');
    const { data: linkData, error: linkError } = await supabase.auth.admin.generateLink({
      type: 'recovery',
      email: targetEmail,
      options: {
        redirectTo: `${appUrl}/auth/reset-password`,
      },
    });

    if (linkError || !linkData?.properties?.action_link) {
      return NextResponse.json(
        { error: linkError?.message || 'Failed to generate recovery link.' },
        { status: 500 }
      );
    }

    generatedLink = linkData.properties.action_link;
    resolutionMessage =
      note ||
      `A one-time password recovery link was generated for ${maskEmail(targetEmail)} and sent via your verified contact channel (${ticket.contact_channel}).`;
  } else if (action === 'update_email') {
    if (!targetUserId || !newEmail || !newEmail.includes('@')) {
      return NextResponse.json(
        { error: 'Valid targetUserId and newEmail are required.' },
        { status: 400 }
      );
    }

    const { error: updateErr } = await supabase.auth.admin.updateUserById(targetUserId, {
      email: newEmail,
      email_confirm: true,
    });
    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 });
    }

    await supabase
      .from('profiles')
      .update({ email: newEmail })
      .eq('id', targetUserId);

    resolutionMessage =
      note ||
      `Your account email has been updated to ${maskEmail(newEmail)}. You can now use Reset via Email on /auth.`;
  } else if (action === 'send_masked_hint') {
    if (!targetUserId) {
      return NextResponse.json(
        { error: 'No matched user profile found to generate a hint.' },
        { status: 400 }
      );
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('email, phone')
      .eq('id', targetUserId)
      .maybeSingle();

    const hints = [
      profile?.email ? `Email: ${maskEmail(profile.email)}` : null,
      profile?.phone ? `Phone: ${maskPhone(profile.phone)}` : null,
    ].filter(Boolean);

    resolutionMessage =
      note ||
      (hints.length > 0
        ? `Account hint: ${hints.join(' | ')}`
        : 'Account verified, please contact support.');
    nextStatus = 'completed';
  } else if (action === 'reject') {
    nextStatus = 'rejected';
    resolutionMessage =
      note || 'Ownership could not be verified with the details provided.';
  } else {
    return NextResponse.json({ error: 'Unsupported resolution action.' }, { status: 400 });
  }

  await supabase
    .from('account_recovery_requests')
    .update({
      status: nextStatus,
      assigned_to_email: operator.email,
      matched_user_id: targetUserId,
      resolution_action: action,
      resolution_message: resolutionMessage,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);

  await supabase.from('account_recovery_audit_log').insert({
    request_id: id,
    actor_email: operator.email,
    actor_role: operator.role,
    action,
    details: {
      targetUserId,
      contactChannel: ticket.contact_channel,
      nextStatus,
    },
  });

  return NextResponse.json({
    ok: true,
    status: nextStatus,
    resolutionMessage,
    generatedLink,
  });
}
