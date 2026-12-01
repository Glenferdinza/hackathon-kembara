/**
 * Utilitas murni (tanpa I/O) untuk integrasi alat RFID SmartTool-Check
 * (ESP32 Lolin32 Lite + MFRC522) yang berkomunikasi lewat MQTT.
 *
 * Kontrak payload mengikuti firmware `hardware/rfid-esp32/main.py`:
 * - ESP32 -> Web (topic scan):     {"uid":"A3 4F 2B 11","mode":"checkout","device_id":"ESP32-YPTI-01"}
 * - Web -> ESP32 (topic response): {"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"}
 *                                  atau {"set_mode":"checkin"}
 */

export const RFID_MODES = ['checkout', 'checkin', 'register'] as const;
export type RfidMode = (typeof RFID_MODES)[number];

export const RFID_MODE_LABELS: Record<RfidMode, string> = {
  checkout: 'Pinjam',
  checkin: 'Kembali',
  register: 'Daftarkan Tag',
};

export const DEFAULT_RFID_MQTT_URL =
  process.env.NEXT_PUBLIC_RFID_MQTT_URL?.trim() || 'wss://broker.emqx.io:8084/mqtt';
export const DEFAULT_RFID_TOPIC_SCAN = 'ypti/rfid/scan';
export const DEFAULT_RFID_TOPIC_RESPONSE = 'ypti/rfid/response';

/** Panjang baris LCD 16x2 & OLED pada alat. */
export const RFID_DEVICE_TEXT_MAX = 16;

/**
 * Menormalkan UID kartu menjadi pasangan heksadesimal huruf besar dipisah spasi tunggal,
 * contoh "a34f2b11" / "A3:4F:2B:11" / " a3 4f 2b 11 " -> "A3 4F 2B 11".
 * Mengembalikan null bila bukan UID valid (4, 7, atau 10 byte sesuai ISO/IEC 14443-3).
 */
export function normalizeRfidUid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const hex = raw.replace(/[\s:\-]/g, '').toUpperCase();
  if (!/^[0-9A-F]+$/.test(hex)) return null;
  if (hex.length !== 8 && hex.length !== 14 && hex.length !== 20) return null;
  const pairs = hex.match(/.{2}/g);
  return pairs ? pairs.join(' ') : null;
}

export function isRfidMode(value: unknown): value is RfidMode {
  return typeof value === 'string' && (RFID_MODES as readonly string[]).includes(value);
}

export interface RfidScanEvent {
  uid: string;
  mode: RfidMode | null;
  deviceId: string | null;
}

/**
 * Mengurai pesan topic scan dari ESP32. Menerima JSON resmi firmware maupun
 * teks UID polos (kompatibilitas alat lama). Payload tak valid -> null.
 */
export function parseRfidScanPayload(raw: string): RfidScanEvent | null {
  const text = raw.trim();
  if (!text) return null;

  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      const uid = normalizeRfidUid(data.uid);
      if (!uid) return null;
      return {
        uid,
        mode: isRfidMode(data.mode) ? data.mode : null,
        deviceId: typeof data.device_id === 'string' ? data.device_id.slice(0, 64) : null,
      };
    } catch {
      return null;
    }
  }

  const uid = normalizeRfidUid(text);
  return uid ? { uid, mode: null, deviceId: null } : null;
}

/** Memotong teks agar muat di LCD 16 kolom tanpa karakter non-ASCII. */
export function toDeviceText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .slice(0, RFID_DEVICE_TEXT_MAX);
}

export function buildRfidResponsePayload(params: {
  uid: string;
  ok: boolean;
  tool: string;
  msg: string;
}): string {
  return JSON.stringify({
    uid: params.uid,
    ok: params.ok,
    tool: toDeviceText(params.tool),
    msg: toDeviceText(params.msg),
  });
}

export function buildRfidSetModePayload(mode: RfidMode): string {
  return JSON.stringify({ set_mode: mode });
}

/** Hanya izinkan URL broker WebSocket (ws/wss) agar tidak ada skema lain yang disuntikkan. */
export function isValidMqttWsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'ws:' || parsed.protocol === 'wss:';
  } catch {
    return false;
  }
}

/** Topic MQTT tidak boleh kosong, wildcard, atau karakter NUL. */
export function isValidMqttTopic(topic: string): boolean {
  const t = topic.trim();
  return t.length > 0 && t.length <= 128 && !/[#+\u0000]/.test(t);
}
