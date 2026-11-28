'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, BellOff } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { fetchPushStatusCached, invalidatePushStatusCache } from '@/lib/push-client';

const PUSH_DISMISSED_STORAGE_PREFIX = 'ypti_push_prompt_dismissed';
const PUSH_SYNC_EVENT = 'ypti-push-status-changed';

function getActivePushDismissKey(): string {
  if (typeof window === 'undefined') return PUSH_DISMISSED_STORAGE_PREFIX;
  try {
    const rawUser = sessionStorage.getItem('ypti_erp_active_user');
    if (rawUser) {
      const parsed = JSON.parse(rawUser) as { id?: string; email?: string };
      const scope = (parsed.id || parsed.email || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      if (scope) return `${PUSH_DISMISSED_STORAGE_PREFIX}::${scope}`;
    }
  } catch {
    // ignore storage access errors
  }
  return PUSH_DISMISSED_STORAGE_PREFIX;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface PushNotificationControlProps {
  variant?: 'compact' | 'banner' | 'settings';
}

type PushSupportState =
  | 'checking'
  | 'unsupported'
  | 'ios-needs-install'
  | 'unconfigured'
  | 'denied'
  | 'ready';

type BannerPhase = 'hidden' | 'prompt' | 'declined' | 'fading';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function broadcastPushStatusChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PUSH_SYNC_EVENT));
  }
}

function getStoredDismissedFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(getActivePushDismissKey()) === 'true';
  } catch {
    return false;
  }
}

function setStoredDismissedFlag(value: boolean) {
  if (typeof window === 'undefined') return;
  try {
    const key = getActivePushDismissKey();
    if (value) {
      localStorage.setItem(key, 'true');
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function PushNotificationControl({ variant = 'compact' }: PushNotificationControlProps) {
  const { showToast } = useToast();
  const [supportState, setSupportState] = useState<PushSupportState>('checking');
  const [permissionState, setPermissionState] = useState<NotificationPermission | 'unsupported'>(
    'default'
  );
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bannerPhase, setBannerPhase] = useState<BannerPhase>('hidden');
  const [declineMessage, setDeclineMessage] = useState('');
  const fadeTimersRef = useRef<number[]>([]);

  const clearFadeTimers = useCallback(() => {
    fadeTimersRef.current.forEach((id) => window.clearTimeout(id));
    fadeTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearFadeTimers();
  }, [clearFadeTimers]);

  const startSmoothDeclineNotice = useCallback(
    (customText?: string) => {
      clearFadeTimers();
      setDeclineMessage(
        customText ||
          'Notifikasi dinonaktifkan untuk saat ini. Anda dapat mengaktifkannya secara berkala atau kapan saja melalui Pengaturan Akun di kanan atas maupun ikon lonceng.'
      );
      setBannerPhase('declined');

      const startFadeId = window.setTimeout(() => {
        setBannerPhase('fading');
      }, 4800);
      const hideId = window.setTimeout(() => {
        setBannerPhase('hidden');
      }, 5550);
      fadeTimersRef.current = [startFadeId, hideId];
    },
    [clearFadeTimers]
  );

  const syncPushStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;

    const isIos = /iPad|iPhone|iPod/.test(window.navigator.userAgent);
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

    if (isIos && !isStandalone) {
      setSupportState('ios-needs-install');
      setPermissionState('unsupported');
      return;
    }

    if (
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setSupportState('unsupported');
      setPermissionState('unsupported');
      return;
    }

    const currentPerm = Notification.permission;
    setPermissionState(currentPerm);

    if (currentPerm === 'denied') {
      setSupportState('denied');
      setIsSubscribed(false);
      return;
    }

    try {
      const registration =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.getRegistration()) ||
        (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
      const existingSub = await registration.pushManager.getSubscription();
      const data = await fetchPushStatusCached(existingSub?.endpoint);

      if (!data || !data.configured || !data.publicKey) {
        setSupportState('unconfigured');
        return;
      }

      const activeSub = Boolean(existingSub && data.subscribed);
      setPublicKey(data.publicKey);
      setIsSubscribed(activeSub);
      setSupportState('ready');

      if (variant === 'banner') {
        setBannerPhase((prev) => {
          if (prev === 'declined' || prev === 'fading') return prev;
          if (activeSub || currentPerm !== 'default' || getStoredDismissedFlag()) {
            return 'hidden';
          }
          return 'prompt';
        });
      }
    } catch {
      setSupportState('unconfigured');
    }
  }, [variant]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      syncPushStatus();
    }, 0);
    const handleExternalSync = () => {
      syncPushStatus();
    };
    window.addEventListener(PUSH_SYNC_EVENT, handleExternalSync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(PUSH_SYNC_EVENT, handleExternalSync);
    };
  }, [syncPushStatus]);

  const handleEnablePush = async () => {
    if (!publicKey) return;
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      setPermissionState(permission);
      if (permission !== 'granted') {
        const nextDenied = permission === 'denied';
        setSupportState(nextDenied ? 'denied' : 'ready');
        setStoredDismissedFlag(true);
        if (variant === 'banner') {
          startSmoothDeclineNotice(
            nextDenied
              ? 'Izin notifikasi diblokir pada browser. Anda dapat membukanya kembali melalui izin situs browser atau menu Pengaturan Akun.'
              : undefined
          );
        } else {
          showToast(
            nextDenied
              ? 'Notifikasi diblokir browser. Ubah izin melalui ikon gembok bilah alamat lalu muat ulang.'
              : 'Izin notifikasi perangkat tidak diberikan.',
            'info'
          );
        }
        broadcastPushStatusChange();
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const expectedAppKey = urlBase64ToUint8Array(publicKey);
      let subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const existingAppKeyBuffer = subscription.options?.applicationServerKey;
        const existingAppKey = existingAppKeyBuffer
          ? new Uint8Array(existingAppKeyBuffer)
          : null;
        if (!existingAppKey || !uint8ArraysEqual(existingAppKey, expectedAppKey)) {
          await subscription.unsubscribe().catch(() => undefined);
          subscription = null;
        }
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedAppKey,
        });
      }

      const subJson = subscription.toJSON();
      const res = await fetch('/api/notifications/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: subJson.keys,
          userAgent: window.navigator.userAgent,
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(err.error || 'Gagal mengaktifkan notifikasi push.', 'error');
        return;
      }

      setStoredDismissedFlag(false);
      invalidatePushStatusCache();
      setIsSubscribed(true);
      setSupportState('ready');
      setBannerPhase('hidden');
      showToast('Notifikasi perangkat aktif. Pemberitahuan masuk walau aplikasi ditutup.', 'success');
      broadcastPushStatusChange();
    } catch {
      showToast('Browser gagal mendaftarkan push notification.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeclinePrompt = () => {
    setStoredDismissedFlag(true);
    startSmoothDeclineNotice();
    broadcastPushStatusChange();
  };

  const handleDisablePush = async () => {
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const existingSub = await registration.pushManager.getSubscription();
      const endpoint = existingSub?.endpoint;
      if (existingSub) {
        await existingSub.unsubscribe().catch(() => undefined);
      }
      await fetch('/api/notifications/push', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      });
      setStoredDismissedFlag(true);
      invalidatePushStatusCache();
      setIsSubscribed(false);
      showToast('Notifikasi push di perangkat ini dimatikan.', 'info');
      broadcastPushStatusChange();
    } catch {
      showToast('Gagal menonaktifkan notifikasi perangkat.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleTestPush = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/notifications/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'TEST' }),
      });
      if (res.ok) {
        showToast('Notifikasi uji terkirim ke perangkat terdaftar.', 'success');
      } else {
        showToast('Gagal mengirim uji notifikasi.', 'error');
      }
    } catch {
      showToast('Gagal menghubungi server notifikasi.', 'error');
    } finally {
      setBusy(false);
    }
  };

  // 1. Variant Banner: Prompt awal langsung setelah masuk sistem (Izinkan / Tolak + fade-out halus)
  if (variant === 'banner') {
    if (bannerPhase === 'hidden') {
      return null;
    }

    const isFading = bannerPhase === 'fading';
    if (bannerPhase === 'declined' || isFading) {
      return (
        <div
          role="status"
          aria-live="polite"
          className={`bg-white border rounded-xl px-4 flex items-center justify-between gap-3 overflow-hidden transition-all duration-700 ease-out ${
            isFading
              ? 'opacity-0 -translate-y-1 max-h-0 py-0 mb-0 border-transparent pointer-events-none'
              : 'opacity-100 translate-y-0 max-h-40 py-3 mb-4 border-slate-200'
          }`}
        >
          <p className="text-xs text-slate-700 leading-relaxed">{declineMessage}</p>
        </div>
      );
    }

    if (
      supportState !== 'ready' ||
      isSubscribed ||
      permissionState !== 'default'
    ) {
      return null;
    }

    return (
      <div
        role="region"
        aria-label="Persetujuan notifikasi perangkat"
        className="mb-4 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <BellRing className="w-4 h-4 text-[#1E40AF] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">
              Izinkan Notifikasi Real-Time Perangkat?
            </p>
            <p className="text-xs text-slate-600 mt-0.5 leading-snug">
              Terima pemberitahuan barang siap diambil, oper shift masuk, dan pengingat tenggat meski aplikasi sedang ditutup.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={handleDeclinePrompt}
            className="min-h-[44px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            Tolak
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleEnablePush}
            className="min-h-[44px] sm:min-h-0 px-4 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-lg transition-colors cursor-pointer disabled:bg-slate-300"
          >
            {busy ? 'Menghubungkan...' : 'Izinkan'}
          </button>
        </div>
      </div>
    );
  }

  // 2. Variant Settings: Bagian Pengaturan Akun Pengguna (aktifkan/matikan manual kapan saja)
  if (variant === 'settings') {
    return (
      <div className="pt-3 border-t border-slate-100 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {isSubscribed ? (
              <BellRing className="w-3.5 h-3.5 text-[#1E40AF] shrink-0" aria-hidden="true" />
            ) : (
              <BellOff className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
            )}
            <span className="font-semibold text-slate-800 truncate">
              Notifikasi Latar Belakang Perangkat
            </span>
          </div>

          {supportState === 'ready' && !isSubscribed && (
            <button
              type="button"
              onClick={handleEnablePush}
              disabled={busy}
              className="min-h-[36px] sm:min-h-0 px-3 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg cursor-pointer shrink-0"
            >
              {busy ? 'Menghubungkan...' : 'Aktifkan'}
            </button>
          )}

          {supportState === 'ready' && isSubscribed && (
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleTestPush}
                disabled={busy}
                className="text-xs font-semibold text-[#1E40AF] hover:underline cursor-pointer"
              >
                Uji
              </button>
              <button
                type="button"
                onClick={handleDisablePush}
                disabled={busy}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline cursor-pointer"
              >
                Matikan
              </button>
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-600 leading-snug">
          {supportState === 'checking'
            ? 'Memeriksa status izin notifikasi perangkat...'
            : supportState === 'unsupported'
            ? 'Browser atau perangkat ini belum mendukung layanan Web Push Notification.'
            : supportState === 'unconfigured'
            ? 'Layanan Web Push server belum dikonfigurasi pada environment aplikasi.'
            : supportState === 'ios-needs-install'
            ? 'Pada iPhone/iPad, pasang aplikasi ke Layar Utama (Add to Home Screen) terlebih dahulu untuk mengaktifkan notifikasi.'
            : supportState === 'denied'
            ? 'Izin notifikasi diblokir pada pengaturan browser Anda. Ubah izin Notifikasi menjadi Izinkan melalui ikon gembok di sebelah alamat URL, lalu muat ulang halaman.'
            : isSubscribed
            ? 'Status Aktif. Notifikasi akan tetap masuk ke perangkat Anda meski aplikasi ditutup.'
            : 'Status Nonaktif. Klik Aktifkan jika ingin menerima pemberitahuan real-time di perangkat ini.'}
        </p>
      </div>
    );
  }

  // 3. Variant Compact: Footer di dalam popover lonceng Header
  if (supportState === 'checking' || supportState === 'unsupported' || supportState === 'unconfigured') {
    return null;
  }

  return (
    <div className="px-3 py-2.5 bg-slate-50 border-t border-slate-200 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isSubscribed ? (
            <BellRing className="w-3.5 h-3.5 text-[#1E40AF] shrink-0" aria-hidden="true" />
          ) : (
            <BellOff className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          )}
          <span className="text-xs font-semibold text-slate-800 truncate">
            {supportState === 'ios-needs-install'
              ? 'Push Perlu Instal PWA'
              : supportState === 'denied'
              ? 'Notifikasi Diblokir Browser'
              : isSubscribed
              ? 'Notifikasi Perangkat Aktif'
              : 'Notifikasi Latar Belakang'}
          </span>
        </div>

        {supportState === 'ready' && !isSubscribed && (
          <button
            type="button"
            onClick={handleEnablePush}
            disabled={busy}
            className="px-2.5 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg cursor-pointer shrink-0"
          >
            {busy ? 'Menghubungkan...' : 'Aktifkan'}
          </button>
        )}

        {supportState === 'ready' && isSubscribed && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleTestPush}
              disabled={busy}
              className="text-xs font-semibold text-[#1E40AF] hover:underline cursor-pointer"
            >
              Uji
            </button>
            <button
              type="button"
              onClick={handleDisablePush}
              disabled={busy}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline cursor-pointer"
            >
              Matikan
            </button>
          </div>
        )}
      </div>

      {supportState === 'ios-needs-install' && (
        <p className="text-[11px] text-slate-600 leading-snug">
          Pasang halaman ini ke Layar Utama iOS untuk mengaktifkan push notification.
        </p>
      )}
      {supportState === 'denied' && (
        <p className="text-[11px] text-slate-600 leading-snug">
          Buka izin notifikasi lewat ikon gembok di sebelah alamat URL browser, lalu muat ulang halaman.
        </p>
      )}
    </div>
  );
}
