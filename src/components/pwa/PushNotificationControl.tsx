'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { BellRing, BellOff } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';

const PushNotificationControlPropsDefaults = { variant: 'compact' as const };
void PushNotificationControlPropsDefaults;

interface PushNotificationControlProps {
  variant?: 'compact';
}

type PushSupportState =
  | 'checking'
  | 'unsupported'
  | 'ios-needs-install'
  | 'unconfigured'
  | 'denied'
  | 'ready';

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

export function PushNotificationControl(_props?: PushNotificationControlProps) {
  void _props;
  const { showToast } = useToast();
  const [supportState, setSupportState] = useState<PushSupportState>('checking');
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  const syncPushStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;

    const isIos = /iPad|iPhone|iPod/.test(window.navigator.userAgent);
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

    if (isIos && !isStandalone) {
      setSupportState('ios-needs-install');
      return;
    }

    if (
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setSupportState('unsupported');
      return;
    }

    if (Notification.permission === 'denied') {
      setSupportState('denied');
      return;
    }

    try {
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const existingSub = await registration.pushManager.getSubscription();
      const query = existingSub?.endpoint
        ? `?endpoint=${encodeURIComponent(existingSub.endpoint)}`
        : '';

      const res = await fetch(`/api/notifications/push${query}`, { cache: 'no-store' });
      if (!res.ok) {
        setSupportState('unconfigured');
        return;
      }

      const data = (await res.json()) as {
        configured?: boolean;
        publicKey?: string | null;
        subscribed?: boolean;
      };

      if (!data.configured || !data.publicKey) {
        setSupportState('unconfigured');
        return;
      }

      setPublicKey(data.publicKey);
      setIsSubscribed(Boolean(existingSub && data.subscribed));
      setSupportState('ready');
    } catch {
      setSupportState('unconfigured');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      syncPushStatus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [syncPushStatus]);

  const handleEnablePush = async () => {
    if (!publicKey) return;
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setSupportState(permission === 'denied' ? 'denied' : 'ready');
        showToast('Izin notifikasi perangkat tidak diberikan.', 'info');
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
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

      setIsSubscribed(true);
      setSupportState('ready');
      showToast('Notifikasi perangkat aktif. Pemberitahuan masuk walau aplikasi ditutup.', 'success');
    } catch {
      showToast('Browser gagal mendaftarkan push notification.', 'error');
    } finally {
      setBusy(false);
    }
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
      setIsSubscribed(false);
      showToast('Notifikasi push di perangkat ini dimatikan.', 'info');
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

  // Compact footer inside Header Notification Popover
  if (supportState === 'checking' || supportState === 'unsupported' || supportState === 'unconfigured') {
    return null;
  }

  return (
    <div className="px-3 py-2.5 bg-slate-50 border-t border-slate-200 space-y-2">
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
            className="px-2.5 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded cursor-pointer shrink-0"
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
    </div>
  );
}
