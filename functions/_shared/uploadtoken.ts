// Short-lived signed upload tokens.
// /api/report issues one after Turnstile passes and the case is saved;
// /api/upload requires it. Turnstile tokens are single-use, so one check on the
// report has to cover all of that report's files. The token also names the case,
// so nobody can attach files to a case they didn't just submit.
//
// Format: <caseId>.<expiresAtMs>.<hex HMAC-SHA256>
// Signed with TURNSTILE_SECRET (the prefix keeps this use separate).

const TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours — allows slow video uploads

const encoder = new TextEncoder();

function getKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]
  );
}

function payload(caseId: string, expiresAt: string): Uint8Array {
  return encoder.encode(`evidence-upload:v1:${caseId}:${expiresAt}`);
}

export async function createUploadToken(secret: string, caseId: number): Promise<string> {
  const expiresAt = String(Date.now() + TOKEN_TTL_MS);
  const key = await getKey(secret, 'sign');
  const sig = await crypto.subtle.sign('HMAC', key, payload(String(caseId), expiresAt));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${caseId}.${expiresAt}.${hex}`;
}

/** Returns the case ID the token was issued for, or null if invalid or expired. */
export async function verifyUploadToken(secret: string, token: string): Promise<number | null> {
  const match = /^([1-9]\d{0,14})\.(\d{13})\.([0-9a-f]{64})$/.exec(token);
  if (!secret || !match) return null;
  const [, caseId, expiresAt, hex] = match;
  if (Number(expiresAt) < Date.now()) return null;

  const sig = new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  const key = await getKey(secret, 'verify');
  const valid = await crypto.subtle.verify('HMAC', key, sig, payload(caseId, expiresAt));
  return valid ? Number(caseId) : null;
}
