# Panduan Migrasi Windows ke Server Linux & Auto-Build (BE + FE + DB)

Panduan resmi memindahkan proyek **PT YPTI Tool Room & Inventory ERP** dari komputer Windows (`C:\Users\ghisy\Downloads\hackathon`) ke server Linux produksi (Ubuntu/Debian/RHEL/Rocky) lengkap dengan penyimpanan disk persisten non-root (`/opt/ypti-toolroom`) dan skrip auto-build **Backend + Frontend + PostgreSQL + Caddy + Auto-Backup**.

---

## Arsitektur Penyimpanan Aman (Non-Root & Non-RAM)

Seluruh data database PostgreSQL, cadangan harian, snapshot migrasi, dan sertifikat proxy Caddy disimpan di disk fisik host melalui skrip `deploy/linux/init-storage.sh`:

```
/opt/ypti-toolroom/
├── postgres/       -> Bind-mount data PostgreSQL 16 (persisten antar reboot)
├── backups/        -> Hasil pg_dump harian terkompresi (.sql.gz, retensi 14 hari)
├── caddy-data/     -> Sertifikat internal / Let's Encrypt
├── caddy-config/   -> Konfigurasi runtime reverse proxy
├── snapshot/       -> File snapshot migrasi (ypti-db-snapshot.json)
└── certs/          -> Salinan CA lokal untuk HP/tablet scanner (ypti-local-ca.crt)
```

> **Keamanan Path**: Skrip `init-storage.sh` otomatis menolak direktori root (`/`), direktori OS (`/bin`, `/etc`, `/usr`, `/var`, `/root`, `/tmp`, `/proc`, `/sys`, dll.), dan menolak filesystem volatil `tmpfs`/`ramfs` agar database tidak pernah terhapus saat server restart.

---

## Langkah 1: Siapkan Snapshot Data (Opsional Jika Migrasi dari DB Lama)

Jika ingin membawa data transaksi/master dari database sumber (misal Supabase) sebelum menyalin proyek ke Linux, jalankan di Windows:

```powershell
cd C:\Users\ghisy\Downloads\hackathon
deploy\export-migration-bundle.bat
```

Berkas snapshot akan tersimpan di `deploy\snapshot\ypti-db-snapshot.json`.

---

## Langkah 2: Salin Proyek dari Windows ke Server Linux

Salin hanya source code dan aset penting. **Jangan** menyalin `node_modules`, `.next`, `desktop\node_modules`, `desktop\dist`, dan `.env` lokal Windows (karena biner native Windows tidak kompatibel dengan kontainer Linux dan akan di-build bersih di dalam Docker).

### Opsi A — Staging `robocopy` + `scp` (PowerShell Windows)

```powershell
# 1. Buat folder staging bersih tanpa folder berat & .env lokal Windows
$src = "C:\Users\ghisy\Downloads\hackathon"
$dst = "$env:TEMP\ypti-linux-bundle"
if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }

robocopy $src $dst /E /XD node_modules .next .git dist backups data certs /XF .env .env.local .env.server *.tsbuildinfo dev.db

# 2. Kompres menjadi zip atau tar (tar bawaan Windows 10/11)
tar -czf "$env:TEMP\ypti-toolroom-linux.tar.gz" -C $dst .

# 3. Kirim ke server Linux (ganti user@IP-SERVER-LINUX)
scp "$env:TEMP\ypti-toolroom-linux.tar.gz" user@IP-SERVER-LINUX:/tmp/
```

Lalu di **server Linux**, ekstrak ke folder aplikasi (misal `/opt/ypti-app` atau `~/ypti-toolroom`):

```bash
sudo mkdir -p /opt/ypti-app
sudo chown -R "$USER":"$USER" /opt/ypti-app
tar -xzf /tmp/ypti-toolroom-linux.tar.gz -C /opt/ypti-app
rm -f /tmp/ypti-toolroom-linux.tar.gz
cd /opt/ypti-app
```

### Opsi B — `rsync` dari Git Bash / WSL di Windows

```bash
rsync -avz --progress \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude '.git' \
  --exclude 'desktop/node_modules' \
  --exclude 'desktop/dist' \
  --exclude 'backups' \
  --exclude 'data' \
  --exclude 'deploy/certs' \
  --include 'deploy/.env.example' \
  --exclude '.env' \
  --exclude '.env.*' \
  --exclude 'prisma/*.db' \
  /mnt/c/Users/ghisy/Downloads/hackathon/ user@IP-SERVER-LINUX:/opt/ypti-app/
```

---

## Langkah 3: Bersihkan CRLF ke LF & Berikan Izin Eksekusi

Berkas yang pernah disentuh di Windows dapat memiliki akhiran baris CRLF (`\r\n`). Jalankan di server Linux sebelum mengeksekusi skrip `.sh`:

```bash
cd /opt/ypti-app

# Bersihkan CRLF -> LF (pilih salah satu)
sed -i 's/\r$//' deploy/linux/*.sh
# atau jika dos2unix terpasang: dos2unix deploy/linux/*.sh

# Berikan izin eksekusi
chmod +x deploy/linux/*.sh

# Uji validitas sintaks shell sebelum dijalankan
bash -n deploy/linux/init-storage.sh deploy/linux/auto-build.sh deploy/linux/backup-now.sh deploy/linux/restore-backup.sh
```

---

## Langkah 4: Buka Port Firewall Server Linux

### Ubuntu / Debian (`ufw`)
```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 3000/tcp
sudo ufw reload
```

### RHEL / Rocky / AlmaLinux (`firewalld`)
```bash
sudo firewall-cmd --permanent --add-port=80/tcp
sudo firewall-cmd --permanent --add-port=443/tcp
sudo firewall-cmd --permanent --add-port=3000/tcp
sudo firewall-cmd --reload
```

---

## Langkah 5: Jalankan Auto-Build All-in-One (BE + FE + DB)

Pastikan **Docker Engine** dan **Docker Compose plugin** sudah terpasang di Linux, lalu jalankan:

```bash
cd /opt/ypti-app
sudo ./deploy/linux/auto-build.sh
```

Jika ingin menentukan direktori penyimpanan disk selain `/opt/ypti-toolroom` (tetap non-root & non-sistem):

```bash
sudo ./deploy/linux/auto-build.sh /srv/ypti-toolroom
```

Skrip `auto-build.sh` otomatis menjalankan seluruh rangkaian:
1. Validasi Docker & Docker Compose.
2. Membuat direktori persisten di `/opt/ypti-toolroom` (`postgres`, `backups`, `caddy-data`, `caddy-config`, `snapshot`, `certs`) via `init-storage.sh`.
3. Membuat `.env.server` aman dengan sandi PostgreSQL & `NEXTAUTH_SECRET` kriptografis acak pada instalasi pertama.
4. Membuild image Next.js Standalone (Frontend + Backend API + Prisma CLI) dan menyalakan `db`, `app`, `caddy`, dan `db-backup`.
5. Menunggu `pg_isready`, menjalankan `scripts/bootstrap-db.mjs` (Prisma Push + restore snapshot / seed Excel + `backfill-v2`), dan memverifikasi `/api/health`.

---

## Utilitas Operasional Harian di Linux

- **Cek status seluruh container**:
  ```bash
  docker compose --env-file .env.server ps
  ```
- **Lihat log aplikasi realtime**:
  ```bash
  docker compose --env-file .env.server logs -f app
  ```
- **Backup database manual**:
  ```bash
  sudo ./deploy/linux/backup-now.sh
  ```
- **Restore database dari file backup**:
  ```bash
  sudo ./deploy/linux/restore-backup.sh /opt/ypti-toolroom/backups/ypti-db-YYYYMMDD-HHMMSS.sql.gz
  ```
- **Update setelah tarik kode baru**:
  ```bash
  sed -i 's/\r$//' deploy/linux/*.sh && chmod +x deploy/linux/*.sh
  sudo ./deploy/linux/auto-build.sh
  ```

---

## Kesiapan Integrasi Dashcam (Endpoint Telemetri)

Endpoint penerima telemetri otomatis tersedia pada `POST /api/tool-usage/telemetry` untuk integrasi sensor/Dashcam pada fase berikutnya:
- Header otorisasi: `x-telemetry-key: <DASHCAM_TELEMETRY_KEY>` (atur `DASHCAM_TELEMETRY_KEY` di `.env.server`, atau gunakan sesi Admin aktif).
- Payload JSON:
  ```json
  {
    "unitCode": "TOL-001-U01",
    "usageStartAt": "2026-11-25T22:00:00.000Z",
    "usageEndAt": "2026-11-26T00:30:00.000Z",
    "externalEventId": "CAM-CNC01-20261125-001",
    "employeeNik": "EMP-0101",
    "notes": "Deteksi pemakaian spindle otomatis"
  }
  ```
- Sistem mencatat `ToolUsageLog` dengan `trackingSource: "DASHCAM"` secara idempoten (`externalEventId` unik) dan memperbarui sisa umur pakai `ToolUnit`.
- **Sinkronisasi Jam NTP**: Pastikan layanan NTP Linux (`sudo timedatectl set-ntp true` atau `chrony`) dan perangkat Dashcam mengarah ke server waktu yang sama (zona `Asia/Jakarta`) agar selisih waktu antara input manual dan telemetri kamera tetap akurat.
