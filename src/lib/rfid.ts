/**
 * Utilitas murni (tanpa I/O) untuk integrasi alat RFID SmartTool-Check
 * (ESP32 Lolin32 Lite + MFRC522) yang berkomunikasi langsung lewat HTTPS ke API web.
 *
 * Kontrak mengikuti firmware `hardware/rfid-esp32/main.py`:
 * - ESP32 -> POST /api/rfid/device (Bearer token alat):
 *     {"mode":"checkout","ip":"192.168.1.20","fw":"2.0","scan":{"uid":"A3 4F 2B 11"}}
 *   Balasan: {"ok":true,"messages":[ <pesan untuk alat> ]}
 * - Pesan untuk alat (diantre web lewat /api/rfid/station):
 *     {"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"}  atau  {"set_mode":"checkin"}
 */

export const RFID_MODES = ['checkout', 'checkin', 'register'] as const;
export type RfidMode = (typeof RFID_MODES)[number];

export const RFID_MODE_LABELS: Record<RfidMode, string> = {
  checkout: 'Pinjam',
  checkin: 'Kembali',
  register: 'Daftarkan Kartu',
};

/** Satu stasiun RFID per instalasi. */
export const RFID_DEVICE_ID = 'ESP32-YPTI-01';

/** Alat dianggap online bila menghubungi server dalam rentang ini (alat polling tiap 1-3 detik). */
export const RFID_DEVICE_ONLINE_MS = 20_000;

/** Tap yang lebih tua dari ini tidak lagi ditampilkan ke halaman web (mis. halaman baru dibuka). */
export const RFID_SCAN_MAX_AGE_MS = 60_000;

/** Masa berlaku kode pairing 6 digit dari alat ESP32. */
export const RFID_PAIR_TTL_MS = 10 * 60 * 1000;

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

export type RfidDeviceMessage =
  | { uid: string; ok: boolean; tool: string; msg: string; pending?: true }
  | { set_mode: RfidMode };

/**
 * Memvalidasi pesan web -> alat sebelum diantre. Hanya dua bentuk yang diterima
 * (balasan tap atau ganti mode); teks dipotong ke 16 kolom ASCII LCD.
 */
export function sanitizeRfidDeviceMessage(raw: unknown): RfidDeviceMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  if ('set_mode' in data) {
    return isRfidMode(data.set_mode) ? { set_mode: data.set_mode } : null;
  }
  const uid = normalizeRfidUid(data.uid);
  if (!uid || typeof data.ok !== 'boolean') return null;
  return JSON.parse(
    buildRfidResponsePayload({
      uid,
      ok: data.ok,
      tool: typeof data.tool === 'string' ? data.tool : '',
      msg: typeof data.msg === 'string' ? data.msg : '',
      pending: data.pending === true,
    })
  ) as RfidDeviceMessage;
}

export interface RfidDevicePoll {
  mode: RfidMode | null;
  ip: string | null;
  firmware: string | null;
  scanUid: string | null;
}

export function sanitizeRfidIp(raw: unknown): string | null {
  return typeof raw === 'string' && /^[0-9.]{7,15}$/.test(raw) ? raw : null;
}

export function sanitizeRfidFirmware(raw: unknown): string | null {
  return typeof raw === 'string' ? raw.replace(/[^\w.\-]/g, '').slice(0, 16) || null : null;
}

/** Mengurai body POST dari alat. `scan` opsional; tanpa `scan` berarti heartbeat/polling biasa. */
export function parseRfidDevicePoll(raw: unknown): RfidDevicePoll | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  let scanUid: string | null = null;
  if (data.scan !== undefined && data.scan !== null) {
    const scan = data.scan as Record<string, unknown>;
    scanUid = normalizeRfidUid(typeof scan === 'object' ? scan.uid : null);
    if (!scanUid) return null;
  }
  const ip = sanitizeRfidIp(data.ip);
  const firmware = sanitizeRfidFirmware(data.fw);
  return { mode: isRfidMode(data.mode) ? data.mode : null, ip, firmware, scanUid };
}

export function isRfidDeviceOnline(lastSeenAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false;
  const t = new Date(lastSeenAt).getTime();
  return Number.isFinite(t) && now - t <= RFID_DEVICE_ONLINE_MS;
}

/** Token alat: 32 karakter heksadesimal huruf kecil (128 bit). */
export function isValidRfidDeviceToken(token: unknown): token is string {
  return typeof token === 'string' && /^[0-9a-f]{32}$/.test(token);
}

/** Kode pairing alat dari layar LCD: 6 digit angka (spasi diabaikan). */
export function normalizeRfidPairCode(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/\s+/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}
