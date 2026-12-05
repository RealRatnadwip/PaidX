import { NextResponse } from 'next/server';
import {
  checkRecoveryRateLimit,
  generateReferenceCode,
  generateStatusToken,
  getRecoveryAdminClient,
  hashToken,
} from '@/lib/server/recovery';

const VALID_REQUEST_TYPES = new Set(['forgot_password', 'lost_email', 'forgot_email']);
const VALID_CHANNELS = new Set(['in_app', 'email', 'phone', 'telegram']);

export async function POST(request: Request) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    if (!checkRecoveryRateLimit(`ip:${ip}`)) {
      return NextResponse.json(
        { error: 'Too many recovery requests. Please wait and try again.' },
        { status: 429 }
      );
    }

    const body = await request.json();
    const requestType = String(body.requestType || '').trim();
    const identifierHint = String(body.identifierHint || '').trim();
    const walletAddress = String(body.walletAddress || '').trim() || null;
    const contactChannel = String(body.contactChannel || 'in_app').trim();
    const contactValue = String(body.contactValue || '').trim() || null;
    const userNote = String(body.userNote || '').trim().slice(0, 600) || null;

    if (!VALID_REQUEST_TYPES.has(requestType)) {
      return NextResponse.json({ error: 'Invalid recovery request type.' }, { status: 400 });
    }
    if (!identifierHint || identifierHint.length < 3) {
      return NextResponse.json(
        { error: 'Please provide an email, phone, or wallet hint.' },
        { status: 400 }
      );
    }
    if (!VALID_CHANNELS.has(contactChannel)) {
      return NextResponse.json({ error: 'Invalid contact channel.' }, { status: 400 });
    }
    if (contactChannel !== 'in_app' && !contactValue) {
      return NextResponse.json(
        { error: 'Please enter your contact details for the selected channel.' },
        { status: 400 }
      );
    }

    const supabase = getRecoveryAdminClient();

    // Best-effort match in profiles (never exposed in public response)
    let matchedUserId: string | null = null;
    const { data: matchedProfile } = await supabase
      .from('profiles')
      .select('id')
      .or(`email.ilike.${identifierHint},phone.eq.${identifierHint}`)
      .limit(1)
      .maybeSingle();

    if (matchedProfile?.id) {
      matchedUserId = matchedProfile.id;
    }

    const referenceCode = generateReferenceCode();
    const statusToken = generateStatusToken();
    const statusTokenHash = hashToken(statusToken);

    const { error: insertError } = await supabase
      .from('account_recovery_requests')
      .insert({
        reference_code: referenceCode,
        status_token_hash: statusTokenHash,
        request_type: requestType,
        identifier_hint: identifierHint,
        wallet_address: walletAddress,
        contact_channel: contactChannel,
        contact_value: contactValue,
        user_note: userNote,
        matched_user_id: matchedUserId,
        status: 'pending',
      });

    if (insertError) {
      console.error('[Recovery Request Insert Error]:', insertError);
      return NextResponse.json(
        { error: 'Could not submit recovery request.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        referenceCode,
        statusToken,
        message:
          'Your recovery request has been queued for Super Admin / Supervisor review.',
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[Recovery POST Error]:', err);
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const referenceCode = (searchParams.get('referenceCode') || '').trim().toUpperCase();
    const statusToken = (searchParams.get('statusToken') || '').trim();

    if (!referenceCode || !statusToken) {
      return NextResponse.json(
        { error: 'Reference code and status token are required.' },
        { status: 400 }
      );
    }

    const supabase = getRecoveryAdminClient();
    const { data: ticket, error } = await supabase
      .from('account_recovery_requests')
      .select(
        'reference_code, status_token_hash, request_type, status, resolution_action, resolution_message, created_at, updated_at'
      )
      .eq('reference_code', referenceCode)
      .maybeSingle();

    if (error || !ticket || ticket.status_token_hash !== hashToken(statusToken)) {
      return NextResponse.json(
        { error: 'Recovery ticket not found or invalid status token.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      referenceCode: ticket.reference_code,
      requestType: ticket.request_type,
      status: ticket.status,
      resolutionAction: ticket.resolution_action,
      resolutionMessage: ticket.resolution_message,
      createdAt: ticket.created_at,
      updatedAt: ticket.updated_at,
    });
  } catch (err) {
    console.error('[Recovery GET Error]:', err);
    return NextResponse.json({ error: 'Failed to check ticket status.' }, { status: 500 });
  }
}
