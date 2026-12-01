'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MqttClient } from 'mqtt';
import {
  deriveRfidStatusTopic,
  isValidMqttTopic,
  isValidMqttWsUrl,
  parseRfidScanPayload,
  parseRfidStatusPayload,
  type RfidDeviceStatus,
  type RfidScanEvent,
} from '@/lib/rfid';

export interface RfidDeviceState extends RfidDeviceStatus {
  seenAt: Date;
}

export type RfidMqttStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface RfidMqttConfig {
  url: string;
  topicScan: string;
  topicResponse: string;
  username?: string;
  password?: string;
}

/**
 * Klien MQTT-over-WebSocket untuk alat RFID ESP32.
 * Modul `mqtt` dimuat dinamis saat tombol Hubungkan ditekan agar tidak membebani bundle halaman lain.
 */
export function useRfidMqtt(onScan: (event: RfidScanEvent) => void) {
  const [status, setStatus] = useState<RfidMqttStatus>('idle');
  const [errorText, setErrorText] = useState('');
  const [device, setDevice] = useState<RfidDeviceState | null>(null);
  const clientRef = useRef<MqttClient | null>(null);
  const topicResponseRef = useRef('');
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const disconnect = useCallback(() => {
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      client.removeAllListeners();
      client.end(true);
    }
    setStatus('idle');
    setDevice(null);
  }, []);

  const connect = useCallback(
    async (config: RfidMqttConfig) => {
      if (!isValidMqttWsUrl(config.url)) {
        setStatus('error');
        setErrorText('URL broker harus diawali ws:// atau wss://');
        return;
      }
      if (!isValidMqttTopic(config.topicScan) || !isValidMqttTopic(config.topicResponse)) {
        setStatus('error');
        setErrorText('Topic MQTT tidak boleh kosong atau memakai wildcard.');
        return;
      }

      if (clientRef.current) {
        clientRef.current.removeAllListeners();
        clientRef.current.end(true);
        clientRef.current = null;
      }

      setStatus('connecting');
      setErrorText('');
      setDevice(null);

      try {
        const { connect: mqttConnect } = await import('mqtt');
        const client = mqttConnect(config.url, {
          clientId: `ypti-web-${Math.random().toString(16).slice(2, 10)}`,
          username: config.username || undefined,
          password: config.password || undefined,
          keepalive: 30,
          reconnectPeriod: 3000,
          connectTimeout: 10_000,
          clean: true,
        });
        clientRef.current = client;
        topicResponseRef.current = config.topicResponse.trim();
        const topicScan = config.topicScan.trim();
        const topicStatus = deriveRfidStatusTopic(topicScan);

        client.on('connect', () => {
          if (clientRef.current !== client) return;
          client.subscribe([topicScan, topicStatus], { qos: 0 }, (err) => {
            if (clientRef.current !== client) return;
            if (err) {
              setStatus('error');
              setErrorText(`Gagal subscribe topic ${topicScan}: ${err.message}`);
              return;
            }
            setStatus('connected');
            setErrorText('');
          });
        });
        client.on('reconnect', () => {
          if (clientRef.current === client) setStatus('reconnecting');
        });
        client.on('error', (err) => {
          if (clientRef.current !== client) return;
          setStatus('error');
          setErrorText(err.message || 'Koneksi broker MQTT gagal.');
        });
        client.on('offline', () => {
          if (clientRef.current === client) setStatus('reconnecting');
        });
        client.on('message', (topic, payload) => {
          if (clientRef.current !== client) return;
          if (topic === topicStatus) {
            const deviceStatus = parseRfidStatusPayload(payload.toString());
            if (deviceStatus) setDevice({ ...deviceStatus, seenAt: new Date() });
            return;
          }
          if (topic !== topicScan) return;
          const event = parseRfidScanPayload(payload.toString());
          if (!event) return;
          // Tap membuktikan alat sedang online walau pesan status retained belum diterima.
          setDevice((prev) => ({
            online: true,
            deviceId: event.deviceId ?? prev?.deviceId ?? null,
            ip: prev?.ip ?? null,
            mode: event.mode ?? prev?.mode ?? null,
            seenAt: new Date(),
          }));
          onScanRef.current(event);
        });
      } catch (err) {
        setStatus('error');
        setErrorText(err instanceof Error ? err.message : 'Gagal memuat klien MQTT.');
      }
    },
    []
  );

  const publish = useCallback((payload: string) => {
    const client = clientRef.current;
    if (!client || !client.connected || !topicResponseRef.current) return false;
    client.publish(topicResponseRef.current, payload, { qos: 0 });
    return true;
  }, []);

  useEffect(() => {
    return () => {
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        client.removeAllListeners();
        client.end(true);
      }
    };
  }, []);

  return { status, errorText, device, connect, disconnect, publish };
}
