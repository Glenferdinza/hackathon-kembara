'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  parseRfidScanPayload,
  type RfidDeviceMessage,
  type RfidScanEvent,
} from '@/lib/rfid';

const PAHO_CDN_URL =
  'https://cdnjs.cloudflare.com/ajax/libs/paho-mqtt/1.0.1/mqttws31.min.js';
const STORAGE_KEY = 'ypti_rfid_mqtt_config';

export type RfidMqttStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface RfidMqttConfig {
  host: string;
  port: number;
  topicSub: string;
  topicPub: string;
  clientId: string;
  useSsl: boolean;
}

interface PahoMessageInstance {
  destinationName: string;
  payloadString: string;
}

interface PahoClientInstance {
  onConnectionLost: (resp: { errorMessage?: string }) => void;
  onMessageArrived: (message: PahoMessageInstance) => void;
  connect: (opts: {
    useSSL: boolean;
    keepAliveInterval: number;
    onSuccess: () => void;
    onFailure: (err: { errorMessage?: string }) => void;
  }) => void;
  subscribe: (topic: string) => void;
  send: (message: PahoMessageInstance) => void;
  disconnect: () => void;
  isConnected: () => boolean;
}

interface PahoGlobal {
  MQTT?: {
    Client?: new (host: string, port: number, clientId: string) => PahoClientInstance;
    Message?: new (payload: string) => PahoMessageInstance;
  };
}

function getPaho(): PahoGlobal['MQTT'] | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { Paho?: PahoGlobal }).Paho?.MQTT) ?? null;
}

function loadPahoScript(): Promise<void> {
  if (getPaho()?.Client) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${PAHO_CDN_URL}"]`
    );
    if (existing) {
      if (getPaho()?.Client) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Gagal memuat script Paho MQTT dari CDN.')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = PAHO_CDN_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error('Gagal memuat script Paho MQTT dari CDN.'));
    document.head.appendChild(script);
  });
}

const DETERMINISTIC_DEFAULT_CONFIG: RfidMqttConfig = {
  host: 'broker.emqx.io',
  port: 8083,
  topicSub: 'ypti/rfid/scan',
  topicPub: 'ypti/rfid/response',
  clientId: 'ypti-web',
  useSsl: false,
};

function getClientDefaultConfig(): RfidMqttConfig {
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  return {
    host: 'broker.emqx.io',
    port: isHttps ? 8084 : 8083,
    topicSub: 'ypti/rfid/scan',
    topicPub: 'ypti/rfid/response',
    clientId: `ypti-web-${Math.floor(1000 + Math.random() * 9000)}`,
    useSsl: isHttps,
  };
}

function readStoredConfig(): RfidMqttConfig {
  const defaults = getClientDefaultConfig();
  if (typeof window === 'undefined') return DETERMINISTIC_DEFAULT_CONFIG;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<RfidMqttConfig>;
    const isHttps = window.location.protocol === 'https:';
    const useSsl = typeof parsed.useSsl === 'boolean' ? parsed.useSsl : isHttps;
    const port =
      typeof parsed.port === 'number' && parsed.port > 0
        ? parsed.port
        : useSsl
          ? 8084
          : 8083;
    return {
      host: typeof parsed.host === 'string' && parsed.host.trim() ? parsed.host.trim() : defaults.host,
      port: isHttps && !useSsl ? 8084 : port,
      topicSub:
        typeof parsed.topicSub === 'string' && parsed.topicSub.trim()
          ? parsed.topicSub.trim()
          : defaults.topicSub,
      topicPub:
        typeof parsed.topicPub === 'string' && parsed.topicPub.trim()
          ? parsed.topicPub.trim()
          : defaults.topicPub,
      clientId:
        typeof parsed.clientId === 'string' && parsed.clientId.trim()
          ? parsed.clientId.trim()
          : defaults.clientId,
      useSsl: isHttps ? true : useSsl,
    };
  } catch {
    return defaults;
  }
}

export interface UseRfidMqttOptions {
  autoConnect?: boolean;
}

/**
 * Menghubungkan halaman web dengan alat pembaca RFID ESP32 (thonny_esp32/main.py)
 * lewat broker MQTT WebSocket menggunakan Paho MQTT CDN.
 */
export function useRfidMqtt(
  onScan: (event: RfidScanEvent) => void,
  options?: UseRfidMqttOptions
) {
  const autoConnect = options?.autoConnect ?? true;
  const [config, setConfig] = useState<RfidMqttConfig>(DETERMINISTIC_DEFAULT_CONFIG);
  const [status, setStatus] = useState<RfidMqttStatus>('disconnected');
  const [statusText, setStatusText] = useState('Status MQTT: Belum terhubung.');
  const [espActive, setEspActive] = useState(false);
  const [lastDeviceId, setLastDeviceId] = useState<string | null>(null);

  const clientRef = useRef<PahoClientInstance | null>(null);
  const configRef = useRef<RfidMqttConfig>(DETERMINISTIC_DEFAULT_CONFIG);
  const onScanRef = useRef(onScan);
  const espTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  // Suffix unik per instance halaman agar tab lain (/loans, /returns, /rfid) tidak saling memutus di broker MQTT.
  const instanceSuffixRef = useRef('');

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const updateConfig = useCallback((patch: Partial<RfidMqttConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      configRef.current = next;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // abaikan galat storage
      }
      return next;
    });
  }, []);

  const disconnect = useCallback(() => {
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        if (client.isConnected()) client.disconnect();
      } catch {
        // abaikan galat saat disconnect
      }
    }
    setStatus('disconnected');
    setStatusText('MQTT terputus.');
  }, []);

  const connect = useCallback(async (override?: RfidMqttConfig) => {
    const cfg = override ?? configRef.current;
    const host = cfg.host.trim();
    const port = Number(cfg.port) || (cfg.useSsl ? 8084 : 8083);
    const baseClientId = cfg.clientId.trim() || `ypti-web-${Date.now()}`;
    if (!instanceSuffixRef.current) {
      instanceSuffixRef.current = Math.random().toString(36).slice(2, 6);
    }
    const wireClientId = `${baseClientId}-${instanceSuffixRef.current}`;
    const topicSub = cfg.topicSub.trim();

    if (!host || !topicSub) {
      setStatus('error');
      setStatusText('Host MQTT dan Topic Scan wajib diisi.');
      return;
    }

    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...cfg, host, port, clientId: baseClientId, topicSub })
      );
    } catch {
      // abaikan
    }

    if (clientRef.current) {
      try {
        if (clientRef.current.isConnected()) clientRef.current.disconnect();
      } catch {
        // abaikan
      }
      clientRef.current = null;
    }

    setStatus('connecting');
    setStatusText(`Menghubungkan ke ${host}:${port}...`);

    try {
      await loadPahoScript();
      if (unmountedRef.current) return;

      const paho = getPaho();
      if (!paho?.Client) {
        setStatus('error');
        setStatusText('Library Paho MQTT tidak tersedia.');
        return;
      }

      const client = new paho.Client(host, port, wireClientId);
      clientRef.current = client;

      client.onConnectionLost = (resp) => {
        if (unmountedRef.current || clientRef.current !== client) return;
        setStatus('error');
        setStatusText(`Koneksi MQTT terputus: ${resp?.errorMessage || 'terputus'}`);
      };

      client.onMessageArrived = (message) => {
        if (unmountedRef.current || clientRef.current !== client) return;
        const parsed = parseRfidScanPayload(message.payloadString || '');
        if (!parsed) return;

        setEspActive(true);
        if (parsed.deviceId) setLastDeviceId(parsed.deviceId);
        if (espTimerRef.current) clearTimeout(espTimerRef.current);
        espTimerRef.current = setTimeout(() => {
          if (!unmountedRef.current) setEspActive(false);
        }, 3000);

        onScanRef.current(parsed);
      };

      client.connect({
        useSSL: cfg.useSsl,
        keepAliveInterval: 30,
        onSuccess: () => {
          if (unmountedRef.current || clientRef.current !== client) return;
          try {
            client.subscribe(topicSub);
            setStatus('connected');
            setStatusText(`Terhubung ke ${host}:${port} — Subscribe: ${topicSub}`);
          } catch (err) {
            setStatus('error');
            setStatusText(
              `Gagal subscribe topic ${topicSub}: ${err instanceof Error ? err.message : 'unknown'}`
            );
          }
        },
        onFailure: (err) => {
          if (unmountedRef.current || clientRef.current !== client) return;
          setStatus('error');
          setStatusText(`Gagal connect MQTT: ${err?.errorMessage || 'Koneksi ditolak'}`);
        },
      });
    } catch (err) {
      if (unmountedRef.current) return;
      setStatus('error');
      setStatusText(
        `Error MQTT: ${err instanceof Error ? err.message : 'Gagal inisialisasi'}`
      );
    }
  }, []);

  const send = useCallback(async (message: RfidDeviceMessage): Promise<boolean> => {
    const client = clientRef.current;
    const paho = getPaho();
    if (!client || !paho?.Message) return false;
    try {
      if (!client.isConnected()) return false;
      const msg = new paho.Message(JSON.stringify(message));
      msg.destinationName = configRef.current.topicPub.trim() || 'ypti/rfid/response';
      client.send(msg);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    const initial = readStoredConfig();
    configRef.current = initial;
    const timer = setTimeout(() => {
      setConfig(initial);
      if (autoConnect) {
        void connect(initial);
      }
    }, 0);
    return () => {
      unmountedRef.current = true;
      clearTimeout(timer);
      if (espTimerRef.current) clearTimeout(espTimerRef.current);
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        try {
          if (client.isConnected()) client.disconnect();
        } catch {
          // abaikan
        }
      }
    };
  }, [autoConnect, connect]);

  return {
    config,
    updateConfig,
    status,
    statusText,
    espActive,
    lastDeviceId,
    connect,
    disconnect,
    send,
  };
}
