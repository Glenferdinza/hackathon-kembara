import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { normalizeRfidUid } from '@/lib/rfid';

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
 * GET /api/rfid?uid=A3 4F 2B 11  -> detail unit yang terpasang tag tersebut + pinjaman aktif
 * GET /api/rfid                  -> daftar seluruh unit yang sudah memiliki tag RFID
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

      const unit = await prisma.toolUnit.findUnique({
        where: { rfidUid: uid },
        include: {
          tool: { select: { id: true, code: true, name: true, status: true, location: true, lifeAlertPercent: true } },
          loanItems: {
            where: { status: 'DIPINJAM' },
            include: {
              currentHolder: { select: holderSelect },
              loanTransaction: {
                select: {
                  id: true,
                  transactionNumber: true,
                  expectedReturnDate: true,
                  employee: { select: holderSelect },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });

      if (!unit) {
        return NextResponse.json(
          { error: `Tag RFID ${uid} belum dipasangkan ke unit tool mana pun.`, uid },
          { status: 404 }
        );
      }

      return NextResponse.json({ data: unit });
    }

    const units = await prisma.toolUnit.findMany({
      where: { rfidUid: { not: null } },
      select: {
        id: true,
        unitCode: true,
        rfidUid: true,
        status: true,
        remainingLifeMinutes: true,
        maxLifeMinutes: true,
        updatedAt: true,
        tool: { select: { code: true, name: true } },
      },
      orderBy: { unitCode: 'asc' },
      take: 500,
    });

    return NextResponse.json({ data: units });
  } catch (err) {
    console.error('[api/rfid GET]', err);
    return NextResponse.json({ error: 'Gagal memuat data tag RFID.' }, { status: 500 });
  }
}

/**
 * POST /api/rfid
 * { action: 'REGISTER', uid, unitCode }  -> pasangkan tag ke unit (tag lama pada unit lain dilepas otomatis)
 * { action: 'UNREGISTER', unitId }       -> lepas tag dari unit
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
      const unitCode = typeof body?.unitCode === 'string' ? body.unitCode.trim().toUpperCase() : '';
      if (!uid) {
        return NextResponse.json(
          { error: 'Format UID RFID tidak valid. Contoh: A3 4F 2B 11.' },
          { status: 400 }
        );
      }
      if (!unitCode) {
        return NextResponse.json({ error: 'Kode unit tool wajib diisi.' }, { status: 400 });
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rfid:' + uid}))`;

        const target = await tx.toolUnit.findFirst({
          where: { OR: [{ unitCode }, { supplierCode: unitCode }] },
          select: {
            id: true,
            unitCode: true,
            rfidUid: true,
            tool: { select: { isConsumable: true } },
          },
        });
        if (!target) {
          return { status: 404 as const, error: `Unit tool "${unitCode}" tidak ditemukan.` };
        }
        if (target.tool.isConsumable) {
          return {
            status: 400 as const,
            error: `Unit "${target.unitCode}" tergolong barang habis pakai dan tidak memakai tag RFID.`,
          };
        }
        if (target.rfidUid === uid) {
          return { status: 200 as const, unitCode: target.unitCode, previousUnitCode: null, unchanged: true };
        }

        const previous = await tx.toolUnit.findUnique({
          where: { rfidUid: uid },
          select: { id: true, unitCode: true },
        });
        if (previous) {
          await tx.toolUnit.update({ where: { id: previous.id }, data: { rfidUid: null } });
        }

        await tx.toolUnit.update({ where: { id: target.id }, data: { rfidUid: uid } });

        await tx.auditLog.create({
          data: {
            action: 'RFID_REGISTER',
            adminId: session.id,
            adminName: session.name,
            details:
              `Tag RFID ${uid} dipasangkan ke unit ${target.unitCode}` +
              (target.rfidUid ? ` (menggantikan tag ${target.rfidUid})` : '') +
              (previous ? `; dilepas dari unit ${previous.unitCode}` : ''),
          },
        });

        return {
          status: 200 as const,
          unitCode: target.unitCode,
          previousUnitCode: previous?.unitCode ?? null,
          unchanged: false,
        };
      });

      if (result.status !== 200) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, data: { uid, ...result } });
    }

    if (action === 'UNREGISTER') {
      const unitId = typeof body?.unitId === 'string' ? body.unitId : '';
      if (!unitId) {
        return NextResponse.json({ error: 'ID unit wajib diisi.' }, { status: 400 });
      }

      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.toolUnit.findUnique({
          where: { id: unitId },
          select: { id: true, unitCode: true, rfidUid: true },
        });
        if (!unit) return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
        if (!unit.rfidUid) return { status: 400 as const, error: 'Unit ini belum memiliki tag RFID.' };

        await tx.toolUnit.update({ where: { id: unit.id }, data: { rfidUid: null } });
        await tx.auditLog.create({
          data: {
            action: 'RFID_UNREGISTER',
            adminId: session.id,
            adminName: session.name,
            details: `Tag RFID ${unit.rfidUid} dilepas dari unit ${unit.unitCode}`,
          },
        });
        return { status: 200 as const, unitCode: unit.unitCode };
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
        { error: 'Tag RFID sedang dipasangkan oleh permintaan lain. Silakan coba lagi.' },
        { status: 409 }
      );
    }
    console.error('[api/rfid POST]', err);
    return NextResponse.json({ error: 'Gagal menyimpan data tag RFID.' }, { status: 500 });
  }
}
