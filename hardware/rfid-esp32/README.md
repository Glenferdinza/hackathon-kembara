# Alat RFID SmartTool-Check (ESP32 Lolin32 Lite + MFRC522)

Firmware MicroPython untuk pembaca tag RFID yang terhubung ke halaman **Stasiun RFID** (`/rfid`) di aplikasi web Tool Room.
Secara bawaan alat berjalan dalam **Mode Kabel USB Langsung (Web Serial)** tanpa WiFi, tanpa router, dan tanpa broker MQTT. Jalur WiFi HTTPS tetap tersedia sebagai opsi cadangan bila suatu saat alat ditempatkan terpisah dari PC loket.

Rangkaian dan pinout: [WIRING_PINOUT.md](WIRING_PINOUT.md).

## Cara Kerja Koneksi

### Jalur Utama: Kabel USB Langsung (Tanpa WiFi & Tanpa MQTT)

```
 Pemakaian:  [ESP32] --Kabel USB--> [Browser Chrome/Edge /rfid (Web Serial)] <---> [API Web]
```

- Tidak perlu koneksi WiFi di ESP32, tidak perlu captive portal `192.168.4.1`, dan tidak perlu pairing kode 6 digit.
- Begitu ESP32 dinyalakan dan dicolok ke laptop/PC, layar langsung siap scan. Klik **Hubungkan USB RFID** di menu **Stasiun RFID** (Chrome/Edge), lalu tap tag untuk **Daftarkan Tag**, **Pinjam**, dan **Kembali**.
- LCD 16x2, OLED 128x64, buzzer, dan tombol fisik alat tetap aktif secara real-time.
- Jika ESP32 masih memakai firmware lama, klik **Pasang Firmware USB** langsung dari halaman `/rfid` (tutup Thonny terlebih dahulu).

### Jalur Cadangan (Opsional): WiFi HTTPS

```
 Setup WiFi (opsional): [HP/Laptop] --WiFi "YPTI-RFID-SETUP"--> [ESP32 192.168.4.1]  (tahan Reset 3 detik)
 Pairing:               [ESP32] --WiFi pabrik--> [Server Web]  tampil Kode 6 Digit di LCD -> ketik di /rfid
```

- Portal WiFi hanya dibuka bila Anda **menahan tombol Reset (GPIO 26) selama 3 detik**.

## Setup Pertama (Langkah demi Langkah)

### 1. Upload firmware (Thonny IDE, sekali untuk ESP32 baru)

1. Buka menu **Stasiun RFID** di web, lalu klik **Unduh config.py Siap Pakai** (opsional jika hanya memakai USB).
2. Di Thonny: **Run -> Configure interpreter -> MicroPython (ESP32)**, pilih port COM Lolin32 Lite.
3. Upload ke root `/` ESP32: folder `lib/` (`i2c_lcd.py`, `lcd_api.py`, `mfrc522.py`, `ssd1306.py`, `http_client.py`, `setup_portal.py`), `config.py`, dan `main.py`.
4. Paket `umqtt.simple` **tidak diperlukan lagi**.
5. Tutup Thonny IDE sebelum menghubungkan lewat browser Chrome/Edge.

### 2. Pemakaian Harian via USB

1. Colok kabel data USB ESP32 ke laptop/PC yang membuka Chrome/Edge.
2. Buka menu **Stasiun RFID** (`/rfid`), lalu klik **Hubungkan USB RFID** dan pilih port COM ESP32.
3. Status berubah menjadi **Online · USB Langsung · ESP32-YPTI-01**, dan LCD menampilkan **`USB Terhubung`**.

## Arti Tampilan LCD

| Tampilan | Arti / tindakan |
| --- | --- |
| `Siap Scan RFID` / `Tap Kartu...` | Alat siap dipakai; hubungkan lewat tombol **Hubungkan USB RFID** di web. |
| `USB Terhubung` | Sesi Web Serial dari browser sudah aktif. Siap scan tag RFID. |
| `Hubungkan USB` / `di menu RFID` | Kartu di-tap, tetapi browser belum diklik **Hubungkan USB RFID** (dan WiFi tidak aktif). |
| `Web tdk respon` / `Buka menu RFID` | Tap dikirim, tetapi halaman Stasiun RFID tidak merespons tepat waktu. |
| `Lanjut di Web` / `Isi kode di Web` | Web menerima tap. Admin melengkapi form di halaman Stasiun RFID. |
| `Mode USB Siap` / `WiFi Tdk Aktif` | WiFi cadangan tersimpan namun tidak terjangkau; alat tetap langsung siap lewat USB. |
| `Kode Web: 123456` / `Buka menu RFID` | Khusus mode WiFi cadangan: menunggu input kode 6 digit di web. |
| `Server OK` | Khusus mode WiFi cadangan: alat tersambung ke web lewat WiFi. |

## Alur Kerja Mode

| Mode alat | Yang terjadi di `/rfid` |
| --- | --- |
| `REGISTER` (Daftarkan Tag) | Admin mengisi atau menembak barcode kode unit (`TOL-001-U01`), lalu tag dipasangkan ke `ToolUnit.rfidUid`. |
| `CHECK-OUT` (Pinjam) | Unit berstatus `TERSEDIA` dicari dari UID. Admin memilih karyawan peminjam dan tenggat, lalu `LoanTransaction` dibuat. |
| `CHECK-IN` (Kembali) | Pinjaman aktif unit dicari dari UID. Admin mengisi `usedMinutes` dan kondisi, lalu `ReturnTransaction` dibuat. |

Mode bisa diganti dari tombol fisik alat (GPIO 14) atau dari tab mode di web (dikirim ke alat pada polling berikutnya).

## Kontrak API Alat

`POST {server}/api/rfid/device`:

| Arah / Tahap | Isi |
| --- | --- |
| Pairing mulai (tanpa token) | `{"action":"pair_start","deviceId":"ESP32-YPTI-01","ip":"192.168.1.20","fw":"2.1-http"}` -> `{"ok":true,"pair_code":"482910","claim_secret":"..."}` |
| Pairing cek (tanpa token) | `{"action":"pair_poll","pair_code":"482910","claim_secret":"..."}` -> `{"ok":true,"paired":true,"token":"<32-hex>"}` |
| Alat -> server (heartbeat, Bearer token) | `{"mode":"checkout","ip":"192.168.1.20","fw":"2.1-http"}` |
| Alat -> server (tap, Bearer token) | `{"mode":"checkout","ip":"192.168.1.20","fw":"2.1-http","scan":{"uid":"A3 4F 2B 11"}}` |
| Server -> alat | `{"ok":true,"messages":[{"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"},{"set_mode":"checkin"}]}` |

Balasan bertanda `"pending":true` berarti web sudah menerima tap dan admin sedang melengkapi form (nada netral).
Balasan web yang tidak terambil dalam 60 detik dibuang agar tidak muncul setelah alat menyala ulang. Token disimpan di
database dalam bentuk hash.

Catatan perangkat keras:

- `MISO` di `GPIO 12` adalah pin strapping ESP32. Jika alat gagal boot saat RC522 terpasang, cabut kabel MISO saat
  menyalakan atau pindahkan MISO ke pin lain dan sesuaikan `PIN_SPI_MISO` di `config.py`.
- ESP32 tidak membawa bundle sertifikat CA, jadi sertifikat server tidak diverifikasi. Koneksi tetap terenkripsi TLS
  dan server tetap mewajibkan token alat.
