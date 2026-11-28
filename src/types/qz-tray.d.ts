declare module 'qz-tray' {
  export interface QzPrinterConfig {
    [key: string]: unknown;
  }

  export interface QzPrinterDetailItem {
    name: string;
    driver?: string;
    connection?: string;
    default?: boolean;
  }

  export interface QzPrinterStatusEvent {
    printerName?: string;
    status?: string;
    eventType?: string;
    severity?: string;
    message?: string;
  }

  export interface QzWebsocketConnectOptions {
    retries?: number;
    delay?: number;
    usingSecure?: boolean;
    host?: string;
    port?: {
      secure?: number[];
      insecure?: number[];
    };
  }

  export interface QzTrayModule {
    version?: string;
    websocket: {
      isActive: () => boolean;
      connect: (options?: QzWebsocketConnectOptions) => Promise<void>;
      disconnect: () => Promise<void>;
      setClosedCallbacks?: (cb: () => void) => void;
      setErrorCallbacks?: (cb: (err: unknown) => void) => void;
    };
    printers: {
      find: ((query?: string) => Promise<string | string[]>) &
        (() => Promise<string[]>);
      details?: () => Promise<QzPrinterDetailItem[]>;
      getDefault: () => Promise<string>;
      startListening?: (printers: string | string[] | null) => Promise<void>;
      stopListening?: () => Promise<void>;
      getStatus?: () => Promise<void>;
      setPrinterCallbacks?: (cb: (evt: QzPrinterStatusEvent) => void) => void;
    };
    configs: {
      create: (printer: string, options?: Record<string, unknown>) => QzPrinterConfig;
    };
    print: (config: QzPrinterConfig, data: Array<string | Record<string, unknown>>) => Promise<void>;
    security?: {
      setCertificatePromise: (fn: (resolve: (cert: string) => void, reject: (err: unknown) => void) => void) => void;
      setSignaturePromise: (fn: (toSign: string) => (resolve: (sig: string) => void, reject: (err: unknown) => void) => void) => void;
    };
  }

  const qz: QzTrayModule;
  export default qz;
}
