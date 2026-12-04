'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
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
import { isUserBarcode, parseUserBarcodeNik } from '@/lib/user-barcode';
import {
  RFID_MODES,
  RFID_MODE_LABELS,
  isRfidMode,
  normalizeRfidUid,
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

interface RfidLoanItemRecord {
  id: string;
  quantity: number;
  returnedQuantity: number;
  status: string;
  tool?: { id: string; code: string; name: string; location: string; unit: string; isConsumable: boolean } | null;
  inventory?: { id: string; code: string; name: string; location: string; unit: string } | null;
  toolUnit?: {
    id: string;
    unitCode: string;
    status: string;
    remainingLifeMinutes: number;
    maxLifeMinutes: number;
  } | null;
  currentHolder?: HolderInfo | null;
}

interface RfidEmployeeDetail {
  id: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  rfidUid: string | null;
  name: string;
  role?: string | null;
  department: string;
  shift?: string | null;
  phone?: string | null;
  status: string;
  loans: Array<{
    id: string;
    transactionNumber: string;
    loanDate: string;
    expectedReturnDate: string;
    status: string;
    items: RfidLoanItemRecord[];
  }>;
  heldItems: Array<
    RfidLoanItemRecord & {
      loanTransaction: {
        id: string;
        transactionNumber: string;
        loanDate: string;
        expectedReturnDate: string;
        status: string;
        employeeId: string;
        employee: HolderInfo;
      };
    }
  >;
  loanRequests?: Array<{
    id: string;
    requestNumber: string;
    status: string;
  }>;
}

interface BorrowedReturnChoice {
  loanTransactionId: string;
  transactionNumber: string;
  loanItemId: string;
  itemCode: string;
  itemName: string;
  unitCode: string | null;
  remainingQty: number;
  remainingLifeMinutes: number | null;
  maxLifeMinutes: number | null;
  sourceLabel: string;
}

interface ScannedToolUnitChoice {
  id: string;
  unitCode: string;
  status: string;
  remainingLifeMinutes: number;
  maxLifeMinutes: number;
  tool: {
    id: string;
    code: string;
    name: string;
    location: string;
    unit: string;
    status: string;
    availableStock: number;
  };
}

interface RegisteredOperatorCard {
  id: string;
  nik: string;
  employeeCode?: string | null;
  name: string;
  department: string;
  shift?: string | null;
  status: string;
  rfidUid: string;
  _count?: { loans: number };
}

interface EmployeeOption {
  id: string;
  nik?: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  rfidUid?: string | null;
  name: string;
  department: string;
  shift?: string | null;
  status: string;
}

interface PendingTap {
  uid: string;
  mode: RfidMode;
  deviceId: string | null;
}

type LookupState =
  | { kind: 'loading' }
  | { kind: 'found'; employee: RfidEmployeeDetail }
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

function collectOperatorReturnChoices(emp: RfidEmployeeDetail): BorrowedReturnChoice[] {
  const seenItemIds = new Set<string>();
  const choices: BorrowedReturnChoice[] = [];

  for (const loan of emp.loans || []) {
    for (const item of loan.items || []) {
      const remainingQty = item.quantity - item.returnedQuantity;
      if (remainingQty <= 0 || item.status === 'SELESAI') continue;
      if (item.currentHolder && item.currentHolder.id !== emp.id) continue;
      seenItemIds.add(item.id);
      choices.push({
        loanTransactionId: loan.id,
        transactionNumber: loan.transactionNumber,
        loanItemId: item.id,
        itemCode: item.tool?.code || item.inventory?.code || '-',
        itemName: item.tool?.name || item.inventory?.name || '-',
        unitCode: item.toolUnit?.unitCode ?? null,
        remainingQty,
        remainingLifeMinutes: item.toolUnit?.remainingLifeMinutes ?? null,
        maxLifeMinutes: item.toolUnit?.maxLifeMinutes ?? null,
        sourceLabel: 'Pinjaman Langsung',
      });
    }
  }

  for (const held of emp.heldItems || []) {
    if (seenItemIds.has(held.id)) continue;
    const remainingQty = held.quantity - held.returnedQuantity;
    if (remainingQty <= 0 || held.status === 'SELESAI') continue;
    choices.push({
      loanTransactionId: held.loanTransaction.id,
      transactionNumber: held.loanTransaction.transactionNumber,
      loanItemId: held.id,
      itemCode: held.tool?.code || held.inventory?.code || '-',
      itemName: held.tool?.name || held.inventory?.name || '-',
      unitCode: held.toolUnit?.unitCode ?? null,
      remainingQty,
      remainingLifeMinutes: held.toolUnit?.remainingLifeMinutes ?? null,
      maxLifeMinutes: held.toolUnit?.maxLifeMinutes ?? null,
      sourceLabel: `Oper Shift dari ${held.loanTransaction.employee.name}`,
    });
  }

  return choices;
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
  const searchParams = useSearchParams();

  const initialModeParam = searchParams.get('mode');
  const initialNikParam = searchParams.get('nik') || '';
  const initialUidParam = normalizeRfidUid(searchParams.get('uid'));
  const initialMode: RfidMode = isRfidMode(initialModeParam) ? initialModeParam : 'checkout';
  const lastForwardedUidRef = useRef<string | null>(null);

  const [mode, setMode] = useState<RfidMode>(initialMode);
  const modeRef = useRef<RfidMode>(initialMode);

  const [pending, setPending] = useState<PendingTap | null>(null);
  const [lookup, setLookup] = useState<LookupState | null>(null);
  const lookupSeqRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);

  // Register mode: pasangkan UID kartu RFID ke NIK operator
  const [registerNik, setRegisterNik] = useState(initialNikParam);

  // Checkout mode: kartu RFID = operator, barcode = tool unit(s)
  const [toolBarcodeInput, setToolBarcodeInput] = useState('');
  const [toolLookupBusy, setToolLookupBusy] = useState(false);
  const [checkoutUnits, setCheckoutUnits] = useState<ScannedToolUnitChoice[]>([]);
  const [expectedReturn, setExpectedReturn] = useState('');
  const [loanNotes, setLoanNotes] = useState('');

  // Checkin mode: kartu RFID = operator, barcode = tool yang dikembalikan
  const [selectedReturnItemId, setSelectedReturnItemId] = useState('');
  const [returnBarcodeInput, setReturnBarcodeInput] = useState('');
  const [usedMinutes, setUsedMinutes] = useState('');
  const [isUnused, setIsUnused] = useState(false);
  const [returnCondition, setReturnCondition] = useState<string>('BAIK');
  const [returnNotes, setReturnNotes] = useState('');

  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [availableToolUnits, setAvailableToolUnits] = useState<ScannedToolUnitChoice[]>([]);
  const [registeredCards, setRegisteredCards] = useState<RegisteredOperatorCard[] | null>(null);
  const [tapLog, setTapLog] = useState<TapLogEntry[]>([]);
  const logKeyRef = useRef(0);

  const sendRef = useRef<(message: RfidDeviceMessage) => Promise<boolean>>(async () => false);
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

  const loadRegisteredCards = useCallback(async () => {
    try {
      const res = await fetch('/api/rfid');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat daftar kartu RFID operator.', 'error');
        setRegisteredCards([]);
        return;
      }
      setRegisteredCards(Array.isArray(json.data) ? json.data : []);
    } catch {
      showToast('Gagal memuat daftar kartu RFID operator.', 'error');
      setRegisteredCards([]);
    }
  }, [showToast]);

  const loadAvailableToolUnits = useCallback(async () => {
    try {
      const res = await fetch('/api/tool-units?status=TERSEDIA');
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.data)) {
        setAvailableToolUnits(json.data as ScannedToolUnitChoice[]);
      }
    } catch {
      // abaikan
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/rfid')
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (active) setRegisteredCards(ok && Array.isArray(json.data) ? json.data : []);
      })
      .catch(() => {
        if (active) setRegisteredCards([]);
      });
    fetch('/api/employees?compact=1')
      .then((res) => res.json())
      .then((json) => {
        if (active && Array.isArray(json.data)) {
          setEmployees((json.data as EmployeeOption[]).filter((e) => e.status !== 'NONAKTIF'));
        }
      })
      .catch(() => undefined);
    fetch('/api/tool-units?status=TERSEDIA')
      .then((res) => res.json())
      .then((json) => {
        if (active && Array.isArray(json.data)) {
          setAvailableToolUnits(json.data as ScannedToolUnitChoice[]);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const resetForms = useCallback((preservePresetNik = false) => {
    if (!preservePresetNik) {
      setRegisterNik('');
    }
    setToolBarcodeInput('');
    setCheckoutUnits([]);
    setLoanNotes('');
    setSelectedReturnItemId('');
    setReturnBarcodeInput('');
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
      resetForms(effectiveMode === 'register' && Boolean(initialNikParam));
      setPending({ uid: event.uid, mode: effectiveMode, deviceId: event.deviceId });
      setLookup({ kind: 'loading' });

      let state: LookupState;
      try {
        const res = await fetch(`/api/rfid?uid=${encodeURIComponent(event.uid)}`);
        const json = await res.json().catch(() => ({}));
        if (res.status === 404) state = { kind: 'unregistered' };
        else if (!res.ok) state = { kind: 'error', message: json.error || 'Gagal memeriksa kartu RFID.' };
        else state = { kind: 'found', employee: json.data as RfidEmployeeDetail };
      } catch {
        state = { kind: 'error', message: 'Gagal menghubungi server.' };
      }
      if (lookupSeqRef.current !== seq) return;
      setLookup(state);

      if (state.kind === 'error') {
        activeTapRef.current = null;
        replyToDevice(event.uid, false, 'SERVER', 'Gagal Cek Data');
        appendLog({ uid: event.uid, mode: effectiveMode, result: state.message, ok: false });
        return;
      }

      if (effectiveMode === 'register') {
        if (state.kind === 'found') {
          setRegisterNik(state.employee.nik);
        }
        replyToDevice(
          event.uid,
          true,
          state.kind === 'found' ? state.employee.nik : 'KARTU BARU',
          'Pilih NIK di Web',
          true
        );
        return;
      }

      if (state.kind === 'unregistered') {
        replyToDevice(event.uid, false, 'UNKNOWN', 'Blm Terdaftar');
        appendLog({ uid: event.uid, mode: effectiveMode, result: 'Kartu RFID belum tertaut NIK', ok: false });
        return;
      }

      const emp = state.employee;
      if (emp.status === 'NONAKTIF') {
        replyToDevice(event.uid, false, emp.nik, 'Akun Nonaktif');
        appendLog({
          uid: event.uid,
          mode: effectiveMode,
          result: `${emp.name} (${emp.nik}): status NONAKTIF`,
          ok: false,
        });
        return;
      }

      if (effectiveMode === 'checkin') {
        const choices = collectOperatorReturnChoices(emp);
        if (choices.length === 0) {
          replyToDevice(event.uid, false, emp.nik, 'Tdk Ada Pinjaman');
          appendLog({
            uid: event.uid,
            mode: effectiveMode,
            result: `${emp.name} (${emp.nik}): tidak sedang meminjam barang`,
            ok: false,
          });
          return;
        }
        if (choices.length === 1) {
          setSelectedReturnItemId(choices[0].loanItemId);
        }
      }

      replyToDevice(
        event.uid,
        true,
        emp.nik,
        effectiveMode === 'checkout' ? 'Scan Tool Web' : 'Lanjut di Web',
        true
      );
    },
    [appendLog, initialNikParam, replyToDevice, resetForms]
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

  const handleScanRef = useRef(handleScan);
  useEffect(() => {
    handleScanRef.current = handleScan;
  }, [handleScan]);

  // Jika halaman /rfid dibuka lewat forward dari Beranda (/rfid?uid=...), langsung muat kartu RFID tersebut
  useEffect(() => {
    if (!initialUidParam || lastForwardedUidRef.current === initialUidParam) return;
    lastForwardedUidRef.current = initialUidParam;
    const timer = window.setTimeout(() => {
      void handleScanRef.current({
        uid: initialUidParam,
        mode: isRfidMode(initialModeParam) ? initialModeParam : null,
        deviceId: null,
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialModeParam, initialUidParam]);

  const handleAddToolBarcode = useCallback(
    async (rawCode: string) => {
      const clean = rawCode.trim().toUpperCase();
      if (!clean) return;
      if (isUserBarcode(clean)) {
        showToast('Barcode USR- adalah kartu user, bukan barcode tool.', 'error');
        return;
      }
      setToolLookupBusy(true);
      try {
        const res = await fetch(`/api/tool-units?code=${encodeURIComponent(clean)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.data) {
          showToast(json.error || `Barcode unit "${clean}" tidak ditemukan.`, 'error');
          return;
        }
        const unit = json.data as ScannedToolUnitChoice;
        if (!unit.tool || unit.tool.status !== 'AKTIF') {
          showToast(`Master tool untuk ${unit.unitCode} tidak aktif.`, 'error');
          return;
        }
        if (unit.status !== 'TERSEDIA') {
          showToast(`Unit ${unit.unitCode} berstatus ${unit.status} (tidak tersedia).`, 'error');
          return;
        }
        setCheckoutUnits((prev) => {
          if (prev.some((u) => u.id === unit.id)) {
            showToast(`Unit ${unit.unitCode} sudah ada dalam daftar pinjam.`, 'info');
            return prev;
          }
          const sameToolCount = prev.filter((u) => u.tool.id === unit.tool.id).length;
          if (sameToolCount + 1 > unit.tool.availableStock) {
            showToast(
              `Stok tersedia untuk ${unit.tool.name} hanya ${unit.tool.availableStock} ${unit.tool.unit}.`,
              'error'
            );
            return prev;
          }
          showToast(`Tool ${unit.unitCode} (${unit.tool.name}) ditambahkan.`, 'success');
          return [...prev, unit];
        });
        setToolBarcodeInput('');
      } catch {
        showToast('Gagal memeriksa barcode unit tool.', 'error');
      } finally {
        setToolLookupBusy(false);
      }
    },
    [showToast]
  );

  const handleSelectReturnByBarcode = useCallback(
    (rawCode: string, emp: RfidEmployeeDetail) => {
      const clean = rawCode.trim().toUpperCase();
      if (!clean) return;
      const choices = collectOperatorReturnChoices(emp);
      const matched = choices.find(
        (c) =>
          c.unitCode?.toUpperCase() === clean ||
          c.itemCode.toUpperCase() === clean ||
          c.transactionNumber.toUpperCase() === clean
      );
      if (!matched) {
        showToast(`Barcode "${clean}" tidak ditemukan di daftar pinjaman aktif ${emp.name}.`, 'error');
        return;
      }
      setSelectedReturnItemId(matched.loanItemId);
      setReturnBarcodeInput('');
      showToast(
        `Unit ${matched.unitCode || matched.itemCode} dipilih untuk dikembalikan.`,
        'success'
      );
    },
    [showToast]
  );

  // Scanner barcode USB:
  // - Mode Daftarkan Kartu -> scan USR- barcode mengisi NIK operator
  // - Mode Pinjam (setelah tap RFID operator) -> scan barcode unit tool (TOL-001-U01)
  // - Mode Kembali (setelah tap RFID operator) -> scan barcode unit tool untuk memilih item kembali
  useBarcodeScanner({
    enabled: Boolean(pending && lookup && lookup.kind !== 'loading' && lookup.kind !== 'error'),
    onScan: (code) => {
      if (pending?.mode === 'register') {
        const parsed = parseUserBarcodeNik(code);
        setRegisterNik(parsed ? parsed.nik : code.replace(/\D/g, '') || code);
        return;
      }
      if (pending?.mode === 'checkout' && lookup?.kind === 'found') {
        void handleAddToolBarcode(code);
        return;
      }
      if (pending?.mode === 'checkin' && lookup?.kind === 'found') {
        handleSelectReturnByBarcode(code, lookup.employee);
      }
    },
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
    const nikClean = registerNik.trim();
    if (!nikClean) {
      showToast('Pilih operator atau masukkan NIK 7 digit.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/rfid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'REGISTER', uid: pending.uid, nik: nikClean }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, nikClean, 'Gagal Daftar');
        appendLog({ uid: pending.uid, mode: 'register', result: json.error || 'Gagal mendaftarkan kartu', ok: false });
        showToast(json.error || 'Gagal mendaftarkan kartu RFID operator.', 'error');
        return;
      }
      const savedNik: string = json.data?.nik || nikClean;
      const savedName: string = json.data?.name || savedNik;
      replyToDevice(pending.uid, true, savedNik, 'NIK Terdaftar');
      appendLog({
        uid: pending.uid,
        mode: 'register',
        result: `Kartu tertaut ke ${savedName} (NIK ${savedNik})`,
        ok: true,
      });
      showToast(
        json.data?.previousNik
          ? `Kartu ${pending.uid} dipindahkan dari NIK ${json.data.previousNik} ke ${savedName} (${savedNik}).`
          : `Kartu ${pending.uid} terpasang ke ${savedName} (NIK ${savedNik}).`,
        'success'
      );
      clearPending();
      void loadRegisteredCards();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCheckout = async (emp: RfidEmployeeDetail) => {
    if (!pending) return;
    if (checkoutUnits.length === 0) {
      showToast('Scan barcode minimal 1 unit tool yang akan dipinjam.', 'error');
      return;
    }
    const due = new Date(expectedReturn);
    if (!expectedReturn || isNaN(due.getTime()) || due.getTime() <= Date.now()) {
      showToast('Tenggat pengembalian harus setelah waktu sekarang.', 'error');
      return;
    }

    // Kelompokkan unit berdasarkan tool.id sesuai kontrak POST /api/loans
    const unitsByTool = new Map<string, string[]>();
    for (const u of checkoutUnits) {
      const arr = unitsByTool.get(u.tool.id) || [];
      arr.push(u.id);
      unitsByTool.set(u.tool.id, arr);
    }
    const items = Array.from(unitsByTool.entries()).map(([toolId, unitIds]) => ({
      id: toolId,
      itemType: 'TOOL',
      quantity: unitIds.length,
      toolUnitId: unitIds[0],
      toolUnitIds: unitIds,
    }));

    setSubmitting(true);
    try {
      const res = await fetch('/api/loans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: emp.id,
          expectedReturnDate: due.toISOString(),
          purpose: 'Peminjaman via Stasiun RFID Operator + Barcode Tool',
          notes: loanNotes.trim() || undefined,
          items,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, emp.nik, 'Pinjam Gagal');
        appendLog({ uid: pending.uid, mode: 'checkout', result: json.error || 'Pinjam gagal', ok: false });
        showToast(json.error || 'Gagal mencatat peminjaman.', 'error');
        return;
      }
      const unitCodes = checkoutUnits.map((u) => u.unitCode).join(', ');
      replyToDevice(pending.uid, true, emp.nik, 'Pinjam OK');
      appendLog({
        uid: pending.uid,
        mode: 'checkout',
        result: `${emp.name} (${emp.nik}) meminjam ${unitCodes} (${json.data?.transactionNumber || 'LOAN'})`,
        ok: true,
      });
      showToast(
        `Peminjaman ${checkoutUnits.length} unit oleh ${emp.name} tercatat (${json.data?.transactionNumber || 'LOAN'}).`,
        'success'
      );
      invalidateDashboardSummaryCache();
      clearPending();
      void loadRegisteredCards();
      void loadAvailableToolUnits();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCheckin = async (emp: RfidEmployeeDetail) => {
    if (!pending) return;
    const choices = collectOperatorReturnChoices(emp);
    const chosen = choices.find((c) => c.loanItemId === selectedReturnItemId);
    if (!chosen) {
      showToast('Pilih atau scan barcode alat yang akan dikembalikan.', 'error');
      return;
    }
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
          loanTransactionId: chosen.loanTransactionId,
          condition: returnCondition,
          notes: returnNotes.trim() || 'Pengembalian via Stasiun RFID Operator + Barcode Tool',
          returnItems: [
            {
              loanItemId: chosen.loanItemId,
              quantity: chosen.remainingQty,
              condition: returnCondition,
              ...usagePayload,
            },
          ],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        replyToDevice(pending.uid, false, emp.nik, 'Kembali Gagal');
        appendLog({ uid: pending.uid, mode: 'checkin', result: json.error || 'Pengembalian gagal', ok: false });
        showToast(json.error || 'Gagal mencatat pengembalian.', 'error');
        return;
      }
      replyToDevice(pending.uid, true, emp.nik, 'Kembali OK');
      appendLog({
        uid: pending.uid,
        mode: 'checkin',
        result: `${emp.name} (${emp.nik}) mengembalikan ${chosen.unitCode || chosen.itemCode} (${returnCondition}, ${minutes} mnt)`,
        ok: true,
      });
      showToast(`Pengembalian ${chosen.unitCode || chosen.itemCode} tercatat.`, 'success');
      invalidateDashboardSummaryCache();
      clearPending();
      void loadRegisteredCards();
      void loadAvailableToolUnits();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnregister = async (card: RegisteredOperatorCard) => {
    const ok = await confirm({
      title: 'Lepas Kartu RFID Operator',
      message: `Lepas kartu RFID ${card.rfidUid} dari operator ${card.name} (NIK ${card.nik})? Kartu dapat didaftarkan ulang ke operator lain.`,
      confirmText: 'Lepas Kartu',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;
    try {
      const res = await fetch('/api/rfid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'UNREGISTER', employeeId: card.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal melepas kartu RFID.', 'error');
        return;
      }
      showToast(`Kartu dilepas dari operator ${card.name} (${card.nik}).`, 'success');
      void loadRegisteredCards();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    }
  };

  const employeeOptions: ResponsiveSelectOption[] = useMemo(
    () =>
      employees
        .filter((e): e is EmployeeOption & { nik: string } => Boolean(e.nik))
        .map((e) => ({
          value: e.nik,
          label: e.name,
          subLabel: `NIK ${e.nik} · ${e.department}${e.rfidUid ? ` · RFID ${e.rfidUid}` : ''}`,
          searchText: `${e.name} ${e.nik} ${e.employeeCode || ''} ${e.department} ${e.rfidUid || ''}`,
        })),
    [employees]
  );

  const availableToolUnitOptions: ResponsiveSelectOption[] = useMemo(
    () =>
      availableToolUnits
        .filter((u) => !checkoutUnits.some((picked) => picked.id === u.id))
        .map((u) => ({
          value: u.unitCode,
          label: `${u.unitCode} — ${u.tool.name}`,
          subLabel: `${u.tool.code} · Rak ${u.tool.location} · Sisa umur ${u.remainingLifeMinutes} mnt`,
          searchText: `${u.unitCode} ${u.tool.code} ${u.tool.name} ${u.tool.location}`,
        })),
    [availableToolUnits, checkoutUnits]
  );

  const mqttInfo = describeMqttStatus(mqttStatus, espActive, lastDeviceId);
  const isMqttConnected = mqttStatus === 'connected';

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 font-heading">Stasiun RFID Operator</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Tap kartu RFID operator (sinkron NIK karyawan) lewat ESP32 untuk identifikasi peminjam, lalu scan barcode unit tool untuk transaksi pinjam/kembali.
          </p>
        </div>
        <div className="text-xs text-slate-600 sm:text-right">
          Status: <span className={`font-semibold ${mqttInfo.className}`}>{mqttInfo.label}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Kolom kiri: mode + hasil tap kartu operator */}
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
                title="Menunggu Tap Kartu RFID Operator"
                description={
                  isMqttConnected
                    ? `Mode ${RFID_MODE_LABELS[mode]}. Dekatkan kartu RFID karyawan/operator ke pembaca MFRC522.`
                    : 'MQTT belum terhubung. Klik Connect MQTT di panel Koneksi WiFi / MQTT ESP32.'
                }
              />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-slate-600">
                      UID Kartu RFID {pending.deviceId ? `· ${pending.deviceId}` : ''}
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
                      <p className="font-semibold text-[#991B1B]">
                        Kartu RFID ini belum didaftarkan ke NIK operator mana pun.
                      </p>
                      <button type="button" onClick={() => changeMode('register')} className={secondaryBtn}>
                        Pindah ke Mode Daftarkan Kartu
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
                          Kartu saat ini terdaftar atas nama{' '}
                          <span className="font-semibold text-slate-900">{lookup.employee.name}</span>{' '}
                          (<span className="font-mono font-semibold text-slate-900">NIK {lookup.employee.nik}</span>).
                          Pilih operator lain bila ingin memindahkan kartu.
                        </p>
                      )}
                      <div>
                        <span className={labelClass}>Pilih Operator (NIK Karyawan)</span>
                        <ResponsiveSelect
                          value={registerNik}
                          onChange={setRegisterNik}
                          options={employeeOptions}
                          placeholder="Pilih operator berdasarkan nama atau NIK..."
                          searchable
                          searchPlaceholder="Cari nama, NIK 7 digit, atau departemen..."
                          ariaLabel="Pilih Operator NIK"
                        />
                      </div>
                      <div>
                        <label htmlFor="rfid-register-nik" className={labelClass}>
                          Atau Ketik / Scan NIK Operator Langsung
                        </label>
                        <input
                          id="rfid-register-nik"
                          type="text"
                          value={registerNik}
                          onChange={(e) => setRegisterNik(e.target.value.toUpperCase())}
                          placeholder="Contoh: 2600101 atau scan kartu USR-..."
                          className={`${inputClass} font-mono`}
                          autoComplete="off"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button type="submit" disabled={submitting} className={primaryBtn}>
                          {submitting ? 'Menyimpan...' : 'Pasangkan Kartu ke NIK'}
                        </button>
                      </div>
                    </form>
                  )}

                  {pending.mode !== 'register' && lookup.kind === 'found' && (
                    <OperatorActionPanel
                      employee={lookup.employee}
                      mode={pending.mode}
                      submitting={submitting}
                      toolBarcodeInput={toolBarcodeInput}
                      onToolBarcodeInputChange={setToolBarcodeInput}
                      onAddToolBarcode={() => void handleAddToolBarcode(toolBarcodeInput)}
                      onPickToolUnitFromList={(code) => void handleAddToolBarcode(code)}
                      toolLookupBusy={toolLookupBusy}
                      availableToolUnitOptions={availableToolUnitOptions}
                      checkoutUnits={checkoutUnits}
                      onRemoveCheckoutUnit={(unitId) =>
                        setCheckoutUnits((prev) => prev.filter((u) => u.id !== unitId))
                      }
                      expectedReturn={expectedReturn}
                      onExpectedReturnChange={setExpectedReturn}
                      loanNotes={loanNotes}
                      onLoanNotesChange={setLoanNotes}
                      selectedReturnItemId={selectedReturnItemId}
                      onSelectReturnItemId={setSelectedReturnItemId}
                      returnBarcodeInput={returnBarcodeInput}
                      onReturnBarcodeInputChange={setReturnBarcodeInput}
                      onSearchReturnBarcode={() => handleSelectReturnByBarcode(returnBarcodeInput, lookup.employee)}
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
                      onCheckout={() => void submitCheckout(lookup.employee)}
                      onCheckin={() => void submitCheckin(lookup.employee)}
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
              * Kartu RFID terhubung langsung ke <strong>NIK tiap Operator</strong>, sedangkan alat/perkakas tetap dipindai menggunakan <strong>Barcode Unit Tool</strong>.
            </p>
          </div>
        </section>
      </div>

      {/* Daftar operator pemilik kartu RFID */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 font-heading">
            Kartu RFID Operator Terdaftar{' '}
            {registeredCards && (
              <span className="font-normal text-slate-600 tabular-nums">({registeredCards.length})</span>
            )}
          </h2>
          <button type="button" onClick={() => void loadRegisteredCards()} className={secondaryBtn}>
            Muat Ulang
          </button>
        </div>
        {registeredCards === null ? (
          <SkeletonTable rows={4} cols={5} />
        ) : registeredCards.length === 0 ? (
          <EmptyState
            title="Belum Ada Kartu RFID Operator Terdaftar"
            description="Pilih mode Daftarkan Kartu, tap kartu RFID pada ESP32, lalu pilih NIK operator."
          />
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                  <tr>
                    <th className="py-2 px-4">UID KARTU</th>
                    <th className="py-2 px-4">NIK</th>
                    <th className="py-2 px-4">NAMA OPERATOR</th>
                    <th className="py-2 px-4">DEPARTEMEN / SHIFT</th>
                    <th className="py-2 px-4 text-right">PINJAMAN AKTIF</th>
                    <th className="py-2 px-4 text-right">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {registeredCards.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="py-2 px-4 font-mono text-slate-900">{c.rfidUid}</td>
                      <td className="py-2 px-4 font-mono font-semibold text-slate-900 tabular-nums">
                        <Link href={`/loans?emp=${encodeURIComponent(c.nik)}`} className="text-[#1E40AF] hover:underline">
                          {c.nik}
                        </Link>
                      </td>
                      <td className="py-2 px-4 font-medium text-slate-900">{c.name}</td>
                      <td className="py-2 px-4 text-slate-700">
                        {c.department} {c.shift ? `· ${c.shift}` : ''}
                      </td>
                      <td className="py-2 px-4 text-right tabular-nums text-slate-800">
                        {c._count?.loans ?? 0}
                      </td>
                      <td className="py-2 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void handleUnregister(c)}
                          className="px-3 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-[#FEF2F2] rounded-md cursor-pointer"
                        >
                          Lepas Kartu
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="md:hidden divide-y divide-slate-100">
              {registeredCards.map((c) => (
                <li key={c.id} className="px-4 py-3 space-y-1 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{c.name}</span>
                    <span className="font-mono text-xs font-semibold text-[#1E40AF] tabular-nums">
                      NIK {c.nik}
                    </span>
                  </div>
                  <div className="text-xs text-slate-700">
                    {c.department} {c.shift ? `· ${c.shift}` : ''}
                  </div>
                  <div className="font-mono text-xs text-slate-600">UID {c.rfidUid}</div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs tabular-nums text-slate-700">
                      {c._count?.loans ?? 0} pinjaman aktif
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleUnregister(c)}
                      className="min-h-[44px] px-3 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 rounded-md cursor-pointer"
                    >
                      Lepas Kartu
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
            Belum ada transaksi atau penolakan dari tap kartu RFID operator pada sesi ini. Riwayat permanen tersedia di menu Riwayat &amp; Laporan.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {tapLog.map((entry) => (
              <li key={entry.key} className="px-4 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 text-xs">
                <span className="tabular-nums text-slate-600 w-20 shrink-0">
                  {entry.at.toLocaleTimeString('id-ID')}
                </span>
                <span className="font-mono text-slate-900 w-32 shrink-0">{entry.uid}</span>
                <span className="text-slate-700 w-32 shrink-0">{RFID_MODE_LABELS[entry.mode]}</span>
                <span className={entry.ok ? 'text-slate-900' : 'text-[#991B1B] font-semibold'}>{entry.result}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface OperatorActionPanelProps {
  employee: RfidEmployeeDetail;
  mode: RfidMode;
  submitting: boolean;
  toolBarcodeInput: string;
  onToolBarcodeInputChange: (v: string) => void;
  onAddToolBarcode: () => void;
  onPickToolUnitFromList: (code: string) => void;
  toolLookupBusy: boolean;
  availableToolUnitOptions: ResponsiveSelectOption[];
  checkoutUnits: ScannedToolUnitChoice[];
  onRemoveCheckoutUnit: (id: string) => void;
  expectedReturn: string;
  onExpectedReturnChange: (v: string) => void;
  loanNotes: string;
  onLoanNotesChange: (v: string) => void;
  selectedReturnItemId: string;
  onSelectReturnItemId: (id: string) => void;
  returnBarcodeInput: string;
  onReturnBarcodeInputChange: (v: string) => void;
  onSearchReturnBarcode: () => void;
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

function OperatorActionPanel(props: OperatorActionPanelProps) {
  const { employee, mode, submitting } = props;
  const returnChoices = useMemo(() => collectOperatorReturnChoices(employee), [employee]);

  const canCheckout = mode === 'checkout' && employee.status !== 'NONAKTIF';
  const canCheckin = mode === 'checkin' && returnChoices.length > 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="space-y-0.5">
          <div className="text-[11px] text-slate-600">Operator Teridentifikasi</div>
          <div className="font-bold text-slate-900 text-sm">
            {employee.name}{' '}
            <span className="font-mono text-xs font-semibold text-[#1E40AF] tabular-nums">
              (NIK {employee.nik})
            </span>
          </div>
          <div className="text-slate-700">
            {employee.department} {employee.shift ? `· ${employee.shift}` : ''}
          </div>
          <div className="text-slate-600">
            Status: <span className={employee.status === 'NONAKTIF' ? 'font-semibold text-[#991B1B]' : 'font-semibold text-[#1E40AF]'}>{employee.status}</span>
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="text-[11px] text-slate-600">Pinjaman Aktif Saat Ini</div>
          <div className="font-semibold text-slate-900 tabular-nums">
            {returnChoices.length} unit/item belum kembali
          </div>
          {employee.loans.length > 0 && (
            <div className="text-slate-700 truncate">
              {employee.loans.map((l) => l.transactionNumber).join(', ')}
            </div>
          )}
        </div>
      </div>

      {employee.status === 'NONAKTIF' && (
        <p className="pt-3 border-t border-slate-100 text-xs font-semibold text-[#991B1B]">
          Operator berstatus NONAKTIF dan tidak diizinkan melakukan peminjaman.
        </p>
      )}

      {mode === 'checkin' && returnChoices.length === 0 && (
        <p className="pt-3 border-t border-slate-100 text-xs font-semibold text-[#991B1B]">
          Operator ini tidak memiliki pinjaman alat aktif untuk dikembalikan.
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
            <label htmlFor="rfid-tool-barcode" className={labelClass}>
              Scan Barcode Unit Tool (Khusus Tool)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="rfid-tool-barcode"
                type="text"
                value={props.toolBarcodeInput}
                onChange={(e) => props.onToolBarcodeInputChange(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    props.onAddToolBarcode();
                  }
                }}
                placeholder="Tembak scanner barcode atau ketik kode unit (TOL-001-U01)..."
                className={`${inputClass} font-mono`}
                autoComplete="off"
                autoFocus
              />
              <button
                type="button"
                disabled={props.toolLookupBusy || !props.toolBarcodeInput.trim()}
                onClick={props.onAddToolBarcode}
                className={secondaryBtn}
              >
                {props.toolLookupBusy ? 'Mencari...' : '+ Tambah Tool'}
              </button>
            </div>
          </div>

          {props.availableToolUnitOptions.length > 0 && (
            <div>
              <span className={labelClass}>Atau Pilih Unit Tool Tersedia</span>
              <ResponsiveSelect
                value=""
                onChange={(val) => {
                  if (val) props.onPickToolUnitFromList(val);
                }}
                options={props.availableToolUnitOptions}
                placeholder="Pilih unit tool tersedia dari daftar..."
                searchable
                searchPlaceholder="Cari kode unit, nama tool, atau rak..."
                ariaLabel="Pilih unit tool tersedia"
              />
            </div>
          )}

          {props.checkoutUnits.length > 0 && (
            <div className="border-t border-slate-100 pt-2">
              <div className="text-[11px] font-semibold text-slate-700 mb-1.5">
                Daftar Tool yang Akan Dipinjam ({props.checkoutUnits.length} unit)
              </div>
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                {props.checkoutUnits.map((u) => (
                  <li key={u.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-slate-900">{u.unitCode}</span>{' '}
                      <span className="text-slate-800">{u.tool.name}</span>
                      <div className="text-[11px] text-slate-600 tabular-nums">
                        Rak {u.tool.location} · Sisa umur {u.remainingLifeMinutes.toLocaleString('id-ID')} mnt
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => props.onRemoveCheckoutUnit(u.id)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#991B1B] hover:bg-[#FEF2F2] rounded cursor-pointer"
                    >
                      Hapus
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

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
                Catatan / Mesin (opsional)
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
            <button type="submit" disabled={submitting || props.checkoutUnits.length === 0} className={primaryBtn}>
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
          <div>
            <label htmlFor="rfid-return-barcode" className={labelClass}>
              Scan Barcode Tool yang Dikembalikan (atau klik dari daftar di bawah)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="rfid-return-barcode"
                type="text"
                value={props.returnBarcodeInput}
                onChange={(e) => props.onReturnBarcodeInputChange(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    props.onSearchReturnBarcode();
                  }
                }}
                placeholder="Scan barcode unit (TOL-001-U01)..."
                className={`${inputClass} font-mono`}
                autoComplete="off"
                autoFocus
              />
              <button
                type="button"
                disabled={!props.returnBarcodeInput.trim()}
                onClick={props.onSearchReturnBarcode}
                className={secondaryBtn}
              >
                Pilih Tool
              </button>
            </div>
          </div>

          <div>
            <span className={labelClass}>Pinjaman Aktif Operator ({returnChoices.length})</span>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
              {returnChoices.map((c) => {
                const selected = props.selectedReturnItemId === c.loanItemId;
                return (
                  <button
                    key={c.loanItemId}
                    type="button"
                    onClick={() => props.onSelectReturnItemId(c.loanItemId)}
                    className={`w-full text-left px-3 py-2.5 text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      selected ? 'bg-blue-50 text-slate-900' : 'bg-white hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold">
                        <span className="font-mono text-[#1E40AF]">{c.unitCode || c.itemCode}</span> · {c.itemName}
                      </div>
                      <div className="text-[11px] text-slate-600 tabular-nums">
                        {c.transactionNumber} · {c.sourceLabel} · Qty {c.remainingQty}
                      </div>
                    </div>
                    <span className={`text-xs font-semibold shrink-0 ${selected ? 'text-[#1E40AF]' : 'text-slate-500'}`}>
                      {selected ? 'Dipilih' : 'Pilih'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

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
            <button type="submit" disabled={submitting || !props.selectedReturnItemId} className={primaryBtn}>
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
      <Suspense fallback={<SkeletonTable rows={4} cols={4} />}>
        <RfidStation />
      </Suspense>
    </AppShell>
  );
}
