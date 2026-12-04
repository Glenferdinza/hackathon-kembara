import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAccountLimits, isQuotaFull } from '@/lib/system-limits';
import { requireActiveSession } from '@/lib/auth';

const DEFAULT_OPERATOR_PASSWORD = 'operator123';
import {
  buildUserBarcode,
  getReservedUserBarcodeError,
  parseUserBarcodeNik,
  resolveEmployeeBarcode,
} from '@/lib/user-barcode';
import { parseItemImageInput } from '@/lib/item-image';
import { normalizeRfidUid } from '@/lib/rfid';
import bcrypt from 'bcryptjs';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;
    const isOperator = auth.session.role === 'OPERATOR';

    const { searchParams } = new URL(request.url);
    const nik = searchParams.get('nik');
    const barcode = searchParams.get('barcode');
    const rfid = searchParams.get('rfid');
    const search = searchParams.get('search');
    const compact = searchParams.get('compact') === '1';

    const lookupParam = rfid || barcode || nik;
    if (lookupParam) {
      const cleanLookup = lookupParam.trim();
      const upperLookup = cleanLookup.toUpperCase();
      const parsedUserBarcode = parseUserBarcodeNik(upperLookup);
      const normalizedRfid = !isOperator ? normalizeRfidUid(cleanLookup) : null;

      const employee = isOperator
        ? await prisma.employee.findFirst({
            where: {
              OR: [
                { userBarcode: upperLookup },
                { employeeCode: upperLookup },
                ...(parsedUserBarcode && parsedUserBarcode.version === 1
                  ? [{ nik: parsedUserBarcode.nik, cardVersion: 1 }]
                  : []),
              ],
            },
            select: {
              id: true,
              employeeCode: true,
              userBarcode: true,
              cardVersion: true,
              name: true,
              role: true,
              department: true,
              shift: true,
              status: true,
            },
          })
        : await prisma.employee.findFirst({
            where: {
              OR: [
                { userBarcode: upperLookup },
                { nik: cleanLookup },
                { employeeCode: upperLookup },
                ...(normalizedRfid ? [{ rfidUid: normalizedRfid }] : []),
                ...(parsedUserBarcode && parsedUserBarcode.version === 1
                  ? [{ nik: parsedUserBarcode.nik, cardVersion: 1 }]
                  : []),
              ],
            },
            omit: { imageData: true },
            include: {
              user: { select: { id: true, email: true, role: true, status: true, imageUpdatedAt: true } },
              loans: {
                where: { status: { not: 'SELESAI' } },
                include: {
                  items: {
                    include: {
                      tool: true,
                      inventory: true,
                      toolUnit: true,
                      currentHolder: {
                        select: { id: true, nik: true, name: true, department: true, shift: true },
                      },
                    },
                  },
                },
                orderBy: { expectedReturnDate: 'asc' },
              },
            },
          });

      if (!employee) {
        if (parsedUserBarcode && !isOperator) {
          const owner = await prisma.employee.findUnique({
            where: { nik: parsedUserBarcode.nik },
            select: { name: true, nik: true, cardVersion: true, userBarcode: true },
          });
          if (owner) {
            const currentBarcode = resolveEmployeeBarcode(owner);
            return NextResponse.json(
              {
                error: `Barcode kartu lama (${upperLookup}) untuk ${owner.name} sudah diblokir. Gunakan barcode versi terbaru v${owner.cardVersion} (${currentBarcode}).`,
                blockedCard: true,
              },
              { status: 409 }
            );
          }
        }
        return NextResponse.json(
          { error: `Karyawan dengan Barcode / NIK "${lookupParam}" tidak ditemukan.` },
          { status: 404 }
        );
      }

      if (
        parsedUserBarcode &&
        employee.cardVersion &&
        parsedUserBarcode.version !== employee.cardVersion
      ) {
        const currentBarcode = resolveEmployeeBarcode(employee);
        return NextResponse.json(
          {
            error: `Barcode kartu lama (${upperLookup}) sudah diblokir. Gunakan kartu versi terbaru v${employee.cardVersion} (${currentBarcode}).`,
            blockedCard: true,
          },
          { status: 409 }
        );
      }

      return NextResponse.json({
        data: {
          ...employee,
          userBarcode: isOperator
            ? employee.userBarcode || null
            : resolveEmployeeBarcode(employee),
        },
      });
    }

    const where: Record<string, unknown> = {};
    if (search) {
      const normalizedSearchRfid = !isOperator ? normalizeRfidUid(search) : null;
      where.OR = isOperator
        ? [
            { employeeCode: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
            { department: { contains: search, mode: 'insensitive' } },
          ]
        : [
            { nik: { contains: search, mode: 'insensitive' } },
            { userBarcode: { contains: search, mode: 'insensitive' } },
            { employeeCode: { contains: search, mode: 'insensitive' } },
            { rfidUid: { contains: search, mode: 'insensitive' } },
            ...(normalizedSearchRfid ? [{ rfidUid: normalizedSearchRfid }] : []),
            { name: { contains: search, mode: 'insensitive' } },
            { department: { contains: search, mode: 'insensitive' } },
          ];
    }

    const employees = isOperator || compact
      ? await prisma.employee.findMany({
          where,
          select: {
            id: true,
            ...(isOperator ? {} : { nik: true, phone: true, email: true, rfidUid: true }),
            employeeCode: true,
            userBarcode: true,
            cardVersion: true,
            name: true,
            role: true,
            department: true,
            shift: true,
            status: true,
            imageUpdatedAt: true,
          },
          orderBy: isOperator ? { name: 'asc' } : { nik: 'asc' },
        })
      : await prisma.employee.findMany({
          where,
          omit: { imageData: true },
          include: {
            user: { select: { id: true, email: true, role: true, status: true, imageUpdatedAt: true } },
          },
          orderBy: { nik: 'asc' },
        });

    const normalizedEmployees = isOperator
      ? employees
      : employees.map((emp) => ({
          ...emp,
          userBarcode: resolveEmployeeBarcode(emp),
        }));

    return NextResponse.json({ data: normalizedEmployees });
  } catch (err) {
    console.error('[api/employees GET]', err);
    return NextResponse.json({ error: 'Gagal memuat data karyawan.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const {
      action,
      id,
      nik,
      employeeCode,
      rfidUid,
      name,
      role,
      department,
      shift,
      phone,
      email,
      operatorPassword,
      imageData,
    } = body;

    // 1. Aktivasi / Reset Akun Login Operator untuk Karyawan yang sudah ada (atomik dalam $transaction)
    if (action === 'sync_operator_account' && id) {
      if (
        operatorPassword !== undefined &&
        operatorPassword !== null &&
        String(operatorPassword).length > 0 &&
        String(operatorPassword).trim().length < 6
      ) {
        return NextResponse.json(
          { error: 'Kata sandi sementara Operator minimal 6 karakter.' },
          { status: 400 }
        );
      }

      const rawPassword =
        typeof operatorPassword === 'string' && operatorPassword.trim().length >= 6
          ? operatorPassword.trim()
          : DEFAULT_OPERATOR_PASSWORD;
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(rawPassword, salt);

      const syncOutcome = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${String(id)}))`;

        const emp = await tx.employee.findUnique({
          where: { id },
          include: { user: true },
        });
        if (!emp) {
          return { status: 404 as const, error: 'Karyawan tidak ditemukan.' };
        }

        const willActivateOperator =
          emp.status !== 'NONAKTIF' && (!emp.user || emp.user.status !== 'AKTIF');
        if (willActivateOperator) {
          const operatorLimit = getAccountLimits().OPERATOR;
          const activeOperators = await tx.user.count({ where: { role: 'OPERATOR', status: 'AKTIF' } });
          if (isQuotaFull(operatorLimit, activeOperators)) {
            return {
              status: 400 as const,
              error: `Kuota akun Operator aktif sudah penuh (${activeOperators}/${operatorLimit}).`,
            };
          }
        }

        if (emp.user) {
          if (emp.user.role !== 'OPERATOR') {
            return {
              status: 400 as const,
              error: 'Karyawan terhubung dengan akun Toolman/Admin. Kelola melalui Manajemen Akun.',
            };
          }
          const collision = await tx.user.findFirst({
            where: {
              email: emp.nik,
              id: { not: emp.user.id },
            },
          });
          if (collision) {
            return {
              status: 409 as const,
              error: `ID Login "${emp.nik}" sudah dipakai oleh akun lain.`,
            };
          }
          await tx.user.update({
            where: { id: emp.user.id },
            data: {
              email: emp.nik,
              passwordHash,
              status: emp.status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
              mustChangePassword: true,
              name: emp.name,
              department: emp.department,
            },
          });
        } else {
          const collision = await tx.user.findUnique({ where: { email: emp.nik } });
          if (collision) {
            return {
              status: 409 as const,
              error: `ID Login "${emp.nik}" sudah dipakai oleh akun lain.`,
            };
          }
          await tx.user.create({
            data: {
              email: emp.nik,
              name: emp.name,
              passwordHash,
              role: 'OPERATOR',
              department: emp.department,
              status: emp.status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
              mustChangePassword: true,
              employeeId: emp.id,
            },
          });
        }

        await tx.auditLog.create({
          data: {
            action: 'AKTIVASI_AKUN_OPERATOR',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Aktivasi / reset akun login Operator untuk ${emp.nik} (${emp.name}).`,
          },
        });

        return { status: 200 as const, emp };
      });

      if (syncOutcome.status !== 200) {
        return NextResponse.json({ error: syncOutcome.error }, { status: syncOutcome.status });
      }

      return NextResponse.json({
        success: true,
        temporaryPassword: rawPassword,
        message: `Akun Operator aktif (ID Login: ${syncOutcome.emp.nik} | Sandi Sementara: ${rawPassword})`,
      });
    }

    // 2. Handle Kartu Hilang / Rusak (atomik dalam $transaction)
    if (action === 'replace_card' && id) {
      const cardOutcome = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${String(id)}))`;
        const emp = await tx.employee.findUnique({ where: { id } });
        if (!emp) {
          return { status: 404 as const, error: 'Karyawan tidak ditemukan.' };
        }
        const nextVersion = (emp.cardVersion || 1) + 1;
        const nextBarcode = buildUserBarcode(emp.nik, nextVersion);
        const updated = await tx.employee.update({
          where: { id },
          data: {
            cardVersion: nextVersion,
            userBarcode: nextBarcode,
          },
        });
        await tx.auditLog.create({
          data: {
            action: 'PENGGANTIAN_KARTU',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Penerbitan kartu barcode baru versi ${updated.cardVersion} (${nextBarcode}) untuk ${emp.nik} (${emp.name}) karena kartu lama hilang/rusak.`,
          },
        });
        return { status: 200 as const, updated };
      });

      if (cardOutcome.status !== 200) {
        return NextResponse.json({ error: cardOutcome.error }, { status: cardOutcome.status });
      }

      return NextResponse.json({
        success: true,
        data: cardOutcome.updated,
        message: `Kartu baru diterbitkan: Versi ${cardOutcome.updated.cardVersion}`,
      });
    }

    if (
      typeof nik !== 'string' ||
      typeof name !== 'string' ||
      typeof department !== 'string' ||
      !nik.trim() ||
      !name.trim() ||
      !department.trim()
    ) {
      return NextResponse.json(
        { error: 'NIK Karyawan (7 digit), Nama, dan Departemen wajib diisi.' },
        { status: 400 }
      );
    }

    const cleanNik = nik.replace(/\D/g, '').trim();
    if (!/^\d{7}$/.test(cleanNik)) {
      return NextResponse.json(
        { error: 'NIK wajib berupa tepat 7 digit angka karyawan.' },
        { status: 400 }
      );
    }

    const existing = await prisma.employee.findUnique({ where: { nik: cleanNik } });
    if (existing) {
      return NextResponse.json(
        { error: `NIK "${cleanNik}" sudah terdaftar. Gunakan NIK yang berbeda.` },
        { status: 409 }
      );
    }

    const cleanEmployeeCode =
      typeof employeeCode === 'string' && employeeCode.trim()
        ? employeeCode.trim().toUpperCase()
        : null;
    if (cleanEmployeeCode) {
      const reservedEmpCodeErr = getReservedUserBarcodeError(cleanEmployeeCode, 'Kode Karyawan');
      if (reservedEmpCodeErr) {
        return NextResponse.json({ error: reservedEmpCodeErr }, { status: 400 });
      }
      const codeCollision = await prisma.employee.findUnique({
        where: { employeeCode: cleanEmployeeCode },
      });
      if (codeCollision) {
        return NextResponse.json(
          { error: `Kode Karyawan "${cleanEmployeeCode}" sudah digunakan.` },
          { status: 409 }
        );
      }
    }

    const generatedUserBarcode = buildUserBarcode(cleanNik, 1);

    let normalizedRfidUid: string | null = null;
    if (typeof rfidUid === 'string' && rfidUid.trim()) {
      normalizedRfidUid = normalizeRfidUid(rfidUid);
      if (!normalizedRfidUid) {
        return NextResponse.json(
          { error: 'Format UID kartu RFID tidak valid. Contoh: A3 4F 2B 11.' },
          { status: 400 }
        );
      }
      const rfidCollision = await prisma.employee.findUnique({
        where: { rfidUid: normalizedRfidUid },
        select: { nik: true, name: true },
      });
      if (rfidCollision) {
        return NextResponse.json(
          {
            error: `Kartu RFID "${normalizedRfidUid}" sudah terdaftar pada ${rfidCollision.name} (${rfidCollision.nik}).`,
          },
          { status: 409 }
        );
      }
    }

    const userCollision = await prisma.user.findUnique({ where: { email: cleanNik } });
    if (userCollision) {
      return NextResponse.json(
        { error: `NIK "${cleanNik}" sudah digunakan oleh akun login pengguna lain.` },
        { status: 409 }
      );
    }

    if (
      operatorPassword !== undefined &&
      operatorPassword !== null &&
      String(operatorPassword).length > 0 &&
      String(operatorPassword).trim().length < 6
    ) {
      return NextResponse.json(
        { error: 'Kata sandi awal Operator minimal 6 karakter.' },
        { status: 400 }
      );
    }

    const rawPassword =
      typeof operatorPassword === 'string' && operatorPassword.trim().length >= 6
        ? operatorPassword.trim()
        : DEFAULT_OPERATOR_PASSWORD;
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(rawPassword, salt);

    const operatorLimit = getAccountLimits().OPERATOR;
    if (operatorLimit > 0) {
      const activeOperators = await prisma.user.count({ where: { role: 'OPERATOR', status: 'AKTIF' } });
      if (isQuotaFull(operatorLimit, activeOperators)) {
        return NextResponse.json(
          { error: `Kuota akun Operator aktif sudah penuh (${activeOperators}/${operatorLimit}).` },
          { status: 400 }
        );
      }
    }

    const imageInput = parseItemImageInput(imageData);
    if (imageInput.kind === 'invalid') {
      return NextResponse.json({ error: imageInput.error }, { status: 400 });
    }
    const initialImageData = imageInput.kind === 'set' ? imageInput.dataUrl : null;
    const initialImageAt = imageInput.kind === 'set' ? new Date() : null;

    const newEmp = await prisma.$transaction(async (tx) => {
      const emp = await tx.employee.create({
        omit: { imageData: true },
        data: {
          nik: cleanNik,
          employeeCode: cleanEmployeeCode,
          userBarcode: generatedUserBarcode,
          rfidUid: normalizedRfidUid,
          name: name.trim(),
          role: typeof role === 'string' && role.trim() ? role.trim() : 'Operator CNC',
          department: department.trim(),
          shift: typeof shift === 'string' && shift.trim() ? shift.trim() : 'Shift 1 (Pagi)',
          phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
          email: typeof email === 'string' && email.trim() ? email.trim() : null,
          status: 'AKTIF',
          cardVersion: 1,
          imageData: initialImageData,
          imageUpdatedAt: initialImageAt,
        },
      });

      await tx.user.create({
        data: {
          email: cleanNik,
          name: emp.name,
          passwordHash,
          role: 'OPERATOR',
          department: emp.department,
          status: 'AKTIF',
          mustChangePassword: true,
          employeeId: emp.id,
          imageData: initialImageData,
          imageUpdatedAt: initialImageAt,
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'TAMBAH_KARYAWAN',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Pendaftaran anggota baru, barcode ${generatedUserBarcode}, & akun login Operator: ${emp.nik} - ${emp.name} (${emp.department})`,
        },
      });

      return emp;
    });

    return NextResponse.json({
      success: true,
      data: newEmp,
      temporaryPassword: rawPassword,
      defaultLoginInfo: { id: cleanNik, password: rawPassword },
    });
  } catch (err) {
    console.error('[api/employees POST]', err);
    return NextResponse.json({ error: 'Gagal menambahkan data karyawan.' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const { id, employeeCode, rfidUid, name, role, department, shift, phone, email, status, imageData } = body;

    const imageInput = parseItemImageInput(imageData);
    if (imageInput.kind === 'invalid') {
      return NextResponse.json({ error: imageInput.error }, { status: 400 });
    }

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: 'ID karyawan wajib disertakan.' }, { status: 400 });
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: 'Nama karyawan tidak boleh kosong.' }, { status: 400 });
    }
    if (department !== undefined && (typeof department !== 'string' || !department.trim())) {
      return NextResponse.json({ error: 'Departemen karyawan tidak boleh kosong.' }, { status: 400 });
    }
    if (status !== undefined && status !== 'AKTIF' && status !== 'NONAKTIF') {
      return NextResponse.json({ error: 'Status karyawan tidak valid.' }, { status: 400 });
    }

    const cleanId = id.trim();
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cleanId}))`;

      const currentEmp = await tx.employee.findUnique({ where: { id: cleanId } });
      if (!currentEmp) {
        return { status: 404 as const, error: 'Karyawan tidak ditemukan.' };
      }

      if (status === 'NONAKTIF') {
        const [activeLoans, activeHeldItems, activeRequests] = await Promise.all([
          tx.loanTransaction.count({
            where: {
              employeeId: cleanId,
              status: { not: 'SELESAI' },
            },
          }),
          tx.loanItem.count({
            where: {
              currentHolderId: cleanId,
              status: 'DIPINJAM',
            },
          }),
          tx.loanRequest.count({
            where: {
              employeeId: cleanId,
              status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] },
            },
          }),
        ]);

        if (activeLoans > 0 || activeHeldItems > 0 || activeRequests > 0) {
          return {
            status: 400 as const,
            error: `Tidak dapat menonaktifkan karyawan! Masih terdapat ${Math.max(
              activeLoans,
              activeHeldItems,
              activeRequests
            )} pinjaman aktif, unit oper shift, atau request berjalan yang belum selesai.`,
          };
        }
      }

      const nextEmployeeCode =
        employeeCode !== undefined
          ? typeof employeeCode === 'string' && employeeCode.trim()
            ? employeeCode.trim().toUpperCase()
            : null
          : undefined;

      if (nextEmployeeCode) {
        const reservedEmpCodeErr = getReservedUserBarcodeError(nextEmployeeCode, 'Kode Karyawan');
        if (reservedEmpCodeErr) {
          return { status: 400 as const, error: reservedEmpCodeErr };
        }
        const codeCollision = await tx.employee.findFirst({
          where: {
            employeeCode: nextEmployeeCode,
            id: { not: cleanId },
          },
        });
        if (codeCollision) {
          return {
            status: 409 as const,
            error: `Kode Karyawan "${nextEmployeeCode}" sudah digunakan oleh karyawan lain.`,
          };
        }
      }

      let nextRfidUid: string | null | undefined = undefined;
      if (rfidUid !== undefined) {
        if (rfidUid === null || (typeof rfidUid === 'string' && !rfidUid.trim())) {
          nextRfidUid = null;
        } else {
          const parsedRfid = normalizeRfidUid(rfidUid);
          if (!parsedRfid) {
            return {
              status: 400 as const,
              error: 'Format UID kartu RFID tidak valid. Contoh: A3 4F 2B 11.',
            };
          }
          const rfidCollision = await tx.employee.findFirst({
            where: {
              rfidUid: parsedRfid,
              id: { not: cleanId },
            },
            select: { nik: true, name: true },
          });
          if (rfidCollision) {
            return {
              status: 409 as const,
              error: `Kartu RFID "${parsedRfid}" sudah terdaftar pada ${rfidCollision.name} (${rfidCollision.nik}).`,
            };
          }
          nextRfidUid = parsedRfid;
        }
      }

      const imagePatch =
        imageInput.kind === 'set'
          ? { imageData: imageInput.dataUrl, imageUpdatedAt: new Date() }
          : imageInput.kind === 'remove'
          ? { imageData: null, imageUpdatedAt: null }
          : {};

      const updated = await tx.employee.update({
        where: { id: cleanId },
        omit: { imageData: true },
        data: {
          ...(nextEmployeeCode !== undefined ? { employeeCode: nextEmployeeCode } : {}),
          ...(nextRfidUid !== undefined ? { rfidUid: nextRfidUid } : {}),
          ...(typeof name === 'string' ? { name: name.trim() } : {}),
          ...(typeof role === 'string' && role.trim() ? { role: role.trim() } : {}),
          ...(typeof department === 'string' ? { department: department.trim() } : {}),
          ...(typeof shift === 'string' && shift.trim() ? { shift: shift.trim() } : {}),
          ...(phone !== undefined ? { phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null } : {}),
          ...(email !== undefined ? { email: typeof email === 'string' && email.trim() ? email.trim() : null } : {}),
          ...(status ? { status } : {}),
          ...imagePatch,
        },
        include: { user: { select: { id: true, email: true, role: true, status: true, imageUpdatedAt: true } } },
      });

      if (updated.user && updated.user.role === 'OPERATOR') {
        await tx.user.update({
          where: { id: updated.user.id },
          data: {
            name: updated.name,
            department: updated.department,
            ...(status ? { status: status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF' } : {}),
            ...imagePatch,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_KARYAWAN',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Pembaruan data karyawan: ${updated.nik} - ${updated.name} (Status: ${updated.status})`,
        },
      });

      return { status: 200 as const, updated };
    });

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json({ success: true, data: outcome.updated });
  } catch (err) {
    console.error('[api/employees PUT]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data karyawan.' }, { status: 500 });
  }
}
