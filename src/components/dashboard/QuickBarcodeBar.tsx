'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useToast } from '@/components/ui/Toast';

interface ScannedEmployeeData {
  name: string;
  nik: string;
  employeeCode?: string | null;
  department: string;
  shift?: string | null;
  loans?: Array<unknown>;
}

interface ScannedCatalogData {
  code: string;
  name: string;
  location: string;
  availableStock: number;
  totalStock: number;
  unit: string;
  category?: { name?: string } | string | null;
}

interface ScannedUnitData {
  id: string;
  unitCode: string;
  supplierCode?: string | null;
  status: string;
  remainingLifeMinutes: number;
  maxLifeMinutes: number;
  tool: {
    id: string;
    code: string;
    name: string;
    location: string;
    unit: string;
  };
  loanItems?: Array<{
    currentHolder?: { name: string; nik: string } | null;
    loanTransaction?: { transactionNumber: string; employee?: { name: string; nik: string } | null } | null;
  }>;
}

type ScannedEntity =
  | { type: 'EMPLOYEE'; data: ScannedEmployeeData; rawCode: string }
  | { type: 'UNIT'; data: ScannedUnitData; rawCode: string }
  | { type: 'TOOL' | 'INVENTORY'; data: ScannedCatalogData; rawCode: string }
  | { type: 'NOT_FOUND'; data: null; rawCode: string };

export function QuickBarcodeBar() {
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [result, setResult] = useState<ScannedEntity | null>(null);

  const handleScan = async (codeToScan?: string) => {
    const code = (codeToScan || query).trim().toUpperCase();
    if (!code) return;

    setIsScanning(true);
    setQuery(code);

    try {
      const encoded = encodeURIComponent(code);
      const [empRes, unitRes, toolRes, invRes] = await Promise.all([
        fetch(`/api/employees?nik=${encoded}`).catch(() => null),
        fetch(`/api/tool-units?code=${encoded}`).catch(() => null),
        fetch(`/api/tools?search=${encoded}`).catch(() => null),
        fetch(`/api/inventories?search=${encoded}`).catch(() => null),
      ]);

      // 1. Prioritas NIK / ID Karyawan
      if (empRes?.ok) {
        const empJson = await empRes.json();
        if (empJson.data) {
          setResult({ type: 'EMPLOYEE', data: empJson.data, rawCode: code });
          showToast(`Peminjam terdeteksi: ${empJson.data.name} (${empJson.data.nik})`, 'success');
          return;
        }
      }

      // 2. Unit Fisik Barcode 1D / QR
      if (unitRes?.ok) {
        const unitJson = await unitRes.json();
        if (unitJson.data) {
          setResult({ type: 'UNIT', data: unitJson.data, rawCode: code });
          showToast(
            `Unit ${unitJson.data.unitCode} (${unitJson.data.tool?.name}) terdeteksi.`,
            'info'
          );
          return;
        }
      }

      // 3. Master Tool (pencocokan kode persis)
      if (toolRes?.ok) {
        const toolJson = await toolRes.json();
        const match = (toolJson.data || []).find((t: ScannedCatalogData) => t.code.toUpperCase() === code);
        if (match) {
          setResult({ type: 'TOOL', data: match, rawCode: code });
          showToast(`Perkakas terdeteksi: ${match.name} (${match.code})`, 'info');
          return;
        }
      }

      // 4. Master Inventaris (pencocokan kode persis)
      if (invRes?.ok) {
        const invJson = await invRes.json();
        const match = (invJson.data || []).find((i: ScannedCatalogData) => i.code.toUpperCase() === code);
        if (match) {
          setResult({ type: 'INVENTORY', data: match, rawCode: code });
          showToast(`Inventaris terdeteksi: ${match.name} (${match.code})`, 'info');
          return;
        }
      }

      setResult({ type: 'NOT_FOUND', data: null, rawCode: code });
      showToast(`Barcode / ID "${code}" tidak terdaftar di sistem.`, 'error');
    } catch {
      setResult({ type: 'NOT_FOUND', data: null, rawCode: code });
      showToast('Gagal menghubungi server.', 'error');
    } finally {
      setIsScanning(false);
    }
  };

  const handleClear = () => {
    setResult(null);
    setQuery('');
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
      {/* Top Header Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-heading font-semibold text-slate-900 tracking-tight">
            Pencarian Cepat Barcode / Manual
          </span>
        </div>
        <span className="text-[11px] text-slate-500">
          Ketik NIK karyawan atau kode barang untuk verifikasi status dan peminjaman langsung
        </span>
      </div>

      {/* Input Field Row */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleScan();
              }
            }}
            placeholder="Ketik 7 digit NIK / kode karyawan (EMP-0101), barcode unit (TOL-001-U01), atau kode barang..."
            className="w-full min-h-[42px] sm:min-h-0 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 sm:py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF] focus:bg-white transition-colors tabular-nums font-medium"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => handleScan()}
            disabled={isScanning || !query.trim()}
            className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
          >
            {isScanning ? 'Mencari...' : 'Cari Data'}
          </button>

          {result && (
            <button
              onClick={handleClear}
              className="min-h-[42px] sm:min-h-0 px-3 sm:px-2.5 py-2 sm:py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Scanned Result Banner */}
      {result && (
        <div className="mt-2 p-3 bg-slate-50 border border-slate-200 rounded text-xs animate-in fade-in duration-150">
          {result.type === 'UNIT' && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-mono font-bold text-[#1E40AF] tabular-nums">
                    {result.data.unitCode}
                  </span>
                  <span className="font-heading font-bold text-slate-900">
                    {result.data.tool?.name}
                  </span>
                  <span
                    className={`text-[11px] font-semibold ${
                      result.data.status === 'TERSEDIA'
                        ? 'text-[#1E40AF]'
                        : result.data.status === 'RUSAK' || result.data.status === 'HILANG'
                        ? 'text-[#991B1B]'
                        : 'text-slate-700'
                    }`}
                  >
                    {result.data.status}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                  Lokasi <span className="font-semibold text-slate-800">{result.data.tool?.location}</span> |{' '}
                  Sisa Umur{' '}
                  <span className="font-semibold text-slate-900">
                    {result.data.remainingLifeMinutes.toLocaleString('id-ID')} /{' '}
                    {result.data.maxLifeMinutes.toLocaleString('id-ID')} menit
                  </span>
                  {result.data.loanItems?.[0] && (
                    <span>
                      {' '}
                      | Pemegang{' '}
                      <strong className="text-slate-900">
                        {result.data.loanItems[0].currentHolder?.name ||
                          result.data.loanItems[0].loanTransaction?.employee?.name ||
                          '-'}
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {result.data.status === 'TERSEDIA' && (
                  <Link
                    href={`/loans?item=${encodeURIComponent(result.data.tool?.code || '')}&unitId=${encodeURIComponent(result.data.id)}`}
                    className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors"
                  >
                    + Pinjam Unit Ini
                  </Link>
                )}
                <Link
                  href={`/scan-tool?code=${encodeURIComponent(result.data.unitCode)}`}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded transition-colors"
                >
                  Detail Umur Unit
                </Link>
              </div>
            </div>
          )}
          {result.type === 'EMPLOYEE' && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded bg-slate-200 text-slate-700 font-bold flex items-center justify-center shrink-0 text-xs">
                  {result.data.name.charAt(0)}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-heading font-bold text-slate-900">{result.data.name}</span>
                    <span className="text-[11px] font-bold text-slate-700 tabular-nums">
                      ({result.data.nik}
                      {result.data.employeeCode ? ` · ${result.data.employeeCode}` : ''})
                    </span>
                    <span className="text-[10px] font-medium text-slate-600">
                      {result.data.department} | {result.data.shift || 'Shift 1'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {result.data.loans && result.data.loans.length > 0 ? (
                      <span className="text-slate-800 font-semibold">
                        Sedang meminjam {result.data.loans.length} transaksi belum selesai
                      </span>
                    ) : (
                      <span className="text-slate-600 font-medium">
                        Tidak ada tanggungan pinjaman tertunda
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Link
                  href={`/loans?emp=${result.data.nik}`}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors"
                >
                  + Proses Peminjaman
                </Link>
                <Link
                  href={`/returns?emp=${result.data.nik}`}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded transition-colors"
                >
                  Verifikasi Pengembalian
                </Link>
              </div>
            </div>
          )}

          {(result.type === 'TOOL' || result.type === 'INVENTORY') && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-bold text-slate-900 tabular-nums text-[11px]">
                    {result.data.code}
                  </span>
                  <span className="font-heading font-bold text-slate-900">{result.data.name}</span>
                  <span className="text-[10px] text-slate-500">
                    ({typeof result.data.category === 'string' ? result.data.category : result.data.category?.name || '-'})
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5">
                  Lokasi <span className="font-semibold text-slate-800">{result.data.location}</span> |{' '}
                  Stok Siap <span className="font-bold text-[#1E40AF] tabular-nums">{result.data.availableStock} {result.data.unit}</span> (Total Fisik {result.data.totalStock} {result.data.unit})
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Link
                  href={`/loans?item=${result.data.code}`}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors"
                >
                  + Masukkan ke Keranjang
                </Link>
              </div>
            </div>
          )}

          {result.type === 'NOT_FOUND' && (
            <div className="text-slate-600 py-0.5">
              <span className="font-semibold text-slate-900">Kata kunci &quot;{result.rawCode}&quot; tidak ditemukan.</span> Pastikan ID Karyawan atau Kode Alat telah terdaftar di Data Master.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

