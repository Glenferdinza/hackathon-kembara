import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { generateTemporaryPassword, requireActiveSession } from '@/lib/auth';
import { getAccountLimits, isQuotaFull } from '@/lib/system-limits';
import { isMachineDept } from '@/lib/departments';
import { buildUserBarcode, getReservedUserBarcodeError } from '@/lib/user-barcode';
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

function parseRawImportStock(rawVal: unknown): { value: number; error: string | null } {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    return { value: 1, error: null };
  }
  const str = String(rawVal).trim();
  if (!/^-?\d+$/.test(str)) {
    return { value: 0, error: `Jumlah stok "${str}" bukan angka bulat yang valid` };
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_STOCK_PER_IMPORT_ROW) {
    return {
      value: 0,
      error: `Jumlah stok harus antara 1 sampai ${MAX_STOCK_PER_IMPORT_ROW} per baris`,
    };
  }
  return { value: n, error: null };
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

    if (type !== 'tool' && type !== 'inventory' && type !== 'employee') {
      return NextResponse.json(
        { error: 'Tipe import harus "tool", "inventory", atau "employee".' },
        { status: 400 }
      );
    }
    if (mode !== 'preview' && mode !== 'commit') {
      return NextResponse.json({ error: 'Mode import harus "preview" atau "commit".' }, { status: 400 });
    }
    if (!file) {
      return NextResponse.json({ error: 'File Excel (.xlsx) wajib diunggah.' }, { status: 400 });
    }
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      return NextResponse.json({ error: 'Format file wajib berupa .xlsx atau .xls.' }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: 'Ukuran file melebihi batas maksimal 5 MB.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(arrayBuffer, { type: 'buffer' });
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

    if (type === 'employee') {
      const [existingEmployees, existingUsers] = await Promise.all([
        prisma.employee.findMany({ select: { nik: true, employeeCode: true, userBarcode: true } }),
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
      const existingUserEmails = new Set(existingUsers.map((u) => u.email.toUpperCase()));
      const seenNikInFile = new Set<string>();
      const seenEmpCodeInFile = new Set<string>();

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
    const defaultCat = activeCategories[0];

    if (type === 'tool') {
      const existingTools = await prisma.tool.findMany({ select: { code: true } });
      const existingCodes = new Set(existingTools.map((t) => t.code.toUpperCase()));
      const seenInFile = new Set<string>();

      let runningTotalUnits = 0;
      const parsedRows = rows.map((r, index) => {
        const code = sanitizeCell(r['KODE TOOL'] || r['KODE'] || r['code']).toUpperCase();
        const name = sanitizeCell(r['NAMA TOOL'] || r['NAMA'] || r['name']);
        const catCode = sanitizeCell(r['KODE KATEGORI'] || r['KATEGORI']).toUpperCase();
        const specs = sanitizeCell(r['SPESIFIKASI']);
        const unit = (sanitizeCell(r['SATUAN']) || 'PCS').toUpperCase();
        const rawStock = r['JUMLAH STOK'] ?? r['STOK'];
        const location = sanitizeCell(r['LOKASI RAK'] || r['LOKASI']) || 'Gudang Utama';
        const condition = (sanitizeCell(r['KONDISI']) || 'BAIK').toUpperCase();

        const errors: string[] = [];
        if (!code) errors.push('Kode tool wajib diisi');
        if (code) {
          const reservedErr = getReservedUserBarcodeError(code, 'Kode tool');
          if (reservedErr) errors.push(reservedErr);
        }
        if (!name) errors.push('Nama tool wajib diisi');
        if (code && existingCodes.has(code)) errors.push(`Kode ${code} sudah ada di database`);
        if (code && seenInFile.has(code)) errors.push(`Kode ${code} duplikat di dalam file Excel`);
        if (code) seenInFile.add(code);

        const resolvedCatId = catCode ? catMap[catCode] || allCatMap[catCode] : defaultCat?.id;
        if (catCode && !resolvedCatId) {
          errors.push(`Kode kategori "${catCode}" tidak ditemukan di database`);
        } else if (!resolvedCatId) {
          errors.push('Kategori default belum tersedia di database');
        }

        const parsedStock = parseRawImportStock(rawStock);
        if (parsedStock.error) {
          errors.push(parsedStock.error);
        } else {
          runningTotalUnits += parsedStock.value;
          if (runningTotalUnits > MAX_TOTAL_UNITS_PER_IMPORT) {
            errors.push(`Total seluruh unit melebihi batas ${MAX_TOTAL_UNITS_PER_IMPORT} unit per impor`);
          }
        }

        return {
          rowNumber: index + 2,
          code,
          name,
          categoryId: resolvedCatId || '',
          categoryName: catCode || defaultCat?.code || '-',
          specifications: specs || null,
          unit,
          totalStock: parsedStock.value,
          location,
          condition: ['BAIK', 'PERAWATAN', 'RUSAK'].includes(condition) ? condition : 'BAIK',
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
          rows: parsedRows,
        });
      }

      const validRows = parsedRows.filter((r) => r.isValid && Boolean(r.categoryId));
      if (validRows.length === 0) {
        return NextResponse.json(
          { error: 'Tidak ada baris tool valid yang dapat diimpor.' },
          { status: 400 }
        );
      }

      const importedCount = await prisma.$transaction(async (tx) => {
        const dbNow = await tx.tool.findMany({
          where: { code: { in: validRows.map((v) => v.code) } },
          select: { code: true },
        });
        const liveExistingSet = new Set(dbNow.map((d) => d.code.toUpperCase()));
        const readyRows = validRows.filter((v) => !liveExistingSet.has(v.code));
        if (readyRows.length === 0) {
          throw new Error('VALIDATION:Seluruh kode tool pada file sudah terdaftar di database.');
        }

        const createdTools = await tx.tool.createManyAndReturn({
          data: readyRows.map((row) => ({
            code: row.code,
            name: row.name,
            categoryId: row.categoryId,
            specifications: row.specifications,
            unit: row.unit,
            totalStock: row.totalStock,
            availableStock: row.totalStock,
            borrowedStock: 0,
            repairStock: 0,
            scrapStock: 0,
            location: row.location,
            condition: row.condition,
            status: 'AKTIF',
          })),
          select: { id: true, code: true, name: true, totalStock: true },
        });

        await tx.stockMovement.createMany({
          data: createdTools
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
              actorName: session.name || 'Admin',
              actorRole: session.role,
            })),
        });

        const unitBatch: Prisma.ToolUnitCreateManyInput[] = [];
        for (const tool of createdTools) {
          for (let seq = 1; seq <= tool.totalStock; seq++) {
            unitBatch.push({
              toolId: tool.id,
              unitCode: `${tool.code.toUpperCase()}-U${String(seq).padStart(2, '0')}`,
              maxLifeMinutes: 1200,
              usedLifeMinutes: 0,
              remainingLifeMinutes: 1200,
              resharpenCount: 0,
              status: 'TERSEDIA',
            });
          }
        }

        for (let i = 0; i < unitBatch.length; i += 1000) {
          await tx.toolUnit.createMany({ data: unitBatch.slice(i, i + 1000) });
        }

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Mengimpor ${createdTools.length} master tool beserta ${unitBatch.length} unit barcode dari file ${file.name}`,
          },
        });

        return createdTools.length;
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil mengimpor ${importedCount} data master tool.`,
        importedCount,
        skippedCount: parsedRows.length - importedCount,
        summary: {
          createdCount: importedCount,
          updatedCount: 0,
          skippedCount: parsedRows.length - importedCount,
        },
      });
    } else {
      const existingInvs = await prisma.inventory.findMany({ select: { code: true } });
      const existingCodes = new Set(existingInvs.map((i) => i.code.toUpperCase()));
      const seenInFile = new Set<string>();

      const parsedRows = rows.map((r, index) => {
        const code = sanitizeCell(r['KODE INVENTARIS'] || r['KODE']).toUpperCase();
        const name = sanitizeCell(r['NAMA BARANG'] || r['NAMA']);
        const catCode = sanitizeCell(r['KODE KATEGORI']).toUpperCase();
        const brand = sanitizeCell(r['MEREK']);
        const model = sanitizeCell(r['MODEL']);
        const serialNumber = sanitizeCell(r['SERIAL NUMBER']);
        const trackingType = (
          sanitizeCell(r['TIPE TRACKING']) || (serialNumber ? 'INDIVIDUAL' : 'QUANTITATIVE')
        ).toUpperCase();
        const unit = (sanitizeCell(r['SATUAN']) || 'UNIT').toUpperCase();
        const rawStock = r['JUMLAH STOK'];
        const location = sanitizeCell(r['LOKASI']) || 'Gudang Pusat';
        const condition = (sanitizeCell(r['KONDISI']) || 'BAIK').toUpperCase();

        const errors: string[] = [];
        if (!code) errors.push('Kode inventaris wajib diisi');
        if (code) {
          const reservedErr = getReservedUserBarcodeError(code, 'Kode inventaris');
          if (reservedErr) errors.push(reservedErr);
        }
        if (!name) errors.push('Nama barang wajib diisi');
        if (code && existingCodes.has(code)) errors.push(`Kode ${code} sudah ada di database`);
        if (code && seenInFile.has(code)) errors.push(`Kode ${code} duplikat di dalam file Excel`);
        if (code) seenInFile.add(code);

        const resolvedCatId = catCode ? catMap[catCode] || allCatMap[catCode] : defaultCat?.id;
        if (catCode && !resolvedCatId) {
          errors.push(`Kode kategori "${catCode}" tidak ditemukan di database`);
        } else if (!resolvedCatId) {
          errors.push('Kategori default belum tersedia di database');
        }

        let totalStock = 1;
        if (trackingType !== 'INDIVIDUAL') {
          const parsedStock = parseRawImportStock(rawStock);
          if (parsedStock.error) {
            errors.push(parsedStock.error);
            totalStock = 0;
          } else {
            totalStock = parsedStock.value;
          }
        }

        return {
          rowNumber: index + 2,
          code,
          name,
          categoryId: resolvedCatId || '',
          categoryName: catCode || defaultCat?.code || '-',
          brand: brand || null,
          model: model || null,
          serialNumber: serialNumber || null,
          trackingType: trackingType === 'INDIVIDUAL' ? 'INDIVIDUAL' : 'QUANTITATIVE',
          unit,
          totalStock,
          location,
          condition: ['BAIK', 'PERAWATAN', 'RUSAK'].includes(condition) ? condition : 'BAIK',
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
          rows: parsedRows,
        });
      }

      const validRows = parsedRows.filter((r) => r.isValid && Boolean(r.categoryId));
      if (validRows.length === 0) {
        return NextResponse.json(
          { error: 'Tidak ada baris inventaris valid yang dapat diimpor.' },
          { status: 400 }
        );
      }

      const importedCount = await prisma.$transaction(async (tx) => {
        const dbNow = await tx.inventory.findMany({
          where: { code: { in: validRows.map((v) => v.code) } },
          select: { code: true },
        });
        const liveExistingSet = new Set(dbNow.map((d) => d.code.toUpperCase()));
        const readyRows = validRows.filter((v) => !liveExistingSet.has(v.code));
        if (readyRows.length === 0) {
          throw new Error('VALIDATION:Seluruh kode inventaris pada file sudah terdaftar di database.');
        }

        const created = await tx.inventory.createManyAndReturn({
          data: readyRows.map((row) => ({
            code: row.code,
            name: row.name,
            categoryId: row.categoryId,
            brand: row.brand,
            model: row.model,
            serialNumber: row.serialNumber,
            trackingType: row.trackingType,
            unit: row.unit,
            totalStock: row.totalStock,
            availableStock: row.totalStock,
            borrowedStock: 0,
            repairStock: 0,
            scrapStock: 0,
            location: row.location,
            condition: row.condition,
            status: 'AKTIF',
          })),
          select: { id: true, code: true, name: true, totalStock: true },
        });

        await tx.stockMovement.createMany({
          data: created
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
              actorName: session.name || 'Admin',
              actorRole: session.role,
            })),
        });

        await tx.auditLog.create({
          data: {
            action: 'IMPORT_EXCEL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Mengimpor ${created.length} master inventaris dari file ${file.name}`,
          },
        });

        return created.length;
      });

      return NextResponse.json({
        success: true,
        message: `Berhasil mengimpor ${importedCount} data master inventaris.`,
        importedCount,
        skippedCount: parsedRows.length - importedCount,
        summary: {
          createdCount: importedCount,
          updatedCount: 0,
          skippedCount: parsedRows.length - importedCount,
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
