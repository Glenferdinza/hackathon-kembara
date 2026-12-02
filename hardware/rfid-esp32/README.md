# Alat RFID SmartTool-Check (ESP32 Lolin32 Lite + MFRC522)

Firmware MicroPython untuk pembaca tag RFID yang terhubung ke halaman **Stasiun RFID** (`/rfid`) di aplikasi web Tool Room.
Alat mengirim UID tag lewat MQTT, lalu admin mengonfirmasi transaksi di web. Peminjaman dan pengembalian dicatat
melalui API yang sama dengan loket (`/api/loans`, `/api/returns`), sehingga stok, status unit, umur pakai, dan audit
log tetap konsisten.

Rangkaian dan pinout: [WIRING_PINOUT.md](WIRING_PINOUT.md).

## Cara Kerja Koneksi (Penting Dipahami Dulu)

```
 [Alat ESP32] --WiFi--> internet/LAN --MQTT TCP 1883/8883--> [ BROKER MQTT ] <--MQTT WebSocket (wss)-- [Browser /rfid]
```

- **WiFi** hanya jalan masuk ke jaringan. Alat ESP32 boleh memakai WiFi pabrik, router mana pun, atau **hotspot HP**
  (ESP32 hanya mendukung WiFi **2.4 GHz**).
- **Broker MQTT** (EMQX, HiveMQ, Mosquitto) adalah "kantor pos" di tengah. Broker tidak memancarkan WiFi; alat dan
  browser sama-sama menyambung ke broker yang sama dan bertukar pesan lewat **topic** yang sama.
- Alat dan browser **tidak perlu berada di WiFi yang sama** selama broker bisa dijangkau keduanya (broker internet).
  Hanya Mosquitto lokal yang mewajibkan keduanya berada di jaringan pabrik.

## Alur Setup untuk Pemegang Alat (Langkah demi Langkah)

### Langkah 1 - Pilih broker

| Kebutuhan | Pilihan di web | Catatan |
| --- | --- | --- |
| Uji coba cepat, tanpa daftar | **EMQX Publik** atau **HiveMQ Publik** | Wajib tekan **Buat Topic Unik** agar tidak tercampur dengan orang lain. |
| Demo / pemakaian harian tanpa server sendiri | **HiveMQ Cloud** (gratis) | Privat, pakai username/password, alat memakai TLS port 8883. |
| Produksi di pabrik | **Mosquitto Server Pabrik (LAN)** | Tidak bergantung internet. Lihat bagian Broker Produksi. |

Membuat HiveMQ Cloud (sekali saja):

1. Daftar di console.hivemq.cloud, buat cluster **Serverless (Free)**.
2. Catat alamat cluster, contoh `abc123.s1.eu.hivemq.cloud`.
3. Menu **Access Management**: buat satu kredensial (username + password) dengan izin **Publish and Subscribe**.

### Langkah 2 - Atur halaman Stasiun RFID (di laptop/PC admin)

1. Login sebagai Admin, buka menu **Stasiun RFID**.
2. Pada **Pilihan Broker**, pilih broker dari Langkah 1. Untuk HiveMQ Cloud, ganti `ISI-CLUSTER` pada URL dengan
   alamat cluster, lalu isi **Username** dan **Password**.
3. Untuk broker publik, tekan **Buat Topic Unik**.
4. Tekan **Hubungkan**. Status **Broker** harus menjadi **Terhubung**.
5. Pada bagian **Pengaturan untuk config.py Alat**, tekan **Salin**.

### Langkah 3 - Isi config.py dan upload ke ESP32 (Thonny IDE)

1. Thonny: **Run -> Configure interpreter -> MicroPython (ESP32)**, pilih port COM Lolin32 Lite.
2. **Tools -> Manage packages**, install `micropython-umqtt.simple`.
3. Buka `config.py`:
   - isi `WIFI_NETWORKS` (boleh lebih dari satu; alat mencoba berurutan, misalnya WiFi pabrik lalu hotspot HP);
   - hapus blok `MQTT_BROKER` sampai `MQTT_TOPIC_STATUS`, lalu tempel teks yang disalin dari web;
   - jika memakai HiveMQ Cloud, ganti `ISI_PASSWORD_BROKER` dengan password broker.
4. Upload folder `lib/`, `config.py`, dan `main.py` ke root `/` ESP32, lalu tekan tombol **EN/RST** di board.
5. Jangan commit `config.py` yang berisi password WiFi/broker asli.

### Langkah 4 - Cek koneksi

| Yang terlihat | Arti |
| --- | --- |
| LCD `WiFi Connected` + IP | WiFi berhasil. |
| LCD `MQTT Connected` | Alat tersambung ke broker. |
| Web: **Alat: Online · ESP32-YPTI-01 · 192.168.x.x** | Web menerima tanda online dari alat. Siap dipakai. |
| Web: **Alat: Belum terdeteksi** | Broker atau topic di `config.py` berbeda dengan web, atau alat belum menyala. |
| Web: **Alat: Offline** | Alat pernah tersambung lalu putus (listrik/WiFi). Alat mencoba sambung ulang sendiri tiap 15 detik. |
| LCD `WiFi Gagal` | Nama/password WiFi salah, atau WiFi 5 GHz. |
| LCD `MQTT Gagal` | Alamat broker, port, `MQTT_SSL`, atau username/password salah. |

Lalu uji: mode **Daftarkan Tag** -> tap tag -> isi kode unit (mis. `TOL-001-U01`) -> **Pasangkan Tag**. Setelah itu
mode **Pinjam** dan **Kembali**. LCD menampilkan `Pinjam OK` / `Kembali OK` dan buzzer berbunyi.

## Alur Kerja Mode

| Mode alat | Yang terjadi di `/rfid` |
| --- | --- |
| `REGISTER` (Daftarkan Tag) | Admin mengisi atau menembak barcode kode unit (`TOL-001-U01`), lalu tag dipasangkan ke `ToolUnit.rfidUid`. |
| `CHECK-OUT` (Pinjam) | Unit berstatus `TERSEDIA` dicari dari UID. Admin memilih karyawan peminjam dan tenggat, lalu `LoanTransaction` dibuat. |
| `CHECK-IN` (Kembali) | Pinjaman aktif unit dicari dari UID. Admin mengisi `usedMinutes` dan kondisi, lalu `ReturnTransaction` dibuat. |

Mode bisa diganti dari tombol fisik alat (GPIO 14) atau dari tab mode di web (web mengirim `{"set_mode": ...}`).
Tombol GPIO 26 memaksa sambung ulang WiFi/MQTT.

## Kontrak MQTT

| Topic (bawaan) | Arah | Payload |
| --- | --- | --- |
| `ypti/rfid/scan` | alat -> web | `{"uid":"A3 4F 2B 11","mode":"checkout","device_id":"ESP32-YPTI-01"}` |
| `ypti/rfid/response` | web -> alat | `{"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"}`, tanda terima `{"uid":"...","ok":true,"tool":"TOL-001-U01","msg":"Lanjut di Web","pending":true}`, atau `{"set_mode":"checkin"}` |
| `ypti/rfid/status` | alat -> web (retained) | `{"online":true,"device_id":"ESP32-YPTI-01","ip":"192.168.1.20","mode":"checkout"}`; Last Will `{"online":false,...}` |

Topic status selalu diturunkan dari topic scan (akhiran `/scan` diganti `/status`), di web maupun di alat.

Perilaku tap:

- UID dibaca lengkap 4, 7, atau 10 byte. Tag stiker 7 byte (NTAG/Ultralight) yang didaftarkan dengan firmware
  lama tersimpan sebagai `88 04 ...` (terpotong); lepas tag tersebut di halaman Stasiun RFID lalu daftarkan ulang.
  Kartu/gantungan kunci MIFARE Classic 4 byte tidak berubah.
- Tag yang dibiarkan menempel hanya terkirim sekali. Tag yang sama baru terkirim lagi setelah diangkat minimal
  1,5 detik. Web juga mengabaikan tap ulang tag yang sedang diproses agar form admin tidak terhapus.
- Setiap tap valid langsung dibalas web (`pending`, nada pendek, LCD `Lanjut di Web`). Bila 6 detik tanpa balasan,
  LCD menampilkan `Web tdk respon` / `Buka menu RFID`: halaman Stasiun RFID belum dibuka atau broker/topic berbeda.

Keandalan koneksi firmware:

- ping MQTT tiap 20 detik (keepalive 60 detik) agar broker tidak memutus alat saat tidak ada tap;
- sambung ulang otomatis WiFi + MQTT tiap 15 detik bila putus, dengan batas tunggu WiFi 5 detik dan koneksi
  broker 5 detik (umqtt.simple baru) agar alat tidak lama membeku;
- `MISO` di `GPIO 12` adalah pin strapping ESP32. Jika alat gagal boot saat RC522 terpasang, cabut kabel MISO saat
  menyalakan atau pindahkan MISO ke pin lain dan sesuaikan `PIN_SPI_MISO`;
- TLS (`MQTT_SSL = True`) mendukung `umqtt.simple` versi lama (`ssl_params`) maupun baru (`SSLContext`).
  ESP32 tidak membawa bundle sertifikat CA, jadi sertifikat server tidak diverifikasi; koneksi tetap terenkripsi.

## Broker Produksi (Mosquitto di Server Pabrik)

Broker publik hanya untuk uji coba, karena siapa pun bisa publish ke topic yang sama. Web tetap mewajibkan
konfirmasi admin untuk setiap transaksi, jadi tap palsu tidak bisa membuat transaksi sendiri. Untuk produksi:

```conf
listener 1883
listener 9001
protocol websockets
allow_anonymous false
password_file /mosquitto/config/passwd
```

Lalu:

- isi `MQTT_BROKER` (IP server), `MQTT_USER`, dan `MQTT_PASS` di `config.py`;
- set `NEXT_PUBLIC_RFID_MQTT_URL=ws://IP-SERVER:9001` saat build web. Variabel ini sekaligus mendaftarkan origin
  tersebut di CSP. Jika web disajikan lewat HTTPS (Caddy), gunakan `wss://` melalui reverse proxy, karena browser
  memblokir `ws://` dari halaman HTTPS.
