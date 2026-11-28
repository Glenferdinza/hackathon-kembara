# PT YPTI Tool Room and Inventory ERP

Aplikasi manajemen peminjaman perkakas presisi, pelacakan umur pakai tool berbasis **Barcode 1D (Code 128) & QR**, serah terima antar-shift, notifikasi latar belakang Web Push, dan manajemen aset industri untuk **PT Yogya Precision Tooling Industries (PT YPTI)**.

---

## Cara Akses Sistem & Pemasangan Aplikasi

### 1. Rute Akses Web & Portal Login

| Peran / Tujuan | Alamat URL | Keterangan Cara Akses |
| :--- | :--- | :--- |
| **Login Terpadu (Utama)** | `/login` | Menyediakan dua tab akses dalam satu halaman: **Portal Operator** (NIK KTP 16 digit) dan **Admin Tool Room** (ID Admin). Gunakan `?mode=admin` untuk tab Admin atau `?mode=operator` untuk tab Operator langsung. |
| **Redirect Login Operator** | `/operator/login` | Rute pintas lama yang otomatis mengarahkan ke `/login?mode=operator` memakai **16 digit NIK KTP**. |
| **Dasbor Admin & Super Admin** | `/` | Terbuka setelah login sebagai `ADMIN` atau `SUPER_ADMIN`. |
| **Portal Operator Produksi** | `/operator` | Terbuka setelah login sebagai `OPERATOR`. Menampilkan 3 menu utama: **Peminjaman**, **Pengembalian**, dan **Pergantian Shift**. |
| **Pasang Web App (PWA) Operator** | `/download` | Halaman publik khusus pemasangan aplikasi mobile Operator (`manifest.json`, langsung membuka `/operator`). |
| **Unduh Aplikasi Admin (`.exe` & PWA)** | `/download/admin` | Rute tersembunyi (`noindex`) untuk mengunduh **Windows Desktop Client (`.exe`)** maupun **PWA Admin Tool Room** (`admin-manifest.json`). Wajib login Admin/Super Admin atau verifikasi ID + kata sandi Admin. |

### 2. Pemasangan di HP/Tablet (PWA) & PC Loket (`.exe`)
- **Android (Chrome / Edge)**: Buka `/download` (untuk Operator) atau `/download/admin` (untuk Admin) -> klik tombol **Pasang Web App (PWA)** -> ikuti prompt instalasi ke layar utama.
- **iPhone / iPad (Safari)**: Buka URL yang sesuai di Safari -> ketuk ikon **Share** (`Bagikan`) -> pilih **Add to Home Screen** (`Tambahkan ke Layar Utama`).
- **Windows PC Loket (`.exe`)**: Buka `/download/admin` dengan akun Admin -> verifikasi nama perangkat & keperluan -> unduh `PT-YPTI-ToolRoom-Setup-*.exe` (jika muncul Windows SmartScreen, klik **More info** -> **Run anyway**).

### 3. Mengaktifkan Notifikasi Latar Belakang (Web Push)
- Setelah masuk di portal masing-masing, tekan tombol aktivasi notifikasi pada **Header** (ikon lonceng/status push) dan izinkan izin notifikasi browser/OS agar pengingat barang siap diambil, oper shift masuk, umur tool kritis (`<= 15%`), dan keterlambatan tetap muncul meski layar terkunci.
- Pada iOS/iPadOS, notifikasi push hanya aktif setelah Web App dipasang ke **Layar Utama (PWA)** terlebih dahulu.

### 4. Pemindai Barcode & Stiker Unit
- **PC Loket USB Scanner**: Halaman `/loans`, `/returns`, `/requests`, dan `/scan-tool` mendengarkan tembakan USB barcode scanner (*keyboard wedge*) secara otomatis tanpa klik kolom input.
- **Kamera HP/Webcam**: Klik tombol **Scan Barcode** untuk membuka mode kamera *wide-box* yang membaca Barcode 1D (`Code 128`, `Code 39`, `EAN`, `ITF`) maupun QR bawaan supplier.

---

## Peran Pengguna & Mekanisme Akses Akun

### 1. Super Admin (`SUPER_ADMIN`)
- **Halaman Login**: `/login` (tab **Admin Tool Room** atau `/login?mode=admin`)
- **Identitas Masuk**: ID pengguna numeric khusus pimpinan/kepala Tool Room yang dikelola pada sistem.
- **Hak Akses**: Akses penuh seluruh master data, transaksi, koreksi admin, audit log, ekspor Excel, `/download/admin`, dan manajemen akun (`/users`).

### 2. Admin Tool Room (`ADMIN`)
- **Halaman Login**: `/login` (tab **Admin Tool Room** atau `/login?mode=admin`)
- **Identitas Masuk**: ID petugas loket yang terdaftar di `/users`.
- **Hak Akses**: Mengelola antrean `/requests`, cek barcode `/scan-tool`, peminjaman (`/loans`), pengembalian & koreksi (`/returns`), monitoring keterlambatan (`/monitoring`), master tool/inventaris, serta data karyawan (`/employees`), tanpa akses `/users`.

### 3. Operator Produksi (`OPERATOR`)
- **Halaman Login**: `/login?mode=operator` (atau `/login` tab **Portal Operator**; rute `/operator/login` otomatis mengarahkan ke sini)
- **Identitas Masuk**: **NIK KTP 16 digit angka** karyawan aktif yang terdaftar dan sudah memiliki akun aktif.
- **Kredensial & Login Perdana**: Kata sandi awal diberikan oleh petugas Admin Tool Room. Pada login pertama kali (atau setelah reset kata sandi oleh Admin di `/employees`), sistem wajib mengarahkan Operator ke `/operator/change-password` untuk membuat kata sandi pribadi baru.
- **Aktivasi Akun Operator**: Akun `OPERATOR` otomatis dibuat saat Admin menambah karyawan baru di `/employees`, diaktifkan per karyawan via tombol **+ Aktifkan Login**, atau disinkronkan massal via `prisma/backfill-v2.ts` (sistem tidak membuat akun otomatis di tengah form login).

---

## Ringkasan Fitur Utama

### 1. Modul Admin & Super Admin Tool Room
- **Beranda Dashboard (`/`)**: Ringkasan KPI stok & keterlambatan berbasis agregasi SQL cepat, grafik komposisi & distribusi stok, dan antrean tindakan prioritas.
- **Master Tool (`/master-tool`) & Inventaris (`/master-inventory`)**: Manajemen katalog termasuk harga satuan (`Rp`), batas umur pakai default (`maxLifeMinutes`), dan impor/ekspor Excel native (`SheetJS`).
- **Pelacakan Unit Barcode & Umur Pakai (`/scan-tool` & Modal Unit di Master Tool)**:
  - Penomoran unit individual (`ToolUnit`, contoh `TOL-001-U01`), generator stiker **Barcode 1D Code 128** siap cetak 2 ukuran (**Ringkas** & **Standar**), dan pemindai dual-mode USB + Kamera (`QrScannerModal`).
  - Pemantauan sisa umur pakai (menit), peringatan kritis (`<= 15%`), riwayat penggunaan (`ToolUsageLog`), koreksi manual, serta fitur **Reset Asah (`RESHARPEN`)**.
- **Data Karyawan (`/employees`)**: Pengelolaan karyawan ber-NIK 16 digit, cetak kartu ID, dan sinkronisasi/reset akun portal `OPERATOR`.
- **Antrean Request Pinjam (`/requests`)**: Pemrosesan pengajuan pinjam dari Operator dengan scan barcode unit hingga siap diambil (`SIAP_DIAMBIL`).
- **Loket Peminjaman (`/loans`), Pengembalian & Koreksi (`/returns`), & Monitoring (`/monitoring`)**:
  - Peminjaman cepat barcode di loket.
  - Verifikasi pengembalian dari antrean Operator maupun loket langsung, inspeksi kondisi (`BAIK`/`PERLU_ASAH`/`RUSAK`/`HILANG`), pencatatan rentang jam pakai riil (`Jam Mulai - Jam Selesai` atau `0 menit`), serta fitur koreksi admin (edit/batal pinjaman, koreksi pengembalian dengan proteksi status unit, edit/revert oper shift).
  - Monitoring keterlambatan & tombol pengingat WhatsApp/Email yang menampilkan dan mengarah ke pemegang fisik terakhir (`currentHolder`).
- **Riwayat & Laporan (`/history`) serta Manajemen Akun (`/users`)**: Rekap transaksi, frekuensi pemakaian, keterlambatan, umur pakai & servis, audit log, dan ekspor Excel per kategori laporan.

### 2. Portal Khusus Operator Produksi (`/operator`)
1. **1. Peminjaman Alat (`/operator/request`)**: Pengajuan request pinjam tool/inventaris beserta antrean status (`MENUNGGU_ADMIN` -> `SIAP_DIAMBIL`) dan konfirmasi terima fisik.
2. **2. Pengembalian Alat (`/operator/return`)**: Pemindaian/pemilihan alat yang sedang dipegang, input jam pemakaian riil dan kondisi fisik untuk masuk ke antrean verifikasi Admin (`/returns`).
3. **3. Pergantian Shift (`/operator/handover`)**: Input jam pemakaian riil, catatan kondisi, dan lampiran foto bukti opsional terkompresi untuk mengalihkan tanggung jawab (`currentHolderId`) ke Operator shift berikutnya.

### 3. Keamanan, Web Push, Distribusi Hybrid, & Server 24/7
- **Next.js `16.4.6` (`output: 'standalone'`)**: Token sesi cookie HMAC-SHA256 berbatas kedaluwarsa (`exp`), pembatasan API & rute `OPERATOR` di `src/proxy.ts`, serta proteksi atomik transaksi PostgreSQL (`$transaction` & `pg_advisory_xact_lock`).
- **Web Push Notifications (`web-push`) + Vercel Cron**: Endpoint `/api/notifications/push` untuk manajemen langganan dan `/api/cron/overdue-push` untuk pengingat harian keterlambatan.
- **PWA + Electron Desktop Client**: Service Worker `public/sw.js` (*Network-Only* untuk `/api/*` + event `push`/`notificationclick`), manifest terpisah Operator (`/manifest.json`) vs Admin (`/admin-manifest.json`), serta desktop thin-client di folder `desktop/`.
- **Arsitektur Server 24/7 On-Premise PT YPTI**: Stack Docker Compose (`docker-compose.yml`, `Dockerfile`, `deploy/caddy/Caddyfile`) berisi PostgreSQL 16 lokal, Next.js Standalone, Reverse Proxy HTTPS Caddy (+ opsi Cloudflare Tunnel), healthcheck (`/api/health`), backup harian otomatis, dan skrip snapshot (`scripts/db-snapshot.mjs`, `scripts/bootstrap-db.mjs`).

---

## Panduan Tim (Development, Migrasi DB, Server 24/7, & Rilis `.exe`)

### A. Menjalankan di Mode Development (Lokal Laptop)
1. Instal dependensi dan siapkan Prisma Client:
   ```powershell
   npm install
   npx prisma generate
   ```
2. Salin `.env.example` menjadi `.env` lalu isi `DATABASE_URL`, `DIRECT_URL`, dan `NEXTAUTH_SECRET`. Jika database baru/belum tersinkron:
   - Jalankan `npx prisma db push` lalu `npx tsx prisma/backfill-v2.ts` (atau `npx prisma db seed` untuk data contoh dari `SAMPEL_DATABASE_INVENTARIS_TOOLS.xlsx`).
   - Jika port `5432` terhalang firewall jaringan, jalankan SQL di `prisma/migrations_manual_v2.sql` melalui **Supabase SQL Editor**, lalu jalankan `npx tsx prisma/backfill-v2.ts`.
3. Jalankan server pengembangan (`http://localhost:3000`):
   ```powershell
   npm run dev
   ```
4. Sebelum commit/PR, wajib pastikan seluruh pemeriksaan lulus:
   ```powershell
   npx tsc --noEmit
   npx eslint src/
   npx impeccable detect src/
   npm run build
   ```

### B. Deploy Server 24/7 On-Premise di PC PT YPTI (Windows & Linux)
- **Server Linux (Ubuntu/Debian/RHEL — Penyimpanan Disk Lokal `/opt/ypti-toolroom`)**: Panduan lengkap tersedia di **[deploy/LINUX_DEPLOY_README.md](deploy/LINUX_DEPLOY_README.md)**.
- **Server Windows (Docker Desktop)**: Panduan tersedia di **[deploy/SERVER_SETUP_GUIDE.md](deploy/SERVER_SETUP_GUIDE.md)**.
  1. *(Opsional jika memindahkan data dari Supabase)* Jalankan `deploy\export-migration-bundle.bat` untuk menyimpan snapshot ke `deploy\snapshot\ypti-db-snapshot.json`.
  2. Di PC Server PT YPTI (**Docker Desktop** aktif), klik kanan **`deploy-ypti-server.bat`** -> **Run as administrator**.
  3. Utilitas backup & pemulihan tersedia di `deploy\backup-now.bat` dan `deploy\restore-backup.bat` (serta `deploy/linux/backup-now.sh` dan `deploy/linux/restore-backup.sh`).

### C. Deploy ke Vercel (Cloud Hosting)
1. Impor repositori ke dashboard **Vercel** (`Framework Preset`: Next.js). `vercel.json` menjalankan `scripts/vercel-build.mjs` (`prisma generate`, `prisma db push`, backfill/seed awal jika DB kosong, dan `next build`) serta cron harian `/api/cron/overdue-push`.
2. Atur **Environment Variables** sesuai `.env.example`:
   - `DATABASE_URL` (Transaction Pooler port `6543` dengan `?pgbouncer=true&sslmode=require`) & `DIRECT_URL` (Direct/Session port `5432`).
   - `NEXTAUTH_SECRET` atau `SESSION_SECRET` (acak minimal 32 karakter; wajib ada pada mode `production`).
   - `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, dan `CRON_SECRET` (untuk Web Push & Vercel Cron; generate key sekali via `npx web-push generate-vapid-keys --json`).
   - `NEXT_PUBLIC_APP_NAME`, `NEXT_PUBLIC_DESKTOP_RELEASE_URL`, `DESKTOP_EXE_DIRECT_URL` (opsional), dan `DASHCAM_TELEMETRY_KEY` (opsional).

### D. Menerbitkan Installer Windows `.exe` via GitHub Actions
1. Masuk ke **GitHub Repository -> Settings -> Secrets and variables -> Actions**.
2. Tambahkan `DESKTOP_APP_URL` berisi URL produksi aplikasi (URL Vercel atau domain server lokal PT YPTI).
3. Push tag rilis (contoh `git tag v1.0.0 && git push origin v1.0.0`) atau jalankan workflow *Release Windows Desktop Installer* secara manual; file `PT-YPTI-ToolRoom-Setup-*.exe` akan terbit di **GitHub Releases** dan terhubung ke `/download/admin`.

### E. Menjalankan Cepat di Windows (Tanpa Docker)
Jika hanya ingin menjalankan lokal setelah Node.js dan `.env` siap:
- `install-desktop-app.bat` untuk memasang shortcut Desktop Windows.
- `run-desktop.bat` untuk menyalakan `npm run start` di jendela Edge/Chrome mandiri.
- `start.bat` untuk mode browser development biasa di `http://localhost:3000`.
