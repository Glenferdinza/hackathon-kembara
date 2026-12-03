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
        { error: 'Akses ditolak. Unduhan template Excel khusus Admin Tool Room.' },
        { status: 403 }
      );
    }
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'tool';

    let data: Record<string, string | number>[] = [];
    let filename = 'Template_Master_Tool_PT_YPTI.xlsx';

    if (type === 'tool') {
      filename = 'Template_Master_Tool_PT_YPTI.xlsx';
      data = [
        {
          'KODE TOOL': 'TOL-901',
          'NAMA TOOL': 'Endmill Carbide D12 4-Flute',
          'KODE KATEGORI': 'CAT-TOOL-HLD',
          'SPESIFIKASI': 'Solid Carbide AlTiN, HRC 55, Shank 12mm',
          'SATUAN': 'PCS',
          'JUMLAH STOK': 10,
          'LOKASI RAK': 'Rak A-03-B',
          'KONDISI': 'BAIK',
        },
        {
          'KODE TOOL': 'TOL-902',
          'NAMA TOOL': 'Precision Collet ER32 Set 3-20mm',
          'KODE KATEGORI': 'CAT-TOOL-COL',
          'SPESIFIKASI': 'Runout < 0.005mm, Hardened Alloy Steel',
          'SATUAN': 'SET',
          'JUMLAH STOK': 2,
          'LOKASI RAK': 'Kabinet QC-03',
          'KONDISI': 'BAIK',
        },
      ];
    } else if (type === 'employee') {
      filename = 'Template_Data_Karyawan_PT_YPTI.xlsx';
      data = [
        {
          'NIK': '2600201',
          'NAMA LENGKAP': 'Andi Kurniawan',
          'KODE KARYAWAN': 'EMP-0201',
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
          'JABATAN': 'QC Inspector',
          'DEPARTEMEN': 'QC (Quality Control)',
          'SHIFT': 'Non-Shift (Jam Kantor)',
          'WHATSAPP': '6281234567802',
          'EMAIL': 'rina.w@ypti.co.id',
        },
      ];
    } else {
      filename = 'Template_Master_Inventaris_PT_YPTI.xlsx';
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
          'LOKASI': 'Lemari Maintenance-01',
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
          'LOKASI': 'Lemari QC-02',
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
        : 'Master Inventaris';
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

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
