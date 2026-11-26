# PT YPTI Tool Room and Inventory ERP

Aplikasi sistem manajemen peminjaman perkakas presisi, pelacakan umur pakai tool berbasis QR, serah terima antar-shift, dan manajemen aset industri untuk **PT Yogya Precision Tooling Industries (PT YPTI)**.

---

## Ringkasan Progres & Fitur yang Sudah Dibangun

### 1. Modul Admin & Super Admin Tool Room
- **Beranda Dashboard (`/`)**: Ringkasan metrik operasional, grafik komposisi & distribusi stok, antrean prioritas keterlambatan.
- **Data Master Tool (`/master-tool`) & Inventaris (`/master-inventory`)**: Manajemen katalog lengkap termasuk harga satuan (`Rp`), batas umur pakai default (`maxLifeMinutes`), serta impor/ekspor Excel native (`SheetJS`).
- **Pelacakan Unit QR & Umur Pakai (`/scan-tool` & Modal Unit di Master Tool)**:
  - Penomoran unit individual (`ToolUnit`, contoh `TOL-001-U01`), pembuatan stiker QR siap cetak grid (`QrStickerModal`), dan scanner dual-mode USB + Kamera Webcam (`QrScannerModal`).
  - Pemantauan sisa umur pakai (menit), status kritis (`<= 15%`), riwayat penggunaan (`ToolUsageLog`), serta fitur **Reset Asah (`RESHARPEN`)**.
- **Data Karyawan & Akun Operator Otomatis (`/employees`)**: Pembuatan akun portal `OPERATOR` otomatis berbasis NIK karyawan (`EMP-XXXX`) lengkap dengan status sinkronisasi dan reset kata sandi.
- **Antrean Request Pinjam (`/requests`)**: Pemrosesan pengajuan pinjam dari Operator dengan scan QR unit hingga siap diambil (`SIAP_DIAMBIL`).
- **Loket Peminjaman (`/loans`), Pengembalian & Koreksi (`/returns`), & Monitoring (`/monitoring`)**: Peminjaman cepat barcode, verifikasi pengembalian (antrean pengajuan Operator + inspeksi kondisi `BAIK`/`PERLU_ASAH`/`RUSAK`/`HILANG` + pencatatan rentang jam pakai riil `Jam Mulai - Jam Selesai` / opsi `0 menit`), fitur koreksi kesalahan input Admin (edit/batal pinjaman, koreksi pengembalian, edit/revert pergantian shift, penyesuaian manual umur unit), serta pengingat keterlambatan WhatsApp ke pemegang fisik terakhir (`currentHolder`).
- **Audit Log & Laporan (`/history`) serta Manajemen Akun (`/users`)**: Pencatatan riwayat transaksi, analitik Live Time & persentase keausan, notifikasi sistem, dan kontrol akses khusus `SUPER_ADMIN`.

### 2. Portal Khusus Operator Produksi (`/operator`)
- **Isolasi Peran (`OPERATOR`) & Ganti Sandi Perdana**: Operator login memakai NIK dan sandi bawaan (`operator123`), lalu wajib mengganti ke kata sandi pribadi di `/operator/change-password` pada login pertama maupun setelah reset sandi oleh Admin.
- **3 Menu Utama Sederhana**:
  1. **1. Peminjaman (`/operator/request`)**: Pengajuan request pinjam alat/inventaris, dilanjutkan konfirmasi terima fisik setelah Admin memindai barcode unit (`SIAP_DIAMBIL`).
  2. **2. Pengembalian (`/operator/return`)**: Pencatatan jam pemakaian riil (`Jam Mulai - Jam Selesai` atau belum dipakai `0 menit`) dan kondisi untuk masuk antrean verifikasi loket Admin (`/returns`).
  3. **3. Pergantian Shift (`/operator/handover`)**: Input jam pemakaian riil, catatan kondisi, dan foto bukti opsional untuk mengalihkan tanggung jawab (`currentHolderId`) ke Operator shift berikutnya.

### 3. Keamanan Framework, Distribusi Hybrid (`.exe` + PWA), & Server 24/7
- **Next.js `16.4.6` (`output: 'standalone'`)**: Upgrade keamanan aktif beserta optimasi build produksi.
- **Halaman Unduhan Resmi (`/download`)**:
  - **Windows Desktop Client (`.exe`)**: Thin-client Electron di folder `desktop/` yang dikunci ke URL web pusat dan dirilis otomatis ke GitHub Releases via `.github/workflows/release-desktop.yml`.
  - **PWA 1-Klik**: `public/manifest.json`, ikon `192x192` / `512x512`, dan Service Worker `public/sw.js` (*Network-Only* untuk `/api/*` agar data stok selalu real-time).
- **Arsitektur Server 24/7 On-Premise PT YPTI**:
  - Stack Docker Compose (`docker-compose.yml`, `Dockerfile`, `deploy/caddy/Caddyfile`) berisi PostgreSQL 16 lokal, Next.js Standalone, Reverse Proxy HTTPS Caddy (+ opsi Cloudflare Tunnel), healthcheck (`/api/health`), dan backup harian otomatis (retensi 14 hari ke `backups/`).
  - Skrip migrasi & deploy 1-klik (`deploy-ypti-server.bat`, `scripts/db-snapshot.mjs`, `scripts/bootstrap-db.mjs`).

---

## Panduan Tim (Development, Migrasi DB, Server 24/7, & Rilis `.exe`)

### A. Menjalankan di Mode Development (Lokal Laptop)
1. Instal dependensi dan siapkan Prisma Client:
   ```powershell
   npm install
   npx prisma generate
   ```
2. Pastikan `.env` berisi `DATABASE_URL` PostgreSQL yang aktif. Jika database baru/belum tersinkron:
   - Jalankan `npx prisma db push` lalu `npx tsx prisma/backfill-v2.ts` (atau jalankan `npx prisma db seed` untuk data contoh awal dari `SAMPEL_DATABASE_INVENTARIS_TOOLS.xlsx`).
   - Jika `npx prisma db push` terhalang firewall jaringan ke Supabase, salin dan jalankan SQL di `prisma/migrations_manual_v2.sql` melalui **Supabase SQL Editor**, lalu jalankan `npx tsx prisma/backfill-v2.ts`.
3. Jalankan server pengembangan:
   ```powershell
   npm run dev
   ```
4. Sebelum commit/PR, wajib pastikan lolos:
   ```powershell
   npx impeccable detect src/
   npm run build
   ```

### B. Deploy Server 24/7 On-Premise di PC PT YPTI (Windows & Linux)
- **Server Linux (Ubuntu/Debian/RHEL — Penyimpanan Disk Lokal `/opt/ypti-toolroom`)**:
  Panduan lengkap salin dari Windows ke Linux, pembersihan CRLF, `chmod +x`, inisialisasi direktori persisten non-root (`deploy/linux/init-storage.sh`), dan auto-build penuh BE + FE + DB (`deploy/linux/auto-build.sh`) tersedia di **[deploy/LINUX_DEPLOY_README.md](deploy/LINUX_DEPLOY_README.md)**.
- **Server Windows (Docker Desktop)**: Panduan tersedia di [deploy/SERVER_SETUP_GUIDE.md](deploy/SERVER_SETUP_GUIDE.md). Ringkasnya:
1. *(Opsional jika memindahkan data dari Supabase)* Dari laptop/jaringan yang terhubung ke database sumber, jalankan:
   ```powershell
   deploy\export-migration-bundle.bat
   ```
   Berkas snapshot akan tersimpan ke `deploy\snapshot\ypti-db-snapshot.json`.
2. Di PC Server PT YPTI (pastikan **Docker Desktop** terpasang dan menyala), klik kanan **`deploy-ypti-server.bat`** lalu pilih **Run as administrator**.
3. Skrip otomatis membuat `.env.server`, menyalakan container 24/7 (`db`, `app`, `caddy`, `db-backup`), mendorong skema Prisma, memulihkan snapshot (atau seed Excel jika tanpa snapshot), menjalankan `backfill-v2`, serta memverifikasi `/api/health`.
4. Utilitas harian tambahan tersedia di `deploy\backup-now.bat` dan `deploy\restore-backup.bat` (serta `deploy/linux/backup-now.sh` dan `deploy/linux/restore-backup.sh` di Linux).

### C. Deploy ke Vercel (Cloud Hosting)
1. Impor repositori ke dashboard **Vercel** (`Framework Preset`: Next.js). `vercel.json` otomatis menjalankan `scripts/vercel-build.mjs` yang mengeksekusi `prisma generate`, `prisma db push`, inisialisasi seed otomatis jika database baru masih kosong, lalu `next build`.
2. Hubungkan database **Vercel Postgres / Prisma Postgres / Supabase** atau salin variabel dari `.env.example` ke **Project Settings -> Environment Variables**:
   - `DATABASE_URL`: String PostgreSQL (atau `POSTGRES_PRISMA_URL` dari Vercel Storage; untuk Supabase gunakan **Transaction Pooler** `port 6543` dengan `?pgbouncer=true&sslmode=require`).
   - `DIRECT_URL`: String PostgreSQL langsung (`port 5432` atau `POSTGRES_URL_NON_POOLING`).
   - `NEXTAUTH_SECRET`: String acak minimal 32 karakter untuk tanda tangan sesi HMAC cookie.
   - `NEXT_PUBLIC_APP_NAME`, `NEXT_PUBLIC_DESKTOP_RELEASE_URL`, `DESKTOP_EXE_DIRECT_URL` (opsional), dan `DASHCAM_TELEMETRY_KEY` (opsional untuk webhook sensor/Dashcam).

### D. Menerbitkan Installer Windows `.exe` via GitHub Actions
1. Masuk ke **GitHub Repository -> Settings -> Secrets and variables -> Actions**.
2. Tambahkan `DESKTOP_APP_URL` berisi URL produksi aplikasi (contoh URL Vercel atau domain server lokal PT YPTI).
3. Push tag rilis (contoh `git tag v1.0.0 && git push origin v1.0.0`) atau jalankan workflow *Release Windows Desktop Installer* secara manual; file `PT-YPTI-ToolRoom-Setup-*.exe` akan otomatis terbit di **GitHub Releases** dan tersambung ke halaman `/download`.

### E. Menjalankan Cepat di Windows (Mode Script Lokal Lama)
Jika hanya ingin mencoba lokal tanpa Docker setelah Node.js dan `.env` siap:
- `install-desktop-app.bat` untuk memasang shortcut Desktop Windows.
- `run-desktop.bat` untuk menyalakan `npm run start` di jendela Edge/Chrome mandiri.
- `start.bat` untuk mode browser development biasa di `http://localhost:3000`.

---

## Akun Login Bawaan Sistem

### Super Admin (Pimpinan / Kepala Tool Room)
- ID Pengguna: `10001`
- Kata Sandi bawaan: `admin123`
- Akses penuh seluruh master data, transaksi, audit log, dan manajemen akun (`/users`).

### Admin (Petugas Loket Tool Room)
- ID Pengguna: `10002`
- Kata Sandi bawaan: `admin123`
- Mengelola antrean `/requests`, cek QR `/scan-tool`, peminjaman, pengembalian, monitoring, serta data master (tanpa `/users`).

### Operator Produksi (Portal Operator - `/operator/login` & PWA)
- URL Masuk Khusus Operator: `/operator/login` (terpisah penuh dari halaman login Admin `/login`)
- ID Pengguna: NIK KTP 16 digit angka (contoh `3404071504950001`, opsional kode badge internal `EMP-0101`)
- Kata Sandi awal: `operator123` (wajib diganti kata sandi pribadi baru saat login perdana)
- Otomatis dibuat saat menambah karyawan atau melalui `backfill-v2.ts` / tombol sinkronisasi akun di `/employees`.
