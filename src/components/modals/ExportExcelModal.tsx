'use client';

import React, { useState } from 'react';
import { Calendar } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { ModalDialog } from '../ui/ModalDialog';
import { ResponsiveSelect } from '../ui/ResponsiveSelect';

export type ExportScope =
  | 'all'
  | 'tools'
  | 'inventories'
  | 'loans'
  | 'overdue'
  | 'usage'
  | 'lifespan'
  | 'employees'
  | 'locations';

export type ExportFormat = 'xlsx' | 'csv';

export interface ExportFilterRange {
  period: string;
  startDate?: string;
  endDate?: string;
  label?: string;
}

interface ExportExcelModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultType?: ExportScope;
  allowedTypes?: ExportScope[];
  filterRange?: ExportFilterRange;
}

const SCOPE_OPTIONS: Array<{ value: ExportScope; label: string; desc: string }> = [
  {
    value: 'all',
    label: 'Laporan Komprehensif (Multi-Sheet XLSX)',
    desc: 'Mencakup Master Tool, Master Inventaris, Riwayat Transaksi, Pemakaian Live Time, Data Karyawan, dan Lokasi Rak dalam satu file XLSX.',
  },
  {
    value: 'tools',
    label: 'Master Data Tool (Siap Bulk Update)',
    desc: 'Daftar perkakas mesin, brand, ukuran, material number, harga baru/regrind, stok, dan lokasi rak.',
  },
  {
    value: 'inventories',
    label: 'Master Data Inventaris',
    desc: 'Daftar inventaris pabrik, serial number, merek, model, stok, dan lokasi rak.',
  },
  {
    value: 'employees',
    label: 'Data Karyawan & Barcode User (USR-)',
    desc: 'Daftar NIK karyawan, kode badge, barcode user, jabatan, departemen, shift, dan WhatsApp.',
  },
  {
    value: 'locations',
    label: 'Manajemen Lokasi & Rak Penyimpanan',
    desc: 'Struktur folder Ruang, Lokasi Induk / Lemari, Nomor Rak / Laci, zona Baru vs Regrind, dan isi rak.',
  },
  {
    value: 'loans',
    label: 'Laporan Peminjaman & Keterlambatan',
    desc: 'Histori peminjaman karyawan, batas waktu tenggat, status transaksi, dan petugas admin.',
  },
  {
    value: 'overdue',
    label: 'Daftar Keterlambatan Aktif Saja',
    desc: 'Daftar peminjaman aktif yang sudah melewati batas waktu pengembalian.',
  },
  {
    value: 'usage',
    label: 'Pemakaian Live Time & Log Menit Tool',
    desc: 'Log pengurangan menit pemakaian aktual operator dari loket pengembalian dan oper shift.',
  },
  {
    value: 'lifespan',
    label: 'Rekap Umur Pakai & Servis Perkakas',
    desc: 'Ringkasan keausan, status stok unit (Baru/Bekas/Regrind), dan lokasi unit aktual.',
  },
];

export function ExportExcelModal({
  isOpen,
  onClose,
  defaultType = 'all',
  allowedTypes,
  filterRange,
}: ExportExcelModalProps) {
  const { showToast } = useToast();
  const visibleOptions = allowedTypes?.length
    ? SCOPE_OPTIONS.filter((opt) => allowedTypes.includes(opt.value))
    : SCOPE_OPTIONS;

  const [exportType, setExportType] = useState<ExportScope>(
    visibleOptions.some((o) => o.value === defaultType)
      ? defaultType
      : visibleOptions[0]?.value || 'all'
  );
  const [exportFormat, setExportFormat] = useState<ExportFormat>('xlsx');
  const [applyDateFilter, setApplyDateFilter] = useState<boolean>(
    Boolean(filterRange && filterRange.period !== 'all')
  );

  const hasActiveFilter = Boolean(filterRange && filterRange.period !== 'all');
  const selectedDesc = SCOPE_OPTIONS.find((o) => o.value === exportType)?.desc || '';
  const templateTypeMap: Partial<Record<ExportScope, 'tool' | 'inventory' | 'employee' | 'location'>> = {
    tools: 'tool',
    inventories: 'inventory',
    employees: 'employee',
    locations: 'location',
  };
  const matchingTemplateType = templateTypeMap[exportType];

  const handleDownload = () => {
    const effectiveType: ExportScope =
      exportFormat === 'csv' && exportType === 'all' ? 'loans' : exportType;
    const params = new URLSearchParams({
      type: effectiveType,
      format: exportFormat,
    });
    if (hasActiveFilter && applyDateFilter && filterRange) {
      params.set('period', filterRange.period);
      if (filterRange.startDate) params.set('startDate', filterRange.startDate);
      if (filterRange.endDate) params.set('endDate', filterRange.endDate);
    }
    window.open(`/api/excel/export?${params.toString()}`, '_blank');
    showToast(
      `Laporan ${exportFormat.toUpperCase()} (${effectiveType}) berhasil di-generate dan sedang diunduh.`,
      'success'
    );
    onClose();
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Ekspor Laporan Resmi (.XLSX / .CSV)"
      maxWidthClass="max-w-md"
    >
      <div className="p-5 space-y-3 text-xs">
        {hasActiveFilter && filterRange && (
          <div className="p-3 bg-blue-50 border border-blue-200 rounded space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-[#1E40AF]">
              <Calendar className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Filter Periode Aktif: {filterRange.label || filterRange.period}</span>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={applyDateFilter}
                onChange={(e) => setApplyDateFilter(e.target.checked)}
                className="rounded border-slate-300 text-[#1E40AF]"
              />
              <span>Ekspor hanya data sesuai rentang tanggal filter aktif</span>
            </label>
          </div>
        )}

        <div>
          <label className="block font-semibold text-slate-700 mb-1.5">
            Cakupan Data Laporan
          </label>
          <ResponsiveSelect
            ariaLabel="Cakupan Data Laporan"
            value={exportType}
            onChange={(val) => {
              const next = val as ExportScope;
              setExportType(next);
              if (next === 'all') setExportFormat('xlsx');
            }}
            options={visibleOptions.map((o) => ({ value: o.value, label: o.label }))}
          />
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1.5">
            Format Berkas
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setExportFormat('xlsx')}
              className={`min-h-[38px] px-3 py-1.5 rounded border text-xs font-semibold cursor-pointer transition-colors ${
                exportFormat === 'xlsx'
                  ? 'border-[#1E40AF] bg-[#EFF6FF] text-[#1E40AF]'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => {
                setExportFormat('csv');
                if (exportType === 'all') {
                  setExportType('loans');
                }
              }}
              className={`min-h-[38px] px-3 py-1.5 rounded border text-xs font-semibold cursor-pointer transition-colors ${
                exportFormat === 'csv'
                  ? 'border-[#1E40AF] bg-[#EFF6FF] text-[#1E40AF]'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              CSV (.csv)
            </button>
          </div>
          {exportFormat === 'csv' && (
            <p className="text-[11px] text-slate-500 mt-1">
              Format CSV mendukung 1 tabel per file (pilih cakupan di atas sesuai tabel yang dibutuhkan).
            </p>
          )}
        </div>

        <div className="p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600 leading-relaxed space-y-1.5">
          <p>{selectedDesc}</p>
          {matchingTemplateType && (
            <button
              type="button"
              onClick={() => window.open(`/api/excel/template?type=${matchingTemplateType}`, '_blank')}
              className="inline-flex items-center font-semibold text-[#1E40AF] hover:underline cursor-pointer"
            >
              Unduh Template Impor (.xlsx) untuk bagian ini
            </button>
          )}
        </div>
      </div>

      <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-200 rounded transition-colors cursor-pointer"
        >
          Batal
        </button>
        <button
          type="button"
          onClick={handleDownload}
          className="px-4 py-1.5 text-xs font-bold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors cursor-pointer"
        >
          Unduh {exportFormat.toUpperCase()}
        </button>
      </div>
    </ModalDialog>
  );
}
