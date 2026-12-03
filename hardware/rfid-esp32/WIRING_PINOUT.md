# Wiring & Pinout Hardware (Lolin32 Lite)

Dokumentasi ini menyesuaikan 100% dengan gambar rangkaian Fritzing dan komponen yang digunakan pada proyek **SmartTool-Check YPTI**.

---

## 📦 Daftar Komponen

1. **Microcontroller**: Wemos Lolin32 Lite (ESP32)
2. **RFID Reader**: MFRC522 (RFID-RC522, 13.56 MHz)
3. **Display Utama**: OLED 128×64 I2C (SSD1306)
4. **Display Sekunder**: LCD 16×2 dengan modul I2C Backpack (PCF8574, alamat `0x27`)
5. **Step-Up Power**: Boost Converter 3V to 5V (untuk menyuplai VCC 5V ke I2C LCD)
6. **Input**: 3× Push Button (Mode, Mute, Reset)
7. **Audio Feedback**: Buzzer (aktif/pasif via PWM)

---

## 🔌 Tabel Pemetaan Pin

### 1. I2C Bus 0 — OLED 128×64 & I2C LCD 16×2
| Komponen | Pin Komponen | Pin Lolin32 Lite | Keterangan |
|---|---|---|---|
| **OLED 128×64** | VCC | `3V3` | Catu daya 3.3V |
| **OLED 128×64** | GND | `GND` | Ground |
| **OLED 128×64** | SDA | `GPIO 19` | Shared I2C SDA |
| **OLED 128×64** | SCL | `GPIO 23` | Shared I2C SCL |
| **Boost Converter** | IN+ / IN- | `3V3` / `GND` | Input 3.3V dari Lolin32 |
| **I2C LCD 16×2** | VCC | `OUT+ (5V)` Boost | Butuh 5V agar kontras terang |
| **I2C LCD 16×2** | GND | `GND` | Ground bersama |
| **I2C LCD 16×2** | SDA | `GPIO 19` | Shared I2C SDA |
| **I2C LCD 16×2** | SCL | `GPIO 23` | Shared I2C SCL |

### 2. SPI Bus 2 — RFID MFRC522
> **Penting**: MFRC522 wajib menggunakan catu daya **3.3V**, jangan hubungkan ke 5V.

| Pin MFRC522 | Pin Lolin32 Lite | Keterangan |
|---|---|---|
| `3.3V` | `3V3` | Catu daya 3.3V |
| `GND` | `GND` | Ground |
| `RST` | `GPIO 15` | Reset SPI |
| `SDA (CS)` | `GPIO 5` | Chip Select SPI |
| `SCK` | `GPIO 18` | SPI Clock |
| `MOSI` | `GPIO 13` | SPI MOSI |
| `MISO` | `GPIO 12` | SPI MISO |
| `IRQ` | *Tidak dihubungkan* | Opsional |

### 3. Push Button (3 Tombol) & Buzzer
| Komponen | Pin Komponen | Pin Lolin32 Lite | Fungsi di Program |
|---|---|---|---|
| **Push Button 1** | Kaki 1 → `GPIO 14`, Kaki 2 → `GND` | `GPIO 14` (`PULL_UP`) | Ganti Mode (`CHECK-OUT` / `CHECK-IN` / `REGISTER`) |
| **Push Button 2** | Kaki 1 → `GPIO 27`, Kaki 2 → `GND` | `GPIO 27` (`PULL_UP`) | Mute / Unmute Buzzer |
| **Push Button 3** | Kaki 1 → `GPIO 26`, Kaki 2 → `GND` | `GPIO 26` (`PULL_UP`) | Tekan: sambung ulang WiFi / server; tahan 3 detik: WiFi setup |
| **Buzzer** | Positif (`+`) | `GPIO 25` (PWM) | Bunyi notifikasi OK / Error |
| **Buzzer** | Negatif (`-`) | `GND` | Ground |
