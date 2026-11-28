'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import NextImage from 'next/image';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { UsageTimeWindowInput } from '@/components/ui/UsageTimeWindowInput';
import {
  buildUsageWindowClientPayload,
  computeMinutesFromTimePair,
  formatUsageWindowLabel,
} from '@/lib/usage-time';
import {
  fetchAuthSessionCached,
  fetchOperatorSummary,
  invalidateOperatorSummaryCache,
} from '@/lib/dashboard-client';

interface HeldItem {
  id: string;
  itemType: string;
  quantity: number;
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

interface EmployeeOption {
  id: string;
  nik?: string;
  employeeCode?: string | null;
  name: string;
  department: string;
  shift?: string | null;
  status: string;
}

interface HandoverHistory {
  id: string;
  handoverNumber: string;
  usedMinutes: number;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  status: string;
  conditionNotes?: string | null;
  proofImageData?: string | null;
  createdAt: string;
  fromEmployee: { id: string; nik: string; name: string; shift?: string | null };
  toEmployee: { id: string; nik: string; name: string; shift?: string | null };
  toolUnit?: { unitCode: string } | null;
  loanItem: {
    tool?: { name: string } | null;
    inventory?: { name: string } | null;
  };
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 960;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => reject(new Error('Gagal membaca gambar'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Gagal memuat berkas'));
    reader.readAsDataURL(file);
  });
}

export default function OperatorHandoverPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [loading, setLoading] = useState(true);
  const [heldItems, setHeldItems] = useState<HeldItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [historyList, setHistoryList] = useState<HandoverHistory[]>([]);
  const [myEmployeeId, setMyEmployeeId] = useState<string>('');

  const [selectedItemId, setSelectedItemId] = useState('');
  const [toEmployeeId, setToEmployeeId] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [isUnused, setIsUnused] = useState(false);
  const [conditionNotes, setConditionNotes] = useState('');
  const [proofImageData, setProofImageData] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const fetchHandoverBundle = useCallback(async () => {
    const [authUser, sumJson, empRes, hovRes] = await Promise.all([
      fetchAuthSessionCached(),
      fetchOperatorSummary<{ heldItems?: HeldItem[] }>(),
      fetch('/api/employees'),
      fetch('/api/handovers'),
    ]);

    const currentEmpId = authUser?.employeeId || '';
    if (currentEmpId) {
      setMyEmployeeId(currentEmpId);
    }

    if (sumJson) {
      const availableForHandover = ((sumJson.heldItems || []) as HeldItem[]).filter(
        (item) =>
          (!item.handovers || item.handovers.length === 0) &&
          (!item.returnRequests || item.returnRequests.length === 0)
      );
      setHeldItems(availableForHandover);

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const pre = params.get('itemId');
        if (pre && availableForHandover.some((i) => i.id === pre)) {
          setSelectedItemId(pre);
        } else if (availableForHandover.length > 0) {
          setSelectedItemId((prev) =>
            prev && availableForHandover.some((i) => i.id === prev)
              ? prev
              : availableForHandover[0].id
          );
        } else {
          setSelectedItemId('');
        }
      }
    }

    if (empRes.ok) {
      const empJson = await empRes.json();
      const candidates = (empJson.data || []).filter(
        (e: EmployeeOption) => e.status === 'AKTIF' && e.id !== currentEmpId
      );
      setEmployees(candidates);
    }

    if (hovRes.ok) {
      const hovJson = await hovRes.json();
      setHistoryList(hovJson.data || []);
    }
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      await fetchHandoverBundle();
    } catch {
      showToast('Gagal memuat data pengalihan shift.', 'error');
    } finally {
      setLoading(false);
    }
  }, [fetchHandoverBundle, showToast]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      try {
        await fetchHandoverBundle();
      } catch {
        if (active) showToast('Gagal memuat data pengalihan shift.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [fetchHandoverBundle, showToast]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('Ukuran foto mentah maksimal 5 MB.', 'error');
      return;
    }
    try {
      const compressed = await compressImageToDataUrl(file);
      if (compressed.length > 2_800_000) {
        showToast('Hasil kompresi gambar masih terlalu besar (maks 2 MB).', 'error');
        return;
      }
      setProofImageData(compressed);
    } catch {
      showToast('Format foto tidak didukung.', 'error');
    }
  };

  const selectedItem = heldItems.find((i) => i.id === selectedItemId) || null;
  const computedUsed = isUnused ? 0 : computeMinutesFromTimePair(startTime, endTime);
  const parsedUsed = computedUsed ?? 0;
  const currentRem = selectedItem?.toolUnit?.remainingLifeMinutes ?? 0;
  const maxLife = selectedItem?.toolUnit?.maxLifeMinutes ?? 0;
  const projectedRem = Math.max(0, currentRem - parsedUsed);
  const projectedPct = maxLife > 0 ? Math.round((projectedRem / maxLife) * 100) : 100;

  const handleSubmitHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItemId || !toEmployeeId) {
      showToast('Pilih barang yang dialihkan serta operator penerima.', 'error');
      return;
    }
    if (!isUnused && computedUsed === null) {
      showToast('Isi Jam Mulai dan Jam Selesai pemakaian, atau centang Belum sempat dipakai.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const usagePayload = buildUsageWindowClientPayload(startTime, endTime, isUnused);
      const res = await fetch('/api/handovers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loanItemId: selectedItemId,
          toEmployeeId,
          ...usagePayload,
          proofImageData,
          conditionNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal mengajukan pengalihan shift.', 'error');
      } else {
        showToast(
          `Pengalihan ${json.data?.handoverNumber} masuk ke Waiting List penerima.`,
          'success'
        );
        invalidateOperatorSummaryCache();
        setToEmployeeId('');
        setStartTime('');
        setEndTime('');
        setIsUnused(false);
        setConditionNotes('');
        setProofImageData(null);
        setSelectedItemId('');
        loadData();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelHandover = async (hovId: string) => {
    const ok = await confirm({
      title: 'Batalkan Pengalihan Shift',
      message: 'Batalkan pengajuan pengalihan shift ini sebelum diterima operator tujuan?',
      confirmText: 'Ya, Batalkan',
      cancelText: 'Tutup',
      type: 'warning',
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/handovers/${hovId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CANCEL' }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal membatalkan pengalihan.', 'error');
      } else {
        showToast('Pengajuan pengalihan dibatalkan.', 'info');
        invalidateOperatorSummaryCache();
        loadData();
      }
    } catch {
      showToast('Gagal membatalkan pengalihan.', 'error');
    }
  };

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              3. Pergantian Shift &amp; Catat Jam Pakai
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Catat jam mulai sampai selesai pemakaian Anda lalu oper tanggung jawab perkakas ke Operator Shift berikutnya.
            </p>
          </div>
          <Link
            href="/operator"
            className="min-h-[44px] sm:min-h-0 inline-flex items-center px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg self-start sm:self-auto"
          >
            &larr; Kembali ke Menu Utama
          </Link>
        </div>

        {/* Formulir Pengalihan Shift */}
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-5 space-y-4">
          <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider pb-2 border-b border-slate-200">
            Formulir Serah Terima Shift
          </h2>

          {loading ? (
            <SkeletonTable rows={3} cols={3} />
          ) : heldItems.length === 0 ? (
            <EmptyState
              title="Tidak Ada Barang Siap Dialihkan"
              description="Saat ini tidak ada perkakas aktif di tangan Anda atau seluruhnya sudah menunggu persetujuan shift penerima / loket."
            />
          ) : (
            <form onSubmit={handleSubmitHandover} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5 min-w-0">
                  <label className="block font-semibold text-slate-700">
                    Pilih Barang / Unit Barcode yang Dialihkan *
                  </label>
                  <ResponsiveSelect
                    ariaLabel="Pilih Barang atau Unit Barcode yang Dialihkan"
                    value={selectedItemId}
                    onChange={setSelectedItemId}
                    placeholder="Pilih perkakas aktif Anda..."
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

                <div className="space-y-1.5 min-w-0">
                  <label className="block font-semibold text-slate-700">
                    Operator Penerima (Shift Berikutnya) *
                  </label>
                  <ResponsiveSelect
                    ariaLabel="Operator Penerima Shift Berikutnya"
                    value={toEmployeeId}
                    onChange={setToEmployeeId}
                    placeholder="Pilih operator penerima pengalihan..."
                    searchable={employees.length > 6}
                    searchPlaceholder="Cari nama atau departemen operator..."
                    options={employees.map((emp) => ({
                      value: emp.id,
                      label: emp.name,
                      subLabel: `${emp.employeeCode ? `${emp.employeeCode} · ` : emp.nik ? `${emp.nik} · ` : ''}${emp.shift || emp.department}`,
                      searchText: `${emp.employeeCode || ''} ${emp.nik || ''} ${emp.department}`,
                    }))}
                  />
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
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
                {selectedItem?.toolUnit && (
                  <div className="text-[11px] text-slate-700 tabular-nums pt-1 border-t border-slate-200">
                    Sisa umur saat ini {currentRem.toLocaleString('id-ID')} mnt &rarr; setelah pengurangan{' '}
                    <span
                      className={
                        projectedPct <= (selectedItem.tool?.lifeAlertPercent || 15)
                          ? 'font-bold text-[#991B1B]'
                          : 'font-bold text-[#1E40AF]'
                      }
                    >
                      {projectedRem.toLocaleString('id-ID')} mnt ({projectedPct}%)
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-700">
                    Catatan Kondisi Fisik / Lokasi Meja Mesin
                  </label>
                  <input
                    type="text"
                    value={conditionNotes}
                    onChange={(e) => setConditionNotes(e.target.value)}
                    placeholder="Contoh: Kondisi mata potong masih tajam, diletakkan di meja mesin Makino V33i"
                    className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-700">
                    Lampiran Foto Bukti Kondisi (Opsional, maks 2 MB)
                  </label>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleFileChange}
                    className="w-full min-h-[44px] sm:min-h-0 bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 sm:py-1.5 text-xs text-slate-700"
                  />
                  {proofImageData && (
                    <div className="flex items-center gap-3 pt-1">
                      <NextImage
                        src={proofImageData}
                        alt="Pratinjau bukti"
                        width={128}
                        height={96}
                        unoptimized
                        className="h-12 w-16 object-cover rounded-lg border border-slate-300"
                      />
                      <button
                        type="button"
                        onClick={() => setProofImageData(null)}
                        className="text-[11px] text-[#991B1B] hover:underline font-semibold cursor-pointer"
                      >
                        Hapus Foto
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-5 py-2 font-bold font-heading text-white bg-[#1E40AF] hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-50 cursor-pointer uppercase tracking-wider"
                >
                  {submitting ? 'Mengirim ke Waiting List...' : 'Kirim Pengalihan ke Shift Berikutnya'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Tabel Riwayat Pengalihan Shift */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
            <h2 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider">
              Riwayat Pengalihan Shift Terkait Anda
            </h2>
          </div>

          {historyList.length === 0 ? (
            <EmptyState
              title="Belum Ada Riwayat Pengalihan"
              description="Pengalihan hak pinjam yang Anda kirim atau terima akan tercatat rapi di sini."
            />
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-200">
                {historyList.map((h) => (
                  <div key={h.id} className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-slate-900">{h.handoverNumber}</div>
                        <div className="text-[13px] font-bold text-slate-900 mt-0.5">
                          {h.loanItem.tool?.name || h.loanItem.inventory?.name}
                        </div>
                        {h.toolUnit && (
                          <div className="font-mono text-xs font-semibold text-[#1E40AF]">{h.toolUnit.unitCode}</div>
                        )}
                      </div>
                      <span
                        className={`shrink-0 text-xs font-bold uppercase ${
                          h.status === 'ACCEPTED'
                            ? 'text-emerald-800'
                            : h.status === 'PENDING'
                            ? 'text-[#92400E]'
                            : 'text-slate-600'
                        }`}
                      >
                        {h.status}
                      </span>
                    </div>

                    <div className="text-xs text-slate-700">
                      {h.fromEmployee.name} &rarr; <strong className="text-slate-900">{h.toEmployee.name}</strong>
                    </div>
                    <div className="text-xs font-semibold text-slate-700 tabular-nums">
                      {formatUsageWindowLabel(h.usageStartAt, h.usageEndAt, h.usedMinutes, h.isUnused)}
                    </div>

                    {h.status === 'PENDING' && h.fromEmployee.id === myEmployeeId && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => handleCancelHandover(h.id)}
                          className="min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-slate-300 hover:bg-red-50 rounded-lg cursor-pointer"
                        >
                          Batalkan Pengalihan
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[780px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                    <tr>
                      <th className="py-2.5 px-3">NO. SERAH TERIMA</th>
                      <th className="py-2.5 px-3">BARANG / BARCODE UNIT</th>
                      <th className="py-2.5 px-3">DARI &rarr; KEPADA</th>
                      <th className="py-2.5 px-3">WAKTU PEMAKAIAN</th>
                      <th className="py-2.5 px-3 text-center">STATUS</th>
                      <th className="py-2.5 px-3 text-right">AKSI</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historyList.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-900">
                          {h.handoverNumber}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">
                            {h.loanItem.tool?.name || h.loanItem.inventory?.name}
                          </div>
                          {h.toolUnit && (
                            <div className="font-mono text-[11px] text-[#1E40AF] font-semibold">
                              {h.toolUnit.unitCode}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          {h.fromEmployee.name} &rarr; <span className="font-semibold text-slate-900">{h.toEmployee.name}</span>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-slate-800 tabular-nums">
                          {formatUsageWindowLabel(h.usageStartAt, h.usageEndAt, h.usedMinutes, h.isUnused)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`text-xs font-bold uppercase ${
                              h.status === 'ACCEPTED'
                                ? 'text-emerald-800'
                                : h.status === 'PENDING'
                                ? 'text-[#92400E]'
                                : 'text-slate-600'
                            }`}
                          >
                            {h.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {h.status === 'PENDING' && h.fromEmployee.id === myEmployeeId ? (
                            <button
                              type="button"
                              onClick={() => handleCancelHandover(h.id)}
                              className="text-[#991B1B] hover:underline font-semibold cursor-pointer"
                            >
                              Batalkan
                            </button>
                          ) : (
                            <span className="text-slate-600">-</span>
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
      </div>
    </AppShell>
  );
}
