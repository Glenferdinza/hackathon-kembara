const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_ACCOUNT_MAX_ATTEMPTS = 10;
const MAX_STORE_ENTRIES = 5000;

interface RateEntry {
  count: number;
  resetAt: number;
}

const attemptStore = new Map<string, RateEntry>();

function pruneExpiredEntries(now: number): void {
  if (attemptStore.size <= MAX_STORE_ENTRIES) return;
  for (const [k, v] of attemptStore.entries()) {
    if (now >= v.resetAt) {
      attemptStore.delete(k);
    }
  }
}

export function extractClientIp(request: Request): string {
  if (process.env.TRUST_CLOUDFLARE_IP === 'true') {
    const cfIp = request.headers.get('cf-connecting-ip')?.trim();
    if (cfIp) return cfIp;
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first;
  }

  return 'unknown';
}

function buildBucketKeys(scope: string, request: Request, identifier?: string): {
  ipKey: string;
  acctKey: string | null;
} {
  const ip = extractClientIp(request);
  const cleanId = (identifier || '').trim().toLowerCase();
  return {
    ipKey: `ip::${scope}::${ip}::${cleanId || 'anon'}`,
    acctKey: cleanId ? `acct::${scope}::${cleanId}` : null,
  };
}

function checkBucket(key: string, maxAttempts: number, now: number): number {
  const entry = attemptStore.get(key);
  if (!entry) return 0;
  if (now >= entry.resetAt) {
    attemptStore.delete(key);
    return 0;
  }
  if (entry.count >= maxAttempts) {
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }
  return 0;
}

function incrementBucket(key: string, windowMs: number, now: number): void {
  const existing = attemptStore.get(key);
  if (!existing || now >= existing.resetAt) {
    attemptStore.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  existing.count += 1;
}

/**
 * Memeriksa rate limit gabungan per (IP + akun) DAN per (akun) agar rotasi header IP
 * tidak dapat mem-bypass proteksi brute-force akun/NIK.
 */
export function checkRateLimit(
  scope: string,
  request: Request,
  identifier?: string,
  options?: {
    maxAttempts?: number;
    accountMaxAttempts?: number;
  }
): { blocked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const { ipKey, acctKey } = buildBucketKeys(scope, request, identifier);
  const ipWait = checkBucket(ipKey, options?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, now);
  const acctWait = acctKey
    ? checkBucket(acctKey, options?.accountMaxAttempts ?? DEFAULT_ACCOUNT_MAX_ATTEMPTS, now)
    : 0;
  const retryAfterSec = Math.max(ipWait, acctWait);
  return {
    blocked: retryAfterSec > 0,
    retryAfterSec,
  };
}

export function recordFailedRateLimit(
  scope: string,
  request: Request,
  identifier?: string,
  windowMs: number = DEFAULT_WINDOW_MS
): void {
  const now = Date.now();
  pruneExpiredEntries(now);
  const { ipKey, acctKey } = buildBucketKeys(scope, request, identifier);
  incrementBucket(ipKey, windowMs, now);
  if (acctKey) {
    incrementBucket(acctKey, windowMs, now);
  }
}

export function clearRateLimit(scope: string, request: Request, identifier?: string): void {
  const { ipKey, acctKey } = buildBucketKeys(scope, request, identifier);
  attemptStore.delete(ipKey);
  if (acctKey) {
    attemptStore.delete(acctKey);
  }
}
