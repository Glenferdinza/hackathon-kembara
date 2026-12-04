'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { Barcode, Download, FileSpreadsheet, Printer } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { ItemImageField } from '@/components/ui/ItemImageField';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { Code128Svg } from '@/components/barcode/Code128Svg';
import type { PrintableBarcodeItem } from '@/components/qr/QrStickerModal';
import type { ImportSuccessResult } from '@/components/modals/ImportExcelModal';
import { resolveEmployeeBarcode } from '@/lib/user-barcode';
import {
  DEPARTMENT_OPTIONS,
  EMPLOYEE_ROLE_OPTIONS,
  isMachineDept,
  SHIFT_OPTIONS,
} from '@/lib/departments';

const ImportExcelModal = dynamic(
  () => import('@/components/modals/ImportExcelModal').then((m) => m.ImportExcelModal),
  { ssr: false }
);
const ExportExcelModal = dynamic(
  () => import('@/components/modals/ExportExcelModal').then((m) => m.ExportExcelModal),
  { ssr: false }
);
const BarcodeStickerModal = dynamic(
  () => import('@/components/qr/QrStickerModal').then((m) => m.BarcodeStickerModal),
  { ssr: false }
);

interface Employee {
  id: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  rfidUid?: string | null;
  name: string;
  role?: string;
  department: string;
  shift?: string;
  phone?: string;
  email?: string;
  status: string;
  cardVersion: number;
  imageUpdatedAt?: string | null;
  user?: {
    id: string;
    email: string;
    status: string;
    imageUpdatedAt?: string | null;
  } | null;
}

function getEmployeeAvatarUrl(emp: Employee): string | null {
  const ts = emp.imageUpdatedAt || emp.user?.imageUpdatedAt;
  if (!ts) return null;
  return `/api/employees/${encodeURIComponent(emp.id)}/image?v=${encodeURIComponent(String(ts))}`;
}

function toPrintableUserUnits(list: Employee[]): PrintableBarcodeItem[] {
  return list.map((emp) => ({
    id: emp.id,
    unitCode: resolveEmployeeBarcode(emp),
    title: emp.name,
    notes: `${emp.department} · NIK ${emp.nik}`,
    badgeText: `Kartu v${emp.cardVersion || 1}`,
  }));
}

export default function EmployeesPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('search') || '';
    }
    return '';
  });
  const [statusFilter, setStatusFilter] = useState('');

  // Modals
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [barcodePrintTargets, setBarcodePrintTargets] = useState<Employee[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedEmp, setSelectedEmp] = useState<Employee | null>(null);

  // Form State
  const [nik, setNik] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [rfidUidInput, setRfidUidInput] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('Operator CNC');
  const [department, setDepartment] = useState('Machining CNC');
  const [shift, setShift] = useState('Shift 1 (Pagi)');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState('AKTIF');
  const [formImageData, setFormImageData] = useState<string | null | undefined>(undefined);

  const handleDeptChange = (newDept: string) => {
    setDepartment(newDept);
    if (!isMachineDept(newDept)) {
      setShift('Non-Shift (Jam Kantor)');
    } else if (shift.includes('Non-Shift')) {
      setShift('Shift 1 (Pagi)');
    }
  };
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyEmpActionId, setBusyEmpActionId] = useState<string | null>(null);

  useEffect(() => {
    const handleGlobalSearchEvent = (e: Event) => {
      const custom = e as CustomEvent<{ search?: string }>;
      if (custom.detail && typeof custom.detail.search === 'string') {
        setSearch(custom.detail.search);
      }
    };
    window.addEventListener('ypti-global-search', handleGlobalSearchEvent);
    return () => window.removeEventListener('ypti-global-search', handleGlobalSearchEvent);
  }, []);

  const loadEmployeesData = useCallback(
    async (signal?: AbortSignal) => {
      const res = await fetch(`/api/employees?search=${encodeURIComponent(search)}`, { signal });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        showToast(errJson.error || 'Gagal memuat data anggota.', 'error');
        return;
      }
      const json = await res.json().catch(() => ({}));
      let list: Employee[] = json.data || [];
      if (statusFilter) {
        list = list.filter((e) => e.status === statusFilter);
      }
      setEmployees(list);
    },
    [search, statusFilter, showToast]
  );

  const fetchEmployees = useCallback(async () => {
    setLoading(true);
    try {
      await loadEmployeesData();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      showToast('Gagal memuat data anggota.', 'error');
    } finally {
      setLoading(false);
    }
  }, [loadEmployeesData, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        await loadEmployeesData(controller.signal);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        showToast('Gagal memuat data anggota.', 'error');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, search ? 300 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [loadEmployeesData, search, showToast]);

  const handleOpenAdd = () => {
    setNik('');
    setEmployeeCode('');
    setRfidUidInput('');
    setName('');
    setRole('Operator CNC');
    setDepartment('Machining CNC');
    setShift('Shift 1 (Pagi)');
    setPhone('');
    setEmail('');
    setFormImageData(undefined);
    setIsAddOpen(true);
  };

  const handleOpenEdit = (emp: Employee) => {
    setSelectedEmp(emp);
    setEmployeeCode(emp.employeeCode || '');
    setRfidUidInput(emp.rfidUid || '');
    setName(emp.name);
    setRole(emp.role || 'Operator CNC');
    setDepartment(emp.department);
    const rawShift = emp.shift || '';
    const normalizedShift = rawShift.toLowerCase().includes('non-shift')
      ? 'Non-Shift (Jam Kantor)'
      : rawShift || (isMachineDept(emp.department) ? 'Shift 1 (Pagi)' : 'Non-Shift (Jam Kantor)');
    setShift(normalizedShift);
    setPhone(emp.phone || '');
    setEmail(emp.email || '');
    setStatus(emp.status);
    setFormImageData(undefined);
    setIsEditOpen(true);
  };

  const handleOpenCard = (emp: Employee) => {
    setSelectedEmp(emp);
    setIsCardModalOpen(true);
  };

  // Add Employee (Hal. 7 Flowchart)
  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const digitsOnlyNik = nik.replace(/\D/g, '');
    if (!digitsOnlyNik || !name || !department) {
      showToast('NIK Karyawan (7 digit), Nama, dan Departemen wajib diisi.', 'error');
      return;
    }
    if (!/^\d{7}$/.test(digitsOnlyNik)) {
      showToast('NIK wajib berupa tepat 7 digit angka karyawan.', 'error');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nik: digitsOnlyNik,
          employeeCode: employeeCode.trim() || undefined,
          rfidUid: rfidUidInput.trim() || undefined,
          name,
          role,
          department,
          shift,
          phone,
          email,
          imageData: formImageData,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Gagal menambahkan anggota.', 'error');
        return;
      }

      const issuedPass = data.temporaryPassword || data.defaultLoginInfo?.password || '';
      const createdEmp = data.data as Employee | undefined;
      const generatedCode = createdEmp ? resolveEmployeeBarcode(createdEmp) : `USR-${digitsOnlyNik}`;
      showToast(
        issuedPass
          ? `Anggota NIK ${digitsOnlyNik} terdaftar (Barcode: ${generatedCode}). ID Login ${digitsOnlyNik} | Sandi Sementara ${issuedPass}`
          : `Anggota NIK ${digitsOnlyNik} terdaftar dengan barcode ${generatedCode}.`,
        'success'
      );
      setIsAddOpen(false);
      fetchEmployees();
      if (createdEmp) {
        setBarcodePrintTargets([createdEmp]);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncOperatorAccount = async (emp: Employee) => {
    const hasAccount = Boolean(emp.user);
    const ok = await confirm({
      title: hasAccount ? 'Reset Sandi Akun Login Operator' : 'Aktifkan Akun Login Operator',
      message: hasAccount
        ? `Reset kata sandi login Operator untuk ${emp.name} (ID ${emp.nik}) ke sandi default (operator123)? Operator wajib menggantinya saat masuk.`
        : `Buatkan akun login portal Operator untuk ${emp.name} dengan ID Login "${emp.nik}" dan sandi default (operator123)?`,
      confirmText: hasAccount ? 'Reset Sandi' : 'Aktifkan Akun',
      cancelText: 'Batal',
      type: 'primary',
    });
    if (!ok) return;

    setBusyEmpActionId(emp.id);
    try {
      const res = await fetch('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_operator_account', id: emp.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Gagal mengaktifkan akun login Operator.', 'error');
        return;
      }
      showToast(data.message || 'Akun login Operator aktif.', 'success');
      fetchEmployees();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyEmpActionId(null);
    }
  };

  // Edit / Deactivate Employee (Hal. 7 Flowchart: deactivation check)
  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmp) return;

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/employees', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedEmp.id,
          employeeCode: employeeCode.trim() || null,
          rfidUid: rfidUidInput.trim() || null,
          name,
          role,
          department,
          shift,
          phone,
          email,
          status,
          imageData: formImageData,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Gagal memperbarui data.', 'error');
        return;
      }

      showToast('Data anggota berhasil diperbarui.', 'success');
      setIsEditOpen(false);
      fetchEmployees();
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Kartu Hilang / Rusak (Hal. 7 Flowchart: Blokir kartu lama, versi +1)
  const handleReplaceCard = async (emp: Employee) => {
    const ok = await confirm({
      title: 'Konfirmasi Penerbitan Kartu Pengganti',
      message: `Konfirmasi penerbitan kartu baru untuk ${emp.nik} (${emp.name})? Versi kartu saat ini (v${emp.cardVersion}) akan dibatalkan/diblokir dan dinaikkan menjadi v${emp.cardVersion + 1}.`,
      confirmText: `Terbitkan Kartu v${emp.cardVersion + 1}`,
      cancelText: 'Batal',
      type: 'warning',
    });
    if (!ok) return;

    setBusyEmpActionId(emp.id);
    try {
      const res = await fetch('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'replace_card', id: emp.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Gagal menerbitkan kartu baru.', 'error');
        return;
      }

      showToast(`Kartu baru berhasil diterbitkan: Versi ${data.data.cardVersion} (${data.data.userBarcode || ''})`, 'success');
      fetchEmployees();
      if (selectedEmp && selectedEmp.id === emp.id) {
        setSelectedEmp(data.data);
      }
      if (barcodePrintTargets && barcodePrintTargets.length === 1 && barcodePrintTargets[0].id === emp.id) {
        setBarcodePrintTargets([data.data]);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyEmpActionId(null);
    }
  };

  const selectedEmployeesList = useMemo(
    () => employees.filter((emp) => selectedIds.has(emp.id)),
    [employees, selectedIds]
  );

  const allVisibleSelected =
    employees.length > 0 && employees.every((emp) => selectedIds.has(emp.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(employees.map((e) => e.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleOpenBatchPrint = () => {
    const targets = selectedEmployeesList.length > 0 ? selectedEmployeesList : employees;
    if (targets.length === 0) {
      showToast('Belum ada data karyawan untuk dicetak barcodenya.', 'error');
      return;
    }
    setBarcodePrintTargets(targets);
  };

  const handleImportSuccess = (result?: ImportSuccessResult) => {
    fetchEmployees();
    if (result?.createdEmployees && result.createdEmployees.length > 0) {
      const importedList = result.createdEmployees.map((emp) => ({
        ...emp,
        role: emp.role || 'Operator CNC',
        shift: emp.shift || 'Shift 1 (Pagi)',
        phone: emp.phone || undefined,
        email: emp.email || undefined,
      }));
      setBarcodePrintTargets(importedList);
    }
  };

  return (
    <AppShell>
      <div className="space-y-3 pb-4">
        {/* Header - Data Anggota & Barcode User */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h1 className="text-sm sm:text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
                Data Karyawan
              </h1>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                ({employees.length} karyawan)
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Pengelolaan NIK, barcode unik user otomatis (USR-), departemen, shift kerja, dan cetak stiker
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
            <RefreshButton onRefresh={fetchEmployees} loading={loading} />
            <button
              type="button"
              onClick={handleOpenBatchPrint}
              disabled={employees.length === 0}
              className="min-h-[42px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>
                {selectedEmployeesList.length > 0
                  ? `Cetak Barcode (${selectedEmployeesList.length})`
                  : 'Cetak / Unduh Barcode'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => window.open('/api/excel/template?type=employee', '_blank')}
              className="min-h-[42px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Template XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => setIsImportOpen(true)}
              className="min-h-[42px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Impor CSV / XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => setIsExportOpen(true)}
              className="min-h-[42px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Ekspor CSV / XLSX</span>
            </button>
            <button
              type="button"
              onClick={handleOpenAdd}
              className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap cursor-pointer"
            >
              + Tambah Anggota
            </button>
          </div>
        </div>

        {/* Unified Table Container: Toolbar + Mobile Cards / Desktop Table */}
        <div className="border border-slate-200 rounded-lg bg-white overflow-hidden">
          <div className="px-3.5 sm:px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white">
            <div className="w-full sm:max-w-xs">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari NIK, nama, departemen..."
                className="w-full min-h-[42px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs text-slate-800 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <label className="text-xs text-slate-500 font-medium whitespace-nowrap">Filter Status</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="flex-1 sm:flex-initial min-w-0 max-w-full min-h-[42px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-2.5 py-2 sm:py-1.5 text-xs text-slate-700 focus:outline-none focus:border-[#1E40AF]"
              >
                <option value="">Semua Status</option>
                <option value="AKTIF">Aktif</option>
                <option value="NONAKTIF">Nonaktif / Diblokir</option>
              </select>
              {(search || statusFilter) && (
                <button
                  onClick={() => { setSearch(''); setStatusFilter(''); }}
                  className="text-xs text-slate-500 hover:text-slate-800 underline px-1"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <SkeletonTable rows={7} cols={9} className="p-2" />
          ) : employees.length === 0 ? (
            <EmptyState
              title="Tidak Ada Anggota Ditemukan"
              description="Tidak ada data karyawan yang cocok dengan kata kunci pencarian atau filter status."
              actionLabel="Reset Filter"
              onAction={() => { setSearch(''); setStatusFilter(''); }}
            />
          ) : (
            <>
              {/* Mobile Card View (< 768px) */}
              <div className="md:hidden divide-y divide-slate-200">
              {employees.map((emp) => (
                <div key={emp.id} className="p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <UserAvatar
                        src={getEmployeeAvatarUrl(emp)}
                        name={emp.name}
                        sizeClass="w-10 h-10"
                        textClass="text-xs"
                      />
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 tabular-nums">
                          {emp.nik}
                          {emp.employeeCode && (
                            <span className="ml-2 text-slate-600 font-medium">({emp.employeeCode})</span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] font-semibold text-[#1E40AF] tabular-nums mt-0.5">
                          {resolveEmployeeBarcode(emp)}
                        </div>
                        {emp.rfidUid && (
                          <div className="font-mono text-[11px] font-semibold text-slate-700 tabular-nums mt-0.5">
                            RFID: {emp.rfidUid}
                          </div>
                        )}
                        <div className="text-[13px] font-bold text-slate-900 mt-0.5">{emp.name}</div>
                        <div className="text-xs text-slate-600 mt-0.5">
                          {emp.role || 'Operator CNC'} | {emp.department}
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
                          {isMachineDept(emp.department) ? (emp.shift || 'Shift 1 (Pagi)') : 'Non-Shift (Jam Kantor)'} | WA {emp.phone || '-'}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className={`text-xs font-bold ${emp.status === 'AKTIF' ? 'text-[#1E40AF]' : 'text-slate-600'}`}>
                        {emp.status}
                      </span>
                      <div className="text-[11px] text-slate-600 tabular-nums mt-0.5">Kartu v{emp.cardVersion || 1}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={busyEmpActionId === emp.id}
                      onClick={() => handleSyncOperatorAccount(emp)}
                      className="min-h-[42px] px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold text-xs text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      {busyEmpActionId === emp.id
                        ? 'Memproses...'
                        : emp.user
                        ? 'Reset Akun Portal'
                        : '+ Aktifkan Login'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setBarcodePrintTargets([emp])}
                      className="min-h-[42px] px-2.5 py-1.5 rounded border border-[#1E40AF] bg-white font-semibold text-xs text-[#1E40AF] hover:bg-blue-50 cursor-pointer"
                    >
                      Cetak / Unduh Barcode
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenCard(emp)}
                      className="min-h-[42px] px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Kartu ID
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(emp)}
                      className="min-h-[42px] px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Edit Data
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[1020px]">
                <thead className="border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider bg-slate-50/70">
                  <tr>
                    <th className="py-2.5 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        aria-label="Pilih semua karyawan"
                        className="rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF] cursor-pointer"
                      />
                    </th>
                    <th className="py-2.5 px-3 whitespace-nowrap">NIK &amp; BARCODE USER</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">NAMA LENGKAP</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">PERAN / JABATAN</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">DEPARTEMEN</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">SHIFT / JADWAL KERJA</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">KONTAK WHATSAPP</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">AKUN PORTAL</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">VERSI KARTU</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(emp.id)}
                          onChange={() => toggleSelectOne(emp.id)}
                          aria-label={`Pilih ${emp.name}`}
                          className="rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF] cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                        <div>{emp.nik}</div>
                        <div className="text-[11px] font-mono font-semibold text-[#1E40AF]">
                          {resolveEmployeeBarcode(emp)}
                        </div>
                        {emp.rfidUid && (
                          <div className="text-[11px] font-mono font-semibold text-slate-700">
                            RFID: {emp.rfidUid}
                          </div>
                        )}
                        {emp.employeeCode && (
                          <div className="text-[11px] font-medium text-slate-500">{emp.employeeCode}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <UserAvatar
                            src={getEmployeeAvatarUrl(emp)}
                            name={emp.name}
                            sizeClass="w-7 h-7"
                            textClass="text-[10px]"
                          />
                          <span>{emp.name}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {emp.role || 'Operator CNC'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {emp.department}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {isMachineDept(emp.department) ? (
                          <span className="text-slate-800 font-medium">{emp.shift || 'Shift 1 (Pagi)'}</span>
                        ) : (
                          <span className="text-slate-600 font-normal">Non-Shift (Jam Kantor)</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap tabular-nums">
                        {emp.phone || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busyEmpActionId === emp.id}
                          onClick={() => handleSyncOperatorAccount(emp)}
                          title={emp.user ? 'Klik untuk reset sandi Operator' : 'Klik untuk aktifkan akun login Operator'}
                          className={`px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer transition-colors disabled:opacity-50 ${
                            emp.user
                              ? 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {busyEmpActionId === emp.id
                            ? 'Memproses...'
                            : emp.user
                            ? 'Akun Aktif'
                            : '+ Aktifkan Login'}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span className="text-xs font-medium text-slate-700 tabular-nums">
                          v{emp.cardVersion || 1}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap text-xs font-semibold">
                        {emp.status === 'AKTIF' ? (
                          <span className="text-[#1E40AF]">{emp.status}</span>
                        ) : (
                          <span className="text-slate-600">{emp.status}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setBarcodePrintTargets([emp])}
                            aria-label="Cetak atau Unduh Barcode User"
                            title="Cetak / Unduh Barcode User"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-[#1E40AF] hover:bg-blue-50 hover:border-[#1E40AF] flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Barcode className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenCard(emp)}
                            aria-label="Pratinjau Kartu Identitas"
                            title="Pratinjau Kartu Identitas"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M15 9h3.75M15 12h3.75M15 15h3.75M4.5 19.5h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5zm6-10.125a1.875 1.875 0 11-3.75 0 1.875 1.875 0 013.75 0zm1.294 6.336a6.721 6.721 0 01-3.17.789 6.721 6.721 0 01-3.168-.789 3.376 3.376 0 016.338 0z"
                              />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(emp)}
                            aria-label="Edit Data Anggota"
                            title="Edit Data Anggota"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
                              />
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        </div>
      </div>

      {/* MODAL 1 TAMBAH ANGGOTA */}
      <ModalDialog
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        title="Tambah Anggota Baru"
        subtitle="Pendaftaran Identitas & Penugasan Anggota"
        maxWidthClass="max-w-lg"
        preventClose={isSubmitting}
      >
            <form onSubmit={handleAddSubmit} className="p-4 sm:p-5 space-y-3 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-700">
                      NIK Karyawan (7 Digit Angka) *
                    </label>
                    <span className="text-[11px] font-mono tabular-nums text-slate-600">
                      {nik.length}/7
                    </span>
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    required
                    value={nik}
                    onChange={(e) => setNik(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="Masukkan 7 digit NIK karyawan"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kode Karyawan Internal (Opsional)
                  </label>
                  <input
                    type="text"
                    value={employeeCode}
                    onChange={(e) => setEmployeeCode(e.target.value.toUpperCase())}
                    placeholder="Contoh EMP-0106"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 uppercase font-mono tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>

              <div className="px-3 py-2 rounded border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-600 font-medium">Barcode Otomatis User (Code 128)</span>
                <span className="font-mono font-bold text-[#1E40AF] tabular-nums">
                  {nik.length === 7 ? `USR-${nik}` : 'USR-<7 digit NIK>'}
                </span>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  UID Kartu RFID Operator (Opsional)
                </label>
                <input
                  type="text"
                  value={rfidUidInput}
                  onChange={(e) => setRfidUidInput(e.target.value.toUpperCase())}
                  placeholder="Contoh: A3 4F 2B 11 (bisa didaftarkan nanti lewat Stasiun RFID)"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono uppercase tabular-nums focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">
                  Foto Profil Karyawan
                </label>
                <ItemImageField
                  variant="avatar"
                  maxDim={512}
                  existingUrl={null}
                  value={formImageData}
                  onChange={setFormImageData}
                  onError={(msg) => showToast(msg, 'error')}
                  fallbackInitials={name ? name.charAt(0).toUpperCase() : 'OP'}
                  helperText="Opsional. Foto tampil pada profil header, Kartu ID, dan popup scan barcode."
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nama Lengkap *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh Ahmad Fauzi"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Peran / Jabatan *
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {EMPLOYEE_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Departemen *
                  </label>
                  <select
                    value={department}
                    onChange={(e) => handleDeptChange(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {DEPARTMENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Jadwal / Shift Kerja *
                  </label>
                  <select
                    value={shift}
                    onChange={(e) => setShift(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {SHIFT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] text-slate-500 mt-0.5 block">
                    {isMachineDept(department)
                      ? 'Departemen mesin 24 jam umumnya beroperasi 3 shift.'
                      : 'Divisi non-lapangan (design, marketing, admin) beroperasi non-shift.'}
                  </span>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    WhatsApp (Notifikasi)
                  </label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="628123456789"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Email Perusahaan (Opsional)
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ahmad.fauzi@ypti.co.id"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="min-h-[40px] sm:min-h-0 px-3.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? 'Menyimpan...' : 'Simpan Anggota'}
                </button>
              </div>
            </form>
      </ModalDialog>

      {/* MODAL 2 EDIT ANGGOTA & STATUS BLOKIR */}
      <ModalDialog
        isOpen={Boolean(isEditOpen && selectedEmp)}
        onClose={() => setIsEditOpen(false)}
        preventClose={isSubmitting}
        maxWidthClass="max-w-lg"
      >
        {selectedEmp && (
          <>
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50/50 shrink-0">
              <h2 className="text-xs font-bold font-heading text-slate-900 uppercase">
                Edit Data Anggota {selectedEmp.nik}
              </h2>
              <p className="text-[11px] text-slate-500">
                Ubah data atau kelola status aktif dan blokir kartu
              </p>
            </div>

            <form onSubmit={handleEditSubmit} className="p-4 sm:p-5 space-y-3 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    NIK Karyawan (Tidak Dapat Diubah)
                  </label>
                  <input
                    type="text"
                    disabled
                    value={selectedEmp.nik}
                    className="w-full bg-slate-100 border border-slate-200 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-600"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kode Karyawan Internal (Opsional)
                  </label>
                  <input
                    type="text"
                    value={employeeCode}
                    onChange={(e) => setEmployeeCode(e.target.value.toUpperCase())}
                    placeholder="Contoh EMP-0106"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 uppercase font-mono tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>

              <div className="px-3 py-2 rounded border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-600 font-medium">Barcode Otomatis User (Code 128)</span>
                <span className="font-mono font-bold text-[#1E40AF] tabular-nums">
                  {resolveEmployeeBarcode(selectedEmp)}
                </span>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block font-semibold text-slate-700">
                    UID Kartu RFID Operator (Opsional)
                  </label>
                  <Link
                    href={`/rfid?mode=register&nik=${encodeURIComponent(selectedEmp.nik)}`}
                    className="text-[11px] font-semibold text-[#1E40AF] hover:underline"
                  >
                    Tap via Stasiun RFID &rarr;
                  </Link>
                </div>
                <input
                  type="text"
                  value={rfidUidInput}
                  onChange={(e) => setRfidUidInput(e.target.value.toUpperCase())}
                  placeholder="Contoh: A3 4F 2B 11 (kosongkan untuk melepas kartu)"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono uppercase tabular-nums focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">
                  Foto Profil Karyawan
                </label>
                <ItemImageField
                  variant="avatar"
                  maxDim={512}
                  existingUrl={null}
                  value={formImageData}
                  onChange={setFormImageData}
                  onError={(msg) => showToast(msg, 'error')}
                  fallbackInitials={name ? name.charAt(0).toUpperCase() : 'OP'}
                  helperText="Opsional. Foto tampil pada profil header, Kartu ID, dan popup scan barcode."
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nama Lengkap *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Peran / Jabatan
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {EMPLOYEE_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Departemen
                  </label>
                  <select
                    value={department}
                    onChange={(e) => handleDeptChange(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {DEPARTMENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Jadwal / Shift Kerja *
                  </label>
                  <select
                    value={shift}
                    onChange={(e) => setShift(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {SHIFT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] text-slate-500 mt-0.5 block">
                    {isMachineDept(department)
                      ? 'Departemen mesin 24 jam umumnya beroperasi 3 shift.'
                      : 'Divisi non-lapangan (design, marketing, admin) beroperasi non-shift.'}
                  </span>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Status Akun &amp; Kartu
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-slate-800 focus:outline-none focus:border-[#1E40AF]"
                  >
                    <option value="AKTIF">AKTIF (Dapat Meminjam)</option>
                    <option value="NONAKTIF">NONAKTIF (Kartu Diblokir)</option>
                  </select>
                </div>
              </div>

              <div className="pt-2">
                <label className="block font-semibold text-slate-700 mb-1">
                  Kontak WhatsApp
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="pt-2">
                <label className="block font-semibold text-slate-700 mb-1.5">
                  Foto Profil Karyawan
                </label>
                <ItemImageField
                  variant="avatar"
                  maxDim={512}
                  existingUrl={getEmployeeAvatarUrl(selectedEmp)}
                  value={formImageData}
                  onChange={setFormImageData}
                  onError={(msg) => showToast(msg, 'error')}
                  fallbackInitials={selectedEmp.name.charAt(0).toUpperCase()}
                  helperText="Opsional. PNG/JPG/WEBP, otomatis disinkronkan dengan akun portal Operator."
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditOpen(false)}
                  className="min-h-[40px] sm:min-h-0 px-3.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </>
        )}
      </ModalDialog>

      {/* MODAL 3 PRATINJAU KARTU ANGGOTA RESMI PT YPTI */}
      <ModalDialog
        isOpen={Boolean(isCardModalOpen && selectedEmp)}
        onClose={() => setIsCardModalOpen(false)}
        maxWidthClass="max-w-sm"
      >
        {selectedEmp && (
          <>
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50">
              <span className="text-xs font-bold font-heading text-slate-900 uppercase">
                Kartu Tanda Anggota PT YPTI
              </span>
            </div>

            <div className="p-5 text-xs flex flex-col items-center">
              {/* Card Body - Flat Pure White Industrial */}
              <div
                id="printable-employee-card"
                className="w-full border-2 border-slate-800 rounded-md p-4 bg-white text-center shadow-xs"
              >
                <div className="border-b border-slate-200 pb-2 mb-3 flex items-center justify-between">
                  <div className="text-left">
                    <p className="text-[10px] font-bold text-slate-900 tracking-wider">
                      PT YOGYA PRESISI TEHNIKATAMA INDUSTRI
                    </p>
                    <p className="text-[9px] text-slate-500 uppercase font-semibold">
                      TOOL ROOM &amp; INVENTORY ID CARD
                    </p>
                  </div>
                  <span className="text-[10px] font-bold text-slate-600 tabular-nums">
                    v{selectedEmp.cardVersion || 1}
                  </span>
                </div>

                {/* Photo & Identity */}
                <div className="my-3 flex flex-col items-center">
                  <div className="mb-2">
                    <UserAvatar
                      src={getEmployeeAvatarUrl(selectedEmp)}
                      name={selectedEmp.name}
                      sizeClass="w-16 h-16"
                      textClass="text-lg font-bold"
                      borderClass="border-2 border-slate-300"
                    />
                  </div>
                  <h3 className="font-bold font-heading text-slate-900 text-sm">
                    {selectedEmp.name}
                  </h3>
                  <div className="mt-1 space-y-0.5">
                    <span className="text-xs font-bold tracking-widest text-slate-900 font-mono tabular-nums block">
                      NIK {selectedEmp.nik}
                    </span>
                    {selectedEmp.rfidUid && (
                      <span className="text-[10px] font-mono font-semibold text-[#1E40AF] tabular-nums block">
                        RFID {selectedEmp.rfidUid}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-medium text-slate-700 mt-2">
                    {selectedEmp.role || 'Operator CNC'}
                  </p>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    {selectedEmp.department} | {selectedEmp.shift || 'Shift 1'}
                  </p>
                  <p className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                    Kontak {selectedEmp.phone || '-'}
                  </p>
                </div>

                <div className="mt-3 pt-3 border-t border-slate-200 flex flex-col items-center">
                  <Code128Svg
                    value={resolveEmployeeBarcode(selectedEmp)}
                    barHeight={42}
                    quietZoneModules={10}
                    className="w-full max-w-[230px] h-11"
                    ariaLabel={`Barcode ${resolveEmployeeBarcode(selectedEmp)}`}
                  />
                  <span className="mt-1 font-mono text-[11px] font-bold text-slate-900 tracking-wider tabular-nums">
                    {resolveEmployeeBarcode(selectedEmp)}
                  </span>
                </div>

                <div className="mt-3 pt-2 border-t border-slate-100 text-[9px] text-slate-500">
                  Kartu resmi tanda pengenal peminjaman dan pengembalian perkakas PT YPTI.
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-4 w-full flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setIsCardModalOpen(false)}
                  className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Tutup
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyEmpActionId === selectedEmp.id}
                    onClick={() => handleReplaceCard(selectedEmp)}
                    className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs text-slate-700 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyEmpActionId === selectedEmp.id ? 'Menerbitkan...' : 'Ganti Kartu'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const empToPrint = selectedEmp;
                      setIsCardModalOpen(false);
                      setBarcodePrintTargets([empToPrint]);
                    }}
                    className="min-h-[40px] sm:min-h-0 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer"
                  >
                    Cetak / Unduh Stiker
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </ModalDialog>

      <ImportExcelModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        defaultType="employee"
        allowedTypes={['employee']}
        onImportSuccess={handleImportSuccess}
      />

      {isExportOpen && (
        <ExportExcelModal
          isOpen={true}
          onClose={() => setIsExportOpen(false)}
          defaultType="employees"
          allowedTypes={['employees']}
        />
      )}

      <BarcodeStickerModal
        isOpen={Boolean(barcodePrintTargets && barcodePrintTargets.length > 0)}
        onClose={() => setBarcodePrintTargets(null)}
        modalTitle={`Cetak & Unduh Barcode User (${barcodePrintTargets?.length ?? 0} Orang)`}
        toolCode={
          barcodePrintTargets && barcodePrintTargets.length === 1
            ? resolveEmployeeBarcode(barcodePrintTargets[0])
            : 'YPTI-USER'
        }
        toolName={
          barcodePrintTargets && barcodePrintTargets.length === 1
            ? barcodePrintTargets[0].name
            : `${barcodePrintTargets?.length ?? 0} Karyawan PT YPTI`
        }
        toolSpecs="Barcode Khusus Operator (USR-) · Tidak Bentrok Dengan Kode Alat"
        units={barcodePrintTargets ? toPrintableUserUnits(barcodePrintTargets) : []}
        defaultLayout="STANDAR"
        extraHeaderActions={
          barcodePrintTargets && barcodePrintTargets.length === 1 ? (
            <button
              type="button"
              disabled={busyEmpActionId === barcodePrintTargets[0].id}
              onClick={() => void handleReplaceCard(barcodePrintTargets[0])}
              className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors disabled:opacity-50 cursor-pointer"
            >
              {busyEmpActionId === barcodePrintTargets[0].id ? 'Menerbitkan...' : 'Terbitkan Ulang Versi'}
            </button>
          ) : null
        }
      />
    </AppShell>
  );
}
