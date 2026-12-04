import { NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { getSession } from '@/lib/auth';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Unduhan template Excel khusus Toolman / Admin Tool Room.' },
        { status: 403 }
      );
    }
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'tool';
    const format = searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';

    let data: Record<string, string | number>[] = [];
    let filename = 'Template_Master_Tool_PT_YPTI.xlsx';

    if (type === 'tool') {
      filename = format === 'csv' ? 'Template_Master_Tool_PT_YPTI.csv' : 'Template_Master_Tool_PT_YPTI.xlsx';
      data = [
        {
          'KODE TOOL': 'TOL-901',
          'NAMA TOOL': 'Endmill Carbide D12 4-Flute',
          'KODE KATEGORI': 'CAT-TOOL-HLD',
          'BRAND': 'OSG',
          'UKURAN (SIZE)': 'D12 x 75L',
          'MATERIAL NUMBER': 'MAT-OSG-1204',
          'SPESIFIKASI': 'Solid Carbide AlTiN, HRC 55, Shank 12mm',
          'JENIS ALAT': 'TIDAK_HABIS_PAKAI',
          'SATUAN': 'PCS',
          'HARGA SATUAN': 450000,
          'UMUR MAKS (MENIT)': 1200,
          'HARGA ASAHAN (REGRIND)': 150000,
          'TOTAL STOK': 10,
          'RUANG': 'Tool Room Utama',
          'LOKASI INDUK': '1001',
          'RAK / LACI': 'Rak A-03-B',
          'KONDISI': 'BAIK',
        },
        {
          'KODE TOOL': 'TOL-902',
          'NAMA TOOL': 'Amplas Kertas Grid 400',
          'KODE KATEGORI': 'CAT-TOOL-TIP',
          'BRAND': '3M',
          'UKURAN (SIZE)': '230 x 280 mm',
          'MATERIAL NUMBER': 'MAT-3M-400',
          'SPESIFIKASI': 'Silicon Carbide Waterproof Sheet',
          'JENIS ALAT': 'HABIS_PAKAI',
          'SATUAN': 'LBR',
          'HARGA SATUAN': 12000,
          'UMUR MAKS (MENIT)': 0,
          'HARGA ASAHAN (REGRIND)': 0,
          'TOTAL STOK': 50,
          'RUANG': 'Tool Room Utama',
          'LOKASI INDUK': '1002',
          'RAK / LACI': 'Laci Consumable 01',
          'KONDISI': 'BAIK',
        },
      ];
    } else if (type === 'employee') {
      filename = format === 'csv' ? 'Template_Data_Karyawan_PT_YPTI.csv' : 'Template_Data_Karyawan_PT_YPTI.xlsx';
      data = [
        {
          'NIK': '2600201',
          'NAMA LENGKAP': 'Andi Kurniawan',
          'KODE KARYAWAN': 'EMP-0201',
          'RFID UID': '',
          'JABATAN': 'Operator CNC',
          'DEPARTEMEN': 'Machining CNC',
          'SHIFT': 'Shift 1 (Pagi)',
          'WHATSAPP': '6281234567801',
          'EMAIL': 'andi.k@ypti.co.id',
        },
        {
          'NIK': '2600202',
          'NAMA LENGKAP': 'Rina Wulandari',
          'KODE KARYAWAN': 'EMP-0202',
          'RFID UID': '',
          'JABATAN': 'QC Inspector',
          'DEPARTEMEN': 'QC (Quality Control)',
          'SHIFT': 'Non-Shift (Jam Kantor)',
          'WHATSAPP': '6281234567802',
          'EMAIL': 'rina.w@ypti.co.id',
        },
      ];
    } else if (type === 'location') {
      filename = format === 'csv' ? 'Template_Manajemen_Lokasi_PT_YPTI.csv' : 'Template_Manajemen_Lokasi_PT_YPTI.xlsx';
      data = [
        {
          'RUANG': 'Tool Room Utama',
          'LOKASI INDUK': '1001',
          'RAK / LACI': '1156',
          'ZONA LOKASI': 'BARU',
          'CATATAN': 'Rak penyimpanan perkakas baru',
        },
        {
          'RUANG': 'Area Regrind',
          'LOKASI INDUK': 'KOIN-01',
          'RAK / LACI': 'KOIN-01-A',
          'ZONA LOKASI': 'REGRIND',
          'CATATAN': 'Area khusus alat bekas / hasil asahan sistem koin',
        },
      ];
    } else {
      filename = format === 'csv' ? 'Template_Master_Inventaris_PT_YPTI.csv' : 'Template_Master_Inventaris_PT_YPTI.xlsx';
      data = [
        {
          'KODE INVENTARIS': 'INV-901',
          'NAMA BARANG': 'Pneumatic Impact Wrench 1/2 Inch',
          'KODE KATEGORI': 'CAT-INV-POW',
          'MEREK': 'Ingersoll Rand',
          'MODEL': '231C 1/2"',
          'SERIAL NUMBER': 'IR-8821-440',
          'TIPE TRACKING': 'INDIVIDUAL',
          'SATUAN': 'UNIT',
          'JUMLAH STOK': 1,
          'RUANG': 'Tool Room Utama',
          'LOKASI INDUK': '1003',
          'RAK / LACI': 'Laci 01',
          'KONDISI': 'BAIK',
        },
        {
          'KODE INVENTARIS': 'INV-902',
          'NAMA BARANG': 'Digital Caliper Mitutoyo 150mm',
          'KODE KATEGORI': 'CAT-INV-MEAS',
          'MEREK': 'Mitutoyo',
          'MODEL': '500-196-30',
          'SERIAL NUMBER': '',
          'TIPE TRACKING': 'QUANTITATIVE',
          'SATUAN': 'UNIT',
          'JUMLAH STOK': 5,
          'RUANG': 'Tool Room Utama',
          'LOKASI INDUK': '1003',
          'RAK / LACI': 'Laci 02',
          'KONDISI': 'BAIK',
        },
      ];
    }

    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    const sheetName =
      type === 'tool'
        ? 'Master Tool'
        : type === 'employee'
        ? 'Data Karyawan'
        : type === 'location'
        ? 'Manajemen Lokasi'
        : 'Master Inventaris';
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

    if (format === 'csv') {
      const csvFilename = filename.replace(/\.xlsx$/i, '.csv');
      const csvBody = '\uFEFF' + XLSX.utils.sheet_to_csv(worksheet);
      return new NextResponse(csvBody, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${csvFilename}"`,
        },
      });
    }

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal men-generate template: ' + String(err) }, { status: 500 });
  }
}
