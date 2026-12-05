import { NextResponse } from 'next/server';
import { getRecoveryAdminClient, verifyRecoveryOperator } from '@/lib/server/recovery';

export async function GET(request: Request) {
  const operator = await verifyRecoveryOperator(request);
  if (!operator || operator.role !== 'super_admin') {
    return NextResponse.json(
      { error: 'Forbidden: Super Admin access required.' },
      { status: 403 }
    );
  }

  const supabase = getRecoveryAdminClient();
  const { data, error } = await supabase
    .from('recovery_supervisors')
    .select('id, email, added_by_email, is_active, created_at')
    .order('created_at', { ascending: false });

  if (error) {
    return NextResponse.json({ error: 'Failed to load supervisors.' }, { status: 500 });
  }

  return NextResponse.json({ supervisors: data || [] });
}

export async function POST(request: Request) {
  const operator = await verifyRecoveryOperator(request);
  if (!operator || operator.role !== 'super_admin') {
    return NextResponse.json(
      { error: 'Forbidden: Only Super Admin can manage supervisors.' },
      { status: 403 }
    );
  }

  const body = await request.json();
  const email = String(body.email || '').trim().toLowerCase();
  const isActive = body.isActive !== false;

  if (!email || !email.includes('@')) {
    return NextResponse.json({ error: 'Valid supervisor email required.' }, { status: 400 });
  }

  const supabase = getRecoveryAdminClient();
  const { data: profile } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();

  const { error } = await supabase.from('recovery_supervisors').upsert(
    {
      email,
      user_id: profile?.id || null,
      added_by_email: operator.email,
      is_active: isActive,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'email' }
  );

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, email, isActive });
}
