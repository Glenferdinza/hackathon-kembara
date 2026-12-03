'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import type { QzTrayModule } from 'qz-tray';
import { Code128Svg } from '@/components/barcode/Code128Svg';
import { PrinterSelectorDropdown } from '@/components/qr/PrinterSelectorDropdown';
import {
  normalizeDiscoveredPrinters,
  normalizeQzStatusText,
  pickPreferredPrinter,
  type DiscoveredPrinter,
  type PrinterHealthStatus,
} from '@/lib/printer-discovery';
import { downloadStickersAsPng } from '@/lib/sticker-png';
import {
  buildTsplCommandsForUnits,
  computeTsplBarcodeGeometry,
  findOverflowingUnitCodes,
  getInkProfileParams,
  resolveDefaultInkProfile,
  THERMAL_LABEL_PRESETS,
  type ThermalInkProfile,
  type ThermalLabelSizeKey,
} from '@/lib/tspl-label';

export type BarcodeStickerLayout = 'RINGKAS' | 'STANDAR';
export type PrintTargetMode = 'A4_GRID' | 'THERMAL_DRIVER' | 'QZ_TRAY';
export type InkProfileChoice = 'AUTO' | ThermalInkProfile;

const LS_PRINT_MODE_KEY = 'ypti_print_target_mode';
const LS_LABEL_SIZE_KEY = 'ypti_print_label_size';
const LS_QZ_PRINTER_KEY = 'ypti_qz_printer_name';
const LS_INK_PROFILE_KEY = 'ypti_thermal_ink_profile';

export interface PrintableBarcodeItem {
  id: string;
  unitCode: string;
  title?: string | null;
  badgeText?: string | null;
  supplierCode?: string | null;
  notes?: string | null;
  maxLifeMinutes?: number;
  remainingLifeMinutes?: number;
}

export interface PrintableToolUnit extends PrintableBarcodeItem {
  maxLifeMinutes: number;
  remainingLifeMinutes: number;
}

interface BarcodeStickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  toolCode: string;
  toolName: string;
  toolSpecs?: string | null;
  units: PrintableBarcodeItem[];
  modalTitle?: string;
  defaultLayout?: BarcodeStickerLayout;
  extraHeaderActions?: React.ReactNode;
}

function readStoredPref(key: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStoredPref(key: string, value: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage quota errors
  }
}

function BarcodeStickerModalContent({
  onClose,
  toolCode,
  toolName,
  toolSpecs,
  units,
  modalTitle,
  defaultLayout = 'RINGKAS',
  extraHeaderActions,
}: Omit<BarcodeStickerModalProps, 'isOpen'>) {
  const [printMode, setPrintMode] = useState<PrintTargetMode>(() => {
    const stored = readStoredPref(LS_PRINT_MODE_KEY, 'A4_GRID');
    return stored === 'THERMAL_DRIVER' || stored === 'QZ_TRAY' ? stored : 'A4_GRID';
  });
  const [layoutMode, setLayoutMode] = useState<BarcodeStickerLayout>(defaultLayout);
  const [labelSize, setLabelSize] = useState<ThermalLabelSizeKey>(() => {
    const stored = readStoredPref(LS_LABEL_SIZE_KEY, '40x25') as ThermalLabelSizeKey;
    return stored in THERMAL_LABEL_PRESETS ? stored : '40x25';
  });
  const [inkProfileChoice, setInkProfileChoice] = useState<InkProfileChoice>(() => {
    const stored = readStoredPref(LS_INK_PROFILE_KEY, 'AUTO');
    return stored === 'NORMAL' || stored === 'THIN' || stored === 'EXTRA_THIN'
      ? stored
      : 'AUTO';
  });
  const [printerName, setPrinterName] = useState<string>(() =>
    readStoredPref(LS_QZ_PRINTER_KEY, 'XP-D4601B')
  );
  const [discoveredPrinters, setDiscoveredPrinters] = useState<DiscoveredPrinter[]>([]);
  const [liveStatusOverrides, setLiveStatusOverrides] = useState<
    Record<string, PrinterHealthStatus>
  >({});
  const liveStatusRef = useRef<Record<string, PrinterHealthStatus>>({});
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeStatusLabel, setBridgeStatusLabel] = useState('Memeriksa printer...');
  const [scanningPrinters, setScanningPrinters] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const [isMobileBrowser] = useState<boolean>(
    () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  );
  const [hasElectronBridge] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(window.yptiDesktop?.getPrinters)
  );
  const qzRef = useRef<QzTrayModule | null>(null);
  const mountedRef = useRef(true);

  const loadQzModule = useCallback(async (): Promise<QzTrayModule> => {
    if (qzRef.current) return qzRef.current;
    const mod = await import('qz-tray');
    const qz =
      (mod as unknown as { default?: QzTrayModule }).default || (mod as unknown as QzTrayModule);
    qzRef.current = qz;
    return qz;
  }, []);

  const discoverPrinters = useCallback(
    async (explicitUserTrigger: boolean) => {
      if (isMobileBrowser) {
        setBridgeConnected(false);
        setBridgeStatusLabel('Browser HP (Unduh PNG / Dialog Sistem)');
        return;
      }

      setScanningPrinters(true);
      if (explicitUserTrigger) {
        setFeedback({ text: 'Memindai daftar printer yang tersedia...', isError: false });
      }

      const collected: Array<{
        name: string;
        displayName?: string;
        isDefault?: boolean;
        status?: PrinterHealthStatus;
        driver?: string;
        connection?: string;
        source: 'ELECTRON' | 'QZ_TRAY';
      }> = [];

      let anyBridgeActive = false;

      // 1. Jalur Native Windows Desktop (.exe Electron)
      if (typeof window !== 'undefined' && window.yptiDesktop?.getPrinters) {
        try {
          const winPrinters = await window.yptiDesktop.getPrinters();
          if (Array.isArray(winPrinters) && winPrinters.length > 0) {
            anyBridgeActive = true;
            for (const wp of winPrinters) {
              collected.push({
                name: wp.name,
                displayName: wp.displayName,
                isDefault: wp.isDefault,
                status: wp.status,
                source: 'ELECTRON',
              });
            }
          }
        } catch {
          // continue to QZ Tray fallback
        }
      }

      // 2. Jalur WebSocket Lokal QZ Tray (untuk Raw TSPL & Browser PC)
      try {
        const qz = await loadQzModule();
        if (!qz.websocket.isActive()) {
          await qz.websocket.connect({
            retries: explicitUserTrigger ? 1 : 0,
            delay: explicitUserTrigger ? 1 : 0,
          });
        }

        if (qz.websocket.isActive()) {
          anyBridgeActive = true;
          qz.websocket.setClosedCallbacks?.(() => {
            if (!mountedRef.current) return;
            setBridgeConnected(Boolean(window.yptiDesktop?.getPrinters));
            setBridgeStatusLabel('Koneksi QZ Tray terputus');
          });

          qz.printers.setPrinterCallbacks?.((evt) => {
            if (!mountedRef.current || !evt?.printerName) return;
            const mapped = normalizeQzStatusText(evt.status || evt.eventType);
            if (mapped !== 'UNKNOWN') {
              const nextOverrides = {
                ...liveStatusRef.current,
                [evt.printerName.toLowerCase()]: mapped,
              };
              liveStatusRef.current = nextOverrides;
              setLiveStatusOverrides(nextOverrides);
            }
          });

          let addedFromDetails = false;
          if (qz.printers.details) {
            try {
              const detailed = await qz.printers.details();
              if (Array.isArray(detailed) && detailed.length > 0) {
                addedFromDetails = true;
                for (const dp of detailed) {
                  collected.push({
                    name: dp.name,
                    displayName: dp.name,
                    isDefault: Boolean(dp.default),
                    status: 'READY',
                    driver: dp.driver,
                    connection: dp.connection,
                    source: 'QZ_TRAY',
                  });
                }
              }
            } catch {
              // fallback to printers.find()
            }
          }

          if (!addedFromDetails) {
            const raw = await qz.printers.find();
            const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
            for (const pName of list) {
              collected.push({
                name: pName,
                displayName: pName,
                status: 'READY',
                source: 'QZ_TRAY',
              });
            }
          }

          try {
            await qz.printers.startListening?.(null);
            await qz.printers.getStatus?.();
          } catch {
            // listening unsupported on older OS drivers
          }
        }
      } catch (err) {
        if (explicitUserTrigger && !anyBridgeActive) {
          const msg = err instanceof Error ? err.message : String(err);
          setFeedback({
            text: `QZ Tray belum terhubung (${msg}). Jalankan QZ Tray di PC loket atau pakai Desktop (.exe) / Unduh PNG.`,
            isError: true,
          });
        }
      }

      if (!mountedRef.current) return;

      const normalized = normalizeDiscoveredPrinters(collected, liveStatusRef.current);
      setDiscoveredPrinters(normalized);
      setBridgeConnected(anyBridgeActive && normalized.length > 0);

      if (normalized.length > 0) {
        const preferred = pickPreferredPrinter(normalized, readStoredPref(LS_QZ_PRINTER_KEY, ''));
        if (preferred) {
          setPrinterName(preferred.name);
          writeStoredPref(LS_QZ_PRINTER_KEY, preferred.name);
          setBridgeStatusLabel(
            preferred.status === 'READY'
              ? `Terhubung · ${preferred.displayName} (Siap)`
              : preferred.status === 'OFFLINE'
              ? `${preferred.displayName} (Offline)`
              : `Terdeteksi · ${preferred.displayName}`
          );
        } else {
          setBridgeStatusLabel(`${normalized.length} printer tersedia`);
        }

        if (explicitUserTrigger) {
          setFeedback({
            text: `Terdeteksi ${normalized.length} printer aktif pada perangkat ini.`,
            isError: false,
          });
        }
      } else {
        setBridgeStatusLabel('Mode Dialog Browser / Unduh PNG');
      }

      setScanningPrinters(false);
    },
    [isMobileBrowser, loadQzModule]
  );

  // Sinkronisasi ulang label status saat ada perubahan live event printer
  const printersWithLiveStatus = React.useMemo(
    () => normalizeDiscoveredPrinters(discoveredPrinters, liveStatusOverrides),
    [discoveredPrinters, liveStatusOverrides]
  );

  useEffect(() => {
    mountedRef.current = true;
    if (typeof document !== 'undefined') {
      document.body.classList.add('ypti-printing-barcodes');
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    const initTimer = window.setTimeout(() => {
      void discoverPrinters(false);
    }, 0);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(initTimer);
      if (typeof document !== 'undefined') {
        document.body.classList.remove('ypti-printing-barcodes');
      }
      window.removeEventListener('keydown', handleKeyDown);
      if (qzRef.current?.websocket.isActive()) {
        void qzRef.current.printers.stopListening?.().catch(() => undefined);
      }
    };
  }, [discoverPrinters, onClose]);

  const handleChangePrintMode = (nextMode: PrintTargetMode) => {
    setPrintMode(nextMode);
    setFeedback(null);
    writeStoredPref(LS_PRINT_MODE_KEY, nextMode);
  };

  const handleChangeLabelSize = (nextSize: ThermalLabelSizeKey) => {
    setLabelSize(nextSize);
    writeStoredPref(LS_LABEL_SIZE_KEY, nextSize);
  };

  const handleChangeInkProfile = (nextChoice: InkProfileChoice) => {
    setInkProfileChoice(nextChoice);
    writeStoredPref(LS_INK_PROFILE_KEY, nextChoice);
  };

  const handleSelectPrinter = (printer: DiscoveredPrinter) => {
    setPrinterName(printer.name);
    writeStoredPref(LS_QZ_PRINTER_KEY, printer.name);
    setBridgeStatusLabel(
      printer.status === 'READY'
        ? `Terhubung · ${printer.displayName} (Siap)`
        : printer.status === 'OFFLINE'
        ? `${printer.displayName} (Offline)`
        : `Terdeteksi · ${printer.displayName}`
    );
    if (printer.status === 'OFFLINE') {
      setFeedback({
        text: `Printer "${printer.displayName}" saat ini Offline. Pastikan kabel USB/jaringan dan daya menyala lalu klik Pindai Ulang.`,
        isError: true,
      });
    } else {
      setFeedback({
        text: `Terhubung ke "${printer.displayName}" dan siap mencetak.`,
        isError: false,
      });
    }
  };

  const handleManualPrinterNameChange = (val: string) => {
    setPrinterName(val);
    writeStoredPref(LS_QZ_PRINTER_KEY, val);
  };

  const activePreset = THERMAL_LABEL_PRESETS[labelSize];
  const effectiveInkProfile: ThermalInkProfile =
    inkProfileChoice === 'AUTO' ? resolveDefaultInkProfile(activePreset) : inkProfileChoice;
  const inkParams = getInkProfileParams(effectiveInkProfile);
  const overflowingCodes = React.useMemo(
    () => findOverflowingUnitCodes(units, activePreset),
    [units, activePreset]
  );

  const handleDownloadPng = async () => {
    if (units.length === 0) return;
    setDownloadingPng(true);
    setFeedback(null);
    try {
      const savedName = await downloadStickersAsPng({
        units,
        toolCode,
        toolName,
        presetKey: labelSize,
        inkProfile: effectiveInkProfile,
      });
      setFeedback({
        text: `Berhasil mengunduh stiker PNG (${savedName}).`,
        isError: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({
        text: `Gagal membuat file PNG (${msg}).`,
        isError: true,
      });
    } finally {
      setDownloadingPng(false);
    }
  };

  const handlePrintViaQz = async (targetUnits: PrintableBarcodeItem[]) => {
    if (targetUnits.length === 0) return;
    const cleanTargetPrinter = printerName.trim();
    if (!cleanTargetPrinter) {
      setFeedback({
        text: 'Pilih printer dari daftar di atas atau klik Pindai Ulang terlebih dahulu.',
        isError: true,
      });
      return;
    }

    setActionBusy(true);
    setFeedback({
      text: `Mengirim ${targetUnits.length} stiker TSPL ke ${cleanTargetPrinter}...`,
      isError: false,
    });
    try {
      const qz = await loadQzModule();
      if (!qz.websocket.isActive()) {
        await qz.websocket.connect({ retries: 1, delay: 1 });
      }
      const matched = await qz.printers.find(cleanTargetPrinter);
      const resolvedPrinter = Array.isArray(matched) ? matched[0] : matched;
      if (!resolvedPrinter) {
        throw new Error(`Printer "${cleanTargetPrinter}" tidak ditemukan di Windows.`);
      }

      const config = qz.configs.create(resolvedPrinter);
      const commands = buildTsplCommandsForUnits({
        units: targetUnits,
        toolName,
        presetKey: labelSize,
        inkProfile: effectiveInkProfile,
      });

      await qz.print(config, commands);
      setFeedback({
        text: `Berhasil mencetak ${targetUnits.length} stiker (${THERMAL_LABEL_PRESETS[labelSize].widthMm}x${THERMAL_LABEL_PRESETS[labelSize].heightMm} mm) ke ${resolvedPrinter}.`,
        isError: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({
        text: `Gagal cetak QZ Tray (${msg}). Pastikan QZ Tray menyala dan izin lokal disetujui.`,
        isError: true,
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handlePrintDriverOrElectron = async () => {
    if (typeof window === 'undefined' || units.length === 0) return;

    const selectedObj = printersWithLiveStatus.find(
      (p) => p.name.toLowerCase() === printerName.trim().toLowerCase()
    );

    if (window.yptiDesktop?.printDirect && selectedObj && selectedObj.status === 'READY') {
      setActionBusy(true);
      try {
        const res = await window.yptiDesktop.printDirect({
          deviceName: selectedObj.name,
          ...(printMode === 'THERMAL_DRIVER'
            ? { widthMm: activePreset.widthMm, heightMm: activePreset.heightMm }
            : {}),
        });
        if (res.success) {
          setFeedback({
            text: `Berhasil mengirim ${units.length} stiker langsung ke ${selectedObj.displayName}.`,
            isError: false,
          });
        } else {
          setFeedback({
            text: res.error || 'Gagal mencetak langsung, membuka dialog print Windows...',
            isError: true,
          });
          window.print();
        }
      } catch {
        window.print();
      } finally {
        setActionBusy(false);
      }
      return;
    }

    window.print();
  };

  const isCompact = layoutMode === 'RINGKAS';
  const isThermalMode = printMode === 'THERMAL_DRIVER' || printMode === 'QZ_TRAY';
  const selectedObjForLabel = printersWithLiveStatus.find(
    (p) => p.name.toLowerCase() === printerName.trim().toLowerCase()
  );
  const canSilentElectronPrint =
    hasElectronBridge &&
    printMode !== 'QZ_TRAY' &&
    Boolean(selectedObjForLabel && selectedObjForLabel.status === 'READY');

  const modalNode = (
    <div
      data-print-mode={isThermalMode ? 'thermal' : 'a4'}
      className="ypti-barcode-print-root fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 print:static print:bg-white print:p-0"
      onClick={onClose}
    >
      {printMode === 'THERMAL_DRIVER' && (
        <style>{`@media print { @page { size: ${activePreset.widthMm}mm ${activePreset.heightMm}mm; margin: 0; } }`}</style>
      )}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Pratinjau Cetak Stiker Barcode 1D (${units.length} Label)`}
        className="bg-white rounded border border-slate-300 shadow-xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden print:border-0 print:shadow-none print:max-w-none print:max-h-none print:overflow-visible"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Modal */}
        <div className="px-3.5 sm:px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0 print:hidden">
          <div className="min-w-0">
            <h3 className="text-xs font-bold font-heading text-slate-900 uppercase tracking-wider truncate">
              {modalTitle || `Cetak & Unduh Barcode (${units.length} Label)`}
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5 truncate">
              {toolCode} — {toolName} | Code 128
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
            {extraHeaderActions}
            <button
              type="button"
              disabled={units.length === 0 || downloadingPng}
              onClick={() => void handleDownloadPng()}
              className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingPng ? 'Menyiapkan...' : 'Unduh PNG'}</span>
            </button>

            {printMode === 'QZ_TRAY' ? (
              <>
                <button
                  type="button"
                  disabled={units.length === 0 || actionBusy}
                  onClick={() => void handlePrintViaQz(units.slice(0, 1))}
                  className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Uji 1
                </button>
                <button
                  type="button"
                  disabled={units.length === 0 || actionBusy}
                  onClick={() => void handlePrintViaQz(units)}
                  className="min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{actionBusy ? 'Mengirim...' : `Cetak TSPL (${units.length})`}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={units.length === 0 || actionBusy}
                onClick={() => void handlePrintDriverOrElectron()}
                className="min-h-[40px] sm:min-h-0 px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="truncate max-w-[180px] sm:max-w-[220px]">
                  {actionBusy
                    ? 'Mencetak...'
                    : canSilentElectronPrint
                    ? `Cetak ke ${selectedObjForLabel?.displayName}`
                    : printMode === 'THERMAL_DRIVER'
                    ? `Cetak ${activePreset.widthMm}x${activePreset.heightMm}mm`
                    : 'Cetak A4'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 bg-white rounded transition-colors cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>

        {/* Body Scrollable Tunggal agar Preview Tetap Luas di Layar Kecil */}
        <div className="flex-1 overflow-y-auto print:overflow-visible">
          {/* Panel Pemilih Printer Otomatis, Mode Cetak, & Ukuran Label */}
          <div className="px-3.5 sm:px-4 py-2.5 border-b border-slate-200 bg-white space-y-2.5 text-xs print:hidden">
            <PrinterSelectorDropdown
              printers={printersWithLiveStatus}
              selectedPrinterName={printerName}
              onSelectPrinter={handleSelectPrinter}
              onManualPrinterNameChange={handleManualPrinterNameChange}
              onRescanPrinters={() => void discoverPrinters(true)}
              scanning={scanningPrinters}
              bridgeStatusLabel={bridgeStatusLabel}
              bridgeConnected={bridgeConnected}
              isMobileBrowser={isMobileBrowser}
            />

            <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded border border-slate-200 self-start">
                {(
                  [
                    { id: 'A4_GRID', label: 'Kertas A4' },
                    { id: 'THERMAL_DRIVER', label: 'Thermal Roll' },
                    { id: 'QZ_TRAY', label: 'Raw TSPL (QZ Tray)' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleChangePrintMode(tab.id)}
                    className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                      printMode === tab.id
                        ? 'bg-white text-[#1E40AF] border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {printMode === 'A4_GRID' ? (
                <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded border border-slate-200 self-start sm:self-auto">
                  <button
                    type="button"
                    onClick={() => setLayoutMode('RINGKAS')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                      isCompact
                        ? 'bg-white text-[#1E40AF] border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Ringkas
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode('STANDAR')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                      !isCompact
                        ? 'bg-white text-[#1E40AF] border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Standar
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
                  <div className="flex items-center gap-2 min-w-0 sm:min-w-[205px]">
                    <label className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                      Ukuran Roll
                    </label>
                    <select
                      value={labelSize}
                      onChange={(e) => handleChangeLabelSize(e.target.value as ThermalLabelSizeKey)}
                      className="flex-1 min-w-0 bg-white border border-slate-300 rounded px-2 py-1 text-xs font-medium text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    >
                      {Object.values(THERMAL_LABEL_PRESETS).map((preset) => (
                        <option key={preset.key} value={preset.key}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2 min-w-0">
                    <label className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                      Tinta Thermal
                    </label>
                    <select
                      value={inkProfileChoice}
                      onChange={(e) => handleChangeInkProfile(e.target.value as InkProfileChoice)}
                      className="flex-1 min-w-0 bg-white border border-slate-300 rounded px-2 py-1 text-xs font-medium text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    >
                      <option value="AUTO">
                        {activePreset.widthMm < 40
                          ? 'Otomatis (Tipis -25% Anti-Bold)'
                          : 'Otomatis (Normal Standar)'}
                      </option>
                      <option value="THIN">Tipis -25% (Anti-Bold Label Kecil)</option>
                      <option value="EXTRA_THIN">Ekstra Tipis -36% (Tinta Sangat Pekat)</option>
                      <option value="NORMAL">Normal 0% (Standar)</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            {printMode === 'THERMAL_DRIVER' && !canSilentElectronPrint && (
              <p className="text-[11px] text-slate-600 leading-snug">
                Pada dialog print sistem, atur ukuran kertas ke{' '}
                <strong className="text-slate-900">
                  {activePreset.widthMm}x{activePreset.heightMm} mm
                </strong>{' '}
                skala <strong className="text-slate-900">100%</strong>, atau klik{' '}
                <strong className="text-slate-900">Unduh PNG</strong>.
                {activePreset.widthMm < 40 &&
                  ' Label <40mm dikunci ke dot 203 DPI + mode Anti-Bold; bila driver Windows masih terlalu pekat, pilih "Ekstra Tipis -36%", matikan Dithering/Halftone di Printing Preferences, atau pakai Raw TSPL.'}
              </p>
            )}

            {isThermalMode && overflowingCodes.length > 0 && (
              <div
                role="status"
                className="px-3 py-1.5 rounded border border-amber-200 bg-[#FFFBEB] text-[11px] font-medium text-[#92400E]"
              >
                {overflowingCodes.length} kode unit ({overflowingCodes.slice(0, 2).join(', ')}
                {overflowingCodes.length > 2 ? ', ...' : ''}) terlalu panjang untuk{' '}
                {activePreset.widthMm}x{activePreset.heightMm}mm sehingga quiet zone menyempit.
                Gunakan roll &ge;30 mm atau pendekkan kode (&le;12 karakter) agar scan tetap optimal.
              </div>
            )}

            {feedback && (
              <div
                role="status"
                className={`px-3 py-1.5 rounded border text-[11px] font-medium ${
                  feedback.isError
                    ? 'bg-[#FEF2F2] border-red-200 text-[#991B1B]'
                    : 'bg-slate-50 border-slate-200 text-slate-800'
                }`}
              >
                {feedback.text}
              </div>
            )}
          </div>

          {/* Area Pratinjau & Cetak Stiker */}
          <div className="p-3.5 sm:p-4 bg-slate-100/60 print:bg-white print:p-0">
          {units.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Tidak ada unit barcode yang dipilih untuk dicetak.
            </div>
          ) : isThermalMode ? (
            <div
              id="ypti-barcode-print-area"
              className="flex flex-wrap justify-center gap-3 print:block print:p-0"
            >
              {units.map((u) => {
                const isSmallRoll = activePreset.widthMm < 40;
                const isCompactRoll = activePreset.heightMm <= 16;
                const isNarrowRoll = activePreset.widthMm <= 28;
                const isShortRoll = activePreset.heightMm <= 21;
                const isLargeRoll = activePreset.heightMm >= 38;

                if (isSmallRoll) {
                  const geom = computeTsplBarcodeGeometry(u.unitCode, activePreset);
                  const maxBarcodeMm = activePreset.widthMm - 1.6;
                  const fitsDotLocked = geom.barWidthMm <= maxBarcodeMm;
                  const barWidthMm = fitsDotLocked ? geom.barWidthMm : maxBarcodeMm;
                  const leftMm = fitsDotLocked
                    ? geom.leftOffsetMm
                    : Number(((activePreset.widthMm - barWidthMm) / 2).toFixed(3));
                  const barHeightMm = isCompactRoll
                    ? 8.5
                    : activePreset.includeTitle
                    ? 8.0
                    : 9.5;

                  return (
                    <div
                      key={u.id}
                      style={{
                        width: `${activePreset.widthMm}mm`,
                        height: `${activePreset.heightMm}mm`,
                      }}
                      className="ypti-thermal-label bg-white border border-slate-300 flex flex-col items-start justify-center overflow-hidden break-after-page print:border-0 px-0 py-0.5"
                    >
                      {activePreset.includeTitle && (
                        <div className="w-full px-1 text-center font-medium text-[6.5px] text-slate-950 truncate leading-tight">
                          {u.title || toolName}
                        </div>
                      )}
                      <div className="w-full flex-1 flex flex-col items-start justify-center min-h-0">
                        <Code128Svg
                          value={u.unitCode}
                          barHeight={72}
                          quietZoneModules={0}
                          barWidthReduction={inkParams.barWidthReduction}
                          className="block"
                          style={{
                            width: `${barWidthMm}mm`,
                            height: `${barHeightMm}mm`,
                            marginLeft: `${leftMm}mm`,
                          }}
                          ariaLabel={`Barcode ${u.unitCode}`}
                        />
                        <div
                          className={`w-full mt-0.5 font-mono font-medium text-slate-950 leading-none text-center ${
                            isNarrowRoll ? 'text-[7px] tracking-normal' : 'text-[8px] tracking-wide'
                          }`}
                        >
                          {u.unitCode}
                        </div>
                      </div>
                    </div>
                  );
                }

                const svgHeightClass = isLargeRoll
                  ? 'w-full h-12'
                  : isShortRoll
                  ? 'w-full h-8'
                  : 'w-full h-9';
                const barPixelHeight = isLargeRoll ? 48 : isShortRoll ? 32 : 38;

                return (
                  <div
                    key={u.id}
                    style={{
                      width: `${activePreset.widthMm}mm`,
                      height: `${activePreset.heightMm}mm`,
                    }}
                    className="ypti-thermal-label bg-white border border-slate-300 flex flex-col items-center justify-center overflow-hidden break-after-page print:border-0 px-1.5 py-1"
                  >
                    {activePreset.includeTitle && (
                      <div
                        className={`w-full text-center font-bold text-slate-950 truncate leading-tight ${
                          isShortRoll ? 'text-[7px]' : isLargeRoll ? 'text-[9px]' : 'text-[8px]'
                        }`}
                      >
                        {u.title || toolName}
                      </div>
                    )}
                    {activePreset.includeNotes && u.notes && (
                      <div
                        className={`w-full text-center text-slate-700 truncate leading-tight ${
                          isLargeRoll ? 'text-[8px]' : 'text-[7px]'
                        }`}
                      >
                        {u.notes}
                      </div>
                    )}
                    <div className="w-full flex-1 flex flex-col items-center justify-center min-h-0 mt-0.5">
                      <Code128Svg
                        value={u.unitCode}
                        barHeight={barPixelHeight}
                        quietZoneModules={10}
                        barWidthReduction={inkParams.barWidthReduction}
                        className={svgHeightClass}
                        ariaLabel={`Barcode ${u.unitCode}`}
                      />
                      <div
                        className={`mt-0.5 font-mono font-bold text-slate-950 tracking-wider leading-none text-center ${
                          isLargeRoll ? 'text-[10px]' : 'text-[9px]'
                        }`}
                      >
                        {u.unitCode}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              id="ypti-barcode-print-area"
              className={
                isCompact
                  ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 print:grid-cols-4 print:gap-1.5'
                  : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 print:grid-cols-3 print:gap-2'
              }
            >
              {units.map((u) =>
                isCompact ? (
                  <div
                    key={u.id}
                    className="bg-white border border-slate-300 px-2 py-2 flex flex-col items-center justify-center break-inside-avoid print:border-slate-900"
                  >
                    {u.title && (
                      <div className="mb-0.5 text-[10px] font-bold text-slate-900 truncate max-w-full text-center">
                        {u.title}
                      </div>
                    )}
                    <Code128Svg
                      value={u.unitCode}
                      barHeight={38}
                      quietZoneModules={10}
                      className="w-full h-9"
                      ariaLabel={`Barcode ${u.unitCode}`}
                    />
                    <div className="mt-1 text-[11px] font-mono font-bold text-slate-950 tracking-wider leading-none text-center">
                      {u.unitCode}
                    </div>
                    {u.notes && (
                      <div className="mt-0.5 text-[9px] text-slate-600 truncate max-w-full text-center">
                        {u.notes}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    key={u.id}
                    className="bg-white border border-slate-300 px-3 py-2.5 flex flex-col justify-between gap-1.5 break-inside-avoid print:border-slate-900"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1">
                      <span className="text-[9px] font-bold uppercase tracking-wider text-slate-600">
                        PT YPTI TOOL ROOM
                      </span>
                      {(u.badgeText || typeof u.maxLifeMinutes === 'number') && (
                        <span className="text-[10px] font-semibold text-[#1E40AF] tabular-nums">
                          {u.badgeText ?? `Umur: ${u.maxLifeMinutes!.toLocaleString('id-ID')} mnt`}
                        </span>
                      )}
                    </div>

                    <div className="py-0.5">
                      <Code128Svg
                        value={u.unitCode}
                        barHeight={46}
                        quietZoneModules={10}
                        className="w-full h-11"
                        ariaLabel={`Barcode ${u.unitCode}`}
                      />
                      <div className="mt-1 text-xs font-mono font-bold text-slate-950 tracking-wider text-center">
                        {u.unitCode}
                      </div>
                    </div>

                    <div className="border-t border-slate-100 pt-1 space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-900 truncate">
                        {u.title || toolName}
                      </div>
                      {(u.notes || toolSpecs) && (
                        <div className="text-[10px] text-slate-600 truncate">
                          {[u.notes, toolSpecs].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                )
              )}
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modalNode, document.body);
}

export function BarcodeStickerModal({
  isOpen,
  onClose,
  toolCode,
  toolName,
  toolSpecs,
  units,
  modalTitle,
  defaultLayout,
  extraHeaderActions,
}: BarcodeStickerModalProps) {
  if (!isOpen) return null;
  return (
    <BarcodeStickerModalContent
      onClose={onClose}
      toolCode={toolCode}
      toolName={toolName}
      toolSpecs={toolSpecs}
      units={units}
      modalTitle={modalTitle}
      defaultLayout={defaultLayout}
      extraHeaderActions={extraHeaderActions}
    />
  );
}

// Backward-compatible export alias
export { BarcodeStickerModal as QrStickerModal };
