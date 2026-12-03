'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, RotateCcw, UserCheck, AlertTriangle } from 'lucide-react';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { resolveEmployeeBarcode } from '@/lib/user-barcode';

interface ScannedLoanItem {
  id: string;
  quantity: number;
  returnedQuantity: number;
  status: string;
  tool?: { code: string; name: string } | null;
  inventory?: { code: string; name: string } | null;
  toolUnit?: { unitCode: string } | null;
}

interface ScannedActiveLoan {
  id: string;
  transactionNumber: string;
  loanDate: string;
  expectedReturnDate: string;
  status: string;
  items: ScannedLoanItem[];
}

export interface ScannedEmployeeProfile {
  id: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  cardVersion: number;
  name: string;
  role?: string | null;
  department: string;
  shift?: string | null;
  phone?: string | null;
  email?: string | null;
  status: string;
  imageUpdatedAt?: string | null;
  loans?: ScannedActiveLoan[];
}

interface UserScanQuickModalProps {
  scannedCode: string | null;
  onClose: () => void;
}

type FetchState =
  | { status: 'loading' }
  | { status: 'ready'; employee: ScannedEmployeeProfile; fetchedAtMs: number }
  | { status: 'error'; message: string; blockedCard?: boolean };

export function UserScanQuickModal({ scannedCode, onClose }: UserScanQuickModalProps) {
  const router = useRouter();
  const [state, setState] = useState<FetchState>({ status: 'loading' });
  const openedAtRef = useRef<number>(0);

  useEffect(() => {
    if (!scannedCode) return;
    openedAtRef.current = performance.now();
    const controller = new AbortController();

    const timer = window.setTimeout(async () => {
      setState({ status: 'loading' });
      try {
        const res = await fetch(
          `/api/employees?barcode=${encodeURIComponent(scannedCode)}`,
          { signal: controller.signal }
        );
        const json = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;

        if (!res.ok || !json.data) {
          setState({
            status: 'error',
            message: json.error || `Barcode user "${scannedCode}" tidak ditemukan di sistem.`,
            blockedCard: Boolean(json.blockedCard),
          });
          return;
        }
        setState({
          status: 'ready',
          employee: json.data as ScannedEmployeeProfile,
          fetchedAtMs: Date.now(),
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setState({
          status: 'error',
          message: 'Gagal memuat identitas user dari server. Periksa koneksi server.',
        });
      }
    }, 0);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [scannedCode]);

  // Cegah suffix Enter dari scanner IR memicu tombol aksi secara tidak sengaja
  useEffect(() => {
    if (!scannedCode) return;
    const guardEnter = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && performance.now() - openedAtRef.current < 450) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', guardEnter, true);
    return () => window.removeEventListener('keydown', guardEnter, true);
  }, [scannedCode]);

  if (!scannedCode) return null;

  const handleGoToLoan = (emp: ScannedEmployeeProfile) => {
    onClose();
    router.push(`/loans?emp=${encodeURIComponent(emp.nik)}`);
  };

  const handleGoToReturn = (emp: ScannedEmployeeProfile) => {
    const activeLoans = emp.loans || [];
    onClose();
    const query =
      activeLoans.length === 1
        ? `/returns?emp=${encodeURIComponent(emp.nik)}&autoOpen=1`
        : `/returns?emp=${encodeURIComponent(emp.nik)}`;
    router.push(query);
  };

  return (
    <ModalDialog
      isOpen={Boolean(scannedCode)}
      onClose={onClose}
      title="Identitas Operator Terdeteksi"
      subtitle={`Hasil Scan Barcode: ${scannedCode}`}
      maxWidthClass="max-w-lg"
    >
      <div className="p-4 sm:p-5 space-y-4 text-xs overflow-y-auto">
        {state.status === 'loading' && (
          <div className="space-y-3 py-2" aria-busy="true">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-slate-200 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-44 bg-slate-200 rounded" />
                <div className="h-3 w-32 bg-slate-100 rounded" />
              </div>
            </div>
            <div className="h-20 bg-slate-100 rounded" />
            <div className="grid grid-cols-2 gap-3">
              <div className="h-12 bg-slate-200 rounded" />
              <div className="h-12 bg-slate-100 rounded" />
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-md border border-red-200 bg-[#FEF2F2] text-[#991B1B] flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold">
                  {state.blockedCard ? 'Kartu Barcode Sudah Diblokir' : 'Identitas Tidak Ditemukan'}
                </div>
                <p className="text-xs leading-relaxed">{state.message}</p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        )}

        {state.status === 'ready' && (() => {
          const emp = state.employee;
          const nowMs = state.fetchedAtMs;
          const activeLoans = emp.loans || [];
          const isInactive = emp.status === 'NONAKTIF';
          const displayBarcode = resolveEmployeeBarcode(emp);

          return (
            <div className="space-y-4">
              {/* Profil Utama */}
              <div className="flex items-start gap-3">
                <UserAvatar
                  src={
                    emp.imageUpdatedAt
                      ? `/api/employees/${encodeURIComponent(emp.id)}/image?v=${encodeURIComponent(emp.imageUpdatedAt)}`
                      : null
                  }
                  name={emp.name}
                  sizeClass="w-12 h-12"
                  textClass="text-base font-bold"
                  borderClass="border border-slate-300"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm sm:text-base font-bold font-heading text-slate-900 truncate">
                      {emp.name}
                    </h3>
                    <span
                      className={`text-xs font-bold ${
                        isInactive ? 'text-[#991B1B]' : 'text-[#1E40AF]'
                      }`}
                    >
                      {emp.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {emp.role || 'Operator Produksi'} · {emp.department}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-700 font-mono tabular-nums">
                    <span className="font-bold text-[#1E40AF]">{displayBarcode}</span>
                    <span>NIK {emp.nik}</span>
                    {emp.employeeCode && <span>{emp.employeeCode}</span>}
                    <span>Kartu v{emp.cardVersion || 1}</span>
                  </div>
                </div>
              </div>

              {/* Detail Profil Ringkas (Flat Divider, Tanpa Nested Card) */}
              <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                <div>
                  <span className="text-[11px] text-slate-500 block">Shift / Jadwal</span>
                  <span className="font-semibold text-slate-900">{emp.shift || 'Shift 1 (Pagi)'}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">Kontak WhatsApp</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{emp.phone || '-'}</span>
                </div>
              </div>

              {/* Peringatan Bila Karyawan Nonaktif */}
              {isInactive && (
                <div className="p-3 rounded-md border border-red-200 bg-[#FEF2F2] text-[#991B1B] text-xs font-medium">
                  Akun operator berstatus NONAKTIF / DIBLOKIR. Peminjaman alat baru tidak diizinkan.
                </div>
              )}

              {/* Daftar Pinjaman Aktif */}
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-[#1E40AF]" />
                    Pinjaman Aktif Saat Ini
                  </span>
                  <span className="font-bold text-slate-900 tabular-nums">
                    {activeLoans.length} transaksi
                  </span>
                </div>

                {activeLoans.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    Tidak ada perkakas atau aset yang sedang dipinjam oleh operator ini.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-40 overflow-y-auto">
                    {activeLoans.map((loan) => {
                      const dueMs = new Date(loan.expectedReturnDate).getTime();
                      const isOverdue = !Number.isNaN(dueMs) && dueMs < nowMs;
                      const pendingItems = loan.items.filter(
                        (it) => it.quantity - it.returnedQuantity > 0
                      );
                      return (
                        <div key={loan.id} className="px-3 py-2 flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono font-bold text-slate-900 tabular-nums">
                              {loan.transactionNumber}
                            </div>
                            <div className="text-[11px] text-slate-600 truncate">
                              {pendingItems
                                .map((it) => {
                                  const label = it.tool?.name || it.inventory?.name || 'Alat';
                                  const unitTag = it.toolUnit?.unitCode ? `[${it.toolUnit.unitCode}] ` : '';
                                  return `${unitTag}${label} (${it.quantity - it.returnedQuantity})`;
                                })
                                .join(', ')}
                            </div>
                          </div>
                          <div className="text-right shrink-0 tabular-nums">
                            <div className={`text-[11px] font-semibold ${isOverdue ? 'text-[#991B1B]' : 'text-slate-600'}`}>
                              {isOverdue ? 'Terlambat' : 'Aktif'}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              Tempo {new Date(loan.expectedReturnDate).toLocaleDateString('id-ID')}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2 Opsi Utama: Peminjaman & Pengembalian */}
              <div className="pt-3 border-t border-slate-200 space-y-2">
                <p className="text-[11px] font-semibold text-slate-600">
                  Pilih layanan yang diminta operator:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={isInactive}
                    onClick={() => handleGoToLoan(emp)}
                    className="min-h-[48px] px-4 py-2.5 rounded-md bg-[#1E40AF] hover:bg-[#1D4ED8] text-white font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ArrowUpRight className="w-4 h-4 shrink-0" />
                    <span>Peminjaman Alat</span>
                  </button>

                  <button
                    type="button"
                    disabled={activeLoans.length === 0}
                    onClick={() => handleGoToReturn(emp)}
                    className="min-h-[48px] px-4 py-2.5 rounded-md bg-white border border-slate-300 hover:border-[#1E40AF] hover:bg-slate-50 text-slate-900 font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4 shrink-0 text-[#1E40AF]" />
                    <span>
                      Pengembalian Alat ({activeLoans.length})
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Batal / Tutup
                </button>
              </div>
            </div>
          );
        })()}
      </div>
    </ModalDialog>
  );
}
