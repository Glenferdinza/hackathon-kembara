export type PrinterHealthStatus = 'READY' | 'OFFLINE' | 'UNKNOWN';
export type PrinterDiscoverySource = 'ELECTRON' | 'QZ_TRAY';

export interface DiscoveredPrinter {
  name: string;
  displayName: string;
  isDefault: boolean;
  status: PrinterHealthStatus;
  statusLabel: string;
  driver?: string;
  connection?: string;
  source: PrinterDiscoverySource;
}

const OFFLINE_KEYWORDS = [
  'OFFLINE',
  'DISCONNECT',
  'NOT_AVAILABLE',
  'UNAVAILABLE',
  'ERROR',
  'PAPER_OUT',
  'PAPER_JAM',
  'DOOR_OPEN',
  'PAUSED',
  'STOPPED',
  'FAULT',
];

const READY_KEYWORDS = [
  'ONLINE',
  'OK',
  'READY',
  'IDLE',
  'NORMAL',
  'AVAILABLE',
  'PRINTING',
];

export function normalizeQzStatusText(raw?: string | null): PrinterHealthStatus {
  if (!raw || typeof raw !== 'string') return 'UNKNOWN';
  const upper = raw.trim().toUpperCase();
  if (!upper) return 'UNKNOWN';
  if (OFFLINE_KEYWORDS.some((kw) => upper.includes(kw))) return 'OFFLINE';
  if (READY_KEYWORDS.some((kw) => upper.includes(kw))) return 'READY';
  return 'UNKNOWN';
}

export function formatPrinterStatusLabel(status: PrinterHealthStatus): string {
  if (status === 'READY') return 'Siap';
  if (status === 'OFFLINE') return 'Offline';
  return 'Terdeteksi';
}

export function isThermalPrinterName(name: string): boolean {
  return /xp|xprinter|d4601|thermal|tsc|barcode|label/i.test(name);
}

/**
 * Menormalkan dan menggabungkan daftar printer dari Electron maupun QZ Tray,
 * menghapus duplikasi case-insensitive dan memprioritaskan status terbaru.
 */
export function normalizeDiscoveredPrinters(
  rawPrinters: Array<{
    name: string;
    displayName?: string;
    isDefault?: boolean;
    status?: PrinterHealthStatus;
    driver?: string;
    connection?: string;
    source: PrinterDiscoverySource;
  }>,
  liveStatusOverrides?: Record<string, PrinterHealthStatus>
): DiscoveredPrinter[] {
  const seen = new Map<string, DiscoveredPrinter>();

  for (const item of rawPrinters) {
    const cleanName = String(item.name || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();

    const overrideStatus = liveStatusOverrides?.[key] || liveStatusOverrides?.[cleanName];
    const resolvedStatus: PrinterHealthStatus = overrideStatus || item.status || 'UNKNOWN';
    const existing = seen.get(key);

    if (!existing) {
      seen.set(key, {
        name: cleanName,
        displayName: String(item.displayName || cleanName).trim(),
        isDefault: Boolean(item.isDefault),
        status: resolvedStatus,
        statusLabel: formatPrinterStatusLabel(resolvedStatus),
        driver: item.driver,
        connection: item.connection,
        source: item.source,
      });
    } else if (existing.status === 'UNKNOWN' && resolvedStatus !== 'UNKNOWN') {
      seen.set(key, {
        ...existing,
        status: resolvedStatus,
        statusLabel: formatPrinterStatusLabel(resolvedStatus),
      });
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const aThermal = isThermalPrinterName(a.name) ? 0 : 1;
    const bThermal = isThermalPrinterName(b.name) ? 0 : 1;
    if (aThermal !== bThermal) return aThermal - bThermal;
    const aReady = a.status === 'READY' ? 0 : a.status === 'UNKNOWN' ? 1 : 2;
    const bReady = b.status === 'READY' ? 0 : b.status === 'UNKNOWN' ? 1 : 2;
    if (aReady !== bReady) return aReady - bReady;
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Memilih printer terbaik secara otomatis:
 * 1) Printer tersimpan yang READY,
 * 2) Printer thermal (Xprinter/D4601) yang READY,
 * 3) Printer tersimpan walau status UNKNOWN,
 * 4) Printer READY pertama atau default sistem.
 */
export function pickPreferredPrinter(
  printers: DiscoveredPrinter[],
  savedPrinterName?: string | null
): DiscoveredPrinter | null {
  if (printers.length === 0) return null;
  const savedClean = savedPrinterName?.trim().toLowerCase() || '';

  if (savedClean) {
    const savedReady = printers.find(
      (p) => p.name.toLowerCase() === savedClean && p.status === 'READY'
    );
    if (savedReady) return savedReady;
  }

  const readyThermal = printers.find(
    (p) => isThermalPrinterName(p.name) && p.status === 'READY'
  );
  if (readyThermal) return readyThermal;

  if (savedClean) {
    const savedAny = printers.find((p) => p.name.toLowerCase() === savedClean);
    if (savedAny) return savedAny;
  }

  const firstReady = printers.find((p) => p.status === 'READY');
  if (firstReady) return firstReady;

  return printers.find((p) => p.isDefault) || printers[0];
}
