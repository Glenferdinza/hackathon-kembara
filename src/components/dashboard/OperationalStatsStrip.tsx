'use client';

import React from 'react';

interface OperationalKpiData {
  totalPhysicalUnits: number;
  totalAvailable: number;
  totalBorrowed: number;
  totalToolTypes?: number;
  totalToolUnits?: number;
  availableTools?: number;
  borrowedTools?: number;
  totalInventoryTypes?: number;
  totalInventoryUnits?: number;
  availableInventories?: number;
  borrowedInventories?: number;
  activeLoansCount?: number;
  overdueLoansCount: number;
  dueSoonCount: number;
  lowStockCount: number;
}

interface OperationalStatsStripProps {
  kpi: OperationalKpiData;
  loading?: boolean;
}

export function OperationalStatsStrip({ kpi, loading = false }: OperationalStatsStripProps) {
  const total = kpi.totalPhysicalUnits || 1;
  const formatPercentage = (value: number, totalUnits: number) => {
    if (!totalUnits || totalUnits <= 0 || value <= 0) return '0%';
    const pct = (value / totalUnits) * 100;
    if (pct > 0 && pct < 0.1) return '<0,1%';
    if (pct > 99.9 && pct < 100) return '99,9%';
    return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1).replace('.', ',')}%`;
  };

  const availablePct = formatPercentage(kpi.totalAvailable, total);
  const borrowedPct = formatPercentage(kpi.totalBorrowed, total);

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
      {/* 1. Total Fisik */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Total Fisik
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className="text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums leading-none">
            {loading ? '—' : kpi.totalPhysicalUnits.toLocaleString('id-ID')}
          </span>
          <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
            Unit
          </span>
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Tool &amp; Inventaris
        </div>
      </div>

      {/* 2. Stok Tersedia */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Stok Tersedia
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className="text-xl sm:text-2xl font-semibold text-[#1E40AF] tabular-nums leading-none">
            {loading ? '—' : kpi.totalAvailable.toLocaleString('id-ID')}
          </span>
          {!loading && (
            <span className="px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[11px] font-semibold text-[#1E40AF] tabular-nums whitespace-nowrap">
              {availablePct}
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Siap dipinjam di rak
        </div>
      </div>

      {/* 3. Sedang Dipinjam */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Sedang Dipinjam
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className="text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums leading-none">
            {loading ? '—' : kpi.totalBorrowed.toLocaleString('id-ID')}
          </span>
          {!loading && (
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[11px] font-semibold text-slate-700 tabular-nums whitespace-nowrap">
              {borrowedPct}
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Di lantai produksi
        </div>
      </div>

      {/* 4. Jatuh Tempo */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Jatuh Tempo
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className={`text-xl sm:text-2xl font-semibold tabular-nums leading-none ${!loading && kpi.dueSoonCount > 0 ? 'text-[#92400E]' : 'text-slate-900'}`}>
            {loading ? '—' : kpi.dueSoonCount}
          </span>
          {!loading && kpi.dueSoonCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#FFFBEB] text-[11px] font-semibold text-[#92400E] whitespace-nowrap">
              Hari Ini
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Batas akhir shift
        </div>
      </div>

      {/* 5. Terlambat */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Terlambat
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className={`text-xl sm:text-2xl font-semibold tabular-nums leading-none ${!loading && kpi.overdueLoansCount > 0 ? 'text-[#991B1B]' : 'text-slate-900'}`}>
            {loading ? '—' : kpi.overdueLoansCount}
          </span>
          {!loading && kpi.overdueLoansCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#FEF2F2] text-[11px] font-semibold text-[#991B1B] whitespace-nowrap">
              Overdue
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Melewati batas waktu
        </div>
      </div>

      {/* 6. Stok Menipis */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] min-w-0 flex flex-col justify-between">
        <div className="text-xs font-heading font-medium text-slate-600 whitespace-nowrap truncate">
          Stok Menipis
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-2">
          <span className={`text-xl sm:text-2xl font-semibold tabular-nums leading-none ${!loading && kpi.lowStockCount > 0 ? 'text-[#92400E]' : 'text-slate-900'}`}>
            {loading ? '—' : kpi.lowStockCount}
          </span>
          {!loading && kpi.lowStockCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#FFFBEB] text-[11px] font-semibold text-[#92400E] tabular-nums whitespace-nowrap">
              &le; Min
            </span>
          )}
        </div>
        <div className="text-[11px] text-slate-500 mt-2 whitespace-nowrap truncate">
          Perlu pengadaan baru
        </div>
      </div>
    </div>
  );
}

