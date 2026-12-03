'use client';

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'ypti_erp_active_user';
const CHANGE_EVENT = 'ypti-active-user-change';

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** Dipanggil AppShell setelah menulis cache sesi agar hook di tab yang sama ikut diperbarui. */
export function notifyActiveUserChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

function readRole(): string {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : '';
  } catch {
    return '';
  }
}

/** Peran sesi aktif dari cache AppShell (hanya untuk tampilan; otorisasi tetap di server). */
export function useActiveUserRole(): string {
  return useSyncExternalStore(subscribe, readRole, () => '');
}
