export interface DesktopPrinterInfo {
  name: string;
  displayName: string;
  description?: string;
  isDefault: boolean;
  status: 'READY' | 'OFFLINE' | 'UNKNOWN';
  statusLabel: string;
}

export interface YptiDesktopBridge {
  retryConnection: () => void;
  getPrinters?: () => Promise<DesktopPrinterInfo[]>;
  printDirect?: (options: {
    deviceName: string;
    widthMm?: number;
    heightMm?: number;
  }) => Promise<{ success: boolean; error?: string }>;
}

declare global {
  interface Window {
    yptiDesktop?: YptiDesktopBridge;
  }
}

export {};
