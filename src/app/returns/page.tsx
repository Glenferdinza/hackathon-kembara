'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Nfc, ScanBarcode } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { Pagination } from '@/components/ui/Pagination';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { UsageTimeWindowInput } from '@/components/ui/UsageTimeWindowInput';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useRfidMqtt } from '@/hooks/useRfidMqtt';
import { normalizeRfidUid, type RfidDeviceMessage } from '@/lib/rfid';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import { isUserBarcode, parseUserBarcodeNik } from '@/lib/user-barcode';

const BarcodeScannerModal = dynamic(
  () => import('@/components/qr/QrScannerModal').then((m) => m.BarcodeScannerModal),
  { ssr: false }
);
import {
  buildDurationMinutesClientPayload,
  formatUsageWindowLabel,
  parseDurationMinutesInput,
} from '@/lib/usage-time';

type ReturnsTab = 'verify' | 'edit_returns' | 'edit_loans' | 'edit_handovers';

interface ReturnEmployeeRef {
  id: string;
  nik: string;
  employeeCode?: string | null;
  rfidUid?: string | null;
  name: string;
  department?: string;
  shift?: string | null;
}

interface ActiveLoanItem {
  id: string;
  itemType: string;
  quantity: number;
  returnedQuantity: number;
  status: string;
  tool?: { id: string; code: string; name: string; location?: string; rack?: string | null } | null;
  inventory?: { id: string; code: string; name: string; location?: string; rack?: string | null } | null;
  toolUnit?: {
    id: string;
    unitCode: string;
    supplierCode?: string | null;
    remainingLifeMinutes: number;
    stockStage?: string;
    currentLocationLabel?: string | null;
  } | null;
  currentHolder?: ReturnEmployeeRef | null;
}

interface ActiveLoan {
  id: string;
  transactionNumber: string;
  status: string;
  computedStatus?: string;
  loanDate: string;
  expectedReturnDate: string;
  purpose?: string | null;
  notes?: string | null;
  employee?: ReturnEmployeeRef | null;
  items: ActiveLoanItem[];
}

interface PendingOperatorReturn {
  id: string;
  requestNumber: string;
  loanTransactionId: string;
  loanItemId: string;
  quantity: number;
  condition: string;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  notes?: string | null;
  createdAt: string;
  employee: ReturnEmployeeRef;
  toolUnit?: { id: string; unitCode: string } | null;
  loanItem: {
    id: string;
    tool?: { code: string; name: string } | null;
    inventory?: { code: string; name: string } | null;
  };
  loanTransaction: {
    id: string;
    transactionNumber: string;
  };
}

interface ReturnTxRow {
  id: string;
  returnNumber: string;
  returnDate: string;
  condition: string;
  quantity: number;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  returnLocationTarget?: string;
  returnLocationLabel?: string | null;
  returnedStockStage?: string;
  notes?: string | null;
  editReason?: string | null;
  editedAt?: string | null;
  admin?: { name: string } | null;
  loanTransaction: {
    id: string;
    transactionNumber: string;
    employee: ReturnEmployeeRef;
    items: ActiveLoanItem[];
  };
  usageLogs: Array<{
    id: string;
    usedMinutes: number;
    toolUnit?: { unitCode: string } | null;
  }>;
}

interface HandoverRow {
  id: string;
  handoverNumber: string;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  conditionNotes?: string | null;
  status: string;
  editReason?: string | null;
  createdAt: string;
  fromEmployee: ReturnEmployeeRef;
  toEmployee: ReturnEmployeeRef;
  toolUnit?: { unitCode: string } | null;
  loanItem: {
    tool?: { name: string } | null;
    inventory?: { name: string } | null;
  };
  loanTransaction: { transactionNumber: string };
}

interface ToolUnitOption {
  id: string;
  unitCode: string;
  remainingLifeMinutes: number;
  status: string;
}

interface VerifyItemState {
  qty: number;
  condition: string;
  usedMinutes: string;
  isUnused: boolean;
  returnLocationTarget: 'RAK_ASAL' | 'AREA_REGRIND';
  returnStorageSlotId: string;
  returnRequestId?: string;
}

interface RegrindSlotRef {
  id: string;
  room: string;
  cabinet: string;
  rack: string;
}

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ReturnsContent() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const searchParams = useSearchParams();
  const txParam = searchParams.get('tx') || '';
  const rawTabParam = searchParams.get('tab');
  const initialTab: ReturnsTab =
    rawTabParam === 'edit_returns' ||
    rawTabParam === 'edit_loans' ||
    rawTabParam === 'edit_handovers'
      ? rawTabParam
      : 'verify';

  const [activeTab, setActiveTab] = useState<ReturnsTab>(initialTab);
  const [activeLoans, setActiveLoans] = useState<ActiveLoan[]>([]);
  const [pendingReturnQueue, setPendingReturnQueue] = useState<PendingOperatorReturn[]>([]);
  const [returnHistory, setReturnHistory] = useState<ReturnTxRow[]>([]);
  const [handoversList, setHandoversList] = useState<HandoverRow[]>([]);
  const [employeesList, setEmployeesList] = useState<ReturnEmployeeRef[]>([]);
  const [regrindSlots, setRegrindSlots] = useState<RegrindSlotRef[]>([]);

  const [loading, setLoading] = useState(true);
  const [correctionLoading, setCorrectionLoading] = useState(false);
  const [search, setSearch] = useState(txParam);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [returnPage, setReturnPage] = useState(1);
  const returnPageSize = 8;
  const hasAppliedUrlParamRef = useRef(false);

  // Verify Return modal state
  const [selectedLoan, setSelectedLoan] = useState<ActiveLoan | null>(null);
  const [returnItems, setReturnItems] = useState<Record<string, VerifyItemState>>({});
  const [returnNotes, setReturnNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Admin Edit Return modal state
  const [editingReturn, setEditingReturn] = useState<ReturnTxRow | null>(null);
  const [editRetCondition, setEditRetCondition] = useState('BAIK');
  const [editRetQty, setEditRetQty] = useState(1);
  const [editRetMinutes, setEditRetMinutes] = useState('');
  const [editRetIsUnused, setEditRetIsUnused] = useState(false);
  const [editRetNotes, setEditRetNotes] = useState('');
  const [editRetReason, setEditRetReason] = useState('');

  // Admin Edit Active Loan modal state
  const [editingLoan, setEditingLoan] = useState<ActiveLoan | null>(null);
  const [editLoanEmployeeId, setEditLoanEmployeeId] = useState('');
  const [editLoanDueDate, setEditLoanDueDate] = useState('');
  const [editLoanPurpose, setEditLoanPurpose] = useState('');
  const [editLoanNotes, setEditLoanNotes] = useState('');
  const [editLoanReason, setEditLoanReason] = useState('');
  const [loanUnitPools, setLoanUnitPools] = useState<Record<string, ToolUnitOption[]>>({});
  const [loanSwaps, setLoanSwaps] = useState<Record<string, string>>({});

  // Admin Edit Handover modal state
  const [editingHandover, setEditingHandover] = useState<HandoverRow | null>(null);
  const [editHovToEmpId, setEditHovToEmpId] = useState('');
  const [editHovMinutes, setEditHovMinutes] = useState('');
  const [editHovIsUnused, setEditHovIsUnused] = useState(false);
  const [editHovNotes, setEditHovNotes] = useState('');
  const [editHovReason, setEditHovReason] = useState('');

  const [correctionLoaded, setCorrectionLoaded] = useState(false);
  const employeesLoadedRef = useRef(false);
  const regrindSlotsLoadedRef = useRef(false);

  const loadRegrindSlots = useCallback(async () => {
    if (regrindSlotsLoadedRef.current) return;
    try {
      const res = await fetch('/api/locations?zone=REGRIND');
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        setRegrindSlots((json.data || []) as RegrindSlotRef[]);
        regrindSlotsLoadedRef.current = true;
      }
    } catch {
      // ignore silent regrind slot load failure
    }
  }, []);

  const handleOpenReturnModal = useCallback(
    (loan: ActiveLoan, prefillQueue?: PendingOperatorReturn) => {
      setSelectedLoan(loan);
      const initialItems: Record<string, VerifyItemState> = {};
      for (const item of loan.items) {
        const remaining = item.quantity - item.returnedQuantity;
        if (remaining > 0) {
          if (prefillQueue) {
            if (prefillQueue.loanItemId === item.id) {
              const prefillUnused = Boolean(prefillQueue.isUnused || prefillQueue.usedMinutes === 0);
              const prefillCond = prefillQueue.condition || 'BAIK';
              const suggestRegrind = prefillCond === 'PERLU_ASAH' || prefillCond === 'RUSAK';
              initialItems[item.id] = {
                qty: Math.min(remaining, prefillQueue.quantity),
                condition: prefillCond,
                usedMinutes: prefillUnused ? '0' : String(prefillQueue.usedMinutes || ''),
                isUnused: prefillUnused,
                returnLocationTarget: suggestRegrind ? 'AREA_REGRIND' : 'RAK_ASAL',
                returnStorageSlotId: '',
                returnRequestId: prefillQueue.id,
              };
            } else {
              initialItems[item.id] = {
                qty: 0,
                condition: 'BAIK',
                usedMinutes: '',
                isUnused: false,
                returnLocationTarget: 'RAK_ASAL',
                returnStorageSlotId: '',
              };
            }
          } else {
            initialItems[item.id] = {
              qty: remaining,
              condition: 'BAIK',
              usedMinutes: '',
              isUnused: false,
              returnLocationTarget: 'RAK_ASAL',
              returnStorageSlotId: '',
            };
          }
        }
      }
      setReturnItems(initialItems);
      setReturnNotes(prefillQueue?.notes || '');
      void loadRegrindSlots();
    },
    [loadRegrindSlots]
  );

  const loadEmployeesCompact = useCallback(async () => {
    if (employeesLoadedRef.current) return;
    const empRes = await fetch('/api/employees?compact=1');
    if (empRes.ok) {
      const eJson = await empRes.json();
      setEmployeesList(
        ((eJson.data || []) as Array<ReturnEmployeeRef & { status?: string }>).filter(
          (e) => e.status !== 'NONAKTIF'
        )
      );
      employeesLoadedRef.current = true;
    }
  }, []);

  const loadCorrectionData = useCallback(async () => {
    setCorrectionLoading(true);
    try {
      const [retRes, hovRes] = await Promise.all([
        fetch('/api/returns?limit=50'),
        fetch('/api/handovers'),
      ]);
      if (!retRes.ok || !hovRes.ok) {
        const failedJson = await (!retRes.ok ? retRes : hovRes).json().catch(() => ({}));
        showToast(failedJson.error || 'Gagal memuat riwayat koreksi dari server.', 'error');
        return;
      }
      const [rJson, hJson] = await Promise.all([retRes.json(), hovRes.json()]);
      setReturnHistory(rJson.data || []);
      setHandoversList(hJson.data || []);
      await loadEmployeesCompact();
      setCorrectionLoaded(true);
    } catch {
      showToast('Terjadi gangguan jaringan saat memuat data koreksi.', 'error');
    } finally {
      setCorrectionLoading(false);
    }
  }, [loadEmployeesCompact, showToast]);

  const loadAllData = useCallback(async (includeCorrections = false) => {
    const [loansRes, queueRes] = await Promise.all([
      fetch('/api/loans?activeOnly=true&limit=500'),
      fetch('/api/return-requests?status=MENUNGGU_VERIFIKASI_ADMIN'),
    ]);

    let active: ActiveLoan[] = [];
    if (loansRes.ok) {
      const json = await loansRes.json().catch(() => ({}));
      active = ((json.data || []) as ActiveLoan[]).filter((l) => l.status !== 'SELESAI');
      setActiveLoans(active);
    } else {
      const errJson = await loansRes.json().catch(() => ({}));
      showToast(errJson.error || 'Gagal memuat daftar pinjaman aktif.', 'error');
    }

    if (queueRes.ok) {
      const qJson = await queueRes.json().catch(() => ({}));
      setPendingReturnQueue(qJson.data || []);
    } else {
      const errJson = await queueRes.json().catch(() => ({}));
      showToast(errJson.error || 'Gagal memuat antrean verifikasi pengembalian.', 'error');
    }

    if (includeCorrections) {
      await loadCorrectionData();
    }

    if (!hasAppliedUrlParamRef.current) {
      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const empParam = params?.get('emp') || params?.get('nik');
      const autoOpen = params?.get('autoOpen') === '1';

      if (txParam) {
        hasAppliedUrlParamRef.current = true;
        const matched = active.find((l) => l.transactionNumber === txParam);
        if (matched) handleOpenReturnModal(matched);
      } else if (empParam) {
        hasAppliedUrlParamRef.current = true;
        const parsedUsr = parseUserBarcodeNik(empParam);
        const normalizedLookup = (parsedUsr ? parsedUsr.nik : empParam).trim().toUpperCase();
        setSearch(normalizedLookup);
        if (autoOpen) {
          const matchedEmp = active.find(
            (l) =>
              l.employee?.nik?.toUpperCase() === normalizedLookup ||
              l.employee?.employeeCode?.toUpperCase() === normalizedLookup ||
              (l.items || []).some(
                (it) =>
                  it.quantity - it.returnedQuantity > 0 &&
                  (it.currentHolder?.nik?.toUpperCase() === normalizedLookup ||
                    it.currentHolder?.employeeCode?.toUpperCase() === normalizedLookup)
              )
          );
          if (matchedEmp) handleOpenReturnModal(matchedEmp);
        }
      }
    }
  }, [txParam, handleOpenReturnModal, loadCorrectionData, showToast]);

  const fetchAllData = useCallback(async () => {
    setLoading(true);
    try {
      await loadAllData(correctionLoaded || activeTab !== 'verify');
    } catch {
      showToast('Gagal memuat data pengembalian dan koreksi.', 'error');
    } finally {
      setLoading(false);
    }
  }, [activeTab, correctionLoaded, loadAllData, showToast]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      try {
        await loadAllData(initialTab !== 'verify');
      } catch {
        if (active) showToast('Gagal memuat data pengembalian.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [initialTab, loadAllData, showToast]);

  const rfidMqttSendRef = useRef<((msg: RfidDeviceMessage) => Promise<boolean>) | null>(null);

  const handleScanReturnCode = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      const normalizedUid = normalizeRfidUid(rawCode);
      if (!code) return;

      const matchedTx = activeLoans.find((l) => l.transactionNumber.toUpperCase() === code);
      if (matchedTx) {
        handleOpenReturnModal(matchedTx);
        setSearch('');
        showToast(`Transaksi ${matchedTx.transactionNumber} ditemukan.`, 'success');
        return;
      }

      const matchedUnitTx = activeLoans.find((l) =>
        (l.items || []).some(
          (it) =>
            it.quantity - it.returnedQuantity > 0 &&
            (it.toolUnit?.unitCode?.toUpperCase() === code ||
              it.toolUnit?.supplierCode?.toUpperCase() === code)
        )
      );
      if (matchedUnitTx) {
        handleOpenReturnModal(matchedUnitTx);
        setSearch('');
        const matchedItem = (matchedUnitTx.items || []).find(
          (it) =>
            it.toolUnit?.unitCode?.toUpperCase() === code ||
            it.toolUnit?.supplierCode?.toUpperCase() === code
        );
        const unitLabel = matchedItem?.toolUnit?.unitCode || code;
        showToast(
          `Unit ${unitLabel} ditemukan pada transaksi ${matchedUnitTx.transactionNumber}.`,
          'success'
        );
        return;
      }

      const matchedEmpLoans = activeLoans.filter(
        (l) =>
          l.employee?.nik?.toUpperCase() === code ||
          l.employee?.employeeCode?.toUpperCase() === code ||
          (normalizedUid && l.employee?.rfidUid === normalizedUid) ||
          (l.items || []).some(
            (it) =>
              it.quantity - it.returnedQuantity > 0 &&
              (it.currentHolder?.nik?.toUpperCase() === code ||
                it.currentHolder?.employeeCode?.toUpperCase() === code ||
                (normalizedUid && it.currentHolder?.rfidUid === normalizedUid))
          )
      );
      if (matchedEmpLoans.length === 1) {
        handleOpenReturnModal(matchedEmpLoans[0]);
        setSearch('');
        showToast(`Transaksi untuk ${matchedEmpLoans[0].employee?.name || code} ditemukan.`, 'success');
        return;
      }
      if (matchedEmpLoans.length > 1) {
        const nikStr = matchedEmpLoans[0].employee?.nik || code;
        setSearch(nikStr);
        setReturnPage(1);
        showToast(`Ditemukan ${matchedEmpLoans.length} pinjaman aktif untuk NIK ${nikStr}.`, 'info');
        return;
      }

      showToast(`Tidak ada pinjaman aktif untuk kode "${code}".`, 'error');
    },
    [activeLoans, handleOpenReturnModal, showToast]
  );

  const handleOperatorRfidTap = useCallback(
    async (rawUid: string) => {
      const uid = normalizeRfidUid(rawUid);
      if (!uid) return;
      try {
        const res = await fetch(`/api/rfid?uid=${encodeURIComponent(uid)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.data) {
          showToast(json.error || `Kartu RFID ${uid} belum terdaftar ke NIK operator.`, 'error');
          if (rfidMqttSendRef.current) {
            void rfidMqttSendRef.current({ uid, ok: false, tool: 'UNKNOWN', msg: 'Blm Terdaftar' });
          }
          return;
        }
        const emp = json.data as { id: string; nik: string; name: string };
        const matchedEmpLoans = activeLoans.filter(
          (l) =>
            l.employee?.id === emp.id ||
            l.employee?.nik === emp.nik ||
            (l.items || []).some(
              (it) =>
                it.quantity - it.returnedQuantity > 0 &&
                (it.currentHolder?.id === emp.id || it.currentHolder?.nik === emp.nik)
            )
        );
        if (matchedEmpLoans.length === 0) {
          showToast(`Operator ${emp.name} (NIK ${emp.nik}) tidak memiliki pinjaman aktif.`, 'info');
          if (rfidMqttSendRef.current) {
            void rfidMqttSendRef.current({ uid, ok: false, tool: emp.nik, msg: 'Tdk Ada Pinjaman' });
          }
          return;
        }
        if (matchedEmpLoans.length === 1) {
          handleOpenReturnModal(matchedEmpLoans[0]);
          setSearch('');
          showToast(
            `Pinjaman ${matchedEmpLoans[0].transactionNumber} milik ${emp.name} (${emp.nik}) dibuka.`,
            'success'
          );
          if (rfidMqttSendRef.current) {
            void rfidMqttSendRef.current({ uid, ok: true, tool: emp.nik, msg: 'Buka Form Kembali' });
          }
          return;
        }
        setSearch(emp.nik);
        setReturnPage(1);
        showToast(
          `Ditemukan ${matchedEmpLoans.length} pinjaman aktif milik ${emp.name} (NIK ${emp.nik}).`,
          'success'
        );
        if (rfidMqttSendRef.current) {
          void rfidMqttSendRef.current({
            uid,
            ok: true,
            tool: emp.nik,
            msg: `${matchedEmpLoans.length} Pinjaman`,
          });
        }
      } catch {
        showToast('Gagal memeriksa kartu RFID operator.', 'error');
      }
    },
    [activeLoans, handleOpenReturnModal, showToast]
  );

  const handleOperatorRfidTapRef = useRef(handleOperatorRfidTap);
  useEffect(() => {
    handleOperatorRfidTapRef.current = handleOperatorRfidTap;
  }, [handleOperatorRfidTap]);

  const rfidMqtt = useRfidMqtt((ev) => {
    void handleOperatorRfidTapRef.current(ev.uid);
  });

  useEffect(() => {
    rfidMqttSendRef.current = rfidMqtt.send;
  }, [rfidMqtt.send]);

  useBarcodeScanner({
    enabled:
      activeTab === 'verify' &&
      !isScannerOpen &&
      !selectedLoan &&
      !editingReturn &&
      !editingLoan &&
      !editingHandover,
    onScan: (code) => {
      if (isUserBarcode(code)) return;
      handleScanReturnCode(code);
    },
  });

  const handleProcessReturn = async () => {
    if (!selectedLoan) return;

    const selectedEntries = Object.entries(returnItems).filter(([, val]) => val.qty > 0);
    if (selectedEntries.length === 0) {
      showToast('Pilih minimal 1 unit untuk dikembalikan.', 'error');
      return;
    }

    const itemsToReturn = [];
    for (const [loanItemId, val] of selectedEntries) {
      const loanItem = selectedLoan.items.find((i) => i.id === loanItemId);
      const isToolUnit = Boolean(loanItem?.toolUnit);
      if (isToolUnit && parseDurationMinutesInput(val.usedMinutes, val.isUnused) === null) {
        showToast(
          `Isi durasi pemakaian (menit) untuk unit ${loanItem?.toolUnit?.unitCode}, atau centang Belum sempat dipakai.`,
          'error'
        );
        return;
      }
      const usagePayload = isToolUnit
        ? buildDurationMinutesClientPayload(val.usedMinutes, val.isUnused)
        : { isUnused: true, startTime: null, endTime: null, usageStartAt: null, usageEndAt: null, usedMinutes: 0 };
      itemsToReturn.push({
        loanItemId,
        quantity: val.qty,
        condition: val.condition,
        ...usagePayload,
        returnLocationTarget: val.returnLocationTarget,
        returnStorageSlotId:
          val.returnLocationTarget === 'AREA_REGRIND' && val.returnStorageSlotId
            ? val.returnStorageSlotId
            : null,
        returnRequestId: val.returnRequestId,
      });
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loanTransactionId: selectedLoan.id,
          returnItems: itemsToReturn,
          notes: returnNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses pengembalian.', 'error');
      } else {
        showToast(
          json.data?.allDone
            ? 'Pengembalian selesai penuh! Stok fisik & sisa umur pakai diperbarui.'
            : 'Pengembalian parsial berhasil dicatat.',
          'success'
        );
        invalidateDashboardSummaryCache();
        setSelectedLoan(null);
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRejectOperatorReturn = async (rr: PendingOperatorReturn) => {
    const ok = await confirm({
      title: `Tolak Pengembalian ${rr.requestNumber}`,
      message: `Tolak pengajuan pengembalian dari ${rr.employee.name}? Barang tetap tercatat dipinjam sampai fisik dibawa ke loket.`,
      confirmText: 'Tolak Pengajuan',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;

    setBusyActionId(rr.id);
    try {
      const res = await fetch(`/api/return-requests/${rr.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADMIN_REJECT',
          rejectionReason: 'Fisik barang belum diserahkan atau tidak sesuai di loket Tool Room',
        }),
      });
      if (res.ok) {
        showToast(`Pengajuan ${rr.requestNumber} ditolak.`, 'info');
        fetchAllData();
      } else {
        const j = await res.json();
        showToast(j.error || 'Gagal menolak pengajuan.', 'error');
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  // --- ADMIN CORRECTION HANDLERS ---
  const openEditReturnModal = (ret: ReturnTxRow) => {
    const unused = Boolean(ret.isUnused || ret.usedMinutes === 0);
    setEditingReturn(ret);
    setEditRetCondition(ret.condition || 'BAIK');
    setEditRetQty(ret.quantity || 1);
    setEditRetMinutes(unused ? '0' : String(ret.usedMinutes || ''));
    setEditRetIsUnused(unused);
    setEditRetNotes(ret.notes || '');
    setEditRetReason('');
  };

  const handleSaveReturnEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingReturn) return;
    if (!editRetReason.trim()) {
      showToast('Alasan koreksi wajib diisi.', 'error');
      return;
    }
    const isMultiUnitReturn = editingReturn.usageLogs.length > 1;
    const mins = parseDurationMinutesInput(editRetMinutes, editRetIsUnused);
    if (!isMultiUnitReturn && mins === null) {
      showToast('Isi durasi pemakaian (minimal 1 menit), atau centang Belum sempat dipakai.', 'error');
      return;
    }

    const usagePayload = isMultiUnitReturn
      ? {
          usedMinutes: editingReturn.usedMinutes,
          usageStartAt: editingReturn.usageStartAt ?? null,
          usageEndAt: editingReturn.usageEndAt ?? null,
          isUnused: Boolean(editingReturn.isUnused),
        }
      : buildDurationMinutesClientPayload(editRetMinutes, editRetIsUnused);

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/returns/${editingReturn.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          condition: editRetCondition,
          quantity: editRetQty,
          ...usagePayload,
          notes: editRetNotes,
          editReason: editRetReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menyimpan koreksi pengembalian.', 'error');
      } else {
        showToast(`Koreksi pengembalian ${editingReturn.returnNumber} tersimpan.`, 'success');
        invalidateDashboardSummaryCache();
        setEditingReturn(null);
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditLoanModal = async (loan: ActiveLoan) => {
    setEditingLoan(loan);
    setEditLoanEmployeeId(loan.employee?.id || '');
    setEditLoanDueDate(toDatetimeLocalValue(loan.expectedReturnDate));
    setEditLoanPurpose(loan.purpose || '');
    setEditLoanNotes(loan.notes || '');
    setEditLoanReason('');
    setLoanSwaps({});
    void loadEmployeesCompact();

    const toolIds = Array.from(
      new Set(
        loan.items
          .filter((i) => i.itemType === 'TOOL' && i.tool?.id)
          .map((i) => i.tool!.id)
      )
    );
    const poolMap: Record<string, ToolUnitOption[]> = {};
    await Promise.all(
      toolIds.map(async (tid) => {
        try {
          const r = await fetch(`/api/tool-units?toolId=${tid}&status=TERSEDIA`);
          if (r.ok) {
            const j = await r.json();
            poolMap[tid] = j.data || [];
          }
        } catch {
          poolMap[tid] = [];
        }
      })
    );
    setLoanUnitPools(poolMap);
  };

  const handleSaveLoanEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLoan) return;
    if (!editLoanReason.trim()) {
      showToast('Alasan koreksi wajib diisi.', 'error');
      return;
    }

    const swapItems = Object.entries(loanSwaps)
      .filter(([, newUnitId]) => Boolean(newUnitId))
      .map(([loanItemId, newToolUnitId]) => ({ loanItemId, newToolUnitId }));

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/loans/${editingLoan.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: editLoanEmployeeId,
          expectedReturnDate: editLoanDueDate ? new Date(editLoanDueDate).toISOString() : undefined,
          purpose: editLoanPurpose,
          notes: editLoanNotes,
          swapItems,
          editReason: editLoanReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal mengoreksi peminjaman.', 'error');
      } else {
        showToast(`Peminjaman ${editingLoan.transactionNumber} berhasil dikoreksi.`, 'success');
        invalidateDashboardSummaryCache();
        setEditingLoan(null);
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelActiveLoan = async (loan: ActiveLoan) => {
    const ok = await confirm({
      title: `Batalkan Peminjaman ${loan.transactionNumber}`,
      message: `Batalkan seluruh transaksi peminjaman milik ${loan.employee?.name}? Stok dan status RFID/kode unit akan dikembalikan ke status TERSEDIA.`,
      confirmText: 'Ya, Batalkan Pinjaman',
      cancelText: 'Tutup',
      type: 'danger',
    });
    if (!ok) return;

    setBusyActionId(loan.id);
    try {
      const res = await fetch(`/api/loans/${loan.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Pembatalan kesalahan input oleh Toolman' }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal membatalkan pinjaman.', 'error');
      } else {
        showToast(`Peminjaman ${loan.transactionNumber} dibatalkan dan stok dipulihkan.`, 'info');
        invalidateDashboardSummaryCache();
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const openEditHandoverModal = (hov: HandoverRow) => {
    const unused = Boolean(hov.isUnused || hov.usedMinutes === 0);
    setEditingHandover(hov);
    setEditHovToEmpId(hov.toEmployee.id);
    setEditHovMinutes(unused ? '0' : String(hov.usedMinutes || ''));
    setEditHovIsUnused(unused);
    setEditHovNotes(hov.conditionNotes || '');
    setEditHovReason('');
    void loadEmployeesCompact();
  };

  const handleSaveHandoverEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingHandover) return;
    if (!editHovReason.trim()) {
      showToast('Alasan koreksi wajib diisi.', 'error');
      return;
    }
    const mins = parseDurationMinutesInput(editHovMinutes, editHovIsUnused);
    if (mins === null) {
      showToast('Isi durasi pemakaian (minimal 1 menit), atau centang Belum sempat dipakai.', 'error');
      return;
    }

    const usagePayload = buildDurationMinutesClientPayload(editHovMinutes, editHovIsUnused);

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/handovers/${editingHandover.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADMIN_EDIT',
          toEmployeeId: editHovToEmpId,
          ...usagePayload,
          conditionNotes: editHovNotes,
          editReason: editHovReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal mengoreksi pengalihan shift.', 'error');
      } else {
        showToast(`Pengalihan shift ${editingHandover.handoverNumber} diperbarui.`, 'success');
        setEditingHandover(null);
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevertHandover = async (hov: HandoverRow) => {
    const ok = await confirm({
      title: `Batalkan / Revert Handover ${hov.handoverNumber}`,
      message: `Batalkan pengalihan shift ${hov.handoverNumber} (${hov.fromEmployee.name} ke ${hov.toEmployee.name})? Sisa umur pakai (${hov.usedMinutes} mnt) dan pemegang aktif akan dipulihkan.`,
      confirmText: 'Ya, Batalkan Handover',
      cancelText: 'Tutup',
      type: 'danger',
    });
    if (!ok) return;

    setBusyActionId(hov.id);
    try {
      const res = await fetch(`/api/handovers/${hov.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADMIN_REVERT',
          editReason: 'Pembatalan / koreksi kesalahan input pengalihan shift oleh Admin',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal membatalkan handover.', 'error');
      } else {
        showToast(`Handover ${hov.handoverNumber} dibatalkan dan umur unit dipulihkan.`, 'info');
        fetchAllData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const filteredLoans = useMemo(() => {
    const q = search.toLowerCase();
    const normalizedUid = normalizeRfidUid(search);
    return activeLoans.filter((l) => (
      l.transactionNumber.toLowerCase().includes(q) ||
      l.employee?.name.toLowerCase().includes(q) ||
      l.employee?.nik.toLowerCase().includes(q) ||
      l.employee?.employeeCode?.toLowerCase().includes(q) ||
      Boolean(normalizedUid && l.employee?.rfidUid === normalizedUid) ||
      (l.items || []).some(
        (it) =>
          it.toolUnit?.unitCode?.toLowerCase().includes(q) ||
          it.toolUnit?.supplierCode?.toLowerCase().includes(q) ||
          it.currentHolder?.name?.toLowerCase().includes(q) ||
          it.currentHolder?.nik?.toLowerCase().includes(q) ||
          it.currentHolder?.employeeCode?.toLowerCase().includes(q) ||
          Boolean(normalizedUid && it.currentHolder?.rfidUid === normalizedUid)
      )
    ));
  }, [activeLoans, search]);

  const totalReturnPages = Math.ceil(filteredLoans.length / returnPageSize) || 1;
  const safeReturnPage = Math.min(returnPage, totalReturnPages);
  const paginatedReturns = useMemo(
    () =>
      filteredLoans.slice(
        (safeReturnPage - 1) * returnPageSize,
        safeReturnPage * returnPageSize
      ),
    [filteredLoans, safeReturnPage, returnPageSize]
  );

  const handleSelectTab = (tab: ReturnsTab) => {
    setActiveTab(tab);
    if (tab !== 'verify' && !correctionLoaded) {
      void loadCorrectionData();
    }
  };

  return (
    <div className="space-y-4 pb-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h1 className="text-sm sm:text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              Pengembalian, Verifikasi Fisik &amp; Koreksi Admin
            </h1>
            <span className="text-xs font-semibold text-[#1E40AF]">
              {rfidMqtt.status === 'connected'
                ? 'RFID Operator (MQTT) & Barcode Tool Siap'
                : 'Scanner Barcode USB Aktif'}
            </span>
          </div>
          <p className="text-xs text-slate-600">
            Scan barcode unit tool atau tap kartu RFID operator di ESP32, verifikasi pengembalian, catat durasi pakai, tujuan rak asal vs area regrind, serta koreksi admin.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/rfid"
            className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5"
          >
            <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Stasiun RFID</span>
          </Link>
          <RefreshButton onRefresh={fetchAllData} loading={loading} />
        </div>
      </div>

      {/* Tabs Operasional & Koreksi Admin */}
      <div className="inline-flex flex-wrap items-center bg-slate-100 border border-slate-200 p-0.5 rounded-md gap-0.5 max-w-full overflow-x-auto text-xs">
        <button
          type="button"
          onClick={() => handleSelectTab('verify')}
          className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'verify'
              ? 'bg-white text-[#1E40AF] shadow-2xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Verifikasi Pengembalian ({activeLoans.length})
          {pendingReturnQueue.length > 0 ? ` · Antrean Operator (${pendingReturnQueue.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('edit_returns')}
          className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'edit_returns'
              ? 'bg-white text-[#1E40AF] shadow-2xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Koreksi Pengembalian{correctionLoaded ? ` (${returnHistory.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('edit_loans')}
          className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'edit_loans'
              ? 'bg-white text-[#1E40AF] shadow-2xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Koreksi Pinjaman Aktif ({activeLoans.length})
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('edit_handovers')}
          className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 font-semibold rounded transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'edit_handovers'
              ? 'bg-white text-[#1E40AF] shadow-2xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Koreksi Pergantian Shift{correctionLoaded ? ` (${handoversList.length})` : ''}
        </button>
      </div>

      {/* TAB 1: VERIFIKASI PENGEMBALIAN */}
      {activeTab === 'verify' && (
        <div className="space-y-4">
          {/* Antrean Pengajuan Pengembalian dari Operator */}
          {pendingReturnQueue.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold font-heading text-slate-900">
                  Antrean Pengembalian dari Operator ({pendingReturnQueue.length})
                </span>
                <span className="text-[11px] font-semibold text-[#92400E]">Menunggu Cek Fisik Loket</span>
              </div>
              <div className="divide-y divide-slate-200">
                {pendingReturnQueue.map((rr) => {
                  const matchedLoan = activeLoans.find((l) => l.id === rr.loanTransactionId);
                  return (
                    <div
                      key={rr.id}
                      className="p-3.5 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-slate-900">{rr.requestNumber}</span>
                          <span className="font-semibold text-slate-800">
                            {rr.employee.name} ({rr.employee.nik})
                          </span>
                          <span className="font-mono text-slate-600">
                            {rr.loanTransaction.transactionNumber}
                          </span>
                        </div>
                        <div className="text-slate-900 font-semibold">
                          {rr.loanItem.tool?.name || rr.loanItem.inventory?.name}
                          {rr.toolUnit && (
                            <span className="ml-2 font-mono text-[#1E40AF]">[{rr.toolUnit.unitCode}]</span>
                          )}
                          <span className="ml-2 text-slate-600 font-normal">({rr.quantity} unit)</span>
                        </div>
                        <div className="text-[11px] text-slate-600 tabular-nums">
                          Laporan Operator: Kondisi <strong>{rr.condition}</strong> |{' '}
                          {formatUsageWindowLabel(
                            rr.usageStartAt,
                            rr.usageEndAt,
                            rr.usedMinutes,
                            rr.isUnused
                          )}
                          {rr.notes ? ` | Catatan: ${rr.notes}` : ''}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyActionId === rr.id}
                          onClick={() => handleRejectOperatorReturn(rr)}
                          className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                        >
                          {busyActionId === rr.id ? 'Menolak...' : 'Tolak'}
                        </button>
                        <button
                          type="button"
                          disabled={!matchedLoan}
                          onClick={() => matchedLoan && handleOpenReturnModal(matchedLoan, rr)}
                          className="min-h-[40px] sm:min-h-0 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:bg-slate-300"
                        >
                          Verifikasi &amp; Terima Fisik
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Unified Search & Fast Barcode Input */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full max-w-xl">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (filteredLoans.length === 1) {
                    handleOpenReturnModal(filteredLoans[0]);
                  } else if (search.trim()) {
                    handleScanReturnCode(search);
                  }
                }}
                className="flex-1 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setReturnPage(1);
                  }}
                  placeholder="Scan barcode unit, no. transaksi, nama/NIK peminjam, atau tap RFID operator..."
                  className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
                />
                {filteredLoans.length === 1 && search.trim() !== '' && (
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    Verifikasi
                  </button>
                )}
              </form>

              <button
                type="button"
                onClick={() => setIsScannerOpen(true)}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors flex items-center justify-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <ScanBarcode className="w-3.5 h-3.5" />
                <span>Kamera Barcode</span>
              </button>
            </div>
            <span className="text-xs text-slate-600 font-medium tabular-nums">
              {filteredLoans.length} Transaksi Menunggu Pengembalian
            </span>
          </div>

          {/* Table of active loans awaiting return */}
          <div className="overflow-x-auto border border-slate-200 rounded bg-white">
            {loading ? (
              <SkeletonTable rows={5} cols={7} className="p-2" />
            ) : filteredLoans.length === 0 ? (
              <EmptyState
                title="Tidak Ada Pinjaman Aktif"
                description={
                  search
                    ? `Tidak ditemukan transaksi aktif untuk pencarian "${search}".`
                    : 'Semua perkakas telah dikembalikan dengan tertib ke rak penyimpanan.'
                }
                actionLabel={search ? 'Reset Pencarian' : undefined}
                onAction={search ? () => setSearch('') : undefined}
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-200">
                  {paginatedReturns.map((loan) => (
                    <div key={loan.id} className="p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
                        <div>
                          <div className="font-mono font-bold text-slate-900 tabular-nums">
                            {loan.transactionNumber}
                          </div>
                          <div className="text-[13px] font-bold text-slate-900 mt-0.5">
                            {loan.employee?.name}
                          </div>
                          <div className="text-xs text-slate-600 tabular-nums">
                            {loan.employee?.nik} | {loan.employee?.department}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-xs font-bold ${
                            loan.computedStatus === 'TERLAMBAT'
                              ? 'text-[#991B1B]'
                              : loan.computedStatus === 'MENDEKATI_JATUH_TEMPO'
                              ? 'text-[#92400E]'
                              : 'text-slate-700'
                          }`}
                        >
                          {loan.computedStatus === 'TERLAMBAT'
                            ? 'Terlambat'
                            : loan.computedStatus === 'MENDEKATI_JATUH_TEMPO'
                            ? 'Hari Ini'
                            : 'Dipinjam'}
                        </span>
                      </div>

                      <div className="space-y-1">
                        {loan.items.map((it) => {
                          const remaining = it.quantity - it.returnedQuantity;
                          const name = it.tool ? it.tool.name : it.inventory?.name;
                          const code = it.toolUnit ? it.toolUnit.unitCode : it.tool ? it.tool.code : it.inventory?.code;
                          const holder =
                            it.currentHolder && it.currentHolder.id !== loan.employee?.id
                              ? it.currentHolder
                              : null;
                          return (
                            <div key={it.id} className="flex items-center justify-between gap-2 text-xs">
                              <span className="min-w-0 truncate text-slate-800">
                                <span className="font-mono font-bold text-slate-900 tabular-nums">{code}</span> {name}
                                {holder && (
                                  <span className="ml-1 text-[11px] font-semibold text-[#1E40AF]">
                                    (Shift {holder.name})
                                  </span>
                                )}
                              </span>
                              <span className="font-bold text-[#1E40AF] shrink-0 tabular-nums">
                                {remaining}/{it.quantity}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                        <span className="text-xs text-slate-600 tabular-nums">
                          Tenggat{' '}
                          {new Date(loan.expectedReturnDate).toLocaleDateString('id-ID', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleOpenReturnModal(loan)}
                          className="min-h-[42px] px-3.5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors cursor-pointer"
                        >
                          Verifikasi Fisik
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs min-w-[950px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">NO. TRANSAKSI</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">PEMINJAM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DAFTAR BARANG DIPINJAM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">TGL PINJAM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">TENGGAT KEMBALI</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedReturns.map((loan) => (
                        <tr key={loan.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {loan.transactionNumber}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">{loan.employee?.name}</div>
                            <div className="text-xs text-slate-600 tabular-nums">
                              {loan.employee?.nik} | {loan.employee?.department}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="space-y-1 max-w-sm">
                              {loan.items.map((it) => {
                                const remaining = it.quantity - it.returnedQuantity;
                                const name = it.tool ? it.tool.name : it.inventory?.name;
                                const code = it.toolUnit ? it.toolUnit.unitCode : it.tool ? it.tool.code : it.inventory?.code;
                                const holder =
                                  it.currentHolder && it.currentHolder.id !== loan.employee?.id
                                    ? it.currentHolder
                                    : null;
                                return (
                                  <div key={it.id} className="flex items-center justify-between text-[11px] gap-2">
                                    <span className="truncate text-slate-800">
                                      <span className="font-mono font-bold text-slate-900 tabular-nums">{code}</span> {name}
                                      {holder && (
                                        <span className="ml-1 text-[11px] font-semibold text-[#1E40AF]">
                                          (Shift {holder.name})
                                        </span>
                                      )}
                                    </span>
                                    <span className="font-semibold text-[#1E40AF] shrink-0 tabular-nums">
                                      {remaining} / {it.quantity} unit
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap tabular-nums">
                            {new Date(loan.loanDate).toLocaleDateString('id-ID')}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap tabular-nums">
                            {new Date(loan.expectedReturnDate).toLocaleDateString('id-ID', {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {loan.computedStatus === 'TERLAMBAT' && (
                              <span className="text-xs font-bold text-[#991B1B]">Terlambat</span>
                            )}
                            {loan.computedStatus === 'MENDEKATI_JATUH_TEMPO' && (
                              <span className="text-xs font-semibold text-[#92400E]">Hari Ini</span>
                            )}
                            {loan.computedStatus === 'DIPINJAM' && (
                              <span className="text-xs font-medium text-slate-600">Dipinjam</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleOpenReturnModal(loan)}
                              className="px-3 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors cursor-pointer"
                            >
                              Verifikasi Fisik
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <Pagination
            currentPage={returnPage}
            totalPages={totalReturnPages}
            totalItems={filteredLoans.length}
            pageSize={returnPageSize}
            onPageChange={setReturnPage}
            itemName="transaksi"
          />
        </div>
      )}

      {/* TAB 2: KOREKSI PENGEMBALIAN */}
      {activeTab === 'edit_returns' && (
        <div className="bg-white border border-slate-200 rounded overflow-hidden">
          {correctionLoading && !correctionLoaded ? (
            <SkeletonTable rows={5} cols={6} className="p-2" />
          ) : returnHistory.length === 0 ? (
            <EmptyState
              title="Belum Ada Transaksi Pengembalian"
              description="Riwayat pengembalian yang sudah diverifikasi akan muncul di sini untuk dikoreksi jika ada salah input."
            />
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-200">
                {returnHistory.map((ret) => (
                  <div key={ret.id} className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-slate-900">{ret.returnNumber}</div>
                        <div className="text-[13px] font-bold text-slate-900 mt-0.5">
                          {ret.loanTransaction.employee.name}
                        </div>
                        <div className="text-xs text-slate-600">
                          {ret.loanTransaction.transactionNumber} | {ret.loanTransaction.employee.nik}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 font-bold ${
                          ret.condition === 'BAIK'
                            ? 'text-[#1E40AF]'
                            : ret.condition === 'PERLU_ASAH'
                            ? 'text-[#92400E]'
                            : 'text-[#991B1B]'
                        }`}
                      >
                        {ret.condition} ({ret.quantity})
                      </span>
                    </div>
                    <div className="text-xs text-slate-800 tabular-nums">
                      {formatUsageWindowLabel(
                        ret.usageStartAt,
                        ret.usageEndAt,
                        ret.usedMinutes,
                        ret.isUnused
                      )}
                    </div>
                    {ret.returnLocationLabel && (
                      <div className="text-[11px] text-slate-600">
                        Tujuan: <span className="font-semibold text-slate-800">{ret.returnLocationLabel}</span>
                        {ret.returnedStockStage ? ` (${ret.returnedStockStage})` : ''}
                      </div>
                    )}
                    {ret.editReason && (
                      <div className="text-xs text-[#92400E]">Koreksi: {ret.editReason}</div>
                    )}
                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() => openEditReturnModal(ret)}
                        className="min-h-[42px] px-3.5 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                      >
                        Koreksi
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[900px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3">NO. KEMBALI / PINJAM</th>
                      <th className="py-2.5 px-3">PEMINJAM</th>
                      <th className="py-2.5 px-3">KONDISI &amp; QTY</th>
                      <th className="py-2.5 px-3">PEMAKAIAN RIIL</th>
                      <th className="py-2.5 px-3">TGL VERIFIKASI &amp; CATATAN</th>
                      <th className="py-2.5 px-3 text-right">AKSI ADMIN</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {returnHistory.map((ret) => (
                      <tr key={ret.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{ret.returnNumber}</div>
                          <div className="font-mono text-xs text-slate-600">
                            {ret.loanTransaction.transactionNumber}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{ret.loanTransaction.employee.name}</div>
                          <div className="text-xs text-slate-600">{ret.loanTransaction.employee.nik}</div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              ret.condition === 'BAIK'
                                ? 'text-[#1E40AF]'
                                : ret.condition === 'PERLU_ASAH'
                                ? 'text-[#92400E]'
                                : 'text-[#991B1B]'
                            }`}
                          >
                            {ret.condition}
                          </span>
                          <span className="ml-1.5 text-slate-700 tabular-nums">({ret.quantity} unit)</span>
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-800">
                          {formatUsageWindowLabel(
                            ret.usageStartAt,
                            ret.usageEndAt,
                            ret.usedMinutes,
                            ret.isUnused
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div className="tabular-nums">{new Date(ret.returnDate).toLocaleString('id-ID')}</div>
                          {ret.returnLocationLabel && (
                            <div className="text-[11px] text-slate-700 mt-0.5">
                              Tujuan: <span className="font-semibold">{ret.returnLocationLabel}</span>
                              {ret.returnedStockStage ? ` · ${ret.returnedStockStage}` : ''}
                            </div>
                          )}
                          {ret.editReason && (
                            <div className="text-[11px] text-[#92400E]">Koreksi: {ret.editReason}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditReturnModal(ret)}
                            className="px-3 py-1 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Koreksi
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: KOREKSI PEMINJAMAN AKTIF */}
      {activeTab === 'edit_loans' && (
        <div className="bg-white border border-slate-200 rounded overflow-hidden">
          {activeLoans.length === 0 ? (
            <EmptyState
              title="Tidak Ada Peminjaman Aktif"
              description="Seluruh peminjaman sudah selesai."
            />
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-200">
                {activeLoans.map((loan) => {
                  const hasReturned = loan.items.some((i) => i.returnedQuantity > 0);
                  return (
                    <div key={loan.id} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-mono font-bold text-slate-900">{loan.transactionNumber}</div>
                          <div className="text-[13px] font-bold text-slate-900 mt-0.5">{loan.employee?.name}</div>
                          <div className="text-xs text-slate-600">{loan.employee?.nik}</div>
                        </div>
                        <span className="text-xs text-slate-600 tabular-nums">
                          {new Date(loan.expectedReturnDate).toLocaleDateString('id-ID')}
                        </span>
                      </div>
                      <div className="space-y-0.5 text-slate-800">
                        {loan.items.map((it) => (
                          <div key={it.id}>
                            <span className="font-mono font-bold text-[#1E40AF]">
                              {it.toolUnit ? it.toolUnit.unitCode : it.tool?.code || it.inventory?.code}
                            </span>{' '}
                            {it.tool?.name || it.inventory?.name} ({it.quantity} unit)
                          </div>
                        ))}
                      </div>
                      <div className="pt-1 flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openEditLoanModal(loan)}
                          className="min-h-[42px] px-3.5 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                        >
                          Edit / Tukar Unit
                        </button>
                        {!hasReturned && (
                          <button
                            type="button"
                            disabled={busyActionId === loan.id}
                            onClick={() => handleCancelActiveLoan(loan)}
                            className="min-h-[42px] px-3.5 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                          >
                            {busyActionId === loan.id ? 'Membatalkan...' : 'Batalkan'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[900px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3">NO. TRANSAKSI</th>
                      <th className="py-2.5 px-3">PEMINJAM</th>
                      <th className="py-2.5 px-3">BARANG / UNIT BARCODE</th>
                      <th className="py-2.5 px-3">TENGGAT</th>
                      <th className="py-2.5 px-3 text-right">KOREKSI ADMIN</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeLoans.map((loan) => {
                      const hasReturned = loan.items.some((i) => i.returnedQuantity > 0);
                      return (
                        <tr key={loan.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {loan.transactionNumber}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900">{loan.employee?.name}</div>
                            <div className="text-xs text-slate-600">{loan.employee?.nik}</div>
                          </td>
                          <td className="py-2.5 px-3 space-y-0.5">
                            {loan.items.map((it) => (
                              <div key={it.id} className="text-slate-800">
                                <span className="font-mono font-bold text-[#1E40AF]">
                                  {it.toolUnit ? it.toolUnit.unitCode : it.tool?.code || it.inventory?.code}
                                </span>{' '}
                                {it.tool?.name || it.inventory?.name} ({it.quantity} unit)
                              </div>
                            ))}
                          </td>
                          <td className="py-2.5 px-3 tabular-nums text-slate-700 whitespace-nowrap">
                            {new Date(loan.expectedReturnDate).toLocaleString('id-ID')}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => openEditLoanModal(loan)}
                              className="px-3 py-1 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                            >
                              Edit / Tukar Unit
                            </button>
                            {!hasReturned && (
                              <button
                                type="button"
                                disabled={busyActionId === loan.id}
                                onClick={() => handleCancelActiveLoan(loan)}
                                className="px-3 py-1 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                              >
                                {busyActionId === loan.id ? 'Membatalkan...' : 'Batalkan'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: KOREKSI PERGANTIAN SHIFT */}
      {activeTab === 'edit_handovers' && (
        <div className="bg-white border border-slate-200 rounded overflow-hidden">
          {correctionLoading && !correctionLoaded ? (
            <SkeletonTable rows={5} cols={6} className="p-2" />
          ) : handoversList.length === 0 ? (
            <EmptyState
              title="Belum Ada Riwayat Pergantian Shift"
              description="Catatan oper shift antar operator akan tampil di sini untuk dikoreksi bila terjadi salah input."
            />
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-200">
                {handoversList.map((hov) => (
                  <div key={hov.id} className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-slate-900">{hov.handoverNumber}</div>
                        <div className="text-[13px] font-bold text-slate-900 mt-0.5">
                          {hov.loanItem.tool?.name || hov.loanItem.inventory?.name}
                        </div>
                        {hov.toolUnit && (
                          <div className="font-mono text-xs text-[#1E40AF]">{hov.toolUnit.unitCode}</div>
                        )}
                      </div>
                      <span className="font-bold uppercase text-slate-700">{hov.status}</span>
                    </div>
                    <div className="text-slate-700">
                      {hov.fromEmployee.name} &rarr; <strong className="text-slate-900">{hov.toEmployee.name}</strong>
                    </div>
                    <div className="text-slate-800 tabular-nums">
                      {formatUsageWindowLabel(
                        hov.usageStartAt,
                        hov.usageEndAt,
                        hov.usedMinutes,
                        hov.isUnused
                      )}
                    </div>
                    {hov.editReason && (
                      <div className="text-xs text-[#92400E]">Koreksi: {hov.editReason}</div>
                    )}
                    <div className="pt-1 flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openEditHandoverModal(hov)}
                        className="min-h-[42px] px-3.5 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                      >
                        Edit
                      </button>
                      {(hov.status === 'PENDING' || hov.status === 'ACCEPTED') && (
                        <button
                          type="button"
                          disabled={busyActionId === hov.id}
                          onClick={() => handleRevertHandover(hov)}
                          className="min-h-[42px] px-3.5 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                        >
                          {busyActionId === hov.id ? 'Membatalkan...' : 'Batalkan'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[920px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3">NO. HANDOVER</th>
                      <th className="py-2.5 px-3">ALAT / UNIT</th>
                      <th className="py-2.5 px-3">DARI &rarr; PENERIMA</th>
                      <th className="py-2.5 px-3">PEMAKAIAN RIIL</th>
                      <th className="py-2.5 px-3 text-center">STATUS</th>
                      <th className="py-2.5 px-3 text-right">KOREKSI ADMIN</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {handoversList.map((hov) => (
                      <tr key={hov.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{hov.handoverNumber}</div>
                          <div className="font-mono text-[11px] text-slate-600">
                            {hov.loanTransaction.transactionNumber}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">
                            {hov.loanItem.tool?.name || hov.loanItem.inventory?.name}
                          </div>
                          {hov.toolUnit && (
                            <div className="font-mono text-[11px] text-[#1E40AF]">{hov.toolUnit.unitCode}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {hov.fromEmployee.name} &rarr;{' '}
                          <strong className="text-slate-900">{hov.toEmployee.name}</strong>
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-800">
                          <div>
                            {formatUsageWindowLabel(
                              hov.usageStartAt,
                              hov.usageEndAt,
                              hov.usedMinutes,
                              hov.isUnused
                            )}
                          </div>
                          {hov.editReason && (
                            <div className="text-[11px] text-[#92400E]">Koreksi: {hov.editReason}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold uppercase text-slate-700">
                          {hov.status}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => openEditHandoverModal(hov)}
                            className="px-3 py-1 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Edit
                          </button>
                          {(hov.status === 'PENDING' || hov.status === 'ACCEPTED') && (
                            <button
                              type="button"
                              disabled={busyActionId === hov.id}
                              onClick={() => handleRevertHandover(hov)}
                              className="px-3 py-1 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                            >
                              {busyActionId === hov.id ? 'Membatalkan...' : 'Batalkan'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* MODAL 1: VERIFIKASI PENGEMBALIAN FISIK */}
      <ModalDialog
        isOpen={Boolean(selectedLoan)}
        onClose={() => setSelectedLoan(null)}
        preventClose={isSubmitting}
        maxWidthClass="max-w-2xl"
      >
        {selectedLoan && (
          <>
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50 shrink-0">
              <h2 className="text-sm font-bold font-heading text-slate-900">
                Verifikasi Pengembalian Fisik
              </h2>
              <p className="text-[11px] text-slate-600 tabular-nums">
                No. Transaksi <span className="font-bold text-slate-900">{selectedLoan.transactionNumber}</span> |{' '}
                {selectedLoan.employee?.name} ({selectedLoan.employee?.nik})
              </p>
            </div>

            <div className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto">
              <div className="divide-y divide-slate-200 border border-slate-200 rounded">
                {selectedLoan.items.map((item) => {
                  const remaining = item.quantity - item.returnedQuantity;
                  if (remaining <= 0) return null;

                  const name = item.tool ? item.tool.name : item.inventory?.name;
                  const code = item.toolUnit ? item.toolUnit.unitCode : item.tool ? item.tool.code : item.inventory?.code;
                  const currentVal = returnItems[item.id] || {
                    qty: remaining,
                    condition: 'BAIK',
                    usedMinutes: '',
                    isUnused: false,
                    returnLocationTarget: 'RAK_ASAL' as const,
                    returnStorageSlotId: '',
                  };
                  const originRackLabel = item.tool
                    ? `${item.tool.location || 'Tool Room Utama'}${item.tool.rack ? ` > ${item.tool.rack}` : ''}`
                    : `${item.inventory?.location || 'Tool Room Utama'}${item.inventory?.rack ? ` > ${item.inventory.rack}` : ''}`;

                  return (
                    <div key={item.id} className="p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-slate-900 min-w-0">
                          <span className="font-mono tabular-nums font-bold text-[#1E40AF]">{code}</span> | {name}
                        </span>
                        <span className="text-slate-600 text-[11px] tabular-nums shrink-0">
                          {item.toolUnit
                            ? `Sisa Umur: ${item.toolUnit.remainingLifeMinutes} mnt`
                            : `Tersisa ${remaining} unit`}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="flex items-center gap-2">
                          <label className="text-xs text-slate-700 font-semibold">Jumlah</label>
                          <input
                            type="number"
                            min={0}
                            max={remaining}
                            value={currentVal.qty}
                            onChange={(e) => {
                              const q = Math.min(remaining, Math.max(0, parseInt(e.target.value, 10) || 0));
                              setReturnItems({
                                ...returnItems,
                                [item.id]: { ...currentVal, qty: q },
                              });
                            }}
                            className="w-16 bg-white border border-slate-300 rounded px-2 py-1.5 text-xs text-center font-bold tabular-nums"
                          />
                          <span className="text-xs text-slate-600">dari {remaining} unit</span>
                        </div>

                        <div className="flex items-center gap-2 min-w-0">
                          <label className="text-xs text-slate-700 font-semibold shrink-0">Kondisi</label>
                          <div className="flex-1 min-w-0">
                            <ResponsiveSelect
                              ariaLabel={`Kondisi barang ${item.tool?.name || item.inventory?.name || ''}`}
                              value={currentVal.condition}
                              onChange={(val) => {
                                const autoRegrind = val === 'PERLU_ASAH' || val === 'RUSAK';
                                setReturnItems({
                                  ...returnItems,
                                  [item.id]: {
                                    ...currentVal,
                                    condition: val,
                                    returnLocationTarget: autoRegrind
                                      ? 'AREA_REGRIND'
                                      : currentVal.returnLocationTarget,
                                  },
                                });
                              }}
                              options={[
                                { value: 'BAIK', label: 'Baik (Siap Pakai)' },
                                { value: 'PERLU_ASAH', label: 'Perlu Asah (Kritis)' },
                                { value: 'RUSAK', label: 'Rusak / Perlu Servis' },
                                { value: 'HILANG', label: 'Hilang' },
                              ]}
                            />
                          </div>
                        </div>
                      </div>

                      {item.toolUnit && (
                        <div className="pt-2 border-t border-slate-100">
                          <UsageTimeWindowInput
                            compact
                            usedMinutes={currentVal.usedMinutes}
                            isUnused={currentVal.isUnused}
                            onUsedMinutesChange={(val) =>
                              setReturnItems({
                                ...returnItems,
                                [item.id]: { ...currentVal, usedMinutes: val },
                              })
                            }
                            onIsUnusedChange={(val) =>
                              setReturnItems({
                                ...returnItems,
                                [item.id]: {
                                  ...currentVal,
                                  isUnused: val,
                                  usedMinutes: val ? '0' : currentVal.usedMinutes === '0' ? '' : currentVal.usedMinutes,
                                  returnLocationTarget: val ? 'RAK_ASAL' : currentVal.returnLocationTarget,
                                },
                              })
                            }
                          />
                        </div>
                      )}

                      {/* Pemilihan Tujuan Lokasi Pengembalian (Stok Baru di Rak Asal vs Bekas/Regrind di Area Koin) */}
                      {currentVal.qty > 0 && currentVal.condition !== 'HILANG' && (
                        <div className="pt-2 border-t border-slate-100 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-slate-700">
                              Tujuan Lokasi Pengembalian (Pemisahan Stok Baru vs Bekas/Regrind)
                            </span>
                            <span className="text-[11px] text-slate-600">
                              Asal: <strong className="text-slate-800">{originRackLabel}</strong>
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <label
                              className={`flex items-start gap-2 p-2 rounded border cursor-pointer ${
                                currentVal.returnLocationTarget === 'RAK_ASAL'
                                  ? 'bg-[#EFF6FF] border-[#1E40AF]/40 text-slate-900'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <input
                                type="radio"
                                name={`dest-${item.id}`}
                                checked={currentVal.returnLocationTarget === 'RAK_ASAL'}
                                onChange={() =>
                                  setReturnItems({
                                    ...returnItems,
                                    [item.id]: {
                                      ...currentVal,
                                      returnLocationTarget: 'RAK_ASAL',
                                      returnStorageSlotId: '',
                                    },
                                  })
                                }
                                className="mt-0.5"
                              />
                              <span className="text-[11px] leading-snug">
                                <strong className="block text-slate-900">Kembali ke Rak Asal Tool Room</strong>
                                <span className="text-slate-600">
                                  {currentVal.isUnused ? 'Status: Stok Baru (Utuh)' : 'Status: Bekas Pakai di Rak Asal'}
                                </span>
                              </span>
                            </label>

                            <label
                              className={`flex items-start gap-2 p-2 rounded border cursor-pointer ${
                                currentVal.returnLocationTarget === 'AREA_REGRIND'
                                  ? 'bg-[#FFFBEB] border-[#92400E]/40 text-slate-900'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <input
                                type="radio"
                                name={`dest-${item.id}`}
                                checked={currentVal.returnLocationTarget === 'AREA_REGRIND'}
                                onChange={() =>
                                  setReturnItems({
                                    ...returnItems,
                                    [item.id]: {
                                      ...currentVal,
                                      returnLocationTarget: 'AREA_REGRIND',
                                    },
                                  })
                                }
                                className="mt-0.5"
                              />
                              <span className="text-[11px] leading-snug">
                                <strong className="block text-slate-900">Pindah ke Area Bekas / Regrind (Koin)</strong>
                                <span className="text-slate-600">
                                  Dipisahkan dari rak stok baru agar Stock Opname akurat
                                </span>
                              </span>
                            </label>
                          </div>

                          {currentVal.returnLocationTarget === 'AREA_REGRIND' && regrindSlots.length > 0 && (
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                Pilih Slot Area Regrind / Koin (Opsional)
                              </label>
                              <select
                                value={currentVal.returnStorageSlotId}
                                onChange={(e) =>
                                  setReturnItems({
                                    ...returnItems,
                                    [item.id]: {
                                      ...currentVal,
                                      returnStorageSlotId: e.target.value,
                                    },
                                  })
                                }
                                className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                              >
                                <option value="">Area Regrind / Sistem Koin (Umum)</option>
                                {regrindSlots.map((sl) => (
                                  <option key={sl.id} value={sl.id}>
                                    {sl.room} &gt; {sl.cabinet} &gt; {sl.rack}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Catatan Kondisi Fisik / Kerusakan (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={returnNotes}
                  onChange={(e) => setReturnNotes(e.target.value)}
                  placeholder="Catat kondisi mata pisau aus, gompal, atau kelengkapan kotak..."
                  className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedLoan(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleProcessReturn}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? 'Memproses Pengembalian...' : 'Selesaikan Pengembalian Fisik'}
                </button>
              </div>
            </div>
          </>
        )}
      </ModalDialog>

      {/* MODAL 2: KOREKSI PENGEMBALIAN */}
      <ModalDialog
        isOpen={Boolean(editingReturn)}
        onClose={() => setEditingReturn(null)}
        preventClose={isSubmitting}
        maxWidthClass="max-w-lg"
      >
        {editingReturn && (
          <>
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-sm font-bold font-heading text-slate-900">
                Koreksi Pengembalian {editingReturn.returnNumber}
              </h2>
              <p className="text-[11px] text-slate-600">
                {editingReturn.loanTransaction.transactionNumber} | {editingReturn.loanTransaction.employee.name}
              </p>
            </div>
            <form onSubmit={handleSaveReturnEdit} className="p-5 space-y-4 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label className="block font-semibold text-slate-700 mb-1">Kondisi Akhir *</label>
                  <ResponsiveSelect
                    ariaLabel="Kondisi Akhir Pengembalian"
                    value={editRetCondition}
                    onChange={setEditRetCondition}
                    options={[
                      { value: 'BAIK', label: 'BAIK' },
                      { value: 'PERLU_ASAH', label: 'PERLU_ASAH' },
                      { value: 'RUSAK', label: 'RUSAK' },
                      { value: 'HILANG', label: 'HILANG' },
                    ]}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Jumlah Unit *</label>
                  <input
                    type="number"
                    min={1}
                    disabled={
                      editingReturn.usageLogs.length > 1 ||
                      (editingReturn.usageLogs.length === 1 && editingReturn.quantity > 1)
                    }
                    value={editRetQty}
                    onChange={(e) => setEditRetQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className={`w-full border border-slate-300 rounded px-2.5 py-2 font-mono font-bold tabular-nums ${
                      editingReturn.usageLogs.length > 1 ||
                      (editingReturn.usageLogs.length === 1 && editingReturn.quantity > 1)
                        ? 'bg-slate-100 text-slate-600 cursor-not-allowed'
                        : 'bg-white'
                    }`}
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200">
                {editingReturn.usageLogs.length > 1 ? (
                  <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-xs text-slate-600">
                    Pengembalian gabungan beberapa unit ({editingReturn.usageLogs.length} unit): jam pakai per unit dikunci agar umur masing-masing unit tidak tercampur. Anda tetap dapat mengoreksi kondisi dan catatan.
                  </div>
                ) : (
                  <UsageTimeWindowInput
                    usedMinutes={editRetMinutes}
                    isUnused={editRetIsUnused}
                    onUsedMinutesChange={setEditRetMinutes}
                    onIsUnusedChange={setEditRetIsUnused}
                  />
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  type="text"
                  value={editRetNotes}
                  onChange={(e) => setEditRetNotes(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Alasan Koreksi Admin (Wajib untuk Audit Log) *
                </label>
                <input
                  type="text"
                  required
                  value={editRetReason}
                  onChange={(e) => setEditRetReason(e.target.value)}
                  placeholder="Contoh: Salah pilih kondisi awal / koreksi jam pakai"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingReturn(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Menyimpan...' : 'Simpan Koreksi'}
                </button>
              </div>
            </form>
          </>
        )}
      </ModalDialog>

      {/* MODAL 3: KOREKSI PEMINJAMAN AKTIF */}
      <ModalDialog
        isOpen={Boolean(editingLoan)}
        onClose={() => setEditingLoan(null)}
        preventClose={isSubmitting}
        maxWidthClass="max-w-lg"
      >
        {editingLoan && (
          <>
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-sm font-bold font-heading text-slate-900">
                Koreksi Peminjaman {editingLoan.transactionNumber}
              </h2>
            </div>
            <form onSubmit={handleSaveLoanEdit} className="p-5 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Peminjam *</label>
                <ResponsiveSelect
                  ariaLabel="Pilih Peminjam"
                  value={editLoanEmployeeId}
                  onChange={setEditLoanEmployeeId}
                  placeholder="Pilih karyawan peminjam..."
                  searchable={employeesList.length > 6}
                  searchPlaceholder="Cari nama, NIK, atau departemen..."
                  options={employeesList.map((emp) => ({
                    value: emp.id,
                    label: emp.name,
                    subLabel: `${emp.employeeCode ? `${emp.employeeCode} · ` : ''}${emp.nik} · ${emp.department}`,
                    searchText: `${emp.employeeCode || ''} ${emp.nik} ${emp.department}`,
                  }))}
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tenggat Kembali *</label>
                <input
                  type="datetime-local"
                  required
                  value={editLoanDueDate}
                  onChange={(e) => setEditLoanDueDate(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 tabular-nums"
                />
              </div>

              {editingLoan.items.some((i) => i.itemType === 'TOOL' && i.returnedQuantity === 0) && (
                <div className="space-y-2 pt-2 border-t border-slate-200">
                  <div className="font-semibold text-slate-700">Tukar Unit Barcode (Opsional)</div>
                  {editingLoan.items
                    .filter((i) => i.itemType === 'TOOL' && i.tool?.id && i.returnedQuantity === 0)
                    .map((item) => {
                      const pool = loanUnitPools[item.tool!.id] || [];
                      return (
                        <div key={item.id} className="flex items-center justify-between gap-2">
                          <span className="font-mono text-slate-800">
                            {item.toolUnit?.unitCode || item.tool?.code}
                          </span>
                          <select
                            value={loanSwaps[item.id] || ''}
                            onChange={(e) =>
                              setLoanSwaps({ ...loanSwaps, [item.id]: e.target.value })
                            }
                            className="flex-1 bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                          >
                            <option value="">Pertahankan unit saat ini</option>
                            {pool.map((u) => (
                              <option key={u.id} value={u.id}>
                                Tukar ke {u.unitCode} ({u.remainingLifeMinutes} mnt sisa)
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Keperluan / Mesin</label>
                <input
                  type="text"
                  value={editLoanPurpose}
                  onChange={(e) => setEditLoanPurpose(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  type="text"
                  value={editLoanNotes}
                  onChange={(e) => setEditLoanNotes(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Alasan Koreksi Admin (Wajib untuk Audit Log) *
                </label>
                <input
                  type="text"
                  required
                  value={editLoanReason}
                  onChange={(e) => setEditLoanReason(e.target.value)}
                  placeholder="Contoh: Salah pilih peminjam atau tukar unit tool"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingLoan(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Menyimpan...' : 'Simpan Koreksi'}
                </button>
              </div>
            </form>
          </>
        )}
      </ModalDialog>

      {/* MODAL 4: KOREKSI PERGANTIAN SHIFT */}
      <ModalDialog
        isOpen={Boolean(editingHandover)}
        onClose={() => setEditingHandover(null)}
        preventClose={isSubmitting}
        maxWidthClass="max-w-lg"
      >
        {editingHandover && (
          <>
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-sm font-bold font-heading text-slate-900">
                Koreksi Pergantian Shift {editingHandover.handoverNumber}
              </h2>
              <p className="text-[11px] text-slate-600">
                Pengirim: {editingHandover.fromEmployee.name} ({editingHandover.fromEmployee.nik})
              </p>
            </div>
            <form onSubmit={handleSaveHandoverEdit} className="p-5 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Operator Penerima *</label>
                <ResponsiveSelect
                  ariaLabel="Pilih Operator Penerima"
                  value={editHovToEmpId}
                  onChange={setEditHovToEmpId}
                  placeholder="Pilih operator penerima..."
                  searchable={employeesList.length > 6}
                  searchPlaceholder="Cari nama, NIK, atau shift..."
                  options={employeesList
                    .filter((e) => e.id !== editingHandover.fromEmployee.id)
                    .map((emp) => ({
                      value: emp.id,
                      label: emp.name,
                      subLabel: `${emp.employeeCode ? `${emp.employeeCode} · ` : ''}${emp.nik} · ${emp.shift || emp.department}`,
                      searchText: `${emp.employeeCode || ''} ${emp.nik} ${emp.department}`,
                    }))}
                />
              </div>

              <div className="pt-2 border-t border-slate-200">
                <UsageTimeWindowInput
                  usedMinutes={editHovMinutes}
                  isUnused={editHovIsUnused}
                  onUsedMinutesChange={setEditHovMinutes}
                  onIsUnusedChange={setEditHovIsUnused}
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan Kondisi</label>
                <input
                  type="text"
                  value={editHovNotes}
                  onChange={(e) => setEditHovNotes(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Alasan Koreksi Admin (Wajib untuk Audit Log) *
                </label>
                <input
                  type="text"
                  required
                  value={editHovReason}
                  onChange={(e) => setEditHovReason(e.target.value)}
                  placeholder="Contoh: Salah pilih operator shift 2 / koreksi jam pakai"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingHandover(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Menyimpan...' : 'Simpan Koreksi'}
                </button>
              </div>
            </form>
          </>
        )}
      </ModalDialog>

      {isScannerOpen && (
        <BarcodeScannerModal
          isOpen={true}
          onClose={() => setIsScannerOpen(false)}
          onScan={(code) => {
            setIsScannerOpen(false);
            handleScanReturnCode(code);
          }}
          title="Pindai Barcode Unit Pengembalian"
          defaultMode="CAMERA"
        />
      )}
    </div>
  );
}

export default function ReturnsPage() {
  return (
    <AppShell>
      <Suspense fallback={<div className="p-6 text-center text-xs text-slate-500">Memuat modul pengembalian...</div>}>
        <ReturnsContent />
      </Suspense>
    </AppShell>
  );
}
