'use client';

import React, { useState } from 'react';
import { useToast } from '../ui/Toast';
import { ModalDialog } from '../ui/ModalDialog';
import { ResponsiveSelect } from '../ui/ResponsiveSelect';

interface ExportExcelModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ExportScope = 'all' | 'tools' | 'inventories' | 'loans' | 'overdue' | 'usage' | 'lifespan';
type ExportFormat = 'xlsx' | 'csv';

export function ExportExcelModal({ isOpen, onClose }: ExportExcelModalProps) {
  const { showToast } = useToast();
  const [exportType, setExportType] = useState<ExportScope>('all');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('xlsx');

  const handleDownload = () => {
    const effectiveFormat: ExportFormat = exportType === 'all' ? 'xlsx' : exportFormat;
    window.open(`/api/excel/export?type=${exportType}&format=${effectiveFormat}`, '_blank');
    showToast(
      `Laporan ${effectiveFormat.toUpperCase()} berhasil di-generate dan sedang diunduh.`,
      'success'
    );
    onClose();
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Ekspor Laporan Resmi Excel (.XLSX)"
      maxWidthClass="max-w-md"
    >
      <div className="p-5 space-y-3 text-xs">
        <div>
          <label className="block font-semibold text-slate-700 mb-1.5">
            Cakupan Data Laporan Excel
          </label>
          <ResponsiveSelect
            ariaLabel="Cakupan Data Laporan Excel"
            value={exportType}
            onChange={(val) => {
              const next = val as ExportScope;
              setExportType(next);
              if (next === 'all') setExportFormat('xlsx');
            }}
            options={[
              { value: 'all', label: 'Laporan Komprehensif (Multi-Sheet XLSX)' },
              { value: 'tools', label: 'Master Data Tool (Siap Bulk Update)' },
              { value: 'inventories', label: 'Master Data Inventaris' },
              { value: 'loans', label: 'Laporan Peminjaman & Keterlambatan' },
              { value: 'overdue', label: 'Daftar Keterlambatan Aktif Saja' },
              { value: 'usage', label: 'Pemakaian Live Time & Log Menit Tool' },
              { value: 'lifespan', label: 'Rekap Umur Pakai & Servis Perkakas' },
            ]}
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
              disabled={exportType === 'all'}
              onClick={() => setExportFormat('csv')}
              className={`min-h-[38px] px-3 py-1.5 rounded border text-xs font-semibold cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                exportFormat === 'csv'
                  ? 'border-[#1E40AF] bg-[#EFF6FF] text-[#1E40AF]'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              CSV (.csv)
            </button>
          </div>
        </div>

        <div className="p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600 leading-relaxed">
          {exportType === 'all' &&
            'Mencakup Sheet Master Tool, Master Inventaris, Riwayat Transaksi, dan Pemakaian Live Time dalam satu file terpadu.'}
          {exportType === 'tools' &&
            'Daftar seluruh perkakas mesin, spesifikasi, lokasi rak, stok total, tersedia, dan dipinjam.'}
          {exportType === 'inventories' &&
            'Daftar inventaris pabrik, serial number, merek, model, dan status pemakaian.'}
          {exportType === 'loans' &&
            'Histori peminjaman karyawan, batas waktu tenggat, status transaksi, dan audit admin.'}
          {exportType === 'overdue' &&
            'Daftar peminjaman aktif yang sudah melewati batas waktu pengembalian.'}
          {exportType === 'usage' &&
            'Log pengurangan menit pemakaian aktual operator dari loket pengembalian dan oper shift.'}
          {exportType === 'lifespan' &&
            'Ringkasan kondisi keausan serta log waktu pakai unit perkakas untuk evaluasi regrind.'}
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
          Unduh File ({exportType === 'all' ? 'XLSX' : exportFormat.toUpperCase()})
        </button>
      </div>
    </ModalDialog>
  );
}
