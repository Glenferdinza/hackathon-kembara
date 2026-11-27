'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { Pagination } from '@/components/ui/Pagination';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import { formatUsageWindowLabel } from '@/lib/usage-time';

type ReportTab = 'riwayat' | 'pemakaian' | 'keterlambatan' | 'umur_pakai';

interface HistoryTxItem {
  id: string;
  quantity: number;
  tool?: { name: string } | null;
  inventory?: { name: string } | null;
}

interface HistoryTransaction {
  id: string;
  transactionNumber: string;
  loanDate: string;
  expectedReturnDate: string;
  actualReturnDate?: string | null;
  status: string;
  computedStatus?: string;
  employee?: { nik?: string; employeeCode?: string | null; name?: string; department?: string } | null;
  admin?: { name?: string } | null;
  items?: HistoryTxItem[];
}

interface UsageStatItem {
  code: string;
  name: string;
  type: string;
  brand: string;
  timesBorrowed: number;
  totalQtyBorrowed: number;
  availableStock: number;
  totalStock: number;
  minStock: number;
}

interface DelinquentWorker {
  id: string;
  nik: string;
  name: string;
  department: string;
  shift: string;
  phone: string;
  currentOverdueCount: number;
  totalLateCount: number;
  status: string;
  overdueDetails: Array<{ loanNumber: string; items: string }>;
}

interface MaintenanceItem {
  id: string;
  itemType: string;
  code: string;
  name: string;
  type: string;
  totalStock: number;
  availableStock: number;
  repairStock: number;
  scrapStock: number;
}

interface LifespanUsageLog {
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
  toolUnit?: {
    unitCode: string;
    maxLifeMinutes: number;
    tool?: { code: string; name: string } | null;
  } | null;
  employee?: { nik: string; name: string } | null;
  loanTransaction?: { transactionNumber: string; loanDate: string } | null;
}

interface UnitWearStat {
  id: string;
  unitCode: string;
  toolCode: string;
  toolName: string;
  status: string;
  maxLifeMinutes: number;
  usedLifeMinutes: number;
  remainingLifeMinutes: number;
  resharpenCount: number;
  wearPercent: number;
  remainPercent: number;
  isCritical: boolean;
}

function isLowStockItem(item: { totalStock: number; availableStock: number; minStock: number }): boolean {
  if (item.totalStock <= 0) return false;
  return item.minStock > 0
    ? item.availableStock <= item.minStock && item.availableStock < item.totalStock
    : item.availableStock === 0;
}

export default function HistoryPage() {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<ReportTab>(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t === 'pemakaian' || t === 'keterlambatan' || t === 'umur_pakai' || t === 'riwayat') {
        return t;
      }
    }
    return 'riwayat';
  });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Tab 1: Riwayat Transaksi
  const [transactions, setTransactions] = useState<HistoryTransaction[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [totalPages, setTotalPages] = useState(1);
  const [totalTransactions, setTotalTransactions] = useState(0);

  // Tab 2: Pemakaian & Frekuensi
  const [usageList, setUsageList] = useState<UsageStatItem[]>([]);
  const [tab2Page, setTab2Page] = useState(1);
  const tab2PageSize = 10;

  // Tab 3: Keterlambatan per Pekerja
  const [delinquents, setDelinquents] = useState<DelinquentWorker[]>([]);
  const [tab3Page, setTab3Page] = useState(1);
  const tab3PageSize = 10;

  // Tab 4: Umur Pakai & Kondisi
  const [lifespanData, setLifespanData] = useState<{
    summary: { totalReturns: number; baikCount: number; ausCount: number; rusakCount: number; hilangCount: number };
    maintenanceItems: MaintenanceItem[];
    returnLogs: unknown[];
    usageLogs?: LifespanUsageLog[];
    unitWearStats?: UnitWearStat[];
  } | null>(null);
  const [repairingId, setRepairingId] = useState<string | null>(null);

  const loadTabData = useCallback(async () => {
    if (activeTab === 'riwayat') {
      const res = await fetch(`/api/history?tab=transactions&search=${encodeURIComponent(search)}&page=${page}&limit=${pageSize}`);
      if (res.ok) {
        const json = await res.json();
        setTransactions(json.data || []);
        setTotalPages(json.pagination?.totalPages || 1);
        setTotalTransactions(json.pagination?.total || 0);
      }
    } else if (activeTab === 'pemakaian') {
      const res = await fetch(`/api/history?tab=usage&search=${encodeURIComponent(search)}`);
      if (res.ok) {
        const json = await res.json();
        setUsageList(json.data || []);
      }
    } else if (activeTab === 'keterlambatan') {
      const res = await fetch(`/api/history?tab=delinquency&search=${encodeURIComponent(search)}`);
      if (res.ok) {
        const json = await res.json();
        setDelinquents(json.data || []);
      }
    } else if (activeTab === 'umur_pakai') {
      const res = await fetch(`/api/history?tab=lifespan`);
      if (res.ok) {
        const json = await res.json();
        setLifespanData(json);
      }
    }
  }, [activeTab, search, page, pageSize]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      await loadTabData();
    } catch {
      showToast('Gagal memuat data laporan.', 'error');
    } finally {
      setLoading(false);
    }
  }, [loadTabData, showToast]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      setLoading(true);
      try {
        await loadTabData();
      } catch {
        if (active) showToast('Gagal memuat data laporan.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadTabData, showToast]);

  const handleTabChange = (tab: ReportTab) => {
    setActiveTab(tab);
    setSearch('');
    setPage(1);
    setTab2Page(1);
    setTab3Page(1);
  };

  const handleCompleteRepair = async (tool: MaintenanceItem) => {
    if (!tool.id || !tool.itemType) return;
    setRepairingId(tool.id);
    try {
      const res = await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'complete_repair',
          id: tool.id,
          itemType: tool.itemType,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menyelesaikan servis.', 'error');
      } else {
        showToast(
          `Servis ${tool.code} (${tool.name}) selesai. ${tool.repairStock} unit dikembalikan ke stok tersedia.`,
          'info'
        );
        invalidateDashboardSummaryCache();
        fetchData();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi saat memperbarui status servis.', 'error');
    } finally {
      setRepairingId(null);
    }
  };

  const getExportUrl = () => {
    if (activeTab === 'riwayat') return '/api/excel/export?type=loans';
    if (activeTab === 'pemakaian') return '/api/excel/export?type=usage';
    if (activeTab === 'keterlambatan') return '/api/excel/export?type=overdue';
    return '/api/excel/export?type=lifespan';
  };

  return (
    <AppShell>
      <div className="space-y-3 pb-4">
        {/* Header - Flowchart Hal. 8: Riwayat & Laporan */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h1 className="text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
                Riwayat &amp; Laporan Operasional
              </h1>
              <span className="text-xs font-semibold text-slate-500">
                (Audit Log &amp; Rekapitulasi)
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Audit ketertelusuran peminjaman, frekuensi pemakaian tool, rekam jejak keterlambatan, dan estimasi umur pakai
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RefreshButton onRefresh={fetchData} loading={loading} />
            <a
              href={getExportUrl()}
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 transition-colors"
            >
              Ekspor Excel (.xlsx)
            </a>
          </div>
        </div>

        {/* 4 Official Tabs - Flowchart Hal. 8 (Flat style) */}
        <div className="flex border-b border-slate-200 gap-1 overflow-x-auto text-xs">
          <button
            onClick={() => handleTabChange('riwayat')}
            className={`px-4 py-2 font-semibold border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'riwayat'
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Riwayat Transaksi {totalTransactions > 0 && `(${totalTransactions})`}
          </button>
          <button
            onClick={() => handleTabChange('pemakaian')}
            className={`px-4 py-2 font-semibold border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'pemakaian'
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Frekuensi Pemakaian Tool
          </button>
          <button
            onClick={() => handleTabChange('keterlambatan')}
            className={`px-4 py-2 font-semibold border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'keterlambatan'
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Keterlambatan per Pekerja
          </button>
          <button
            onClick={() => handleTabChange('umur_pakai')}
            className={`px-4 py-2 font-semibold border-b-2 transition-colors whitespace-nowrap ${
              activeTab === 'umur_pakai'
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Umur Pakai &amp; Kondisi Tool
          </button>
        </div>

        {/* Filters - Flat row without boxed card */}
        {activeTab !== 'umur_pakai' && (
          <div className="flex items-center justify-between gap-3 py-2 border-b border-slate-200">
            <div className="w-full sm:max-w-xs">
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                  setTab2Page(1);
                  setTab3Page(1);
                }}
                placeholder={
                  activeTab === 'riwayat'
                    ? 'Cari No. Peminjaman, NIK, atau nama...'
                    : activeTab === 'pemakaian'
                    ? 'Cari kode barang, nama, jenis...'
                    : 'Cari NIK atau nama pekerja...'
                }
                className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            {search && (
              <button
                onClick={() => {
                  setSearch('');
                  setPage(1);
                  setTab2Page(1);
                  setTab3Page(1);
                }}
                className="text-xs text-slate-500 hover:text-slate-800 underline px-1"
              >
                Reset
              </button>
            )}
          </div>
        )}

        {/* TAB 1: RIWAYAT TRANSAKSI */}
        {activeTab === 'riwayat' && (
          <div className="space-y-3">
            {loading ? (
              <div className="border-t border-slate-200 mt-2">
                <SkeletonTable rows={8} cols={8} />
              </div>
            ) : transactions.length === 0 ? (
              <EmptyState
                title="Tidak Ada Riwayat Transaksi"
                description="Belum ada transaksi peminjaman yang tercatat atau cocok dengan kata kunci pencarian."
                actionLabel="Reset Pencarian"
                onAction={() => { setSearch(''); setPage(1); }}
                className="border-t border-slate-200 mt-2"
              />
            ) : (
              <>
                {/* Mobile Card View (< 768px) */}
                <div className="md:hidden divide-y divide-slate-200 border-t border-slate-200 mt-2 bg-white">
                  {transactions.map((tx) => {
                    const effectiveStatus = tx.computedStatus || tx.status;
                    return (
                    <div key={tx.id} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-mono font-bold text-slate-900 tabular-nums">{tx.transactionNumber}</div>
                          <div className="text-[13px] font-bold text-slate-900 mt-0.5">{tx.employee?.name || '-'}</div>
                          <div className="text-xs text-slate-600 tabular-nums">
                            {tx.employee?.nik} | {tx.employee?.department}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-xs font-semibold ${
                            effectiveStatus === 'SELESAI'
                              ? 'text-slate-600'
                              : effectiveStatus === 'TERLAMBAT'
                              ? 'text-[#991B1B] font-bold'
                              : effectiveStatus === 'MENDEKATI_JATUH_TEMPO'
                              ? 'text-[#92400E] font-semibold'
                              : 'text-[#1E40AF]'
                          }`}
                        >
                          {effectiveStatus === 'MENDEKATI_JATUH_TEMPO' ? 'JATUH TEMPO' : effectiveStatus}
                        </span>
                      </div>
                      <div className="text-xs text-slate-800 space-y-0.5">
                        {tx.items?.map((item: HistoryTxItem) => (
                          <div key={item.id}>
                            - {item.tool?.name || item.inventory?.name} ({item.quantity}x)
                          </div>
                        ))}
                      </div>
                      <div className="text-[11px] text-slate-600 tabular-nums pt-1 border-t border-slate-100">
                        Pinjam {new Date(tx.loanDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })} | Tenggat {new Date(tx.expectedReturnDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                      </div>
                    </div>
                    );
                  })}
                </div>

                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto border-t border-slate-200 mt-2">
                  <table className="w-full text-left text-xs min-w-[950px]">
                    <thead className="border-b-2 border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider bg-slate-50/50">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">NO. TRANSAKSI</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">PEMINJAM (NIK)</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DAFTAR BARANG</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">TGL PINJAM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">BATAS KEMBALI</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">TGL REALISASI</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">ADMIN</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {transactions.map((tx) => {
                        const effectiveStatus = tx.computedStatus || tx.status;
                        return (
                        <tr key={tx.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {tx.transactionNumber}
                          </td>
                          <td className="py-2.5 px-3">
                            <p className="font-semibold text-slate-900">{tx.employee?.name || '-'}</p>
                            <p className="text-[11px] tabular-nums text-slate-600">{tx.employee?.nik} | {tx.employee?.department}</p>
                          </td>
                          <td className="py-2.5 px-3 max-w-xs">
                            <div className="space-y-0.5">
                              {tx.items?.map((item: HistoryTxItem) => (
                                <p key={item.id} className="truncate text-slate-800">
                                  - {item.tool?.name || item.inventory?.name} ({item.quantity}x)
                                </p>
                              ))}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap tabular-nums">
                            {new Date(tx.loanDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap tabular-nums">
                            {new Date(tx.expectedReturnDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap tabular-nums">
                            {tx.actualReturnDate
                              ? new Date(tx.actualReturnDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
                              : '-'}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <span
                              className={`text-xs font-semibold ${
                                effectiveStatus === 'SELESAI'
                                  ? 'text-slate-600'
                                  : effectiveStatus === 'TERLAMBAT'
                                  ? 'text-[#991B1B] font-bold'
                                  : effectiveStatus === 'MENDEKATI_JATUH_TEMPO'
                                  ? 'text-[#92400E] font-semibold'
                                  : 'text-[#1E40AF]'
                              }`}
                            >
                              {effectiveStatus === 'MENDEKATI_JATUH_TEMPO' ? 'JATUH TEMPO' : effectiveStatus}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 text-xs whitespace-nowrap">
                            {tx.admin?.name || 'Admin YPTI'}
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* Reusable Enterprise Pagination */}
            <Pagination
              currentPage={page}
              totalPages={totalPages}
              totalItems={totalTransactions}
              pageSize={pageSize}
              onPageChange={(p) => setPage(p)}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
              pageSizeOptions={[10, 15, 25, 50]}
              itemName="transaksi"
            />
          </div>
        )}

        {/* TAB 2: PEMAKAIAN & FREKUENSI */}
        {activeTab === 'pemakaian' && (
          <div className="space-y-3">
            {loading ? (
              <div className="border-t border-slate-200 mt-2">
                <SkeletonTable rows={8} cols={8} />
              </div>
            ) : usageList.length === 0 ? (
              <EmptyState
                title="Belum Ada Data Pemakaian"
                description="Belum ada riwayat pemakaian perkakas yang tercatat di sistem."
                className="border-t border-slate-200 mt-2"
              />
            ) : (
              <>
                {/* Mobile Card View (< 768px) */}
                <div className="md:hidden divide-y divide-slate-200 border-t border-slate-200 mt-2 bg-white">
                  {usageList
                    .slice((tab2Page - 1) * tab2PageSize, tab2Page * tab2PageSize)
                    .map((item, idx) => {
                      const isLowStock = isLowStockItem(item);
                      const overallRank = (tab2Page - 1) * tab2PageSize + idx + 1;
                      return (
                        <div key={item.code} className="p-3.5 space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono font-bold text-slate-900 tabular-nums">#{overallRank} | {item.code}</div>
                              <div className="text-[13px] font-bold text-slate-900 mt-0.5">{item.name}</div>
                              <div className="text-xs text-slate-600">{item.type} | {item.brand}</div>
                            </div>
                            <span className={`shrink-0 text-xs font-semibold ${isLowStock ? 'text-[#92400E]' : 'text-slate-600'}`}>
                              {isLowStock ? 'Stok Menipis' : 'Aman'}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-slate-100 text-center tabular-nums">
                            <div>
                              <div className="text-[11px] text-slate-600">Frekuensi</div>
                              <div className="font-bold text-[#1E40AF]">{item.timesBorrowed}x</div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-600">Qty Pinjam</div>
                              <div className="font-bold text-slate-900">{item.totalQtyBorrowed}</div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-600">Siap / Total</div>
                              <div className="font-bold text-slate-800">{item.availableStock} / {item.totalStock}</div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                </div>

                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto border-t border-slate-200 mt-2">
                  <table className="w-full text-left text-xs min-w-[950px]">
                    <thead className="border-b-2 border-slate-200 text-slate-600 font-semibold uppercase tracking-wider bg-slate-50/50">
                      <tr>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">PERINGKAT</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">KODE BARANG</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">NAMA BARANG</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">JENIS &amp; MEREK</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">FREKUENSI PINJAM</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">TOTAL QTY DIPINJAM</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">STOK TERSEDIA</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS STOK</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {usageList
                        .slice((tab2Page - 1) * tab2PageSize, tab2Page * tab2PageSize)
                        .map((item, idx) => {
                          const isLowStock = isLowStockItem(item);
                          const overallRank = (tab2Page - 1) * tab2PageSize + idx + 1;
                          return (
                            <tr key={item.code} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-2.5 px-3 text-center font-bold text-slate-700 whitespace-nowrap tabular-nums">
                                #{overallRank}
                              </td>
                              <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                                {item.code}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-slate-900">
                                {item.name}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">
                                {item.type} | {item.brand}
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold text-[#1E40AF] whitespace-nowrap tabular-nums">
                                {item.timesBorrowed}x transaksi
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold text-slate-900 whitespace-nowrap tabular-nums">
                                {item.totalQtyBorrowed} unit
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                                <span className={isLowStock ? 'text-[#92400E] font-bold' : 'text-slate-700'}>
                                  {item.availableStock} / {item.totalStock}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-center whitespace-nowrap text-xs font-semibold">
                                {isLowStock ? (
                                  <span className="text-[#92400E] font-bold">
                                    Perlu Pengadaan
                                  </span>
                                ) : (
                                  <span className="text-slate-600">
                                    Aman
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>

                {/* Tab 2 Pagination */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-2 border-t border-slate-200">
                  <span>
                    Menampilkan {(tab2Page - 1) * tab2PageSize + 1} -{' '}
                    {Math.min(tab2Page * tab2PageSize, usageList.length)} dari {usageList.length} perkakas
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={tab2Page <= 1}
                      onClick={() => setTab2Page((p) => Math.max(1, p - 1))}
                      className="min-w-[40px] h-10 sm:min-w-[30px] sm:h-7 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
                    >
                      &lt;
                    </button>
                    <span className="px-2 font-semibold text-slate-700 tabular-nums">
                      {tab2Page} / {Math.ceil(usageList.length / tab2PageSize) || 1}
                    </span>
                    <button
                      type="button"
                      disabled={tab2Page >= Math.ceil(usageList.length / tab2PageSize)}
                      onClick={() => setTab2Page((p) => p + 1)}
                      className="min-w-[40px] h-10 sm:min-w-[30px] sm:h-7 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
                    >
                      &gt;
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: KETERLAMBATAN PER PEKERJA */}
        {activeTab === 'keterlambatan' && (
          <div className="space-y-3">
            {loading ? (
              <div className="border-t border-slate-200 mt-2">
                <SkeletonTable rows={8} cols={8} />
              </div>
            ) : delinquents.length === 0 ? (
              <EmptyState
                title="Tidak Ada Riwayat Keterlambatan"
                description="Semua pengembalian perkakas tercatat tepat waktu."
                className="border-t border-slate-200 mt-2"
              />
            ) : (
              <>
                {/* Mobile Card View (< 768px) */}
                <div className="md:hidden divide-y divide-slate-200 border-t border-slate-200 mt-2 bg-white">
                  {delinquents
                    .slice((tab3Page - 1) * tab3PageSize, tab3Page * tab3PageSize)
                    .map((worker) => (
                      <div key={worker.id} className="p-3.5 space-y-1.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono font-bold text-slate-900 tabular-nums">{worker.nik}</div>
                            <div className="text-[13px] font-bold text-slate-900 mt-0.5">{worker.name}</div>
                            <div className="text-xs text-slate-600">{worker.department} | {worker.shift}</div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className={`font-bold tabular-nums ${worker.currentOverdueCount > 0 ? 'text-[#991B1B]' : 'text-slate-600'}`}>
                              {worker.currentOverdueCount > 0 ? `${worker.currentOverdueCount} Aktif Telat` : 'Tidak Telat'}
                            </div>
                            <div className="text-[11px] text-slate-600 tabular-nums">Total {worker.totalLateCount}x</div>
                          </div>
                        </div>
                        {worker.overdueDetails.length > 0 && (
                          <div className="pt-1.5 border-t border-slate-100 space-y-0.5 text-[11px] text-slate-700">
                            {worker.overdueDetails.map((det, dIdx) => (
                              <div key={dIdx}>
                                <strong className="tabular-nums">{det.loanNumber}</strong> ({det.items})
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                </div>

                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto border-t border-slate-200 mt-2">
                  <table className="w-full text-left text-xs min-w-[950px]">
                    <thead className="border-b-2 border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider bg-slate-50/50">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">NIK</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">NAMA PEKERJA</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DEPARTEMEN &amp; SHIFT</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">KONTAK WHATSAPP</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">TERLAMBAT SAAT INI</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">TOTAL RIWAYAT TELAT</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DETAIL PINJAMAN OVERDUE</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS ANGGOTA</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {delinquents
                        .slice((tab3Page - 1) * tab3PageSize, tab3Page * tab3PageSize)
                        .map((worker) => (
                          <tr key={worker.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                              {worker.nik}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-slate-900">
                              {worker.name}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">
                              {worker.department} | {worker.shift}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap tabular-nums">
                              {worker.phone}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              {worker.currentOverdueCount > 0 ? (
                                <span className="font-bold text-[#991B1B] tabular-nums">
                                  {worker.currentOverdueCount} Peminjaman
                                </span>
                              ) : (
                                <span className="text-slate-600">-</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-center font-bold text-slate-800 whitespace-nowrap tabular-nums">
                              {worker.totalLateCount} kali
                            </td>
                            <td className="py-2.5 px-3 max-w-xs">
                              {worker.overdueDetails.length > 0 ? (
                                <div className="space-y-1">
                                  {worker.overdueDetails.map((det, dIdx) => (
                                    <div key={dIdx} className="text-[11px] text-slate-800">
                                      <span className="font-bold tabular-nums">{det.loanNumber}</span> ({det.items})
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-slate-600 text-[11px]">Tidak ada pinjaman tertunda aktif</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap font-medium text-xs">
                              {worker.status === 'AKTIF' ? (
                                <span className="text-slate-700">{worker.status}</span>
                              ) : (
                                <span className="text-slate-900 font-bold">{worker.status}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>

                {/* Tab 3 Pagination */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-2 border-t border-slate-200">
                  <span>
                    Menampilkan {(tab3Page - 1) * tab3PageSize + 1} -{' '}
                    {Math.min(tab3Page * tab3PageSize, delinquents.length)} dari {delinquents.length} pekerja
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={tab3Page <= 1}
                      onClick={() => setTab3Page((p) => Math.max(1, p - 1))}
                      className="min-w-[40px] h-10 sm:min-w-[30px] sm:h-7 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
                    >
                      &lt;
                    </button>
                    <span className="px-2 font-semibold text-slate-700 tabular-nums">
                      {tab3Page} / {Math.ceil(delinquents.length / tab3PageSize) || 1}
                    </span>
                    <button
                      type="button"
                      disabled={tab3Page >= Math.ceil(delinquents.length / tab3PageSize)}
                      onClick={() => setTab3Page((p) => p + 1)}
                      className="min-w-[40px] h-10 sm:min-w-[30px] sm:h-7 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
                    >
                      &gt;
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 4: UMUR PAKAI & KONDISI (Hal. 8 Flowchart) */}
        {activeTab === 'umur_pakai' && (
          <div className="space-y-4">
            {/* KPI Strip Umur Pakai (Flat horizontal) */}
            <div className="grid grid-cols-2 sm:grid-cols-5 border border-slate-200 rounded bg-white overflow-hidden">
              <div className="px-3 py-2.5 min-w-0 border-b border-r sm:border-b-0 border-slate-200">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block truncate">TOTAL PENGEMBALIAN</span>
                <p className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                  {lifespanData?.summary?.totalReturns || 0} unit
                </p>
              </div>
              <div className="px-3 py-2.5 min-w-0 border-b sm:border-b-0 sm:border-r border-slate-200">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#1E40AF] block truncate">KONDISI BAIK</span>
                <p className="text-base font-bold text-[#1E40AF] mt-0.5 tabular-nums">
                  {lifespanData?.summary?.baikCount || 0} unit
                </p>
              </div>
              <div className="px-3 py-2.5 min-w-0 border-b border-r sm:border-b-0 border-slate-200">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block truncate">KONDISI AUS (REGRIND)</span>
                <p className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                  {lifespanData?.summary?.ausCount || 0} unit
                </p>
              </div>
              <div className="px-3 py-2.5 min-w-0 border-b sm:border-b-0 sm:border-r border-slate-200">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block truncate">KONDISI RUSAK</span>
                <p className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                  {lifespanData?.summary?.rusakCount || 0} unit
                </p>
              </div>
              <div className="col-span-2 sm:col-span-1 px-3 py-2.5 min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-700 block truncate">HILANG</span>
                <p className="text-base font-bold text-slate-800 mt-0.5 tabular-nums">
                  {lifespanData?.summary?.hilangCount || 0} unit
                </p>
              </div>
            </div>

            {/* Maintenance & Repair Stock Tracking Table */}
            <div>
              <div className="pb-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold font-heading text-slate-900 uppercase">
                  Daftar Tool Dalam Perawatan (Regrind / Service) & Afkir
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">
                  {lifespanData?.maintenanceItems?.length || 0} item
                </span>
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[950px]">
                  <thead className="border-b-2 border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider bg-slate-50/50">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">KODE TOOL</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">NAMA BARANG</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">KATEGORI & JENIS</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">TOTAL ASLI</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">TERSEDIA</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">PERAWATAN / REGRIND</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">AFKIR / SCRAP</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">ACTION SOP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {!lifespanData?.maintenanceItems || lifespanData.maintenanceItems.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-slate-600">
                          Tidak ada tool yang sedang dalam antrean perawatan regrind atau afkir saat ini.
                        </td>
                      </tr>
                    ) : (
                      lifespanData.maintenanceItems.map((tool: MaintenanceItem) => (
                        <tr key={tool.code} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {tool.code}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-900">
                            {tool.name}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {tool.type}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap tabular-nums">
                            {tool.totalStock}
                          </td>
                          <td className="py-2.5 px-3 text-right text-[#1E40AF] font-bold whitespace-nowrap tabular-nums">
                            {tool.availableStock}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-800 font-bold whitespace-nowrap tabular-nums">
                            {tool.repairStock} unit
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-900 font-bold whitespace-nowrap tabular-nums">
                            {tool.scrapStock} unit
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {tool.repairStock > 0 ? (
                              <button
                                type="button"
                                disabled={repairingId === tool.id}
                                onClick={() => handleCompleteRepair(tool)}
                                className="px-2.5 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
                              >
                                {repairingId === tool.id ? 'Memproses...' : 'Selesai Servis'}
                              </button>
                            ) : (
                              <span className="text-xs font-medium text-slate-600">
                                Afkir Permanen
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View (< 768px) */}
              <div className="md:hidden divide-y divide-slate-200 border border-slate-200 rounded bg-white mt-2">
                {!lifespanData?.maintenanceItems || lifespanData.maintenanceItems.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-600">
                    Tidak ada tool yang sedang dalam antrean perawatan regrind atau afkir saat ini.
                  </div>
                ) : (
                  lifespanData.maintenanceItems.map((tool: MaintenanceItem) => (
                    <div key={tool.code} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-slate-900 tabular-nums">{tool.code}</div>
                          <div className="text-[13px] font-bold text-slate-900 mt-0.5">{tool.name}</div>
                          <div className="text-xs text-slate-600">{tool.type}</div>
                        </div>
                        <span className="shrink-0 font-bold text-[#92400E] tabular-nums">
                          Servis {tool.repairStock}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-slate-100 text-center tabular-nums">
                        <div>
                          <div className="text-[11px] text-slate-600">Siap</div>
                          <div className="font-bold text-[#1E40AF]">{tool.availableStock}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-600">Regrind</div>
                          <div className="font-bold text-slate-900">{tool.repairStock}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-600">Afkir</div>
                          <div className="font-bold text-[#991B1B]">{tool.scrapStock}</div>
                        </div>
                      </div>
                      {tool.repairStock > 0 && (
                        <button
                          type="button"
                          disabled={repairingId === tool.id}
                          onClick={() => handleCompleteRepair(tool)}
                          className="w-full min-h-[42px] px-3 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded cursor-pointer"
                        >
                          {repairingId === tool.id ? 'Memproses...' : 'Selesai Servis'}
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Tabel Analitik Pemakaian Live Time & Keausan Tool */}
            <div className="space-y-2 pt-2">
              <div className="pb-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold font-heading text-slate-900 uppercase">
                  Log Pemakaian Riil Alat (Live Time &amp; Persentase Keausan)
                </h3>
                <span className="text-xs text-slate-600 tabular-nums">
                  {lifespanData?.usageLogs?.length || 0} catatan terakhir
                </span>
              </div>

              {/* Mobile Card View (< 768px) */}
              <div className="md:hidden divide-y divide-slate-200 border border-slate-200 rounded bg-white">
                {!lifespanData?.usageLogs || lifespanData.usageLogs.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-600">
                    Belum ada log pemakaian menit riil pada unit tool.
                  </div>
                ) : (
                  lifespanData.usageLogs.map((log) => {
                    const maxLife = log.toolUnit?.maxLifeMinutes || 1200;
                    const wearPct =
                      maxLife > 0
                        ? Math.min(
                            100,
                            Math.max(0, Math.round(((maxLife - log.remainingAfter) / maxLife) * 100))
                          )
                        : 0;
                    return (
                      <div key={log.id} className="p-3.5 space-y-1.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono font-bold text-[#1E40AF]">
                              {log.toolUnit?.unitCode || '-'}
                            </div>
                            <div className="text-[13px] font-bold text-slate-900">
                              {log.toolUnit?.tool?.name || '-'}
                            </div>
                            <div className="text-slate-600">
                              {log.employee ? `${log.employee.name} (${log.employee.nik})` : 'Admin / Sistem'}
                            </div>
                          </div>
                          <span className="shrink-0 font-bold text-slate-800 tabular-nums">
                            Aus {wearPct}%
                          </span>
                        </div>
                        <div className="font-semibold text-slate-900 tabular-nums">
                          {formatUsageWindowLabel(
                            log.usageStartAt,
                            log.usageEndAt,
                            log.usedMinutes,
                            log.isUnused
                          )}
                        </div>
                        <div className="flex items-center justify-between text-slate-600 tabular-nums">
                          <span>
                            {log.actionType} [{log.trackingSource || 'MANUAL'}]
                          </span>
                          <span className="font-bold text-[#1E40AF]">
                            Sisa {log.remainingAfter.toLocaleString('id-ID')} mnt
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden md:block overflow-x-auto bg-white border border-slate-200 rounded">
                <table className="w-full text-left text-xs min-w-[920px]">
                  <thead className="border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider bg-slate-50">
                    <tr>
                      <th className="py-2.5 px-3">UNIT &amp; TOOL</th>
                      <th className="py-2.5 px-3">OPERATOR / PINJAMAN</th>
                      <th className="py-2.5 px-3">AKSI / SUMBER</th>
                      <th className="py-2.5 px-3">WAKTU PAKAI RIIL</th>
                      <th className="py-2.5 px-3 text-right">SISA UMUR &amp; KEAUSAN</th>
                      <th className="py-2.5 px-3">TGL LOG</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {!lifespanData?.usageLogs || lifespanData.usageLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-600">
                          Belum ada log pemakaian menit riil pada unit tool.
                        </td>
                      </tr>
                    ) : (
                      lifespanData.usageLogs.map((log) => {
                        const maxLife = log.toolUnit?.maxLifeMinutes || 1200;
                        const wearPct =
                          maxLife > 0
                            ? Math.min(
                                100,
                                Math.max(0, Math.round(((maxLife - log.remainingAfter) / maxLife) * 100))
                              )
                            : 0;
                        return (
                          <tr key={log.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-3">
                              <div className="font-mono font-bold text-[#1E40AF]">
                                {log.toolUnit?.unitCode || '-'}
                              </div>
                              <div className="text-slate-800 font-medium">
                                {log.toolUnit?.tool?.name || '-'}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-900">
                                {log.employee ? `${log.employee.name} (${log.employee.nik})` : 'Admin / Sistem'}
                              </div>
                              {log.loanTransaction && (
                                <div className="font-mono text-[11px] text-slate-600">
                                  {log.loanTransaction.transactionNumber} (Pinjam{' '}
                                  {new Date(log.loanTransaction.loanDate).toLocaleDateString('id-ID')})
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span className="font-semibold text-slate-800">{log.actionType}</span>
                              <span className="ml-1.5 font-mono text-[11px] text-slate-600">
                                [{log.trackingSource || 'MANUAL'}]
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                              {formatUsageWindowLabel(
                                log.usageStartAt,
                                log.usageEndAt,
                                log.usedMinutes,
                                log.isUnused
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                              <div className="font-bold text-[#1E40AF]">
                                {log.remainingAfter.toLocaleString('id-ID')} / {maxLife.toLocaleString('id-ID')} mnt
                              </div>
                              <div className="text-[11px] font-semibold text-slate-700">
                                Aus {wearPct}%
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 tabular-nums whitespace-nowrap">
                              {new Date(log.createdAt).toLocaleString('id-ID')}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
