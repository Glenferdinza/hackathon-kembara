const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 hari
const DEV_FALLBACK_SECRET = 'ypti-erp-dev-ephemeral-session-key';

export type TokenPurpose = 'session' | 'desktop-gate' | 'desktop-download';

function getSessionSecret(): string | null {
  const envSecret =
    process.env.SESSION_SECRET?.trim() ||
    process.env.NEXTAUTH_SECRET?.trim() ||
    '';
  if (envSecret) return envSecret;
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return DEV_FALLBACK_SECRET;
}

export function isSessionSecretConfigured(): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  return Boolean(
    process.env.SESSION_SECRET?.trim() || process.env.NEXTAUTH_SECRET?.trim()
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(base64Url: string): Uint8Array | null {
  try {
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64.length % 4)) % 4;
    const padded = base64 + '='.repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function getHmacKey(
  usage: 'sign' | 'verify',
  purpose: TokenPurpose
): Promise<CryptoKey | null> {
  const secret = getSessionSecret();
  if (!secret) return null;

  // Domain separation antar tujuan token agar token gate/download tidak bisa dipakai ulang sebagai cookie sesi
  const domainMaterial = await globalThis.crypto.subtle.digest(
    'SHA-256',
    TEXT_ENCODER.encode(`ypti-token-v2::${purpose}::${secret}`)
  );
  return globalThis.crypto.subtle.importKey(
    'raw',
    domainMaterial,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

export async function signSessionToken<T extends object>(
  payload: T,
  ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS,
  purpose: TokenPurpose = 'session'
): Promise<string> {
  const key = await getHmacKey('sign', purpose);
  if (!key) {
    throw new Error(
      'Konfigurasi SESSION_SECRET atau NEXTAUTH_SECRET wajib disetel pada mode production.'
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const existingIat = (payload as { iat?: unknown }).iat;
  const existingExp = (payload as { exp?: unknown }).exp;
  const enrichedPayload = {
    ...payload,
    typ: purpose,
    iat: typeof existingIat === 'number' && Number.isFinite(existingIat) ? existingIat : nowSec,
    exp:
      typeof existingExp === 'number' && Number.isFinite(existingExp)
        ? existingExp
        : nowSec + ttlSeconds,
  };

  const payloadBytes = TEXT_ENCODER.encode(JSON.stringify(enrichedPayload));
  const payloadB64 = bytesToBase64Url(payloadBytes);
  const sigBuffer = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    TEXT_ENCODER.encode(payloadB64)
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionToken<T>(
  token: string,
  expectedPurpose: TokenPurpose = 'session'
): Promise<T | null> {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (sigB64.includes('.')) return null;

  const sigBytes = base64UrlToBytes(sigB64);
  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!sigBytes || !payloadBytes) return null;

  try {
    const key = await getHmacKey('verify', expectedPurpose);
    if (!key) return null;

    const sigCopy = new Uint8Array(sigBytes.length);
    sigCopy.set(sigBytes);
    const valid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      sigCopy.buffer,
      TEXT_ENCODER.encode(payloadB64)
    );
    if (!valid) return null;

    const jsonStr = TEXT_DECODER.decode(payloadBytes);
    const parsed = JSON.parse(jsonStr) as T & { exp?: unknown; typ?: unknown };
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.typ !== expectedPurpose) return null;
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) {
      return null;
    }
    if (Math.floor(Date.now() / 1000) >= parsed.exp) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}
