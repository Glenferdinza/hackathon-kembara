import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { normalizeRfidUid } from '@/lib/rfid';
import { parseUserBarcodeNik } from '@/lib/user-barcode';

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

const holderSelect = {
  id: true,
  nik: true,
  employeeCode: true,
  name: true,
  department: true,
  shift: true,
} as const;

/**
 * GET /api/rfid?uid=A3 4F 2B 11  -> detail operator/karyawan pemilik kartu RFID + pinjaman & request aktif
 * GET /api/rfid                  -> daftar seluruh operator/karyawan yang sudah memiliki kartu RFID
 */
export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const rawUid = searchParams.get('uid');

    if (rawUid !== null) {
      const uid = normalizeRfidUid(rawUid);
      if (!uid) {
        return NextResponse.json(
          { error: 'Format UID RFID tidak valid. Contoh: A3 4F 2B 11.' },
          { status: 400 }
        );
      }

      const employee = await prisma.employee.findUnique({
        where: { rfidUid: uid },
        select: {
          id: true,
          nik: true,
          employeeCode: true,
          userBarcode: true,
          rfidUid: true,
          name: true,
          role: true,
          department: true,
          shift: true,
          phone: true,
          status: true,
          imageUpdatedAt: true,
          loans: {
            where: { status: { not: 'SELESAI' } },
            include: {
              items: {
                include: {
                  tool: { select: { id: true, code: true, name: true, location: true, unit: true, isConsumable: true } },
                  inventory: { select: { id: true, code: true, name: true, location: true, unit: true } },
                  toolUnit: {
                    select: {
                      id: true,
                      unitCode: true,
                      status: true,
                      remainingLifeMinutes: true,
                      maxLifeMinutes: true,
                    },
                  },
                  currentHolder: { select: holderSelect },
                },
              },
            },
            orderBy: { expectedReturnDate: 'asc' },
          },
          heldItems: {
            where: {
              status: 'DIPINJAM',
            },
            include: {
              tool: { select: { id: true, code: true, name: true, location: true, unit: true, isConsumable: true } },
              inventory: { select: { id: true, code: true, name: true, location: true, unit: true } },
              toolUnit: {
                select: {
                  id: true,
                  unitCode: true,
                  status: true,
                  remainingLifeMinutes: true,
                  maxLifeMinutes: true,
                },
              },
              currentHolder: { select: holderSelect },
              loanTransaction: {
                select: {
                  id: true,
                  transactionNumber: true,
                  loanDate: true,
                  expectedReturnDate: true,
                  status: true,
                  employeeId: true,
                  employee: { select: holderSelect },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
          loanRequests: {
            where: { status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } },
            include: {
              items: {
                include: {
                  tool: { select: { id: true, code: true, name: true, unit: true, isConsumable: true } },
                  inventory: { select: { id: true, code: true, name: true, unit: true } },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
        },
      });

      if (!employee) {
        return NextResponse.json(
          { error: `Kartu RFID ${uid} belum didaftarkan ke NIK operator mana pun.`, uid },
          { status: 404 }
        );
      }

      return NextResponse.json({ data: employee });
    }

    const employees = await prisma.employee.findMany({
      where: { rfidUid: { not: null } },
      select: {
        id: true,
        nik: true,
        employeeCode: true,
        name: true,
        department: true,
        shift: true,
        status: true,
        rfidUid: true,
        updatedAt: true,
        _count: {
          select: {
            loans: { where: { status: { not: 'SELESAI' } } },
          },
        },
      },
      orderBy: { nik: 'asc' },
      take: 500,
    });

    return NextResponse.json({ data: employees });
  } catch (err) {
    console.error('[api/rfid GET]', err);
    return NextResponse.json({ error: 'Gagal memuat data kartu RFID operator.' }, { status: 500 });
  }
}

/**
 * POST /api/rfid
 * { action: 'REGISTER', uid, nik }        -> pasangkan kartu RFID ke NIK operator (kartu lama pada operator lain dilepas otomatis)
 * { action: 'UNREGISTER', employeeId }   -> lepas kartu RFID dari operator (mendukung employeeId atau nik)
 */
export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const action = body?.action;

    if (action === 'REGISTER') {
      const uid = normalizeRfidUid(body?.uid);
      const rawIdentifier =
        typeof body?.nik === 'string' && body.nik.trim()
          ? body.nik.trim()
          : typeof body?.employeeId === 'string' && body.employeeId.trim()
            ? body.employeeId.trim()
            : '';

      if (!uid) {
        return NextResponse.json(
          { error: 'Format UID RFID tidak valid. Contoh: A3 4F 2B 11.' },
          { status: 400 }
        );
      }
      if (!rawIdentifier) {
        return NextResponse.json({ error: 'NIK atau karyawan operator wajib dipilih.' }, { status: 400 });
      }

      const upperIdent = rawIdentifier.toUpperCase();
      const parsedBarcode = parseUserBarcodeNik(upperIdent);
      const digitsOnlyNik = rawIdentifier.replace(/\D/g, '');

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rfid:' + uid}))`;

        const target = await tx.employee.findFirst({
          where: {
            OR: [
              { id: rawIdentifier },
              { nik: rawIdentifier },
              ...(digitsOnlyNik ? [{ nik: digitsOnlyNik }] : []),
              { employeeCode: upperIdent },
              { userBarcode: upperIdent },
              ...(parsedBarcode ? [{ nik: parsedBarcode.nik }] : []),
            ],
          },
          select: {
            id: true,
            nik: true,
            name: true,
            department: true,
            status: true,
            rfidUid: true,
          },
        });

        if (!target) {
          return { status: 404 as const, error: `Operator dengan NIK / kode "${rawIdentifier}" tidak ditemukan.` };
        }
        if (target.status === 'NONAKTIF') {
          return {
            status: 400 as const,
            error: `Operator ${target.name} (${target.nik}) berstatus NONAKTIF.`,
          };
        }
        if (target.rfidUid === uid) {
          return {
            status: 200 as const,
            employeeId: target.id,
            nik: target.nik,
            name: target.name,
            department: target.department,
            previousNik: null,
            previousName: null,
            unchanged: true,
          };
        }

        const previous = await tx.employee.findUnique({
          where: { rfidUid: uid },
          select: { id: true, nik: true, name: true },
        });
        if (previous) {
          await tx.employee.update({ where: { id: previous.id }, data: { rfidUid: null } });
        }

        await tx.employee.update({ where: { id: target.id }, data: { rfidUid: uid } });

        await tx.auditLog.create({
          data: {
            action: 'RFID_REGISTER',
            adminId: session.id,
            adminName: session.name,
            details:
              `Kartu RFID ${uid} dipasangkan ke operator NIK ${target.nik} (${target.name})` +
              (target.rfidUid ? ` (menggantikan kartu ${target.rfidUid})` : '') +
              (previous ? `; dilepas dari ${previous.nik} (${previous.name})` : ''),
          },
        });

        return {
          status: 200 as const,
          employeeId: target.id,
          nik: target.nik,
          name: target.name,
          department: target.department,
          previousNik: previous?.nik ?? null,
          previousName: previous?.name ?? null,
          unchanged: false,
        };
      });

      if (result.status !== 200) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, data: { uid, ...result } });
    }

    if (action === 'UNREGISTER') {
      const employeeId = typeof body?.employeeId === 'string' ? body.employeeId.trim() : '';
      const nik = typeof body?.nik === 'string' ? body.nik.trim() : '';
      if (!employeeId && !nik) {
        return NextResponse.json({ error: 'ID karyawan atau NIK operator wajib diisi.' }, { status: 400 });
      }

      const result = await prisma.$transaction(async (tx) => {
        const emp = await tx.employee.findFirst({
          where: employeeId ? { id: employeeId } : { nik },
          select: { id: true, nik: true, name: true, rfidUid: true },
        });
        if (!emp) return { status: 404 as const, error: 'Data operator tidak ditemukan.' };
        if (!emp.rfidUid) return { status: 400 as const, error: 'Operator ini belum memiliki kartu RFID.' };

        await tx.employee.update({ where: { id: emp.id }, data: { rfidUid: null } });
        await tx.auditLog.create({
          data: {
            action: 'RFID_UNREGISTER',
            adminId: session.id,
            adminName: session.name,
            details: `Kartu RFID ${emp.rfidUid} dilepas dari operator NIK ${emp.nik} (${emp.name})`,
          },
        });
        return { status: 200 as const, nik: emp.nik, name: emp.name };
      });

      if (result.status !== 200) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, data: result });
    }

    return NextResponse.json({ error: 'Aksi RFID tidak dikenali.' }, { status: 400 });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return NextResponse.json(
        { error: 'Kartu RFID sedang dipasangkan oleh permintaan lain. Silakan coba lagi.' },
        { status: 409 }
      );
    }
    console.error('[api/rfid POST]', err);
    return NextResponse.json({ error: 'Gagal menyimpan data kartu RFID operator.' }, { status: 500 });
  }
}
