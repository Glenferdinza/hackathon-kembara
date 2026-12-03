import crypto from 'node:crypto';

/** Hash token alat RFID. Token asli tidak pernah disimpan di database. */
export function hashRfidDeviceToken(token: string): string {
  return crypto.createHash('sha256').update(`ypti-rfid:${token}`, 'utf8').digest('hex');
}

export function generateRfidDeviceToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateRfidPairCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function isUnpairedRfidDevice(device: { tokenHash: string; tokenHint: string }): boolean {
  return device.tokenHint === '----' || device.tokenHash.startsWith('unpaired:');
}

/**
 * Respons JSON dengan Content-Length eksplisit. Klien HTTP MicroPython di ESP32 sederhana,
 * jadi body tidak boleh dikirim chunked dan tidak boleh di-cache.
 */
export function deviceJson(data: unknown, status = 200): Response {
  const body = JSON.stringify(data);
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      'Cache-Control': 'no-store',
    },
  });
}
