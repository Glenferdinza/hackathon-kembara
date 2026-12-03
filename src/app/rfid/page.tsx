'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { ResponsiveSelect, type ResponsiveSelectOption } from '@/components/ui/ResponsiveSelect';
import { UsageTimeWindowInput } from '@/components/ui/UsageTimeWindowInput';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import {
  buildDurationMinutesClientPayload,
  parseDurationMinutesInput,
} from '@/lib/usage-time';
import {
  Esp32UsbRfidSession,
  isWebSerialSupported,
  scanEsp32WifiViaUsb,
  uploadEsp32FirmwareBundleViaUsb,
  uploadEsp32MainPyViaUsb,
  writeEsp32SettingsViaUsb,
  type Esp32PortHandle,
  type Esp32UsbDeviceInfo,
  type Esp32WifiNetwork,
} from '@/lib/esp32-serial';
import {
  useRfidStation,
  type RfidPendingPair,
  type RfidStationDevice,
  type RfidStationStatus,
} from '@/hooks/useRfidStation';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import {
  RFID_MODES,
  RFID_MODE_LABELS,
  normalizeRfidPairCode,
  normalizeRfidUid,
  type RfidDeviceMessage,
  type RfidMode,
  type RfidScanEvent,
} from '@/lib/rfid';

/** Nama & sandi WiFi setup yang dipancarkan alat (harus sama dengan config.py firmware). */
const DEVICE_SETUP_SSID = 'YPTI-RFID-SETUP';
const DEVICE_SETUP_PASSWORD = 'ypti1234';
const RETURN_CONDITIONS = [
  { value: 'BAIK', label: 'Baik' },
  { value: 'PERLU_ASAH', label: 'Perlu Asah' },
  { value: 'RUSAK', label: 'Rusak' },
  { value: 'HILANG', label: 'Hilang' },
] as const;

interface HolderInfo {
  id: string;
  nik: string;
  name: string;
  department: string;
  shift?: string | null;
}

interface RfidUnitDetail {
  id: string;
  unitCode: string;
  rfidUid: string | null;
  status: string;
  remainingLifeMinutes: number;
  maxLifeMinutes: number;
  tool: { id: string; code: string; name: string; status: string; location: string };
  loanItems: Array<{
    id: string;
    quantity: number;
    returnedQuantity: number;
    currentHolder: HolderInfo | null;
    loanTransaction: {
      id: string;
      transactionNumber: string;
      expectedReturnDate: string;
      employee: HolderInfo;
    };
  }>;
}

interface RegisteredTag {
  id: string;
  unitCode: string;
  rfidUid: string;
  status: string;
  remainingLifeMinutes: number;
  maxLifeMinutes: number;
  tool: { code: string; name: string };
}

interface EmployeeOption {
  id: string;
  nik?: string;
  name: string;
  department: string;
  status: string;
}

interface PendingTap {
  uid: string;
  mode: RfidMode;
  deviceId: string | null;
}

type LookupState =
  | { kind: 'loading' }
  | { kind: 'found'; unit: RfidUnitDetail }
  | { kind: 'unregistered' }
  | { kind: 'error'; message: string };

interface TapLogEntry {
  key: number;
  at: Date;
  uid: string;
  mode: RfidMode;
  result: string;
  ok: boolean;
}

function buildEsp32ConfigPy(serverUrl: string): string {
  const safeUrl = serverUrl.replace(/["\\]/g, '').trim().replace(/\/+$/, '');
  return `# KONFIGURASI SMARTTOOL-CHECK YPTI (LOLIN32 LITE + MFRC522)
DEVICE_ID = "ESP32-YPTI-01"

SETUP_AP_SSID = "${DEVICE_SETUP_SSID}"
SETUP_AP_PASSWORD = "${DEVICE_SETUP_PASSWORD}"
SETUP_TIMEOUT_S = 600

# Terisi otomatis saat diunduh dari halaman Stasiun RFID
DEFAULT_SERVER_URL = "${safeUrl}"

PIN_I2C_SDA = 19
PIN_I2C_SCL = 23
I2C_FREQ = 400000
LCD_ADDR = 0x27

PIN_SPI_SCK = 18
PIN_SPI_MOSI = 13
PIN_SPI_MISO = 12
PIN_RFID_RST = 15
PIN_RFID_CS = 5

PIN_BTN_MODE = 14
PIN_BTN_MUTE = 27
PIN_BTN_RESET = 26

PIN_BUZZER = 25
`;
}

function describeDevice(
  status: RfidStationStatus,
  device: RfidStationDevice | null,
  pendingPair: RfidPendingPair | null,
  usbDevice: Esp32UsbDeviceInfo | null
): { label: string; className: string } {
  if (usbDevice) {
    return { label: `Online · USB Langsung · ${usbDevice.deviceId}`, className: 'text-[#1E40AF]' };
  }
  if (status === 'loading') return { label: 'Memeriksa...', className: 'text-slate-600' };
  if (status === 'error') return { label: 'Server tidak terjangkau', className: 'text-[#991B1B]' };
  if (pendingPair && !device?.online) {
    return {
      label: `Menunggu kode pairing${pendingPair.ip ? ` · ${pendingPair.ip}` : ''}`,
      className: 'text-[#92400E]',
    };
  }
  if (!device) return { label: 'Belum terhubung', className: 'text-[#92400E]' };
  if (!device.lastSeenAt) return { label: 'Belum pernah terhubung', className: 'text-[#92400E]' };
  if (!device.online) {
    return {
      label: `Offline · terakhir ${new Date(device.lastSeenAt).toLocaleTimeString('id-ID')}`,
      className: 'text-[#991B1B]',
    };
  }
  const parts = [device.deviceId, device.ip].filter(Boolean).join(' · ');
  return { label: `Online · WiFi${parts ? ` · ${parts}` : ''}`, className: 'text-[#1E40AF]' };
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

function unitStatusClass(status: string): string {
  if (status === 'TERSEDIA') return 'text-[#1E40AF]';
  if (status === 'PERLU_ASAH') return 'text-[#92400E]';
  if (status === 'RUSAK' || status === 'HILANG') return 'text-[#991B1B]';
  return 'text-slate-700';
}

const inputClass =
  'w-full min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-md px-3 py-2 text-[13px] text-slate-900 focus:outline-none focus:border-[#1E40AF]';
const labelClass = 'block text-xs font-semibold text-slate-700 mb-1';
const primaryBtn =
  'min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md cursor-pointer disabled:opacity-50 transition-colors';
const secondaryBtn =
  'min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50 transition-colors';

const subscribeNoop = () => () => {};

function RfidStation() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const webSerialSupported = useSyncExternalStore(subscribeNoop, isWebSerialSupported, () => false);

  const [pairCode, setPairCode] = useState('');
  const [pairing, setPairing] = useState(false);
  const [deviceLanIp, setDeviceLanIp] = useState('');
  const [newToken, setNewToken] = useState<{ token: string; serverUrl: string } | null>(null);
  const [generatingToken, setGeneratingToken] = useState(false);
  const [usbSsid, setUsbSsid] = useState('');
  const [usbPassword, setUsbPassword] = useState('');
  const [showUsbPassword, setShowUsbPassword] = useState(false);
  const [usbNetworks, setUsbNetworks] = useState<Esp32WifiNetwork[]>([]);
  const [usbScanning, setUsbScanning] = useState(false);
  const [usbSaving, setUsbSaving] = useState(false);
  const [usbMessage, setUsbMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const usbPortRef = useRef<Esp32PortHandle | null>(null);
  const usbSessionRef = useRef<Esp32UsbRfidSession | null>(null);
  const [usbDevice, setUsbDevice] = useState<Esp32UsbDeviceInfo | null>(null);
  const [usbConnecting, setUsbConnecting] = useState(false);
  const [usbNeedsFirmware, setUsbNeedsFirmware] = useState(false);
  const [usbFlashing, setUsbFlashing] = useState(false);
  const [usbFlashPct, setUsbFlashPct] = useState(0);
  const [usbLiveMessage, setUsbLiveMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [mode, setMode] = useState<RfidMode>('checkout');
  const modeRef = useRef<RfidMode>('checkout');

  const [pending, setPending] = useState<PendingTap | null>(null);
  const [lookup, setLookup] = useState<LookupState | null>(null);
  const lookupSeqRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);

  const [registerUnitCode, setRegisterUnitCode] = useState('');
  const [borrowerId, setBorrowerId] = useState('');
  const [expectedReturn, setExpectedReturn] = useState('');
  const [loanNotes, setLoanNotes] = useState('');
  const [usedMinutes, setUsedMinutes] = useState('');
  const [isUnused, setIsUnused] = useState(false);
  const [returnCondition, setReturnCondition] = useState<string>('BAIK');
  const [returnNotes, setReturnNotes] = useState('');

  const [simUid, setSimUid] = useState('');
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [tags, setTags] = useState<RegisteredTag[] | null>(null);
  const [tapLog, setTapLog] = useState<TapLogEntry[]>([]);
  const logKeyRef = useRef(0);

  const sendRef = useRef<(message: RfidDeviceMessage) => Promise<boolean>>(async () => false);
  // Tap yang sedang ditangani + balasan terakhir ke alat. Tap ulang tag yang sama (mode sama)
  // tidak boleh mereset form yang sedang diisi admin; cukup kirim ulang balasan terakhir.
  // Tap simulasi tidak dibalas ke alat fisik.
  const activeTapRef = useRef<{ uid: string; mode: RfidMode; simulated: boolean } | null>(null);
  const lastReplyRef = useRef<{ uid: string; message: RfidDeviceMessage } | null>(null);

  const appendLog = useCallback((entry: Omit<TapLogEntry, 'key' | 'at'>) => {
    logKeyRef.current += 1;
    const key = logKeyRef.current;
    setTapLog((prev) => [{ ...entry, key, at: new Date() }, ...prev].slice(0, 30));
  }, []);

  const replyToDevice = useCallback(
    (uid: string, ok: boolean, tool: string, msg: string, pending = false) => {
      const message: RfidDeviceMessage = { uid, ok, tool, msg, ...(pending ? { pending: true as const } : {}) };
      lastReplyRef.current = { uid, message };
      const active = activeTapRef.current;
      if (active?.simulated && active.uid === uid) return;
      void sendRef.current(message);
    },
    []
  );

  const loadTags = useCallback(async () => {
    try {
      const res = await fetch('/api/rfid');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat daftar tag RFID.', 'error');
        setTags([]);
        return;
      }
      setTags(Array.isArray(json.data) ? json.data : []);
    } catch {
      showToast('Gagal memuat daftar tag RFID.', 'error');
      setTags([]);
    }
  }, [showToast]);

  useEffect(() => {
    let active = true;
    fetch('/api/rfid')
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (active) setTags(ok && Array.isArray(json.data) ? json.data : []);
      })
      .catch(() => {
        if (active) setTags([]);
      });
    fetch('/api/employees?compact=1')
      .then((res) => res.json())
      .then((json) => {
        if (active && Array.isArray(json.data)) {
          setEmployees((json.data as EmployeeOption[]).filter((e) => e.status !== 'NONAKTIF'));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const resetForms = useCallback(() => {
    setRegisterUnitCode('');
    setBorrowerId('');
    setLoanNotes('');
    setUsedMinutes('');
    setIsUnused(false);
    setReturnCondition('BAIK');
    setReturnNotes('');
    setExpectedReturn(toLocalDateTimeInput(new Date(Date.now() + 8 * 60 * 60 * 1000)));
  }, []);

  const handleScan = useCallback(
    async (event: RfidScanEvent) => {
      const effectiveMode = event.mode ?? modeRef.current;
      const active = activeTapRef.current;
      if (active && active.uid === event.uid && active.mode === effectiveMode) {
        const last = lastReplyRef.current;
        if (last && last.uid === event.uid && !active.simulated) void sendRef.current(last.message);
        return;
      }

      if (event.mode && event.mode !== modeRef.current) {
        modeRef.current = event.mode;
        setMode(event.mode);
      }

      activeTapRef.current = { uid: event.uid, mode: effectiveMode, simulated: event.deviceId === 'SIMULASI' };
      lastReplyRef.current = null;
      const seq = ++lookupSeqRef.current;
      resetForms();
      setPending({ uid: event.uid, mode: effectiveMode, deviceId: event.deviceId });
      setLookup({ kind: 'loading' });

      let state: LookupState;
      try {
        const res = await fetch(`/api/rfid?uid=${encodeURIComponent(event.uid)}`);
        const json = await res.json().catch(() => ({}));
        if (res.status === 404) state = { kind: 'unregistered' };
        else if (!res.ok) state = { kind: 'error', message: json.error || 'Gagal memeriksa tag RFID.' };
        else state = { kind: 'found', unit: json.data as RfidUnitDetail };
      } catch {
        state = { kind: 'error', message: 'Gagal menghubungi server.' };
      }
      if (lookupSeqRef.current !== seq) return;
      setLookup(state);

      if (state.kind === 'error') {
        // Galat server boleh dicoba ulang dengan tap berikutnya
        activeTapRef.current = null;
        replyToDevice(event.uid, false, 'SERVER', 'Gagal Cek Data');
        appendLog({ uid: event.uid, mode: effectiveMode, result: state.message, ok: false });
        return;
      }
      if (effectiveMode === 'register') {
        if (state.kind === 'found') setRegisterUnitCode(state.unit.unitCode);
        replyToDevice(
          event.uid,
          true,
          state.kind === 'found' ? state.unit.unitCode : 'TAG BARU',
          'Isi kode di Web',
          true
        );
        return;
      }
      if (state.kind === 'unregistered') {
        replyToDevice(event.uid, false, 'UNKNOWN', 'Belum Terdaftar');
        appendLog({ uid: event.uid, mode: effectiveMode, result: 'Tag belum terdaftar', ok: false });
        return;
      }

      const unit = state.unit;
      if (effectiveMode === 'checkout' && unit.status !== 'TERSEDIA') {
        const msg = unit.status === 'DIPINJAM' ? 'Masih Dipinjam' : `Status ${unit.status}`;
        replyToDevice(event.uid, false, unit.unitCode, msg);
        appendLog({ uid: event.uid, mode: effectiveMode, result: `${unit.unitCode}: ${msg}`, ok: false });
        return;
      }
      if (effectiveMode === 'checkin' && unit.loanItems.length === 0) {
        replyToDevice(event.uid, false, unit.unitCode, 'Tidak Dipinjam');
        appendLog({
          uid: event.uid,
          mode: effectiveMode,
          result: `${unit.unitCode}: tidak sedang dipinjam`,
          ok: false,
        });
        return;
      }

      // Tap valid: beri tahu alat bahwa web sudah menerima dan admin melanjutkan di form
      replyToDevice(event.uid, true, unit.unitCode, 'Lanjut di Web', true);
    },
    [appendLog, replyToDevice, resetForms]
  );

  const { status, errorText, device, pendingPair, send, refresh } = useRfidStation(handleScan);
  const handleScanRef = useRef(handleScan);
  useEffect(() => {
    handleScanRef.current = handleScan;
  }, [handleScan]);

  const sendToActiveDevice = useCallback(
    async (message: RfidDeviceMessage): Promise<boolean> => {
      if (usbSessionRef.current) {
        return usbSessionRef.current.sendMessage(message);
      }
      return send(message);
    },
    [send]
  );

  useEffect(() => {
    sendRef.current = sendToActiveDevice;
  }, [sendToActiveDevice]);

  useEffect(() => {
    return () => {
      void usbSessionRef.current?.disconnect();
    };
  }, []);

  // Scanner USB dipakai saat mode Daftarkan Tag: tembak barcode stiker unit untuk mengisi kode unit
  useBarcodeScanner({
    enabled: pending?.mode === 'register',
    onScan: (code) => setRegisterUnitCode(code),
  });

  const changeMode = (next: RfidMode) => {
    modeRef.current = next;
    setMode(next);
    lookupSeqRef.current += 1;
    activeTapRef.current = null;
    setPending(null);
    setLookup(null);
    if (usbSessionRef.current || device) void sendToActiveDevice({ set_mode: next });
  };

  const clearPending = () => {
    lookupSeqRef.current += 1;
    activeTapRef.current = null;
    setPending(null);
    setLookup(null);
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = normalizeRfidPairCode(pairCode);
    if (!code) {
      showToast('Masukkan 6 digit angka yang tampil di layar LCD alat.', 'error');
      return;
    }
    setPairing(true);
    try {
      const res = await fetch('/api/rfid/station', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'PAIR', code }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menghubungkan alat.', 'error');
        return;
      }
      setPairCode('');
      setNewToken(null);
      showToast('Alat terhubung. Status akan berubah menjadi Online dalam beberapa detik.', 'success');
      void refresh();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setPairing(false);
    }
  };

  const handleOpenDeviceLan = (e: React.FormEvent) => {
    e.preventDefault();
    const ip = deviceLanIp.trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      showToast('Masukkan alamat IP alat yang tampil di layar LCD, contoh: 192.168.1.25.', 'error');
      return;
    }
    const targetUrl = `http://${ip}/?server=${encodeURIComponent(window.location.origin)}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  };

  const handleDownloadConfig = () => {
    const content = buildEsp32ConfigPy(window.location.origin);
    const blob = new Blob([content], { type: 'text/x-python;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.py';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('config.py siap pakai diunduh dengan alamat server ini.', 'success');
  };

  const connectUsbLive = async (existingPort?: Esp32PortHandle | null) => {
    if (usbSessionRef.current) return;
    setUsbConnecting(true);
    setUsbNeedsFirmware(false);
    setUsbLiveMessage(null);
    try {
      const session = await Esp32UsbRfidSession.connect(
        {
          onReady: (info) => {
            setUsbDevice(info);
            setUsbNeedsFirmware(false);
            setUsbLiveMessage({ text: `Terhubung langsung via kabel USB (${info.deviceId}).`, ok: true });
            if (info.mode && info.mode !== modeRef.current) {
              modeRef.current = info.mode;
              setMode(info.mode);
            }
          },
          onScan: (event) => {
            void handleScanRef.current(event);
          },
          onModeChange: (nextMode) => {
            if (nextMode !== modeRef.current) {
              modeRef.current = nextMode;
              setMode(nextMode);
              lookupSeqRef.current += 1;
              activeTapRef.current = null;
              setPending(null);
              setLookup(null);
            }
          },
          onFirmwareNeedUpdate: () => {
            setUsbNeedsFirmware(true);
            setUsbLiveMessage({
              text: 'ESP32 belum memakai firmware mode USB terbaru. Klik Pasang Firmware USB di bawah untuk memperbarui langsung tanpa Thonny.',
              ok: false,
            });
          },
          onDisconnect: (reason) => {
            usbSessionRef.current = null;
            setUsbDevice(null);
            if (reason) {
              setUsbLiveMessage({ text: reason, ok: false });
              showToast(reason, 'error');
            }
          },
        },
        existingPort ?? usbPortRef.current
      );
      usbSessionRef.current = session;
      usbPortRef.current = session.getPort();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghubungkan ESP32 lewat USB.';
      if (!/No port selected|cancelled|aborted/i.test(msg)) {
        usbPortRef.current = null;
        setUsbLiveMessage({ text: msg, ok: false });
        showToast(msg, 'error');
      }
    } finally {
      setUsbConnecting(false);
    }
  };

  const handleUsbDisconnect = async () => {
    const activeSession = usbSessionRef.current;
    usbSessionRef.current = null;
    setUsbDevice(null);
    setUsbNeedsFirmware(false);
    setUsbLiveMessage(null);
    if (activeSession) {
      await activeSession.disconnect();
    }
    showToast('Koneksi USB ESP32 diputus.', 'success');
  };

  const handleUsbFlashAndConnect = async (clearWifi: boolean) => {
    setUsbFlashing(true);
    setUsbFlashPct(0);
    setUsbLiveMessage(null);
    try {
      if (usbSessionRef.current) {
        const old = usbSessionRef.current;
        usbSessionRef.current = null;
        setUsbDevice(null);
        await old.disconnect();
      }

      const res = await fetch('/api/rfid/firmware?bundle=1', { cache: 'no-store' });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || 'Gagal mengambil bundel firmware ESP32 dari server.');
      }
      const bundleJson = (await res.json().catch(() => null)) as {
        mainPy?: string;
        files?: Array<{ path: string; content: string }>;
      } | null;
      const port =
        bundleJson?.files && bundleJson.files.length > 0
          ? await uploadEsp32FirmwareBundleViaUsb(bundleJson.files, {
              clearWifi,
              existingPort: usbPortRef.current,
              onProgress: setUsbFlashPct,
            })
          : await uploadEsp32MainPyViaUsb(bundleJson?.mainPy || '', {
              clearWifi,
              existingPort: usbPortRef.current,
              onProgress: setUsbFlashPct,
            });
      usbPortRef.current = port;
      setUsbNeedsFirmware(false);
      setUsbLiveMessage({
        text: 'Firmware USB terpasang. Menghubungkan ke alat...',
        ok: true,
      });
      // Beri jeda agar ESP32 selesai boot setelah reset, lalu langsung sambungkan sesi USB.
      await new Promise((resolve) => setTimeout(resolve, 1300));
      await connectUsbLive(port);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memasang firmware USB ke ESP32.';
      if (!/No port selected|cancelled|aborted/i.test(msg)) {
        usbPortRef.current = null;
        setUsbLiveMessage({ text: msg, ok: false });
        showToast(msg, 'error');
      }
    } finally {
      setUsbFlashing(false);
      setUsbFlashPct(0);
    }
  };

  const handleUsbScanWifi = async () => {
    setUsbScanning(true);
    setUsbMessage(null);
    try {
      const { networks, port } = await scanEsp32WifiViaUsb(usbPortRef.current);
      usbPortRef.current = port;
      setUsbNetworks(networks);
      if (networks.length > 0 && !usbSsid.trim()) {
        setUsbSsid(networks[0].ssid);
      }
      setUsbMessage({
        text:
          networks.length > 0
            ? `Ditemukan ${networks.length} WiFi 2.4 GHz di sekitar alat.`
            : 'Tidak ada WiFi 2.4 GHz terdeteksi. Pastikan hotspot memakai 2.4 GHz atau ketik nama WiFi manual.',
        ok: networks.length > 0,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memindai WiFi lewat USB.';
      if (!/No port selected|cancelled|aborted/i.test(msg)) {
        usbPortRef.current = null;
        setUsbMessage({ text: msg, ok: false });
        showToast(msg, 'error');
      }
    } finally {
      setUsbScanning(false);
    }
  };

  const handleUsbSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const ssid = usbSsid.trim();
    if (!ssid) {
      showToast('Isi atau pilih nama WiFi (2.4 GHz) terlebih dahulu.', 'error');
      return;
    }
    setUsbSaving(true);
    setUsbMessage(null);
    try {
      const tokenRes = await fetch('/api/rfid/station', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'GENERATE_TOKEN' }),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || typeof tokenJson.data?.token !== 'string') {
        const errMsg = tokenJson.error || 'Gagal membuat token alat di server.';
        setUsbMessage({ text: errMsg, ok: false });
        showToast(errMsg, 'error');
        return;
      }

      const port = await writeEsp32SettingsViaUsb(
        {
          ssid,
          password: usbPassword,
          server: window.location.origin,
          token: tokenJson.data.token,
        },
        usbPortRef.current
      );
      usbPortRef.current = port;
      setNewToken(null);
      setPairCode('');
      setUsbPassword('');
      const okMsg = `WiFi "${ssid}", alamat server ini, dan token tersimpan ke ESP32. Alat sedang restart menuju Online.`;
      setUsbMessage({ text: okMsg, ok: true });
      showToast('Pengaturan tersimpan di ESP32. Tunggu beberapa detik hingga status Online.', 'success');
      void refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menulis pengaturan ke ESP32 via USB.';
      if (!/No port selected|cancelled|aborted/i.test(msg)) {
        usbPortRef.current = null;
        setUsbMessage({ text: msg, ok: false });
        showToast(msg, 'error');
      }
    } finally {
      setUsbSaving(false);
    }
  };

  const handleGenerateToken = async () => {
    if (device) {
      const ok = await confirm({
        title: 'Ganti Token Alat',
        message:
          'Token lama langsung tidak berlaku dan alat ESP32 berhenti terhubung sampai token baru dimasukkan lewat WiFi setup alat. Lanjutkan?',
        confirmText: 'Ganti Token',
        cancelText: 'Batal',
        type: 'danger',
      });
      if (!ok) return;
    }
    setGeneratingToken(true);
    try {
      const res = await fetch('/api/rfid/station', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'GENERATE_TOKEN' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || typeof json.data?.token !== 'string') {
        showToast(json.error || 'Gagal membuat token alat.', 'error');
        return;
      }
      setNewToken({ token: json.data.token, serverUrl: window.location.origin });
      showToast('Token alat dibuat. Masukkan ke halaman setup alat sebelum menutup halaman ini.', 'success');
      void refresh();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setGeneratingToken(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} disalin.`, 'success');
    } catch {
      showToast('Browser menolak akses clipboard. Salin teks secara manual.', 'error');
    }
  };

  const handleSimulate = (e: React.FormEvent) => {
    e.preventDefault();
    const uid = normalizeRfidUid(simUid);
    if (!uid) {
      showToast('UID simulasi harus 4, 7, atau 10 byte heksadesimal. Contoh: A3 4F 2B 11.', 'error');
      return;
    }
    void handleScan({ uid, mode: null, deviceId: 'SIMULASI' });
  };

  const submitRegister = async () => {
    if (!pending) return;
    const unitCode = registerUnitCode.trim().toUpperCase();
    if (!unitCode) {
      showToast('Isi atau pindai kode unit tool yang akan dipasangi tag.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/rfid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'REGISTER', uid: pending.uid, unitCode }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, unitCode, 'Gagal Daftar');
        appendLog({ uid: pending.uid, mode: 'register', result: json.error || 'Gagal mendaftarkan tag', ok: false });
        showToast(json.error || 'Gagal mendaftarkan tag RFID.', 'error');
        return;
      }
      const savedCode: string = json.data?.unitCode || unitCode;
      replyToDevice(pending.uid, true, savedCode, 'Tag Terdaftar');
      appendLog({ uid: pending.uid, mode: 'register', result: `Dipasangkan ke ${savedCode}`, ok: true });
      showToast(
        json.data?.previousUnitCode
          ? `Tag ${pending.uid} dipindahkan dari ${json.data.previousUnitCode} ke ${savedCode}.`
          : `Tag ${pending.uid} terpasang ke unit ${savedCode}.`,
        'success'
      );
      clearPending();
      void loadTags();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCheckout = async (unit: RfidUnitDetail) => {
    if (!pending) return;
    if (!borrowerId) {
      showToast('Pilih karyawan peminjam terlebih dahulu.', 'error');
      return;
    }
    const due = new Date(expectedReturn);
    if (!expectedReturn || isNaN(due.getTime()) || due.getTime() <= Date.now()) {
      showToast('Tenggat pengembalian harus setelah waktu sekarang.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/loans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: borrowerId,
          expectedReturnDate: due.toISOString(),
          purpose: 'Peminjaman via Stasiun RFID',
          notes: loanNotes.trim() || undefined,
          items: [
            {
              id: unit.tool.id,
              itemType: 'TOOL',
              quantity: 1,
              toolUnitId: unit.id,
              toolUnitIds: [unit.id],
            },
          ],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, unit.unitCode, 'Pinjam Gagal');
        appendLog({ uid: pending.uid, mode: 'checkout', result: json.error || 'Pinjam gagal', ok: false });
        showToast(json.error || 'Gagal mencatat peminjaman.', 'error');
        return;
      }
      const borrower = employees.find((e) => e.id === borrowerId);
      replyToDevice(pending.uid, true, unit.unitCode, 'Pinjam OK');
      appendLog({
        uid: pending.uid,
        mode: 'checkout',
        result: `${unit.unitCode} dipinjam ${borrower?.name || ''} (${json.data?.transactionNumber || 'tercatat'})`,
        ok: true,
      });
      showToast(`Peminjaman ${unit.unitCode} tercatat (${json.data?.transactionNumber || 'LOAN'}).`, 'success');
      invalidateDashboardSummaryCache();
      clearPending();
      void loadTags();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCheckin = async (unit: RfidUnitDetail) => {
    if (!pending) return;
    const activeLoan = unit.loanItems[0];
    if (!activeLoan) return;
    const minutes = parseDurationMinutesInput(usedMinutes, isUnused);
    if (minutes === null) {
      showToast('Isi durasi pemakaian (minimal 1 menit), atau centang Belum sempat dipakai.', 'error');
      return;
    }
    const usagePayload = buildDurationMinutesClientPayload(usedMinutes, isUnused);
    setSubmitting(true);
    try {
      const res = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loanTransactionId: activeLoan.loanTransaction.id,
          condition: returnCondition,
          notes: returnNotes.trim() || 'Pengembalian via Stasiun RFID',
          returnItems: [
            {
              loanItemId: activeLoan.id,
              quantity: 1,
              condition: returnCondition,
              ...usagePayload,
            },
          ],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, unit.unitCode, 'Kembali Gagal');
        appendLog({ uid: pending.uid, mode: 'checkin', result: json.error || 'Pengembalian gagal', ok: false });
        showToast(json.error || 'Gagal mencatat pengembalian.', 'error');
        return;
      }
      replyToDevice(pending.uid, true, unit.unitCode, 'Kembali OK');
      appendLog({
        uid: pending.uid,
        mode: 'checkin',
        result: `${unit.unitCode} kembali (${returnCondition}, ${minutes} mnt)`,
        ok: true,
      });
      showToast(`Pengembalian ${unit.unitCode} tercatat.`, 'success');
      invalidateDashboardSummaryCache();
      clearPending();
      void loadTags();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnregister = async (tag: RegisteredTag) => {
    const ok = await confirm({
      title: 'Lepas Tag RFID',
      message: `Lepas tag ${tag.rfidUid} dari unit ${tag.unitCode}? Tag dapat didaftarkan ulang ke unit lain.`,
      confirmText: 'Lepas Tag',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;
    try {
      const res = await fetch('/api/rfid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'UNREGISTER', unitId: tag.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal melepas tag RFID.', 'error');
        return;
      }
      showToast(`Tag dilepas dari unit ${tag.unitCode}.`, 'success');
      void loadTags();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    }
  };

  const employeeOptions: ResponsiveSelectOption[] = useMemo(
    () =>
      employees.map((e) => ({
        value: e.id,
        label: e.name,
        subLabel: `${e.nik || '-'} · ${e.department}`,
        searchText: `${e.name} ${e.nik || ''} ${e.department}`,
      })),
    [employees]
  );

  const deviceInfo = describeDevice(status, device, pendingPair, usbDevice);
  const isDeviceOnline = Boolean(usbDevice) || Boolean(device?.online);
  const activeDeviceMode = usbDevice?.mode ?? device?.mode ?? null;
  const activeFirmware = usbDevice?.firmware ?? device?.firmware ?? null;

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 font-heading">Stasiun RFID</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Tap tag RFID pada alat ESP32 lewat kabel USB langsung (tanpa WiFi) atau WiFi untuk daftar tag, pinjam, dan kembali.
          </p>
        </div>
        <div className="text-xs text-slate-600 sm:text-right">
          Alat: <span className={`font-semibold ${deviceInfo.className}`}>{deviceInfo.label}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Kolom kiri: mode + hasil tap */}
        <section className="lg:col-span-2 bg-white border border-slate-200 rounded-lg">
          <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 rounded-t-lg">
            <div role="tablist" aria-label="Mode alat RFID" className="flex flex-wrap gap-2">
              {RFID_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => changeMode(m)}
                  className={`min-h-[44px] sm:min-h-[36px] px-4 py-2 text-xs font-semibold rounded-md border cursor-pointer transition-colors ${
                    mode === m
                      ? 'bg-[#1E40AF] border-[#1E40AF] text-white'
                      : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {RFID_MODE_LABELS[m]}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 sm:p-5">
            {!pending || !lookup ? (
              <EmptyState
                title="Menunggu Tap Tag RFID"
                description={
                  isDeviceOnline
                    ? `Mode ${RFID_MODE_LABELS[mode]}. Dekatkan tag pada pembaca MFRC522.`
                    : 'Alat belum terhubung. Colok kabel USB ESP32 lalu klik Hubungkan USB RFID di panel Koneksi Alat, atau gunakan simulasi tap.'
                }
              />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-slate-600">
                      UID Tag {pending.deviceId ? `· ${pending.deviceId}` : ''}
                    </div>
                    <div className="font-mono text-xl font-bold tracking-widest text-slate-900 tabular-nums">
                      {pending.uid}
                    </div>
                    <div className="text-xs text-slate-600 mt-0.5">Mode {RFID_MODE_LABELS[pending.mode]}</div>
                  </div>
                  <button type="button" onClick={clearPending} className={secondaryBtn}>
                    Batalkan
                  </button>
                </div>

                <div className="pt-4 border-t border-slate-100">
                  {lookup.kind === 'loading' && <SkeletonTable rows={3} cols={2} />}

                  {lookup.kind === 'error' && (
                    <p className="text-xs font-semibold text-[#991B1B]">{lookup.message}</p>
                  )}

                  {lookup.kind === 'unregistered' && pending.mode !== 'register' && (
                    <div className="space-y-2 text-xs">
                      <p className="font-semibold text-[#991B1B]">Tag ini belum dipasangkan ke unit tool.</p>
                      <button type="button" onClick={() => changeMode('register')} className={secondaryBtn}>
                        Pindah ke Mode Daftarkan Tag
                      </button>
                    </div>
                  )}

                  {pending.mode === 'register' && lookup.kind !== 'loading' && lookup.kind !== 'error' && (
                    <form
                      className="space-y-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitRegister();
                      }}
                    >
                      {lookup.kind === 'found' && (
                        <p className="text-xs text-slate-700">
                          Saat ini terpasang di unit{' '}
                          <span className="font-mono font-semibold text-slate-900">{lookup.unit.unitCode}</span>.
                          Isi kode unit lain untuk memindahkan tag.
                        </p>
                      )}
                      <div>
                        <label htmlFor="rfid-unit-code" className={labelClass}>
                          Kode Unit Tool
                        </label>
                        <input
                          id="rfid-unit-code"
                          type="text"
                          value={registerUnitCode}
                          onChange={(e) => setRegisterUnitCode(e.target.value.toUpperCase())}
                          placeholder="Contoh: TOL-001-U01, atau tembak barcode stiker unit"
                          className={`${inputClass} font-mono`}
                          autoComplete="off"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button type="submit" disabled={submitting} className={primaryBtn}>
                          {submitting ? 'Menyimpan...' : 'Pasangkan Tag'}
                        </button>
                      </div>
                    </form>
                  )}

                  {pending.mode !== 'register' && lookup.kind === 'found' && (
                    <UnitActionPanel
                      unit={lookup.unit}
                      mode={pending.mode}
                      submitting={submitting}
                      employeeOptions={employeeOptions}
                      borrowerId={borrowerId}
                      onBorrowerChange={setBorrowerId}
                      expectedReturn={expectedReturn}
                      onExpectedReturnChange={setExpectedReturn}
                      loanNotes={loanNotes}
                      onLoanNotesChange={setLoanNotes}
                      usedMinutes={usedMinutes}
                      isUnused={isUnused}
                      onUsedMinutesChange={setUsedMinutes}
                      onIsUnusedChange={(val) => {
                        setIsUnused(val);
                        setUsedMinutes(val ? '0' : usedMinutes === '0' ? '' : usedMinutes);
                      }}
                      returnCondition={returnCondition}
                      onReturnConditionChange={setReturnCondition}
                      returnNotes={returnNotes}
                      onReturnNotesChange={setReturnNotes}
                      onCheckout={() => void submitCheckout(lookup.unit)}
                      onCheckin={() => void submitCheckin(lookup.unit)}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Kolom kanan: koneksi alat + simulasi */}
        <section className="bg-white border border-slate-200 rounded-lg">
          <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 rounded-t-lg">
            <h2 className="text-sm font-bold text-slate-900 font-heading">Koneksi Alat</h2>
          </div>
          <div className="p-4 sm:p-5 space-y-3 text-xs">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-slate-600">Status</dt>
              <dd className={`font-semibold ${deviceInfo.className}`}>{deviceInfo.label}</dd>
              <dt className="text-slate-600">Mode alat</dt>
              <dd className="text-slate-900">{activeDeviceMode ? RFID_MODE_LABELS[activeDeviceMode] : '-'}</dd>
              {activeFirmware && (
                <>
                  <dt className="text-slate-600">Firmware</dt>
                  <dd className="font-mono text-slate-900">{activeFirmware}</dd>
                </>
              )}
            </dl>
            {errorText && !usbDevice && <p className="text-[#991B1B]">{errorText}</p>}

            {/* Jalur Utama: Koneksi Kabel USB Langsung (Tanpa WiFi & Tanpa MQTT) */}
            <div className="pt-3 border-t border-slate-100 space-y-2.5">
              <div className="font-semibold text-slate-900">Koneksi Kabel USB (Tanpa WiFi)</div>
              {!webSerialSupported ? (
                <p className="text-[12px] text-slate-600 leading-relaxed">
                  Gunakan browser Chrome atau Edge di laptop/PC untuk menghubungkan alat RFID langsung lewat kabel USB tanpa WiFi.
                </p>
              ) : (
                <>
                  <p className="text-[12px] text-slate-600 leading-relaxed">
                    Colok kabel USB ESP32 ke laptop/PC (tutup Thonny dulu). Daftar tag, pinjam, dan kembali langsung jalan tanpa WiFi ataupun broker MQTT.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {usbDevice ? (
                      <button type="button" onClick={() => void handleUsbDisconnect()} className={secondaryBtn}>
                        Putuskan USB
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void connectUsbLive()}
                        disabled={usbConnecting || usbFlashing}
                        className={primaryBtn}
                      >
                        {usbConnecting ? 'Menghubungkan USB...' : 'Hubungkan USB RFID'}
                      </button>
                    )}
                    {!usbDevice && (
                      <button
                        type="button"
                        onClick={() => void handleUsbFlashAndConnect(true)}
                        disabled={usbConnecting || usbFlashing}
                        className={secondaryBtn}
                      >
                        {usbFlashing ? `Memasang (${usbFlashPct}%)...` : 'Pasang Firmware USB'}
                      </button>
                    )}
                  </div>
                  {usbNeedsFirmware && (
                    <div className="pt-1 space-y-2">
                      <button
                        type="button"
                        onClick={() => void handleUsbFlashAndConnect(true)}
                        disabled={usbFlashing}
                        className={primaryBtn}
                      >
                        {usbFlashing
                          ? `Memasang Firmware (${usbFlashPct}%)...`
                          : 'Pasang Firmware USB & Hapus WiFi Lama'}
                      </button>
                    </div>
                  )}
                  {usbLiveMessage && (
                    <p
                      className={`text-[12px] font-semibold leading-relaxed ${
                        usbLiveMessage.ok ? 'text-[#1E40AF]' : 'text-[#991B1B]'
                      }`}
                    >
                      {usbLiveMessage.text}
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Opsi Cadangan: WiFi Pabrik / Nirkabel (terlipat agar rapi) */}
            <details className="pt-3 border-t border-slate-100 space-y-3">
              <summary className="text-xs font-semibold text-slate-700 cursor-pointer">
                Opsi Cadangan: Koneksi WiFi (Tanpa Kabel ke PC)
              </summary>

              <div className="pt-2 space-y-3">
                {/* Pairing lewat kode 6 digit di layar LCD alat */}
                <form onSubmit={handlePairSubmit} className="space-y-2">
                  <label htmlFor="rfid-pair-code" className={labelClass}>
                    Hubungkan Alat (Kode 6 Digit di Layar Alat)
                  </label>
                  {pendingPair && !isDeviceOnline && (
                    <p className="text-[12px] font-semibold text-[#1E40AF]">
                      Alat terdeteksi di WiFi{pendingPair.ip ? ` (${pendingPair.ip})` : ''}. Masukkan 6 digit angka yang tampil di layar LCD.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <input
                      id="rfid-pair-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={pairCode}
                      onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Contoh: 482910"
                      className={`${inputClass} font-mono tracking-widest`}
                      autoComplete="off"
                    />
                    <button type="submit" disabled={pairing || status !== 'ready'} className={primaryBtn}>
                      {pairing ? 'Menghubungkan...' : 'Hubungkan'}
                    </button>
                  </div>
                </form>

                {/* Setup WiFi lewat kabel USB */}
                <form onSubmit={handleUsbSaveSettings} className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="rfid-usb-ssid" className="text-xs font-semibold text-slate-700">
                      Setel WiFi Alat via Kabel USB
                    </label>
                    {webSerialSupported && (
                      <button
                        type="button"
                        onClick={() => void handleUsbScanWifi()}
                        disabled={usbScanning || usbSaving}
                        className={secondaryBtn}
                      >
                        {usbScanning ? 'Memindai...' : 'Scan WiFi (USB)'}
                      </button>
                    )}
                  </div>
                  {!webSerialSupported ? (
                    <p className="text-[12px] text-slate-600 leading-relaxed">
                      Gunakan browser Chrome atau Edge di laptop bila ingin menyetel WiFi alat lewat kabel USB.
                    </p>
                  ) : (
                    <>
                      {usbNetworks.length > 0 && (
                        <div>
                          <label htmlFor="rfid-usb-ssid-select" className={labelClass}>
                            Pilih WiFi Terdeteksi (2.4 GHz)
                          </label>
                          <select
                            id="rfid-usb-ssid-select"
                            value={usbNetworks.some((n) => n.ssid === usbSsid) ? usbSsid : ''}
                            onChange={(e) => setUsbSsid(e.target.value)}
                            className={inputClass}
                          >
                            <option value="">Pilih WiFi dari hasil scan...</option>
                            {usbNetworks.map((n) => (
                              <option key={n.ssid} value={n.ssid}>
                                {n.ssid} ({n.rssi} dBm)
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label htmlFor="rfid-usb-ssid" className={labelClass}>
                          Nama WiFi (2.4 GHz)
                        </label>
                        <input
                          id="rfid-usb-ssid"
                          type="text"
                          value={usbSsid}
                          onChange={(e) => setUsbSsid(e.target.value)}
                          placeholder="Nama WiFi pabrik atau hotspot 2.4 GHz"
                          className={inputClass}
                          autoComplete="off"
                        />
                      </div>
                      <div>
                        <label htmlFor="rfid-usb-password" className={labelClass}>
                          Sandi WiFi
                        </label>
                        <input
                          id="rfid-usb-password"
                          type={showUsbPassword ? 'text' : 'password'}
                          value={usbPassword}
                          onChange={(e) => setUsbPassword(e.target.value)}
                          placeholder="Kosongkan bila WiFi tanpa sandi"
                          className={inputClass}
                          autoComplete="off"
                        />
                        <label className="mt-1.5 inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={showUsbPassword}
                            onChange={(e) => setShowUsbPassword(e.target.checked)}
                            className="w-4 h-4 accent-[#1E40AF]"
                          />
                          Tampilkan sandi
                        </label>
                      </div>
                      {usbMessage && (
                        <p className={`text-[12px] font-semibold ${usbMessage.ok ? 'text-[#1E40AF]' : 'text-[#991B1B]'}`}>
                          {usbMessage.text}
                        </p>
                      )}
                      <button type="submit" disabled={usbSaving || usbScanning || status !== 'ready'} className={primaryBtn}>
                        {usbSaving ? 'Menyimpan ke ESP32...' : 'Simpan WiFi & Hubungkan via USB'}
                      </button>
                    </>
                  )}
                </form>

                <ol className="pt-3 border-t border-slate-100 list-decimal pl-4 space-y-1 text-[12px] text-slate-700 leading-relaxed">
                  <li>
                    Tahan tombol Reconnect (GPIO 26) 3 detik. Sambungkan HP/laptop ke WiFi{' '}
                    <span className="font-mono font-semibold text-slate-900">{DEVICE_SETUP_SSID}</span> (sandi{' '}
                    <span className="font-mono font-semibold text-slate-900">{DEVICE_SETUP_PASSWORD}</span>), lalu buka{' '}
                    <span className="font-mono font-semibold text-slate-900">http://192.168.4.1</span>.
                  </li>
                  <li>
                    Pilih WiFi (2.4 GHz) dan isi sandinya, lalu Simpan.
                  </li>
                  <li>
                    Sambungkan kembali perangkat ini ke internet, lalu masukkan <strong>kode 6 digit</strong> yang tampil di layar LCD alat pada kolom di atas.
                  </li>
                </ol>

                {/* Jika layar alat menampilkan IP (DEFAULT_SERVER_URL belum terpasang di config.py) */}
                <form onSubmit={handleOpenDeviceLan} className="pt-3 border-t border-slate-100 space-y-2">
                  <label htmlFor="rfid-lan-ip" className={labelClass}>
                    Layar Alat Menampilkan IP (Belum Tahu Server)?
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="rfid-lan-ip"
                      type="text"
                      value={deviceLanIp}
                      onChange={(e) => setDeviceLanIp(e.target.value)}
                      placeholder="192.168.1.25"
                      className={`${inputClass} font-mono`}
                      autoComplete="off"
                    />
                    <button type="submit" className={secondaryBtn}>
                      Kirim Server
                    </button>
                  </div>
                  <button type="button" onClick={handleDownloadConfig} className={secondaryBtn}>
                    Unduh config.py Siap Pakai
                  </button>
                </form>

                {/* Token manual */}
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="text-xs font-semibold text-slate-700">
                    Token Alat Manual {device ? `(....${device.tokenHint})` : ''}
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Token otomatis terisi saat pairing 6 digit. Gunakan tombol ini hanya bila Anda ingin mengisi token secara manual.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleGenerateToken()}
                    disabled={generatingToken || status !== 'ready'}
                    className={secondaryBtn}
                  >
                    {generatingToken ? 'Membuat...' : device ? 'Ganti Token Manual' : 'Buat Token Manual'}
                  </button>

                  {newToken && (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <p className="font-semibold text-[#92400E]">
                        Token hanya ditampilkan sekali. Masukkan ke Pengaturan Lanjutan di setup alat sebelum menutup halaman ini.
                      </p>
                      <div>
                        <div className="text-[11px] text-slate-600">Alamat Server</div>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 min-w-0 break-all font-mono text-[12px] text-slate-900">
                            {newToken.serverUrl}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyText(newToken.serverUrl, 'Alamat server')}
                            className={secondaryBtn}
                          >
                            Salin
                          </button>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-600">Token Alat</div>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 min-w-0 break-all font-mono text-[12px] text-slate-900">
                            {newToken.token}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyText(newToken.token, 'Token alat')}
                            className={secondaryBtn}
                          >
                            Salin
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </details>
          </div>

          <form onSubmit={handleSimulate} className="px-4 sm:px-5 pb-5 pt-4 border-t border-slate-100 space-y-2">
            <label htmlFor="rfid-sim-uid" className={labelClass}>
              Simulasi Tap (tanpa alat)
            </label>
            <div className="flex gap-2">
              <input
                id="rfid-sim-uid"
                type="text"
                value={simUid}
                onChange={(e) => setSimUid(e.target.value)}
                placeholder="A3 4F 2B 11"
                className={`${inputClass} font-mono`}
                autoComplete="off"
              />
              <button type="submit" className={secondaryBtn}>
                Tap
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Daftar tag terdaftar */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 font-heading">
            Unit Bertag RFID{' '}
            {tags && <span className="font-normal text-slate-600 tabular-nums">({tags.length})</span>}
          </h2>
          <button type="button" onClick={() => void loadTags()} className={secondaryBtn}>
            Muat Ulang
          </button>
        </div>
        {tags === null ? (
          <SkeletonTable rows={4} cols={5} />
        ) : tags.length === 0 ? (
          <EmptyState
            title="Belum Ada Tag Terpasang"
            description="Pilih mode Daftarkan Tag, tap tag pada alat, lalu isi kode unit tool."
          />
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                  <tr>
                    <th className="py-2 px-4">UID TAG</th>
                    <th className="py-2 px-4">KODE UNIT</th>
                    <th className="py-2 px-4">TOOL</th>
                    <th className="py-2 px-4">STATUS</th>
                    <th className="py-2 px-4 text-right">SISA UMUR</th>
                    <th className="py-2 px-4 text-right">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tags.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="py-2 px-4 font-mono text-slate-900">{t.rfidUid}</td>
                      <td className="py-2 px-4 font-mono font-semibold">
                        <Link href={`/scan-tool?code=${encodeURIComponent(t.unitCode)}`} className="text-[#1E40AF] hover:underline">
                          {t.unitCode}
                        </Link>
                      </td>
                      <td className="py-2 px-4 text-slate-800">
                        {t.tool.name} <span className="text-slate-600">({t.tool.code})</span>
                      </td>
                      <td className={`py-2 px-4 font-semibold ${unitStatusClass(t.status)}`}>{t.status}</td>
                      <td className="py-2 px-4 text-right tabular-nums text-slate-800">
                        {t.maxLifeMinutes > 0
                          ? `${t.remainingLifeMinutes.toLocaleString('id-ID')} / ${t.maxLifeMinutes.toLocaleString('id-ID')} mnt`
                          : `${t.remainingLifeMinutes.toLocaleString('id-ID')} mnt (Default 0)`}
                      </td>
                      <td className="py-2 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void handleUnregister(t)}
                          className="px-3 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-[#FEF2F2] rounded-md cursor-pointer"
                        >
                          Lepas Tag
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="md:hidden divide-y divide-slate-100">
              {tags.map((t) => (
                <li key={t.id} className="px-4 py-3 space-y-1 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900">{t.unitCode}</span>
                    <span className={`text-xs font-semibold ${unitStatusClass(t.status)}`}>{t.status}</span>
                  </div>
                  <div className="text-slate-700">{t.tool.name}</div>
                  <div className="font-mono text-xs text-slate-600">UID {t.rfidUid}</div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs tabular-nums text-slate-700">
                      {t.remainingLifeMinutes.toLocaleString('id-ID')} mnt tersisa
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleUnregister(t)}
                      className="min-h-[44px] px-3 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 rounded-md cursor-pointer"
                    >
                      Lepas Tag
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* Log tap sesi ini */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900 font-heading">Log Tap Sesi Ini</h2>
        </div>
        {tapLog.length === 0 ? (
          <p className="px-4 sm:px-5 py-4 text-xs text-slate-600">
            Belum ada transaksi atau penolakan dari tap RFID pada sesi ini. Riwayat permanen tersedia di menu Riwayat
            &amp; Laporan.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {tapLog.map((entry) => (
              <li key={entry.key} className="px-4 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 text-xs">
                <span className="tabular-nums text-slate-600 w-20 shrink-0">
                  {entry.at.toLocaleTimeString('id-ID')}
                </span>
                <span className="font-mono text-slate-900 w-32 shrink-0">{entry.uid}</span>
                <span className="text-slate-700 w-28 shrink-0">{RFID_MODE_LABELS[entry.mode]}</span>
                <span className={entry.ok ? 'text-slate-900' : 'text-[#991B1B] font-semibold'}>{entry.result}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface UnitActionPanelProps {
  unit: RfidUnitDetail;
  mode: RfidMode;
  submitting: boolean;
  employeeOptions: ResponsiveSelectOption[];
  borrowerId: string;
  onBorrowerChange: (v: string) => void;
  expectedReturn: string;
  onExpectedReturnChange: (v: string) => void;
  loanNotes: string;
  onLoanNotesChange: (v: string) => void;
  usedMinutes: string;
  isUnused: boolean;
  onUsedMinutesChange: (v: string) => void;
  onIsUnusedChange: (v: boolean) => void;
  returnCondition: string;
  onReturnConditionChange: (v: string) => void;
  returnNotes: string;
  onReturnNotesChange: (v: string) => void;
  onCheckout: () => void;
  onCheckin: () => void;
}

function UnitActionPanel(props: UnitActionPanelProps) {
  const { unit, mode, submitting } = props;
  const activeLoan = unit.loanItems[0];
  const holder = activeLoan?.currentHolder || activeLoan?.loanTransaction.employee || null;
  const lifePct = unit.maxLifeMinutes > 0 ? Math.round((unit.remainingLifeMinutes / unit.maxLifeMinutes) * 100) : 0;

  const canCheckout = mode === 'checkout' && unit.status === 'TERSEDIA';
  const canCheckin = mode === 'checkin' && Boolean(activeLoan);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="space-y-0.5">
          <div className="text-[11px] text-slate-600">Unit Tool</div>
          <div className="font-mono font-bold text-slate-900">
            {unit.unitCode} <span className={`font-sans font-semibold ${unitStatusClass(unit.status)}`}>{unit.status}</span>
          </div>
          <div className="text-slate-800">
            {unit.tool.name} ({unit.tool.code}) · Rak {unit.tool.location}
          </div>
          <div className="tabular-nums text-slate-700">
            {unit.maxLifeMinutes > 0
              ? `Sisa umur ${unit.remainingLifeMinutes.toLocaleString('id-ID')} / ${unit.maxLifeMinutes.toLocaleString('id-ID')} mnt (${lifePct}%)`
              : `Akumulasi pemakaian ${unit.remainingLifeMinutes.toLocaleString('id-ID')} mnt (Default 0)`}
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="text-[11px] text-slate-600">Pemegang Saat Ini</div>
          {holder ? (
            <>
              <div className="font-semibold text-slate-900">{holder.name}</div>
              <div className="font-mono text-slate-700">{holder.nik}</div>
              <div className="text-slate-700">{activeLoan?.loanTransaction.transactionNumber}</div>
            </>
          ) : (
            <div className="text-slate-800">Tersimpan di Tool Room</div>
          )}
        </div>
      </div>

      {mode === 'checkout' && !canCheckout && (
        <p className="pt-3 border-t border-slate-100 text-xs font-semibold text-[#991B1B]">
          Unit berstatus {unit.status} dan tidak dapat dipinjam.
        </p>
      )}
      {mode === 'checkin' && !canCheckin && (
        <p className="pt-3 border-t border-slate-100 text-xs font-semibold text-[#991B1B]">
          Unit ini tidak sedang dipinjam.
        </p>
      )}

      {canCheckout && (
        <form
          className="pt-4 border-t border-slate-100 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            props.onCheckout();
          }}
        >
          <div>
            <span className={labelClass}>Karyawan Peminjam</span>
            <ResponsiveSelect
              value={props.borrowerId}
              onChange={props.onBorrowerChange}
              options={props.employeeOptions}
              placeholder="Pilih karyawan peminjam..."
              searchable
              searchPlaceholder="Cari nama, NIK, atau departemen..."
              ariaLabel="Karyawan peminjam"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="rfid-due" className={labelClass}>
                Tenggat Pengembalian
              </label>
              <input
                id="rfid-due"
                type="datetime-local"
                value={props.expectedReturn}
                onChange={(e) => props.onExpectedReturnChange(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="rfid-loan-notes" className={labelClass}>
                Catatan (opsional)
              </label>
              <input
                id="rfid-loan-notes"
                type="text"
                value={props.loanNotes}
                onChange={(e) => props.onLoanNotesChange(e.target.value)}
                placeholder="Contoh: Mesin Milling 2"
                className={inputClass}
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button type="submit" disabled={submitting} className={primaryBtn}>
              {submitting ? 'Mencatat...' : 'Catat Peminjaman'}
            </button>
          </div>
        </form>
      )}

      {canCheckin && (
        <form
          className="pt-4 border-t border-slate-100 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            props.onCheckin();
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <UsageTimeWindowInput
                compact
                usedMinutes={props.usedMinutes}
                isUnused={props.isUnused}
                onUsedMinutesChange={props.onUsedMinutesChange}
                onIsUnusedChange={props.onIsUnusedChange}
              />
            </div>
            <div>
              <span className={labelClass}>Kondisi Unit</span>
              <div role="radiogroup" aria-label="Kondisi unit" className="grid grid-cols-2 gap-2">
                {RETURN_CONDITIONS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    role="radio"
                    aria-checked={props.returnCondition === c.value}
                    onClick={() => props.onReturnConditionChange(c.value)}
                    className={`min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold rounded-md border cursor-pointer ${
                      props.returnCondition === c.value
                        ? 'bg-[#1E40AF] border-[#1E40AF] text-white'
                        : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div>
            <label htmlFor="rfid-return-notes" className={labelClass}>
              Catatan Kondisi (opsional)
            </label>
            <input
              id="rfid-return-notes"
              type="text"
              value={props.returnNotes}
              onChange={(e) => props.onReturnNotesChange(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="flex justify-end">
            <button type="submit" disabled={submitting} className={primaryBtn}>
              {submitting ? 'Mencatat...' : 'Catat Pengembalian'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function RfidPage() {
  return (
    <AppShell>
      <RfidStation />
    </AppShell>
  );
}
