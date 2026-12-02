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

/**
 * `pending: true` = tap sudah diterima web dan admin sedang melengkapi form (bukan hasil akhir).
 * Firmware membunyikan nada netral dan berhenti menunggu, sehingga tidak menampilkan "Web tdk respon".
 */
export function buildRfidResponsePayload(params: {
  uid: string;
  ok: boolean;
  tool: string;
  msg: string;
  pending?: boolean;
}): string {
  return JSON.stringify({
    uid: params.uid,
    ok: params.ok,
    tool: toDeviceText(params.tool),
    msg: toDeviceText(params.msg),
    ...(params.pending ? { pending: true } : {}),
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

/**
 * Topic status alat diturunkan dari topic scan agar cukup satu prefix yang dikonfigurasi:
 * "ypti/rfid/scan" -> "ypti/rfid/status". Firmware memakai aturan yang sama.
 */
export function deriveRfidStatusTopic(topicScan: string): string {
  const t = topicScan.trim();
  return t.endsWith('/scan') ? `${t.slice(0, -'/scan'.length)}/status` : `${t}/status`;
}

export interface RfidDeviceStatus {
  online: boolean;
  deviceId: string | null;
  ip: string | null;
  mode: RfidMode | null;
}

/** Mengurai pesan status alat (`online` saat terhubung, Last Will `offline` saat putus). */
export function parseRfidStatusPayload(raw: string): RfidDeviceStatus | null {
  const text = raw.trim();
  if (!text.startsWith('{')) return null;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    if (typeof data.online !== 'boolean') return null;
    return {
      online: data.online,
      deviceId: typeof data.device_id === 'string' ? data.device_id.slice(0, 64) : null,
      ip: typeof data.ip === 'string' ? data.ip.slice(0, 64) : null,
      mode: isRfidMode(data.mode) ? data.mode : null,
    };
  } catch {
    return null;
  }
}

export interface RfidBrokerPreset {
  id: string;
  label: string;
  /** URL MQTT-over-WebSocket untuk browser. `ISI-...` wajib diganti pengguna. */
  webUrl: string;
  note: string;
}

export const RFID_BROKER_PRESETS: readonly RfidBrokerPreset[] = [
  {
    id: 'emqx-public',
    label: 'EMQX Publik (uji coba)',
    webUrl: 'wss://broker.emqx.io:8084/mqtt',
    note: 'Tanpa akun. Siapa pun dapat membaca topic yang sama, jadi gunakan topic unik.',
  },
  {
    id: 'hivemq-public',
    label: 'HiveMQ Publik (uji coba)',
    webUrl: 'wss://broker.hivemq.com:8884/mqtt',
    note: 'Tanpa akun. Siapa pun dapat membaca topic yang sama, jadi gunakan topic unik.',
  },
  {
    id: 'hivemq-cloud',
    label: 'HiveMQ Cloud (akun sendiri)',
    webUrl: 'wss://ISI-CLUSTER.s1.eu.hivemq.cloud:8884/mqtt',
    note: 'Gratis dan privat. Ganti ISI-CLUSTER dengan alamat cluster, lalu isi username dan password broker.',
  },
  {
    id: 'mosquitto-lan',
    label: 'Mosquitto Server Pabrik (LAN)',
    webUrl: 'ws://ISI-IP-SERVER:9001',
    note: 'Untuk produksi. Alamat ws:// harus didaftarkan lewat NEXT_PUBLIC_RFID_MQTT_URL saat build.',
  },
];

/** Bagian URL yang masih berupa placeholder preset (`ISI-...`) belum boleh dipakai untuk konek. */
export function hasBrokerPlaceholder(url: string): boolean {
  return /ISI-/i.test(url);
}

export interface RfidDeviceBroker {
  host: string;
  port: number;
  ssl: boolean;
}

/**
 * Menurunkan alamat broker TCP untuk ESP32 dari URL WebSocket browser.
 * HiveMQ Cloud mewajibkan TLS (8883); broker lain memakai port MQTT standar 1883 tanpa TLS.
 */
export function deriveDeviceBroker(webUrl: string): RfidDeviceBroker | null {
  if (!isValidMqttWsUrl(webUrl)) return null;
  const host = new URL(webUrl).hostname;
  if (!host) return null;
  if (/\.hivemq\.cloud$/i.test(host)) return { host, port: 8883, ssl: true };
  return { host, port: 1883, ssl: false };
}

/** Topic unik acak, mis. "ypti-3fa9c1/rfid/scan", agar tidak bertabrakan di broker publik. */
export function buildUniqueRfidTopics(randomHex: string): { topicScan: string; topicResponse: string } {
  const suffix = randomHex.toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 6) || '000000';
  return {
    topicScan: `ypti-${suffix}/rfid/scan`,
    topicResponse: `ypti-${suffix}/rfid/response`,
  };
}

function pyString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Membuat potongan `config.py` bagian MQTT yang cocok dengan pengaturan web, untuk disalin
 * pemegang alat. Password broker sengaja tidak pernah disisipkan.
 */
export function buildEsp32MqttConfigSnippet(params: {
  url: string;
  topicScan: string;
  topicResponse: string;
  username?: string;
}): string | null {
  const broker = deriveDeviceBroker(params.url);
  if (!broker || !isValidMqttTopic(params.topicScan) || !isValidMqttTopic(params.topicResponse)) return null;
  const user = params.username?.trim();
  const scan = params.topicScan.trim();
  return [
    `MQTT_BROKER = ${pyString(broker.host)}`,
    `MQTT_PORT = ${broker.port}`,
    `MQTT_SSL = ${broker.ssl ? 'True' : 'False'}`,
    `MQTT_USER = ${user ? pyString(user) : 'None'}`,
    `MQTT_PASS = ${user ? '"ISI_PASSWORD_BROKER"' : 'None'}`,
    '',
    `MQTT_TOPIC_SCAN = b${pyString(scan)}`,
    `MQTT_TOPIC_RESP = b${pyString(params.topicResponse.trim())}`,
    `MQTT_TOPIC_STATUS = b${pyString(deriveRfidStatusTopic(scan))}`,
  ].join('\n');
}
