import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { recordStockMovementTx } from '@/lib/stock-ledger';
import { backfillToolUnitsIfEmptyTx, generateToolUnitsTx } from '@/lib/tool-units';
import { getReservedUserBarcodeError } from '@/lib/user-barcode';
import { normalizeRfidUid } from '@/lib/rfid';

const INT4_MAX = 2_147_483_647;

function parseStrictInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;
    const isOperator = auth.session.role === 'OPERATOR';

    const { searchParams } = new URL(request.url);
    const toolId = searchParams.get('toolId');
    const code = searchParams.get('code');
    const status = searchParams.get('status');

    if (code) {
      const cleanCode = code.trim().toUpperCase();
      const normalizedUid = normalizeRfidUid(code);
      const unit = await prisma.toolUnit.findFirst({
        where: {
          OR: [
            { unitCode: cleanCode },
            { supplierCode: cleanCode },
            ...(normalizedUid ? [{ rfidUid: normalizedUid }] : []),
          ],
        },
        include: {
          tool: { include: { category: true } },
          ...(isOperator
            ? {}
            : {
                usageLogs: {
                  include: {
                    employee: {
                      select: {
                        id: true,
                        nik: true,
                        employeeCode: true,
                        name: true,
                        shift: true,
                        department: true,
                      },
                    },
                  },
                  orderBy: { createdAt: 'desc' },
                  take: 15,
                },
                loanItems: {
                  where: { status: 'DIPINJAM' },
                  include: {
                    currentHolder: {
                      select: {
                        id: true,
                        nik: true,
                        employeeCode: true,
                        name: true,
                        shift: true,
                        department: true,
                      },
                    },
                    loanTransaction: {
                      select: {
                        id: true,
                        transactionNumber: true,
                        expectedReturnDate: true,
                        employee: {
                          select: {
                            id: true,
                            nik: true,
                            employeeCode: true,
                            name: true,
                            department: true,
                            shift: true,
                          },
                        },
                      },
                    },
                  },
                  take: 1,
                },
              }),
        },
      });

      if (!unit) {
        return NextResponse.json(
          { error: `Tag RFID atau kode unit "${cleanCode}" tidak ditemukan di database.` },
          { status: 404 }
        );
      }

      return NextResponse.json({ data: unit });
    }

    if (toolId) {
      const tool = await prisma.tool.findUnique({ where: { id: toolId } });
      if (!tool) {
        return NextResponse.json({ error: 'Master Tool tidak ditemukan.' }, { status: 404 });
      }

      const units = await prisma.toolUnit.findMany({
        where: {
          toolId,
          ...(status ? { status } : {}),
        },
        ...(isOperator
          ? {}
          : {
              include: {
                loanItems: {
                  where: { status: 'DIPINJAM' },
                  include: {
                    currentHolder: {
                      select: { id: true, nik: true, employeeCode: true, name: true, shift: true },
                    },
                    loanTransaction: {
                      select: {
                        transactionNumber: true,
                        employee: { select: { nik: true, employeeCode: true, name: true } },
                      },
                    },
                  },
                  take: 1,
                },
              },
            }),
        orderBy: { unitCode: 'asc' },
      });

      return NextResponse.json({ data: units, tool });
    }

    const units = await prisma.toolUnit.findMany({
      where: status ? { status } : {},
      include: {
        tool: { select: { id: true, code: true, name: true, price: true, lifeAlertPercent: true } },
      },
      orderBy: { unitCode: 'asc' },
      take: 100,
    });

    return NextResponse.json({ data: units });
  } catch (err) {
    console.error('[api/tool-units GET]', err);
    return NextResponse.json({ error: 'Gagal memuat data unit tool.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const { toolId, quantity, maxLifeMinutes, supplierCodes, variantSuffix, notes } = body;

    const qty = parseStrictInt(quantity);
    if (typeof toolId !== 'string' || !toolId.trim() || qty === null || qty <= 0 || qty > 200) {
      return NextResponse.json(
        { error: 'Tool dan jumlah unit tambahan (1 sampai 200) wajib valid.' },
        { status: 400 }
      );
    }

    if (Array.isArray(supplierCodes)) {
      for (const sc of supplierCodes) {
        const reservedErr = getReservedUserBarcodeError(
          typeof sc === 'string' ? sc : null,
          'Kode supplier'
        );
        if (reservedErr) {
          return NextResponse.json({ error: reservedErr }, { status: 400 });
        }
      }
    }

    let customLife: number | null = null;
    if (maxLifeMinutes !== undefined && maxLifeMinutes !== null && maxLifeMinutes !== '') {
      const parsedLife = parseStrictInt(maxLifeMinutes);
      if (parsedLife === null || parsedLife < 10 || parsedLife > INT4_MAX) {
        return NextResponse.json(
          { error: 'Batas umur pakai maksimal wajib bilangan bulat minimal 10 menit.' },
          { status: 400 }
        );
      }
      customLife = parsedLife;
    }

    const cleanToolId = toolId.trim();

    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cleanToolId}))`;

      const tool = await tx.tool.findUnique({ where: { id: cleanToolId } });
      if (!tool) {
        return { status: 404 as const, error: 'Master Tool tidak ditemukan.' };
      }
      if (tool.status !== 'AKTIF') {
        return {
          status: 400 as const,
          error: 'Tidak dapat menambah unit pada Master Tool yang berstatus NONAKTIF.',
        };
      }

      const unitLife = customLife !== null ? customLife : tool.maxLifeMinutes;
      await backfillToolUnitsIfEmptyTx(tx, tool);

      const units = await generateToolUnitsTx(tx, {
        toolId: tool.id,
        toolCode: tool.code,
        maxLifeMinutes: unitLife,
        count: qty,
        status: 'TERSEDIA',
        supplierCodes: Array.isArray(supplierCodes) ? supplierCodes : [],
        variantSuffix: typeof variantSuffix === 'string' ? variantSuffix : undefined,
        notes: typeof notes === 'string' ? notes : undefined,
      });

      await tx.tool.update({
        where: { id: tool.id },
        data: {
          totalStock: { increment: qty },
          availableStock: { increment: qty },
        },
      });

      await recordStockMovementTx(tx, {
        itemType: 'TOOL',
        itemId: tool.id,
        itemCode: tool.code,
        itemName: tool.name,
        source: 'TAMBAH_UNIT',
        stockBefore: tool.totalStock,
        stockAfter: tool.totalStock + qty,
        notes: `${typeof notes === 'string' && notes.trim() ? `${notes.trim()} · ` : ''}Unit: ${units
          .map((u) => u.unitCode)
          .join(', ')}`,
        actor: { id: session.id, name: session.name || 'Admin', role: session.role },
      });

      await tx.auditLog.create({
        data: {
          action: 'TAMBAH_UNIT_TOOL',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menambahkan ${qty} unit barcode baru untuk ${tool.code} (${tool.name})${
            typeof notes === 'string' && notes.trim() ? ` [${notes.trim()}]` : ''
          }: ${units.map((u) => u.unitCode).join(', ')}`,
        },
      });

      return { status: 200 as const, units };
    });

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json({ success: true, data: outcome.units });
  } catch (err) {
    console.error('[api/tool-units POST]', err);
    return NextResponse.json({ error: 'Gagal menambahkan unit tool.' }, { status: 500 });
  }
}
