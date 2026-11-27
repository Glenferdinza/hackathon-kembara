export interface PushDeviceStatusResult {
  configured: boolean;
  publicKey: string | null;
  subscribed: boolean;
}

const PUSH_STATUS_TTL_MS = 60_000;
let cachedPushStatus: PushDeviceStatusResult | null = null;
let cachedPushEndpoint: string | undefined;
let cachedPushAt = 0;

/** Membersihkan cache status Web Push lokal (mis. saat subscribe, unsubscribe, atau logout). */
export function invalidatePushStatusCache(): void {
  cachedPushStatus = null;
  cachedPushEndpoint = undefined;
  cachedPushAt = 0;
}

/**
 * Mengambil status konfigurasi & langganan Web Push dengan deduplikasi cache 60 detik
 * agar buka-tutup popover notifikasi tidak memanggil register SW & endpoint terus-menerus.
 */
export async function fetchPushStatusCached(
  endpoint?: string,
  forceRefresh = false
): Promise<PushDeviceStatusResult | null> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedPushStatus &&
    cachedPushEndpoint === endpoint &&
    now - cachedPushAt < PUSH_STATUS_TTL_MS
  ) {
    return cachedPushStatus;
  }

  const query = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : '';
  const res = await fetch(`/api/notifications/push${query}`, { cache: 'no-store' });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    configured?: boolean;
    publicKey?: string | null;
    subscribed?: boolean;
  };

  const result: PushDeviceStatusResult = {
    configured: Boolean(data.configured),
    publicKey: data.publicKey ?? null,
    subscribed: Boolean(data.subscribed),
  };

  cachedPushStatus = result;
  cachedPushEndpoint = endpoint;
  cachedPushAt = Date.now();
  return result;
}

export async function unsubscribeCurrentPushDevice(): Promise<void> {
  invalidatePushStatusCache();
  try {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ||
      (await navigator.serviceWorker.getRegistration());
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    const endpoint = sub?.endpoint;
    if (sub) {
      await sub.unsubscribe().catch(() => undefined);
    }
    if (endpoint) {
      await fetch('/api/notifications/push', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      }).catch(() => undefined);
    }
  } catch {
    // Abaikan gangguan pencabutan Web Push saat logout agar sesi tetap bersih
  }
}
