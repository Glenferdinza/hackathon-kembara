# ==============================================================================
# KONFIGURASI SMARTTOOL-CHECK YPTI (LOLIN32 LITE + MFRC522)
# Sesuaikan WiFi & MQTT sebelum upload ke ESP32 melalui Thonny IDE
# ==============================================================================

# --- WiFi ---
# JANGAN commit kredensial WiFi asli. Isi hanya di salinan yang diupload ke ESP32.
WIFI_SSID = "ISI_NAMA_WIFI"
WIFI_PASS = "ISI_PASSWORD_WIFI"

# --- MQTT Broker ---
# Default publik: "broker.emqx.io" (port 1883 untuk TCP MicroPython)
# Untuk lokal Mosquitto di PC Windows: ganti ke IP PC Anda (misal "192.168.1.100")
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
MQTT_USER = None
MQTT_PASS = None

MQTT_TOPIC_SCAN = b"ypti/rfid/scan"
MQTT_TOPIC_RESP = b"ypti/rfid/response"
DEVICE_ID = "ESP32-YPTI-01"

# --- Pemetaan Pin (SESUAI GAMBAR RANGKAIAN FRITZING LOLIN32 LITE) ---
# I2C Bus 0 (OLED 128x64 + I2C LCD 16x2 via Boost Converter 5V)
PIN_I2C_SDA = 19
PIN_I2C_SCL = 23
I2C_FREQ = 400000
LCD_ADDR = 0x27

# SPI Bus 2 (RFID-RC522 / MFRC522)
PIN_SPI_SCK = 18
PIN_SPI_MOSI = 13
PIN_SPI_MISO = 12
PIN_RFID_RST = 15
PIN_RFID_CS = 5

# 3 Push Button (Active LOW ke GND dengan internal PULL_UP)
PIN_BTN_MODE = 14   # Tombol 1: Ganti mode (CHECK-OUT -> CHECK-IN -> REGISTER)
PIN_BTN_MUTE = 27   # Tombol 2: Mute / Unmute Buzzer
PIN_BTN_RESET = 26  # Tombol 3: Reconnect WiFi/MQTT & Reset Tampilan

# Buzzer (PWM)
PIN_BUZZER = 25
