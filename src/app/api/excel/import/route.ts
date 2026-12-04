import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { generateTemporaryPassword, requireActiveSession } from '@/lib/auth';
import { getAccountLimits, isQuotaFull } from '@/lib/system-limits';
import { isMachineDept } from '@/lib/departments';
import { buildUserBarcode, getReservedUserBarcodeError } from '@/lib/user-barcode';
import { applyInventoryTotalStockTx, applyToolTotalStockTx } from '@/lib/stock-ledger';
import { normalizeRfidUid } from '@/lib/rfid';
import bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';

const MAX_STOCK_PER_IMPORT_ROW = 500;
const MAX_TOTAL_UNITS_PER_IMPORT = 5000;
const MAX_ROWS_PER_IMPORT = 2000;

function sanitizeCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  let str = String(val).trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = str.replace(/^[=+\-@\t\r]+/, '');
  }
  return str;
}

function parseRawImportStock(rawVal: unknown, allowZero = false): { value: number; error: string | null } {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    return { value: allowZero ? 0 : 1, error: null };
  }
  const str = String(rawVal).trim();
  if (!/^-?\d+$/.test(str)) {
    return { value: 0, error: `Jumlah stok "${str}" bukan angka bulat yang valid` };
  }
  const n = Number(str);
  const minVal = allowZero ? 0 : 1;
  if (!Number.isSafeInteger(n) || n < minVal || n > MAX_STOCK_PER_IMPORT_ROW) {
    return {
      value: 0,
      error: `Jumlah stok harus antara ${minVal} sampai ${MAX_STOCK_PER_IMPORT_ROW} per baris`,
    };
  }
  return { value: n, error: null };
}

function parseOptionalNonNegInt(rawVal: unknown, fieldLabel: string): { present: boolean; value: number; error: string | null } {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    return { present: false, value: 0, error: null };
  }
  const str = String(rawVal).trim();
  if (!/^-?\d+$/.test(str)) {
    return { present: true, value: 0, error: `${fieldLabel} "${str}" harus berupa bilangan bulat >= 0` };
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 0 || n > 2_147_483_647) {
    return { present: true, value: 0, error: `${fieldLabel} harus >= 0` };
  }
  return { present: true, value: n, error: null };
}

function parseConsumableFlag(rawVal: unknown): { present: boolean; value: boolean } {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    return { present: false, value: false };
  }
  const upper = String(rawVal).trim().toUpperCase();
  const isCons =
    upper === 'HABIS_PAKAI' ||
    upper === 'HABIS PAKAI' ||
    upper === 'CONSUMABLE' ||
    upper === 'YA' ||
    upper === 'TRUE' ||
    upper === '1';
  return { present: true, value: isCons };
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const type = String(formData.get('type') || 'tool');
    const mode = String(formData.get('mode') || 'preview');

    if (type !== 'tool' && type !== 'inventory' && type !== 'employee' && type !== 'location') {
      return NextResponse.json(
        { error: 'Tipe import harus "tool", "inventory", "employee", atau "location".' },
        { status: 400 }
      );
    }
    if (mode !== 'preview' && mode !== 'commit') {
      return NextResponse.json({ error: 'Mode import harus "preview" atau "commit".' }, { status: 400 });
    }
    if (!file) {
      return NextResponse.json({ error: 'File Excel atau CSV (.xlsx, .xls, .csv) wajib diunggah.' }, { status: 400 });
    }
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      return NextResponse.json({ error: 'Format file wajib berupa .xlsx, .xls, atau .csv.' }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: 'Ukuran file melebihi batas maksimal 5 MB.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const isCsv = /\.csv$/i.test(file.name);
    const workbook = isCsv
      ? XLSX.read(Buffer.from(arrayBuffer).toString('utf8').replace(/^\uFEFF/, ''), { type: 'string' })
      : XLSX.read(arrayBuffer, { type: 'buffer' });
    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      return NextResponse.json({ error: 'Workbook Excel tidak memiliki sheet yang terbaca.' }, { status: 400 });
    }
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    if (!worksheet) {
      return NextResponse.json({ error: 'Worksheet pertama pada Excel tidak dapat dibaca.' }, { status: 400 });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = XLSX.utils.sheet_to_json<any>(worksheet);
    if (!rows || rows.length === 0) {
      return NextResponse.json({ error: 'File Excel kosong atau tidak memiliki baris data.' }, { status: 400 });
    }
    if (rows.length > MAX_ROWS_PER_IMPORT) {
      return NextResponse.json(
        { error: `Jumlah baris melebihi batas maksimal ${MAX_ROWS_PER_IMPORT} baris per impor.` },
        { status: 400 }
      );
    }

    if (type === 'location') {
      const existingSlots = await prisma.storageSlot.findMany({
        select: { id: true, room: true, cabinet: true, rack: true, slotZone: true, notes: true },
      });
      const existingSlotMap = new Map(
        existingSlots.map((s) => [
          `${s.room.toLowerCase()}||${s.cabinet.toLowerCase()}||${s.rack.toLowerCase()}`,
          s,
        ])
      );
      const seenKeys = new Set<string>();

      const parsedRows = rows.map((r, index) => {
        const room = sanitizeCell(r['RUANG'] || r['room']);
        const cabinet = sanitizeCell(r['LOKASI INDUK'] || r['LEMARI'] || r['cabinet']);
        const rack = sanitizeCell(r['RAK / LACI'] || r['RAK'] || r['rack']);
        const rawZone = sanitizeCell(r['ZONA LOKASI'] || r['ZONA'] || r['slotZone']).toUpperCase();
        const slotZone =
          rawZone === 'REGRIND' || rawZone === 'BEKAS' || rawZone === 'KOIN'
            ? 'REGRIND'
            : rawZone === 'UMUM' || rawZone === 'INVENTARIS'
            ? 'UMUM'
            : 'BARU';
        const notes = sanitizeCell(r['CATATAN'] || r['notes']) || null;

        const errors: string[] = [];
        if (!room) errors.push('Kolom RUANG wajib diisi');
        if (!cabinet) errors.push('Kolom LOKASI INDUK wajib diisi');
        if (!rack) errors.push('Kolom RAK / LACI wajib diisi');

        const key = `${room.toLowerCase()}||${cabinet.toLowerCase()}||${rack.toLowerCase()}`;
        if (room && cabinet && rack) {
          if (seenKeys.has(key)) {
            errors.push(`Duplikat slot "${room} / ${cabinet} / ${rack}" dalam file`);
          }
          seenKeys.add(key);
        }

        const existingSlot = existingSlotMap.get(key) || null;
        return {
          rowNumber: index + 2,
          action: existingSlot ? ('UPDATE' as const) : ('CREATE' as const),
          existingId: existingSlot?.id || null,
          code: `${room} / ${cabinet}`,
          name: rack,
          department: slotZone,
          room,
          cabinet,
          rack,
          slotZone,
          notes,
          isValid: errors.length === 0,
          errors,
        };
      });

      const validRows = parsedRows.filter((p) => p.isValid);
      const invalidCount = parsedRows.length - validRows.length;

      if (mode === 'preview') {
        return NextResponse.json({
          type: 'location',
          totalRows: parsedRows.length,
          validCount: validRows.length,
          invalidCount,
          createCount: validRows.filter((v) => v.action === 'CREATE').length,
          updateCount: validRows.filter((v) => v.action === 'UPDATE').length,
          rows: parsedRows.slice(0, 100),
        });
      }

      if (validRows.length === 0) {
        return NextResponse.json({ error: 'Tidak ada baris lokasi valid yang dapat diimpor.' }, { status: 400 });
      }

      const summaryTx = await prisma.$transaction(async (tx) => {
        let createdCount = 0;
        let updatedCount = 0;

        for (const row of validRows) {
          if (row.action === 'UPDATE' && row.existingId) {
            await tx.storageSlot.update({
              where: { id: row.existingId },
              data: {
                slotZone: row.slotZone,
                ...(row.notes !== null ? { notes: row.notes } : {}),
              },
            });
            updatedCount += 1;
          } else {
            await tx.storageSlot.create({
              data: {
                room: row.room,
                cabinet: row.cabinet,
                rack: row.rack,
                slotZone: row.slotZone,
                notes: row.notes,
              },
            });
            createdCount += 1;
          }
        }

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_LOKASI_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Toolman',
            details: `Impor lokasi dari ${file.name}: ${createdCount} slot baru, ${updatedCount} diperbarui.`,
          },
        });

        return { createdCount, updatedCount };
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil memproses lokasi rak: ${summaryTx.createdCount} baru, ${summaryTx.updatedCount} diperbarui.`,
        importedCount: summaryTx.createdCount + summaryTx.updatedCount,
        skippedCount: parsedRows.length - validRows.length,
        summary: {
          createdCount: summaryTx.createdCount,
          updatedCount: summaryTx.updatedCount,
          skippedCount: parsedRows.length - validRows.length,
        },
      });
    }

    if (type === 'employee') {
      const [existingEmployees, existingUsers] = await Promise.all([
        prisma.employee.findMany({
          select: { nik: true, employeeCode: true, userBarcode: true, rfidUid: true },
        }),
        prisma.user.findMany({ select: { email: true } }),
      ]);
      const existingNiks = new Set(existingEmployees.map((e) => e.nik));
      const existingEmpCodes = new Set(
        existingEmployees
          .map((e) => e.employeeCode?.toUpperCase())
          .filter((v): v is string => Boolean(v))
      );
      const existingBarcodes = new Set(
        existingEmployees
          .map((e) => e.userBarcode?.toUpperCase())
          .filter((v): v is string => Boolean(v))
      );
      const existingRfids = new Set(
        existingEmployees
          .map((e) => e.rfidUid?.toUpperCase())
          .filter((v): v is string => Boolean(v))
      );
      const existingUserEmails = new Set(existingUsers.map((u) => u.email.toUpperCase()));
      const seenNikInFile = new Set<string>();
      const seenEmpCodeInFile = new Set<string>();
      const seenRfidInFile = new Set<string>();

      const parsedRows = rows.map((r, index) => {
        const rawNik = sanitizeCell(r['NIK'] || r['nik']);
        const nik = rawNik.replace(/\D/g, '').trim();
        const name = sanitizeCell(r['NAMA LENGKAP'] || r['NAMA'] || r['name']);
        const employeeCodeRaw = sanitizeCell(
          r['KODE KARYAWAN'] || r['KODE BADGE'] || r['employeeCode']
        ).toUpperCase();
        const employeeCode = employeeCodeRaw || null;
        const role = sanitizeCell(r['JABATAN'] || r['PERAN'] || r['role']) || 'Operator CNC';
        const department =
          sanitizeCell(r['DEPARTEMEN'] || r['department']) || 'Machining CNC';
        const rawShift = sanitizeCell(r['SHIFT'] || r['shift']);
        const shift = rawShift
          ? rawShift
          : isMachineDept(department)
          ? 'Shift 1 (Pagi)'
          : 'Non-Shift (Jam Kantor)';
        const phone = sanitizeCell(r['WHATSAPP'] || r['NO HP'] || r['TELEPON'] || r['phone']) || null;
        const email = sanitizeCell(r['EMAIL'] || r['email']) || null;
        const rawRfid = sanitizeCell(r['RFID UID'] || r['UID RFID'] || r['rfidUid']);
        const rfidUid = rawRfid ? normalizeRfidUid(rawRfid) : null;
        const userBarcode = buildUserBarcode(nik, 1);

        const errors: string[] = [];
        if (!/^\d{7}$/.test(nik)) {
          errors.push('NIK wajib berupa tepat 7 digit angka karyawan');
        }
        if (!name) {
          errors.push('Nama lengkap wajib diisi');
        }
        if (!department) {
          errors.push('Departemen wajib diisi');
        }
        if (nik && existingNiks.has(nik)) {
          errors.push(`NIK ${nik} sudah terdaftar di database`);
        }
        if (nik && existingUserEmails.has(nik)) {
          errors.push(`NIK ${nik} sudah dipakai akun login lain`);
        }
        if (nik && seenNikInFile.has(nik)) {
          errors.push(`NIK ${nik} duplikat di dalam file Excel`);
        }
        if (userBarcode && existingBarcodes.has(userBarcode)) {
          errors.push(`Barcode ${userBarcode} sudah terpakai`);
        }
        if (rawRfid && !rfidUid) {
          errors.push('Format RFID UID tidak valid (contoh: A3 4F 2B 11)');
        } else if (rfidUid) {
          if (existingRfids.has(rfidUid)) {
            errors.push(`RFID UID ${rfidUid} sudah terdaftar di database`);
          }
          if (seenRfidInFile.has(rfidUid)) {
            errors.push(`RFID UID ${rfidUid} duplikat di dalam file`);
          }
          seenRfidInFile.add(rfidUid);
        }
        if (employeeCode) {
          const reservedErr = getReservedUserBarcodeError(employeeCode, 'Kode Karyawan');
          if (reservedErr) errors.push(reservedErr);
          if (existingEmpCodes.has(employeeCode)) {
            errors.push(`Kode karyawan ${employeeCode} sudah terdaftar`);
          }
          if (seenEmpCodeInFile.has(employeeCode)) {
            errors.push(`Kode karyawan ${employeeCode} duplikat di dalam file`);
          }
          seenEmpCodeInFile.add(employeeCode);
        }
        if (nik) seenNikInFile.add(nik);

        return {
          rowNumber: index + 2,
          nik,
          name,
          employeeCode,
          rfidUid,
          userBarcode,
          role,
          department,
          shift,
          phone,
          email,
          isValid: errors.length === 0,
          errors,
        };
      });

      if (mode === 'preview') {
        return NextResponse.json({
          type: 'employee',
          totalRows: parsedRows.length,
          validCount: parsedRows.filter((r) => r.isValid).length,
          invalidCount: parsedRows.filter((r) => !r.isValid).length,
          rows: parsedRows,
        });
      }

      const validRows = parsedRows.filter((r) => r.isValid);
      if (validRows.length === 0) {
        return NextResponse.json(
          { error: 'Tidak ada baris karyawan valid yang dapat diimpor.' },
          { status: 400 }
        );
      }

      const tempPassword = generateTemporaryPassword(8);
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(tempPassword, salt);

      const createdEmployees = await prisma.$transaction(async (tx) => {
        const dbExisting = await tx.employee.findMany({
          where: { nik: { in: validRows.map((v) => v.nik) } },
          select: { nik: true },
        });
        const liveExistingNikSet = new Set(dbExisting.map((e) => e.nik));
        const readyRows = validRows.filter((v) => !liveExistingNikSet.has(v.nik));
        if (readyRows.length === 0) {
          throw new Error('VALIDATION:Seluruh NIK karyawan pada file sudah terdaftar di database.');
        }

        const operatorLimit = getAccountLimits().OPERATOR;
        if (operatorLimit > 0) {
          const activeOperators = await tx.user.count({
            where: { role: 'OPERATOR', status: 'AKTIF' },
          });
          if (isQuotaFull(operatorLimit, activeOperators + readyRows.length - 1)) {
            throw new Error(
              `VALIDATION:Kuota akun Operator aktif (${activeOperators}/${operatorLimit}) tidak mencukupi untuk mengimpor ${readyRows.length} karyawan baru.`
            );
          }
        }

        const created = await tx.employee.createManyAndReturn({
          data: readyRows.map((row) => ({
            nik: row.nik,
            employeeCode: row.employeeCode,
            rfidUid: row.rfidUid,
            userBarcode: buildUserBarcode(row.nik, 1),
            name: row.name,
            role: row.role,
            department: row.department,
            shift: row.shift,
            phone: row.phone,
            email: row.email,
            status: 'AKTIF',
            cardVersion: 1,
          })),
          select: {
            id: true,
            nik: true,
            employeeCode: true,
            userBarcode: true,
            name: true,
            role: true,
            department: true,
            shift: true,
            phone: true,
            email: true,
            status: true,
            cardVersion: true,
          },
        });

        await tx.user.createMany({
          data: created.map((emp) => ({
            email: emp.nik,
            name: emp.name,
            passwordHash,
            role: 'OPERATOR',
            department: emp.department,
            status: 'AKTIF',
            mustChangePassword: true,
            employeeId: emp.id,
          })),
        });

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_KARYAWAN_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Mengimpor ${created.length} karyawan beserta barcode unik (USR-...) dan akun Operator dari file ${file.name}.`,
          },
        });

        return created;
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil mengimpor ${createdEmployees.length} data karyawan beserta barcode uniknya.`,
        importedCount: createdEmployees.length,
        skippedCount: parsedRows.length - createdEmployees.length,
        temporaryPassword: tempPassword,
        createdEmployees,
        summary: {
          createdCount: createdEmployees.length,
          updatedCount: 0,
          skippedCount: parsedRows.length - createdEmployees.length,
        },
      });
    }

    const categories = await prisma.category.findMany({ orderBy: { code: 'asc' } });
    if (categories.length === 0) {
      return NextResponse.json(
        {
          error:
            'Data kategori di database masih kosong. Jalankan seed awal atau tambahkan kategori terlebih dahulu sebelum mengimpor Excel.',
        },
        { status: 400 }
      );
    }

    const expectedItemType = type === 'tool' ? 'TOOL' : 'INVENTORY';
    const typedCategories = categories.filter((c) => c.itemType === expectedItemType);
    const activeCategories = typedCategories.length > 0 ? typedCategories : categories;
    const catMap = Object.fromEntries(activeCategories.map((c) => [c.code.toUpperCase(), c.id]));
    const allCatMap = Object.fromEntries(categories.map((c) => [c.code.toUpperCase(), c.id]));
    const allCatByNameMap = Object.fromEntries(categories.map((c) => [c.name.trim().toUpperCase(), c.id]));
    const defaultCat = activeCategories[0];

    const resolveStorageSlotIdTx = async (
      tx: Prisma.TransactionClient,
      room: string | null,
      cabinet: string | null,
      rack: string | null,
      exclude?: { toolId?: string; inventoryId?: string }
    ): Promise<{ storageSlotId: string | null; location?: string; rack?: string }> => {
      if (!room || !cabinet || !rack) {
        return { storageSlotId: null };
      }
      const cleanRoom = room.trim().slice(0, 100);
      const cleanCabinet = cabinet.trim().slice(0, 100);
      const cleanRack = rack.trim().slice(0, 120);
      const slot = await tx.storageSlot.upsert({
        where: {
          room_cabinet_rack: {
            room: cleanRoom,
            cabinet: cleanCabinet,
            rack: cleanRack,
          },
        },
        update: {},
        create: {
          room: cleanRoom,
          cabinet: cleanCabinet,
          rack: cleanRack,
        },
        include: {
          tools: {
            where: { status: 'AKTIF', ...(exclude?.toolId ? { id: { not: exclude.toolId } } : {}) },
            select: { id: true, code: true },
          },
          inventories: {
            where: { status: 'AKTIF', ...(exclude?.inventoryId ? { id: { not: exclude.inventoryId } } : {}) },
            select: { id: true, code: true },
          },
        },
      });
      if (slot.tools.length > 0 || slot.inventories.length > 0) {
        const blocker = slot.tools[0]?.code || slot.inventories[0]?.code || '';
        throw new Error(
          `VALIDATION:Slot lokasi ${cleanRoom} > ${cleanCabinet} > ${cleanRack} sudah terisi oleh ${blocker}.`
        );
      }
      return {
        storageSlotId: slot.id,
        location: `${cleanRoom} / ${cleanCabinet}`,
        rack: cleanRack,
      };
    };

    if (type === 'tool') {
      const existingTools = await prisma.tool.findMany({
        select: {
          id: true,
          code: true,
          borrowedStock: true,
          repairStock: true,
          totalStock: true,
          isConsumable: true,
        },
      });
      const existingByCode = new Map(existingTools.map((t) => [t.code.toUpperCase(), t]));
      const seenInFile = new Set<string>();

      let runningNewUnits = 0;
      const parsedRows = rows.map((r, index) => {
        const code = sanitizeCell(r['KODE TOOL'] || r['KODE'] || r['code']).toUpperCase();
        const existingRow = code ? existingByCode.get(code) : undefined;
        const action: 'CREATE' | 'UPDATE' = existingRow ? 'UPDATE' : 'CREATE';

        const name = sanitizeCell(r['NAMA TOOL'] || r['NAMA'] || r['name']);
        const catCode = sanitizeCell(r['KODE KATEGORI'] || r['KATEGORI']).toUpperCase();
        const brandRaw = r['BRAND'] ?? r['MEREK'];
        const brand = brandRaw !== undefined ? sanitizeCell(brandRaw) : undefined;
        const sizeRaw = r['UKURAN (SIZE)'] ?? r['UKURAN'] ?? r['SIZE'];
        const size = sizeRaw !== undefined ? sanitizeCell(sizeRaw) : undefined;
        const matRaw = r['MATERIAL NUMBER'] ?? r['KODE SUPPLIER'] ?? r['MATERIAL NO'];
        const materialNumber = matRaw !== undefined ? sanitizeCell(matRaw).toUpperCase() : undefined;
        const specsRaw = r['SPESIFIKASI'];
        const specs = specsRaw !== undefined ? sanitizeCell(specsRaw) : undefined;
        const consumableParsed = parseConsumableFlag(r['JENIS ALAT'] ?? r['HABIS PAKAI']);
        const unitRaw = sanitizeCell(r['SATUAN']);
        const unit = (unitRaw || 'PCS').toUpperCase();

        const rawPrice = r['HARGA SATUAN'] ?? r['HARGA (RP)'] ?? r['HARGA'];
        const parsedPrice = parseOptionalNonNegInt(rawPrice, 'Harga satuan');
        const rawRegrindPrice = r['HARGA ASAHAN (REGRIND)'] ?? r['REGRIND PRICE'];
        const parsedRegrindPrice = parseOptionalNonNegInt(rawRegrindPrice, 'Harga asahan (regrind)');

        const rawMaxLife = r['UMUR MAKS (MENIT)'] ?? r['UMUR PAKAI'] ?? r['LIFETIME'];
        const parsedLife = parseOptionalNonNegInt(rawMaxLife, 'Umur maks (menit)');

        const rawStock = r['TOTAL STOK'] ?? r['JUMLAH STOK'] ?? r['STOK'];
        const hasStockCol = rawStock !== undefined && rawStock !== null && String(rawStock).trim() !== '';
        const parsedStock = parseRawImportStock(rawStock, action === 'UPDATE');

        const roomVal = sanitizeCell(r['RUANG']);
        const cabinetVal = sanitizeCell(r['LOKASI INDUK'] || r['LOKASI RAK'] || r['LOKASI']);
        const rackVal = sanitizeCell(r['RAK / LACI'] || r['RAK']);
        const location =
          roomVal && cabinetVal
            ? `${roomVal} / ${cabinetVal}`
            : cabinetVal || (action === 'CREATE' ? 'Gudang Utama' : '');
        const condition = (sanitizeCell(r['KONDISI']) || 'BAIK').toUpperCase();

        const errors: string[] = [];
        if (!code) errors.push('Kode tool wajib diisi');
        if (code) {
          const reservedErr = getReservedUserBarcodeError(code, 'Kode tool');
          if (reservedErr) errors.push(reservedErr);
        }
        if (action === 'CREATE' && !name) errors.push('Nama tool wajib diisi untuk item baru');
        if (code && seenInFile.has(code)) errors.push(`Kode ${code} duplikat di dalam file`);
        if (code) seenInFile.add(code);

        const resolvedCatId = catCode
          ? catMap[catCode] || allCatMap[catCode] || allCatByNameMap[catCode]
          : defaultCat?.id;
        if (catCode && !resolvedCatId) {
          errors.push(`Kategori "${catCode}" tidak ditemukan di database`);
        } else if (action === 'CREATE' && !resolvedCatId) {
          errors.push('Kategori default belum tersedia di database');
        }

        if (parsedPrice.error) errors.push(parsedPrice.error);
        if (parsedRegrindPrice.error) errors.push(parsedRegrindPrice.error);
        if (parsedLife.error) errors.push(parsedLife.error);

        if (hasStockCol || action === 'CREATE') {
          if (parsedStock.error) {
            errors.push(parsedStock.error);
          } else if (existingRow) {
            const minAllowed = existingRow.borrowedStock + existingRow.repairStock;
            if (parsedStock.value < minAllowed) {
              errors.push(`Total stok (${parsedStock.value}) < unit dipinjam/servis (${minAllowed})`);
            }
          } else {
            runningNewUnits += parsedStock.value;
            if (runningNewUnits > MAX_TOTAL_UNITS_PER_IMPORT) {
              errors.push(`Total seluruh unit baru melebihi batas ${MAX_TOTAL_UNITS_PER_IMPORT} unit per impor`);
            }
          }
        }

        return {
          rowNumber: index + 2,
          action,
          code,
          name: name || (existingRow ? '(Tetap)' : ''),
          rawName: name,
          categoryId: resolvedCatId || '',
          hasCategory: Boolean(catCode),
          categoryName: catCode || defaultCat?.code || '-',
          brand,
          size,
          materialNumber,
          specifications: specs,
          hasConsumableCol: consumableParsed.present,
          isConsumable: consumableParsed.present ? consumableParsed.value : existingRow?.isConsumable ?? false,
          unit: unitRaw ? unit : undefined,
          effectiveUnit: unit,
          hasPriceCol: parsedPrice.present,
          price: parsedPrice.value,
          hasRegrindPriceCol: parsedRegrindPrice.present,
          regrindPrice: parsedRegrindPrice.value,
          hasLifeCol: parsedLife.present,
          maxLifeMinutes: parsedLife.present ? parsedLife.value : 0,
          hasStockCol,
          totalStock: hasStockCol || action === 'CREATE' ? parsedStock.value : existingRow?.totalStock ?? 0,
          room: roomVal || null,
          cabinet: cabinetVal || null,
          rack: rackVal || null,
          location,
          hasLocationCol: Boolean(roomVal || cabinetVal),
          hasRackCol: r['RAK / LACI'] !== undefined || r['RAK'] !== undefined,
          condition: sanitizeCell(r['KONDISI'])
            ? ['BAIK', 'PERAWATAN', 'RUSAK'].includes(condition)
              ? condition
              : 'BAIK'
            : undefined,
          isValid: errors.length === 0,
          errors,
        };
      });

      if (mode === 'preview') {
        return NextResponse.json({
          type: 'tool',
          totalRows: parsedRows.length,
          validCount: parsedRows.filter((r) => r.isValid).length,
          invalidCount: parsedRows.filter((r) => !r.isValid).length,
          createCount: parsedRows.filter((r) => r.isValid && r.action === 'CREATE').length,
          updateCount: parsedRows.filter((r) => r.isValid && r.action === 'UPDATE').length,
          rows: parsedRows,
        });
      }

      const validRows = parsedRows.filter((r) => r.isValid);
      if (validRows.length === 0) {
        return NextResponse.json(
          { error: 'Tidak ada baris tool valid yang dapat diproses.' },
          { status: 400 }
        );
      }

      const summaryTx = await prisma.$transaction(async (tx) => {
        const dbExistingList = await tx.tool.findMany({
          where: { code: { in: validRows.map((v) => v.code) } },
        });
        const liveByCode = new Map(dbExistingList.map((d) => [d.code.toUpperCase(), d]));
        const createRows = validRows.filter((v) => !liveByCode.has(v.code) && Boolean(v.categoryId));
        const updateRows = validRows.filter((v) => liveByCode.has(v.code));

        let createdCount = 0;
        let updatedCount = 0;
        let generatedUnitCount = 0;

        if (createRows.length > 0) {
          const createData = [];
          for (const row of createRows) {
            const resolvedSlot = await resolveStorageSlotIdTx(tx, row.room, row.cabinet, row.rack);
            createData.push({
              code: row.code,
              name: row.rawName,
              categoryId: row.categoryId,
              brand: row.brand ? row.brand.slice(0, 120) : null,
              size: row.size ? row.size.slice(0, 120) : null,
              materialNumber: row.materialNumber ? row.materialNumber.slice(0, 120) : null,
              specifications: row.specifications || null,
              isConsumable: row.isConsumable,
              unit: row.effectiveUnit,
              price: row.hasPriceCol ? row.price : 0,
              regrindPrice: row.isConsumable ? 0 : row.hasRegrindPriceCol ? row.regrindPrice : 0,
              maxLifeMinutes: row.isConsumable ? 0 : row.maxLifeMinutes,
              totalStock: row.totalStock,
              availableStock: row.totalStock,
              borrowedStock: 0,
              repairStock: 0,
              scrapStock: 0,
              storageSlotId: resolvedSlot.storageSlotId,
              location: resolvedSlot.location || row.location || 'Gudang Utama',
              rack: resolvedSlot.rack ?? (row.rack ? row.rack.slice(0, 120) : null),
              condition: row.condition || 'BAIK',
              status: 'AKTIF',
            });
          }

          const createdTools = await tx.tool.createManyAndReturn({
            data: createData,
            select: {
              id: true,
              code: true,
              name: true,
              totalStock: true,
              isConsumable: true,
              maxLifeMinutes: true,
            },
          });
          createdCount = createdTools.length;

          const movRows = createdTools
            .filter((t) => t.totalStock > 0)
            .map((t) => ({
              itemType: 'TOOL',
              toolId: t.id,
              itemCode: t.code,
              itemName: t.name,
              movementType: 'MASUK',
              source: 'IMPORT_EXCEL',
              quantity: t.totalStock,
              stockBefore: 0,
              stockAfter: t.totalStock,
              notes: `Impor dari file ${file.name}`.slice(0, 500),
              actorId: session.id,
              actorName: session.name || 'Toolman',
              actorRole: session.role,
            }));
          if (movRows.length > 0) {
            await tx.stockMovement.createMany({ data: movRows });
          }

          const unitBatch: Prisma.ToolUnitCreateManyInput[] = [];
          for (const tool of createdTools) {
            if (tool.isConsumable) continue;
            for (let seq = 1; seq <= tool.totalStock; seq++) {
              unitBatch.push({
                toolId: tool.id,
                unitCode: `${tool.code.toUpperCase()}-U${String(seq).padStart(2, '0')}`,
                maxLifeMinutes: tool.maxLifeMinutes,
                usedLifeMinutes: 0,
                remainingLifeMinutes: tool.maxLifeMinutes,
                resharpenCount: 0,
                status: 'TERSEDIA',
              });
            }
          }
          generatedUnitCount = unitBatch.length;
          for (let i = 0; i < unitBatch.length; i += 1000) {
            await tx.toolUnit.createMany({ data: unitBatch.slice(i, i + 1000) });
          }
        }

        const actor = { id: session.id, name: session.name || 'Toolman', role: session.role };
        for (const row of updateRows) {
          const existingTool = liveByCode.get(row.code)!;
          const nextConsumable = row.hasConsumableCol ? row.isConsumable : existingTool.isConsumable;
          const nextMaxLife = nextConsumable
            ? 0
            : row.hasLifeCol
            ? row.maxLifeMinutes
            : existingTool.maxLifeMinutes;

          let slotPatch: { storageSlotId?: string | null; location?: string; rack?: string | null } = {};
          if (row.room && row.cabinet && row.rack) {
            const resolvedSlot = await resolveStorageSlotIdTx(
              tx,
              row.room,
              row.cabinet,
              row.rack,
              { toolId: existingTool.id }
            );
            slotPatch = {
              storageSlotId: resolvedSlot.storageSlotId,
              location: resolvedSlot.location,
              rack: resolvedSlot.rack,
            };
          } else {
            if (row.hasLocationCol && row.location) {
              slotPatch.location = row.location;
              slotPatch.storageSlotId = null;
            }
            if (row.hasRackCol) {
              slotPatch.rack = row.rack ? row.rack.slice(0, 120) : null;
              slotPatch.storageSlotId = null;
            }
          }

          await tx.tool.update({
            where: { id: existingTool.id },
            data: {
              ...(row.rawName ? { name: row.rawName } : {}),
              ...(row.hasCategory && row.categoryId ? { categoryId: row.categoryId } : {}),
              ...(row.brand !== undefined ? { brand: row.brand ? row.brand.slice(0, 120) : null } : {}),
              ...(row.size !== undefined ? { size: row.size ? row.size.slice(0, 120) : null } : {}),
              ...(row.materialNumber !== undefined
                ? { materialNumber: row.materialNumber ? row.materialNumber.slice(0, 120) : null }
                : {}),
              ...(row.specifications !== undefined
                ? { specifications: row.specifications || null }
                : {}),
              ...(row.hasConsumableCol ? { isConsumable: nextConsumable } : {}),
              ...(row.unit ? { unit: row.unit } : {}),
              ...(row.hasPriceCol ? { price: row.price } : {}),
              ...(row.hasRegrindPriceCol ? { regrindPrice: nextConsumable ? 0 : row.regrindPrice } : {}),
              ...(row.hasLifeCol || row.hasConsumableCol ? { maxLifeMinutes: nextMaxLife } : {}),
              ...slotPatch,
              ...(row.condition ? { condition: row.condition } : {}),
            },
          });

          if ((row.hasLifeCol || row.hasConsumableCol) && !nextConsumable && nextMaxLife !== existingTool.maxLifeMinutes) {
            const availUnits = await tx.toolUnit.findMany({
              where: { toolId: existingTool.id, status: 'TERSEDIA' },
              select: { id: true, usedLifeMinutes: true },
            });
            for (const u of availUnits) {
              await tx.toolUnit.update({
                where: { id: u.id },
                data: {
                  maxLifeMinutes: nextMaxLife,
                  remainingLifeMinutes:
                    u.usedLifeMinutes === 0 ? nextMaxLife : nextMaxLife - u.usedLifeMinutes,
                },
              });
            }
          }

          if (row.hasStockCol && row.totalStock !== existingTool.totalStock) {
            await applyToolTotalStockTx(tx, existingTool.id, row.totalStock, {
              actor,
              source: 'IMPORT_EXCEL',
              notes: `Update massal dari file ${file.name}`.slice(0, 500),
            });
          }

          updatedCount += 1;
        }

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Toolman',
            details: `Impor/Update massal tool dari ${file.name}: ${createdCount} baru (${generatedUnitCount} unit), ${updatedCount} diperbarui.`,
          },
        });

        return { createdCount, updatedCount };
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil memproses master tool: ${summaryTx.createdCount} baru, ${summaryTx.updatedCount} diperbarui.`,
        importedCount: summaryTx.createdCount + summaryTx.updatedCount,
        skippedCount: parsedRows.length - (summaryTx.createdCount + summaryTx.updatedCount),
        summary: {
          createdCount: summaryTx.createdCount,
          updatedCount: summaryTx.updatedCount,
          skippedCount: parsedRows.length - (summaryTx.createdCount + summaryTx.updatedCount),
        },
      });
    } else {
      const existingInvs = await prisma.inventory.findMany({
        select: { id: true, code: true, totalStock: true, borrowedStock: true, repairStock: true },
      });
      const existingByCode = new Map(existingInvs.map((i) => [i.code.toUpperCase(), i]));
      const seenInFile = new Set<string>();

      const parsedRows = rows.map((r, index) => {
        const code = sanitizeCell(r['KODE INVENTARIS'] || r['KODE']).toUpperCase();
        const existingInv = code ? existingByCode.get(code) : undefined;
        const action: 'CREATE' | 'UPDATE' = existingInv ? 'UPDATE' : 'CREATE';

        const name = sanitizeCell(r['NAMA BARANG'] || r['NAMA']);
        const catCode = sanitizeCell(r['KODE KATEGORI'] || r['KATEGORI']).toUpperCase();
        const brandRaw = r['MEREK'] ?? r['BRAND'];
        const brandClean = brandRaw !== undefined ? sanitizeCell(brandRaw) : undefined;
        const brand = brandClean === '-' ? '' : brandClean;
        const modelRaw = r['MODEL'];
        const modelClean = modelRaw !== undefined ? sanitizeCell(modelRaw) : undefined;
        const model = modelClean === '-' ? '' : modelClean;
        const serialRaw = r['SERIAL NUMBER'];
        const serialClean = serialRaw !== undefined ? sanitizeCell(serialRaw) : undefined;
        const serialNumber = serialClean === '-' ? '' : serialClean;
        const trackingRaw = sanitizeCell(r['TIPE TRACKING']);
        const trackingType = (
          trackingRaw || (serialNumber ? 'INDIVIDUAL' : 'QUANTITATIVE')
        ).toUpperCase();
        const unitRaw = sanitizeCell(r['SATUAN']);
        const unit = (unitRaw || 'UNIT').toUpperCase();
        const rawStock = r['TOTAL STOK'] ?? r['JUMLAH STOK'];
        const hasStockCol = rawStock !== undefined && rawStock !== null && String(rawStock).trim() !== '';
        const roomVal = sanitizeCell(r['RUANG']);
        const cabinetVal = sanitizeCell(r['LOKASI INDUK'] || r['LOKASI RAK']);
        const legacyLocation = sanitizeCell(r['LOKASI']);
        const rackRaw = r['RAK / LACI'] ?? r['RAK'];
        const rack = rackRaw !== undefined ? sanitizeCell(rackRaw) : undefined;
        const location =
          roomVal && (cabinetVal || legacyLocation)
            ? `${roomVal} / ${cabinetVal || legacyLocation}`
            : cabinetVal || legacyLocation || (action === 'CREATE' ? 'Gudang Pusat' : '');
        const condition = (sanitizeCell(r['KONDISI']) || 'BAIK').toUpperCase();

        const errors: string[] = [];
        if (!code) errors.push('Kode inventaris wajib diisi');
        if (code) {
          const reservedErr = getReservedUserBarcodeError(code, 'Kode inventaris');
          if (reservedErr) errors.push(reservedErr);
        }
        if (action === 'CREATE' && !name) errors.push('Nama barang wajib diisi');
        if (code && seenInFile.has(code)) errors.push(`Kode ${code} duplikat di dalam file`);
        if (code) seenInFile.add(code);

        const resolvedCatId = catCode
          ? catMap[catCode] || allCatMap[catCode] || allCatByNameMap[catCode]
          : defaultCat?.id;
        if (catCode && !resolvedCatId) {
          errors.push(`Kode kategori "${catCode}" tidak ditemukan di database`);
        } else if (action === 'CREATE' && !resolvedCatId) {
          errors.push('Kategori default belum tersedia di database');
        }

        let totalStock = existingInv?.totalStock ?? 1;
        if (trackingType !== 'INDIVIDUAL' && (hasStockCol || action === 'CREATE')) {
          const parsedStock = parseRawImportStock(rawStock, action === 'UPDATE');
          if (parsedStock.error) {
            errors.push(parsedStock.error);
            totalStock = 0;
          } else if (existingInv) {
            const minAllowed = existingInv.borrowedStock + existingInv.repairStock;
            if (parsedStock.value < minAllowed) {
              errors.push(`Total stok (${parsedStock.value}) < unit dipinjam/servis (${minAllowed})`);
            }
            totalStock = parsedStock.value;
          } else {
            totalStock = parsedStock.value;
          }
        }

        return {
          rowNumber: index + 2,
          action,
          code,
          name: name || (existingInv ? '(Tetap)' : ''),
          rawName: name,
          categoryId: resolvedCatId || '',
          hasCategory: Boolean(catCode),
          categoryName: catCode || defaultCat?.code || '-',
          brand: brand !== undefined ? brand || null : undefined,
          model: model !== undefined ? model || null : undefined,
          serialNumber: serialNumber !== undefined ? serialNumber || null : undefined,
          trackingType: trackingType === 'INDIVIDUAL' ? 'INDIVIDUAL' : 'QUANTITATIVE',
          hasTrackingCol: Boolean(trackingRaw),
          unit: unitRaw ? unit : undefined,
          effectiveUnit: unit,
          hasStockCol,
          totalStock,
          room: roomVal || null,
          cabinet: cabinetVal || legacyLocation || null,
          location,
          hasLocationCol: Boolean(roomVal || cabinetVal || legacyLocation),
          hasRackCol: rackRaw !== undefined,
          rack,
          condition: sanitizeCell(r['KONDISI'])
            ? ['BAIK', 'PERAWATAN', 'RUSAK'].includes(condition)
              ? condition
              : 'BAIK'
            : undefined,
          isValid: errors.length === 0,
          errors,
        };
      });

      if (mode === 'preview') {
        return NextResponse.json({
          type: 'inventory',
          totalRows: parsedRows.length,
          validCount: parsedRows.filter((r) => r.isValid).length,
          invalidCount: parsedRows.filter((r) => !r.isValid).length,
          createCount: parsedRows.filter((r) => r.isValid && r.action === 'CREATE').length,
          updateCount: parsedRows.filter((r) => r.isValid && r.action === 'UPDATE').length,
          rows: parsedRows,
        });
      }

      const validRows = parsedRows.filter((r) => r.isValid);
      if (validRows.length === 0) {
        return NextResponse.json(
          { error: 'Tidak ada baris inventaris valid yang dapat diproses.' },
          { status: 400 }
        );
      }

      const summaryTx = await prisma.$transaction(async (tx) => {
        const dbNow = await tx.inventory.findMany({
          where: { code: { in: validRows.map((v) => v.code) } },
        });
        const liveByCode = new Map(dbNow.map((d) => [d.code.toUpperCase(), d]));
        const createRows = validRows.filter((v) => !liveByCode.has(v.code) && Boolean(v.categoryId));
        const updateRows = validRows.filter((v) => liveByCode.has(v.code));

        let createdCount = 0;
        let updatedCount = 0;

        if (createRows.length > 0) {
          const createData = [];
          for (const row of createRows) {
            const resolvedSlot = await resolveStorageSlotIdTx(
              tx,
              row.room,
              row.cabinet,
              row.rack || null
            );
            createData.push({
              code: row.code,
              name: row.rawName,
              categoryId: row.categoryId,
              brand: row.brand ?? null,
              model: row.model ?? null,
              serialNumber: row.serialNumber ?? null,
              trackingType: row.trackingType,
              unit: row.effectiveUnit,
              totalStock: row.totalStock,
              availableStock: row.totalStock,
              borrowedStock: 0,
              repairStock: 0,
              scrapStock: 0,
              storageSlotId: resolvedSlot.storageSlotId,
              location: resolvedSlot.location || row.location || 'Gudang Pusat',
              rack: resolvedSlot.rack ?? (row.rack ? row.rack.slice(0, 120) : null),
              condition: row.condition || 'BAIK',
              status: 'AKTIF',
            });
          }

          const created = await tx.inventory.createManyAndReturn({
            data: createData,
            select: { id: true, code: true, name: true, totalStock: true },
          });
          createdCount = created.length;

          const movRows = created
            .filter((inv) => inv.totalStock > 0)
            .map((inv) => ({
              itemType: 'INVENTORY',
              inventoryId: inv.id,
              itemCode: inv.code,
              itemName: inv.name,
              movementType: 'MASUK',
              source: 'IMPORT_EXCEL',
              quantity: inv.totalStock,
              stockBefore: 0,
              stockAfter: inv.totalStock,
              notes: `Impor dari file ${file.name}`.slice(0, 500),
              actorId: session.id,
              actorName: session.name || 'Toolman',
              actorRole: session.role,
            }));
          if (movRows.length > 0) {
            await tx.stockMovement.createMany({ data: movRows });
          }
        }

        const actor = { id: session.id, name: session.name || 'Toolman', role: session.role };
        for (const row of updateRows) {
          const existingInv = liveByCode.get(row.code)!;
          let slotPatch: { storageSlotId?: string | null; location?: string; rack?: string | null } = {};
          if (row.room && row.cabinet && row.rack) {
            const resolvedSlot = await resolveStorageSlotIdTx(
              tx,
              row.room,
              row.cabinet,
              row.rack,
              { inventoryId: existingInv.id }
            );
            slotPatch = {
              storageSlotId: resolvedSlot.storageSlotId,
              location: resolvedSlot.location,
              rack: resolvedSlot.rack,
            };
          } else {
            if (row.hasLocationCol && row.location) {
              slotPatch.location = row.location;
              slotPatch.storageSlotId = null;
            }
            if (row.hasRackCol) {
              slotPatch.rack = row.rack ? row.rack.slice(0, 120) : null;
              slotPatch.storageSlotId = null;
            }
          }

          await tx.inventory.update({
            where: { id: existingInv.id },
            data: {
              ...(row.rawName ? { name: row.rawName } : {}),
              ...(row.hasCategory && row.categoryId ? { categoryId: row.categoryId } : {}),
              ...(row.brand !== undefined ? { brand: row.brand } : {}),
              ...(row.model !== undefined ? { model: row.model } : {}),
              ...(row.serialNumber !== undefined ? { serialNumber: row.serialNumber } : {}),
              ...(row.unit ? { unit: row.unit } : {}),
              ...slotPatch,
              ...(row.condition ? { condition: row.condition } : {}),
            },
          });

          if (
            row.hasStockCol &&
            existingInv.trackingType !== 'INDIVIDUAL' &&
            row.totalStock !== existingInv.totalStock
          ) {
            await applyInventoryTotalStockTx(tx, existingInv.id, row.totalStock, {
              actor,
              source: 'IMPORT_EXCEL',
              notes: `Update massal dari file ${file.name}`.slice(0, 500),
            });
          }
          updatedCount += 1;
        }

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Toolman',
            details: `Impor/Update massal inventaris dari ${file.name}: ${createdCount} baru, ${updatedCount} diperbarui.`,
          },
        });

        return { createdCount, updatedCount };
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil memproses master inventaris: ${summaryTx.createdCount} baru, ${summaryTx.updatedCount} diperbarui.`,
        importedCount: summaryTx.createdCount + summaryTx.updatedCount,
        skippedCount: parsedRows.length - (summaryTx.createdCount + summaryTx.updatedCount),
        summary: {
          createdCount: summaryTx.createdCount,
          updatedCount: summaryTx.updatedCount,
          skippedCount: parsedRows.length - (summaryTx.createdCount + summaryTx.updatedCount),
        },
      });
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: rawMsg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/excel/import POST]', err);
    return NextResponse.json({ error: 'Gagal memproses file Excel.' }, { status: 500 });
  }
}
