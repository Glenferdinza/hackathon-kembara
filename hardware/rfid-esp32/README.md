# Alat RFID SmartTool-Check (ESP32 Lolin32 Lite + MFRC522)

Firmware MicroPython untuk pembaca tag RFID yang terhubung ke halaman **Stasiun RFID** (`/rfid`) di aplikasi web Tool Room.
Alat mengirim UID tag **langsung ke API web lewat HTTPS** (tanpa broker MQTT), lalu admin mengonfirmasi transaksi di
web. Peminjaman dan pengembalian dicatat melalui API yang sama dengan loket (`/api/loans`, `/api/returns`), sehingga
stok, status unit, umur pakai, dan audit log tetap konsisten.

Rangkaian dan pinout: [WIRING_PINOUT.md](WIRING_PINOUT.md).

## Cara Kerja Koneksi

```
 Setup (sekali):  [HP/Laptop] --WiFi "YPTI-RFID-SETUP"--> [ESP32 192.168.4.1]  isi WiFi pabrik + server + token
 Pemakaian:       [ESP32] --WiFi pabrik--> internet --HTTPS--> [Web Vercel /api/rfid/device]
                  [Browser admin /rfid] --internet--> [Web Vercel /api/rfid/station]
```

- WiFi yang dipancarkan ESP32 **hanya untuk setup**. Perangkat yang tersambung ke WiFi itu tidak mendapat internet,
  jadi web tidak bisa dibuka dari sana.
- Setelah disetel, ESP32 tersambung ke WiFi pabrik (2.4 GHz) dan menghubungi server sendiri. Laptop/HP admin **tidak
  perlu satu jaringan** dengan alat; cukup membuka web seperti biasa.
- Alat menghubungi server tiap 3 detik saat diam dan tiap 1 detik selama 2 menit setelah tap, untuk mengambil balasan
  web (LCD + buzzer) dan menandai dirinya Online.

## Setup Pertama (Langkah demi Langkah)

### 1. Upload firmware (Thonny IDE, sekali saja)

1. Thonny: **Run -> Configure interpreter -> MicroPython (ESP32)**, pilih port COM Lolin32 Lite.
2. Upload ke root `/` ESP32: folder `lib/` (6 file: `i2c_lcd.py`, `lcd_api.py`, `mfrc522.py`, `ssd1306.py`,
   `http_client.py`, `setup_portal.py`), `config.py`, dan `main.py`.
3. Paket `umqtt.simple` **tidak diperlukan lagi**.
4. Tekan tombol **EN/RST** di board.

### 2. Buat token alat di web

1. Login sebagai Admin, buka menu **Stasiun RFID**.
2. Pada panel **Koneksi Alat**, tekan **Buat Token Alat**.
3. Biarkan halaman ini terbuka. Alamat server dan token hanya tampil sekali (tombol **Salin** tersedia).
   Supaya mudah, buka halaman ini di HP yang sama yang akan dipakai untuk setup, lalu salin keduanya.

### 3. Isi pengaturan lewat WiFi setup alat

1. Saat belum disetel, LCD bergantian menampilkan `WiFi Setup: YPTI-RFID-SETUP`, `Sandi WiFi: ypti1234`,
   `Lalu buka: 192.168.4.1`.
2. Sambungkan HP/laptop ke WiFi **YPTI-RFID-SETUP** (sandi `ypti1234`). Halaman setup biasanya terbuka sendiri. Bila
   tidak, buka `http://192.168.4.1` di browser. Bila HP bertanya "WiFi tidak ada internet, tetap tersambung?",
   pilih tetap tersambung.
3. Isi form:
   - **WiFi Pabrik**: pilih dari daftar (atau ketik nama), lalu isi sandinya. Hanya WiFi 2.4 GHz.
   - **Alamat Server Web**: alamat produksi web, contoh `https://nama-app.vercel.app` (tanpa `/rfid`).
   - **Token Alat**: tempel token dari langkah 2.
4. Tekan **Simpan dan Hubungkan**. Alat menyala ulang, WiFi setup hilang, dan LCD menampilkan `WiFi Connected` lalu
   `Server OK`.
5. Sambungkan HP/laptop kembali ke internet. Di web, status alat menjadi **Online · ESP32-YPTI-01 · 192.168.x.x**.

Pengaturan tersimpan di file `settings.json` pada ESP32, bukan di repo.

### Kapan WiFi setup muncul lagi

| Kondisi | Perilaku |
| --- | --- |
| Belum pernah disetel | WiFi setup langsung aktif, tanpa batas waktu. |
| WiFi pabrik gagal saat menyala (sandi salah, router mati, WiFi 5 GHz) | WiFi setup aktif. Setelah 10 menit tanpa disimpan, alat restart dan mencoba WiFi lagi. |
| Tombol Reconnect (GPIO 26) **ditahan 3 detik** | WiFi setup aktif untuk mengganti WiFi, server, atau token. Tekan sekali lagi untuk keluar. |

Di form setup, sandi WiFi dan token boleh dikosongkan bila tidak diganti.

## Arti Tampilan LCD

| Tampilan | Arti / tindakan |
| --- | --- |
| `Server OK` | Alat tersambung ke web. Siap dipakai. |
| `Token ditolak` / `Setup ulang alat` | Token salah atau sudah diganti di web. Tahan tombol Reconnect 3 detik dan isi token baru. |
| `Server Gagal` / `Server putus` | Alamat server salah, internet WiFi pabrik mati, atau URL Vercel memakai proteksi login (pakai domain produksi). Alat mencoba lagi sendiri. |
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

`POST {server}/api/rfid/device`, header `Authorization: Bearer <token alat>`:

| Arah | Isi |
| --- | --- |
| Alat -> server (heartbeat) | `{"mode":"checkout","ip":"192.168.1.20","fw":"2.0-http"}` |
| Alat -> server (tap) | `{"mode":"checkout","ip":"192.168.1.20","fw":"2.0-http","scan":{"uid":"A3 4F 2B 11"}}` |
| Server -> alat | `{"ok":true,"messages":[{"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"},{"set_mode":"checkin"}]}` |

Balasan bertanda `"pending":true` berarti web sudah menerima tap dan admin sedang melengkapi form (nada netral).
Balasan web yang tidak terambil dalam 60 detik dibuang agar tidak muncul setelah alat menyala ulang. Token disimpan di
database dalam bentuk hash; menekan **Ganti Token Alat** langsung membatalkan token lama.

Perilaku tap:

- UID dibaca lengkap 4, 7, atau 10 byte.
- Tag yang dibiarkan menempel hanya terkirim sekali. Tag yang sama baru terkirim lagi setelah diangkat minimal
  1,5 detik. Web juga mengabaikan tap ulang tag yang sedang diproses agar form admin tidak terhapus.
- Pengiriman HTTPS memakan waktu kira-kira 1 detik. Selama itu pembaca tidak membaca tag baru.

Catatan perangkat keras:

- `MISO` di `GPIO 12` adalah pin strapping ESP32. Jika alat gagal boot saat RC522 terpasang, cabut kabel MISO saat
  menyalakan atau pindahkan MISO ke pin lain dan sesuaikan `PIN_SPI_MISO` di `config.py`.
- ESP32 tidak membawa bundle sertifikat CA, jadi sertifikat server tidak diverifikasi. Koneksi tetap terenkripsi TLS
  dan server tetap mewajibkan token alat.
