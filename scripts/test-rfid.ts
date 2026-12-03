import assert from 'node:assert/strict';
import {
  RFID_DEVICE_ONLINE_MS,
  buildRfidResponsePayload,
  buildRfidSetModePayload,
  isRfidDeviceOnline,
  isRfidMode,
  isValidRfidDeviceToken,
  normalizeRfidPairCode,
  normalizeRfidUid,
  parseRfidDevicePoll,
  parseRfidScanPayload,
  sanitizeRfidDeviceMessage,
  sanitizeRfidFirmware,
  sanitizeRfidIp,
  toDeviceText,
} from '../src/lib/rfid';

// ---------------------------------------------------------------------------
// 1. Normalisasi UID (format firmware: "%02X" dipisah spasi, 4 byte)
// ---------------------------------------------------------------------------
assert.equal(normalizeRfidUid('A3 4F 2B 11'), 'A3 4F 2B 11');
assert.equal(normalizeRfidUid('a34f2b11'), 'A3 4F 2B 11');
assert.equal(normalizeRfidUid(' a3:4f:2b:11 '), 'A3 4F 2B 11');
assert.equal(normalizeRfidUid('A3-4F-2B-11'), 'A3 4F 2B 11');
assert.equal(normalizeRfidUid('04 A2 B3 C4 D5 E6 F7'), '04 A2 B3 C4 D5 E6 F7'); // 7 byte (NTAG)
assert.equal(normalizeRfidUid('0102030405060708090A'), '01 02 03 04 05 06 07 08 09 0A'); // 10 byte
assert.equal(normalizeRfidUid('A3 4F 2B'), null);
assert.equal(normalizeRfidUid('A3 4F 2B 1G'), null);
assert.equal(normalizeRfidUid(''), null);
assert.equal(normalizeRfidUid(12345678), null);
assert.equal(normalizeRfidUid("A3 4F 2B 11'; DROP"), null);

// ---------------------------------------------------------------------------
// 2. Payload scan dari ESP32 (persis seperti ujson.dumps di main.py)
// ---------------------------------------------------------------------------
const firmwarePayload = JSON.stringify({ uid: 'A3 4F 2B 11', mode: 'checkout', device_id: 'ESP32-YPTI-01' });
assert.deepEqual(parseRfidScanPayload(firmwarePayload), {
  uid: 'A3 4F 2B 11',
  mode: 'checkout',
  deviceId: 'ESP32-YPTI-01',
});
assert.deepEqual(parseRfidScanPayload('{"uid":"de ad be ef","mode":"register"}'), {
  uid: 'DE AD BE EF',
  mode: 'register',
  deviceId: null,
});
assert.deepEqual(parseRfidScanPayload('{"uid":"DEADBEEF","mode":"hack"}'), {
  uid: 'DE AD BE EF',
  mode: null,
  deviceId: null,
});
assert.deepEqual(parseRfidScanPayload('DE AD BE EF'), { uid: 'DE AD BE EF', mode: null, deviceId: null });
assert.equal(parseRfidScanPayload('{"uid":"xx"}'), null);
assert.equal(parseRfidScanPayload('{broken json'), null);
assert.equal(parseRfidScanPayload('   '), null);
assert.equal(parseRfidScanPayload('{"set_mode":"checkin"}'), null, 'pesan balasan web tidak boleh dianggap scan');

// ---------------------------------------------------------------------------
// 3. Payload balasan ke ESP32 (LCD 16 kolom, ASCII)
// ---------------------------------------------------------------------------
const resp = JSON.parse(
  buildRfidResponsePayload({ uid: 'A3 4F 2B 11', ok: true, tool: 'TOL-001-U01', msg: 'Pinjam OK' })
);
assert.deepEqual(resp, { uid: 'A3 4F 2B 11', ok: true, tool: 'TOL-001-U01', msg: 'Pinjam OK' });
assert.deepEqual(
  JSON.parse(
    buildRfidResponsePayload({ uid: 'A3 4F 2B 11', ok: true, tool: 'TOL-001-U01', msg: 'Lanjut di Web', pending: true })
  ),
  { uid: 'A3 4F 2B 11', ok: true, tool: 'TOL-001-U01', msg: 'Lanjut di Web', pending: true }
);
assert.equal(toDeviceText('Pengembalian Selesai Tercatat'), 'Pengembalian Sel');
assert.equal(toDeviceText('Kondisi “Baik” ✓'), 'Kondisi Baik ');
assert.deepEqual(JSON.parse(buildRfidSetModePayload('checkin')), { set_mode: 'checkin' });
assert.ok(isRfidMode('checkout') && isRfidMode('checkin') && isRfidMode('register'));
assert.ok(!isRfidMode('CHECKOUT'));

// ---------------------------------------------------------------------------
// 4. Body POST /api/rfid/device dari firmware (persis seperti ujson.dumps di main.py)
// ---------------------------------------------------------------------------
assert.deepEqual(
  parseRfidDevicePoll({ mode: 'checkout', ip: '192.168.1.20', fw: '2.0', scan: { uid: 'a3 4f 2b 11' } }),
  { mode: 'checkout', ip: '192.168.1.20', firmware: '2.0', scanUid: 'A3 4F 2B 11' }
);
assert.deepEqual(parseRfidDevicePoll({ mode: 'checkin' }), { mode: 'checkin', ip: null, firmware: null, scanUid: null });
assert.deepEqual(parseRfidDevicePoll({ mode: 'hack', ip: '<script>', fw: 'x;rm -rf' }), {
  mode: null,
  ip: null,
  firmware: 'xrm-rf',
  scanUid: null,
});
assert.equal(parseRfidDevicePoll({ scan: { uid: 'zz' } }), null, 'scan dengan UID rusak harus ditolak');
assert.equal(parseRfidDevicePoll(null), null);
assert.equal(parseRfidDevicePoll('text'), null);

// ---------------------------------------------------------------------------
// 5. Pesan web -> alat (diantre lewat /api/rfid/station)
// ---------------------------------------------------------------------------
assert.deepEqual(sanitizeRfidDeviceMessage({ set_mode: 'register' }), { set_mode: 'register' });
assert.equal(sanitizeRfidDeviceMessage({ set_mode: 'format' }), null);
assert.deepEqual(
  sanitizeRfidDeviceMessage({ uid: 'a34f2b11', ok: true, tool: 'TOL-001-U01', msg: 'Pengembalian Selesai', pending: true }),
  { uid: 'A3 4F 2B 11', ok: true, tool: 'TOL-001-U01', msg: 'Pengembalian Sel', pending: true }
);
assert.deepEqual(sanitizeRfidDeviceMessage({ uid: 'A3 4F 2B 11', ok: false, msg: 'Belum Terdaftar', extra: 1 }), {
  uid: 'A3 4F 2B 11',
  ok: false,
  tool: '',
  msg: 'Belum Terdaftar',
});
assert.equal(sanitizeRfidDeviceMessage({ uid: 'A3 4F 2B 11', ok: 'yes' }), null);
assert.equal(sanitizeRfidDeviceMessage({ uid: 'bad', ok: true }), null);
assert.equal(sanitizeRfidDeviceMessage(null), null);

// ---------------------------------------------------------------------------
// 6. Token alat & status online
// ---------------------------------------------------------------------------
assert.ok(isValidRfidDeviceToken('0123456789abcdef0123456789abcdef'));
assert.ok(!isValidRfidDeviceToken('0123456789ABCDEF0123456789ABCDEF'));
assert.ok(!isValidRfidDeviceToken('short'));
assert.ok(!isValidRfidDeviceToken(undefined));
const now = Date.parse('2026-12-02T08:00:00Z');
assert.ok(isRfidDeviceOnline(new Date(now - 1000), now));
assert.ok(isRfidDeviceOnline(new Date(now - RFID_DEVICE_ONLINE_MS).toISOString(), now));
assert.ok(!isRfidDeviceOnline(new Date(now - RFID_DEVICE_ONLINE_MS - 1), now));
assert.ok(!isRfidDeviceOnline(null, now));

// ---------------------------------------------------------------------------
// 7. Kode pairing 6 digit & sanitasi IP/firmware
// ---------------------------------------------------------------------------
assert.equal(normalizeRfidPairCode('482910'), '482910');
assert.equal(normalizeRfidPairCode(' 482 910 '), '482910');
assert.equal(normalizeRfidPairCode(123456), '123456');
assert.equal(normalizeRfidPairCode('12345'), null);
assert.equal(normalizeRfidPairCode('12345a'), null);
assert.equal(sanitizeRfidIp('192.168.1.25'), '192.168.1.25');
assert.equal(sanitizeRfidIp('bad-ip'), null);
assert.equal(sanitizeRfidFirmware('2.1-http'), '2.1-http');

console.log('PASS: RFID UID normalization, ESP32 HTTP device contract, web-to-device messages, pairing code, and device token/online status.');
