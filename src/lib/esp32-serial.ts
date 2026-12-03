/**
 * Utilitas Web Serial untuk menghubungkan ESP32 MicroPython langsung ke halaman
 * Stasiun RFID (/rfid) lewat kabel USB (tanpa WiFi / MQTT), sekaligus mendukung
 * pembaruan firmware main.py dan pengaturan WiFi opsional via USB.
 */

import {
  isRfidMode,
  normalizeRfidUid,
  type RfidDeviceMessage,
  type RfidMode,
  type RfidScanEvent,
} from '@/lib/rfid';

export interface Esp32WifiNetwork {
  ssid: string;
  rssi: number;
}

export interface Esp32UsbSettings {
  ssid: string;
  password: string;
  server: string;
  token: string;
}

export type Esp32PortHandle = SerialPortLike;

interface SerialPortSignals {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: SerialPortSignals): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number }> }): Promise<SerialPortLike>;
}

function getSerialApi(): NavigatorSerialLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { serial?: NavigatorSerialLike };
  return nav.serial ?? null;
}

export function isWebSerialSupported(): boolean {
  return getSerialApi() !== null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class MicroPythonReplSession {
  private port: SerialPortLike;
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buffer = '';
  private readLoopDone = false;

  private constructor(
    port: SerialPortLike,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    writer: WritableStreamDefaultWriter<Uint8Array>
  ) {
    this.port = port;
    this.reader = reader;
    this.writer = writer;
    void this.pumpReads();
  }

  static async open(existingPort?: SerialPortLike | null): Promise<MicroPythonReplSession> {
    const serial = getSerialApi();
    if (!serial) {
      throw new Error('Browser ini tidak mendukung Web Serial. Gunakan Chrome atau Edge di laptop.');
    }
    let port = existingPort ?? null;
    if (port) {
      try {
        await port.open({ baudRate: 115200 });
      } catch {
        port = null;
      }
    }
    if (!port) {
      port = await serial.requestPort();
      try {
        await port.open({ baudRate: 115200 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/failed to open|already open|in use|access/i.test(msg)) {
          throw new Error('Port USB ESP32 sedang dipakai aplikasi lain. Tutup Thonny IDE terlebih dahulu lalu coba lagi.');
        }
        throw new Error('Gagal membuka port USB ESP32. Pastikan kabel data USB terpasang dengan benar.');
      }
    }

    if (port.setSignals) {
      try {
        await port.setSignals({ dataTerminalReady: false, requestToSend: false });
      } catch {
        // Sebagian adaptor USB-UART tidak mengizinkan setSignals.
      }
    }

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new Error('Port serial ESP32 tidak memiliki stream baca/tulis.');
    }

    const session = new MicroPythonReplSession(port, port.readable.getReader(), port.writable.getWriter());
    await session.enterRawRepl();
    return session;
  }

  static async openPortOnly(existingPort?: SerialPortLike | null): Promise<SerialPortLike> {
    const serial = getSerialApi();
    if (!serial) {
      throw new Error('Browser ini tidak mendukung Web Serial. Gunakan Chrome atau Edge di laptop.');
    }
    let port = existingPort ?? null;
    if (port) {
      try {
        await port.open({ baudRate: 115200 });
      } catch {
        port = null;
      }
    }
    if (!port) {
      port = await serial.requestPort();
      try {
        await port.open({ baudRate: 115200 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/failed to open|already open|in use|access/i.test(msg)) {
          throw new Error('Port USB ESP32 sedang dipakai aplikasi lain. Tutup Thonny IDE terlebih dahulu lalu coba lagi.');
        }
        throw new Error('Gagal membuka port USB ESP32. Pastikan kabel data USB terpasang dengan benar.');
      }
    }

    if (port.setSignals) {
      try {
        await port.setSignals({ dataTerminalReady: false, requestToSend: false });
      } catch {
        // Sebagian adaptor USB-UART tidak mengizinkan setSignals.
      }
    }

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new Error('Port serial ESP32 tidak memiliki stream baca/tulis.');
    }
    return port;
  }

  private async pumpReads(): Promise<void> {
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          this.buffer += decoder.decode(value, { stream: true });
          if (this.buffer.length > 16384) {
            this.buffer = this.buffer.slice(-8192);
          }
        }
      }
    } catch {
      // Terjadi saat reader dibatalkan atau ESP32 melakukan reset.
    } finally {
      this.readLoopDone = true;
    }
  }

  private async writeText(text: string): Promise<void> {
    await this.writer.write(encoder.encode(text));
  }

  private async waitFor(marker: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const idx = this.buffer.indexOf(marker);
      if (idx >= 0) {
        const consumed = this.buffer.slice(0, idx + marker.length);
        this.buffer = this.buffer.slice(idx + marker.length);
        return consumed;
      }
      if (this.readLoopDone) break;
      await sleep(25);
    }
    throw new Error('ESP32 tidak merespons mode MicroPython. Pastikan firmware MicroPython sudah terpasang dan cabut sementara pin MISO (GPIO 12) bila gagal boot.');
  }

  private async enterRawRepl(): Promise<void> {
    // Kirim Ctrl+C berulang untuk menghentikan main.py / setup_portal yang sedang berjalan.
    for (let attempt = 0; attempt < 6; attempt++) {
      this.buffer = '';
      await this.writeText('\r\x03\x03');
      try {
        await this.waitFor('>>>', 450);
        break;
      } catch (err) {
        if (attempt === 5) throw err;
      }
    }

    this.buffer = '';
    await this.writeText('\x01');
    await this.waitFor('raw REPL; CTRL-B to exit\r\n>', 1500);
  }

  async execRaw(pythonCode: string, timeoutMs = 8000): Promise<string> {
    this.buffer = '';
    await this.writeText(pythonCode);
    await this.writeText('\x04');

    await this.waitFor('OK', 2000);
    // Format Raw REPL: OK<stdout>\x04<stderr>\x04>
    const outPart = await this.waitFor('\x04', timeoutMs);
    const errPart = await this.waitFor('\x04>', 2000);
    const stdout = outPart.slice(0, -1);
    const stderr = errPart.slice(0, -2).trim();
    if (stderr) {
      throw new Error(`ESP32 error: ${stderr}`);
    }
    return stdout;
  }

  getPort(): SerialPortLike {
    return this.port;
  }

  async resetAndClose(): Promise<void> {
    try {
      this.buffer = '';
      await this.writeText('import machine\nmachine.reset()\n\x04');
      await sleep(120);
    } catch {
      // Reset langsung memutus koneksi UART pada beberapa board.
    } finally {
      await this.close();
    }
  }

  async close(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      // Abaikan
    }
    try {
      this.reader.releaseLock();
    } catch {
      // Abaikan
    }
    try {
      this.writer.releaseLock();
    } catch {
      // Abaikan
    }
    try {
      await this.port.close();
    } catch {
      // Abaikan
    }
  }
}

const SCAN_WIFI_PY = `
import network, ujson, time
try:
    network.country('ID')
except Exception:
    pass
sta = network.WLAN(network.STA_IF)
sta.active(True)
try:
    sta.disconnect()
except Exception:
    pass
time.sleep_ms(150)
found = {}
for net in sta.scan():
    raw = net[0]
    try:
        ssid = raw.decode('utf-8') if isinstance(raw, bytes) else str(raw or '')
    except Exception:
        ssid = ''
    rssi = net[3]
    if ssid and (ssid not in found or rssi > found[ssid]):
        found[ssid] = rssi
nets = [{'ssid': k, 'rssi': found[k]} for k in found]
nets.sort(key=lambda x: -x['rssi'])
print(ujson.dumps(nets[:20]))
`.trim();

/**
 * Memilih port USB ESP32, memindai WiFi 2.4 GHz sekitar alat, lalu mereset kembali agar alat tetap jalan normal.
 */
export async function scanEsp32WifiViaUsb(
  existingPort?: Esp32PortHandle | null
): Promise<{ networks: Esp32WifiNetwork[]; port: Esp32PortHandle }> {
  const session = await MicroPythonReplSession.open(existingPort);
  try {
    const stdout = await session.execRaw(SCAN_WIFI_PY, 10000);
    const line = stdout.trim().split(/\r?\n/).pop() || '[]';
    const parsed = JSON.parse(line) as unknown;
    const networks = Array.isArray(parsed)
      ? parsed.filter(
          (item): item is Esp32WifiNetwork =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as Esp32WifiNetwork).ssid === 'string' &&
            typeof (item as Esp32WifiNetwork).rssi === 'number'
        )
      : [];
    return { networks, port: session.getPort() };
  } finally {
    await session.resetAndClose();
  }
}

export async function writeEsp32SettingsViaUsb(
  settings: Esp32UsbSettings,
  existingPort?: Esp32PortHandle | null
): Promise<Esp32PortHandle> {
  const payloadBytes = encoder.encode(
    JSON.stringify({
      ssid: settings.ssid,
      password: settings.password,
      server: settings.server.replace(/\/+$/, ''),
      token: settings.token,
    })
  );
  const hexPayload = bytesToHex(payloadBytes);

  const writePy = [
    'import binascii',
    `raw = binascii.unhexlify('${hexPayload}')`,
    "with open('/settings.json', 'wb') as f:",
    '    f.write(raw)',
  ].join('\n');

  const session = await MicroPythonReplSession.open(existingPort);
  let resetStarted = false;
  try {
    await session.execRaw(writePy, 5000);
    resetStarted = true;
    await session.resetAndClose();
    return session.getPort();
  } finally {
    if (!resetStarted) {
      await session.close();
    }
  }
}

/**
 * Mengunggah main.py terbaru ke ESP32 langsung lewat Web Serial (tanpa perlu Thonny IDE).
 */
export async function uploadEsp32MainPyViaUsb(
  mainPySource: string,
  options?: { clearWifi?: boolean; existingPort?: Esp32PortHandle | null; onProgress?: (pct: number) => void }
): Promise<Esp32PortHandle> {
  return uploadEsp32FirmwareBundleViaUsb([{ path: '/main.py', content: mainPySource }], options);
}

/**
 * Mengunggah bundel firmware (/lib/*.py + /main.py) ke ESP32 langsung lewat Web Serial.
 * Memastikan papan ESP32 yang sebelumnya hanya memakai SmartTool-YPTI-RFID langsung lengkap.
 */
export async function uploadEsp32FirmwareBundleViaUsb(
  files: Array<{ path: string; content: string }>,
  options?: { clearWifi?: boolean; existingPort?: Esp32PortHandle | null; onProgress?: (pct: number) => void }
): Promise<Esp32PortHandle> {
  const chunkSize = 768;
  const encodedFiles = files.map((file) => {
    const bytes = encoder.encode(file.content);
    return {
      path: file.path,
      bytes,
      chunks: Math.max(1, Math.ceil(bytes.length / chunkSize)),
    };
  });
  const totalChunks = Math.max(1, encodedFiles.reduce((acc, f) => acc + f.chunks, 0));

  const session = await MicroPythonReplSession.open(options?.existingPort);
  let resetStarted = false;
  try {
    await session.execRaw(
      "import binascii, os\ntry:\n    os.mkdir('/lib')\nexcept OSError:\n    pass",
      3000
    );
    let doneChunks = 0;
    for (const file of encodedFiles) {
      for (let i = 0; i < file.chunks; i++) {
        const slice = file.bytes.subarray(i * chunkSize, (i + 1) * chunkSize);
        const hex = bytesToHex(slice);
        const mode = i === 0 ? 'wb' : 'ab';
        await session.execRaw(
          `with open('${file.path}', '${mode}') as f:\n    f.write(binascii.unhexlify('${hex}'))`,
          5000
        );
        doneChunks += 1;
        options?.onProgress?.(Math.round((doneChunks / totalChunks) * 100));
      }
    }
    if (options?.clearWifi) {
      await session.execRaw("with open('/settings.json', 'wb') as f:\n    f.write(b'{}')", 3000);
    }
    resetStarted = true;
    await session.resetAndClose();
    return session.getPort();
  } finally {
    if (!resetStarted) {
      await session.close();
    }
  }
}

export interface Esp32UsbDeviceInfo {
  deviceId: string;
  mode: RfidMode | null;
  firmware: string | null;
}

export interface Esp32UsbRfidCallbacks {
  onReady: (info: Esp32UsbDeviceInfo) => void;
  onScan: (event: RfidScanEvent) => void;
  onModeChange: (mode: RfidMode) => void;
  onDisconnect: (reason?: string) => void;
  onFirmwareNeedUpdate?: () => void;
}

const USB_RFID_PREFIX = 'YPTI_RFID:';

/**
 * Sesi komunikasi langsung ESP32 <-> Browser melalui kabel USB (Web Serial API).
 * Tidak membutuhkan WiFi, router, broker MQTT, maupun pairing token.
 */
export class Esp32UsbRfidSession {
  private port: SerialPortLike;
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private callbacks: Esp32UsbRfidCallbacks;
  private closed = false;
  private handshakeDone = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(port: SerialPortLike, callbacks: Esp32UsbRfidCallbacks) {
    this.port = port;
    this.callbacks = callbacks;
    this.reader = port.readable!.getReader();
    this.writer = port.writable!.getWriter();
  }

  static async connect(
    callbacks: Esp32UsbRfidCallbacks,
    existingPort?: Esp32PortHandle | null
  ): Promise<Esp32UsbRfidSession> {
    const port = await MicroPythonReplSession.openPortOnly(existingPort);
    const session = new Esp32UsbRfidSession(port, callbacks);
    session.start();
    return session;
  }

  getPort(): Esp32PortHandle {
    return this.port;
  }

  private start(): void {
    void this.readLoop();
    void this.sendRawCommand({ ping: true });
    const pingRetry1 = setTimeout(() => {
      if (!this.closed && !this.handshakeDone) {
        void this.sendRawCommand({ ping: true });
      }
    }, 900);
    const pingRetry2 = setTimeout(() => {
      if (!this.closed && !this.handshakeDone) {
        void this.sendRawCommand({ ping: true });
      }
    }, 1800);

    this.handshakeTimer = setTimeout(() => {
      clearTimeout(pingRetry1);
      clearTimeout(pingRetry2);
      if (!this.closed && !this.handshakeDone) {
        this.callbacks.onFirmwareNeedUpdate?.();
      }
    }, 3200);

    this.heartbeatTimer = setInterval(() => {
      if (!this.closed) {
        void this.sendRawCommand({ ping: true });
      }
    }, 5000);
  }

  private async readLoop(): Promise<void> {
    let buffer = '';
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (!value) continue;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx >= 0) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (line) {
            this.handleLine(line);
          }
          nlIdx = buffer.indexOf('\n');
        }
        if (buffer.length > 8192) {
          buffer = buffer.slice(-2048);
        }
      }
    } catch {
      if (!this.closed) {
        await this.cleanup('Kabel USB ESP32 tercabut atau port serial terputus.');
      }
      return;
    }

    if (!this.closed) {
      await this.cleanup('Koneksi USB ESP32 terputus.');
    }
  }

  private handleLine(line: string): void {
    const idx = line.indexOf(USB_RFID_PREFIX);
    if (idx < 0) {
      if (!this.handshakeDone && (line.includes('[SETUP]') || line.endsWith('>>>'))) {
        this.callbacks.onFirmwareNeedUpdate?.();
      }
      return;
    }

    const jsonText = line.slice(idx + USB_RFID_PREFIX.length).trim();
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(jsonText) as Record<string, unknown>;
    } catch {
      return;
    }

    const event = typeof payload.event === 'string' ? payload.event : '';
    const deviceId = typeof payload.deviceId === 'string' && payload.deviceId ? payload.deviceId : 'ESP32-YPTI-01';
    const mode = isRfidMode(payload.mode) ? payload.mode : null;
    const firmware = typeof payload.fw === 'string' ? payload.fw : null;

    if (event === 'hello' || event === 'pong') {
      this.handshakeDone = true;
      if (this.handshakeTimer) {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      this.callbacks.onReady({ deviceId, mode, firmware });
      return;
    }

    if (event === 'mode' && mode) {
      this.callbacks.onModeChange(mode);
      return;
    }

    if (event === 'scan') {
      this.handshakeDone = true;
      const uid = normalizeRfidUid(payload.uid);
      if (uid) {
        this.callbacks.onScan({ uid, mode, deviceId });
      }
    }
  }

  private sendRawCommand(payload: Record<string, unknown>): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    const line = `#YPTI_CMD:${JSON.stringify(payload)}\n`;
    const run = this.writeQueue.then(async () => {
      if (this.closed) return;
      await this.writer.write(encoder.encode(line));
    });
    this.writeQueue = run.catch(() => undefined);
    return run.then(
      () => true,
      () => false
    );
  }

  sendMessage(message: RfidDeviceMessage): Promise<boolean> {
    return this.sendRawCommand(message as unknown as Record<string, unknown>);
  }

  clearWifi(): Promise<boolean> {
    return this.sendRawCommand({ clear_wifi: true, ping: true });
  }

  async disconnect(): Promise<void> {
    if (this.closed) return;
    await this.sendRawCommand({ disconnect: true }).catch(() => undefined);
    await sleep(60);
    await this.cleanup();
  }

  private async cleanup(reason?: string): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    try {
      await this.reader.cancel();
    } catch {
      // Abaikan
    }
    try {
      this.reader.releaseLock();
    } catch {
      // Abaikan
    }
    try {
      this.writer.releaseLock();
    } catch {
      // Abaikan
    }
    try {
      await this.port.close();
    } catch {
      // Abaikan
    }
    this.callbacks.onDisconnect(reason);
  }
}
