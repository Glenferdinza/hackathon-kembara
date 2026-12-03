# Alat RFID SmartTool-Check (ESP32 Lolin32 Lite + MFRC522)

Firmware MicroPython untuk pembaca tag RFID yang terhubung ke halaman **Stasiun RFID** (`/rfid`) di aplikasi web Tool Room.
Alat mengirim UID tag **langsung ke API web lewat HTTPS** (tanpa broker MQTT), lalu admin mengonfirmasi transaksi di
web. Peminjaman dan pengembalian dicatat melalui API yang sama dengan loket (`/api/loans`, `/api/returns`), sehingga
stok, status unit, umur pakai, dan audit log tetap konsisten.

Rangkaian dan pinout: [WIRING_PINOUT.md](WIRING_PINOUT.md).

## Cara Kerja Koneksi

```
 Setup WiFi (sekali): [HP/Laptop] --WiFi "YPTI-RFID-SETUP"--> [ESP32 192.168.4.1]  pilih WiFi + isi sandi saja
 Pairing (sekali):    [ESP32] --WiFi pabrik--> [Server Web]  tampil Kode 6 Digit di LCD -> ketik di menu Stasiun RFID
 Pemakaian:           [ESP32] --WiFi pabrik--> internet --HTTPS--> [Web /api/rfid/device]
                      [Browser admin /rfid] --internet--> [Web /api/rfid/station]
```

- WiFi yang dipancarkan ESP32 **hanya untuk mengisi WiFi pabrik/hotspot**. Perangkat yang tersambung ke WiFi itu tidak mendapat internet.
- Anda **tidak perlu lagi** menyalin token panjang atau URL server saat mengisi WiFi. Token alat diisi otomatis di belakang layar setelah Anda memasukkan **kode 6 digit** dari layar LCD alat.
- Setelah terhubung, laptop/HP admin **tidak perlu satu jaringan** dengan alat; cukup membuka web seperti biasa.

## Setup Pertama (Langkah demi Langkah)

### 1. Upload firmware (Thonny IDE, sekali saja)

1. Buka menu **Stasiun RFID** di web, lalu klik **Unduh config.py Siap Pakai** (file tersebut sudah otomatis berisi `DEFAULT_SERVER_URL` aplikasi Anda).
2. Di Thonny: **Run -> Configure interpreter -> MicroPython (ESP32)**, pilih port COM Lolin32 Lite.
3. Upload ke root `/` ESP32: folder `lib/` (`i2c_lcd.py`, `lcd_api.py`, `mfrc522.py`, `ssd1306.py`, `http_client.py`, `setup_portal.py`), `config.py` hasil unduhan tadi, dan `main.py`.
4. Paket `umqtt.simple` **tidak diperlukan lagi**.
5. Tekan tombol **EN/RST** di board.

### 2. Masukkan WiFi di alat

1. Saat belum disetel, LCD bergantian menampilkan `WiFi Setup: YPTI-RFID-SETUP`, `Sandi WiFi: ypti1234`, `Lalu buka: 192.168.4.1`.
2. Sambungkan HP/laptop ke WiFi **YPTI-RFID-SETUP** (sandi `ypti1234`). Halaman setup terbuka sendiri, atau buka `http://192.168.4.1`.
3. Pilih **WiFi (2.4 GHz)** dan isi **Sandi WiFi**, lalu klik **Simpan dan Hubungkan WiFi**.
   - Jika WiFi/hotspot baru saja dinyalakan dan belum muncul di daftar, tekan tombol **Scan Ulang** di sebelah daftar WiFi (halaman otomatis memindai ulang dan tidak menghapus sandi yang sudah diketik).
   - Pastikan hotspot HP menggunakan pita **2.4 GHz** (*Kompatibilitas Maksimal* di iPhone / *AP Band 2.4 GHz* di Android), karena ESP32 tidak mendukung 5 GHz.

### 3. Hubungkan alat ke menu Stasiun RFID

1. Setelah tersambung ke WiFi:
   - Jika `DEFAULT_SERVER_URL` sudah terisi di `config.py`, layar LCD alat langsung menampilkan **`Kode Web: 123456`**.
   - Jika `DEFAULT_SERVER_URL` masih kosong, LCD menampilkan alamat IP lokal alat (mis. `192.168.1.25`). Sambungkan laptop/HP ke WiFi yang sama, buka menu **Stasiun RFID**, masukkan IP tersebut di bagian *Layar Alat Menampilkan IP*, klik **Kirim Server**, lalu klik Simpan di halaman yang terbuka.
2. Buka menu **Stasiun RFID** di web, ketik **6 digit kode** yang tampil di layar LCD alat, lalu klik **Hubungkan**.
3. Status di web berubah menjadi **Online · ESP32-YPTI-01 · 192.168.x.x**, dan LCD menampilkan **`Server OK`**.

Pengaturan tersimpan di file `settings.json` pada ESP32, bukan di repo.

### Kapan WiFi setup muncul lagi

| Kondisi | Perilaku |
| --- | --- |
| Belum pernah disetel | WiFi setup langsung aktif, tanpa batas waktu. |
| WiFi pabrik gagal saat menyala (sandi salah, router mati, WiFi 5 GHz) | WiFi setup aktif. Setelah 10 menit tanpa disimpan, alat restart dan mencoba WiFi lagi. |
| Tombol Reconnect (GPIO 26) **ditahan 3 detik** | WiFi setup aktif untuk mengganti WiFi (atau server/token di *Pengaturan Lanjutan*). Tekan sekali lagi untuk keluar. |

Di form setup WiFi, sandi boleh dikosongkan bila nama WiFi tidak diganti.

## Arti Tampilan LCD

| Tampilan | Arti / tindakan |
| --- | --- |
| `Kode Web: 123456` / `Buka menu RFID` | Alat sudah tersambung WiFi dan menunggu Anda mengetik kode 6 digit di menu **Stasiun RFID** web. |
| `WiFi OK!` / `192.168.x.x` | Alat tersambung WiFi, tetapi `DEFAULT_SERVER_URL` kosong. Kirim alamat server lewat IP tersebut dari menu Stasiun RFID. |
| `Server OK` | Alat tersambung ke web. Siap dipakai. |
| `Token ditolak` / `Reset: Pair Ulang` | Token lama tidak cocok lagi (misal diganti di web). Tekan singkat tombol Reconnect (GPIO 26) untuk meminta kode 6 digit baru. |
| `Server Gagal` / `Server putus` | Alamat server salah, internet WiFi mati, atau URL Vercel memakai proteksi login. Alat mencoba lagi sendiri. |
| `WiFi putus` | Alat menyambung ulang tiap 15 detik. |
| `Web tdk respon` / `Buka menu RFID` | Tap sampai ke server, tetapi halaman Stasiun RFID tidak sedang dibuka oleh admin. |
| `Lanjut di Web` / `Isi kode di Web` | Web menerima tap. Admin melengkapi form di halaman Stasiun RFID. |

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
