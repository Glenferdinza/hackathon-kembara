import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { resolveDateRange } from '@/lib/date-range';
import * as XLSX from 'xlsx';

function sanitizeExcelCell(val: unknown): string | number {
  if (typeof val === 'number') return val;
  const s = String(val ?? '');
  if (!s) return s;
  return /^[\s\u0000-\u001F]*[=+\-@]/.test(s) ? `'${s}` : s;
}

function sanitizeExcelRows(rows: Record<string, string | number>[]): Record<string, string | number>[] {
  return rows.map((row) => {
    const next: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      next[k] = sanitizeExcelCell(v);
    }
    return next;
  });
}

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'all';
    const format = searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
    const range = resolveDateRange(
      searchParams.get('period'),
      searchParams.get('startDate'),
      searchParams.get('endDate')
    );
    const dateWindow =
      range.isFiltered && range.start && range.end
        ? { gte: range.start, lte: range.end }
        : undefined;

    const allowedExportTypes = [
      'all',
      'tools',
      'inventories',
      'loans',
      'overdue',
      'usage',
      'lifespan',
      'employees',
      'locations',
    ];
    if (!allowedExportTypes.includes(type)) {
      return NextResponse.json(
        {
          error: `Parameter tipe ekspor "${type}" tidak valid.`,
        },
        { status: 400 }
      );
    }
    if (format === 'csv' && type === 'all') {
      return NextResponse.json(
        { error: 'Ekspor CSV mendukung satu cakupan sheet per unduhan (pilih tools, inventories, employees, locations, loans, overdue, usage, atau lifespan).' },
        { status: 400 }
      );
    }

    const workbook = XLSX.utils.book_new();
    const dateStr = new Date().toISOString().slice(0, 10);
    const periodSuffix = range.isFiltered ? `_${range.period}` : '';

    // 1. Sheet Tools
    if (type === 'all' || type === 'tools') {
      const tools = await prisma.tool.findMany({
        where: dateWindow
          ? {
              OR: [
                { createdAt: dateWindow },
                { updatedAt: dateWindow },
                { loanItems: { some: { loanTransaction: { loanDate: dateWindow } } } },
              ],
            }
          : undefined,
        select: {
          code: true,
          name: true,
          brand: true,
          size: true,
          materialNumber: true,
          specifications: true,
          isConsumable: true,
          unit: true,
          price: true,
          regrindPrice: true,
          maxLifeMinutes: true,
          totalStock: true,
          availableStock: true,
          borrowedStock: true,
          repairStock: true,
          scrapStock: true,
          location: true,
          rack: true,
          condition: true,
          status: true,
          category: { select: { code: true, name: true } },
          storageSlot: { select: { room: true, cabinet: true, rack: true, slotZone: true } },
        },
        orderBy: { code: 'asc' },
      });

      const toolRows = tools.map((t, idx) => ({
        'NO': idx + 1,
        'KODE TOOL': t.code,
        'NAMA TOOL': t.name,
        'KODE KATEGORI': t.category.code,
        'KATEGORI': t.category.name,
        'BRAND': t.brand || '',
        'UKURAN (SIZE)': t.size || '',
        'MATERIAL NUMBER': t.materialNumber || '',
        'SPESIFIKASI': t.specifications || '',
        'JENIS ALAT': t.isConsumable ? 'HABIS_PAKAI' : 'TIDAK_HABIS_PAKAI',
        'SATUAN': t.unit,
        'HARGA SATUAN': t.price,
        'HARGA ASAHAN (REGRIND)': t.regrindPrice,
        'UMUR MAKS (MENIT)': t.maxLifeMinutes,
        'TOTAL STOK': t.totalStock,
        'STOK TERSEDIA': t.availableStock,
        'SEDANG DIPINJAM': t.borrowedStock,
        'DALAM PERBAIKAN': t.repairStock,
        'RUSAK/AFKIR': t.scrapStock,
        'ZONA LOKASI': t.storageSlot?.slotZone || 'BARU',
        'RUANG': t.storageSlot?.room || '',
        'LOKASI': t.storageSlot?.cabinet || t.location,
        'RAK': t.storageSlot?.rack || t.rack || '',
        'KONDISI': t.condition,
        'STATUS': t.status,
      }));

      const wsTools = XLSX.utils.json_to_sheet(sanitizeExcelRows(toolRows));
      XLSX.utils.book_append_sheet(workbook, wsTools, 'Master Tool');
    }

    // 2. Sheet Inventaris
    if (type === 'all' || type === 'inventories') {
      const inventories = await prisma.inventory.findMany({
        where: dateWindow
          ? {
              OR: [
                { createdAt: dateWindow },
                { updatedAt: dateWindow },
                { loanItems: { some: { loanTransaction: { loanDate: dateWindow } } } },
              ],
            }
          : undefined,
        select: {
          code: true,
          name: true,
          brand: true,
          model: true,
          serialNumber: true,
          trackingType: true,
          unit: true,
          totalStock: true,
          availableStock: true,
          borrowedStock: true,
          repairStock: true,
          location: true,
          rack: true,
          condition: true,
          status: true,
          category: { select: { code: true, name: true } },
          storageSlot: { select: { room: true, cabinet: true, rack: true } },
        },
        orderBy: { code: 'asc' },
      });

      const invRows = inventories.map((i, idx) => ({
        'NO': idx + 1,
        'KODE INVENTARIS': i.code,
        'NAMA BARANG': i.name,
        'KODE KATEGORI': i.category.code,
        'KATEGORI': i.category.name,
        'MEREK': i.brand || '',
        'MODEL': i.model || '',
        'SERIAL NUMBER': i.serialNumber || '',
        'TIPE TRACKING': i.trackingType,
        'SATUAN': i.unit,
        'TOTAL STOK': i.totalStock,
        'STOK TERSEDIA': i.availableStock,
        'SEDANG DIPINJAM': i.borrowedStock,
        'DALAM PERBAIKAN': i.repairStock,
        'RUANG': i.storageSlot?.room || '',
        'LOKASI INDUK': i.storageSlot?.cabinet || '',
        'LOKASI': i.storageSlot?.cabinet || i.location,
        'RAK / LACI': i.storageSlot?.rack || i.rack || '',
        'KONDISI': i.condition,
        'STATUS': i.status,
      }));

      const wsInv = XLSX.utils.json_to_sheet(sanitizeExcelRows(invRows));
      XLSX.utils.book_append_sheet(workbook, wsInv, 'Master Inventaris');
    }

    // 3. Sheet Peminjaman & Keterlambatan
    if (type === 'all' || type === 'loans' || type === 'overdue') {
      const now = new Date();
      const loanWhere =
        type === 'overdue'
          ? {
              status: { not: 'SELESAI' },
              expectedReturnDate: { lt: now },
              ...(dateWindow ? { loanDate: dateWindow } : {}),
            }
          : dateWindow
          ? { loanDate: dateWindow }
          : undefined;
      const filteredLoans = await prisma.loanTransaction.findMany({
        where: loanWhere,
        select: {
          transactionNumber: true,
          loanDate: true,
          expectedReturnDate: true,
          status: true,
          purpose: true,
          employee: { select: { nik: true, name: true, department: true, phone: true } },
          admin: { select: { name: true } },
          items: {
            select: {
              quantity: true,
              tool: { select: { code: true } },
              inventory: { select: { code: true } },
            },
          },
        },
        orderBy: { loanDate: 'desc' },
        take: 2000,
      });

      const loanRows = filteredLoans.map((l, idx) => {
        const expTime = new Date(l.expectedReturnDate).getTime();
        const diffHours = Math.round((expTime - now.getTime()) / (1000 * 60 * 60));
        let computedStatus = l.status;
        if (l.status !== 'SELESAI') {
          if (diffHours < 0) computedStatus = 'TERLAMBAT';
          else if (diffHours <= 24) computedStatus = 'MENDEKATI_JATUH_TEMPO';
          else computedStatus = 'DIPINJAM';
        }

        const itemsStr = l.items
          .map((it) => (it.tool ? `${it.tool.code} (${it.quantity})` : `${it.inventory?.code} (${it.quantity})`))
          .join(', ');

        return {
          'NO': idx + 1,
          'NO. TRANSAKSI': l.transactionNumber,
          'ID KARYAWAN (NIK)': l.employee.nik,
          'NAMA PEMINJAM': l.employee.name,
          'DEPARTEMEN': l.employee.department,
          'NO. TELEPON': l.employee.phone || '-',
          'DAFTAR BARANG': itemsStr,
          'TANGGAL PINJAM': new Date(l.loanDate).toLocaleString('id-ID'),
          'TENGGAT KEMBALI': new Date(l.expectedReturnDate).toLocaleString('id-ID'),
          'STATUS': computedStatus,
          'KEPERLUAN': l.purpose || '-',
          'OPERATOR ADMIN': l.admin.name,
        };
      });

      const wsLoans = XLSX.utils.json_to_sheet(sanitizeExcelRows(loanRows));
      XLSX.utils.book_append_sheet(workbook, wsLoans, 'Riwayat Transaksi');
    }

    // 4. Sheet Pemakaian Live Time & Keausan Tool
    if (type === 'all' || type === 'usage' || type === 'lifespan') {
      const usageLogs = await prisma.toolUsageLog.findMany({
        where: dateWindow ? { createdAt: dateWindow } : undefined,
        include: {
          toolUnit: {
            include: { tool: { select: { code: true, name: true } } },
          },
          employee: { select: { nik: true, name: true } },
          loanTransaction: { select: { transactionNumber: true, loanDate: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      });

      const usageRows = usageLogs.map((log, idx) => {
        const maxLife = log.toolUnit?.maxLifeMinutes ?? 0;
        const wearPct =
          maxLife > 0
            ? `${Math.min(100, Math.max(0, Math.round(((maxLife - log.remainingAfter) / maxLife) * 100)))}%`
            : '-';
        return {
          'NO': idx + 1,
          'KODE UNIT': log.toolUnit?.unitCode || '-',
          'KODE TOOL': log.toolUnit?.tool?.code || '-',
          'NAMA TOOL': log.toolUnit?.tool?.name || '-',
          'NO. PINJAMAN': log.loanTransaction?.transactionNumber || '-',
          'WAKTU PINJAM': log.loanTransaction?.loanDate
            ? new Date(log.loanTransaction.loanDate).toLocaleString('id-ID')
            : '-',
          'NIK OPERATOR': log.employee?.nik || '-',
          'NAMA OPERATOR': log.employee?.name || 'Toolman / Sistem',
          'AKSI': log.actionType,
          'STATUS STOK UNIT': log.toolUnit?.stockStage || 'BARU',
          'LOKASI UNIT': log.toolUnit?.currentLocationLabel || '-',
          'SUMBER': log.trackingSource,
          'DURASI PAKAI (MENIT)': log.usedMinutes,
          'SISA UMUR (MENIT)': log.remainingAfter,
          'KEAUSAN (%)': wearPct,
          'CATATAN': log.notes || '-',
          'TANGGAL LOG': new Date(log.createdAt).toLocaleString('id-ID'),
        };
      });

      const wsUsage = XLSX.utils.json_to_sheet(sanitizeExcelRows(usageRows));
      XLSX.utils.book_append_sheet(workbook, wsUsage, 'Pemakaian Live Time');
    }

    // 5. Sheet Data Karyawan
    if (type === 'all' || type === 'employees') {
      const employees = await prisma.employee.findMany({
        where: dateWindow
          ? { OR: [{ createdAt: dateWindow }, { updatedAt: dateWindow }] }
          : undefined,
        orderBy: { nik: 'asc' },
      });

      const empRows = employees.map((e, idx) => ({
        'NO': idx + 1,
        'NIK': e.nik,
        'NAMA LENGKAP': e.name,
        'KODE KARYAWAN': e.employeeCode || '',
        'BARCODE USER': e.userBarcode || '',
        'RFID UID': e.rfidUid || '',
        'JABATAN': e.role || '',
        'DEPARTEMEN': e.department,
        'SHIFT': e.shift || '',
        'WHATSAPP': e.phone || '',
        'EMAIL': e.email || '',
        'STATUS': e.status,
      }));

      const wsEmp = XLSX.utils.json_to_sheet(sanitizeExcelRows(empRows));
      XLSX.utils.book_append_sheet(workbook, wsEmp, 'Data Karyawan');
    }

    // 6. Sheet Manajemen Lokasi & Rak
    if (type === 'all' || type === 'locations') {
      const slots = await prisma.storageSlot.findMany({
        where: dateWindow
          ? { OR: [{ createdAt: dateWindow }, { updatedAt: dateWindow }] }
          : undefined,
        include: {
          tools: { where: { status: 'AKTIF' }, select: { code: true, name: true, totalStock: true, unit: true } },
          inventories: { where: { status: 'AKTIF' }, select: { code: true, name: true, totalStock: true, unit: true } },
        },
        orderBy: [{ room: 'asc' }, { cabinet: 'asc' }, { rack: 'asc' }],
      });

      const locRows = slots.map((s, idx) => {
        const items = [...s.tools, ...s.inventories];
        const totalStock = items.reduce((sum, it) => sum + it.totalStock, 0);
        return {
          'NO': idx + 1,
          'RUANG': s.room,
          'LOKASI INDUK': s.cabinet,
          'RAK / LACI': s.rack,
          'ZONA LOKASI': s.slotZone,
          'STATUS SLOT': items.length > 0 ? 'TERISI' : 'KOSONG',
          'BARANG TERIKAT': items.map((it) => `${it.code} (${it.name})`).join(', ') || '-',
          'STOK FISIK': totalStock,
          'CATATAN': s.notes || '',
        };
      });

      const wsLoc = XLSX.utils.json_to_sheet(sanitizeExcelRows(locRows));
      XLSX.utils.book_append_sheet(workbook, wsLoc, 'Lokasi Rak');
    }

    if (format === 'csv') {
      const firstSheet = workbook.SheetNames[0];
      const ws = workbook.Sheets[firstSheet];
      const csvBody = '\uFEFF' + XLSX.utils.sheet_to_csv(ws);
      const csvFilename = `Laporan_ERP_PT_YPTI_${type}${periodSuffix}_${dateStr}.csv`;
      return new NextResponse(csvBody, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${csvFilename}"`,
        },
      });
    }

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const filename = `Laporan_ERP_PT_YPTI_${type}${periodSuffix}_${dateStr}.xlsx`;

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    console.error('[api/excel/export GET]', err);
    return NextResponse.json({ error: 'Gagal mengekspor data laporan Excel.' }, { status: 500 });
  }
}
