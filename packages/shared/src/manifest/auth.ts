export const KLING_JWT_SCHEME = 'KlingJWT';

export const isSigningKey = (key: string) => /^[^:\s]+:[^:\s]+$/.test(key);

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** Kling's legacy access-key/secret-key protocol uses a short-lived HS256 JWT. */
export async function manifestAuthorization(scheme: string, key: string): Promise<string> {
  if (scheme !== KLING_JWT_SCHEME) return `${scheme} ${key}`;
  const [accessKey, secretKey] = key.split(':');
  const encoder = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const claims = base64url(
    encoder.encode(JSON.stringify({ iss: accessKey, exp: now + 1800, nbf: now - 5 })),
  );
  const payload = `${header}.${claims}`;
  const signingKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secretKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', signingKey, encoder.encode(payload));
  return `Bearer ${payload}.${base64url(new Uint8Array(signature))}`;
}
