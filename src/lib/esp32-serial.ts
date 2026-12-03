/**
 * Utilitas Web Serial untuk menyetel WiFi dan token ESP32 MicroPython langsung dari
 * halaman Stasiun RFID (/rfid) lewat kabel USB, tanpa melalui captive portal WiFi.
 */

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
