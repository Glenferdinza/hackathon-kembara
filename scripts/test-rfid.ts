import assert from 'node:assert/strict';
import {
  buildRfidResponsePayload,
  buildRfidSetModePayload,
  isRfidMode,
  isValidMqttTopic,
  isValidMqttWsUrl,
  normalizeRfidUid,
  parseRfidScanPayload,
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
assert.equal(toDeviceText('Pengembalian Selesai Tercatat'), 'Pengembalian Sel');
assert.equal(toDeviceText('Kondisi “Baik” ✓'), 'Kondisi Baik ');
assert.deepEqual(JSON.parse(buildRfidSetModePayload('checkin')), { set_mode: 'checkin' });
assert.ok(isRfidMode('checkout') && isRfidMode('checkin') && isRfidMode('register'));
assert.ok(!isRfidMode('CHECKOUT'));

// ---------------------------------------------------------------------------
// 4. Validasi konfigurasi broker & topic
// ---------------------------------------------------------------------------
assert.ok(isValidMqttWsUrl('wss://broker.emqx.io:8084/mqtt'));
assert.ok(isValidMqttWsUrl('ws://192.168.1.100:9001'));
assert.ok(!isValidMqttWsUrl('http://broker.emqx.io'));
assert.ok(!isValidMqttWsUrl('javascript:alert(1)'));
assert.ok(!isValidMqttWsUrl('broker.emqx.io:8084'));
assert.ok(isValidMqttTopic('ypti/rfid/scan'));
assert.ok(!isValidMqttTopic('ypti/#'));
assert.ok(!isValidMqttTopic('ypti/+/scan'));
assert.ok(!isValidMqttTopic('  '));

console.log('PASS: RFID UID normalization, ESP32 MQTT scan/response payload contract, and broker/topic validation.');
