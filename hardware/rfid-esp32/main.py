# ==============================================================================
# SMARTTOOL-CHECK YPTI - FIRMWARE MICROPYTHON (THONNY IDE)
# Hardware: Lolin32 Lite + MFRC522 + OLED 128x64 + I2C LCD 16x2 + 3 Button + Buzzer
#
# Alur koneksi utama (Mode USB Langsung - Tanpa WiFi & Tanpa MQTT):
#   Alat --kabel USB--> Browser Chrome/Edge (/rfid, Web Serial) <-> API Web
# Alur cadangan opsional (bila WiFi pabrik disetel lewat tahan tombol Reset 3 detik):
#   Alat --WiFi pabrik--> internet --HTTPS--> API web (POST /api/rfid/device)
# ==============================================================================

import sys
sys.path.append("/lib")

from machine import Pin, SPI, I2C, PWM
import time
import network
import ujson
import gc

try:
    import uselect
    _usb_poll = uselect.poll()
    _usb_poll.register(sys.stdin, uselect.POLLIN)
except Exception:
    _usb_poll = None

from mfrc522 import MFRC522
from i2c_lcd import I2cLcd
from ssd1306 import SSD1306_I2C
import config

try:
    import http_client
except ImportError:
    http_client = None

try:
    import setup_portal
except ImportError:
    setup_portal = None

FW_VERSION = "2.3-usb"

# ==============================================================================
# INISIALISASI HARDWARE (SESUAI RANGKAIAN)
# ==============================================================================
i2c = I2C(0, sda=Pin(config.PIN_I2C_SDA), scl=Pin(config.PIN_I2C_SCL), freq=config.I2C_FREQ)

try:
    lcd = I2cLcd(i2c, config.LCD_ADDR, 2, 16)
except Exception as e:
    lcd = None
    print("[WARN] LCD I2C tidak terdeteksi:", e)

try:
    oled = SSD1306_I2C(128, 64, i2c)
except Exception as e:
    oled = None
    print("[WARN] OLED SSD1306 tidak terdeteksi:", e)

btn_mode = Pin(config.PIN_BTN_MODE, Pin.IN, Pin.PULL_UP)
btn_mute = Pin(config.PIN_BTN_MUTE, Pin.IN, Pin.PULL_UP)
btn_reset = Pin(config.PIN_BTN_RESET, Pin.IN, Pin.PULL_UP)

spi = SPI(
    2,
    baudrate=1000000,
    polarity=0,
    phase=0,
    sck=Pin(config.PIN_SPI_SCK),
    mosi=Pin(config.PIN_SPI_MOSI),
    miso=Pin(config.PIN_SPI_MISO),
)
rfid = MFRC522(spi=spi, gpioRst=config.PIN_RFID_RST, gpioCs=config.PIN_RFID_CS)

buzzer = PWM(Pin(config.PIN_BUZZER))
buzzer.duty(0)

# ==============================================================================
# VARIABEL STATUS
# ==============================================================================
MODES = ["checkout", "checkin", "register"]
MODE_LABELS = {
    "checkout": "CHECK-OUT",
    "checkin": "CHECK-IN",
    "register": "REGISTER",
}
mode_idx = 0
mute_buzzer = False

settings = setup_portal.load_settings() if setup_portal else {}
wifi_ok = False
server_ok = False
token_rejected = False
device_ip = ""

usb_active = False
usb_last_rx_ms = 0
usb_rx_buf = ""
USB_ACTIVE_TTL_MS = 15000

last_uid = ""
last_seen_ms = 0
# Tag yang sama baru dikirim ulang setelah diangkat dari pembaca selama >= TAG_GONE_MS.
TAG_GONE_MS = 1500

# Menunggu balasan web setelah tap; bila lewat batas, LCD memberi tahu web tidak merespons.
awaiting_uid = ""
awaiting_since_ms = 0
RESPONSE_TIMEOUT_MS = 10000

# Polling server: cepat setelah tap (admin sedang mengisi form di web), lambat saat diam.
last_tap_ms = 0
last_poll_ms = 0
POLL_FAST_MS = 1000
POLL_IDLE_MS = 3000
POLL_ERROR_MS = 5000
POLL_TOKEN_REJECTED_MS = 15000
FAST_WINDOW_MS = 120000
HTTP_TIMEOUT_S = 8

last_retry_ms = 0
RETRY_WIFI_MS = 15000
WIFI_WAIT_S = 20
LONG_PRESS_MS = 3000
last_wifi_lcd = "WiFi Gagal"
last_wifi_error = ""

last_btn_ms = {"mode": 0, "mute": 0, "reset": 0}
DEBOUNCE_MS = 250

last_status_line1 = "Siap Scan RFID"
last_status_line2 = "Tap Kartu..."


def get_server_url():
    return (settings.get("server") or getattr(config, "DEFAULT_SERVER_URL", "") or "").strip().rstrip("/")


# ==============================================================================
# HELPER DISPLAY & BUZZER
# ==============================================================================
def beep(freq=3500, dur_ms=100):
    if mute_buzzer:
        return
    buzzer.freq(freq)
    buzzer.duty(250)
    time.sleep_ms(dur_ms)
    buzzer.duty(0)


def beep_ok():
    beep(3800, 140)


def beep_fail():
    beep(1800, 100)
    time.sleep_ms(80)
    beep(1400, 180)


def lcd_show(line1="", line2=""):
    if not lcd:
        return
    lcd.clear()
    lcd.move_to(0, 0)
    lcd.putstr(str(line1)[:16])
    lcd.move_to(0, 1)
    lcd.putstr(str(line2)[:16])


def oled_draw_center(text, y):
    if not oled:
        return
    t = str(text)[:16]
    x = max(0, (128 - len(t) * 8) // 2)
    oled.text(t, x, y)


def oled_update(line1="", line2=""):
    if not oled:
        return
    oled.fill(0)
    oled_draw_center("YPTI SMART-TOOL", 0)
    oled.hline(0, 11, 128, 1)

    mode_str = "MODE: " + MODE_LABELS[MODES[mode_idx]]
    oled_draw_center(mode_str, 16)

    if usb_active:
        net_str = "USB:OK"
    elif server_ok:
        net_str = "SERVER:OK"
    elif wifi_ok:
        net_str = "WIFI:OK"
    elif not setup_portal or not setup_portal.settings_ready(settings):
        net_str = "USB:SIAP"
    else:
        net_str = "OFFLINE"
    if mute_buzzer:
        net_str += " [MUTE]"
    oled_draw_center(net_str, 28)

    oled.hline(0, 39, 128, 1)
    oled_draw_center(line1, 43)
    oled_draw_center(line2, 54)
    oled.show()


# ==============================================================================
# WIFI
# ==============================================================================
def show_both(line1, line2):
    lcd_show(line1, line2)
    oled_update(line1, line2)


def set_status(line1, line2):
    global last_status_line1, last_status_line2
    last_status_line1 = line1
    last_status_line2 = line2
    show_both(line1, line2)


def _describe_wifi_fail(ssid, status):
    if status == getattr(network, "STAT_NO_AP_FOUND", 201) or status == 201:
        return (
            "SSID Tdk Ketemu",
            "Gagal konek ke \"%s\" (kode 201: SSID tidak ditemukan oleh ESP32). Pastikan WiFi/hotspot memakai 2.4 GHz (bukan 5 GHz), tidak disembunyikan, dan dekat dengan alat." % ssid,
        )
    if status == getattr(network, "STAT_WRONG_PASSWORD", 202) or status == 202:
        return (
            "Sandi/WPA3 Tolak",
            "Gagal konek ke \"%s\" (kode 202: sandi ditolak). Periksa sandi WiFi, atau ubah keamanan hotspot/router ke WPA2-PSK (jangan WPA3-only)." % ssid,
        )
    if status in (200, 203, 204):
        return (
            "Gagal Handshake",
            "Gagal konek ke \"%s\" (kode %d: autentikasi/asosiasi gagal). Pastikan hotspot memakai 2.4 GHz dan mode keamanan WPA2-PSK." % (ssid, status),
        )
    return (
        "WiFi Gagal (%s)" % status,
        "Gagal konek ke \"%s\" (kode %s). Pastikan WiFi 2.4 GHz, sandi benar, dan router memberi IP (DHCP)." % (ssid, status),
    )


def connect_wifi(wait_s=WIFI_WAIT_S, interactive=True):
    global wifi_ok, device_ip, last_wifi_lcd, last_wifi_error
    try:
        network.WLAN(network.AP_IF).active(False)
    except Exception:
        pass
    try:
        network.country("ID")
    except Exception:
        pass

    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if wlan.isconnected():
        wifi_ok = True
        device_ip = wlan.ifconfig()[0]
        last_wifi_error = ""
        return True

    ssid = settings.get("ssid", "")
    password = settings.get("password", "")
    if interactive:
        show_both("Connecting WiFi", ssid[:16])

    try:
        wlan.disconnect()
    except Exception:
        pass
    try:
        wlan.active(False)
        time.sleep_ms(200)
        wlan.active(True)
        if hasattr(wlan, "PM_NONE"):
            wlan.config(pm=wlan.PM_NONE)
    except Exception:
        pass

    try:
        if password:
            wlan.connect(ssid, password)
        else:
            wlan.connect(ssid)
    except Exception as e:
        print("[ERR] WiFi connect:", e)
        wifi_ok = False
        last_wifi_lcd = "Err WiFi Connect"
        last_wifi_error = "Gagal memulai koneksi ke \"%s\": %s" % (ssid, e)
        return False

    t = wait_s
    last_st = None
    while not wlan.isconnected() and t > 0:
        last_st = wlan.status()
        elapsed = wait_s - t
        # Sandi ditolak langsung berhenti; NO_AP / ASSOC tunggu minimal 5 detik agar driver sempat mencoba
        if last_st == 202 and elapsed >= 2:
            break
        if last_st in (200, 201, 203, 204) and elapsed >= 6:
            break
        if interactive:
            lcd_show(ssid[:16], "Tunggu {}s".format(t))
        time.sleep(1)
        t -= 1

    wifi_ok = wlan.isconnected()
    if wifi_ok:
        device_ip = wlan.ifconfig()[0]
        last_wifi_error = ""
        print("[OK] WiFi", ssid, "IP:", device_ip)
        if interactive:
            show_both("WiFi Connected", device_ip)
            time.sleep(1)
    else:
        st = wlan.status()
        last_wifi_lcd, last_wifi_error = _describe_wifi_fail(ssid, st)
        print("[ERR] WiFi gagal:", ssid, "status=", st)
    return wifi_ok


def wifi_connected():
    return network.WLAN(network.STA_IF).isconnected()


# ==============================================================================
# PAIRING OTOMATIS 6 DIGIT
# ==============================================================================
def _wait_step_ms(total_ms):
    """Tidur bertahap sambil memantau tombol Reset."""
    elapsed = 0
    while elapsed < total_ms:
        if pressed(btn_reset, "reset"):
            if held_long(btn_reset):
                open_setup("Diminta tombol")
            return True
        time.sleep_ms(50)
        elapsed += 50
    return False


def ensure_server_and_token():
    """Memastikan alamat server dan token tersedia sebelum masuk loop scan RFID."""
    global settings, token_rejected
    while True:
        if not wifi_connected():
            if not connect_wifi():
                show_both(last_wifi_lcd, settings.get("ssid", "")[:16])
                beep_fail()
                time.sleep(2)
                open_setup(last_wifi_lcd, last_wifi_error)

        server_url = get_server_url()
        if not server_url:
            res = setup_portal.run_server_config_lan(
                config, show_both, settings.get("ssid", ""), device_ip, btn_reset, held_long
            )
            if res == "OPEN_WIFI_SETUP":
                open_setup("Diminta tombol")
            elif isinstance(res, dict):
                settings = res
            continue

        if settings.get("token"):
            return

        # Belum punya token -> minta kode pairing 6 digit dari server
        show_both("Minta Kode Web", "Mohon tunggu...")
        gc.collect()
        pair_code = ""
        claim_secret = ""
        last_http = 0
        try:
            status, payload = http_client.request(
                "POST",
                server_url + "/api/rfid/device",
                ujson.dumps({
                    "action": "pair_start",
                    "deviceId": config.DEVICE_ID,
                    "ip": device_ip,
                    "fw": FW_VERSION,
                }),
                {"Content-Type": "application/json"},
                HTTP_TIMEOUT_S,
            )
            last_http = status
            if status == 200:
                data = ujson.loads(payload)
                pair_code = data.get("pair_code", "")
                claim_secret = data.get("claim_secret", "")
            else:
                print("[PAIR] HTTP", status, payload[:120])
        except Exception as e:
            print("[PAIR] Gagal:", e)
        finally:
            gc.collect()

        if not pair_code or not claim_secret:
            if last_http:
                show_both("Server HTTP %d" % last_http, "Cek Deploy/URL")
            else:
                show_both("Server Gagal", "Cek alamat web")
            beep_fail()
            _wait_step_ms(4000)
            continue

        beep_ok()
        show_both("Kode Web: " + pair_code, "Buka menu RFID")
        print("[PAIR] Kode pairing:", pair_code)

        # Polling sampai admin memasukkan kode 6 digit di menu Stasiun RFID
        while True:
            if _wait_step_ms(2000):
                break  # Tombol reset ditekan -> minta kode baru
            if not wifi_connected():
                break

            gc.collect()
            try:
                status, payload = http_client.request(
                    "POST",
                    server_url + "/api/rfid/device",
                    ujson.dumps({
                        "action": "pair_poll",
                        "pair_code": pair_code,
                        "claim_secret": claim_secret,
                        "ip": device_ip,
                        "fw": FW_VERSION,
                    }),
                    {"Content-Type": "application/json"},
                    HTTP_TIMEOUT_S,
                )
                if status == 200:
                    data = ujson.loads(payload)
                    if data.get("paired") and data.get("token"):
                        settings["server"] = server_url
                        settings["token"] = data["token"]
                        setup_portal.save_settings(settings)
                        token_rejected = False
                        beep_ok()
                        show_both("Terhubung Web!", "Siap Scan RFID")
                        time.sleep(1)
                        return
                elif status == 410:
                    break  # Kode kedaluwarsa, buat kode baru
            except Exception as e:
                print("[PAIR] Poll:", e)
            finally:
                gc.collect()


# ==============================================================================
# USB SERIAL LANGSUNG (WEB SERIAL TANPA WIFI)
# ==============================================================================
def usb_emit(obj):
    try:
        print("YPTI_RFID:" + ujson.dumps(obj))
    except Exception as e:
        print("[ERR] USB emit:", e)


def _handle_usb_line(line):
    global usb_active, usb_last_rx_ms, awaiting_uid, settings, wifi_ok, server_ok, token_rejected
    text = line.strip()
    if text.startswith("#"):
        text = text[1:].strip()
    if text.startswith("YPTI_CMD:"):
        text = text[9:].strip()
    if not text.startswith("{"):
        return

    try:
        data = ujson.loads(text)
    except Exception:
        return
    if not isinstance(data, dict):
        return

    if data.get("disconnect"):
        usb_active = False
        awaiting_uid = ""
        set_status("USB Terputus", "Siap Scan RFID")
        return

    was_active = usb_active
    usb_active = True
    usb_last_rx_ms = time.ticks_ms()

    if data.get("clear_wifi"):
        settings = {}
        if setup_portal:
            setup_portal.save_settings(settings)
        wifi_ok = False
        server_ok = False
        token_rejected = False
        usb_emit({"event": "wifi_cleared"})

    if data.get("ping"):
        if "set_mode" in data:
            handle_message({"set_mode": data["set_mode"]})
        elif not was_active and not awaiting_uid:
            beep(3600, 60)
            set_status("USB Terhubung", MODE_LABELS[MODES[mode_idx]])
        usb_emit({
            "event": "pong",
            "deviceId": config.DEVICE_ID,
            "mode": MODES[mode_idx],
            "fw": FW_VERSION,
        })
        return

    handle_message(data)


def poll_usb_commands():
    global usb_rx_buf
    if not _usb_poll:
        return
    steps = 0
    while steps < 256 and _usb_poll.poll(0):
        steps += 1
        ch = sys.stdin.read(1)
        if not ch:
            break
        if ch == "\n" or ch == "\r":
            line = usb_rx_buf
            usb_rx_buf = ""
            if line:
                _handle_usb_line(line)
        else:
            if len(usb_rx_buf) < 512:
                usb_rx_buf += ch


# ==============================================================================
# SERVER (HTTPS)
# ==============================================================================
def handle_message(data):
    global mode_idx, awaiting_uid
    if not isinstance(data, dict):
        return

    # Perintah ganti mode dari Web
    if "set_mode" in data:
        new_mode = data["set_mode"]
        if new_mode in MODES and MODES.index(new_mode) != mode_idx:
            mode_idx = MODES.index(new_mode)
            beep(3000, 60)
            set_status("Mode diubah Web", MODE_LABELS[new_mode])
        return

    # Balasan hasil tap dari Web. Balasan untuk tag lain (mis. tap simulasi di web) diabaikan.
    uid = data.get("uid", "")
    if uid and last_uid and uid != last_uid:
        return
    ok = data.get("ok", False)
    tool_code = data.get("tool", "")
    resp_msg = data.get("msg", "")
    awaiting_uid = ""

    if data.get("pending"):
        beep(3000, 40)  # web sudah menerima tap; admin melengkapi form
    elif ok:
        beep_ok()
    else:
        beep_fail()

    set_status(
        tool_code[:16] if tool_code else "Info Web",
        resp_msg[:16] if resp_msg else ("OK" if ok else "Gagal"),
    )


def call_server(scan_uid=None):
    """Kirim heartbeat (+ tap bila ada) dan terima pesan antrean dari web. True bila berhasil."""
    global server_ok, token_rejected, wifi_ok
    if not wifi_connected():
        wifi_ok = False
        server_ok = False
        return False

    server_url = get_server_url()
    token = settings.get("token", "")
    if not server_url or not token:
        server_ok = False
        return False

    body = {"mode": MODES[mode_idx], "ip": device_ip, "fw": FW_VERSION}
    if scan_uid:
        body["scan"] = {"uid": scan_uid}

    gc.collect()
    try:
        status, payload = http_client.request(
            "POST",
            server_url + "/api/rfid/device",
            ujson.dumps(body),
            {"Content-Type": "application/json", "Authorization": "Bearer " + token},
            HTTP_TIMEOUT_S,
        )
    except Exception as e:
        print("[ERR] Server:", e)
        server_ok = False
        return False
    finally:
        gc.collect()

    if status == 401:
        server_ok = False
        if not token_rejected:
            token_rejected = True
            beep_fail()
            set_status("Token ditolak", "Reset: Pair Ulang")
        return False
    if status != 200:
        print("[ERR] Server HTTP", status, payload[:120])
        server_ok = False
        return False

    token_rejected = False
    server_ok = True
    try:
        data = ujson.loads(payload)
    except Exception as e:
        print("[ERR] JSON server:", e)
        return True
    for msg in data.get("messages", []):
        print("[RX]", msg)
        handle_message(msg)
    return True


def poll_interval():
    if token_rejected:
        return POLL_TOKEN_REJECTED_MS
    if not server_ok:
        return POLL_ERROR_MS
    if awaiting_uid or time.ticks_diff(time.ticks_ms(), last_tap_ms) < FAST_WINDOW_MS:
        return POLL_FAST_MS
    return POLL_IDLE_MS


# ==============================================================================
# BUTTON HANDLER
# ==============================================================================
def pressed(pin_obj, key):
    now = time.ticks_ms()
    if pin_obj.value() == 0:
        if time.ticks_diff(now, last_btn_ms[key]) > DEBOUNCE_MS:
            last_btn_ms[key] = now
            return True
    return False


def held_long(pin_obj):
    """Dipanggil setelah tombol ditekan. True bila ditahan >= LONG_PRESS_MS."""
    start = time.ticks_ms()
    shown = False
    while pin_obj.value() == 0:
        held = time.ticks_diff(time.ticks_ms(), start)
        if held > 700 and not shown:
            shown = True
            show_both("Tahan 3 detik", "utk WiFi Setup")
        if held >= LONG_PRESS_MS:
            return True
        time.sleep_ms(30)
    return False


def open_setup(reason, initial_error=""):
    if not setup_portal:
        beep_fail()
        set_status("Mode USB Saja", "Tanpa WiFi Portal")
        return
    beep(2500, 200)
    try:
        setup_portal.run(config, show_both, reason, initial_error)  # berakhir dengan machine.reset()
    except TypeError:
        setup_portal.run(config, show_both, reason)


# ==============================================================================
# MAIN LOOP
# ==============================================================================
def main():
    global mode_idx, mute_buzzer, last_uid, last_seen_ms, token_rejected, usb_active
    global awaiting_uid, awaiting_since_ms, last_tap_ms, last_poll_ms, last_retry_ms

    show_both("SmartTool YPTI", "Init System...")
    beep_ok()
    time.sleep(0.5)

    # Hanya buka portal WiFi bila tombol Reset ditahan 3 detik saat menyala.
    # Secara bawaan alat langsung masuk mode USB Serial tanpa memaksa koneksi WiFi.
    if btn_reset.value() == 0 and held_long(btn_reset):
        open_setup("Diminta tombol")

    if setup_portal and http_client and setup_portal.settings_ready(settings):
        if connect_wifi(wait_s=10):
            if get_server_url() and settings.get("token"):
                if call_server():
                    show_both("Server OK", MODE_LABELS[MODES[mode_idx]])
                    time.sleep(0.8)
        else:
            show_both("Mode USB Siap", "WiFi Tdk Aktif")
            time.sleep(0.8)

    last_poll_ms = time.ticks_ms()
    last_retry_ms = time.ticks_ms()

    usb_emit({
        "event": "hello",
        "deviceId": config.DEVICE_ID,
        "mode": MODES[mode_idx],
        "fw": FW_VERSION,
    })

    if not token_rejected:
        set_status("Siap Scan RFID", "Tap Kartu...")
        lcd_show(MODE_LABELS[MODES[mode_idx]], "Tap Kartu RFID")
    last_oled_refresh = time.ticks_ms()

    while True:
        poll_usb_commands()
        now_loop = time.ticks_ms()
        if usb_active and time.ticks_diff(now_loop, usb_last_rx_ms) > USB_ACTIVE_TTL_MS:
            usb_active = False

        # 1. Tombol 1 (Pin 14): Ganti Mode
        if pressed(btn_mode, "mode"):
            mode_idx = (mode_idx + 1) % len(MODES)
            beep(3200, 70)
            m_label = MODE_LABELS[MODES[mode_idx]]
            set_status("Mode Aktif:", m_label)
            lcd_show("Mode: " + m_label, "Tap Kartu RFID")
            usb_emit({
                "event": "mode",
                "mode": MODES[mode_idx],
                "deviceId": config.DEVICE_ID,
            })
            if not usb_active and server_ok:
                call_server()
            last_poll_ms = time.ticks_ms()

        # 2. Tombol 2 (Pin 27): Mute / Unmute Buzzer
        if pressed(btn_mute, "mute"):
            mute_buzzer = not mute_buzzer
            if not mute_buzzer:
                beep(3500, 70)
            status_txt = "Buzzer: MUTE" if mute_buzzer else "Buzzer: ON"
            lcd_show(MODE_LABELS[MODES[mode_idx]], status_txt)
            oled_update(status_txt, "Tap Kartu...")

        # 3. Tombol 3 (Pin 26): tekan = segarkan USB / sambung ulang WiFi; tahan 3 detik = WiFi setup
        if pressed(btn_reset, "reset"):
            if held_long(btn_reset):
                open_setup("Diminta tombol")
            beep(2500, 90)
            awaiting_uid = ""
            if usb_active or not setup_portal or not http_client or not setup_portal.settings_ready(settings):
                usb_emit({
                    "event": "hello",
                    "deviceId": config.DEVICE_ID,
                    "mode": MODES[mode_idx],
                    "fw": FW_VERSION,
                })
                set_status("Siap Scan RFID", "Tap Kartu...")
            elif token_rejected:
                settings["token"] = ""
                setup_portal.save_settings(settings)
                token_rejected = False
                ensure_server_and_token()
            else:
                connect_wifi()
                if call_server():
                    set_status("Server OK", MODE_LABELS[MODES[mode_idx]])
                elif not token_rejected:
                    set_status("Server Gagal", "Cek WiFi/alamat")
            last_poll_ms = time.ticks_ms()
            last_retry_ms = time.ticks_ms()

        # 4 & 5. Jalur WiFi cadangan hanya aktif bila USB tidak sedang terhubung & WiFi disetel
        if not usb_active and setup_portal and http_client and setup_portal.settings_ready(settings):
            if not wifi_connected() and time.ticks_diff(time.ticks_ms(), last_retry_ms) > RETRY_WIFI_MS:
                print("[INFO] WiFi putus, sambung ulang...")
                set_status("WiFi putus", "Sambung ulang..")
                connect_wifi(5, interactive=False)
                last_retry_ms = time.ticks_ms()

            if wifi_connected() and get_server_url() and settings.get("token"):
                if time.ticks_diff(time.ticks_ms(), last_poll_ms) > poll_interval():
                    was_ok = server_ok
                    call_server()
                    last_poll_ms = time.ticks_ms()
                    if was_ok and not server_ok and not token_rejected:
                        set_status("Server putus", "Coba lagi...")
                    elif not was_ok and server_ok and not awaiting_uid:
                        set_status("Server OK", "Tap Kartu...")

        # 6. Web tidak membalas tap (halaman Stasiun RFID tidak dibuka / USB belum dihubungkan)
        wait_limit_ms = RESPONSE_TIMEOUT_MS if (usb_active or server_ok) else 4000
        if awaiting_uid and time.ticks_diff(time.ticks_ms(), awaiting_since_ms) > wait_limit_ms:
            awaiting_uid = ""
            beep_fail()
            if usb_active or server_ok:
                set_status("Web tdk respon", "Buka menu RFID")
            else:
                set_status("Hubungkan USB", "di menu RFID")

        # 7. Scan Kartu RFID MFRC522 (UID lengkap 4/7/10 byte, fallback anticoll 4 byte bila driver lama)
        stat, _ = rfid.request(rfid.REQIDL)
        if stat == rfid.OK:
            if hasattr(rfid, "read_uid"):
                stat2, uid = rfid.read_uid()
            else:
                stat2, uid = rfid.anticoll()
                if stat2 == rfid.OK and uid:
                    uid = uid[:4]
            if stat2 == rfid.OK and uid:
                uid_str = " ".join("%02X" % b for b in uid)
                uid_disp = uid_str if len(uid_str) <= 16 else uid_str.replace(" ", "")
                now = time.ticks_ms()
                is_new_tap = uid_str != last_uid or time.ticks_diff(now, last_seen_ms) > TAG_GONE_MS
                last_seen_ms = now
                if is_new_tap:
                    last_uid = uid_str
                    last_tap_ms = now
                    beep(4000, 60)
                    usb_emit({
                        "event": "scan",
                        "uid": uid_str,
                        "mode": MODES[mode_idx],
                        "deviceId": config.DEVICE_ID,
                    })
                    if usb_active:
                        awaiting_uid = uid_str
                        awaiting_since_ms = time.ticks_ms()
                        set_status(uid_disp, "Tunggu Web...")
                    elif server_ok:
                        set_status(uid_disp, "Kirim ke Web...")
                        if call_server(uid_str):
                            awaiting_uid = uid_str
                            awaiting_since_ms = time.ticks_ms()
                            if last_status_line2 == "Kirim ke Web...":
                                set_status(uid_disp, "Tunggu Web...")
                        else:
                            awaiting_uid = ""
                            beep_fail()
                            if not token_rejected:
                                set_status(uid_disp, "Gagal kirim")
                        last_poll_ms = time.ticks_ms()
                    else:
                        awaiting_uid = uid_str
                        awaiting_since_ms = time.ticks_ms()
                        set_status(uid_disp, "Kirim via USB...")
                    # Waktu kirim ikut dihitung sebagai waktu tag menempel
                    last_seen_ms = time.ticks_ms()

        poll_usb_commands()

        # Refresh OLED periodik tiap 1 detik
        if time.ticks_diff(time.ticks_ms(), last_oled_refresh) > 1000:
            last_oled_refresh = time.ticks_ms()
            oled_update(last_status_line1, last_status_line2)

        time.sleep_ms(40)


try:
    main()
except KeyboardInterrupt:
    print("Program dihentikan oleh user")
    lcd_show("Program Stop", "")
except Exception as e:
    print("Fatal Error:", e)
    lcd_show("Error!", str(e)[:16])
    time.sleep(5)
    import machine
    machine.reset()
