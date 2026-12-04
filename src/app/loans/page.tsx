'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import { Nfc, Scan, ScanBarcode } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pagination } from '@/components/ui/Pagination';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useRfidMqtt } from '@/hooks/useRfidMqtt';
import { normalizeRfidUid, type RfidDeviceMessage } from '@/lib/rfid';
import { DEPARTMENT_OPTIONS, isMachineDept, SHIFT_OPTIONS } from '@/lib/departments';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import { isUserBarcode, resolveEmployeeBarcode } from '@/lib/user-barcode';

interface Employee {
  id: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  rfidUid?: string | null;
  cardVersion?: number;
  name: string;
  role?: string;
  department: string;
  shift?: string;
  phone?: string;
  email?: string;
  status: string;
  loans?: Array<unknown>;
}

interface CatalogItem {
  id: string;
  code: string;
  name: string;
  isConsumable?: boolean;
  location?: string;
  availableStock: number;
  unit?: string;
  category?: { name?: string } | null;
}

interface CompletedTx {
  transactionNumber: string;
  employeeName: string;
  employeeNik: string;
  employeeDept: string;
  itemCount: number;
  expectedReturnDate: string;
  items: SelectedItem[];
}

function computePresetDateStr(hours: number): string {
  const d = new Date(Date.now() + hours * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface AvailableToolUnitOption {
  id: string;
  unitCode: string;
  supplierCode?: string | null;
  notes?: string | null;
  remainingLifeMinutes: number;
  maxLifeMinutes: number;
}

interface SelectedItem {
  id: string;
  itemType: 'TOOL' | 'INVENTORY';
  code: string;
  name: string;
  location: string;
  availableStock: number;
  unit: string;
  quantity: number;
  toolUnitId?: string;
  toolUnitIds?: string[];
}

type LoanView = 'PIC' | 'ITEMS' | 'CONFIRM';

export default function LoansPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  // Navigasi Layar Fokus (Next / Back tanpa banner stepper 1-2-3)
  const [currentView, setCurrentView] = useState<LoanView>('PIC');

  // 1. State Penanggung Jawab Tunggal (1 Orang)
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [employeesList, setEmployeesList] = useState<Employee[]>([]);

  // State Pemindai Barcode User (Scanner IR / USB)
  const [isUserScanModalOpen, setIsUserScanModalOpen] = useState(false);
  const [userScanInputCode, setUserScanInputCode] = useState('');
  const [userScanStatus, setUserScanStatus] = useState<'IDLE' | 'SCANNING' | 'SUCCESS' | 'ERROR'>('IDLE');
  const [userScanMessage, setUserScanMessage] = useState('');

  // Modal Tambah Karyawan Baru Inline
  const [isQuickAddEmpOpen, setIsQuickAddEmpOpen] = useState(false);
  const [newEmpNik, setNewEmpNik] = useState('');
  const [newEmpCode, setNewEmpCode] = useState('');
  const [newEmpName, setNewEmpName] = useState('');
  const [newEmpDept, setNewEmpDept] = useState('Machining CNC');
  const [newEmpShift, setNewEmpShift] = useState('Shift 1 (Pagi)');
  const [newEmpPhone, setNewEmpPhone] = useState('');
  const [isSubmittingNewEmp, setIsSubmittingNewEmp] = useState(false);

  // 2. State Katalog Barang (Pencarian & Paging Server-Side agar seluruh 1.400+ item dapat ditemukan)
  const [activeCatalogTab, setActiveCatalogTab] = useState<'TOOL' | 'INVENTORY'>('TOOL');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogPage, setCatalogPage] = useState(1);
  const catalogPageSize = 5;
  const [availableTools, setAvailableTools] = useState<CatalogItem[]>([]);
  const [availableInventories, setAvailableInventories] = useState<CatalogItem[]>([]);
  const [totalToolsCount, setTotalToolsCount] = useState(0);
  const [totalInventoriesCount, setTotalInventoriesCount] = useState(0);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);

  // 3. Daftar Alat yang Dipinjam
  const [selectedItems, setSelectedItems] = useState<SelectedItem[]>([]);
  const [availableUnitsByToolId, setAvailableUnitsByToolId] = useState<
    Record<string, AvailableToolUnitOption[]>
  >({});

  const ensureToolUnitsLoaded = async (toolId: string) => {
    try {
      const res = await fetch(`/api/tool-units?toolId=${encodeURIComponent(toolId)}&status=TERSEDIA`);
      if (res.ok) {
        const json = await res.json();
        setAvailableUnitsByToolId((prev) => ({
          ...prev,
          [toolId]: (json.data || []) as AvailableToolUnitOption[],
        }));
      }
    } catch {
      // silent
    }
  };

  // 4. Durasi (Dropdown 1 Warna), Tenggat, & Catatan
  const [expectedReturnDate, setExpectedReturnDate] = useState(() => computePresetDateStr(8));
  const [activePreset, setActivePreset] = useState<number>(8);
  const [purpose, setPurpose] = useState('');
  const [notes, setNotes] = useState('');

  // 5. Submit & Bukti Transaksi Selesai
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedTx, setCompletedTx] = useState<CompletedTx | null>(null);
  const [unitBarcodeInput, setUnitBarcodeInput] = useState('');
  const [unitBarcodeBusy, setUnitBarcodeBusy] = useState(false);

  const rfidMqttSendRef = useRef<((msg: RfidDeviceMessage) => Promise<boolean>) | null>(null);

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
        const emp = json.data as Employee;
        if (emp.status === 'NONAKTIF') {
          showToast(`Operator ${emp.name} (${emp.nik}) berstatus NONAKTIF.`, 'error');
          if (rfidMqttSendRef.current) {
            void rfidMqttSendRef.current({ uid, ok: false, tool: emp.nik, msg: 'Akun Nonaktif' });
          }
          return;
        }
        setEmployeesList((prev) => [emp, ...prev.filter((p) => p.id !== emp.id)]);
        setEmployee(emp);
        setIsUserScanModalOpen(false);
        setUserScanInputCode('');
        setUserScanStatus('IDLE');
        setUserScanMessage('');
        showToast(`Operator ${emp.name} (NIK ${emp.nik}) teridentifikasi via kartu RFID.`, 'success');
        if (rfidMqttSendRef.current) {
          void rfidMqttSendRef.current({ uid, ok: true, tool: emp.nik, msg: 'Operator OK' });
        }
      } catch {
        showToast('Gagal memeriksa kartu RFID operator.', 'error');
      }
    },
    [showToast]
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

  const handleAddUnitByBarcode = useCallback(
    async (rawCode: string) => {
      const clean = rawCode.trim().toUpperCase();
      if (!clean) return;
      if (isUserBarcode(clean)) return;
      setUnitBarcodeBusy(true);
      try {
        const res = await fetch(`/api/tool-units?code=${encodeURIComponent(clean)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.data) {
          const errMsg = json.error || `Barcode unit "${clean}" tidak terdaftar di database.`;
          showToast(errMsg, 'error');
          return;
        }

        const unit = json.data as AvailableToolUnitOption & {
          status: string;
          toolId: string;
          tool?: {
            id: string;
            code: string;
            name: string;
            location: string;
            availableStock: number;
            unit: string;
            status: string;
          };
        };

        if (!unit.tool || unit.tool.status !== 'AKTIF') {
          showToast(`Master tool untuk unit ${unit.unitCode} tidak aktif.`, 'error');
          return;
        }

        if (unit.status !== 'TERSEDIA') {
          showToast(`Unit ${unit.unitCode} berstatus ${unit.status} (tidak tersedia untuk dipinjam).`, 'error');
          return;
        }

        setAvailableUnitsByToolId((prev) => {
          const existingList = prev[unit.toolId] || [];
          const hasUnit = existingList.some((u) => u.id === unit.id);
          return hasUnit ? prev : { ...prev, [unit.toolId]: [...existingList, unit] };
        });

        let alreadyPicked = false;
        let exceedsStock = false;
        setSelectedItems((prev) => {
          const idx = prev.findIndex((i) => i.id === unit.toolId && i.itemType === 'TOOL');
          if (idx >= 0) {
            const target = prev[idx];
            const currentIds = target.toolUnitIds || [];
            if (currentIds.includes(unit.id)) {
              alreadyPicked = true;
              return prev;
            }
            const nextIds = [...currentIds, unit.id];
            const nextQty = Math.max(target.quantity, nextIds.length);
            if (nextQty > target.availableStock) {
              exceedsStock = true;
              return prev;
            }
            return prev.map((it, iIdx) =>
              iIdx === idx ? { ...it, quantity: nextQty, toolUnitIds: nextIds } : it
            );
          }
          return [
            ...prev,
            {
              id: unit.toolId,
              itemType: 'TOOL',
              code: unit.tool!.code,
              name: unit.tool!.name,
              location: unit.tool!.location || 'Rak Utama',
              availableStock: unit.tool!.availableStock,
              unit: unit.tool!.unit || 'PCS',
              quantity: 1,
              toolUnitIds: [unit.id],
            },
          ];
        });

        if (alreadyPicked) {
          showToast(`Unit ${unit.unitCode} sudah ada di keranjang pinjaman.`, 'info');
        } else if (exceedsStock) {
          showToast(`Stok tersedia ${unit.tool.name} tidak mencukupi.`, 'error');
          return;
        } else {
          showToast(`Unit ${unit.unitCode} masuk daftar pinjam.`, 'success');
        }
        setUnitBarcodeInput('');
      } catch {
        showToast('Gagal memverifikasi barcode unit.', 'error');
      } finally {
        setUnitBarcodeBusy(false);
      }
    },
    [showToast]
  );

  useBarcodeScanner({
    enabled: currentView === 'ITEMS' && !completedTx && !isUserScanModalOpen && !isQuickAddEmpOpen,
    onScan: (code) => {
      if (isUserBarcode(code)) return;
      void handleAddUnitByBarcode(code);
    },
  });

  const setDeadlinePreset = (hours: number) => {
    setActivePreset(hours);
    if (hours <= 0) return;
    setExpectedReturnDate(computePresetDateStr(hours));
  };

  // Load Daftar Karyawan (Zero silent auto-select borrower; hanya pre-select bila ada ?emp= atau ?nik=)
  useEffect(() => {
    fetch('/api/employees?compact=1')
      .then((res) => res.json())
      .then((json) => {
        if (json.data && Array.isArray(json.data)) {
          setEmployeesList(json.data);
          const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
          const urlEmp = params?.get('emp') || params?.get('nik');
          if (urlEmp) {
            const cleanQ = urlEmp.trim().toUpperCase();
            const matched = json.data.find(
              (e: Employee) =>
                e.nik.toUpperCase() === cleanQ ||
                e.userBarcode?.toUpperCase() === cleanQ ||
                e.employeeCode?.toUpperCase() === cleanQ ||
                e.name.toUpperCase().includes(cleanQ)
            );
            if (matched) {
              setEmployee(matched);
            }
          }
        }
      })
      .catch(() => {});
  }, []);

  const lastFetchedSearchRef = React.useRef<string | null>(null);

  // Load Katalog Tool & Inventaris secara server-side + dukung ?item= dan ?unitId=
  const fetchCatalog = React.useCallback(async () => {
    setIsLoadingCatalog(true);
    try {
      const trimmedSearch = catalogSearch.trim();
      const q = encodeURIComponent(trimmedSearch);
      const searchChanged = lastFetchedSearchRef.current !== trimmedSearch;
      lastFetchedSearchRef.current = trimmedSearch;

      const shouldFetchTools = searchChanged || activeCatalogTab === 'TOOL';
      const shouldFetchInvs = searchChanged || activeCatalogTab === 'INVENTORY';

      const [toolRes, invRes] = await Promise.all([
        shouldFetchTools
          ? fetch(
              `/api/tools?limit=${catalogPageSize}&page=${activeCatalogTab === 'TOOL' ? catalogPage : 1}&status=AKTIF&search=${q}`
            )
          : Promise.resolve(null),
        shouldFetchInvs
          ? fetch(
              `/api/inventories?limit=${catalogPageSize}&page=${activeCatalogTab === 'INVENTORY' ? catalogPage : 1}&status=AKTIF&search=${q}`
            )
          : Promise.resolve(null),
      ]);

      if (toolRes?.ok) {
        const json = await toolRes.json();
        setAvailableTools(json.data || []);
        setTotalToolsCount(json.pagination?.total ?? (json.data || []).length);
      }
      if (invRes?.ok) {
        const json = await invRes.json();
        setAvailableInventories(json.data || []);
        setTotalInventoriesCount(json.pagination?.total ?? (json.data || []).length);
      }
    } catch {
      // silent
    } finally {
      setIsLoadingCatalog(false);
    }
  }, [activeCatalogTab, catalogPage, catalogPageSize, catalogSearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchCatalog();
    }, 180);
    return () => {
      window.clearTimeout(timer);
    };
  }, [fetchCatalog]);

  // Preload URL ?item=CODE&unitId=... sekali saat halaman dibuka
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const urlItem = params.get('item');
    const urlUnitId = params.get('unitId') || undefined;
    if (!urlItem) return;

    const cleanCode = urlItem.trim().toUpperCase();
    const preload = async () => {
      try {
        const toolRes = await fetch(`/api/tools?search=${encodeURIComponent(cleanCode)}&limit=10&status=AKTIF`);
        if (toolRes.ok) {
          const json = await toolRes.json();
          const matchedTool = (json.data || []).find((t: CatalogItem) => t.code?.toUpperCase() === cleanCode);
          if (matchedTool && matchedTool.availableStock > 0) {
            setActiveCatalogTab('TOOL');
            setSelectedItems((prev) => {
              if (prev.some((i) => i.id === matchedTool.id && i.itemType === 'TOOL')) return prev;
              return [
                ...prev,
                {
                  id: matchedTool.id,
                  itemType: 'TOOL',
                  code: matchedTool.code,
                  name: matchedTool.name,
                  location: matchedTool.location || 'Rak Utama',
                  availableStock: matchedTool.availableStock,
                  unit: matchedTool.unit || 'PCS',
                  quantity: 1,
                  toolUnitId: urlUnitId,
                  toolUnitIds: urlUnitId ? [urlUnitId] : [],
                },
              ];
            });
            void ensureToolUnitsLoaded(matchedTool.id);
            setCurrentView('ITEMS');
            return;
          }
        }
        const invRes = await fetch(`/api/inventories?search=${encodeURIComponent(cleanCode)}&limit=10&status=AKTIF`);
        if (invRes.ok) {
          const json = await invRes.json();
          const matchedInv = (json.data || []).find((i: CatalogItem) => i.code?.toUpperCase() === cleanCode);
          if (matchedInv && matchedInv.availableStock > 0) {
            setActiveCatalogTab('INVENTORY');
            setSelectedItems((prev) => {
              if (prev.some((i) => i.id === matchedInv.id && i.itemType === 'INVENTORY')) return prev;
              return [
                ...prev,
                {
                  id: matchedInv.id,
                  itemType: 'INVENTORY',
                  code: matchedInv.code,
                  name: matchedInv.name,
                  location: matchedInv.location || 'Rak Utama',
                  availableStock: matchedInv.availableStock,
                  unit: matchedInv.unit || 'UNIT',
                  quantity: 1,
                },
              ];
            });
            setCurrentView('ITEMS');
          }
        }
      } catch {
        // silent
      }
    };
    void preload();
  }, []);

  const handleSelectEmployeeByNik = (nik: string) => {
    if (!nik) {
      setEmployee(null);
      return;
    }
    const matched = employeesList.find((e) => e.nik === nik);
    if (matched) {
      setEmployee(matched);
    }
  };

  const activeEmployeesList = useMemo(
    () => employeesList.filter((emp) => emp.status !== 'NONAKTIF'),
    [employeesList]
  );

  const handleUserBarcodeScan = React.useCallback(
    async (codeToVerify?: string) => {
      const raw = codeToVerify !== undefined ? codeToVerify : userScanInputCode;
      const code = raw.trim().toUpperCase();
      if (!code) return;

      setUserScanStatus('SCANNING');
      setUserScanMessage('Memverifikasi identitas barcode user...');

      if (isUserBarcode(code)) {
        try {
          const res = await fetch(`/api/employees?barcode=${encodeURIComponent(code)}`);
          const json = await res.json().catch(() => ({}));
          if (res.ok && json.data) {
            const emp = json.data as Employee;
            if (emp.status === 'NONAKTIF') {
              setUserScanStatus('ERROR');
              setUserScanMessage(`Karyawan ${emp.name} (${emp.nik}) berstatus NONAKTIF dan tidak diizinkan meminjam.`);
              showToast(`Karyawan ${emp.name} berstatus NONAKTIF.`, 'error');
              return;
            }
            setEmployeesList((prev) => [emp, ...prev.filter((p) => p.id !== emp.id)]);
            setEmployee(emp);
            setUserScanStatus('SUCCESS');
            setUserScanMessage(`Barcode terverifikasi untuk ${emp.name} (${resolveEmployeeBarcode(emp)})`);
            showToast(`Peminjam ${emp.name} (${emp.nik}) terverifikasi via barcode`, 'info');
            setTimeout(() => {
              setIsUserScanModalOpen(false);
              setUserScanInputCode('');
              setUserScanStatus('IDLE');
              setUserScanMessage('');
            }, 600);
            return;
          }
          setUserScanStatus('ERROR');
          setUserScanMessage(json.error || `Barcode user "${code}" tidak ditemukan.`);
          showToast(json.error || `Barcode user "${code}" tidak ditemukan.`, 'error');
          return;
        } catch {
          // fallback to local check below
        }
      }

      const normalizedInputRfid = normalizeRfidUid(raw);
      const found = employeesList.find(
        (e) =>
          e.userBarcode?.toUpperCase() === code ||
          e.nik.toUpperCase() === code ||
          e.employeeCode?.toUpperCase() === code ||
          (normalizedInputRfid && e.rfidUid === normalizedInputRfid) ||
          e.name.toUpperCase().includes(code)
      );

      if (found) {
        if (found.status === 'NONAKTIF') {
          setUserScanStatus('ERROR');
          setUserScanMessage(`Karyawan ${found.name} (${found.nik}) berstatus NONAKTIF.`);
          showToast(`Karyawan ${found.name} berstatus NONAKTIF dan tidak diizinkan meminjam.`, 'error');
          return;
        }
        setEmployee(found);
        setUserScanStatus('SUCCESS');
        setUserScanMessage(`Identitas terverifikasi untuk ${found.name} (${found.nik})`);
        showToast(`Peminjam ${found.name} (${found.nik}) berhasil diverifikasi via barcode`, 'info');
        setTimeout(() => {
          setIsUserScanModalOpen(false);
          setUserScanInputCode('');
          setUserScanStatus('IDLE');
          setUserScanMessage('');
        }, 600);
        return;
      }

      try {
        const res = await fetch(`/api/employees?nik=${encodeURIComponent(code)}`);
        if (res.ok) {
          const json = await res.json();
          if (json.data) {
            const emp = json.data as Employee;
            if (emp.status === 'NONAKTIF') {
              setUserScanStatus('ERROR');
              setUserScanMessage(`Karyawan ${emp.name} (${emp.nik}) berstatus NONAKTIF dan tidak diizinkan meminjam.`);
              showToast(`Karyawan ${emp.name} berstatus NONAKTIF.`, 'error');
              return;
            }
            setEmployeesList((prev) => [emp, ...prev.filter((p) => p.id !== emp.id)]);
            setEmployee(emp);
            setUserScanStatus('SUCCESS');
            setUserScanMessage(`Identitas terverifikasi untuk ${emp.name} (${emp.nik})`);
            showToast(`Peminjam ${emp.name} (${emp.nik}) berhasil diverifikasi via barcode`, 'info');
            setTimeout(() => {
              setIsUserScanModalOpen(false);
              setUserScanInputCode('');
              setUserScanStatus('IDLE');
              setUserScanMessage('');
            }, 600);
            return;
          }
        }
      } catch {
        // fallback
      }

      setUserScanStatus('ERROR');
      setUserScanMessage(`Barcode atau NIK "${code}" tidak ditemukan dalam sistem.`);
      showToast(`Identitas "${code}" tidak ditemukan`, 'error');
    },
    [employeesList, showToast, userScanInputCode]
  );

  useEffect(() => {
    const handleIncomingUserScan = (e: Event) => {
      const custom = e as CustomEvent<{ code?: string }>;
      const code = custom.detail?.code;
      if (!code) return;
      if ((currentView === 'PIC' && !employee && !completedTx && !isQuickAddEmpOpen) || isUserScanModalOpen) {
        e.preventDefault();
        void handleUserBarcodeScan(code);
      }
    };
    window.addEventListener('ypti-user-barcode-scan', handleIncomingUserScan);
    return () => window.removeEventListener('ypti-user-barcode-scan', handleIncomingUserScan);
  }, [completedTx, currentView, employee, handleUserBarcodeScan, isQuickAddEmpOpen, isUserScanModalOpen]);

  const handleQuickCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    const digitsOnlyNik = newEmpNik.replace(/\D/g, '').trim();
    if (!digitsOnlyNik || !newEmpName.trim()) {
      showToast('NIK Karyawan (7 digit) dan Nama Lengkap wajib diisi.', 'error');
      return;
    }
    if (!/^\d{7}$/.test(digitsOnlyNik)) {
      showToast('NIK wajib berupa tepat 7 digit angka karyawan.', 'error');
      return;
    }
    setIsSubmittingNewEmp(true);
    try {
      const res = await fetch('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nik: digitsOnlyNik,
          employeeCode: newEmpCode.trim() || undefined,
          name: newEmpName.trim(),
          department: newEmpDept,
          shift: isMachineDept(newEmpDept) ? newEmpShift : 'Non-Shift (Jam Kantor)',
          phone: newEmpPhone.trim() || undefined,
          role: 'Operator Produksi',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menambahkan karyawan.', 'error');
      } else {
        const createdEmp = json.data;
        showToast(`Penanggung jawab ${createdEmp.name} berhasil didaftarkan dan dipilih.`, 'info');
        setEmployeesList((prev) => [createdEmp, ...prev]);
        setEmployee(createdEmp);
        setIsQuickAddEmpOpen(false);
        setNewEmpNik('');
        setNewEmpCode('');
        setNewEmpName('');
        setNewEmpPhone('');
      }
    } catch {
      showToast('Terjadi kesalahan saat menambahkan karyawan.', 'error');
    } finally {
      setIsSubmittingNewEmp(false);
    }
  };

  // Katalog server-side per tab
  const paginatedCatalog = activeCatalogTab === 'TOOL' ? availableTools : availableInventories;
  const totalFilteredCatalog = activeCatalogTab === 'TOOL' ? totalToolsCount : totalInventoriesCount;
  const totalCatalogPages = Math.ceil(totalFilteredCatalog / catalogPageSize) || 1;

  const handleAddItem = (item: CatalogItem, type: 'TOOL' | 'INVENTORY') => {
    if (item.availableStock <= 0) {
      showToast(`Stok "${item.name}" sedang habis!`, 'error');
      return;
    }

    const existingIdx = selectedItems.findIndex((i) => i.id === item.id && i.itemType === type);
    if (existingIdx >= 0) {
      const currentQty = selectedItems[existingIdx].quantity;
      if (currentQty + 1 > item.availableStock) {
        showToast(`Maksimal stok tersedia adalah ${item.availableStock}`, 'error');
        return;
      }
      const updated = [...selectedItems];
      updated[existingIdx].quantity += 1;
      setSelectedItems(updated);
    } else {
      setSelectedItems([
        ...selectedItems,
        {
          id: item.id,
          itemType: type,
          code: item.code,
          name: item.name,
          location: item.location || 'Rak Utama',
          availableStock: item.availableStock,
          unit: item.unit || 'Unit',
          quantity: 1,
          toolUnitIds: [],
        },
      ]);
      if (type === 'TOOL' && !availableUnitsByToolId[item.id]) {
        void ensureToolUnitsLoaded(item.id);
      }
    }
  };

  const handleUpdateQty = (index: number, newQty: number) => {
    const item = selectedItems[index];
    if (newQty <= 0) {
      handleRemoveItem(index);
      return;
    }
    if (newQty > item.availableStock) {
      showToast(`Maksimal stok tersedia adalah ${item.availableStock}`, 'error');
      return;
    }
    const updated = [...selectedItems];
    updated[index].quantity = newQty;
    if (updated[index].toolUnitIds && updated[index].toolUnitIds.length > newQty) {
      updated[index].toolUnitIds = updated[index].toolUnitIds.slice(0, newQty);
    }
    setSelectedItems(updated);
  };

  const handleAddSpecificUnit = (itemIdx: number, unitId: string) => {
    if (!unitId) return;
    setSelectedItems((prev) =>
      prev.map((it, idx) => {
        if (idx !== itemIdx) return it;
        const current = it.toolUnitIds || [];
        if (current.includes(unitId)) return it;
        if (current.length >= it.quantity) {
          return { ...it, toolUnitIds: [...current.slice(0, Math.max(0, it.quantity - 1)), unitId] };
        }
        return { ...it, toolUnitIds: [...current, unitId] };
      })
    );
  };

  const handleRemoveSpecificUnit = (itemIdx: number, unitId: string) => {
    setSelectedItems((prev) =>
      prev.map((it, idx) => {
        if (idx !== itemIdx) return it;
        return {
          ...it,
          toolUnitIds: (it.toolUnitIds || []).filter((idVal) => idVal !== unitId),
        };
      })
    );
  };

  const handleRemoveItem = (index: number) => {
    const removed = selectedItems[index];
    setSelectedItems((prev) => prev.filter((_, idx) => idx !== index));
    if (removed) {
      showToast(`${removed.name} dihapus dari daftar pinjam.`, 'info');
    }
  };

  const handleClearSelectedItems = async () => {
    if (selectedItems.length <= 1) {
      setSelectedItems([]);
      return;
    }
    const ok = await confirm({
      title: 'Kosongkan Daftar Barang',
      message: `Hapus semua (${selectedItems.length}) jenis barang yang sudah dipilih dari keranjang?`,
      confirmText: 'Ya, Kosongkan',
      cancelText: 'Batal',
      type: 'warning',
    });
    if (ok) {
      setSelectedItems([]);
      showToast('Daftar barang pinjam dikosongkan.', 'info');
    }
  };

  const totalUnitsSelected = selectedItems.reduce((acc, cur) => acc + cur.quantity, 0);

  const handleSubmitCheckout = async () => {
    if (!employee) {
      showToast('Harap pilih 1 karyawan penanggung jawab terlebih dahulu.', 'error');
      setCurrentView('PIC');
      return;
    }
    if (selectedItems.length === 0) {
      showToast('Pilih minimal 1 perkakas atau aset untuk dipinjam.', 'error');
      setCurrentView('ITEMS');
      return;
    }
    if (!expectedReturnDate) {
      showToast('Tentukan batas tenggat waktu pengembalian.', 'error');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        employeeId: employee.id,
        expectedReturnDate: new Date(expectedReturnDate).toISOString(),
        purpose: purpose.trim() || 'Peminjaman Operasional Produksi',
        notes,
        items: selectedItems.map((i) => ({
          id: i.id,
          itemType: i.itemType,
          quantity: i.quantity,
          toolUnitId: i.toolUnitIds?.[0] || i.toolUnitId,
          toolUnitIds: i.toolUnitIds && i.toolUnitIds.length > 0 ? i.toolUnitIds : undefined,
        })),
      };

      const res = await fetch('/api/loans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || 'Gagal menyimpan transaksi peminjaman.');
      }

      setCompletedTx({
        transactionNumber: json.data?.transactionNumber || 'LOAN-TERCATAT',
        employeeName: employee.name,
        employeeNik: employee.nik,
        employeeDept: employee.department,
        itemCount: totalUnitsSelected,
        expectedReturnDate,
        items: [...selectedItems],
      });

      setSelectedItems([]);
      setAvailableUnitsByToolId({});
      invalidateDashboardSummaryCache();
      fetchCatalog();
      showToast('Peminjaman perkakas berhasil dicatat.', 'info');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Terjadi kesalahan sistem saat menyimpan transaksi.';
      showToast(message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStartNewTransaction = () => {
    setCompletedTx(null);
    setSelectedItems([]);
    setAvailableUnitsByToolId({});
    setDeadlinePreset(8);
    setPurpose('');
    setNotes('');
    setCurrentView('PIC');
  };

  return (
    <AppShell>
      <div className="space-y-4 pb-4 max-w-3xl mx-auto">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-sm sm:text-base lg:text-lg font-semibold font-heading text-slate-900 tracking-tight">
              Peminjaman Perkakas &amp; Inventaris
            </h1>
            <p className="text-xs text-slate-500">
              Pencatatan peminjaman alat dengan 1 penanggung jawab tunggal dan pemotongan stok atomik
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/returns"
              className="min-h-[40px] sm:min-h-[34px] inline-flex items-center px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Menu Pengembalian
            </Link>
          </div>
        </div>

        {/* JIKA TRANSAKSI BARU SAJA SELESAI: Tampilkan Bukti Transaksi Saja (Tanpa Form di Bawahnya) */}
        {completedTx ? (
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <span className="text-[11px] font-semibold text-slate-500 block">
                  Bukti Pencatatan Peminjaman
                </span>
                <h2 className="text-sm font-bold font-heading text-slate-900 mt-0.5 tabular-nums">
                  No. Transaksi {completedTx.transactionNumber}
                </h2>
              </div>
              <span className="text-xs font-semibold text-[#1E40AF]">
                Tercatat di Database
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div>
                <span className="text-[11px] text-slate-500 block">Penanggung Jawab Peminjaman</span>
                <span className="font-bold text-slate-900 text-xs">
                  {completedTx.employeeName} ({completedTx.employeeNik})
                </span>
                <span className="text-[11px] text-slate-600 block">
                  {completedTx.employeeDept}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 block">Batas Waktu Pengembalian</span>
                <span className="font-bold text-slate-900 text-xs tabular-nums">
                  {new Date(completedTx.expectedReturnDate).toLocaleString('id-ID')}
                </span>
                <span className="text-[11px] text-slate-600 block">
                  Total Dipinjam {completedTx.itemCount} unit
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-semibold text-slate-800 block">Rincian Alat yang Dipinjam</span>
              <div className="divide-y divide-slate-100 border-y border-slate-100">
                {completedTx.items.map((item: SelectedItem) => (
                  <div key={`${item.itemType}-${item.id}`} className="py-2 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900 tabular-nums">{item.code}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-medium text-slate-800">{item.name}</span>
                    </div>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {item.quantity} {item.unit}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <Link
                href="/returns"
                className="min-h-[40px] sm:min-h-[36px] inline-flex items-center px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
              >
                Lihat Daftar Pengembalian
              </Link>
              <button
                type="button"
                onClick={handleStartNewTransaction}
                className="min-h-[40px] sm:min-h-[36px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
              >
                + Buat Peminjaman Baru
              </button>
            </div>
          </div>
        ) : (
          /* SATU KARTU FORMULIR FOKUS (Berpindah Layar dengan Lanjut / Kembali) */
          <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
            {/* LAYAR 1: PENANGGUNG JAWAB PEMINJAMAN (1 ORANG) */}
            {currentView === 'PIC' && (
              <div className="space-y-4">
                <div className="pb-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider">
                      Penanggung Jawab Peminjaman
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Pilih 1 karyawan yang bertanggung jawab atas pengambilan perkakas ini
                    </p>
                  </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          rfidMqtt.status === 'connected' ? 'text-[#1E40AF]' : 'text-slate-600'
                        }`}
                      >
                        <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {rfidMqtt.status === 'connected'
                            ? 'Tap Kartu RFID Operator Siap'
                            : 'Stasiun RFID Offline'}
                        </span>
                      </span>
                      <Link
                        href="/rfid"
                        target="_blank"
                        className="font-semibold text-[#1E40AF] hover:underline"
                      >
                        Atur RFID &rarr;
                      </Link>
                    </div>
                  </div>

                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Nama Karyawan / Penanggung Jawab *
                    </label>
                    <span className="text-xs text-slate-600">
                      Tap kartu RFID operator di ESP32, cari NIK, atau scan barcode USR-
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <div className="md:col-span-9 min-w-0">
                      <ResponsiveSelect
                        ariaLabel="Pilih Karyawan Peminjam"
                        value={employee?.nik || ''}
                        onChange={(val) => handleSelectEmployeeByNik(val)}
                        placeholder={`Pilih atau cari peminjam (${activeEmployeesList.length} karyawan aktif)...`}
                        searchable
                        searchPlaceholder="Ketik nama, NIK 7 digit, barcode USR-, atau departemen..."
                        options={activeEmployeesList.map((emp) => ({
                          value: emp.nik,
                          label: emp.name,
                          subLabel: `${emp.employeeCode ? `${emp.employeeCode} · ` : ''}${emp.nik} · ${emp.department}`,
                          searchText: `${emp.userBarcode || ''} ${emp.employeeCode || ''} ${emp.nik} ${emp.department}`,
                        }))}
                      />
                    </div>

                    {/* Tombol Scan Barcode User */}
                    <div className="md:col-span-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserScanModalOpen(true);
                          setUserScanStatus('IDLE');
                          setUserScanMessage('');
                          setUserScanInputCode('');
                        }}
                        title="Scan Kartu Operator (USR-)"
                        className="flex-1 min-h-[42px] sm:min-h-0 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 hover:border-[#1E40AF] hover:text-[#1E40AF] rounded transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Scan className="w-4 h-4 text-[#1E40AF]" />
                        <span>Scan Kartu User</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsQuickAddEmpOpen(true)}
                        className="min-h-[42px] sm:min-h-0 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors whitespace-nowrap cursor-pointer"
                      >
                        + Baru
                      </button>
                    </div>
                  </div>
                </div>

                {/* Informasi Ringkas 1 Penanggung Jawab Terpilih */}
                {employee ? (
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="text-[11px] text-slate-500">Penanggung Jawab Terpilih</div>
                      <div className="font-bold text-slate-900 text-sm font-heading">
                        {employee.name} <span className="font-mono text-xs font-semibold text-slate-600">({employee.nik})</span>
                      </div>
                      <div className="text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-800">{employee.department}</span>
                        {employee.shift ? (
                          employee.shift.includes('Non-Shift') ? (
                            <> | <span className="text-slate-500 font-normal">{employee.shift}</span></>
                          ) : (
                            <> | <span className="font-semibold text-slate-800">{employee.shift} (Mesin 24 Jam)</span></>
                          )
                        ) : isMachineDept(employee.department) ? (
                          <> | <span className="font-semibold text-slate-800">Shift 1 (Mesin 24 Jam)</span></>
                        ) : (
                          <> | <span className="text-slate-600 font-normal">Non-Shift (Jam Kantor)</span></>
                        )}
                      </div>
                    </div>
                    <div className="text-left sm:text-right">
                      <span className="text-xs font-semibold text-slate-800 block">Status Aktif</span>
                      {employee.loans && employee.loans.length > 0 ? (
                        <span className="text-[11px] text-slate-800 font-semibold">
                          Memiliki {employee.loans.length} pinjaman aktif
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">
                          Tidak ada tanggungan pinjaman
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="py-5 border-t border-slate-100 text-center text-xs text-slate-600">
                    Silakan pilih 1 karyawan penanggung jawab pada dropdown di atas, atau klik &quot;+ Tambah Karyawan Baru&quot; jika nama belum terdaftar.
                  </div>
                )}

                <div className="pt-3 border-t border-slate-200 flex items-center justify-end">
                  <button
                    type="button"
                    disabled={!employee}
                    onClick={() => setCurrentView('ITEMS')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                  >
                    Lanjut Pilih Alat &rarr;
                  </button>
                </div>
              </div>
            )}

            {/* LAYAR 2: PEMILIHAN ALAT YANG DIPINJAM */}
            {currentView === 'ITEMS' && (
              <div className="space-y-3.5">
                {/* Bar Info Penanggung Jawab + Tombol Kembali */}
                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="text-slate-500 mr-1.5">Penanggung Jawab</span>
                    <span className="font-bold text-slate-900">{employee?.name}</span>
                    <span className="text-slate-600 font-mono text-[11px] ml-1">({employee?.nik})</span>
                    <span className="text-slate-600 mx-1.5">|</span>
                    <span className="text-slate-600">{employee?.department}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCurrentView('PIC')}
                    className="text-xs font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                  >
                    &larr; Ganti Penanggung Jawab
                  </button>
                </div>

                {/* Bar Cepat Scan Barcode Unit Tool */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <ScanBarcode className="w-4 h-4 text-[#1E40AF]" aria-hidden="true" />
                      <span>Scan Barcode Unit Alat (Scanner USB / Kode Unit)</span>
                    </div>
                    <span className="text-[11px] font-medium text-slate-600">
                      Barcode khusus untuk unit tool
                    </span>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={unitBarcodeInput}
                      onChange={(e) => setUnitBarcodeInput(e.target.value.toUpperCase())}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleAddUnitByBarcode(unitBarcodeInput);
                        }
                      }}
                      placeholder="Tembak scanner barcode atau ketik kode unit (contoh TOL-001-U01) lalu Enter..."
                      className="flex-1 bg-white border border-slate-300 rounded px-3 py-1.5 font-mono text-xs font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
                    />
                    <button
                      type="button"
                      disabled={unitBarcodeBusy || !unitBarcodeInput.trim()}
                      onClick={() => void handleAddUnitByBarcode(unitBarcodeInput)}
                      className="min-h-[36px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      {unitBarcodeBusy ? 'Mencari...' : '+ Tambah Barcode'}
                    </button>
                  </div>
                </div>

                {/* Filter Katalog (Dropdown 1 Warna + Input Pencarian) */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-semibold text-slate-700 whitespace-nowrap">
                      Jenis Barang
                    </label>
                    <select
                      value={activeCatalogTab}
                      onChange={(e) => {
                        setActiveCatalogTab(e.target.value as 'TOOL' | 'INVENTORY');
                        setCatalogPage(1);
                      }}
                      className="bg-white border border-slate-300 rounded px-2.5 py-2 sm:py-1.5 text-xs font-semibold text-slate-800 focus:outline-none focus:border-[#1E40AF] cursor-pointer"
                    >
                      <option value="TOOL">Tool Mesin ({totalToolsCount})</option>
                      <option value="INVENTORY">Inventaris ({totalInventoriesCount})</option>
                    </select>
                  </div>

                  <div className="flex-1 sm:max-w-xs">
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => {
                        setCatalogSearch(e.target.value);
                        setCatalogPage(1);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                        }
                      }}
                      placeholder="Cari kode barang, nama alat, atau rak..."
                      className="w-full bg-white border border-slate-300 rounded px-3 py-2 sm:py-1.5 text-xs text-slate-900 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                </div>

                {/* Daftar Katalog (Mobile Cards + Desktop Table) */}
                <div className="border border-slate-200 rounded overflow-hidden">
                  {isLoadingCatalog ? (
                    <SkeletonTable rows={5} cols={5} className="p-2" />
                  ) : paginatedCatalog.length === 0 ? (
                    <EmptyState
                      title="Barang Tidak Ditemukan"
                      description="Tidak ada perkakas yang cocok dengan kata kunci pencarian."
                      actionLabel="Reset Pencarian"
                      onAction={() => setCatalogSearch('')}
                    />
                  ) : (
                    <>
                      {/* Mobile Card View (< 768px) */}
                      <div className="md:hidden divide-y divide-slate-200">
                        {paginatedCatalog.map((item: CatalogItem) => {
                          const selectedIdx = selectedItems.findIndex(
                            (si) => si.id === item.id && si.itemType === activeCatalogTab
                          );
                          const isSelected = selectedIdx >= 0;
                          const selectedQty = isSelected ? selectedItems[selectedIdx].quantity : 0;

                          return (
                            <div key={item.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                              <div className="min-w-0 flex-1">
                                <div className="font-mono font-bold text-slate-900 tabular-nums">{item.code}</div>
                                <div className="text-[13px] font-bold text-slate-900 leading-snug mt-0.5">
                                  {item.name}
                                  {activeCatalogTab === 'TOOL' && item.isConsumable && (
                                    <span className="ml-1.5 text-[10px] font-semibold text-[#92400E]">
                                      (Habis Pakai)
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
                                  Rak {item.location || 'Utama'} |{' '}
                                  <strong className={item.availableStock > 0 ? 'text-[#1E40AF]' : 'text-[#991B1B]'}>
                                    Siap {item.availableStock} {item.unit || 'PCS'}
                                  </strong>
                                </div>
                              </div>
                              <div className="shrink-0">
                                {isSelected ? (
                                  <button
                                    type="button"
                                    onClick={() => handleAddItem(item, activeCatalogTab)}
                                    disabled={selectedQty >= item.availableStock}
                                    className="min-h-[44px] min-w-[96px] px-3.5 py-2 text-xs font-semibold rounded-md border border-[#1E40AF] bg-blue-50 text-[#1E40AF] hover:bg-blue-100 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
                                  >
                                    Terpilih ({selectedQty}) +
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleAddItem(item, activeCatalogTab)}
                                    disabled={item.availableStock <= 0}
                                    className={`min-h-[44px] min-w-[80px] px-3.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                                      item.availableStock <= 0
                                        ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                                        : 'text-white bg-[#1E40AF] hover:bg-blue-800'
                                    }`}
                                  >
                                    + Pilih
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Desktop Table (>= 768px) */}
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs min-w-[520px]">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold font-heading">
                              <th className="py-2 px-3 whitespace-nowrap">KODE</th>
                              <th className="py-2 px-3">NAMA BARANG</th>
                              <th className="py-2 px-3 whitespace-nowrap">LOKASI RAK</th>
                              <th className="py-2 px-3 text-right whitespace-nowrap text-[#1E40AF]">TERSEDIA</th>
                              <th className="py-2 px-3 text-right whitespace-nowrap w-28">PILIH</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {paginatedCatalog.map((item: CatalogItem) => {
                              const selectedIdx = selectedItems.findIndex(
                                (si) => si.id === item.id && si.itemType === activeCatalogTab
                              );
                              const isSelected = selectedIdx >= 0;
                              const selectedQty = isSelected ? selectedItems[selectedIdx].quantity : 0;

                              return (
                                <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                                  <td className="py-2 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                                    {item.code}
                                  </td>
                                  <td className="py-2 px-3 font-medium text-slate-900">
                                    <div className="truncate max-w-[220px]">{item.name}</div>
                                  </td>
                                  <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                                    {item.location || 'Rak Utama'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-[#1E40AF] tabular-nums whitespace-nowrap">
                                    {item.availableStock} {item.unit || 'PCS'}
                                  </td>
                                  <td className="py-2 px-3 text-right whitespace-nowrap">
                                    {isSelected ? (
                                      <button
                                        type="button"
                                        onClick={() => handleAddItem(item, activeCatalogTab)}
                                        disabled={selectedQty >= item.availableStock}
                                        className="px-3 py-1.5 text-xs font-semibold rounded-md border border-[#1E40AF] bg-blue-50 text-[#1E40AF] hover:bg-blue-100 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
                                      >
                                        Terpilih ({selectedQty}) +
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleAddItem(item, activeCatalogTab)}
                                        disabled={item.availableStock <= 0}
                                        className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                                          item.availableStock <= 0
                                            ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                                            : 'text-white bg-[#1E40AF] hover:bg-blue-800'
                                        }`}
                                      >
                                        + Pilih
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

                {/* Navigasi Halaman Katalog */}
                <Pagination
                  currentPage={catalogPage}
                  totalPages={totalCatalogPages}
                  totalItems={totalFilteredCatalog}
                  pageSize={catalogPageSize}
                  onPageChange={setCatalogPage}
                  itemName="barang"
                />

                {/* Ringkasan Alat Terpilih di Bawah Tabel */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800">
                      Alat yang Dipilih ({selectedItems.length} jenis, {totalUnitsSelected} unit)
                    </span>
                    {selectedItems.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearSelectedItems}
                        className="text-xs sm:text-[11px] text-slate-600 hover:text-slate-900 underline cursor-pointer py-1"
                      >
                        Kosongkan Pilihan
                      </button>
                    )}
                  </div>

                  {selectedItems.length === 0 ? (
                    <div className="text-slate-500 text-[11px]">
                      Belum ada alat yang dipilih. Klik tombol &quot;+ Pilih&quot; pada tabel di atas.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200/70">
                      {selectedItems.map((item, idx) => {
                        const unitPool =
                          item.itemType === 'TOOL' ? availableUnitsByToolId[item.id] || [] : [];
                        const chosenUnitIds = item.toolUnitIds || [];
                        const unchosenPool = unitPool.filter((u) => !chosenUnitIds.includes(u.id));

                        return (
                          <div key={`${item.itemType}-${item.id}`} className="py-2 sm:py-2 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex-1 truncate">
                                <span className="font-bold text-slate-900 tabular-nums">{item.code}</span>
                                <span className="text-slate-600 mx-1.5">|</span>
                                <span className="text-slate-800 font-medium">{item.name}</span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQty(idx, item.quantity - 1)}
                                  aria-label={`Kurangi ${item.name}`}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-7 sm:h-7 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 flex items-center justify-center font-bold text-xs cursor-pointer"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min={1}
                                  max={item.availableStock}
                                  value={item.quantity}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    if (!isNaN(val)) {
                                      handleUpdateQty(idx, Math.min(item.availableStock, Math.max(1, val)));
                                    }
                                  }}
                                  aria-label={`Jumlah ${item.name}`}
                                  className="w-12 min-h-[44px] sm:min-h-0 sm:w-11 sm:h-7 text-center font-bold text-[#1E40AF] bg-white border border-slate-300 rounded text-xs tabular-nums focus:outline-none focus:border-[#1E40AF]"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQty(idx, item.quantity + 1)}
                                  aria-label={`Tambah ${item.name}`}
                                  className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-7 sm:h-7 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 flex items-center justify-center font-bold text-xs cursor-pointer"
                                >
                                  +
                                </button>
                                <span className="text-xs sm:text-[11px] font-semibold text-slate-600 ml-0.5">
                                  {item.unit}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(idx)}
                                  className="min-h-[44px] sm:min-h-0 px-1.5 text-xs sm:text-[11px] text-slate-600 hover:text-[#991B1B] underline cursor-pointer ml-1"
                                >
                                  Hapus
                                </button>
                              </div>
                            </div>

                            {item.itemType === 'TOOL' && unitPool.length > 0 && (
                              <div className="pt-1.5 border-t border-slate-200/60 space-y-1.5">
                                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                  <span className="text-[11px] font-medium text-slate-600 shrink-0">
                                    Kode Unit Spesifik ({chosenUnitIds.length}/{item.quantity})
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <ResponsiveSelect
                                      ariaLabel={`Pilih kode unit spesifik untuk ${item.name}`}
                                      value=""
                                      onChange={(val) => {
                                        if (val) handleAddSpecificUnit(idx, val);
                                      }}
                                      placeholder={
                                        chosenUnitIds.length >= item.quantity
                                          ? 'Jumlah unit spesifik terpenuhi (ubah pilihan terakhir)'
                                          : `Pilih unit spesifik atau biarkan otomatis (${unchosenPool.length} siap)...`
                                      }
                                      searchable={unchosenPool.length > 6}
                                      searchPlaceholder="Cari kode unit atau varian..."
                                      options={unchosenPool.map((u) => ({
                                        value: u.id,
                                        label: u.unitCode,
                                        subLabel: [
                                          u.notes || '',
                                          `${u.remainingLifeMinutes.toLocaleString('id-ID')} mnt`,
                                        ]
                                          .filter(Boolean)
                                          .join(' · '),
                                        searchText: `${u.unitCode} ${u.notes || ''} ${u.supplierCode || ''}`,
                                      }))}
                                    />
                                  </div>
                                </div>
                                {chosenUnitIds.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {chosenUnitIds.map((uid) => {
                                      const uObj = unitPool.find((u) => u.id === uid);
                                      return (
                                        <span
                                          key={uid}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-slate-300 rounded font-mono text-[11px] font-semibold text-slate-800"
                                        >
                                          <span>
                                            {uObj?.unitCode || uid}
                                            {uObj?.notes ? ` (${uObj.notes})` : ''}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveSpecificUnit(idx, uid)}
                                            aria-label={`Lepas unit ${uObj?.unitCode || uid}`}
                                            className="text-slate-500 hover:text-[#991B1B] font-sans font-bold cursor-pointer"
                                          >
                                            ×
                                          </button>
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Navigasi Bawah: Kembali / Lanjut */}
                <div className="pt-3 border-t border-slate-200 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setCurrentView('PIC')}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors cursor-pointer"
                  >
                    &larr; Kembali
                  </button>
                  <button
                    type="button"
                    disabled={selectedItems.length === 0}
                    onClick={() => setCurrentView('CONFIRM')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                  >
                    Lanjut Atur Durasi ({totalUnitsSelected} Unit) &rarr;
                  </button>
                </div>
              </div>
            )}

            {/* LAYAR 3: DURASI PEMINJAMAN, TUJUAN, & KONFIRMASI SIMPAN */}
            {currentView === 'CONFIRM' && (
              <div className="space-y-4">
                <div className="pb-2.5 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider">
                      Durasi Peminjaman &amp; Konfirmasi Akhir
                    </h2>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Periksa kembali penanggung jawab, daftar alat, dan tentukan durasi pinjam
                    </p>
                  </div>
                </div>

                {/* Ringkasan Penanggung Jawab & Alat */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs space-y-2.5">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <div>
                      <span className="text-slate-500 mr-1.5">Penanggung Jawab</span>
                      <span className="font-bold text-slate-900">{employee?.name} ({employee?.nik})</span>
                      <span className="text-slate-600 mx-1.5">|</span>
                      <span className="text-slate-600">{employee?.department}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCurrentView('PIC')}
                      className="text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                    >
                      Ubah
                    </button>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-slate-500">Daftar Alat Dipinjam ({totalUnitsSelected} unit)</span>
                      <button
                        type="button"
                        onClick={() => setCurrentView('ITEMS')}
                        className="text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                      >
                        Ubah Alat
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {selectedItems.map((item) => {
                        const unitPool = availableUnitsByToolId[item.id] || [];
                        const chosenLabels = (item.toolUnitIds || [])
                          .map((uid) => unitPool.find((u) => u.id === uid)?.unitCode)
                          .filter(Boolean);
                        return (
                          <div key={`${item.itemType}-${item.id}`} className="flex items-start justify-between gap-2 text-slate-800">
                            <div className="min-w-0">
                              <strong className="font-mono">{item.code}</strong> | {item.name}
                              {chosenLabels.length > 0 && (
                                <div className="text-[11px] font-mono font-semibold text-[#1E40AF]">
                                  Unit {chosenLabels.join(', ')}
                                </div>
                              )}
                            </div>
                            <span className="font-bold tabular-nums shrink-0">
                              {item.quantity} {item.unit}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Pilihan Durasi (Dropdown 1 Warna) & Tanggal Tenggat */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Durasi Peminjaman Shift Kerja *
                    </label>
                    <select
                      value={activePreset}
                      onChange={(e) => setDeadlinePreset(Number(e.target.value))}
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus:outline-none focus:border-[#1E40AF] cursor-pointer"
                    >
                      <option value={8}>1 Shift Kerja (8 Jam)</option>
                      <option value={24}>1 Hari (24 Jam)</option>
                      <option value={72}>3 Hari (72 Jam)</option>
                      <option value={0}>Pilih Tanggal &amp; Jam Manual</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tanggal &amp; Jam Tenggat Pengembalian *
                    </label>
                    <input
                      type="datetime-local"
                      value={expectedReturnDate}
                      onChange={(e) => {
                        setExpectedReturnDate(e.target.value);
                        setActivePreset(0);
                      }}
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                </div>

                {/* Tujuan & Catatan */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tujuan / Keperluan Penugasan
                    </label>
                    <input
                      type="text"
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value)}
                      placeholder="Contoh: Pengerjaan part CNC Milling..."
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Catatan Tambahan (Opsional)
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Catatan nomor mesin, supervisor, dsb..."
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                </div>

                {/* Navigasi Bawah: Kembali / Simpan Transaksi */}
                <div className="pt-3 border-t border-slate-200 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setCurrentView('ITEMS')}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors cursor-pointer"
                  >
                    &larr; Kembali Pilih Alat
                  </button>
                  <button
                    type="button"
                    onClick={handleSubmitCheckout}
                    disabled={isSubmitting || !employee || selectedItems.length === 0}
                    className="px-5 py-2 text-xs font-bold font-heading text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded transition-colors cursor-pointer uppercase tracking-wider"
                  >
                    {isSubmitting ? 'Memproses Transaksi...' : 'Konfirmasi & Simpan Peminjaman'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* MODAL PEMINDAI BARCODE KARTU USER */}
      {isUserScanModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => setIsUserScanModalOpen(false)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-md w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center gap-2">
              <Scan className="w-4 h-4 text-[#1E40AF]" />
              <span className="text-xs font-bold font-heading text-slate-900 uppercase">
                Pemindai Barcode User (IR / USB)
              </span>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-600 leading-relaxed">
                Arahkan scanner IR/USB ke barcode kartu karyawan (format <span className="font-mono font-semibold text-slate-800">USR-...</span>) atau ketik NIK 7 digit secara manual.
              </p>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleUserBarcodeScan();
                }}
                className="space-y-3"
              >
                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-700">
                    Barcode User / NIK Karyawan
                  </label>
                  <input
                    type="text"
                    autoFocus
                    value={userScanInputCode}
                    onChange={(e) => setUserScanInputCode(e.target.value.toUpperCase())}
                    placeholder="Tembak barcode USR-... atau ketik NIK"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-3 py-2.5 font-mono text-sm font-bold text-slate-900 focus:outline-none focus:bg-white focus:border-[#1E40AF]"
                  />
                </div>

                {userScanStatus === 'SUCCESS' && (
                  <div className="p-3 bg-slate-50 border border-slate-300 rounded text-xs text-[#1E40AF] font-semibold">
                    {userScanMessage}
                  </div>
                )}

                {userScanStatus === 'ERROR' && (
                  <div className="p-3 bg-[#FEF2F2] border border-red-200 rounded text-xs text-[#991B1B] font-semibold">
                    {userScanMessage}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsUserScanModalOpen(false)}
                    className="px-3.5 py-1.5 font-medium text-slate-600 hover:text-slate-800 rounded transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={!userScanInputCode.trim()}
                    className="px-4 py-1.5 font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    Verifikasi Barcode
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CEPAT: TAMBAH KARYAWAN BARU JIKA BELUM ADA DI DAFTAR */}
      {isQuickAddEmpOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => setIsQuickAddEmpOpen(false)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-md w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50">
              <span className="text-xs font-bold font-heading text-slate-900 uppercase">
                Daftarkan Karyawan Baru
              </span>
            </div>
            <form onSubmit={handleQuickCreateEmployee} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-700">NIK Karyawan (7 Digit) *</label>
                    <span className="text-[11px] font-mono tabular-nums text-slate-600">
                      {newEmpNik.length}/7
                    </span>
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    required
                    value={newEmpNik}
                    onChange={(e) => setNewEmpNik(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="7 digit NIK karyawan"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kode Karyawan (Opsional)
                  </label>
                  <input
                    type="text"
                    value={newEmpCode}
                    onChange={(e) => setNewEmpCode(e.target.value.toUpperCase())}
                    placeholder="Contoh: EMP-0106"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 uppercase font-mono tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Nama Lengkap *</label>
                <input
                  type="text"
                  required
                  value={newEmpName}
                  onChange={(e) => setNewEmpName(e.target.value)}
                  placeholder="Nama Operator..."
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Departemen *</label>
                  <select
                    value={newEmpDept}
                    onChange={(e) => {
                      const d = e.target.value;
                      setNewEmpDept(d);
                      if (!isMachineDept(d)) {
                        setNewEmpShift('Non-Shift (Jam Kantor)');
                      } else if (newEmpShift.includes('Non-Shift')) {
                        setNewEmpShift('Shift 1 (Pagi)');
                      }
                    }}
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {DEPARTMENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    {isMachineDept(newEmpDept) ? 'Shift Kerja (Mesin 24 Jam) *' : 'Jadwal Kerja (Non-Mesin)'}
                  </label>
                  {isMachineDept(newEmpDept) ? (
                    <select
                      value={newEmpShift}
                      onChange={(e) => setNewEmpShift(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                    >
                      {SHIFT_OPTIONS.filter((opt) => opt.value.startsWith('Shift')).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.value}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      readOnly
                      value="Non-Shift (Jam Kantor)"
                      className="w-full bg-slate-100 border border-slate-200 text-slate-500 rounded px-2 py-1.5 text-xs font-medium cursor-not-allowed"
                    />
                  )}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">No. WhatsApp / Telepon</label>
                <input
                  type="text"
                  value={newEmpPhone}
                  onChange={(e) => setNewEmpPhone(e.target.value)}
                  placeholder="Contoh 081234567890"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 sm:py-1.5 text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>
              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsQuickAddEmpOpen(false)}
                  className="px-3 py-1.5 text-slate-600 hover:text-slate-800 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingNewEmp}
                  className="px-4 py-1.5 font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmittingNewEmp ? 'Menyimpan...' : 'Simpan & Pilih Karyawan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
