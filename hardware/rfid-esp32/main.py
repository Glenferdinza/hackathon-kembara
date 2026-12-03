# ==============================================================================
# SMARTTOOL-CHECK YPTI - FIRMWARE MICROPYTHON (THONNY IDE)
# Hardware: Lolin32 Lite + MFRC522 + OLED 128x64 + I2C LCD 16x2 + 3 Button + Buzzer
#
# Alur koneksi (tanpa broker MQTT):
#   Alat --WiFi pabrik--> internet --HTTPS--> API web (POST /api/rfid/device, token alat)
#   Halaman Stasiun RFID di web membaca tap dari server dan mengantre balasan untuk alat.
# WiFi pabrik, alamat server, dan token diisi lewat WiFi setup yang dipancarkan alat
# (lihat lib/setup_portal.py dan README.md).
# ==============================================================================

import sys
sys.path.append("/lib")

from machine import Pin, SPI, I2C, PWM
import time
import network
import ujson
import gc

from mfrc522 import MFRC522
from i2c_lcd import I2cLcd
from ssd1306 import SSD1306_I2C
import config
import http_client
import setup_portal

FW_VERSION = "2.0-http"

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

settings = setup_portal.load_settings()
wifi_ok = False
server_ok = False
token_rejected = False
device_ip = ""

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
WIFI_WAIT_S = 15
LONG_PRESS_MS = 3000

last_btn_ms = {"mode": 0, "mute": 0, "reset": 0}
DEBOUNCE_MS = 250

last_status_line1 = "Siap Scan RFID"
last_status_line2 = "Tap Kartu..."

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

    net_str = "SERVER:OK" if server_ok else ("WIFI:OK" if wifi_ok else "OFFLINE")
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


def connect_wifi(wait_s=WIFI_WAIT_S, interactive=True):
    global wifi_ok, device_ip
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if wlan.isconnected():
        wifi_ok = True
        device_ip = wlan.ifconfig()[0]
        return True

    ssid = settings.get("ssid", "")
    if interactive:
        show_both("Connecting WiFi", ssid[:16])
    try:
        wlan.disconnect()
    except Exception:
        pass
    try:
        wlan.connect(ssid, settings.get("password", ""))
    except Exception as e:
        print("[ERR] WiFi connect:", e)
        wifi_ok = False
        return False

    t = wait_s
    while not wlan.isconnected() and t > 0:
        if interactive:
            lcd_show(ssid[:16], "Tunggu {}s".format(t))
        time.sleep(1)
        t -= 1

    wifi_ok = wlan.isconnected()
    if wifi_ok:
        device_ip = wlan.ifconfig()[0]
        print("[OK] WiFi", ssid, "IP:", device_ip)
        if interactive:
            show_both("WiFi Connected", device_ip)
            time.sleep(1)
    else:
        print("[ERR] WiFi gagal:", ssid)
    return wifi_ok


def wifi_connected():
    return network.WLAN(network.STA_IF).isconnected()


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

    body = {"mode": MODES[mode_idx], "ip": device_ip, "fw": FW_VERSION}
    if scan_uid:
        body["scan"] = {"uid": scan_uid}

    gc.collect()
    try:
        status, payload = http_client.request(
            "POST",
            settings["server"] + "/api/rfid/device",
            ujson.dumps(body),
            {"Content-Type": "application/json", "Authorization": "Bearer " + settings["token"]},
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
            set_status("Token ditolak", "Setup ulang alat")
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


def open_setup(reason):
    beep(2500, 200)
    setup_portal.run(config, show_both, reason)  # berakhir dengan machine.reset()


# ==============================================================================
# MAIN LOOP
# ==============================================================================
def main():
    global mode_idx, mute_buzzer, last_uid, last_seen_ms
    global awaiting_uid, awaiting_since_ms, last_tap_ms, last_poll_ms, last_retry_ms

    show_both("SmartTool YPTI", "Init System...")
    beep_ok()
    time.sleep(0.8)

    # Belum disetel, atau tombol Reconnect ditahan saat menyala -> WiFi setup
    if not setup_portal.settings_ready(settings):
        open_setup("Belum disetel")
    if btn_reset.value() == 0 and held_long(btn_reset):
        open_setup("Diminta tombol")

    if not connect_wifi():
        show_both("WiFi Gagal", settings.get("ssid", "")[:16])
        beep_fail()
        time.sleep(2)
        open_setup("WiFi gagal")

    show_both("Hubungi Server", "Mohon tunggu")
    if call_server():
        show_both("Server OK", MODE_LABELS[MODES[mode_idx]])
        time.sleep(1)
    elif not token_rejected:
        show_both("Server Gagal", "Cek alamat web")
        time.sleep(2)
    last_poll_ms = time.ticks_ms()
    last_retry_ms = time.ticks_ms()

    if not token_rejected:
        set_status("Siap Scan RFID", "Tap Kartu...")
        lcd_show(MODE_LABELS[MODES[mode_idx]], "Tap Kartu RFID")
    last_oled_refresh = time.ticks_ms()

    while True:
        # 1. Tombol 1 (Pin 14): Ganti Mode
        if pressed(btn_mode, "mode"):
            mode_idx = (mode_idx + 1) % len(MODES)
            beep(3200, 70)
            m_label = MODE_LABELS[MODES[mode_idx]]
            set_status("Mode Aktif:", m_label)
            lcd_show("Mode: " + m_label, "Tap Kartu RFID")
            call_server()  # laporkan mode baru ke web segera
            last_poll_ms = time.ticks_ms()

        # 2. Tombol 2 (Pin 27): Mute / Unmute Buzzer
        if pressed(btn_mute, "mute"):
            mute_buzzer = not mute_buzzer
            if not mute_buzzer:
                beep(3500, 70)
            status_txt = "Buzzer: MUTE" if mute_buzzer else "Buzzer: ON"
            lcd_show(MODE_LABELS[MODES[mode_idx]], status_txt)
            oled_update(status_txt, "Tap Kartu...")

        # 3. Tombol 3 (Pin 26): tekan = sambung ulang, tahan 3 detik = WiFi setup
        if pressed(btn_reset, "reset"):
            if held_long(btn_reset):
                open_setup("Diminta tombol")
            beep(2500, 90)
            connect_wifi()
            if call_server():
                set_status("Server OK", MODE_LABELS[MODES[mode_idx]])
            elif not token_rejected:
                set_status("Server Gagal", "Cek WiFi/alamat")
            last_poll_ms = time.ticks_ms()
            last_retry_ms = time.ticks_ms()

        # 4. Sambung ulang WiFi otomatis bila putus
        if not wifi_connected() and time.ticks_diff(time.ticks_ms(), last_retry_ms) > RETRY_WIFI_MS:
            print("[INFO] WiFi putus, sambung ulang...")
            set_status("WiFi putus", "Sambung ulang..")
            connect_wifi(5, interactive=False)
            last_retry_ms = time.ticks_ms()

        # 5. Polling server: ambil balasan / perintah dari web + heartbeat status online
        if time.ticks_diff(time.ticks_ms(), last_poll_ms) > poll_interval():
            was_ok = server_ok
            call_server()
            last_poll_ms = time.ticks_ms()
            if was_ok and not server_ok and not token_rejected:
                set_status("Server putus", "Coba lagi...")
            elif not was_ok and server_ok and not awaiting_uid:
                set_status("Server OK", "Tap Kartu...")

        # 6. Web tidak membalas tap (halaman Stasiun RFID tidak dibuka)
        if awaiting_uid and time.ticks_diff(time.ticks_ms(), awaiting_since_ms) > RESPONSE_TIMEOUT_MS:
            awaiting_uid = ""
            beep_fail()
            set_status("Web tdk respon", "Buka menu RFID")

        # 7. Scan Kartu RFID MFRC522 (UID lengkap 4/7/10 byte)
        stat, _ = rfid.request(rfid.REQIDL)
        if stat == rfid.OK:
            stat2, uid = rfid.read_uid()
            if stat2 == rfid.OK:
                uid_str = " ".join("%02X" % b for b in uid)
                uid_disp = uid_str if len(uid_str) <= 16 else uid_str.replace(" ", "")
                now = time.ticks_ms()
                is_new_tap = uid_str != last_uid or time.ticks_diff(now, last_seen_ms) > TAG_GONE_MS
                last_seen_ms = now
                if is_new_tap:
                    last_uid = uid_str
                    last_tap_ms = now
                    beep(4000, 60)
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
                    # Waktu kirim HTTPS ikut dihitung sebagai waktu tag menempel
                    last_seen_ms = time.ticks_ms()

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
