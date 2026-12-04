'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useRfidMqtt, type RfidMqttStatus } from '@/hooks/useRfidMqtt';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import {
  RFID_MODES,
  RFID_MODE_LABELS,
  type RfidDeviceMessage,
  type RfidMode,
  type RfidScanEvent,
} from '@/lib/rfid';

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

function describeMqttStatus(
  status: RfidMqttStatus,
  espActive: boolean,
  lastDeviceId: string | null
): { label: string; className: string } {
  if (status === 'connecting') {
    return { label: 'Menghubungkan MQTT...', className: 'text-[#92400E]' };
  }
  if (status === 'error') {
    return { label: 'MQTT Terputus / Error', className: 'text-[#991B1B]' };
  }
  if (status === 'disconnected') {
    return { label: 'MQTT Offline', className: 'text-slate-600' };
  }
  const devLabel = lastDeviceId ? ` · ${lastDeviceId}` : '';
  return espActive
    ? { label: `MQTT Connected · ESP32 Scan Aktif${devLabel}`, className: 'text-[#1E40AF]' }
    : { label: `MQTT Connected · ESP32 Standby${devLabel}`, className: 'text-[#1E40AF]' };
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

function RfidStation() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();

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

  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [tags, setTags] = useState<RegisteredTag[] | null>(null);
  const [tapLog, setTapLog] = useState<TapLogEntry[]>([]);
  const logKeyRef = useRef(0);

  const sendRef = useRef<(message: RfidDeviceMessage) => Promise<boolean>>(async () => false);
  // Tap yang sedang ditangani + balasan terakhir ke alat. Tap ulang tag yang sama (mode sama)
  // tidak boleh mereset form yang sedang diisi admin; cukup kirim ulang balasan terakhir.
  const activeTapRef = useRef<{ uid: string; mode: RfidMode } | null>(null);
  const lastReplyRef = useRef<{ uid: string; message: RfidDeviceMessage } | null>(null);

  const appendLog = useCallback((entry: Omit<TapLogEntry, 'key' | 'at'>) => {
    logKeyRef.current += 1;
    const key = logKeyRef.current;
    setTapLog((prev) => [{ ...entry, key, at: new Date() }, ...prev].slice(0, 30));
  }, []);

  const replyToDevice = useCallback(
    (uid: string, ok: boolean, tool: string, msg: string, pendingFlag = false) => {
      const message: RfidDeviceMessage = { uid, ok, tool, msg, ...(pendingFlag ? { pending: true as const } : {}) };
      lastReplyRef.current = { uid, message };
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
        if (last && last.uid === event.uid) void sendRef.current(last.message);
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

  const {
    config: mqttConfig,
    updateConfig: updateMqttConfig,
    status: mqttStatus,
    statusText: mqttStatusText,
    espActive,
    lastDeviceId,
    connect: connectMqtt,
    disconnect: disconnectMqtt,
    send,
  } = useRfidMqtt(handleScan);

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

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
    if (mqttStatus === 'connected') void send({ set_mode: next });
  };

  const clearPending = () => {
    lookupSeqRef.current += 1;
    activeTapRef.current = null;
    setPending(null);
    setLookup(null);
  };

  const handleSyncModeToEsp = async () => {
    const ok = await send({ set_mode: modeRef.current });
    if (ok) {
      showToast(`Mode ${RFID_MODE_LABELS[modeRef.current]} dikirim ke ESP32.`, 'success');
    } else {
      showToast('MQTT belum terhubung. Klik Connect MQTT terlebih dahulu.', 'error');
    }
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

  const mqttInfo = describeMqttStatus(mqttStatus, espActive, lastDeviceId);
  const isMqttConnected = mqttStatus === 'connected';

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 font-heading">Stasiun RFID</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Hubungkan alat ESP32 (Lolin32 Lite + MFRC522) via WiFi MQTT untuk daftar tag, pinjam, dan kembali.
          </p>
        </div>
        <div className="text-xs text-slate-600 sm:text-right">
          Status: <span className={`font-semibold ${mqttInfo.className}`}>{mqttInfo.label}</span>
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
                  isMqttConnected
                    ? `Mode ${RFID_MODE_LABELS[mode]}. Dekatkan tag pada pembaca MFRC522.`
                    : 'MQTT belum terhubung. Klik Connect MQTT di panel Koneksi WiFi / MQTT ESP32.'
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

        {/* Kolom kanan: koneksi WiFi / MQTT ESP32 */}
        <section className="bg-white border border-slate-200 rounded-lg">
          <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 rounded-t-lg">
            <h2 className="text-sm font-bold text-slate-900 font-heading">Koneksi WiFi / MQTT ESP32</h2>
          </div>
          <div className="p-4 sm:p-5 space-y-3 text-xs">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-slate-600">Status</dt>
              <dd className={`font-semibold ${mqttInfo.className}`}>{mqttInfo.label}</dd>
              <dt className="text-slate-600">Mode Web</dt>
              <dd className="text-slate-900">{RFID_MODE_LABELS[mode]}</dd>
            </dl>

            <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="mqtt-host" className={labelClass}>
                  MQTT Broker (WebSocket Host)
                </label>
                <input
                  id="mqtt-host"
                  type="text"
                  value={mqttConfig.host}
                  onChange={(e) => updateMqttConfig({ host: e.target.value })}
                  className={inputClass}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-port" className={labelClass}>
                  Port WebSocket
                </label>
                <input
                  id="mqtt-port"
                  type="number"
                  value={mqttConfig.port}
                  onChange={(e) =>
                    updateMqttConfig({ port: parseInt(e.target.value, 10) || 8084 })
                  }
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="mqtt-topic-sub" className={labelClass}>
                  Topic Scan (ESP32 → Web)
                </label>
                <input
                  id="mqtt-topic-sub"
                  type="text"
                  value={mqttConfig.topicSub}
                  onChange={(e) => updateMqttConfig({ topicSub: e.target.value })}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-topic-pub" className={labelClass}>
                  Topic Response (Web → ESP32)
                </label>
                <input
                  id="mqtt-topic-pub"
                  type="text"
                  value={mqttConfig.topicPub}
                  onChange={(e) => updateMqttConfig({ topicPub: e.target.value })}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-client-id" className={labelClass}>
                  Client ID Web
                </label>
                <input
                  id="mqtt-client-id"
                  type="text"
                  value={mqttConfig.clientId}
                  onChange={(e) => updateMqttConfig({ clientId: e.target.value })}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="mqtt-ssl" className={labelClass}>
                  Mode SSL (WSS)
                </label>
                <select
                  id="mqtt-ssl"
                  value={mqttConfig.useSsl ? 'true' : 'false'}
                  onChange={(e) => {
                    const nextSsl = e.target.value === 'true';
                    updateMqttConfig({
                      useSsl: nextSsl,
                      port: nextSsl ? 8084 : 8083,
                    });
                  }}
                  className={inputClass}
                >
                  <option value="false">WS (Port 8083 / 9001 lokal)</option>
                  <option value="true">WSS (Port 8084 HTTPS)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void connectMqtt()}
                disabled={mqttStatus === 'connecting'}
                className={primaryBtn}
              >
                {mqttStatus === 'connecting' ? 'Menghubungkan...' : 'Connect MQTT'}
              </button>
              <button
                type="button"
                onClick={disconnectMqtt}
                disabled={mqttStatus === 'disconnected'}
                className={secondaryBtn}
              >
                Disconnect
              </button>
              <button
                type="button"
                onClick={() => void handleSyncModeToEsp()}
                disabled={!isMqttConnected}
                className={secondaryBtn}
              >
                Sync Mode ke ESP32
              </button>
            </div>

            <div
              className={`px-3 py-2 rounded-md border text-[12px] font-medium ${
                mqttStatus === 'error'
                  ? 'bg-red-50 border-red-200 text-[#991B1B]'
                  : mqttStatus === 'connected'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {mqttStatusText}
            </div>

            <p className="text-[11px] text-slate-600 leading-relaxed">
              * ESP32 (`thonny_esp32`) terhubung otomatis ke broker MQTT yang sama (default{' '}
              <span className="font-mono font-semibold text-slate-800">broker.emqx.io</span>). Untuk akses HTTPS
              production gunakan <strong>WSS port 8084</strong>; untuk HTTP lokal gunakan <strong>WS port 8083</strong>{' '}
              atau Mosquitto lokal port <strong>9001</strong>.
            </p>
          </div>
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
