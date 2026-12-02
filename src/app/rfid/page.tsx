'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { ResponsiveSelect, type ResponsiveSelectOption } from '@/components/ui/ResponsiveSelect';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import {
  useRfidMqtt,
  type RfidDeviceState,
  type RfidMqttConfig,
  type RfidMqttStatus,
} from '@/hooks/useRfidMqtt';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import {
  DEFAULT_RFID_MQTT_URL,
  DEFAULT_RFID_TOPIC_RESPONSE,
  DEFAULT_RFID_TOPIC_SCAN,
  RFID_BROKER_PRESETS,
  RFID_MODES,
  RFID_MODE_LABELS,
  buildEsp32MqttConfigSnippet,
  buildRfidResponsePayload,
  buildUniqueRfidTopics,
  hasBrokerPlaceholder,
  buildRfidSetModePayload,
  normalizeRfidUid,
  type RfidMode,
  type RfidScanEvent,
} from '@/lib/rfid';

const CONFIG_STORAGE_KEY = 'ypti_rfid_mqtt_config';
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

function readStoredConfig(): RfidMqttConfig {
  const fallback: RfidMqttConfig = {
    url: DEFAULT_RFID_MQTT_URL,
    topicScan: DEFAULT_RFID_TOPIC_SCAN,
    topicResponse: DEFAULT_RFID_TOPIC_RESPONSE,
    username: '',
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<RfidMqttConfig>;
    return {
      url: typeof parsed.url === 'string' && parsed.url ? parsed.url : fallback.url,
      topicScan: typeof parsed.topicScan === 'string' && parsed.topicScan ? parsed.topicScan : fallback.topicScan,
      topicResponse:
        typeof parsed.topicResponse === 'string' && parsed.topicResponse
          ? parsed.topicResponse
          : fallback.topicResponse,
      username: typeof parsed.username === 'string' ? parsed.username : '',
    };
  } catch {
    return fallback;
  }
}

function findPresetId(url: string): string {
  const exact = RFID_BROKER_PRESETS.find((p) => p.webUrl === url);
  if (exact) return exact.id;
  try {
    const { hostname, protocol } = new URL(url);
    if (/\.hivemq\.cloud$/i.test(hostname)) return 'hivemq-cloud';
    if (protocol === 'ws:' && !/emqx|hivemq/i.test(hostname)) return 'mosquitto-lan';
  } catch {
    // URL belum lengkap saat diketik
  }
  return 'custom';
}

function describeDevice(
  brokerConnected: boolean,
  device: RfidDeviceState | null
): { label: string; className: string } {
  if (!brokerConnected) return { label: 'Belum terhubung ke broker', className: 'text-slate-600' };
  if (!device) return { label: 'Belum terdeteksi', className: 'text-[#92400E]' };
  if (!device.online) {
    return { label: `Offline${device.deviceId ? ` (${device.deviceId})` : ''}`, className: 'text-[#991B1B]' };
  }
  const parts = [device.deviceId, device.ip].filter(Boolean).join(' · ');
  return { label: `Online${parts ? ` · ${parts}` : ''}`, className: 'text-[#1E40AF]' };
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  window.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

const STATUS_TEXT: Record<RfidMqttStatus, { label: string; className: string }> = {
  idle: { label: 'Belum terhubung', className: 'text-slate-600' },
  connecting: { label: 'Menghubungkan...', className: 'text-slate-700' },
  connected: { label: 'Terhubung', className: 'text-[#1E40AF]' },
  reconnecting: { label: 'Menyambung ulang...', className: 'text-[#92400E]' },
  error: { label: 'Gagal terhubung', className: 'text-[#991B1B]' },
};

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

function RfidStation() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [config, setConfig] = useState<RfidMqttConfig>(readStoredConfig);
  const [mqttPassword, setMqttPassword] = useState('');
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
  const [returnCondition, setReturnCondition] = useState<string>('BAIK');
  const [returnNotes, setReturnNotes] = useState('');

  const [simUid, setSimUid] = useState('');
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [tags, setTags] = useState<RegisteredTag[] | null>(null);
  const [tapLog, setTapLog] = useState<TapLogEntry[]>([]);
  const logKeyRef = useRef(0);

  const publishRef = useRef<(payload: string) => boolean>(() => false);
  // Tap yang sedang ditangani + balasan terakhir ke alat. Tap ulang tag yang sama (mode sama)
  // tidak boleh mereset form yang sedang diisi admin; cukup kirim ulang balasan terakhir.
  const activeTapRef = useRef<{ uid: string; mode: RfidMode } | null>(null);
  const lastReplyRef = useRef<{ uid: string; payload: string } | null>(null);

  const appendLog = useCallback((entry: Omit<TapLogEntry, 'key' | 'at'>) => {
    logKeyRef.current += 1;
    const key = logKeyRef.current;
    setTapLog((prev) => [{ ...entry, key, at: new Date() }, ...prev].slice(0, 30));
  }, []);

  const replyToDevice = useCallback(
    (uid: string, ok: boolean, tool: string, msg: string, pending = false) => {
      const payload = buildRfidResponsePayload({ uid, ok, tool, msg, pending });
      lastReplyRef.current = { uid, payload };
      publishRef.current(payload);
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
        if (last && last.uid === event.uid) publishRef.current(last.payload);
        return;
      }

      if (event.mode && event.mode !== modeRef.current) {
        modeRef.current = event.mode;
        setMode(event.mode);
      }

      activeTapRef.current = { uid: event.uid, mode: effectiveMode };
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

  const { status, errorText, device, connect, disconnect, publish } = useRfidMqtt(handleScan);

  useEffect(() => {
    publishRef.current = publish;
  }, [publish]);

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
    publish(buildRfidSetModePayload(next));
  };

  const clearPending = () => {
    lookupSeqRef.current += 1;
    activeTapRef.current = null;
    setPending(null);
    setLookup(null);
  };

  const handleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasBrokerPlaceholder(config.url)) {
      showToast('Ganti bagian ISI-... pada URL broker dengan alamat broker yang sebenarnya.', 'error');
      return;
    }
    const clean: RfidMqttConfig = {
      url: config.url.trim(),
      topicScan: config.topicScan.trim(),
      topicResponse: config.topicResponse.trim(),
      username: config.username?.trim() || '',
    };
    try {
      window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // penyimpanan lokal opsional
    }
    void connect({ ...clean, password: mqttPassword });
  };

  const deviceSnippet = hasBrokerPlaceholder(config.url)
    ? null
    : buildEsp32MqttConfigSnippet({
        url: config.url.trim(),
        topicScan: config.topicScan,
        topicResponse: config.topicResponse,
        username: config.username,
      });

  const handleGenerateTopics = () => {
    setConfig((c) => ({ ...c, ...buildUniqueRfidTopics(randomHex(3)) }));
    showToast('Topic unik dibuat. Tekan Hubungkan, lalu salin pengaturan alat ke config.py.', 'success');
  };

  const handleCopySnippet = async () => {
    if (!deviceSnippet) return;
    try {
      await navigator.clipboard.writeText(deviceSnippet);
      showToast('Pengaturan alat disalin. Tempel ke bagian MQTT di config.py.', 'success');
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
    const minutes = Number(usedMinutes);
    if (usedMinutes.trim() === '' || !Number.isInteger(minutes) || minutes < 0) {
      showToast('Isi durasi pemakaian dalam menit (bilangan bulat, 0 bila belum dipakai).', 'error');
      return;
    }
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
              usedMinutes: minutes,
              isUnused: minutes === 0,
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

  const statusInfo = STATUS_TEXT[status];
  const isConnected = status === 'connected' || status === 'reconnecting';
  const deviceInfo = describeDevice(status === 'connected', device);
  const presetId = findPresetId(config.url);
  const activePreset = RFID_BROKER_PRESETS.find((p) => p.id === presetId);

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 font-heading">Stasiun RFID</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Tap tag RFID pada alat ESP32 (MFRC522) untuk pinjam, kembali, atau memasangkan tag ke unit tool.
          </p>
        </div>
        <div className="text-xs text-slate-600 space-y-0.5 sm:text-right">
          <div>
            Broker: <span className={`font-semibold ${statusInfo.className}`}>{statusInfo.label}</span>
          </div>
          <div>
            Alat: <span className={`font-semibold ${deviceInfo.className}`}>{deviceInfo.label}</span>
          </div>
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
                  isConnected
                    ? `Mode ${RFID_MODE_LABELS[mode]}. Dekatkan tag pada pembaca MFRC522.`
                    : 'Hubungkan ke broker MQTT di panel kanan, atau gunakan simulasi tap untuk uji coba tanpa alat.'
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
                      onUsedMinutesChange={setUsedMinutes}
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

        {/* Kolom kanan: koneksi broker + simulasi */}
        <section className="bg-white border border-slate-200 rounded-lg">
          <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 rounded-t-lg">
            <h2 className="text-sm font-bold text-slate-900 font-heading">Koneksi Alat (MQTT)</h2>
          </div>
          <form onSubmit={handleConnect} className="p-4 sm:p-5 space-y-3">
            <div>
              <label htmlFor="mqtt-preset" className={labelClass}>
                Pilihan Broker
              </label>
              <select
                id="mqtt-preset"
                value={presetId}
                onChange={(e) => {
                  const preset = RFID_BROKER_PRESETS.find((p) => p.id === e.target.value);
                  if (preset) setConfig((c) => ({ ...c, url: preset.webUrl }));
                }}
                className={inputClass}
              >
                {RFID_BROKER_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">Alamat Lain (isi manual)</option>
              </select>
              {activePreset && <p className="mt-1 text-[12px] text-slate-600 leading-relaxed">{activePreset.note}</p>}
            </div>
            <div>
              <label htmlFor="mqtt-url" className={labelClass}>
                URL Broker WebSocket
              </label>
              <input
                id="mqtt-url"
                type="text"
                value={config.url}
                onChange={(e) => setConfig((c) => ({ ...c, url: e.target.value }))}
                className={`${inputClass} font-mono`}
                autoComplete="off"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
              <div>
                <label htmlFor="mqtt-topic-scan" className={labelClass}>
                  Topic Scan (dari alat)
                </label>
                <input
                  id="mqtt-topic-scan"
                  type="text"
                  value={config.topicScan}
                  onChange={(e) => setConfig((c) => ({ ...c, topicScan: e.target.value }))}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-topic-resp" className={labelClass}>
                  Topic Balasan (ke alat)
                </label>
                <input
                  id="mqtt-topic-resp"
                  type="text"
                  value={config.topicResponse}
                  onChange={(e) => setConfig((c) => ({ ...c, topicResponse: e.target.value }))}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-user" className={labelClass}>
                  Username (opsional)
                </label>
                <input
                  id="mqtt-user"
                  type="text"
                  value={config.username || ''}
                  onChange={(e) => setConfig((c) => ({ ...c, username: e.target.value }))}
                  className={inputClass}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-pass" className={labelClass}>
                  Password (opsional, tidak disimpan)
                </label>
                <input
                  id="mqtt-pass"
                  type="password"
                  value={mqttPassword}
                  onChange={(e) => setMqttPassword(e.target.value)}
                  className={inputClass}
                  autoComplete="off"
                />
              </div>
            </div>

            <button type="button" onClick={handleGenerateTopics} className={secondaryBtn}>
              Buat Topic Unik
            </button>

            <div className="text-xs text-slate-700">
              Status: <span className={`font-semibold ${statusInfo.className}`}>{statusInfo.label}</span>
              {errorText && <span className="block mt-1 text-[#991B1B]">{errorText}</span>}
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={status === 'connecting'} className={primaryBtn}>
                {isConnected ? 'Hubungkan Ulang' : 'Hubungkan'}
              </button>
              {status !== 'idle' && (
                <button type="button" onClick={disconnect} className={secondaryBtn}>
                  Putuskan
                </button>
              )}
            </div>
          </form>

          <div className="px-4 sm:px-5 pb-4 pt-4 border-t border-slate-100 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900">Pengaturan untuk config.py Alat</h3>
              <button
                type="button"
                onClick={() => void handleCopySnippet()}
                disabled={!deviceSnippet}
                className={secondaryBtn}
              >
                Salin
              </button>
            </div>
            {deviceSnippet ? (
              <pre className="text-[12px] leading-relaxed font-mono text-slate-900 bg-slate-50 px-3 py-2 overflow-x-auto whitespace-pre">
                {deviceSnippet}
              </pre>
            ) : (
              <p className="text-[12px] text-[#92400E]">
                Lengkapi URL broker dan topic terlebih dahulu agar pengaturan alat dapat dibuat.
              </p>
            )}
            <p className="text-[12px] text-slate-600 leading-relaxed">
              Ganti baris MQTT di <span className="font-mono">config.py</span> dengan teks ini. Alat dan halaman ini
              harus memakai broker dan topic yang sama. Password broker tidak ikut disalin.
            </p>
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
                        {t.remainingLifeMinutes.toLocaleString('id-ID')} / {t.maxLifeMinutes.toLocaleString('id-ID')} mnt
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
  onUsedMinutesChange: (v: string) => void;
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
            Sisa umur {unit.remainingLifeMinutes.toLocaleString('id-ID')} / {unit.maxLifeMinutes.toLocaleString('id-ID')} mnt ({lifePct}%)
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
              <label htmlFor="rfid-used-min" className={labelClass}>
                Durasi Pemakaian (menit)
              </label>
              <input
                id="rfid-used-min"
                type="number"
                min={0}
                inputMode="numeric"
                value={props.usedMinutes}
                onChange={(e) => props.onUsedMinutesChange(e.target.value)}
                placeholder="0 bila belum dipakai"
                className={`${inputClass} tabular-nums`}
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
