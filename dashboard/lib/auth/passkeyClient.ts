'use client';

export interface BrowserPasskeyAssertion {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

function base64urlToUint8Array(b64url: string): Uint8Array {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function arrayBufferToBase64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Registers a hardware/platform Passkey with WebAuthn and verifies registration on the server.
 */
export async function registerPasskeyWithServer(accessToken: string): Promise<{ credentialId: string }> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('WebAuthn Passkeys are not supported by this browser.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const chalRes = await fetch('/api/auth/passkey/challenge', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'register' }),
  });
  const chalData = await chalRes.json();
  if (!chalRes.ok || !chalData?.options?.challenge) {
    throw new Error(chalData?.error || 'Failed to obtain WebAuthn registration challenge.');
  }

  const opts = chalData.options;
  const cred = (await navigator.credentials.create({
    publicKey: {
      ...opts,
      challenge: base64urlToUint8Array(opts.challenge) as BufferSource,
      user: {
        ...opts.user,
        id: base64urlToUint8Array(opts.user.id) as BufferSource,
      },
    },
  })) as PublicKeyCredential | null;

  if (!cred) {
    throw new Error('Passkey registration was cancelled.');
  }

  const response = cred.response as AuthenticatorAttestationResponse;
  const spkiBuf = typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
  const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];

  const verifyRes = await fetch('/api/auth/passkey/verify', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'register',
      credentialId: cred.id,
      clientDataJSON: arrayBufferToBase64url(response.clientDataJSON),
      attestationObject: arrayBufferToBase64url(response.attestationObject),
      ...(spkiBuf ? { publicKeySpkiB64: arrayBufferToBase64url(spkiBuf) } : {}),
      transports,
    }),
  });

  const verifyData = await verifyRes.json();
  if (!verifyRes.ok || !verifyData.success) {
    throw new Error(verifyData?.error || 'Server rejected passkey registration.');
  }

  return { credentialId: cred.id };
}

/**
 * Prompts the user's hardware/platform Passkey for a signed WebAuthn assertion
 * bound to a server-issued single-use challenge.
 */
export async function obtainPasskeyAssertion(accessToken: string): Promise<BrowserPasskeyAssertion> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('WebAuthn Passkeys are not supported by this browser.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const chalRes = await fetch('/api/auth/passkey/challenge', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'authenticate' }),
  });
  const chalData = await chalRes.json();
  if (!chalRes.ok || !chalData?.options?.challenge) {
    throw new Error(chalData?.error || 'Failed to obtain WebAuthn authentication challenge.');
  }

  const opts = chalData.options;
  const assertion = (await navigator.credentials.get({
    publicKey: {
      ...opts,
      challenge: base64urlToUint8Array(opts.challenge) as BufferSource,
      allowCredentials: Array.isArray(opts.allowCredentials)
        ? opts.allowCredentials.map((c: any) => ({
            ...c,
            id: base64urlToUint8Array(c.id) as BufferSource,
          }))
        : undefined,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Passkey authentication was cancelled.');
  }

  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    credentialId: assertion.id,
    clientDataJSON: arrayBufferToBase64url(response.clientDataJSON),
    authenticatorData: arrayBufferToBase64url(response.authenticatorData),
    signature: arrayBufferToBase64url(response.signature),
  };
}
