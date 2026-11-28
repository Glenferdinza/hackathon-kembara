'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import {
  ArrowLeftRight,
  ArrowRight,
  FilePlus2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { formatUsageWindowLabel } from '@/lib/usage-time';
import {
  fetchOperatorSummary,
  invalidateOperatorSummaryCache,
} from '@/lib/dashboard-client';

interface AssignedUnit {
  id: string;
  unitCode: string;
  maxLifeMinutes: number;
  remainingLifeMinutes: number;
}

interface ReadyRequest {
  id: string;
  requestNumber: string;
  purpose?: string | null;
  expectedReturnDate: string;
  admin?: { name: string } | null;
  items: Array<{
    id: string;
    itemType: string;
    requestedQty: number;
    tool?: { code: string; name: string; location: string } | null;
    inventory?: { code: string; name: string; location: string } | null;
    assignedUnits?: AssignedUnit[];
  }>;
}

interface IncomingHandover {
  id: string;
  handoverNumber: string;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  proofImageData?: string | null;
  conditionNotes?: string | null;
  createdAt: string;
  fromEmployee: { nik: string; name: string; shift?: string | null; department: string };
  toolUnit?: {
    unitCode: string;
    maxLifeMinutes: number;
    remainingLifeMinutes: number;
  } | null;
  loanItem: {
    tool?: { code: string; name: string; lifeAlertPercent: number } | null;
    inventory?: { code: string; name: string } | null;
  };
  loanTransaction: { transactionNumber: string; expectedReturnDate: string };
}

interface HeldItemSummary {
  id: string;
  quantity: number;
  returnedQuantity?: number;
  tool?: { id: string; code: string; name: string; location: string } | null;
  inventory?: { id: string; code: string; name: string; location: string } | null;
  toolUnit?: {
    id: string;
    unitCode: string;
    maxLifeMinutes: number;
    remainingLifeMinutes: number;
  } | null;
  loanTransaction: {
    id: string;
    transactionNumber: string;
    expectedReturnDate: string;
    purpose?: string | null;
  };
  handovers?: Array<{ id: string }>;
  returnRequests?: Array<{ id: string }>;
}

export default function OperatorDashboardPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [loading, setLoading] = useState(true);
  const [readyRequests, setReadyRequests] = useState<ReadyRequest[]>([]);
  const [waitingAdminCount, setWaitingAdminCount] = useState(0);
  const [incomingHandovers, setIncomingHandovers] = useState<IncomingHandover[]>([]);
  const [pendingReturnCount, setPendingReturnCount] = useState(0);
  const [heldItems, setHeldItems] = useState<HeldItemSummary[]>([]);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [previewProofImage, setPreviewProofImage] = useState<string | null>(null);

  const heldItemsCount = heldItems.length;

  const loadSummaryData = useCallback(async (forceRefresh = false) => {
    const json = await fetchOperatorSummary<{
      readyRequests?: ReadyRequest[];
      waitingAdminRequests?: Array<unknown>;
      incomingHandovers?: IncomingHandover[];
      pendingReturnRequests?: Array<unknown>;
      heldItems?: HeldItemSummary[];
    }>({ forceRefresh });
    if (json) {
      setReadyRequests(json.readyRequests || []);
      setWaitingAdminCount((json.waitingAdminRequests || []).length);
      setIncomingHandovers(json.incomingHandovers || []);
      setPendingReturnCount((json.pendingReturnRequests || []).length);
      setHeldItems(json.heldItems || []);
    }
  }, []);

  const fetchSummary = useCallback(async () => {
    setLoading(true);
    try {
      await loadSummaryData(true);
    } catch {
      showToast('Gagal memuat portal operator.', 'error');
    } finally {
      setLoading(false);
    }
  }, [loadSummaryData, showToast]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      try {
        await loadSummaryData();
      } catch {
        if (active) showToast('Gagal memuat portal operator.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadSummaryData, showToast]);

  const handleRequestAction = async (reqId: string, action: 'OPERATOR_ACCEPT' | 'OPERATOR_REJECT') => {
    const isAccept = action === 'OPERATOR_ACCEPT';
    const ok = await confirm({
      title: isAccept ? 'Konfirmasi Terima Perkakas' : 'Tolak Penyiapan Barang',
      message: isAccept
        ? 'Pastikan fisik unit perkakas yang Anda terima sesuai dengan kode barcode. Lanjutkan menerima barang?'
        : 'Tolak barang yang disiapkan? Unit barcode akan dikembalikan menjadi tersedia di Tool Room.',
      confirmText: isAccept ? 'Terima Sekarang' : 'Ya, Tolak',
      cancelText: 'Batal',
      type: isAccept ? 'primary' : 'warning',
    });
    if (!ok) return;

    setProcessingId(reqId);
    try {
      const res = await fetch(`/api/loan-requests/${reqId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses konfirmasi.', 'error');
      } else {
        showToast(
          isAccept ? 'Peminjaman resmi aktif di tangan Anda.' : 'Pengajuan penyiapan ditolak.',
          'success'
        );
        invalidateOperatorSummaryCache();
        fetchSummary();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const handleHandoverAction = async (hovId: string, action: 'ACCEPT' | 'REJECT') => {
    const isAccept = action === 'ACCEPT';
    const ok = await confirm({
      title: isAccept ? 'Konfirmasi Terima Hak Pinjam Shift' : 'Tolak Pengalihan Hak Pinjam',
      message: isAccept
        ? 'Dengan menekan Terima, fisik barang dan sisa umur pakai menjadi tanggung jawab Anda. Lanjutkan?'
        : 'Tolak pengalihan ini? Tanggung jawab pinjaman tetap berada pada pengirim sebelumnya.',
      confirmText: isAccept ? 'Terima Hak Pinjam' : 'Tolak Pengalihan',
      cancelText: 'Batal',
      type: isAccept ? 'primary' : 'danger',
    });
    if (!ok) return;

    setProcessingId(hovId);
    try {
      const res = await fetch(`/api/handovers/${hovId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses pengalihan shift.', 'error');
      } else {
        showToast(
          isAccept ? 'Hak pinjam berhasil diterima ke akun Anda.' : 'Pengalihan shift ditolak.',
          'success'
        );
        invalidateOperatorSummaryCache();
        fetchSummary();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const urgentActionCount = readyRequests.length + incomingHandovers.length;

  return (
    <AppShell>
      <div className="space-y-5 sm:space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold font-heading text-slate-900 tracking-tight">
              Portal Operator Tool Room
            </h1>
            <p className="text-xs sm:text-[13px] text-slate-600 mt-1 max-w-[65ch]">
              Pantau perkakas di tangan Anda, konfirmasi serah terima, dan kelola pengajuan alat antar-shift.
            </p>
          </div>
          <button
            type="button"
            onClick={fetchSummary}
            disabled={loading}
            aria-label="Muat ulang ringkasan status"
            title="Muat ulang status"
            className="min-w-[44px] min-h-[44px] sm:min-w-[38px] sm:min-h-[38px] inline-flex items-center justify-center bg-white border border-slate-200/90 hover:bg-slate-50 text-slate-700 rounded-full transition-colors cursor-pointer disabled:opacity-50 shrink-0 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Ringkasan Status Terpisah (Desktop terintegrasi, Mobile rapi 3 kartu ringan) */}
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5">
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-3.5 sm:p-4">
            <div className="text-[11px] sm:text-xs font-medium text-slate-600 truncate">Alat Dipegang</div>
            <div className="text-xl sm:text-2xl font-semibold font-heading text-slate-900 tabular-nums mt-1 leading-none">
              {loading ? '—' : heldItemsCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-3.5 sm:p-4">
            <div className="text-[11px] sm:text-xs font-medium text-slate-600 truncate">Menunggu Loket</div>
            <div className="text-xl sm:text-2xl font-semibold font-heading text-[#1E40AF] tabular-nums mt-1 leading-none">
              {loading ? '—' : waitingAdminCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-3.5 sm:p-4">
            <div className="text-[11px] sm:text-xs font-medium text-slate-600 truncate">Proses Kembali</div>
            <div className="text-xl sm:text-2xl font-semibold font-heading text-slate-900 tabular-nums mt-1 leading-none">
              {loading ? '—' : pendingReturnCount}
            </div>
          </div>
        </div>

        {/* Spanduk Aksi Mendesak (Hanya muncul bila ada barang siap diambil / oper shift masuk) */}
        {urgentActionCount > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-0.5">
              <h2 className="text-sm font-semibold font-heading text-slate-900">
                Perlu Konfirmasi Anda
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-[#FFFBEB] text-[11px] font-semibold text-[#92400E] tabular-nums">
                {urgentActionCount} menunggu
              </span>
            </div>

            <div className="space-y-2.5">
              {readyRequests.map((req) => (
                <div
                  key={req.id}
                  className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 text-xs"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-[#EFF6FF] text-[11px] font-semibold text-[#1E40AF]">
                        Siap Diambil
                      </span>
                      <span className="font-mono font-semibold text-slate-700">{req.requestNumber}</span>
                    </div>
                    <div className="space-y-0.5 text-slate-800 text-[13px]">
                      {req.items.map((it) => (
                        <div key={it.id}>
                          <span className="font-semibold text-slate-900">{it.tool?.name || it.inventory?.name}</span>{' '}
                          <span className="text-slate-600">({it.requestedQty} unit)</span>
                          {it.assignedUnits && it.assignedUnits.length > 0 && (
                            <span className="ml-2 font-mono text-xs text-[#1E40AF] font-semibold">
                              {it.assignedUnits.map((u) => u.unitCode).join(', ')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={processingId === req.id}
                      onClick={() => handleRequestAction(req.id, 'OPERATOR_REJECT')}
                      className="flex-1 lg:flex-initial min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Tolak
                    </button>
                    <button
                      type="button"
                      disabled={processingId === req.id}
                      onClick={() => handleRequestAction(req.id, 'OPERATOR_ACCEPT')}
                      className="flex-1 lg:flex-initial min-h-[42px] sm:min-h-0 px-5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-full cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      {processingId === req.id ? 'Memproses...' : 'Terima Barang'}
                    </button>
                  </div>
                </div>
              ))}

              {incomingHandovers.map((hov) => (
                <div
                  key={hov.id}
                  className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 text-xs"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-[#FFFBEB] text-[11px] font-semibold text-[#92400E]">
                        Oper Shift Masuk
                      </span>
                      <span className="font-mono font-semibold text-slate-700">{hov.handoverNumber}</span>
                      <span className="text-slate-600">
                        dari {hov.fromEmployee.name} ({hov.fromEmployee.nik})
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-slate-900">
                      {hov.loanItem.tool?.name || hov.loanItem.inventory?.name}
                      {hov.toolUnit && (
                        <span className="ml-2 font-mono text-xs text-[#1E40AF]">[{hov.toolUnit.unitCode}]</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-600 tabular-nums">
                      Pakai pengirim:{' '}
                      {formatUsageWindowLabel(
                        hov.usageStartAt,
                        hov.usageEndAt,
                        hov.usedMinutes,
                        hov.isUnused
                      )}
                      {hov.conditionNotes ? ` · ${hov.conditionNotes}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {hov.proofImageData && (
                      <button
                        type="button"
                        onClick={() => setPreviewProofImage(hov.proofImageData || null)}
                        className="min-h-[42px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full cursor-pointer transition-colors"
                      >
                        Lihat Foto
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={processingId === hov.id}
                      onClick={() => handleHandoverAction(hov.id, 'REJECT')}
                      className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      Tolak
                    </button>
                    <button
                      type="button"
                      disabled={processingId === hov.id}
                      onClick={() => handleHandoverAction(hov.id, 'ACCEPT')}
                      className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 px-5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-full cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      {processingId === hov.id ? 'Memproses...' : 'Terima Hak Pinjam'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Daftar Alat Aktif di Tangan Operator (Aksi Cepat 1-Tap Mobile & Desktop) */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <h2 className="text-sm font-semibold font-heading text-slate-900">
              Alat di Tangan Anda
            </h2>
            <Link
              href="/operator/request"
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#EFF6FF] hover:bg-blue-100 text-xs font-semibold text-[#1E40AF] transition-colors"
            >
              + Pinjam Alat
            </Link>
          </div>

          {loading ? (
            <div className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-3" aria-busy="true">
              <div className="h-4 w-48 bg-slate-100 rounded-md" />
              <div className="h-10 w-full bg-slate-100 rounded-xl" />
            </div>
          ) : heldItems.length === 0 ? (
            <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-5 text-center space-y-3">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900">
                  Belum Ada Perkakas Aktif di Tangan Anda
                </div>
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  Ajukan peminjaman perkakas atau inventaris baru saat memulai pengerjaan job order di mesin produksi.
                </p>
              </div>
              <Link
                href="/operator/request"
                className="inline-flex items-center justify-center min-h-[42px] px-5 py-2 rounded-full bg-[#1E40AF] hover:bg-blue-800 text-xs font-semibold text-white transition-colors"
              >
                + Ajukan Peminjaman
              </Link>
            </div>
          ) : (
            <div className="space-y-2.5">
              {heldItems.map((item) => {
                const activeQty = Math.max(1, item.quantity - (item.returnedQuantity || 0));
                const pendingHandover = Boolean(item.handovers && item.handovers.length > 0);
                const pendingReturn = Boolean(item.returnRequests && item.returnRequests.length > 0);
                const itemName = item.tool?.name || item.inventory?.name || 'Perkakas';
                const itemCode = item.toolUnit?.unitCode || item.tool?.code || item.inventory?.code || '';

                return (
                  <div
                    key={item.id}
                    className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-slate-900">{itemName}</span>
                        {itemCode && (
                          <span className="font-mono text-[11px] font-semibold text-[#1E40AF] bg-[#EFF6FF] px-2 py-0.5 rounded-full">
                            {itemCode}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{item.loanTransaction.transactionNumber}</span>
                        <span>· {activeQty} unit</span>
                        <span>
                          · Tenggat{' '}
                          {new Date(item.loanTransaction.expectedReturnDate).toLocaleDateString('id-ID', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {pendingHandover ? (
                        <span className="text-xs font-semibold text-[#92400E]">
                          Menunggu Oper Shift
                        </span>
                      ) : pendingReturn ? (
                        <span className="text-xs font-semibold text-[#1E40AF]">
                          Menunggu Verifikasi Loket
                        </span>
                      ) : (
                        <>
                          <Link
                            href={`/operator/handover?itemId=${encodeURIComponent(item.id)}`}
                            className="flex-1 sm:flex-initial min-h-[40px] sm:min-h-0 inline-flex items-center justify-center px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full transition-colors"
                          >
                            Oper Shift
                          </Link>
                          <Link
                            href={`/operator/return?itemId=${encodeURIComponent(item.id)}`}
                            className="flex-1 sm:flex-initial min-h-[40px] sm:min-h-0 inline-flex items-center justify-center px-4 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-full transition-colors"
                          >
                            Kembalikan
                          </Link>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 3 Pilihan Menu Utama (Desktop & Tablet) */}
        <div className="hidden md:grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Link
            href="/operator/request"
            className="min-h-[172px] bg-white border border-slate-200/80 hover:border-[#1E40AF] rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-5 flex flex-col justify-between gap-4 transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-base font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  Peminjaman Alat
                </h2>
                <span className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#1E40AF] flex items-center justify-center shrink-0">
                  <FilePlus2 className="w-5 h-5" aria-hidden="true" />
                </span>
              </div>
              <p className="text-[13px] text-slate-600 leading-relaxed max-w-[60ch]">
                Pilih perkakas atau inventaris yang dibutuhkan, tentukan keperluan job order dan tenggat kembali, lalu kirim pengajuan ke loket Tool Room.
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs font-semibold">
              <span className="tabular-nums text-slate-600">
                {loading
                  ? 'Memuat status...'
                  : waitingAdminCount > 0
                  ? `${waitingAdminCount} menunggu loket`
                  : 'Siap ajukan pinjam'}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#1E40AF]">
                <span>Buka Formulir</span>
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </div>
          </Link>

          <Link
            href="/operator/return"
            className="min-h-[172px] bg-white border border-slate-200/80 hover:border-[#1E40AF] rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-5 flex flex-col justify-between gap-4 transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-base font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  Pengembalian Alat
                </h2>
                <span className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#1E40AF] flex items-center justify-center shrink-0">
                  <RotateCcw className="w-5 h-5" aria-hidden="true" />
                </span>
              </div>
              <p className="text-[13px] text-slate-600 leading-relaxed max-w-[60ch]">
                Pilih atau pindai kode unit alat di tangan Anda, isi jam pemakaian riil serta kondisi fisik, lalu ajukan serah terima kembali ke loket Tool Room.
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs font-semibold">
              <span className="tabular-nums text-slate-600">
                {loading
                  ? 'Memuat status...'
                  : pendingReturnCount > 0
                  ? `${pendingReturnCount} antrean verifikasi`
                  : `${heldItemsCount} alat dipegang`}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#1E40AF]">
                <span>Buka Formulir</span>
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </div>
          </Link>

          <Link
            href="/operator/handover"
            className="min-h-[172px] bg-white border border-slate-200/80 hover:border-[#1E40AF] rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-5 flex flex-col justify-between gap-4 transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-base font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  Pergantian Shift
                </h2>
                <span className="w-9 h-9 rounded-xl bg-[#EFF6FF] text-[#1E40AF] flex items-center justify-center shrink-0">
                  <ArrowLeftRight className="w-5 h-5" aria-hidden="true" />
                </span>
              </div>
              <p className="text-[13px] text-slate-600 leading-relaxed max-w-[60ch]">
                Catat jam pemakaian shift Anda, unggah foto kondisi bila perlu, dan alihkan tanggung jawab alat langsung ke Operator shift berikutnya.
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs font-semibold">
              <span className="tabular-nums text-slate-600">
                {loading ? 'Memuat status...' : `${heldItemsCount} alat aktif`}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[#1E40AF]">
                <span>Buka Formulir</span>
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </div>
          </Link>
        </div>
      </div>

      {previewProofImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60"
          onClick={() => setPreviewProofImage(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-300 shadow-xl max-w-lg w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-900 uppercase">Bukti Kondisi Fisik Pengalihan</span>
              <button
                type="button"
                onClick={() => setPreviewProofImage(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Tutup
              </button>
            </div>
            <div className="p-4 bg-slate-100 flex items-center justify-center">
              <Image
                src={previewProofImage}
                alt="Bukti pengalihan"
                width={800}
                height={600}
                unoptimized
                className="max-h-[70vh] w-auto h-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
