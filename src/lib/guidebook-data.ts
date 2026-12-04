export type GuideBlock =
  | { type: 'paragraph'; text: string; boldPrefix?: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; caption: string; headers: string[]; rows: string[][]; colWidths?: number[] }
  | { type: 'note'; label: string; text: string };

export interface GuideSubSection {
  id: string;
  code: string;
  title: string;
  actionLink?: string;
  actionLabel?: string;
  blocks: GuideBlock[];
  subheadings?: Array<{
    title: string;
    blocks: GuideBlock[];
  }>;
}

export interface GuideChapter {
  id: string;
  number: string;
  title: string;
  summary: string;
  actionLink?: string;
  actionLabel?: string;
  sections: GuideSubSection[];
}

export const GUIDEBOOK_META = {
  title: 'PANDUAN PENGGUNAAN WEBSITE',
  subtitle: 'SISTEM MANAJEMEN TOOL ROOM DAN INVENTARIS',
  company: 'PT YOGYA PRESISI TEHNIKATAMA INDUSTRI (PT YPTI)',
  audience: 'Panduan untuk Toolman, Admin, dan Operator',
  hardwareNote: 'termasuk Stasiun RFID (ESP32 & MFRC522), Barcode 1D, & Lokasi Rak Berjenjang',
  version: 'Versi 2.0',
  dateLabel: 'Desember 2026',
  fileName: 'PT_YPTI_Panduan_Penggunaan_Website.docx',
} as const;

export const GUIDEBOOK_CHAPTERS: GuideChapter[] = [
  {
    id: 'bab-1',
    number: 'BAB 1',
    title: 'PENDAHULUAN',
    summary: 'Tujuan sistem, pembagian peran pengguna, perangkat keras yang didukung, serta istilah dan status penting.',
    sections: [
      {
        id: 'sec-1-1',
        code: '1.1',
        title: 'Tujuan Dokumen',
        blocks: [
          {
            type: 'paragraph',
            text: 'Dokumen ini adalah panduan resmi penggunaan website Sistem Manajemen Tool Room dan Inventaris PT YPTI. Panduan disusun langkah demi langkah agar seluruh petugas Tool Room (Toolman), pengelola sistem (Admin), maupun Operator produksi dapat mengoperasikan sistem secara seragam dan bebas kesalahan input.',
          },
          {
            type: 'paragraph',
            text: 'Sistem ini digunakan untuk mencatat peminjaman dan pengembalian perkakas mesin (Tool) beserta aset umum (Inventaris), memisahkan barang habis pakai dan barang berumur pakai, melacak sisa umur pakai dalam satuan menit (termasuk akumulasi negatif dari nilai awal 0), mengelola lokasi penyimpanan berjenjang, serta melayani transaksi via Barcode 1D dan Stasiun RFID ESP32.',
          },
        ],
      },
      {
        id: 'sec-1-2',
        code: '1.2',
        title: 'Peran Pengguna',
        blocks: [
          {
            type: 'paragraph',
            text: 'Setiap akun pengguna memiliki satu peran aktif dan hanya dapat login pada satu perangkat dalam satu waktu untuk menjaga akuntabilitas penanggung jawab transaksi.',
          },
          {
            type: 'table',
            caption: 'Tabel 1.1 Peran pengguna dan hak akses',
            headers: ['Peran', 'Cara Login', 'Hak Akses & Menu Utama'],
            colWidths: [1587, 2381, 3969],
            rows: [
              [
                'Admin',
                'Tab Toolman & Admin (ID Pengguna dan kata sandi)',
                'Seluruh menu operasional & master data, Manajemen Akun (/users), serta persetujuan pengurangan atau penghapusan stok (/stock-control).',
              ],
              [
                'Toolman',
                'Tab Toolman & Admin (ID Pengguna dan kata sandi)',
                'Beranda, Cek Barcode & Umur Tool, Stasiun RFID, Data Tool, Data Inventaris, Data Karyawan, Antrean Request Pinjam, Peminjaman, Pengembalian, Monitoring Keterlambatan, Riwayat & Laporan, serta Kontrol Stok (pengajuan ke Admin).',
              ],
              [
                'Operator',
                'Tab Portal Operator (NIK 7 digit dan kata sandi)',
                'Portal Operator: Beranda Operator, Peminjaman Alat, Pengembalian Alat, Pergantian Shift (Oper Shift), serta Laman Bantuan (/help).',
              ],
            ],
          },
        ],
      },
      {
        id: 'sec-1-3',
        code: '1.3',
        title: 'Perangkat yang Didukung',
        blocks: [
          {
            type: 'list',
            ordered: false,
            items: [
              'Komputer loket Tool Room: browser Google Chrome atau Microsoft Edge versi terbaru (disarankan untuk fitur Web Serial RFID USB), atau aplikasi desktop Windows (.exe) yang disediakan melalui menu Unduh Aplikasi.',
              'HP atau tablet Operator: browser Chrome (Android) atau Safari (iOS). Portal Operator dapat dipasang ke layar utama sebagai aplikasi web (PWA) dari halaman /download.',
              'Scanner barcode USB / IR: bekerja otomatis sebagai keyboard wedge. Cukup arahkan scanner ke stiker barcode alat (TOL-/INV-) maupun kartu barcode karyawan (USR-) tanpa perlu klik kolom pencarian terlebih dahulu.',
              'Printer label thermal: mendukung Xprinter XP-D4601B (203 DPI) melalui driver printer maupun cetak Raw TSPL via QZ Tray, serta cetak grid kertas A4 dan ekspor gambar PNG.',
              'Alat Stasiun RFID: mikrokontroler ESP32 Lolin32 Lite dengan modul pembaca RFID MFRC522, layar OLED 128x64, LCD 16x2 I2C, 3 tombol fisik (Mode, Mute, Reset), dan buzzer yang terhubung langsung ke komputer loket lewat kabel USB (atau WiFi cadangan).',
            ],
          },
        ],
      },
      {
        id: 'sec-1-4',
        code: '1.4',
        title: 'Istilah dan Status Penting',
        blocks: [
          {
            type: 'table',
            caption: 'Tabel 1.2 Status unit perkakas',
            headers: ['Status', 'Arti Operasional'],
            colWidths: [2200, 5737],
            rows: [
              ['TERSEDIA', 'Unit berada di rak Tool Room dan siap dipinjam.'],
              ['DISIAPKAN', 'Unit sudah dipindai Toolman untuk request operator dan menunggu operator menekan Terima Barang.'],
              ['DIPINJAM', 'Unit sedang dipegang oleh operator peminjam (atau penerima oper shift terakhir).'],
              ['PERLU_ASAH', 'Unit dikembalikan dalam keadaan tumpul/aus dan wajib diasah sebelum kembali ke stok TERSEDIA.'],
              ['RUSAK', 'Unit mengalami kerusakan dan masuk antrean servis/perawatan (tidak dapat dipinjam).'],
              ['HILANG', 'Unit hilang dan dicatat ke stok afkir setelah verifikasi.'],
            ],
          },
          {
            type: 'table',
            caption: 'Tabel 1.3 Status request pinjam, pengembalian, dan oper shift',
            headers: ['Status', 'Arti Operasional'],
            colWidths: [2500, 5437],
            rows: [
              ['MENUNGGU_ADMIN', 'Request pinjam dari Operator telah masuk dan menunggu Toolman menyiapkan fisik barang.'],
              ['SIAP_DIAMBIL', 'Toolman sudah memindai unit atau menyiapkan barang. Operator harus memeriksa fisik lalu klik Terima Barang atau Tolak.'],
              ['DITERIMA / SELESAI', 'Operator telah menerima barang dan transaksi pinjam resmi aktif (atau langsung SELESAI jika seluruh item berjenis Habis Pakai).'],
              ['DITOLAK', 'Request ditolak oleh Toolman atau penyiapan ditolak Operator karena fisik tidak sesuai.'],
              ['PENDING (Oper Shift)', 'Pengalihan shift telah dikirim oleh Shift 1 dan menunggu persetujuan Operator Shift 2.'],
              ['ACCEPTED / REJECTED', 'Pengalihan shift disetujui atau ditolak oleh Operator Shift 2.'],
            ],
          },
          {
            type: 'paragraph',
            boldPrefix: 'Umur Pakai & Nilai Default 0: ',
            text: 'Perkakas berumur pakai dapat diatur batas maksimalnya (misalnya 1200 menit) atau dibiarkan 0 saat pendaftaran awal. Jika diatur 0, sistem mengakumulasi durasi pemakaian menit ke nilai negatif (contoh: 0 menjadi -30, -90, dst.) untuk mencatat total waktu pemakaian hingga alat benar-benar aus tanpa memicu alarm 0% palsu.',
          },
          {
            type: 'paragraph',
            boldPrefix: 'Barang Habis Pakai vs Tidak Habis Pakai: ',
            text: 'Item habis pakai (seperti amplas, majun, atau cairan pembersih) ditandai Habis Pakai / Consumable. Item ini tidak membuat unit barcode individu, tidak memakai pencatatan umur pakai, dan langsung mengurangi stok saat diambil tanpa kewajiban pengembalian.',
          },
        ],
      },
    ],
  },
  {
    id: 'bab-2',
    number: 'BAB 2',
    title: 'AKSES KE SISTEM',
    summary: 'Tata cara login Toolman, Admin, dan Operator, kebijakan satu perangkat aktif, ganti sandi, serta instalasi PWA/.exe.',
    sections: [
      {
        id: 'sec-2-1',
        code: '2.1',
        title: 'Login sebagai Toolman atau Admin',
        actionLink: '/login',
        actionLabel: 'Buka Halaman Login',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka alamat website Tool Room PT YPTI pada browser komputer loket (Chrome/Edge) atau jalankan aplikasi desktop (.exe).',
              'Pada halaman login, pilih tab Toolman & Admin.',
              'Masukkan ID Toolman / Admin (contoh: 10001 untuk Admin, 10002 untuk Toolman) dan Kata Sandi.',
              'Klik tombol Masuk. Sistem membuka halaman Beranda Operasional Tool Room sesuai hak akses.',
            ],
          },
        ],
      },
      {
        id: 'sec-2-2',
        code: '2.2',
        title: 'Login sebagai Operator',
        actionLink: '/login',
        actionLabel: 'Buka Portal Operator',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka website pada HP atau tablet kerja, lalu pilih tab Portal Operator.',
              'Masukkan NIK Karyawan (7 Digit Angka) dan kata sandi Anda.',
              'Pada login pertama, gunakan kata sandi sementara yang diberikan oleh Toolman / Admin.',
              'Tekan tombol Masuk untuk membuka Beranda Portal Operator.',
            ],
          },
          {
            type: 'note',
            label: 'Catatan Akun Operator',
            text: 'Akun Operator dibuat melalui menu Data Karyawan oleh Toolman atau Admin. Jika NIK berstatus NONAKTIF atau belum diaktifkan, proses login akan ditolak.',
          },
        ],
      },
      {
        id: 'sec-2-3',
        code: '2.3',
        title: 'Mengganti Kata Sandi Awal',
        blocks: [
          {
            type: 'paragraph',
            text: 'Saat login pertama atau setelah kata sandi direset oleh Toolman/Admin, sistem otomatis mengarahkan ke halaman ganti kata sandi wajib sebelum menu lain dapat dibuka.',
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'Isi Kata Sandi Baru minimal 6 karakter non-spasi dan berbeda dari sandi bawaan sistem.',
              'Ulangi sandi yang sama pada kolom Konfirmasi Kata Sandi Baru.',
              'Tekan Simpan Kata Sandi Pribadi. Sistem langsung membuka Portal Operator.',
            ],
          },
        ],
      },
      {
        id: 'sec-2-4',
        code: '2.4',
        title: 'Pembatasan Sesi Login Tunggal (Satu Perangkat)',
        blocks: [
          {
            type: 'paragraph',
            text: 'Demi keamanan dan kejelasan penanggung jawab transaksi, satu akun hanya boleh aktif pada satu perangkat pada satu waktu.',
          },
          {
            type: 'list',
            ordered: false,
            items: [
              'Jika sebuah akun dipakai login dari perangkat baru, sesi akun yang sama pada perangkat lama otomatis diputus.',
              'Perangkat lama akan diarahkan ke halaman login dengan pemberitahuan bahwa sesi telah digantikan perangkat lain.',
            ],
          },
        ],
      },
      {
        id: 'sec-2-5',
        code: '2.5',
        title: 'Memasang Aplikasi di HP atau Komputer',
        actionLink: '/download',
        actionLabel: 'Buka Halaman Unduh',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Untuk HP/tablet Operator: buka halaman /download lalu pilih Tambahkan ke Layar Utama (Android Chrome) atau Bagikan -> Tambah ke Layar Utama (iOS Safari).',
              'Untuk komputer loket Toolman/Admin: buka halaman /download/admin, verifikasi akun Toolman/Admin, lalu unduh installer Windows (.exe) atau pasang PWA.',
            ],
          },
        ],
      },
      {
        id: 'sec-2-6',
        code: '2.6',
        title: 'Keluar dari Sistem',
        blocks: [
          {
            type: 'paragraph',
            text: 'Tekan tombol Keluar di sidebar (komputer) atau ikon akun pada bilah atas (HP). Biasakan selalu logout ketika komputer loket dipakai bergantian antarsesama Toolman.',
          },
        ],
      },
    ],
  },
  {
    id: 'bab-3',
    number: 'BAB 3',
    title: 'PANDUAN TOOLMAN & ADMIN',
    summary: 'Panduan lengkap seluruh menu operasional loket, master data tool/inventaris, lokasi berjenjang, impor/ekspor CSV & Excel, serta manajemen akun.',
    sections: [
      {
        id: 'sec-3-1',
        code: '3.1',
        title: 'Beranda Operasional',
        actionLink: '/',
        actionLabel: 'Buka Beranda',
        blocks: [
          {
            type: 'paragraph',
            text: 'Beranda menampilkan kondisi Tool Room secara realtime dari database tanpa angka placeholder sementara.',
          },
          {
            type: 'list',
            ordered: false,
            items: [
              'Pencarian Barcode Cepat (Quick Bar): tembakkan barcode unit alat (TOL-...), kode inventaris, atau barcode kartu operator (USR-...) langsung dari beranda.',
              'Filterisasi Periode & Ekspor Terfilter: pilih periode Semua, Hari Ini, Minggu Ini, Bulan Ini, Tahunan, atau Custom rentang tanggal. Ketika mengklik Ekspor XLSX / CSV, data yang diekspor otomatis mengikuti rentang filter aktif.',
              'Ringkasan Metrik & Grafik: komposisi kategori perkakas, kondisi fisik, serta total transaksi aktif.',
              'Menunggu Tindakan Prioritas Petugas: antrean request operator baru, pengajuan pengembalian dari HP, keterlambatan aktif, serta stok menipis (hanya aktif bila minStock > 0 dan stok <= minStock atau stok 0).',
              'Pinjaman Berjalan: daftar pinjaman aktif lengkap dengan tombol Perpanjang Tenggat dan pengingat WhatsApp ke pemegang fisik terakhir.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-2',
        code: '3.2',
        title: 'Data Tool (Master Perkakas)',
        actionLink: '/master-tool',
        actionLabel: 'Buka Data Tool',
        blocks: [
          {
            type: 'paragraph',
            text: 'Menu Data Tool mengelola katalog perkakas dengan kode unik berawalan TOL- (contoh: TOL-001). Filter pencarian mendukung pencarian Brand, Ukuran (Size), Material Number, dan Jenis Alat (Semua, Tidak Habis Pakai, atau Habis Pakai).',
          },
        ],
        subheadings: [
          {
            title: 'Menambah / Mengubah Tool & Foto Crop',
            blocks: [
              {
                type: 'list',
                ordered: true,
                items: [
                  'Klik + Tambah Tool (atau Edit pada baris tool).',
                  'Isi Kode Tool, Kategori, Nama Tool, serta kolom terpisah untuk Brand, Ukuran (Size), dan Material Number (Kode Supplier/PO).',
                  'Tentukan apakah item merupakan Barang Habis Pakai / Consumable (centang untuk item sekali pakai seperti amplas/cairan pembersih agar tidak memakai lifetime & tidak wajib dikembalikan).',
                  'Isi Harga Baru (Rp), Nilai Asahan / Regrind (Rp) untuk membedakan nilai alat baru vs hasil asahan saat Stock Opname, dan Batas Umur Pakai (Menit). Anda dapat membiarkan umur pakai pada nilai 0 agar sistem menghitung akumulasi pemakaian ke angka negatif hingga alat aus.',
                  'Unggah Foto Tool jika perlu: sistem menyediakan editor Crop & Zoom interaktif (geser posisi dan atur perbesaran 1x-3x) sebelum gambar disimpan.',
                  'Klik Simpan. Untuk menghapus master tool, stok barang wajib dikosongkan ke 0 terlebih dahulu; sistem memblokir penghapusan jika stok masih ada atau ada unit yang dipinjam.',
                ],
              },
            ],
          },
          {
            title: 'Browse Lokasi Penyimpanan & Manajemen Lokasi (/locations)',
            blocks: [
              {
                type: 'list',
                ordered: true,
                items: [
                  'Pilih lokasi secara berjenjang: 1. Ruang -> 2. Lokasi Induk / Lemari (mis. 1001) -> 3. Nomor Rak / Laci. Saat Ruang atau Lemari dipilih, dropdown di sebelahnya otomatis terisi.',
                  'Slot rak yang sudah ditempati alat atau inventaris lain otomatis disembunyikan (auto-hide) dari daftar pilihan agar dua barang tidak masuk ke rak yang sama.',
                  'Buka menu Manajemen Lokasi (/locations) untuk menjelajahi folder 3 kolom (Ruang | Lemari | Rak), membuat banyak nomor rak sekaligus (Batch), memisahkan Zona Stok Baru (Tool Room) vs Zona Bekas / Regrind (Koin) untuk audit Stock Opname, serta melepas keterikatan rak (Lepas Lokasi / Unbind).',
                  'Validasi Keamanan Data: slot lokasi tidak dapat di-Unbind maupun dihapus selama stok fisik barangnya masih ada (> 0), dan melepas/menghapus slot tidak akan menghapus artikel master barang maupun riwayat transaksinya.',
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'sec-3-3',
        code: '3.3',
        title: 'Unit Barcode, RFID, dan Cetak Stiker',
        actionLink: '/master-tool',
        actionLabel: 'Kelola Unit & Stiker',
        blocks: [
          {
            type: 'paragraph',
            text: 'Untuk tool tidak habis pakai, setiap unit fisik memiliki kode barcode individu (misalnya TOL-001-U01) dan dapat dipasangi tag RFID.',
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'Klik tombol Unit QR / Barcode pada baris tool untuk melihat daftar unit fisik beserta badge RFID UID (bila sudah dipasangkan di Stasiun RFID), sisa umur pakai, dan tombol Reset Asah.',
              'Tambahkan unit baru beserta Akhiran Tipe (mis. 4F) dan Kode Supplier Bawaan bila kemasan supplier sudah memiliki barcode.',
              'Klik Cetak Barcode atau Cetak Semua Stiker Barcode untuk mencetak ke Kertas A4, Thermal Driver, Raw TSPL via QZ Tray (203 DPI dengan profil Tinta Tipis/Ekstra Tipis), atau Unduh PNG.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-4',
        code: '3.4',
        title: 'Data Inventaris',
        actionLink: '/master-inventory',
        actionLabel: 'Buka Data Inventaris',
        blocks: [
          {
            type: 'paragraph',
            text: 'Menu Data Inventaris mengelola aset umum dan alat ukur berawalan kode INV-. Tersedia pilihan pelacakan Individual (Serial Number) atau Kuantitatif (Massal), fitur Crop/Zoom foto, Lokasi Penyimpanan Berjenjang, serta pengaman penghapusan ketika stok > 0.',
          },
        ],
      },
      {
        id: 'sec-3-5',
        code: '3.5',
        title: 'Impor, Ekspor, dan Update Massal (Excel & CSV)',
        blocks: [
          {
            type: 'paragraph',
            text: 'Seluruh halaman manajemen (Data Tool, Data Inventaris, Data Karyawan, dan Manajemen Lokasi) mendukung ekspor dan impor/update massal dengan format pilihan Excel (.xlsx) maupun CSV (.csv).',
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'Ekspor Data (.xlsx atau .csv): klik Ekspor CSV / XLSX di Beranda maupun di masing-masing halaman manajemen, lalu pilih format Excel (.xlsx) atau CSV (.csv). Jika diekspor dari Beranda saat filter tanggal aktif, berkas otomatis menyaring data sesuai rentang tanggal tersebut.',
              'Update Massal (Bulk Update): ubah nilai Umur Maks (Menit), Total Stok, Brand, Ukuran, Material Number, atau Lokasi/Rak pada baris dengan KODE TOOL yang sudah terdaftar di database.',
              'Impor Data: unggah file .xlsx/.xls/.csv melalui tombol Impor CSV / XLSX (tersedia template .xlsx maupun .csv untuk Master Tool, Master Inventaris, Data Karyawan, dan Manajemen Lokasi). Layar pratinjau akan membedakan baris Baru (CREATE) dan baris Update Massal (UPDATE) sebelum disimpan secara atomik.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-6',
        code: '3.6',
        title: 'Data Karyawan & Barcode User (USR-)',
        actionLink: '/employees',
        actionLabel: 'Buka Data Karyawan',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Klik Tambah Anggota Baru, isi NIK Karyawan (7 Digit Angka), Nama Lengkap, Jabatan, Departemen, Shift Kerja, dan nomor WhatsApp (awalan 62).',
              'Sistem otomatis membuatkan Barcode User unik berawalan USR- (mis. USR-2600101) yang terpisah dari kode alat sehingga aman ditembak langsung di halaman mana saja dengan scanner IR/USB.',
              'Klik tombol Akun Operator pada baris karyawan untuk mengaktifkan login Operator (mendapat sandi sementara acak) atau mereset sandi Operator.',
              'Gunakan Kartu ID untuk mencetak kartu operator. Jika kartu hilang, klik Ganti Kartu agar versi kartu naik dan barcode versi lama otomatis terblokir.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-7',
        code: '3.7',
        title: 'Cek Barcode dan Umur Tool',
        actionLink: '/scan-tool',
        actionLabel: 'Buka Cek Barcode',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka menu Cek Barcode & Umur Tool lalu tembak barcode unit pada wadah tool atau ketik kode unit (mis. TOL-001-U01).',
              'Layar menampilkan sisa umur pakai (atau akumulasi minus jika default 0), status stok (Baru/Bekas/Regrind), harga, lokasi rak, pemegang aktif saat ini, dan log pemakaian.',
              'Untuk unit berstatus PERLU_ASAH atau RUSAK, klik Selesai Asah & Reset Umur Pakai setelah servis selesai agar unit kembali berstatus TERSEDIA.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-8',
        code: '3.8',
        title: 'Antrean Request Pinjam',
        actionLink: '/requests',
        actionLabel: 'Buka Antrean Request',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Periksa request masuk berstatus MENUNGGU_ADMIN dari Portal Operator (dapat juga tap kartu RFID operator untuk langsung membuka request-nya).',
              'Klik Scan Barcode & Siapkan, lalu pindai barcode unit tool sesuai jumlah diminta. (Untuk item Habis Pakai / Inventaris tanpa unit barcode, cukup verifikasi stok tersedia.)',
              'Konfirmasi penyiapan agar status berubah menjadi Siap Diambil. Operator wajib mengecek fisik dan menekan Terima Barang di HP-nya sebelum pinjaman aktif.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-9',
        code: '3.9',
        title: 'Peminjaman Langsung di Loket (RFID Operator + Barcode Tool)',
        actionLink: '/loans',
        actionLabel: 'Buka Peminjaman Loket',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Identifikasi peminjam dengan tap kartu RFID operator di pembaca ESP32, mencari nama/NIK, atau memindai Kartu Karyawan (USR-). Sistem tidak pernah memilih peminjam secara otomatis.',
              'Klik Lanjut Pilih Alat, lalu pindai barcode unit tool pada scanner USB / kolom Scan Barcode Unit Alat (atau pilih manual dari katalog) untuk memasukkan unit spesifik ke daftar pinjaman.',
              'Tentukan batas tenggat waktu pengembalian dan catatan keperluan, lalu klik Simpan Transaksi.',
              'Untuk item berjenis Habis Pakai, stok otomatis terpotong dan item langsung tercatat selesai tanpa menunggu pengembalian.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-10',
        code: '3.10',
        title: 'Pengembalian dan Koreksi',
        actionLink: '/returns',
        actionLabel: 'Buka Pengembalian',
        blocks: [
          {
            type: 'paragraph',
            text: 'Menu Pengembalian memiliki empat tab: Verifikasi Pengembalian, Koreksi Pengembalian, Koreksi Pinjaman Aktif, dan Koreksi Pergantian Shift.',
          },
          {
            type: 'list',
            ordered: true,
            items: [
              'Pada tab Verifikasi Pengembalian, pindai barcode unit tool atau tap kartu RFID operator di ESP32 (atau ketik kode unit / NIK / pilih dari antrean Operator) untuk membuka modal Verifikasi Pengembalian Fisik.',
              'Periksa fisik barang lalu isi Durasi Pemakaian dalam satuan MENIT (tanpa jam mulai/selesai dan tanpa detik) atau centang Belum sempat dipakai (0 menit). Form tidak dapat disimpan jika durasi kosong.',
              'Pilih kondisi fisik: Baik, Perlu Asah, Rusak, atau Hilang. Hanya barang berkondisi Baik yang langsung kembali ke stok tersedia.',
              'Pilih Tujuan Lokasi Pengembalian untuk memisahkan stok saat Stock Opname: kembali ke Rak Asal Tool Room (status Stok Baru jika belum dipakai, atau Bekas Pakai di rak asal) atau dipindahkan ke Area Bekas / Regrind (Sistem Koin).',
              'Jika terjadi salah input pada pengembalian, peminjaman aktif, maupun oper shift, gunakan tab Koreksi dengan menyertakan alasan koreksi resmi untuk Audit Log.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-11',
        code: '3.11',
        title: 'Kontrol Stok dan Persetujuan',
        actionLink: '/stock-control',
        actionLabel: 'Buka Kontrol Stok',
        blocks: [
          {
            type: 'paragraph',
            text: 'Menu ini mencatat Buku Besar Stok Masuk/Keluar serta alur kontrol bertingkat antara Toolman dan Admin.',
          },
          {
            type: 'list',
            ordered: false,
            items: [
              'Jika Toolman mengurangi stok atau mengajukan penghapusan master data, pengajuan otomatis masuk ke antrean Persetujuan dengan status Menunggu Admin.',
              'Admin meninjau alasan pengajuan lalu menekan Setujui atau Tolak. Perubahan stok/penghapusan baru dijalankan setelah Admin menyetujuinya.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-12',
        code: '3.12',
        title: 'Monitoring Keterlambatan',
        actionLink: '/monitoring',
        actionLabel: 'Buka Monitoring',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Periksa daftar transaksi Jatuh Tempo Hari Ini dan Melewati Tenggat setiap awal shift.',
              'Nama penerima pengingat otomatis mengikuti pemegang fisik terakhir (jika sudah dilakukan oper shift, pengingat diarahkan ke Operator Shift 2).',
              'Klik Kirim Pengingat WhatsApp atau Email, proses Kembalikan, atau unduh laporan.',
            ],
          },
        ],
      },
      {
        id: 'sec-3-13',
        code: '3.13',
        title: 'Riwayat dan Laporan',
        actionLink: '/history',
        actionLabel: 'Buka Riwayat & Laporan',
        blocks: [
          {
            type: 'paragraph',
            text: 'Menyediakan empat tab analisis: Riwayat Transaksi, Frekuensi Pemakaian Tool, Keterlambatan per Pekerja, serta Umur Pakai & Kondisi Tool (termasuk tombol Selesaikan Servis bagi barang yang sedang dalam perawatan).',
          },
        ],
      },
      {
        id: 'sec-3-14',
        code: '3.14',
        title: 'Manajemen Akun (Khusus Admin)',
        actionLink: '/users',
        actionLabel: 'Buka Manajemen Akun',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Hanya akun berperan Admin yang dapat mengakses menu Manajemen Akun.',
              'Klik tombol + Tambah Toolman untuk membuat akun petugas loket, atau klik + Tambah Admin untuk menambah pengelola sistem.',
              'Isi Nama Lengkap, ID Login (angka), Departemen, Kata Sandi, serta Status Akun. Gunakan Edit Hak Akses atau Hapus Akun bila diperlukan (akun Admin aktif terakhir tidak dapat dinonaktifkan).',
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'bab-4',
    number: 'BAB 4',
    title: 'PANDUAN OPERATOR',
    summary: 'Panduan penggunaan Portal Operator via HP: request pinjam mandiri, konfirmasi terima barang, pengajuan pengembalian, dan oper shift.',
    sections: [
      {
        id: 'sec-4-1',
        code: '4.1',
        title: 'Beranda Operator',
        actionLink: '/operator',
        actionLabel: 'Buka Beranda Operator',
        blocks: [
          {
            type: 'list',
            ordered: false,
            items: [
              'Ringkasan Status: jumlah Alat Dipegang, Menunggu Loket, dan Proses Kembali.',
              'Perlu Konfirmasi Anda: menampilkan barang berstatus Siap Diambil dari loket serta Oper Shift Masuk dari rekan shift sebelumnya.',
              'Alat di Tangan Anda: daftar alat aktif yang sedang dipegang dengan akses cepat 1-tap untuk Oper Shift atau Kembalikan.',
            ],
          },
        ],
      },
      {
        id: 'sec-4-2',
        code: '4.2',
        title: 'Mengajukan Peminjaman Alat',
        actionLink: '/operator/request',
        actionLabel: 'Buka Peminjaman Alat',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka menu Peminjaman Alat dari bilah navigasi bawah.',
              'Pilih tab Data Tool atau Data Inventaris, cari barang berdasarkan kode/nama/rak, lalu tekan + Pilih dan atur jumlah.',
              'Isi Keperluan / Nama Mesin / Job Order dan pilih Estimasi Tenggat Pengembalian.',
              'Tekan Kirim Request ke Toolman. Selama masih berstatus MENUNGGU_ADMIN, pengajuan dapat dibatalkan.',
            ],
          },
        ],
      },
      {
        id: 'sec-4-3',
        code: '4.3',
        title: 'Menerima atau Menolak Barang',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Setelah Toolman memindai unit barcode, request muncul pada bagian Perlu Konfirmasi Anda dengan status Siap Diambil.',
              'Cocokkan kode unit pada stiker alat dengan yang tampil di layar HP.',
              'Jika sesuai, tekan Terima Barang agar transaksi aktif atas nama Anda (atau langsung SELESAI jika barang Habis Pakai). Jika tidak sesuai, tekan Tolak.',
            ],
          },
        ],
      },
      {
        id: 'sec-4-4',
        code: '4.4',
        title: 'Mengajukan Pengembalian Alat',
        actionLink: '/operator/return',
        actionLabel: 'Buka Pengembalian Alat',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka menu Pengembalian Alat lalu pilih barang dari daftar atau pindai stiker barcode unit dengan kamera HP.',
              'Isi Durasi Pemakaian dalam satuan MENIT (atau gunakan tombol cepat +15m/+30m/+60m), atau centang Belum sempat dipakai (0 menit).',
              'Pilih kondisi fisik barang (Baik, Perlu Asah, Rusak, atau Hilang), tambahkan catatan bila perlu, lalu kirim pengajuan.',
              'Serahkan fisik alat ke loket Tool Room agar Toolman melakukan verifikasi akhir.',
            ],
          },
        ],
      },
      {
        id: 'sec-4-5',
        code: '4.5',
        title: 'Mengoper Alat ke Shift Berikutnya (Oper Shift)',
        actionLink: '/operator/handover',
        actionLabel: 'Buka Pergantian Shift',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Buka menu Pergantian Shift dan pilih unit alat yang masih digunakan di mesin.',
              'Pilih Operator Penerima (Shift Berikutnya).',
              'Isi Durasi Pemakaian (Menit) shift Anda atau centang Belum sempat dipakai (0 menit). Menit pemakaian langsung tercatat pada titik serah terima.',
              'Isi catatan kondisi/lokasi mesin serta unggah foto kondisi alat (opsional, terkompresi otomatis <= 2 MB), lalu kirim pengalihan.',
            ],
          },
        ],
      },
      {
        id: 'sec-4-6',
        code: '4.6',
        title: 'Menerima Oper Shift',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Operator Shift 2 memeriksa bagian Oper Shift Masuk pada Beranda Operator dan melihat foto kondisi bila dilampirkan.',
              'Tekan Terima Hak Pinjam jika fisik sesuai (tanggung jawab dan pengingat keterlambatan otomatis berpindah ke Shift 2), atau Tolak bila fisik tidak sesuai.',
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'bab-5',
    number: 'BAB 5',
    title: 'STASIUN RFID (ESP32 LOLIN32 LITE & MFRC522)',
    summary: 'Panduan lengkap menghubungkan modul RFID ESP32 via kabel USB (tanpa WiFi/MQTT) maupun WiFi cadangan, registrasi tag, pinjam, dan kembali.',
    sections: [
      {
        id: 'sec-5-1',
        code: '5.1',
        title: 'Gambaran Umum',
        actionLink: '/rfid',
        actionLabel: 'Buka Stasiun RFID',
        blocks: [
          {
            type: 'paragraph',
            text: 'Stasiun RFID menggunakan mikrokontroler ESP32 Lolin32 Lite dan pembaca MFRC522 (13,56 MHz) yang mendukung tag UID 4-byte, 7-byte (NTAG), dan 10-byte. Barang habis pakai tidak memakai tag RFID satuan.',
          },
          {
            type: 'table',
            caption: 'Tabel 5.1 Mode operasi Stasiun RFID',
            headers: ['Mode', 'Fungsi Operasional'],
            colWidths: [2200, 5737],
            rows: [
              ['Pinjam (CHECK-OUT)', 'Meminjamkan unit berstatus TERSEDIA kepada karyawan dengan satu kali tap kartu/tag.'],
              ['Kembali (CHECK-IN)', 'Menerima pengembalian unit yang sedang dipinjam beserta pencatatan durasi menit dan kondisi fisik.'],
              ['Daftarkan Tag (REGISTER)', 'Memasangkan UID tag RFID baru ke kode unit perkakas (contoh: TOL-001-U01).'],
            ],
          },
        ],
      },
      {
        id: 'sec-5-2',
        code: '5.2',
        title: 'Menghubungkan Alat ESP32 ke Website',
        blocks: [
          {
            type: 'paragraph',
            text: 'Jalur utama koneksi bersifat Plug & Play langsung melalui kabel USB ke browser Chrome atau Microsoft Edge (Web Serial API), sehingga tidak membutuhkan koneksi WiFi maupun broker MQTT tambahan.',
          },
        ],
        subheadings: [
          {
            title: 'Jalur Utama: Kabel USB Langsung (Disarankan)',
            blocks: [
              {
                type: 'list',
                ordered: true,
                items: [
                  'Pastikan Thonny IDE sudah ditutup agar port COM tidak terkunci.',
                  'Colokkan kabel data USB ESP32 ke PC/laptop loket, lalu buka menu Stasiun RFID (/rfid) di Chrome atau Edge.',
                  'Jika papan ESP32 baru pertama kali dihubungkan atau masih memakai firmware lama/MQTT, klik tombol Pasang Firmware USB sekali untuk memasang bundel firmware otomatis.',
                  'Klik Hubungkan USB RFID dan pilih port COM ESP32. Status berubah menjadi Online - USB Langsung - ESP32-YPTI-01 dan layar LCD alat menampilkan USB Terhubung.',
                ],
              },
            ],
          },
          {
            title: 'Jalur Cadangan (Opsional): WiFi Direct HTTPS & Pairing 6 Digit',
            blocks: [
              {
                type: 'list',
                ordered: true,
                items: [
                  'Buka bagian Opsi Cadangan: Koneksi WiFi pada halaman /rfid.',
                  'Atur WiFi 2.4 GHz via tombol Scan WiFi (USB) + Simpan WiFi, atau tahan tombol Reset (GPIO 26) selama 3 detik untuk membuka WiFi Setup YPTI-RFID-SETUP (http://192.168.4.1).',
                  'Setelah tersambung ke WiFi, layar LCD menampilkan Kode Web 6 Digit. Masukkan 6 digit angka tersebut pada halaman /rfid untuk menautkan alat secara aman tanpa broker MQTT.',
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'sec-5-3',
        code: '5.3',
        title: 'Mendaftarkan Kartu RFID ke NIK Operator',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Pilih mode Daftarkan Kartu di web atau tekan Tombol Mode (GPIO 14) di alat ESP32.',
              'Tempelkan kartu RFID operator ke pembaca MFRC522 hingga UID tampil di web.',
              'Pilih operator (atau ketik/scan NIK 7 digit karyawan), lalu klik Pasangkan Kartu ke NIK.',
            ],
          },
        ],
      },
      {
        id: 'sec-5-4',
        code: '5.4',
        title: 'Meminjamkan Alat dengan Tap RFID Operator & Barcode Tool',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Pilih mode Pinjam lalu tap kartu RFID operator ke pembaca MFRC522.',
              'Pindai barcode unit tool yang dipinjam (misalnya TOL-001-U01) dengan scanner USB atau pilih dari daftar unit tersedia.',
              'Tentukan tenggat waktu pengembalian lalu klik Catat Peminjaman. Layar LCD menampilkan Pinjam OK.',
            ],
          },
        ],
      },
      {
        id: 'sec-5-5',
        code: '5.5',
        title: 'Menerima Pengembalian dengan Tap RFID Operator & Barcode Tool',
        blocks: [
          {
            type: 'list',
            ordered: true,
            items: [
              'Pilih mode Kembali lalu tap kartu RFID operator ke MFRC522.',
              'Pindai barcode unit tool yang dikembalikan (atau pilih dari daftar pinjaman aktif operator tersebut).',
              'Isi Durasi Pemakaian (menit) atau centang Belum sempat dipakai (0 menit), pilih Kondisi Unit, lalu klik Catat Pengembalian. Layar alat menampilkan Kembali OK.',
            ],
          },
        ],
      },
      {
        id: 'sec-5-6',
        code: '5.6',
        title: 'Simulasi Tanpa Alat, Melepas Tag, dan Log Sesi',
        blocks: [
          {
            type: 'list',
            ordered: false,
            items: [
              'Simulasi Tap: isi UID contoh (misal A3 4F 2B 11) pada panel kanan lalu tekan Tap untuk menguji alur tanpa perangkat keras.',
              'Unit Bertag RFID: daftar seluruh unit yang terpasang tag RFID beserta sisa umur pakai dan tombol Lepas Tag untuk memindahkannya ke unit lain.',
              'Log Tap Sesi Ini: mencatat seluruh riwayat tap berhasil maupun ditolak selama halaman Stasiun RFID dibuka.',
            ],
          },
        ],
      },
      {
        id: 'sec-5-7',
        code: '5.7',
        title: 'Arti Status Koneksi & Tampilan Layar LCD Alat',
        blocks: [
          {
            type: 'table',
            caption: 'Tabel 5.2 Arti status koneksi di halaman Stasiun RFID',
            headers: ['Status', 'Arti dan Tindakan'],
            colWidths: [2500, 5437],
            rows: [
              ['Online · USB Langsung', 'Alat terhubung langsung lewat kabel USB dan siap memproses tap secara realtime.'],
              ['Online · WiFi', 'Alat tersambung nirkabel ke endpoint /api/rfid/device dan mengirim heartbeat berkala.'],
              ['Menunggu kode pairing', 'Alat di WiFi menunggu input kode 6 digit dari layar LCD ke formulir Stasiun RFID.'],
              ['Belum terhubung / Offline', 'Hubungkan kabel USB lalu klik Hubungkan USB RFID, atau periksa koneksi WiFi alat.'],
            ],
          },
          {
            type: 'table',
            caption: 'Tabel 5.3 Arti tampilan layar LCD/OLED pada ESP32',
            headers: ['Tampilan Layar Alat', 'Arti dan Tindakan'],
            colWidths: [2600, 5337],
            rows: [
              ['USB Terhubung', 'Sesi Web Serial di browser Chrome/Edge aktif dan siap scan kartu RFID.'],
              ['Hubungkan USB / di menu RFID', 'Kartu di-tap tetapi browser belum terhubung atau mode WiFi tidak aktif.'],
              ['Lanjut di Web / Isi kode di Web', 'Tap sudah diterima web; Toolman sedang melengkapi form pada browser.'],
              ['Web tdk respon / Buka menu RFID', 'Browser belum membuka menu Stasiun RFID atau kabel serial terputus.'],
              ['Kode Web: XXXXXX', 'Khusus mode WiFi cadangan: masukkan 6 digit angka tersebut pada halaman Stasiun RFID.'],
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'bab-6',
    number: 'BAB 6',
    title: 'PEMECAHAN MASALAH',
    summary: 'Daftar kendala operasional yang paling sering ditemui beserta langkah penanganannya.',
    sections: [
      {
        id: 'sec-6-1',
        code: '6.1',
        title: 'Daftar Masalah Umum dan Solusi',
        blocks: [
          {
            type: 'table',
            caption: 'Tabel 6.1 Masalah umum dan cara mengatasinya',
            headers: ['Masalah', 'Cara Mengatasi'],
            colWidths: [2800, 5137],
            rows: [
              [
                'Akun tiba-tiba keluar dengan pesan sesi digantikan perangkat lain',
                'Sistem membatasi 1 akun hanya aktif di 1 perangkat. Login kembali jika Anda memang berpindah perangkat, atau pastikan tidak ada petugas lain yang memakai ID sama.',
              ],
              [
                'Login Operator ditolak',
                'Pastikan memakai tab Portal Operator dengan NIK tepat 7 digit angka. Pastikan akun Operator sudah diaktifkan di menu Data Karyawan.',
              ],
              [
                'Data Tool atau Lokasi Rak tidak bisa dihapus',
                'Sistem memblokir penghapusan jika stok barang > 0, unit sedang dipinjam/servis, atau slot rak masih terisi. Kosongkan stok ke 0 atau lepas penempatan item terlebih dahulu.',
              ],
              [
                'Rak penyimpanan tidak muncul di pilihan formulir',
                'Rak yang sudah terisi barang lain otomatis disembunyikan. Gunakan rak lain yang kosong atau klik Kelola Lokasi Rak / Slot Rak Baru.',
              ],
              [
                'Form pengembalian / oper shift menolak simpan tanpa waktu pakai',
                'Durasi Pemakaian (Menit) wajib diisi minimal 1 menit, atau centang opsi Belum sempat dipakai (0 menit).',
              ],
              [
                'Scanner USB tidak merespons otomatis',
                'Pastikan jendela browser dalam keadaan fokus dan tidak ada modal dialog lain yang terbuka. Cek dengan memindai ke Notepad untuk memastikan scanner mengirim akhiran Enter.',
              ],
              [
                'Stiker barcode kecil sulit terpindai',
                'Gunakan profil Tinta Thermal Tipis (-25%) atau Ekstra Tipis (-36%) pada QZ Tray dan samakan ukuran roll dengan stiker yang terpasang.',
              ],
              [
                'ESP32 RFID gagal dihubungkan lewat USB',
                'Pastikan memakai browser Chrome/Edge dan tutup Thonny IDE terlebih dahulu. Jika papan masih memakai firmware lama/MQTT, klik Pasang Firmware USB pada menu Stasiun RFID.',
              ],
              [
                'Kartu RFID tidak dikenal saat mode Pinjam / Kembali',
                'Kartu belum terdaftar ke NIK operator mana pun. Pindah ke mode Daftarkan Kartu lalu tap kartu dan pasangkan ke NIK operator yang bersangkutan.',
              ],
              [
                'Pengingat WhatsApp gagal dibuka (WA Kosong)',
                'Lengkapi nomor WhatsApp karyawan dengan format awalan 62 pada menu Data Karyawan.',
              ],
            ],
          },
          {
            type: 'paragraph',
            text: 'Jika kendala belum teratasi setelah mengikuti tabel di atas, hubungi Supervisor Tool Room atau Tim Maintenance Sistem PT YPTI dengan menyertakan nomor transaksi, kode unit, atau tangkapan layar pesan error.',
          },
        ],
      },
    ],
  },
];
