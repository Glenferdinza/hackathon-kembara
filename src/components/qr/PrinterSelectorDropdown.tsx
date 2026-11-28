'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, Printer, RefreshCw } from 'lucide-react';
import type { DiscoveredPrinter } from '@/lib/printer-discovery';

interface PrinterSelectorDropdownProps {
  printers: DiscoveredPrinter[];
  selectedPrinterName: string;
  onSelectPrinter: (printer: DiscoveredPrinter) => void;
  onManualPrinterNameChange: (name: string) => void;
  onRescanPrinters: () => void;
  scanning: boolean;
  bridgeStatusLabel: string;
  bridgeConnected: boolean;
  isMobileBrowser: boolean;
}

export function PrinterSelectorDropdown({
  printers,
  selectedPrinterName,
  onSelectPrinter,
  onManualPrinterNameChange,
  onRescanPrinters,
  scanning,
  bridgeStatusLabel,
  bridgeConnected,
  isMobileBrowser,
}: PrinterSelectorDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [open]);

  const activePrinter =
    printers.find((p) => p.name.toLowerCase() === selectedPrinterName.trim().toLowerCase()) ||
    null;

  const isSelectedReady =
    bridgeConnected &&
    Boolean(activePrinter) &&
    activePrinter?.status === 'READY';

  const isSelectedOffline = activePrinter?.status === 'OFFLINE';

  return (
    <div ref={containerRef} className="relative w-full min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-[11px] font-semibold text-slate-700">
          Pilih Printer Tujuan ({printers.length > 0 ? `${printers.length} terdeteksi` : 'Mode Dialog / Manual'})
        </label>
        <span
          className={`text-[11px] font-semibold ${
            isSelectedReady
              ? 'text-emerald-800'
              : isSelectedOffline
              ? 'text-[#991B1B]'
              : 'text-slate-600'
          }`}
        >
          {bridgeStatusLabel}
        </span>
      </div>

      <div className="flex items-stretch gap-1.5">
        <div className="relative flex-1 min-w-0">
          <button
            type="button"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-label="Pilih Printer yang Tersedia"
            onClick={() => setOpen((prev) => !prev)}
            className={`w-full min-w-0 min-h-[44px] sm:min-h-0 px-3 py-2 bg-white border rounded text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
              open ? 'border-[#1E40AF]' : 'border-slate-300 hover:border-slate-400'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="relative shrink-0">
                <Printer
                  className={`w-5 h-5 ${
                    isSelectedReady
                      ? 'text-slate-800'
                      : isSelectedOffline
                      ? 'text-slate-400'
                      : 'text-slate-600'
                  }`}
                  aria-hidden="true"
                />
                {isSelectedReady && (
                  <CheckCircle2
                    className="w-3.5 h-3.5 text-emerald-600 fill-white absolute -bottom-1 -right-1"
                    aria-label="Printer terhubung dan siap"
                  />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {activePrinter?.displayName || selectedPrinterName || 'Pilih printer atau gunakan dialog sistem...'}
                </div>
                <div
                  className={`text-[11px] leading-tight truncate ${
                    isSelectedReady
                      ? 'text-emerald-800 font-medium'
                      : isSelectedOffline
                      ? 'text-[#991B1B] font-medium'
                      : 'text-slate-600'
                  }`}
                >
                  {activePrinter
                    ? `${activePrinter.statusLabel}${activePrinter.isDefault ? ' · Default Windows' : ''}`
                    : bridgeConnected
                    ? 'Klik untuk memilih printer terdeteksi'
                    : isMobileBrowser
                    ? 'Perangkat seluler — gunakan Unduh PNG atau Dialog Sistem'
                    : 'Klik Pindai Ulang atau gunakan Dialog Print Windows'}
                </div>
              </div>
            </div>

            <ChevronDown
              className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-150 ${
                open ? 'rotate-180 text-[#1E40AF]' : ''
              }`}
              aria-hidden="true"
            />
          </button>

          {open && (
            <div
              id={listboxId}
              role="listbox"
              aria-label="Daftar Printer Tersedia"
              className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-300 rounded shadow-lg z-50 overflow-hidden"
            >
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                {printers.length === 0 ? (
                  <div className="p-3 space-y-2 text-xs text-slate-600">
                    <p>
                      {isMobileBrowser
                        ? 'Deteksi USB printer lokal hanya berjalan di PC Windows / Desktop (.exe).'
                        : 'Belum ada daftar printer otomatis. Pastikan QZ Tray menyala atau jalankan Desktop (.exe), atau isi nama printer secara manual.'}
                    </p>
                    {!isMobileBrowser && (
                      <input
                        type="text"
                        value={selectedPrinterName}
                        onChange={(e) => onManualPrinterNameChange(e.target.value)}
                        placeholder="Ketik nama printer (misal XP-D4601B)"
                        className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                      />
                    )}
                  </div>
                ) : (
                  printers.map((p) => {
                    const isCurrent =
                      p.name.toLowerCase() === selectedPrinterName.trim().toLowerCase();
                    const pReady = p.status === 'READY';
                    const pOffline = p.status === 'OFFLINE';

                    return (
                      <button
                        key={`${p.source}-${p.name}`}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        onClick={() => {
                          onSelectPrinter(p);
                          setOpen(false);
                        }}
                        className={`w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-slate-100 text-slate-900'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="relative shrink-0">
                            <Printer
                              className={`w-4 h-4 ${
                                pReady ? 'text-slate-800' : 'text-slate-400'
                              }`}
                              aria-hidden="true"
                            />
                            {isCurrent && pReady && (
                              <CheckCircle2
                                className="w-3 h-3 text-emerald-600 fill-white absolute -bottom-1 -right-1"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold truncate">
                              {p.displayName}
                            </div>
                            <div
                              className={`text-[11px] leading-tight truncate ${
                                pReady
                                  ? 'text-emerald-800 font-medium'
                                  : pOffline
                                  ? 'text-[#991B1B]'
                                  : 'text-slate-600'
                              }`}
                            >
                              {p.statusLabel}
                              {p.isDefault ? ' · Default' : ''}
                              {p.driver ? ` · ${p.driver}` : ''}
                            </div>
                          </div>
                        </div>

                        {isCurrent && (
                          <Check
                            className={`w-4 h-4 shrink-0 ${
                              pReady ? 'text-emerald-700' : 'text-[#1E40AF]'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {!isMobileBrowser && (
          <button
            type="button"
            disabled={scanning}
            onClick={() => onRescanPrinters()}
            title="Pindai ulang daftar printer terhubung"
            aria-label="Pindai ulang daftar printer"
            className="min-h-[44px] sm:min-h-0 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{scanning ? 'Memindai...' : 'Pindai Ulang'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
