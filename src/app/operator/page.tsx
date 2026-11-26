'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeftRight, FilePlus2, RotateCcw } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { PushNotificationControl } from '@/components/pwa/PushNotificationControl';
import { formatUsageWindowLabel } from '@/lib/usage-time';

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

interface HeldItem {
  id: string;
  itemType: string;
  quantity: number;
  returnedQuantity?: number;
  tool?: { id: string; code: string; name: string; location: string; lifeAlertPercent: number } | null;
  inventory?: { id: string; code: string; name: string; location: string } | null;
  toolUnit?: {
    id: string;
    unitCode: string;
    maxLifeMinutes: number;
    usedLifeMinutes: number;
    remainingLifeMinutes: number;
  } | null;
  loanTransaction: {
    id: string;
    transactionNumber: string;
    expectedReturnDate: string;
  };
  handovers?: Array<{
    id: string;
    handoverNumber: string;
    toEmployee: { name: string; nik: string; shift?: string | null };
  }>;
  returnRequests?: Array<{
    id: string;
    requestNumber: string;
    condition: string;
    usedMinutes: number;
  }>;
}

export default function OperatorDashboardPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [loading, setLoading] = useState(true);
  const [readyRequests, setReadyRequests] = useState<ReadyRequest[]>([]);
  const [waitingAdminRequests, setWaitingAdminRequests] = useState<
    Array<{
      id: string;
      requestNumber: string;
      items: Array<{ requestedQty: number; tool?: { name: string } | null; inventory?: { name: string } | null }>;
    }>
  >([]);
  const [incomingHandovers, setIncomingHandovers] = useState<IncomingHandover[]>([]);
  const [pendingReturnRequests, setPendingReturnRequests] = useState<
    Array<{ id: string; requestNumber: string }>
  >([]);
  const [heldItems, setHeldItems] = useState<HeldItem[]>([]);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [previewProofImage, setPreviewProofImage] = useState<string | null>(null);

  const loadSummaryData = useCallback(async () => {
    const res = await fetch('/api/operator/summary');
    if (res.ok) {
      const json = await res.json();
      setReadyRequests(json.readyRequests || []);
      setWaitingAdminRequests(json.waitingAdminRequests || []);
      setIncomingHandovers(json.incomingHandovers || []);
      setPendingReturnRequests(json.pendingReturnRequests || []);
      setHeldItems(json.heldItems || []);
    }
  }, []);

  const fetchSummary = useCallback(async () => {
    setLoading(true);
    try {
      await loadSummaryData();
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
        fetchSummary();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const handleCancelWaitingRequest = async (reqId: string, requestNumber: string) => {
    const ok = await confirm({
      title: `Batalkan Request ${requestNumber}`,
      message: 'Batalkan pengajuan pinjam yang masih menunggu diproses Admin Tool Room ini?',
      confirmText: 'Ya, Batalkan Request',
      cancelText: 'Tutup',
      type: 'danger',
    });
    if (!ok) return;

    setProcessingId(reqId);
    try {
      const res = await fetch(`/api/loan-requests/${reqId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CANCEL' }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal membatalkan request.', 'error');
      } else {
        showToast(`Request ${requestNumber} berhasil dibatalkan.`, 'info');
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
      <div className="space-y-5">
        {/* Header Ringkas */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              Portal Operator Tool Room
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Pilih menu operasional di bawah untuk Peminjaman, Pengembalian, atau Pergantian Shift.
            </p>
          </div>
          <RefreshButton onRefresh={fetchSummary} loading={loading} />
        </div>

        <PushNotificationControl variant="banner" />

        {/* Spanduk Aksi Mendesak (Hanya muncul bila ada barang siap diambil / oper shift masuk) */}
        {urgentActionCount > 0 && (
          <div className="bg-white border border-slate-300 rounded overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FFFBEB] border-b border-amber-200 flex items-center justify-between gap-2">
              <span className="text-xs font-bold font-heading text-[#92400E] uppercase tracking-wider">
                Perlu Konfirmasi Anda ({urgentActionCount})
              </span>
              <span className="text-xs font-semibold text-[#92400E]">Tindakan Segera</span>
            </div>

            <div className="divide-y divide-slate-200">
              {readyRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[#1E40AF]">BARANG SIAP DIAMBIL</span>
                      <span className="font-mono font-bold text-slate-900">{req.requestNumber}</span>
                    </div>
                    <div className="space-y-0.5 text-slate-800">
                      {req.items.map((it) => (
                        <div key={it.id}>
                          <span className="font-semibold">{it.tool?.name || it.inventory?.name}</span>{' '}
                          ({it.requestedQty} unit)
                          {it.assignedUnits && it.assignedUnits.length > 0 && (
                            <span className="ml-2 font-mono text-[11px] text-[#1E40AF] font-semibold">
                              {it.assignedUnits.map((u) => u.unitCode).join(', ')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={processingId === req.id}
                      onClick={() => handleRequestAction(req.id, 'OPERATOR_REJECT')}
                      className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer disabled:opacity-50"
                    >
                      Tolak
                    </button>
                    <button
                      type="button"
                      disabled={processingId === req.id}
                      onClick={() => handleRequestAction(req.id, 'OPERATOR_ACCEPT')}
                      className="min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
                    >
                      {processingId === req.id ? 'Memproses...' : 'Terima Barang'}
                    </button>
                  </div>
                </div>
              ))}

              {incomingHandovers.map((hov) => (
                <div
                  key={hov.id}
                  className="p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[#92400E]">OPER SHIFT MASUK</span>
                      <span className="font-mono font-bold text-slate-900">{hov.handoverNumber}</span>
                      <span className="text-slate-600">
                        dari {hov.fromEmployee.name} ({hov.fromEmployee.nik})
                      </span>
                    </div>
                    <div className="font-semibold text-slate-900">
                      {hov.loanItem.tool?.name || hov.loanItem.inventory?.name}
                      {hov.toolUnit && (
                        <span className="ml-2 font-mono text-[#1E40AF]">[{hov.toolUnit.unitCode}]</span>
                      )}
                    </div>
                    <div className="text-xs sm:text-[11px] text-slate-600 tabular-nums">
                      Pakai pengirim:{' '}
                      {formatUsageWindowLabel(
                        hov.usageStartAt,
                        hov.usageEndAt,
                        hov.usedMinutes,
                        hov.isUnused
                      )}
                      {hov.conditionNotes ? ` | Catatan: ${hov.conditionNotes}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {hov.proofImageData && (
                      <button
                        type="button"
                        onClick={() => setPreviewProofImage(hov.proofImageData || null)}
                        className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                      >
                        Lihat Foto
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={processingId === hov.id}
                      onClick={() => handleHandoverAction(hov.id, 'REJECT')}
                      className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer disabled:opacity-50"
                    >
                      Tolak
                    </button>
                    <button
                      type="button"
                      disabled={processingId === hov.id}
                      onClick={() => handleHandoverAction(hov.id, 'ACCEPT')}
                      className="min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
                    >
                      {processingId === hov.id ? 'Memproses...' : 'Terima Hak Pinjam'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3 Pilihan Utama Portal Operator */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Link
            href="/operator/request"
            className="bg-white border border-slate-200 hover:border-[#1E40AF] rounded p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  1. Peminjaman
                </span>
                <FilePlus2 className="w-5 h-5 text-[#1E40AF] shrink-0" />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Ajukan peminjaman perkakas atau inventaris baru ke loket Tool Room.
              </p>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1E40AF]">
              <span>Ajukan Pinjam</span>
              <span className="tabular-nums text-slate-600">
                {waitingAdminRequests.length > 0 ? `${waitingAdminRequests.length} menunggu` : 'Siap input'}
              </span>
            </div>
          </Link>

          <Link
            href="/operator/return"
            className="bg-white border border-slate-200 hover:border-[#1E40AF] rounded p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  2. Pengembalian
                </span>
                <RotateCcw className="w-5 h-5 text-[#1E40AF] shrink-0" />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Catat jam pemakaian riil &amp; kondisi fisik lalu serahkan ke loket Tool Room.
              </p>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1E40AF]">
              <span>Kembalikan Alat</span>
              <span className="tabular-nums text-slate-600">
                {pendingReturnRequests.length > 0
                  ? `${pendingReturnRequests.length} antrean loket`
                  : `${heldItems.length} alat dipegang`}
              </span>
            </div>
          </Link>

          <Link
            href="/operator/handover"
            className="bg-white border border-slate-200 hover:border-[#1E40AF] rounded p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold font-heading text-slate-900 group-hover:text-[#1E40AF]">
                  3. Pergantian Shift
                </span>
                <ArrowLeftRight className="w-5 h-5 text-[#1E40AF] shrink-0" />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Input jam pemakaian Anda dan alihkan tanggung jawab alat ke operator shift berikutnya.
              </p>
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1E40AF]">
              <span>Oper ke Shift Berikutnya</span>
              <span className="tabular-nums text-slate-600">{heldItems.length} alat aktif</span>
            </div>
          </Link>
        </div>

        {/* Status Request Pinjam Menunggu Admin (Jika ada) */}
        {waitingAdminRequests.length > 0 && (
          <div className="bg-white border border-slate-200 rounded p-4 space-y-2 text-xs">
            <div className="font-bold text-slate-800 uppercase tracking-wider">
              Request Pinjam Menunggu Disiapkan Admin ({waitingAdminRequests.length})
            </div>
            <div className="divide-y divide-slate-100">
              {waitingAdminRequests.map((wr) => (
                <div
                  key={wr.id}
                  className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-slate-900 mr-2">{wr.requestNumber}</span>
                    <span className="text-slate-700">
                      {wr.items.map((it) => `${it.tool?.name || it.inventory?.name} (${it.requestedQty})`).join(', ')}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={processingId === wr.id}
                    onClick={() => handleCancelWaitingRequest(wr.id, wr.requestNumber)}
                    className="self-start sm:self-auto px-3 py-1 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
                  >
                    {processingId === wr.id ? 'Membatalkan...' : 'Batalkan'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Daftar Barang yang Sedang Dipegang */}
        <div className="bg-white border border-slate-200 rounded overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider">
              Alat yang Sedang Anda Pegang ({heldItems.length})
            </h2>
          </div>

          {loading ? (
            <div className="p-4">
              <SkeletonTable rows={4} cols={4} />
            </div>
          ) : heldItems.length === 0 ? (
            <EmptyState
              title="Belum Ada Alat di Tangan Anda"
              description="Gunakan menu 1. Peminjaman untuk mengajukan alat baru dari Tool Room."
            />
          ) : (
            <div className="divide-y divide-slate-200">
              {heldItems.map((hi) => {
                const pendingHov = hi.handovers?.[0];
                const pendingRet = hi.returnRequests?.[0];

                return (
                  <div
                    key={hi.id}
                    className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-bold text-slate-900">
                        {hi.tool?.name || hi.inventory?.name}
                        <span className="ml-2 font-mono text-[#1E40AF]">
                          {hi.toolUnit ? hi.toolUnit.unitCode : hi.inventory?.code}
                        </span>
                      </div>
                      <div className="text-xs sm:text-[11px] text-slate-600 tabular-nums">
                        {hi.loanTransaction.transactionNumber} | Qty {hi.quantity - (hi.returnedQuantity || 0)} | Tenggat{' '}
                        {new Date(hi.loanTransaction.expectedReturnDate).toLocaleString('id-ID')}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {pendingHov ? (
                        <span className="text-xs font-semibold text-[#92400E]">
                          Menunggu Oper ke {pendingHov.toEmployee.name}
                        </span>
                      ) : pendingRet ? (
                        <span className="text-xs font-semibold text-[#1E40AF]">
                          Menunggu Verifikasi Loket ({pendingRet.requestNumber})
                        </span>
                      ) : (
                        <>
                          <Link
                            href={`/operator/return?itemId=${encodeURIComponent(hi.id)}`}
                            className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded"
                          >
                            Kembalikan
                          </Link>
                          <Link
                            href={`/operator/handover?itemId=${encodeURIComponent(hi.id)}`}
                            className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                          >
                            Oper Shift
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
      </div>

      {previewProofImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60"
          onClick={() => setPreviewProofImage(null)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-lg w-full overflow-hidden"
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
                className="max-h-[70vh] w-auto h-auto object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
