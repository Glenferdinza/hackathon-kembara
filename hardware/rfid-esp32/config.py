# ==============================================================================
# KONFIGURASI SMARTTOOL-CHECK YPTI (LOLIN32 LITE + MFRC522)
# ==============================================================================
# WiFi pabrik, alamat server, dan token alat TIDAK wajib diisi manual di sini.
# Semuanya bisa diisi lewat portal setup alat & pairing 6 digit:
#   1. Alat memancarkan WiFi SETUP_AP_SSID (saat belum disetel, saat WiFi gagal,
#      atau saat tombol Reconnect ditahan 3 detik).
#   2. Sambungkan HP/laptop ke WiFi tersebut, halaman setup terbuka sendiri
#      (atau buka http://192.168.4.1), lalu cukup pilih WiFi & isi sandinya.
#   3. Jika DEFAULT_SERVER_URL sudah diisi, alat langsung menampilkan Kode 6 Digit
#      di layar LCD untuk dimasukkan di menu Stasiun RFID pada web.
# Hasilnya disimpan di file settings.json pada ESP32 (bukan di repo).

DEVICE_ID = "ESP32-YPTI-01"

# --- WiFi Setup yang dipancarkan alat ---
SETUP_AP_SSID = "YPTI-RFID-SETUP"
SETUP_AP_PASSWORD = "ypti1234"   # minimal 8 karakter; samakan dengan teks di halaman Stasiun RFID
SETUP_TIMEOUT_S = 600            # bila alat sudah pernah disetel, portal ditutup & alat restart setelah 10 menit

# Alamat server bawaan yang terisi di form setup (opsional), contoh: "https://nama-app.vercel.app"
DEFAULT_SERVER_URL = "https://hackathon-kembara-hdu2s943q-asyas-projects-43fcc9eb.vercel.app"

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
PIN_BTN_RESET = 26  # Tombol 3: tekan = sambung ulang WiFi; tahan 3 detik = buka WiFi setup

# Buzzer (PWM)
PIN_BUZZER = 25
