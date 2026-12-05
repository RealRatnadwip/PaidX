'use client';

import { createBrowserSupabaseClient } from '@/lib/supabase/client';

export class P2pApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly data?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'P2pApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function getAuthBearerToken(): Promise<string | null> {
  const supabase = createBrowserSupabaseClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

export async function p2pApiFetch<T = unknown>(
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await getAuthBearerToken();
  if (!token) {
    throw new P2pApiError('Please sign in to your PaidX account first.', 401, 'UNAUTHORIZED');
  }

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });

  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new P2pApiError(
      typeof payload.error === 'string' ? payload.error : `Request failed (${res.status})`,
      res.status,
      typeof payload.code === 'string' ? payload.code : undefined,
      payload
    );
  }

  return payload as T;
}
