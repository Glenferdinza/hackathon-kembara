'use client';

import { useEffect } from 'react';

export function PwaRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Pulihkan otomatis sekali saja bila browser memuat chunk lama setelah deployment baru
    const triggerSafeReloadOnce = () => {
      try {
        const key = 'ypti_chunk_reload_at';
        const last = Number(sessionStorage.getItem(key) || '0');
        if (!last || Date.now() - last > 15_000) {
          sessionStorage.setItem(key, String(Date.now()));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const msg =
        event.reason instanceof Error
          ? `${event.reason.name} ${event.reason.message}`
          : String(event.reason || '');
      if (/ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module/i.test(msg)) {
        triggerSafeReloadOnce();
      }
    };

    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((reg) => {
          void reg.update().catch(() => undefined);
        })
        .catch(() => {
          // Pendaftaran service worker diabaikan jika browser membatasi context
        });
    }

    return () => {
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  return null;
}
