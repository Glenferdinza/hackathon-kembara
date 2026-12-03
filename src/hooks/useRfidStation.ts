'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isRfidMode, type RfidDeviceMessage, type RfidMode, type RfidScanEvent } from '@/lib/rfid';

export interface RfidStationDevice {
  deviceId: string;
  online: boolean;
  lastSeenAt: string | null;
  ip: string | null;
  mode: RfidMode | null;
  firmware: string | null;
  tokenHint: string;
}

export interface RfidPendingPair {
  ip: string | null;
  createdAt: string;
}

/** loading = belum ada respons pertama; ready = server terjangkau; error = gagal memuat (dicoba ulang otomatis). */
export type RfidStationStatus = 'loading' | 'ready' | 'error';

const POLL_VISIBLE_MS = 1500;
const POLL_HIDDEN_MS = 5000;

interface StationResponse {
  device: (Omit<RfidStationDevice, 'mode'> & { mode: string }) | null;
  pendingPair: RfidPendingPair | null;
  scans: Array<{ id: number; uid: string; mode: string | null; deviceId: string }>;
  cursor: number;
  error?: string;
}

/**
 * Menghubungkan halaman Stasiun RFID dengan alat ESP32 lewat server (tanpa broker MQTT).
 * Alat mengirim tap ke /api/rfid/device; halaman ini membaca tap baru dari /api/rfid/station
 * dan mengantre balasan yang diambil alat pada polling berikutnya.
 */
export function useRfidStation(onScan: (event: RfidScanEvent) => void) {
  const [status, setStatus] = useState<RfidStationStatus>('loading');
  const [errorText, setErrorText] = useState('');
  const [device, setDevice] = useState<RfidStationDevice | null>(null);
  const [pendingPair, setPendingPair] = useState<RfidPendingPair | null>(null);
  const cursorRef = useRef<number | null>(null);
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const pollOnce = useCallback(async () => {
    const url =
      cursorRef.current === null ? '/api/rfid/station' : `/api/rfid/station?after=${cursorRef.current}`;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      const json = (await res.json().catch(() => ({}))) as Partial<StationResponse>;
      if (!res.ok) {
        setStatus('error');
        setErrorText(json.error || 'Gagal memuat status alat RFID.');
        return;
      }
      setStatus('ready');
      setErrorText('');
      const dev = json.device ?? null;
      setDevice(dev ? { ...dev, mode: isRfidMode(dev.mode) ? dev.mode : null } : null);
      setPendingPair(json.pendingPair ?? null);
      // Cursor baru dipasang setelah alat ada, agar tap lama tidak diputar ulang saat halaman dibuka.
      if (dev && typeof json.cursor === 'number') {
        const hadCursor = cursorRef.current !== null;
        cursorRef.current = json.cursor;
        if (hadCursor) {
          for (const scan of json.scans ?? []) {
            onScanRef.current({
              uid: scan.uid,
              mode: isRfidMode(scan.mode) ? scan.mode : null,
              deviceId: scan.deviceId,
            });
          }
        }
      }
    } catch {
      setStatus('error');
      setErrorText('Tidak dapat menghubungi server.');
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      await pollOnce();
      if (stopped) return;
      timer = setTimeout(loop, document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS);
    };
    void loop();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollOnce]);

  const send = useCallback(async (message: RfidDeviceMessage): Promise<boolean> => {
    try {
      const res = await fetch('/api/rfid/station', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SEND', message }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }, []);

  return { status, errorText, device, pendingPair, send, refresh: pollOnce };
}
