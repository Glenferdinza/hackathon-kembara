# ==============================================================================
# SMARTTOOL-CHECK YPTI — FIRMWARE MICROPYTHON (THONNY IDE)
# Hardware: Lolin32 Lite + MFRC522 + OLED 128x64 + I2C LCD 16x2 + 3 Button + Buzzer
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

try:
    from umqtt.simple import MQTTClient
    HAS_UMQTT = True
except ImportError:
    HAS_UMQTT = False
    print("[WARN] umqtt.simple belum terinstall! Install via Thonny > Tools > Manage packages")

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

wifi_ok = False
mqtt_client = None
mqtt_ok = False

last_uid = ""
last_seen_ms = 0
# Tag yang sama baru dikirim ulang setelah diangkat dari pembaca selama >= TAG_GONE_MS.
# Tag yang dibiarkan menempel tidak lagi terkirim berulang (dulu tiap 2 detik dan mereset form web).
TAG_GONE_MS = 1500

# Menunggu balasan web setelah tap; bila lewat batas, LCD memberi tahu web tidak merespons.
awaiting_uid = ""
awaiting_since_ms = 0
RESPONSE_TIMEOUT_MS = 6000

last_btn_ms = {"mode": 0, "mute": 0, "reset": 0}
DEBOUNCE_MS = 250

last_status_line1 = "Siap Scan RFID"
last_status_line2 = "Tap Kartu..."

device_ip = ""
last_ping_ms = 0
last_retry_ms = 0
PING_INTERVAL_MS = 20000   # jaga koneksi broker tetap hidup saat tidak ada tap
RETRY_INTERVAL_MS = 15000  # coba sambung ulang WiFi/MQTT otomatis bila putus
MQTT_KEEPALIVE_S = 60
MQTT_CONNECT_TIMEOUT_S = 5
WIFI_WAIT_BOOT_S = 12      # saat boot / tombol reconnect ditekan
WIFI_WAIT_RETRY_S = 5      # saat sambung ulang otomatis, agar alat tidak lama membeku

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

    net_str = "MQTT:OK" if mqtt_ok else ("WIFI:OK" if wifi_ok else "OFFLINE")
    if mute_buzzer:
        net_str += " [MUTE]"
    oled_draw_center(net_str, 28)

    oled.hline(0, 39, 128, 1)
    oled_draw_center(line1, 43)
    oled_draw_center(line2, 54)
    oled.show()


# ==============================================================================
# WIFI & MQTT
# ==============================================================================
def wifi_networks():
    nets = getattr(config, "WIFI_NETWORKS", None)
    if not nets:
        # Kompatibel dengan config.py lama yang hanya punya WIFI_SSID / WIFI_PASS
        nets = [(getattr(config, "WIFI_SSID", ""), getattr(config, "WIFI_PASS", ""))]
    return [(ssid, pwd) for (ssid, pwd) in nets if ssid and not ssid.startswith("ISI_")]


def wifi_connected():
    return network.WLAN(network.STA_IF).isconnected()


def connect_wifi(wait_s=WIFI_WAIT_BOOT_S, interactive=True):
    global wifi_ok, device_ip
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)

    if wlan.isconnected():
        wifi_ok = True
        device_ip = wlan.ifconfig()[0]
        return device_ip

    nets = wifi_networks()
    if not nets:
        wifi_ok = False
        lcd_show("WiFi belum diisi", "Edit config.py")
        oled_update("WiFi belum diisi", "Edit config.py")
        print("[ERR] WIFI_NETWORKS di config.py belum diisi")
        if interactive:
            time.sleep(1.5)
        return None

    for ssid, pwd in nets:
        lcd_show("Connecting WiFi", ssid[:16])
        oled_update("Connecting WiFi", ssid[:16])
        try:
            wlan.disconnect()
        except Exception:
            pass
        try:
            wlan.connect(ssid, pwd)
        except Exception as e:
            print("[ERR] WiFi connect", ssid, e)
            continue

        timeout = wait_s
        while not wlan.isconnected() and timeout > 0:
            lcd_show(ssid[:16], "Tunggu {}s".format(timeout))
            time.sleep(1)
            timeout -= 1

        if wlan.isconnected():
            device_ip = wlan.ifconfig()[0]
            wifi_ok = True
            lcd_show("WiFi Connected", device_ip)
            print("[OK] WiFi", ssid, "IP:", device_ip)
            if interactive:
                time.sleep(1)
            return device_ip
        print("[ERR] WiFi gagal:", ssid)

    wifi_ok = False
    lcd_show("WiFi Gagal", "Mode Offline")
    oled_update("WiFi Gagal", "Mode Offline")
    print("[ERR] Semua jaringan WiFi gagal")
    if interactive:
        time.sleep(1.5)
    return None


def status_topic():
    topic = getattr(config, "MQTT_TOPIC_STATUS", None)
    if topic:
        return topic
    scan = config.MQTT_TOPIC_SCAN
    return scan[:-5] + b"/status" if scan.endswith(b"/scan") else scan + b"/status"


def publish_status():
    global mqtt_ok
    if not mqtt_ok or not mqtt_client:
        return
    try:
        mqtt_client.publish(
            status_topic(),
            ujson.dumps({
                "online": True,
                "device_id": config.DEVICE_ID,
                "ip": device_ip,
                "mode": MODES[mode_idx],
            }),
            True,  # retain: web yang baru terhubung langsung tahu alat online
        )
    except Exception as e:
        print("[ERR] MQTT status:", e)
        mqtt_ok = False


def on_mqtt_message(topic, msg):
    global mode_idx, last_status_line1, last_status_line2, awaiting_uid
    try:
        data = ujson.loads(msg.decode())
        print("[MQTT RX]", data)

        # Perintah ganti mode dari Web
        if "set_mode" in data:
            new_mode = data["set_mode"]
            if new_mode in MODES:
                mode_idx = MODES.index(new_mode)
                beep(3000, 60)
                lcd_show("Mode Web:", MODE_LABELS[new_mode])
                oled_update("Mode diubah Web", MODE_LABELS[new_mode])
                publish_status()
            return

        # Balasan hasil scan dari Web
        ok = data.get("ok", False)
        tool_code = data.get("tool", "")
        resp_msg = data.get("msg", "")
        awaiting_uid = ""

        if data.get("pending"):
            # Web sudah menerima tap; admin sedang melengkapi form. Bunyi netral, bukan sukses.
            beep(3000, 40)
        elif ok:
            beep_ok()
        else:
            beep_fail()

        last_status_line1 = tool_code[:16] if tool_code else "Info Web"
        last_status_line2 = resp_msg[:16] if resp_msg else ("OK" if ok else "Gagal")
        lcd_show(last_status_line1, last_status_line2)
        oled_update(last_status_line1, last_status_line2)

    except Exception as e:
        print("[ERR] Parse MQTT:", e)


def make_mqtt_client():
    kwargs = {
        "port": config.MQTT_PORT,
        "user": config.MQTT_USER,
        "password": config.MQTT_PASS,
        "keepalive": MQTT_KEEPALIVE_S,
    }
    if not getattr(config, "MQTT_SSL", False):
        return MQTTClient(config.DEVICE_ID, config.MQTT_BROKER, **kwargs)

    # TLS (wajib untuk HiveMQ Cloud port 8883). server_hostname diperlukan untuk SNI.
    # umqtt.simple versi lama: ssl=True + ssl_params.
    try:
        return MQTTClient(
            config.DEVICE_ID,
            config.MQTT_BROKER,
            ssl=True,
            ssl_params={"server_hostname": config.MQTT_BROKER},
            **kwargs
        )
    except TypeError:
        pass
    # umqtt.simple versi baru (MicroPython 1.23+): ssl berupa SSLContext dan SNI otomatis.
    # ESP32 tidak membawa bundle sertifikat CA, jadi sertifikat server tidak diverifikasi;
    # koneksi tetap terenkripsi dan broker tetap mewajibkan username/password.
    import ssl
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.verify_mode = ssl.CERT_NONE
    return MQTTClient(config.DEVICE_ID, config.MQTT_BROKER, ssl=ctx, **kwargs)


def connect_mqtt(interactive=True):
    global mqtt_client, mqtt_ok, last_ping_ms
    if not HAS_UMQTT or not wifi_ok:
        mqtt_ok = False
        return False

    if mqtt_client:
        try:
            mqtt_client.sock.close()
        except Exception:
            pass
        mqtt_client = None

    lcd_show("Connecting MQTT", config.MQTT_BROKER[:16])
    oled_update("Connecting MQTT", config.MQTT_BROKER[:16])
    try:
        gc.collect()
        client = make_mqtt_client()
        client.set_callback(on_mqtt_message)
        # Last Will: broker mengumumkan alat offline bila koneksi putus tanpa pamit
        client.set_last_will(
            status_topic(),
            ujson.dumps({"online": False, "device_id": config.DEVICE_ID}),
            retain=True,
        )
        # umqtt.simple baru menerima timeout agar broker yang tak terjangkau tidak membekukan alat;
        # versi lama belum punya parameter ini.
        try:
            client.connect(timeout=MQTT_CONNECT_TIMEOUT_S)
        except TypeError:
            client.connect()
        client.subscribe(config.MQTT_TOPIC_RESP)
        mqtt_client = client
        mqtt_ok = True
        last_ping_ms = time.ticks_ms()
        publish_status()
        print("[OK] MQTT Connected:", config.MQTT_BROKER)
        lcd_show("MQTT Connected", MODE_LABELS[MODES[mode_idx]])
        if interactive:
            time.sleep(1)
        return True
    except Exception as e:
        mqtt_ok = False
        print("[ERR] MQTT Connect:", e)
        lcd_show("MQTT Gagal", str(e)[:16])
        oled_update("MQTT Gagal", str(e)[:16])
        if interactive:
            time.sleep(1.5)
        return False


def reconnect_all(interactive=True):
    global wifi_ok
    wifi_ok = wifi_connected()
    if not wifi_ok:
        connect_wifi(WIFI_WAIT_BOOT_S if interactive else WIFI_WAIT_RETRY_S, interactive)
    if wifi_ok:
        connect_mqtt(interactive)
    lcd_show(MODE_LABELS[MODES[mode_idx]], "Tap Kartu RFID")
    oled_update(last_status_line1, last_status_line2)


def publish_scan(uid_str):
    global mqtt_ok
    payload = ujson.dumps({
        "uid": uid_str,
        "mode": MODES[mode_idx],
        "device_id": config.DEVICE_ID,
    })

    if not mqtt_ok or not mqtt_client:
        print("[OFFLINE] Scan UID:", uid_str)
        return False

    try:
        mqtt_client.publish(config.MQTT_TOPIC_SCAN, payload)
        print("[MQTT TX]", payload)
        return True
    except Exception as e:
        print("[ERR] MQTT Publish:", e)
        mqtt_ok = False
        return False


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


# ==============================================================================
# MAIN LOOP
# ==============================================================================
def main():
    global mode_idx, mute_buzzer, last_uid, last_seen_ms
    global last_status_line1, last_status_line2, mqtt_ok
    global last_ping_ms, last_retry_ms, awaiting_uid, awaiting_since_ms

    lcd_show("SmartTool YPTI", "Init System...")
    oled_update("Booting...", "Lolin32 + RFID")
    beep_ok()
    time.sleep(0.8)

    connect_wifi()
    connect_mqtt()
    last_retry_ms = time.ticks_ms()

    last_status_line1 = "Siap Scan RFID"
    last_status_line2 = "Tap Kartu..."
    lcd_show(MODE_LABELS[MODES[mode_idx]], "Tap Kartu RFID")
    oled_update(last_status_line1, last_status_line2)

    last_oled_refresh = time.ticks_ms()

    while True:
        # 1. Tombol 1 (Pin 14): Ganti Mode
        if pressed(btn_mode, "mode"):
            mode_idx = (mode_idx + 1) % len(MODES)
            beep(3200, 70)
            m_label = MODE_LABELS[MODES[mode_idx]]
            last_status_line1 = "Mode Aktif:"
            last_status_line2 = m_label
            lcd_show("Mode: " + m_label, "Tap Kartu RFID")
            oled_update(last_status_line1, last_status_line2)
            publish_status()

        # 2. Tombol 2 (Pin 27): Mute / Unmute Buzzer
        if pressed(btn_mute, "mute"):
            mute_buzzer = not mute_buzzer
            if not mute_buzzer:
                beep(3500, 70)
            status_txt = "Buzzer: MUTE" if mute_buzzer else "Buzzer: ON"
            lcd_show(MODE_LABELS[MODES[mode_idx]], status_txt)
            oled_update(status_txt, "Tap Kartu...")

        # 3. Tombol 3 (Pin 26): Reconnect WiFi & MQTT
        if pressed(btn_reset, "reset"):
            beep(2500, 90)
            reconnect_all()
            last_retry_ms = time.ticks_ms()

        # 4. Cek pesan masuk dari Web via MQTT + ping keepalive
        if mqtt_ok and mqtt_client:
            try:
                mqtt_client.check_msg()
                if time.ticks_diff(time.ticks_ms(), last_ping_ms) > PING_INTERVAL_MS:
                    mqtt_client.ping()
                    last_ping_ms = time.ticks_ms()
            except Exception as e:
                print("[WARN] MQTT putus:", e)
                mqtt_ok = False

        # 4b. Sambung ulang otomatis bila WiFi/MQTT putus
        if not mqtt_ok and HAS_UMQTT and time.ticks_diff(time.ticks_ms(), last_retry_ms) > RETRY_INTERVAL_MS:
            print("[INFO] Mencoba sambung ulang WiFi/MQTT...")
            reconnect_all(interactive=False)
            last_retry_ms = time.ticks_ms()

        # 4c. Web tidak membalas tap (halaman /rfid tidak dibuka, beda broker/topic, dsb.)
        if awaiting_uid and time.ticks_diff(time.ticks_ms(), awaiting_since_ms) > RESPONSE_TIMEOUT_MS:
            awaiting_uid = ""
            beep_fail()
            last_status_line1 = "Web tdk respon"
            last_status_line2 = "Buka menu RFID"
            lcd_show(last_status_line1, last_status_line2)
            oled_update(last_status_line1, last_status_line2)

        # 5. Scan Kartu RFID MFRC522 (UID lengkap 4/7/10 byte)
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
                    beep(4000, 60)

                    last_status_line1 = uid_disp
                    last_status_line2 = "Kirim ke Web..."
                    lcd_show(uid_disp, "Kirim ke Web...")
                    oled_update(last_status_line1, last_status_line2)

                    if publish_scan(uid_str):
                        awaiting_uid = uid_str
                        awaiting_since_ms = now
                    else:
                        awaiting_uid = ""
                        lcd_show(uid_disp, "Offline / NoMQTT")
                        oled_update(uid_disp, "Offline/NoMQTT")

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
