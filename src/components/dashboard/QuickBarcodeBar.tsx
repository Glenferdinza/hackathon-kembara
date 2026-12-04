'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useToast } from '@/components/ui/Toast';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { useRfidMqtt } from '@/hooks/useRfidMqtt';
import { normalizeRfidUid, type RfidDeviceMessage } from '@/lib/rfid';
import { isUserBarcode, resolveEmployeeBarcode } from '@/lib/user-barcode';

interface ScannedEmployeeData {
  id?: string;
  name: string;
  nik: string;
  employeeCode?: string | null;
  userBarcode?: string | null;
  cardVersion?: number;
  department: string;
  shift?: string | null;
  status?: string;
  imageUpdatedAt?: string | null;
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
  const rfidSendRef = useRef<((msg: RfidDeviceMessage) => Promise<boolean>) | null>(null);

  const handleScan = useCallback(async (codeToScan?: string, fromRfidUid?: string) => {
    const code = (codeToScan ?? query).trim().toUpperCase();
    if (!code) return;

    setIsScanning(true);
    setQuery(code);

    try {
      const encoded = encodeURIComponent(code);
      if (fromRfidUid) {
        const empRes = await fetch(`/api/employees?rfid=${encoded}`).catch(() => null);
        if (empRes?.ok) {
          const empJson = await empRes.json();
          if (empJson.data) {
            const emp = empJson.data as ScannedEmployeeData;
            setResult({ type: 'EMPLOYEE', data: emp, rawCode: fromRfidUid });
            showToast(`Operator RFID terdeteksi: ${emp.name} (NIK ${emp.nik})`, 'success');
            if (rfidSendRef.current) {
              void rfidSendRef.current({ uid: fromRfidUid, ok: true, tool: emp.nik, msg: 'Operator OK' });
            }
            return;
          }
        }
        setResult({ type: 'NOT_FOUND', data: null, rawCode: fromRfidUid });
        showToast(`Kartu RFID ${fromRfidUid} belum terdaftar pada NIK operator.`, 'error');
        if (rfidSendRef.current) {
          void rfidSendRef.current({ uid: fromRfidUid, ok: false, tool: 'UNKNOWN', msg: 'Blm Terdaftar' });
        }
        return;
      }

      if (isUserBarcode(code)) {
        const empRes = await fetch(`/api/employees?barcode=${encoded}`).catch(() => null);
        if (empRes?.ok) {
          const empJson = await empRes.json();
          if (empJson.data) {
            setResult({ type: 'EMPLOYEE', data: empJson.data, rawCode: code });
            showToast(`Operator terdeteksi: ${empJson.data.name} (${resolveEmployeeBarcode(empJson.data)})`, 'success');
            return;
          }
        } else if (empRes) {
          const errJson = await empRes.json().catch(() => ({}));
          setResult({ type: 'NOT_FOUND', data: null, rawCode: code });
          showToast(errJson.error || `Barcode user "${code}" tidak terdaftar di sistem.`, 'error');
          return;
        }
      }

      const [empRes, unitRes, toolRes, invRes] = await Promise.all([
        fetch(`/api/employees?nik=${encoded}`).catch(() => null),
        fetch(`/api/tool-units?code=${encoded}`).catch(() => null),
        fetch(`/api/tools?search=${encoded}`).catch(() => null),
        fetch(`/api/inventories?search=${encoded}`).catch(() => null),
      ]);

      // 1. Prioritas NIK / ID Karyawan / UID RFID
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
  }, [query, showToast]);

  const handleScanRef = useRef(handleScan);
  useEffect(() => {
    handleScanRef.current = handleScan;
  }, [handleScan]);

  // Auto-detect scanner barcode USB tanpa perlu klik input Cek Cepat terlebih dahulu
  useBarcodeScanner({
    enabled: true,
    onScan: (code) => {
      if (isUserBarcode(code)) return; // USR- ditangani otomatis oleh AppShell (UserScanQuickModal)
      void handleScanRef.current(code);
    },
  });

  // Auto-detect tap kartu RFID operator dari ESP32 MQTT langsung di Beranda
  const rfidMqtt = useRfidMqtt((ev) => {
    const uid = normalizeRfidUid(ev.uid);
    if (!uid) return;
    void handleScanRef.current(uid, uid);
  });

  useEffect(() => {
    rfidSendRef.current = rfidMqtt.send;
  }, [rfidMqtt.send]);

  const handleClear = () => {
    setResult(null);
    setQuery('');
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-2.5 sm:px-4 sm:py-3">
      {/* Input Field Row */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <span className="hidden lg:inline-block text-xs font-heading font-semibold text-slate-700 whitespace-nowrap shrink-0">
          Cek Cepat
        </span>

        <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-slate-50 border border-slate-200 focus-within:bg-white focus-within:border-[#1E40AF] rounded-md pl-3 pr-1.5 py-1 transition-colors">
          <svg
            className="w-4 h-4 text-slate-500 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2M7 12h10"
            />
          </svg>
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
            placeholder="Scan barcode tool, kartu user (USR-...), NIK, atau UID RFID operator..."
            className="flex-1 min-w-0 bg-transparent py-1.5 sm:py-1 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none tabular-nums font-medium"
          />
          {result && (
            <button
              type="button"
              onClick={handleClear}
              className="min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => handleScan()}
            disabled={isScanning || !query.trim()}
            className="min-h-[38px] sm:min-h-[30px] px-3.5 py-1 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors disabled:opacity-45 shrink-0 cursor-pointer"
          >
            {isScanning ? 'Mencari...' : 'Cari'}
          </button>
        </div>

        <Link
          href="/scan-tool"
          className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          Scan Kamera
        </Link>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
        <span>
          Auto-detect aktif: langsung tembak barcode tool (tanpa klik kotak) atau tap kartu RFID operator di ESP32.
        </span>
        <span className={rfidMqtt.status === 'connected' ? 'font-semibold text-[#1E40AF]' : 'text-slate-500'}>
          {rfidMqtt.status === 'connected' ? 'RFID ESP32 Terhubung' : 'RFID ESP32 Standby'}
        </span>
      </div>

      {/* Scanned Result Banner - Flat divider instead of nested box */}
      {result && (
        <div className="mt-3 pt-3 border-t border-slate-100 text-xs animate-in fade-in duration-150">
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
                    className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-full transition-colors"
                  >
                    + Pinjam Unit Ini
                  </Link>
                )}
                <Link
                  href={`/scan-tool?code=${encodeURIComponent(result.data.unitCode)}`}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full transition-colors"
                >
                  Detail Umur Unit
                </Link>
              </div>
            </div>
          )}
          {result.type === 'EMPLOYEE' && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <UserAvatar
                  src={
                    result.data.id && result.data.imageUpdatedAt
                      ? `/api/employees/${encodeURIComponent(result.data.id)}/image?v=${encodeURIComponent(result.data.imageUpdatedAt)}`
                      : null
                  }
                  name={result.data.name}
                  sizeClass="w-9 h-9"
                  textClass="text-xs"
                />
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-heading font-bold text-slate-900">{result.data.name}</span>
                    <span className="text-[11px] font-bold text-slate-700 tabular-nums">
                      ({result.data.nik}
                      {result.data.employeeCode ? ` · ${result.data.employeeCode}` : ''})
                    </span>
                    <span className="text-[11px] font-medium text-slate-600">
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
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent('ypti-open-user-profile', {
                        detail: { code: resolveEmployeeBarcode(result.data) },
                      })
                    );
                  }}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-full transition-colors cursor-pointer"
                >
                  Profil Lengkap
                </button>
                <Link
                  href={`/loans?emp=${encodeURIComponent(result.data.nik)}`}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-full transition-colors"
                >
                  Peminjaman
                </Link>
                <Link
                  href={`/returns?emp=${encodeURIComponent(result.data.nik)}${
                    result.data.loans && result.data.loans.length === 1 ? '&autoOpen=1' : ''
                  }`}
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-full transition-colors"
                >
                  Pengembalian ({result.data.loans?.length ?? 0})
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
                  <span className="text-[11px] text-slate-500">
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
                  className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-full transition-colors"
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

