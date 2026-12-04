'use client';

import React, { useState, useRef } from 'react';
import { useToast } from '../ui/Toast';
import { ModalDialog } from '../ui/ModalDialog';
import { ResponsiveSelect } from '../ui/ResponsiveSelect';

export type ImportEntityType = 'tool' | 'inventory' | 'employee' | 'location';

export interface ImportedEmployeePreview {
  id: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  name: string;
  role?: string | null;
  department: string;
  shift?: string | null;
  phone?: string | null;
  email?: string | null;
  status: string;
  cardVersion: number;
}

export interface ImportSuccessResult {
  type: ImportEntityType;
  importedCount: number;
  temporaryPassword?: string;
  createdEmployees?: ImportedEmployeePreview[];
}

interface PreviewRow {
  rowNumber: number;
  action?: 'CREATE' | 'UPDATE';
  code?: string;
  nik?: string;
  userBarcode?: string;
  name?: string;
  department?: string;
  totalStock?: number;
  maxLifeMinutes?: number;
  unit?: string;
  isValid: boolean;
  errors: string[];
}

interface ImportPreviewResponse {
  type: ImportEntityType;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  createCount?: number;
  updateCount?: number;
  rows: PreviewRow[];
}

interface ImportExcelModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultType?: ImportEntityType;
  allowedTypes?: ImportEntityType[];
  onSuccess?: () => void;
  onImportSuccess?: (result: ImportSuccessResult) => void;
}

export function ImportExcelModal({
  isOpen,
  onClose,
  defaultType = 'tool',
  allowedTypes,
  onSuccess,
  onImportSuccess,
}: ImportExcelModalProps) {
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const availableTypes: ImportEntityType[] =
    allowedTypes && allowedTypes.length > 0
      ? allowedTypes
      : ['tool', 'inventory', 'employee', 'location'];
  const [importType, setImportType] = useState<ImportEntityType>(defaultType);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [previewData, setPreviewData] = useState<ImportPreviewResponse | null>(null);

  if (!isOpen) return null;

  const handleDownloadTemplate = () => {
    window.open(`/api/excel/template?type=${importType}`, '_blank');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setSelectedFile(file);
    setIsLoading(true);
    setPreviewData(null);

    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', importType);
    formData.append('mode', 'preview');

    try {
      const res = await fetch('/api/excel/import', {
        method: 'POST',
        body: formData,
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses file Excel', 'error');
      } else {
        setPreviewData(json);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan saat memvalidasi Excel.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCommitImport = async () => {
    if (!selectedFile || isCommitting) return;

    setIsCommitting(true);
    const formData = new FormData();
    formData.append('file', selectedFile);
    formData.append('type', importType);
    formData.append('mode', 'commit');

    try {
      const res = await fetch('/api/excel/import', {
        method: 'POST',
        body: formData,
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal mengimpor data ke database.', 'error');
      } else {
        const createdCount = json.summary?.createdCount ?? json.importedCount ?? 0;
        const updatedCount = json.summary?.updatedCount ?? 0;
        showToast(
          importType === 'employee'
            ? `Impor ${createdCount} karyawan berhasil. Barcode user otomatis dibuat.`
            : `Impor berhasil. Ditambahkan ${createdCount}, Diperbarui ${updatedCount}`,
          'success'
        );
        if (onSuccess) onSuccess();
        if (onImportSuccess) {
          onImportSuccess({
            type: importType,
            importedCount: createdCount,
            temporaryPassword: json.temporaryPassword,
            createdEmployees: Array.isArray(json.createdEmployees)
              ? (json.createdEmployees as ImportedEmployeePreview[])
              : undefined,
          });
        }
        onClose();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi saat menyimpan data impor.', 'error');
    } finally {
      setIsCommitting(false);
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Impor &amp; Update Massal Data via Excel / CSV"
      maxWidthClass="max-w-2xl"
      preventClose={isCommitting}
    >
      {/* Body */}
      <div className="p-5 overflow-y-auto space-y-4 flex-1">
        {/* Step 1 Select Type */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded">
          <div className="flex-1 min-w-0">
            <label className="block text-xs font-bold text-slate-800 mb-1.5">
              Target Master Data
            </label>
            <ResponsiveSelect
              ariaLabel="Target Master Data"
              value={importType}
              onChange={(val) => {
                setImportType(val as ImportEntityType);
                setPreviewData(null);
                setSelectedFile(null);
              }}
              options={[
                { value: 'tool', label: 'Master Data Tool' },
                { value: 'inventory', label: 'Master Data Inventaris' },
                { value: 'employee', label: 'Data Karyawan & Barcode User' },
                { value: 'location', label: 'Manajemen Lokasi & Slot Rak' },
              ].filter((opt) => availableTypes.includes(opt.value as ImportEntityType))}
            />
          </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="px-3 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-[#1E40AF] rounded hover:bg-blue-50 transition-colors cursor-pointer"
              >
                Template XLSX
              </button>
              <button
                type="button"
                onClick={() => window.open(`/api/excel/template?type=${importType}&format=csv`, '_blank')}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Template CSV
              </button>
            </div>
          </div>

          {/* Step 2: Upload Zone */}
          <div
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-300 hover:border-[#1E40AF] rounded-md p-6 text-center cursor-pointer transition-colors bg-white hover:bg-slate-50"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx, .xls, .csv"
              className="hidden"
              onChange={handleFileChange}
            />
            <p className="text-xs font-semibold text-slate-800">
              {selectedFile ? selectedFile.name : 'Pilih atau Tarik File Excel (.xlsx/.xls) atau CSV (.csv) ke sini'}
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              {importType === 'employee'
                ? 'Maksimal 5MB. Khusus Data Karyawan, impor hanya menambah karyawan baru dan akun Operator (NIK/kode yang sudah ada dilewati tanpa ditimpa).'
                : 'Maksimal 5MB. Kode baru akan ditambahkan; kode atau slot yang sudah terdaftar otomatis diperbarui tanpa mengganggu stok transaksi aktif.'}
            </p>
          </div>

          {/* Loading state */}
          {isLoading && (
            <div className="py-6 text-center text-xs text-slate-500 font-medium">
              Memvalidasi data dan memeriksa integritas stok...
            </div>
          )}

          {/* Step 3: Preview Table */}
          {previewData && (
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800">Hasil Pemeriksaan Preview</span>
                <div className="flex items-center gap-3 tabular-nums">
                  <span className="text-[#1E40AF] font-medium">
                    {previewData.validCount} Baris Valid
                    {typeof previewData.createCount === 'number' && typeof previewData.updateCount === 'number'
                      ? ` (${previewData.createCount} baru, ${previewData.updateCount} update)`
                      : ''}
                  </span>
                  {previewData.invalidCount > 0 && (
                    <span className="text-slate-900 font-bold">
                      {previewData.invalidCount} Baris Bermasalah
                    </span>
                  )}
                </div>
              </div>

              <div className="border border-slate-200 rounded max-h-56 overflow-y-auto text-xs">
                <table className="w-full text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading sticky top-0">
                    <tr>
                      <th className="py-2 px-2.5">Baris</th>
                      <th className="py-2 px-2.5">
                        {previewData.type === 'employee'
                          ? 'NIK & Barcode'
                          : previewData.type === 'location'
                          ? 'Ruang / Induk'
                          : 'Kode'}
                      </th>
                      <th className="py-2 px-2.5">
                        {previewData.type === 'location' ? 'Rak / Laci' : 'Nama'}
                      </th>
                      <th className="py-2 px-2.5">
                        {previewData.type === 'employee'
                          ? 'Departemen'
                          : previewData.type === 'location'
                          ? 'Zona Lokasi'
                          : 'Stok'}
                      </th>
                      <th className="py-2 px-2.5">Status Validasi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {previewData.rows.map((row) => (
                      <tr
                        key={row.rowNumber}
                        className={row.isValid ? 'hover:bg-slate-50' : 'bg-slate-100/80'}
                      >
                        <td className="py-2 px-2.5 text-slate-500 tabular-nums">#{row.rowNumber}</td>
                        <td className="py-2 px-2.5 font-bold text-slate-800 tabular-nums">
                          {previewData.type === 'employee' ? (
                            <div>
                              <div>{row.nik || '-'}</div>
                              {row.userBarcode && (
                                <div className="text-[11px] font-mono text-[#1E40AF]">
                                  {row.userBarcode}
                                </div>
                              )}
                            </div>
                          ) : (
                            row.code || '-'
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-slate-800">{row.name || '-'}</td>
                        <td className="py-2 px-2.5 tabular-nums">
                          {previewData.type === 'employee' || previewData.type === 'location'
                            ? row.department || '-'
                            : `${row.totalStock ?? 0} ${row.unit ?? ''}`}
                        </td>
                        <td className="py-2 px-2.5">
                          {row.isValid ? (
                            <span className="text-[11px] font-semibold text-[#1E40AF]">
                              {row.action === 'UPDATE' ? 'Siap Update Massal' : 'Siap Impor Baru'}
                            </span>
                          ) : (
                            <span className="text-[11px] font-bold text-[#991B1B]">
                              {row.errors.join(', ')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isCommitting}
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-200 disabled:opacity-50 rounded transition-colors cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleCommitImport}
            disabled={!previewData || previewData.validCount === 0 || isCommitting}
            className="px-4 py-1.5 text-xs font-bold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] disabled:bg-slate-300 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
          >
            {isCommitting ? 'Menyimpan...' : 'Konfirmasi & Simpan ke Database'}
          </button>
        </div>
    </ModalDialog>
  );
}
