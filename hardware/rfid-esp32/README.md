# Alat RFID SmartTool-Check (ESP32 Lolin32 Lite + MFRC522)

Firmware MicroPython untuk pembaca tag RFID yang terhubung ke halaman **Stasiun RFID** (`/rfid`) di aplikasi web Tool Room.
Alat mengirim UID tag lewat MQTT, lalu admin mengonfirmasi transaksi di web. Peminjaman dan pengembalian dicatat
melalui API yang sama dengan loket (`/api/loans`, `/api/returns`), sehingga stok, status unit, umur pakai, dan audit
log tetap konsisten.

Rangkaian dan pinout: [WIRING_PINOUT.md](WIRING_PINOUT.md).

## Alur Kerja

| Mode alat | Yang terjadi di `/rfid` |
| --- | --- |
| `REGISTER` (Daftarkan Tag) | Admin mengisi atau menembak barcode kode unit (`TOL-001-U01`), lalu tag dipasangkan ke `ToolUnit.rfidUid`. |
| `CHECK-OUT` (Pinjam) | Unit berstatus `TERSEDIA` dicari dari UID. Admin memilih karyawan peminjam dan tenggat, lalu `LoanTransaction` dibuat. |
| `CHECK-IN` (Kembali) | Pinjaman aktif unit dicari dari UID. Admin mengisi `usedMinutes` dan kondisi, lalu `ReturnTransaction` dibuat. |

Mode bisa diganti dari tombol fisik alat (GPIO 14) atau dari tab mode di web (web mengirim `{"set_mode": ...}`).
Setelah transaksi, web membalas ke alat sehingga LCD/OLED menampilkan hasil dan buzzer berbunyi OK/gagal.

## Kontrak MQTT

- Topic scan `ypti/rfid/scan` (alat -> web): `{"uid":"A3 4F 2B 11","mode":"checkout","device_id":"ESP32-YPTI-01"}`
- Topic balasan `ypti/rfid/response` (web -> alat): `{"uid":"A3 4F 2B 11","ok":true,"tool":"TOL-001-U01","msg":"Pinjam OK"}`
  atau `{"set_mode":"checkin"}`

ESP32 memakai MQTT TCP (port `1883`), sedangkan browser memakai MQTT over WebSocket (`wss://...:8084/mqtt` untuk
broker publik EMQX, atau `ws://IP-SERVER:9001` untuk Mosquitto lokal). Keduanya harus menunjuk broker yang sama.

## Setup Alat (Thonny IDE)

1. Thonny: **Run -> Configure interpreter -> MicroPython (ESP32)**, pilih port COM Lolin32 Lite.
2. **Tools -> Manage packages**, install `micropython-umqtt.simple`.
3. Salin `config.py`, isi `WIFI_SSID`/`WIFI_PASS` (jangan commit nilai asli), dan sesuaikan `MQTT_BROKER`.
4. Upload folder `lib/`, `config.py`, dan `main.py` ke root `/` ESP32, lalu reset board.

## Broker Produksi (Mosquitto di Server Pabrik)

Broker publik `broker.emqx.io` hanya untuk uji coba, karena siapa pun bisa publish ke topic yang sama. Web tetap
mewajibkan konfirmasi admin untuk setiap transaksi, jadi tap palsu tidak bisa membuat transaksi sendiri. Meski
begitu, untuk produksi gunakan Mosquitto lokal:

```conf
listener 1883
listener 9001
protocol websockets
allow_anonymous false
password_file /mosquitto/config/passwd
```

Lalu:

- isi `MQTT_BROKER`, `MQTT_USER`, dan `MQTT_PASS` di `config.py`;
- set `NEXT_PUBLIC_RFID_MQTT_URL=ws://IP-SERVER:9001` saat build web. Variabel ini sekaligus mendaftarkan origin
  tersebut di CSP. Jika web disajikan lewat HTTPS (Caddy), gunakan `wss://` melalui reverse proxy, karena browser
  memblokir `ws://` dari halaman HTTPS.
