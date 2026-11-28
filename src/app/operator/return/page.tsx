'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ScanBarcode } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { UsageTimeWindowInput } from '@/components/ui/UsageTimeWindowInput';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import {
  fetchOperatorSummary,
  invalidateOperatorSummaryCache,
} from '@/lib/dashboard-client';

const BarcodeScannerModal = dynamic(
  () => import('@/components/qr/QrScannerModal').then((m) => m.BarcodeScannerModal),
  { ssr: false }
);
import {
  buildUsageWindowClientPayload,
  computeMinutesFromTimePair,
  formatUsageWindowLabel,
} from '@/lib/usage-time';

interface HeldItem {
  id: string;
  itemType: string;
  quantity: number;
  returnedQuantity?: number;
  tool?: { id: string; code: string; name: string; lifeAlertPercent: number } | null;
  inventory?: { id: string; code: string; name: string } | null;
  toolUnit?: {
    id: string;
    unitCode: string;
    maxLifeMinutes: number;
    remainingLifeMinutes: number;
  } | null;
  loanTransaction: { transactionNumber: string; loanDate?: string };
  handovers?: Array<{ id: string }>;
  returnRequests?: Array<{ id: string }>;
}

interface ReturnRequestRow {
  id: string;
  requestNumber: string;
  quantity: number;
  condition: string;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  notes?: string | null;
  status: string;
  rejectionReason?: string | null;
  createdAt: string;
  toolUnit?: { unitCode: string } | null;
  loanItem: {
    tool?: { name: string } | null;
    inventory?: { name: string } | null;
  };
  loanTransaction: { transactionNumber: string; loanDate?: string };
}

export default function OperatorReturnPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [loading, setLoading] = useState(true);
  const [heldItems, setHeldItems] = useState<HeldItem[]>([]);
  const [returnHistory, setReturnHistory] = useState<ReturnRequestRow[]>([]);

  const [selectedItemId, setSelectedItemId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [condition, setCondition] = useState('BAIK');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [isUnused, setIsUnused] = useState(false);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  const loadData = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const [sumJson, retRes] = await Promise.all([
        fetchOperatorSummary<{ heldItems?: HeldItem[] }>({ forceRefresh }),
        fetch('/api/return-requests'),
      ]);

      if (sumJson) {
        const available = (sumJson.heldItems || []).filter(
          (i) =>
            (!i.handovers || i.handovers.length === 0) &&
            (!i.returnRequests || i.returnRequests.length === 0)
        );
        setHeldItems(available);

        const params =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const pre = params?.get('itemId');
        if (pre && available.some((i) => i.id === pre)) {
          setSelectedItemId(pre);
          const found = available.find((i) => i.id === pre);
          if (found) setQuantity(String(Math.max(1, found.quantity - (found.returnedQuantity || 0))));
        } else if (available.length > 0) {
          setSelectedItemId((prev) =>
            prev && available.some((i) => i.id === prev) ? prev : available[0].id
          );
        } else {
          setSelectedItemId('');
          setQuantity('1');
        }
      }

      if (retRes.ok) {
        const retJson = await retRes.json();
        setReturnHistory(retJson.data || []);
      }
    } catch {
      showToast('Gagal memuat data pengembalian.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  const selectedItem = heldItems.find((i) => i.id === selectedItemId) || null;
  const maxReturnQty = selectedItem
    ? Math.max(1, selectedItem.quantity - (selectedItem.returnedQuantity || 0))
    : 1;

  const handleScanHeldUnit = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) return;
      const matched = heldItems.find(
        (hi) =>
          hi.toolUnit?.unitCode?.toUpperCase() === code ||
          hi.tool?.code?.toUpperCase() === code ||
          hi.inventory?.code?.toUpperCase() === code ||
          hi.loanTransaction.transactionNumber.toUpperCase() === code
      );
      if (matched) {
        setSelectedItemId(matched.id);
        setQuantity(String(Math.max(1, matched.quantity - (matched.returnedQuantity || 0))));
        showToast(
          `Barang terpilih: ${matched.toolUnit?.unitCode || matched.tool?.name || matched.inventory?.name}`,
          'success'
        );
      } else {
        showToast(`Kode "${code}" tidak cocok dengan alat yang sedang Anda pegang.`, 'error');
      }
    },
    [heldItems, showToast]
  );

  useBarcodeScanner({
    enabled: !isScannerOpen && heldItems.length > 0,
    onScan: handleScanHeldUnit,
  });

  const computedMinutes = isUnused ? 0 : computeMinutesFromTimePair(startTime, endTime);

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItemId) {
      showToast('Pilih barang yang ingin dikembalikan terlebih dahulu.', 'error');
      return;
    }
    if (!isUnused && computedMinutes === null) {
      showToast('Isi Jam Mulai dan Jam Selesai pemakaian, atau centang Belum sempat dipakai.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const usagePayload = buildUsageWindowClientPayload(startTime, endTime, isUnused);
      const res = await fetch('/api/return-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loanItemId: selectedItemId,
          quantity: Math.min(maxReturnQty, Math.max(1, parseInt(quantity || '1', 10) || 1)),
          condition,
          ...usagePayload,
          notes,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal mengajukan pengembalian.', 'error');
      } else {
        showToast(
          `Pengajuan pengembalian ${json.data?.requestNumber} dikirim ke loket Admin untuk verifikasi fisik.`,
          'success'
        );
        setSelectedItemId('');
        setQuantity('1');
        setStartTime('');
        setEndTime('');
        setIsUnused(false);
        setCondition('BAIK');
        setNotes('');
        invalidateOperatorSummaryCache();
        loadData(true);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelReturn = async (id: string, reqNo: string) => {
    const ok = await confirm({
      title: `Batalkan Pengembalian ${reqNo}`,
      message: 'Batalkan pengajuan pengembalian ini sebelum diverifikasi oleh Admin Tool Room?',
      confirmText: 'Ya, Batalkan',
      cancelText: 'Tutup',
      type: 'warning',
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/return-requests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CANCEL' }),
      });
      if (res.ok) {
        showToast(`Pengajuan ${reqNo} dibatalkan.`, 'info');
        invalidateOperatorSummaryCache();
        loadData(true);
      } else {
        const j = await res.json();
        showToast(j.error || 'Gagal membatalkan pengajuan.', 'error');
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    }
  };

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              2. Pengembalian Alat &amp; Catat Jam Pakai
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Catat jam pemakaian riil alat lalu kirim pengajuan pengembalian untuk verifikasi fisik di loket Tool Room.
            </p>
          </div>
          <Link
            href="/operator"
            className="min-h-[44px] sm:min-h-0 inline-flex items-center px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg self-start sm:self-auto"
          >
            &larr; Kembali ke Menu Utama
          </Link>
        </div>

        {/* Form Pengajuan Pengembalian */}
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-5 space-y-4">
          <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider pb-2 border-b border-slate-200">
            Formulir Pengembalian Alat ke Tool Room
          </h2>

          {loading ? (
            <SkeletonTable rows={3} cols={3} />
          ) : heldItems.length === 0 ? (
            <EmptyState
              title="Tidak Ada Alat Siap Dikembalikan"
              description="Saat ini tidak ada barang di tangan Anda atau seluruhnya sudah berada di antrean verifikasi loket / pengalihan shift."
            />
          ) : (
            <form onSubmit={handleSubmitReturn} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-6 space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="block font-semibold text-slate-700">
                      Pilih Barang / Unit yang Dikembalikan *
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsScannerOpen(true)}
                      className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-0 px-2.5 py-1.5 sm:py-1 text-xs sm:text-[11px] font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                    >
                      <ScanBarcode className="w-3.5 h-3.5 shrink-0" />
                      <span>Scan Barcode Unit</span>
                    </button>
                  </div>
                  <ResponsiveSelect
                    ariaLabel="Pilih Barang atau Unit yang Dikembalikan"
                    value={selectedItemId}
                    onChange={(val) => {
                      setSelectedItemId(val);
                      const found = heldItems.find((i) => i.id === val);
                      if (found) {
                        setQuantity(String(Math.max(1, found.quantity - (found.returnedQuantity || 0))));
                      }
                    }}
                    placeholder="Pilih barang aktif..."
                    searchable={heldItems.length > 6}
                    searchPlaceholder="Cari nama alat, kode unit, atau nomor pinjam..."
                    options={heldItems.map((hi) => ({
                      value: hi.id,
                      label: hi.tool?.name || hi.inventory?.name || 'Perkakas',
                      subLabel: `${hi.toolUnit ? `${hi.toolUnit.unitCode} · ` : ''}${hi.loanTransaction.transactionNumber}`,
                      searchText: `${hi.toolUnit?.unitCode || ''} ${hi.tool?.code || ''} ${hi.inventory?.code || ''}`,
                    }))}
                  />
                </div>

                <div className="md:col-span-3 space-y-1.5 min-w-0">
                  <label className="block font-semibold text-slate-700">Kondisi Fisik *</label>
                  <ResponsiveSelect
                    ariaLabel="Kondisi Fisik"
                    value={condition}
                    onChange={setCondition}
                    options={[
                      { value: 'BAIK', label: 'Baik (Siap Pakai)' },
                      { value: 'PERLU_ASAH', label: 'Perlu Asah (Aus)' },
                      { value: 'RUSAK', label: 'Rusak / Perlu Servis' },
                      { value: 'HILANG', label: 'Hilang' },
                    ]}
                  />
                </div>

                <div className="md:col-span-3 space-y-1.5">
                  <label className="block font-semibold text-slate-700">Jumlah Unit *</label>
                  <input
                    type="number"
                    min={1}
                    max={maxReturnQty}
                    disabled={maxReturnQty <= 1}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-3 py-2 font-mono font-bold tabular-nums text-slate-900 disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                <UsageTimeWindowInput
                  startTime={startTime}
                  endTime={endTime}
                  isUnused={isUnused}
                  onStartTimeChange={setStartTime}
                  onEndTimeChange={setEndTime}
                  onIsUnusedChange={setIsUnused}
                  referenceTimeHint={
                    selectedItem?.loanTransaction?.loanDate
                      ? `Patokan pinjam: ${new Date(selectedItem.loanTransaction.loanDate).toLocaleString('id-ID', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`
                      : undefined
                  }
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">
                  Catatan Kondisi / Keterangan (Opsional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Digunakan pada mesin CNC Makino, kondisi mata potong baik"
                  className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-3 py-2 text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-5 py-2 font-bold font-heading text-white bg-[#1E40AF] hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-50 cursor-pointer uppercase tracking-wider"
                >
                  {submitting ? 'Mengirim ke Loket...' : 'Kirim Pengajuan Pengembalian'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Antrean & Riwayat Pengembalian Operator */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
            <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider">
              Status Pengembalian Anda ke Tool Room
            </h2>
          </div>

          {returnHistory.length === 0 ? (
            <EmptyState
              title="Belum Ada Riwayat Pengajuan Pengembalian"
              description="Pengembalian yang Anda ajukan akan tampil di sini sambil menunggu pemeriksaan fisik Admin."
            />
          ) : (
            <div className="divide-y divide-slate-200">
              {returnHistory.map((rr) => (
                <div
                  key={rr.id}
                  className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">{rr.requestNumber}</span>
                      <span className="font-semibold text-slate-800">
                        {rr.loanItem.tool?.name || rr.loanItem.inventory?.name}
                      </span>
                      {rr.toolUnit && (
                        <span className="font-mono font-semibold text-[#1E40AF]">
                          [{rr.toolUnit.unitCode}]
                        </span>
                      )}
                    </div>
                    <div className="text-xs sm:text-[11px] text-slate-600 tabular-nums">
                      Kondisi: <strong>{rr.condition}</strong> |{' '}
                      {formatUsageWindowLabel(
                        rr.usageStartAt,
                        rr.usageEndAt,
                        rr.usedMinutes,
                        rr.isUnused
                      )}
                      {rr.rejectionReason ? ` | Alasan: ${rr.rejectionReason}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs font-bold uppercase ${
                        rr.status === 'DITERIMA_ADMIN'
                          ? 'text-emerald-800'
                          : rr.status === 'MENUNGGU_VERIFIKASI_ADMIN'
                          ? 'text-[#1E40AF]'
                          : 'text-[#991B1B]'
                      }`}
                    >
                      {rr.status}
                    </span>
                    {rr.status === 'MENUNGGU_VERIFIKASI_ADMIN' && (
                      <button
                        type="button"
                        onClick={() => handleCancelReturn(rr.id, rr.requestNumber)}
                        className="min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded-lg cursor-pointer"
                      >
                        Batalkan
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {isScannerOpen && (
        <BarcodeScannerModal
          isOpen={true}
          onClose={() => setIsScannerOpen(false)}
          onScan={(code) => {
            setIsScannerOpen(false);
            handleScanHeldUnit(code);
          }}
          title="Scan Barcode Unit yang Dikembalikan"
          subtitle="Arahkan kamera ke stiker barcode wadah tool atau masukkan kode unit secara manual."
          defaultMode="CAMERA"
        />
      )}
    </AppShell>
  );
}
