import assert from 'node:assert/strict';
import {
  RFID_BROKER_PRESETS,
  buildEsp32MqttConfigSnippet,
  buildRfidResponsePayload,
  buildUniqueRfidTopics,
  deriveDeviceBroker,
  deriveRfidStatusTopic,
  hasBrokerPlaceholder,
  parseRfidStatusPayload,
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

// ---------------------------------------------------------------------------
// 5. Status alat, preset broker, dan potongan config.py untuk ESP32
// ---------------------------------------------------------------------------
assert.equal(deriveRfidStatusTopic('ypti/rfid/scan'), 'ypti/rfid/status');
assert.equal(deriveRfidStatusTopic('pabrik/rfid'), 'pabrik/rfid/status');
assert.deepEqual(
  parseRfidStatusPayload('{"online":true,"device_id":"ESP32-YPTI-01","ip":"192.168.1.20","mode":"checkin"}'),
  { online: true, deviceId: 'ESP32-YPTI-01', ip: '192.168.1.20', mode: 'checkin' }
);
assert.deepEqual(parseRfidStatusPayload('{"online":false,"device_id":"ESP32-YPTI-01"}'), {
  online: false,
  deviceId: 'ESP32-YPTI-01',
  ip: null,
  mode: null,
});
assert.equal(parseRfidStatusPayload('online'), null);
assert.equal(parseRfidStatusPayload('{"uid":"A3 4F 2B 11"}'), null);

for (const preset of RFID_BROKER_PRESETS) {
  assert.ok(isValidMqttWsUrl(preset.webUrl), `preset ${preset.id} harus URL ws/wss`);
}
assert.ok(hasBrokerPlaceholder('wss://ISI-CLUSTER.s1.eu.hivemq.cloud:8884/mqtt'));
assert.ok(!hasBrokerPlaceholder('wss://broker.hivemq.com:8884/mqtt'));

assert.deepEqual(deriveDeviceBroker('wss://broker.emqx.io:8084/mqtt'), { host: 'broker.emqx.io', port: 1883, ssl: false });
assert.deepEqual(deriveDeviceBroker('wss://abc123.s1.eu.hivemq.cloud:8884/mqtt'), {
  host: 'abc123.s1.eu.hivemq.cloud',
  port: 8883,
  ssl: true,
});
assert.deepEqual(deriveDeviceBroker('ws://192.168.1.100:9001'), { host: '192.168.1.100', port: 1883, ssl: false });
assert.equal(deriveDeviceBroker('http://broker.emqx.io'), null);

const unique = buildUniqueRfidTopics('3FA9C1d2');
assert.deepEqual(unique, { topicScan: 'ypti-3fa9c1/rfid/scan', topicResponse: 'ypti-3fa9c1/rfid/response' });
assert.ok(isValidMqttTopic(unique.topicScan) && isValidMqttTopic(unique.topicResponse));

const snippet = buildEsp32MqttConfigSnippet({
  url: 'wss://abc123.s1.eu.hivemq.cloud:8884/mqtt',
  topicScan: unique.topicScan,
  topicResponse: unique.topicResponse,
  username: 'ypti-alat',
});
assert.ok(snippet);
assert.ok(snippet.includes('MQTT_BROKER = "abc123.s1.eu.hivemq.cloud"'));
assert.ok(snippet.includes('MQTT_PORT = 8883') && snippet.includes('MQTT_SSL = True'));
assert.ok(snippet.includes('MQTT_USER = "ypti-alat"') && snippet.includes('MQTT_PASS = "ISI_PASSWORD_BROKER"'));
assert.ok(snippet.includes('MQTT_TOPIC_STATUS = b"ypti-3fa9c1/rfid/status"'));
const publicSnippet = buildEsp32MqttConfigSnippet({
  url: 'wss://broker.emqx.io:8084/mqtt',
  topicScan: 'ypti/rfid/scan',
  topicResponse: 'ypti/rfid/response',
});
assert.ok(publicSnippet?.includes('MQTT_USER = None') && publicSnippet.includes('MQTT_PASS = None'));
assert.equal(buildEsp32MqttConfigSnippet({ url: 'ftp://x', topicScan: 'a', topicResponse: 'b' }), null);
assert.equal(buildEsp32MqttConfigSnippet({ url: 'wss://x.io/mqtt', topicScan: 'a/#', topicResponse: 'b' }), null);

console.log('PASS: RFID UID normalization, ESP32 MQTT payload contract, device status, broker presets, and config.py snippet.');
