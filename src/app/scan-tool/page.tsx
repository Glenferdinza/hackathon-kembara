'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Nfc, RotateCcw, ScanBarcode } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useRfidStation } from '@/hooks/useRfidStation';
import { type RfidDeviceMessage } from '@/lib/rfid';
import { formatUsageWindowLabel } from '@/lib/usage-time';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import { isUserBarcode } from '@/lib/user-barcode';

const BarcodeScannerModal = dynamic(
  () => import('@/components/qr/QrScannerModal').then((m) => m.BarcodeScannerModal),
  { ssr: false }
);

interface ScannedUnitDetail {
  id: string;
  unitCode: string;
  supplierCode?: string | null;
  rfidUid?: string | null;
  maxLifeMinutes: number;
  usedLifeMinutes: number;
  remainingLifeMinutes: number;
  resharpenCount: number;
  status: string;
  stockStage?: string;
  currentLocationLabel?: string | null;
  notes?: string | null;
  tool: {
    id: string;
    code: string;
    name: string;
    specifications?: string | null;
    location: string;
    price: number;
    regrindPrice?: number;
    lifeAlertPercent: number;
    category?: { name: string } | null;
  };
  loanItems?: Array<{
    currentHolder?: { nik: string; name: string; shift?: string | null; department: string } | null;
    loanTransaction?: {
      transactionNumber: string;
      expectedReturnDate: string;
      employee?: { nik: string; name: string; department: string; shift?: string | null } | null;
    } | null;
  }>;
  usageLogs?: Array<{
    id: string;
    usedMinutes: number;
    remainingAfter: number;
    usageStartAt?: string | null;
    usageEndAt?: string | null;
    isUnused?: boolean;
    trackingSource?: string;
    actionType: string;
    notes?: string | null;
    createdAt: string;
    employee?: { nik: string; name: string; shift?: string | null } | null;
  }>;
}

function ScanToolContent() {
  const searchParams = useSearchParams();
  const initialCodeParam = searchParams.get('code')?.trim().toUpperCase() || '';
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [queryCode, setQueryCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [unitDetail, setUnitDetail] = useState<ScannedUnitDetail | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [adjustRemaining, setAdjustRemaining] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [submittingAdjust, setSubmittingAdjust] = useState(false);
  const [busyResharpen, setBusyResharpen] = useState(false);
  const queryInputRef = useRef<HTMLInputElement | null>(null);
  const lookupSeqRef = useRef(0);
  const lastAutoCodeRef = useRef('');

  const lookupUnit = useCallback(
    async (codeToFind?: string): Promise<ScannedUnitDetail | null> => {
      const clean = (codeToFind ?? queryCode).trim().toUpperCase();
      if (!clean) return null;
      const seq = ++lookupSeqRef.current;
      setQueryCode(clean);
      setLoading(true);
      try {
        const res = await fetch(`/api/tool-units?code=${encodeURIComponent(clean)}`);
        const json = await res.json();
        if (lookupSeqRef.current !== seq) return null;
        if (!res.ok) {
          showToast(json.error || `Tag RFID / unit "${clean}" tidak ditemukan.`, 'error');
          setUnitDetail(null);
          if (document.activeElement === queryInputRef.current) {
            queryInputRef.current?.select();
          }
          return null;
        } else {
          const found = json.data as ScannedUnitDetail;
          setUnitDetail(found);
          setQueryCode('');
          return found;
        }
      } catch {
        if (lookupSeqRef.current !== seq) return null;
        showToast('Gagal memeriksa tag RFID atau kode unit.', 'error');
        if (document.activeElement === queryInputRef.current) {
          queryInputRef.current?.select();
        }
        return null;
      } finally {
        if (lookupSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [queryCode, showToast]
  );

  const lookupUnitRef = useRef(lookupUnit);
  useEffect(() => {
    lookupUnitRef.current = lookupUnit;
  }, [lookupUnit]);

  const rfidStationSendRef = useRef<((msg: RfidDeviceMessage) => Promise<boolean>) | null>(null);

  const rfidStation = useRfidStation((ev) => {
    void lookupUnitRef.current(ev.uid).then((found) => {
      if (found) {
        void rfidStationSendRef.current?.({
          uid: ev.uid,
          ok: true,
          tool: found.unitCode,
          msg: `Umur ${found.remainingLifeMinutes}m`,
        });
      } else {
        void rfidStationSendRef.current?.({
          uid: ev.uid,
          ok: false,
          tool: ev.uid,
          msg: 'Tag tdk terdaftar',
        });
      }
    });
  });

  useEffect(() => {
    rfidStationSendRef.current = rfidStation.send;
  }, [rfidStation.send]);

  // Auto-capture USB Reader / Barcode Scanner langsung di halaman tanpa perlu buka modal
  useBarcodeScanner({
    enabled: !isScannerOpen,
    onScan: (code) => {
      if (isUserBarcode(code)) return;
      void lookupUnit(code);
    },
  });

  useEffect(() => {
    if (!initialCodeParam || lastAutoCodeRef.current === initialCodeParam) return;
    lastAutoCodeRef.current = initialCodeParam;
    const timer = window.setTimeout(() => {
      void lookupUnitRef.current(initialCodeParam);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialCodeParam]);

  const handleResharpen = async () => {
    if (!unitDetail || busyResharpen) return;
    const ok = await confirm({
      title: 'Konfirmasi Selesai Asah & Reset Umur Pakai',
      message: `Reset umur pakai unit ${unitDetail.unitCode} kembali ke ${unitDetail.maxLifeMinutes.toLocaleString('id-ID')} menit dan aktifkan kembali untuk peminjaman?`,
      confirmText: 'Reset Umur Pakai',
      cancelText: 'Batal',
      type: 'primary',
    });
    if (!ok) return;

    setBusyResharpen(true);
    try {
      const res = await fetch(`/api/tool-units/${unitDetail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESHARPEN' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal reset umur pakai.', 'error');
      } else {
        showToast('Umur pakai unit berhasil di-reset dan siap dipinjam.', 'success');
        invalidateDashboardSummaryCache();
        await lookupUnit(unitDetail.unitCode);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusyResharpen(false);
    }
  };

  const handleOpenAdjust = () => {
    if (!unitDetail) return;
    setAdjustRemaining(String(unitDetail.remainingLifeMinutes));
    setAdjustReason('');
    setIsAdjustOpen(true);
  };

  const handleSaveAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unitDetail) return;
    if (!adjustReason.trim()) {
      showToast('Alasan penyesuaian manual wajib diisi.', 'error');
      return;
    }
    const targetRem = parseInt(adjustRemaining, 10);
    if (isNaN(targetRem) || targetRem < 0 || targetRem > unitDetail.maxLifeMinutes) {
      showToast(
        `Sisa umur pakai harus antara 0 sampai ${unitDetail.maxLifeMinutes} menit.`,
        'error'
      );
      return;
    }

    setSubmittingAdjust(true);
    try {
      const res = await fetch(`/api/tool-units/${unitDetail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADJUSTMENT',
          remainingLifeMinutes: targetRem,
          reason: adjustReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menyesuaikan sisa umur pakai.', 'error');
      } else {
        showToast('Penyesuaian sisa umur pakai unit tersimpan.', 'success');
        invalidateDashboardSummaryCache();
        setIsAdjustOpen(false);
        await lookupUnit(unitDetail.unitCode);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmittingAdjust(false);
    }
  };

  const pct =
    unitDetail && unitDetail.maxLifeMinutes > 0
      ? Math.max(0, Math.min(100, Math.round((unitDetail.remainingLifeMinutes / unitDetail.maxLifeMinutes) * 100)))
      : 0;
  const isZeroAccumulationMode = Boolean(unitDetail && unitDetail.maxLifeMinutes === 0);
  const wearPct = 100 - pct;
  const activeLoan = unitDetail?.loanItems?.[0];
  const currentHolder = activeLoan?.currentHolder || activeLoan?.loanTransaction?.employee;

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
                Cek RFID &amp; Umur Tool
              </h1>
              <span
                className={`text-xs font-semibold ${
                  rfidStation.device?.online ? 'text-[#1E40AF]' : 'text-slate-600'
                }`}
              >
                {rfidStation.device?.online
                  ? `Stasiun RFID Online (${rfidStation.device.deviceId})`
                  : 'RFID Tap / Input UID Siap'}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              Tap tag RFID unit di alat ESP32 atau tembak pembaca USB / ketik kode unit untuk mengecek sisa umur pakai (menit), harga, dan pemegang aktif.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/rfid"
              className="min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5"
            >
              <Nfc className="w-4 h-4" />
              <span>Buka Stasiun RFID</span>
            </Link>
            <button
              type="button"
              onClick={() => setIsScannerOpen(true)}
              className="min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ScanBarcode className="w-4 h-4" />
              <span>Cadangan Kamera</span>
            </button>
          </div>
        </div>

        {/* Form Input Tap RFID Cepat */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            lookupUnit();
          }}
          className="bg-white border border-slate-200 rounded-lg p-3 sm:p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
        >
          <input
            ref={queryInputRef}
            type="text"
            autoFocus
            value={queryCode}
            onChange={(e) => setQueryCode(e.target.value.toUpperCase())}
            placeholder="Tap tag RFID (contoh A3 4F 2B 11) atau ketik kode unit (TOL-001-U01) lalu Enter..."
            className="flex-1 min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-md px-3.5 py-2 text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-[#1E40AF]"
          />
          <button
            type="submit"
            disabled={loading || !queryCode.trim()}
            className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
          >
            {loading ? 'Memeriksa...' : 'Cek Status RFID / Unit'}
          </button>
        </form>

        {!unitDetail ? (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <EmptyState
              title="Siap Membaca Tag RFID Unit Tool"
              description="Tap tag RFID pada pembaca ESP32 (atau hubungkan via Stasiun RFID), ketik UID RFID / kode unit di atas, atau gunakan tombol Cadangan Kamera."
            />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {unitDetail.unitCode}
                    </span>
                    {unitDetail.rfidUid && (
                      <span className="font-mono text-xs font-semibold text-[#1E40AF]">
                        RFID: {unitDetail.rfidUid}
                      </span>
                    )}
                    <span
                      className={`text-xs font-bold uppercase ${
                        unitDetail.status === 'TERSEDIA'
                          ? 'text-[#1E40AF]'
                          : unitDetail.status === 'PERLU_ASAH'
                          ? 'text-[#92400E]'
                          : unitDetail.status === 'RUSAK' || unitDetail.status === 'HILANG'
                          ? 'text-[#991B1B]'
                          : 'text-slate-700'
                      }`}
                    >
                      {unitDetail.status}
                    </span>
                    <span className="text-xs font-semibold text-slate-700">
                      · {unitDetail.stockStage === 'REGRIND' ? 'Stok Regrind / Asahan' : unitDetail.stockStage === 'BEKAS_PAKAI' ? 'Bekas Pakai' : 'Stok Baru'}
                    </span>
                  </div>
                  <h2 className="text-base font-bold text-slate-900 font-heading">
                    {unitDetail.tool.name} ({unitDetail.tool.code})
                  </h2>
                  <p className="text-xs text-slate-600">
                    {unitDetail.tool.category?.name || '-'} · Lokasi{' '}
                    {unitDetail.currentLocationLabel || unitDetail.tool.location} · Harga Baru Rp
                    {(unitDetail.tool.price || 0).toLocaleString('id-ID')}
                    {(unitDetail.tool.regrindPrice || 0) > 0
                      ? ` · Nilai Asahan Rp${(unitDetail.tool.regrindPrice || 0).toLocaleString('id-ID')}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleOpenAdjust}
                    className="min-h-[40px] sm:min-h-[34px] px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer transition-colors"
                  >
                    Sesuaikan Umur Manual
                  </button>
                  {(unitDetail.status === 'PERLU_ASAH' || unitDetail.status === 'RUSAK') && (
                    <button
                      type="button"
                      disabled={busyResharpen}
                      onClick={handleResharpen}
                      className="min-h-[40px] sm:min-h-[34px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{busyResharpen ? 'Mereset...' : 'Selesai Asah & Reset Umur'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Indikator Sisa Umur Pakai - Flat without inner bordered box */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="md:col-span-2 p-4 bg-[#F4F6FA] rounded-xl space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <span className="font-semibold text-slate-700">
                      {isZeroAccumulationMode ? 'Akumulasi Pemakaian Unit (Mulai 0)' : 'Sisa Umur Pakai Unit (Tool Life)'}
                    </span>
                    <span
                      className={`font-bold tabular-nums ${
                        !isZeroAccumulationMode && pct <= (unitDetail.tool.lifeAlertPercent || 15)
                          ? 'text-red-800'
                          : 'text-[#1E40AF]'
                      }`}
                    >
                      {isZeroAccumulationMode
                        ? `${unitDetail.remainingLifeMinutes.toLocaleString('id-ID')} Menit (Terpakai ${unitDetail.usedLifeMinutes.toLocaleString('id-ID')} mnt)`
                        : `${unitDetail.remainingLifeMinutes.toLocaleString('id-ID')} / ${unitDetail.maxLifeMinutes.toLocaleString('id-ID')} Menit (${pct}%)`}
                    </span>
                  </div>
                  {!isZeroAccumulationMode && (
                    <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pct <= (unitDetail.tool.lifeAlertPercent || 15) ? 'bg-red-700' : 'bg-[#1E40AF]'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600 tabular-nums">
                    <span>
                      Terpakai {unitDetail.usedLifeMinutes.toLocaleString('id-ID')} mnt
                      {!isZeroAccumulationMode && (
                        <>
                          {' '}(Keausan <strong className="text-slate-900">{wearPct}%</strong>)
                        </>
                      )}
                    </span>
                    <span>Riwayat Asah Ulang {unitDetail.resharpenCount} kali</span>
                  </div>
                </div>

                <div className="p-4 bg-[#F4F6FA] rounded-xl space-y-1">
                  <div className="text-[11px] text-slate-500 font-medium">Pemegang Aktif Saat Ini</div>
                  {currentHolder ? (
                    <>
                      <div className="font-bold text-slate-900">{currentHolder.name}</div>
                      <div className="text-[11px] font-mono text-slate-600">{currentHolder.nik}</div>
                      <div className="text-[11px] text-slate-600">
                        {currentHolder.department} {currentHolder.shift ? `| ${currentHolder.shift}` : ''}
                      </div>
                      {activeLoan?.loanTransaction?.transactionNumber && (
                        <div className="text-[11px] font-semibold text-[#1E40AF] pt-1">
                          {activeLoan.loanTransaction.transactionNumber}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="font-semibold text-slate-700 pt-1">
                      Tersimpan di {unitDetail.currentLocationLabel || unitDetail.tool.location}
                    </div>
                  )}
                </div>
              </div>

              {/* Log Pemakaian Menit per Operator */}
              <div className="pt-2 border-t border-slate-100 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900">
                  Riwayat Pemakaian Menit &amp; Serah Terima Unit
                </h3>
                <div className="overflow-x-auto -mx-4 sm:-mx-5">
                  <table className="w-full text-left text-xs min-w-[600px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                      <tr>
                        <th className="py-2 px-3">TANGGAL LOG</th>
                        <th className="py-2 px-3">OPERATOR</th>
                        <th className="py-2 px-3">AKSI / SUMBER</th>
                        <th className="py-2 px-3">PEMAKAIAN RIIL</th>
                        <th className="py-2 px-3 text-right">SISA UMUR</th>
                        <th className="py-2 px-3">CATATAN</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {unitDetail.usageLogs && unitDetail.usageLogs.length > 0 ? (
                        unitDetail.usageLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 tabular-nums text-slate-600 whitespace-nowrap">
                              {new Date(log.createdAt).toLocaleString('id-ID')}
                            </td>
                            <td className="py-2 px-3 font-medium text-slate-900">
                              {log.employee ? `${log.employee.name} (${log.employee.nik})` : 'Admin / Sistem'}
                            </td>
                            <td className="py-2 px-3 font-semibold text-slate-700 whitespace-nowrap">
                              {log.actionType}{' '}
                              <span className="text-[11px] font-mono text-slate-500">
                                [{log.trackingSource || 'MANUAL'}]
                              </span>
                            </td>
                            <td className="py-2 px-3 font-bold text-slate-900 tabular-nums whitespace-nowrap">
                              {formatUsageWindowLabel(
                                log.usageStartAt,
                                log.usageEndAt,
                                log.usedMinutes,
                                log.isUnused
                              )}
                            </td>
                            <td className="py-2 px-3 text-right font-bold text-[#1E40AF] tabular-nums whitespace-nowrap">
                              {log.remainingAfter.toLocaleString('id-ID')} mnt
                            </td>
                            <td className="py-2 px-3 text-slate-600">
                              {log.notes || '-'}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={6} className="py-4 text-center text-slate-600">
                            Belum ada catatan penggunaan menit pada unit ini.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {unitDetail && (
        <ModalDialog
          isOpen={isAdjustOpen}
          onClose={() => setIsAdjustOpen(false)}
          title={`Penyesuaian Manual Umur Unit ${unitDetail.unitCode}`}
          subtitle={`Sisa saat ini: ${unitDetail.remainingLifeMinutes} / Maks ${unitDetail.maxLifeMinutes} menit`}
          maxWidthClass="max-w-md"
          preventClose={submittingAdjust}
        >
          <form onSubmit={handleSaveAdjust} className="p-5 space-y-4 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Sisa Umur Pakai Baru (Menit) *
              </label>
              <input
                type="number"
                min={0}
                max={unitDetail.maxLifeMinutes}
                required
                value={adjustRemaining}
                onChange={(e) => setAdjustRemaining(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded px-3 py-2 font-mono font-bold tabular-nums"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Alasan Penyesuaian (Wajib untuk Audit Log) *
              </label>
              <input
                type="text"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Contoh: Koreksi hasil inspeksi fisik mata potong"
                className="w-full bg-white border border-slate-300 rounded px-3 py-2"
              />
            </div>
            <div className="pt-2 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                disabled={submittingAdjust}
                onClick={() => setIsAdjustOpen(false)}
                className="px-3.5 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submittingAdjust}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
              >
                {submittingAdjust ? 'Menyimpan...' : 'Simpan Penyesuaian'}
              </button>
            </div>
          </form>
        </ModalDialog>
      )}

      {isScannerOpen && (
        <BarcodeScannerModal
          isOpen={true}
          onClose={() => setIsScannerOpen(false)}
          onScan={(code) => {
            setIsScannerOpen(false);
            lookupUnit(code);
          }}
          title="Pindai Barcode Wadah Tool"
          defaultMode="CAMERA"
        />
      )}
    </AppShell>
  );
}

export default function ScanToolPage() {
  return (
    <Suspense fallback={null}>
      <ScanToolContent />
    </Suspense>
  );
}
