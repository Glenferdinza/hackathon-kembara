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
last_scan_ms = 0
SCAN_COOLDOWN_MS = 2000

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
def connect_wifi():
    global wifi_ok
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)

    if wlan.isconnected():
        wifi_ok = True
        return wlan.ifconfig()[0]

    lcd_show("Connecting WiFi", config.WIFI_SSID[:16])
    oled_update("Connecting WiFi", config.WIFI_SSID[:16])

    wlan.connect(config.WIFI_SSID, config.WIFI_PASS)
    timeout = 20
    while not wlan.isconnected() and timeout > 0:
        lcd_show("WiFi Wait...", "Timeout: {}s".format(timeout))
        time.sleep(1)
        timeout -= 1

    if wlan.isconnected():
        ip = wlan.ifconfig()[0]
        wifi_ok = True
        lcd_show("WiFi Connected", ip)
        print("[OK] WiFi IP:", ip)
        time.sleep(1)
        return ip
    else:
        wifi_ok = False
        lcd_show("WiFi Timeout", "Mode Offline")
        print("[ERR] WiFi gagal terhubung")
        time.sleep(1.5)
        return None


def on_mqtt_message(topic, msg):
    global mode_idx, last_status_line1, last_status_line2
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
            return

        # Balasan hasil scan dari Web
        ok = data.get("ok", False)
        tool_code = data.get("tool", "")
        resp_msg = data.get("msg", "")

        if ok:
            beep_ok()
        else:
            beep_fail()

        last_status_line1 = tool_code[:16] if tool_code else "Info Web"
        last_status_line2 = resp_msg[:16] if resp_msg else ("OK" if ok else "Gagal")
        lcd_show(last_status_line1, last_status_line2)
        oled_update(last_status_line1, last_status_line2)

    except Exception as e:
        print("[ERR] Parse MQTT:", e)


def connect_mqtt():
    global mqtt_client, mqtt_ok
    if not HAS_UMQTT or not wifi_ok:
        mqtt_ok = False
        return False

    try:
        gc.collect()
        mqtt_client = MQTTClient(
            config.DEVICE_ID,
            config.MQTT_BROKER,
            port=config.MQTT_PORT,
            user=config.MQTT_USER,
            password=config.MQTT_PASS,
            keepalive=30,
        )
        mqtt_client.set_callback(on_mqtt_message)
        mqtt_client.connect()
        mqtt_client.subscribe(config.MQTT_TOPIC_RESP)
        mqtt_ok = True
        print("[OK] MQTT Connected:", config.MQTT_BROKER)
        lcd_show("MQTT Connected", MODE_LABELS[MODES[mode_idx]])
        time.sleep(1)
        return True
    except Exception as e:
        mqtt_ok = False
        print("[ERR] MQTT Connect:", e)
        lcd_show("MQTT Gagal", str(e)[:16])
        time.sleep(1.5)
        return False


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
    global mode_idx, mute_buzzer, last_uid, last_scan_ms
    global last_status_line1, last_status_line2, mqtt_ok

    lcd_show("SmartTool YPTI", "Init System...")
    oled_update("Booting...", "Lolin32 + RFID")
    beep_ok()
    time.sleep(0.8)

    connect_wifi()
    connect_mqtt()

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
            connect_wifi()
            connect_mqtt()
            lcd_show(MODE_LABELS[MODES[mode_idx]], "Tap Kartu RFID")
            oled_update("Siap Scan RFID", "Tap Kartu...")

        # 4. Cek pesan masuk dari Web via MQTT
        if mqtt_ok and mqtt_client:
            try:
                mqtt_client.check_msg()
            except Exception as e:
                print("[WARN] MQTT check_msg:", e)
                mqtt_ok = False

        # 5. Scan Kartu RFID MFRC522
        stat, _ = rfid.request(rfid.REQIDL)
        if stat == rfid.OK:
            stat2, uid = rfid.anticoll()
            if stat2 == rfid.OK:
                uid_str = " ".join("%02X" % b for b in uid[:4])
                now = time.ticks_ms()
                if uid_str != last_uid or time.ticks_diff(now, last_scan_ms) > SCAN_COOLDOWN_MS:
                    last_uid = uid_str
                    last_scan_ms = now
                    beep(4000, 60)

                    last_status_line1 = "UID: " + uid_str
                    last_status_line2 = "Kirim ke Web..."
                    lcd_show(uid_str, "Kirim ke Web...")
                    oled_update(last_status_line1, last_status_line2)

                    sent = publish_scan(uid_str)
                    if not sent:
                        lcd_show(uid_str, "Offline / NoMQTT")
                        oled_update("UID: " + uid_str, "Offline/NoMQTT")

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
