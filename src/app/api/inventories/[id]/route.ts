import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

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

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;
    const isOperator = auth.session.role === 'OPERATOR';

    const { id } = await context.params;
    const inventory = await prisma.inventory.findUnique({
      where: { id },
      include: {
        category: true,
        ...(isOperator
          ? {}
          : {
              loanItems: {
                include: {
                  loanTransaction: {
                    include: {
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
                orderBy: { createdAt: 'desc' },
                take: 10,
              },
            }),
      },
    });

    if (!inventory) {
      return NextResponse.json({ error: 'Inventaris tidak ditemukan.' }, { status: 404 });
    }

    return NextResponse.json({ data: inventory });
  } catch (err) {
    console.error('[api/inventories/[id] GET]', err);
    return NextResponse.json({ error: 'Gagal memuat detail inventaris.' }, { status: 500 });
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const body = await request.json();

    const {
      name,
      categoryId,
      brand,
      model,
      serialNumber,
      trackingType,
      unit,
      location,
      condition,
      status,
      totalStock,
    } = body;

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: 'Nama inventaris wajib diisi.' }, { status: 400 });
    }
    if (location !== undefined && (typeof location !== 'string' || !location.trim())) {
      return NextResponse.json({ error: 'Lokasi inventaris wajib diisi.' }, { status: 400 });
    }

    let parsedStockCheck: number | null = null;
    if (totalStock !== undefined && trackingType !== 'INDIVIDUAL') {
      parsedStockCheck = parseStrictInt(totalStock);
      if (parsedStockCheck === null || parsedStockCheck < 0 || parsedStockCheck > INT4_MAX) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif yang valid.' },
          { status: 400 }
        );
      }
    }

    if (categoryId !== undefined) {
      if (typeof categoryId !== 'string' || !categoryId.trim()) {
        return NextResponse.json({ error: 'Kategori inventaris tidak valid.' }, { status: 400 });
      }
      const cat = await prisma.category.findUnique({ where: { id: categoryId.trim() }, select: { id: true } });
      if (!cat) {
        return NextResponse.json({ error: 'Kategori yang dipilih tidak ditemukan.' }, { status: 400 });
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const txExisting = await tx.inventory.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Inventaris tidak ditemukan.');
      }

      const nextTrackingType =
        trackingType === 'INDIVIDUAL' || trackingType === 'QUANTITATIVE'
          ? trackingType
          : txExisting.trackingType;

      const reservedAgg = await tx.loanRequestItem.aggregate({
        where: {
          itemType: 'INVENTORY',
          inventoryId: id,
          loanRequest: { status: 'SIAP_DIAMBIL' },
        },
        _sum: { requestedQty: true },
      });
      const reservedQty = reservedAgg._sum.requestedQty || 0;
      const lockedStock = txExisting.borrowedStock + txExisting.repairStock + reservedQty;

      const stockFields: { totalStock?: number; availableStock?: number } = {};

      if (nextTrackingType === 'INDIVIDUAL' && txExisting.trackingType !== 'INDIVIDUAL') {
        if (lockedStock > 1) {
          throw new Error(
            `VALIDATION:Tidak dapat mengubah ke pelacakan Individual saat ${lockedStock} unit sedang dipinjam/disiapkan/servis.`
          );
        }
        stockFields.totalStock = 1;
        stockFields.availableStock = Math.max(0, 1 - txExisting.borrowedStock - txExisting.repairStock);
      } else if (parsedStockCheck !== null && nextTrackingType !== 'INDIVIDUAL') {
        if (parsedStockCheck < lockedStock) {
          throw new Error(
            `VALIDATION:Total stok tidak boleh kurang dari jumlah sedang dipinjam/disiapkan/servis (${lockedStock} unit).`
          );
        }
        stockFields.totalStock = parsedStockCheck;
        stockFields.availableStock = Math.max(0, parsedStockCheck - txExisting.borrowedStock - txExisting.repairStock);
      }

      const res = await tx.inventory.update({
        where: { id },
        data: {
          name: typeof name === 'string' ? name.trim() : txExisting.name,
          categoryId: typeof categoryId === 'string' ? categoryId.trim() : txExisting.categoryId,
          brand: brand !== undefined ? (typeof brand === 'string' && brand.trim() ? brand.trim() : null) : txExisting.brand,
          model: model !== undefined ? (typeof model === 'string' && model.trim() ? model.trim() : null) : txExisting.model,
          serialNumber:
            serialNumber !== undefined
              ? typeof serialNumber === 'string' && serialNumber.trim()
                ? serialNumber.trim()
                : null
              : txExisting.serialNumber,
          trackingType: nextTrackingType,
          unit: typeof unit === 'string' && unit.trim() ? unit.trim().toUpperCase() : txExisting.unit,
          location: typeof location === 'string' ? location.trim() : txExisting.location,
          condition: typeof condition === 'string' && condition.trim() ? condition.trim() : txExisting.condition,
          status: status === 'AKTIF' || status === 'NONAKTIF' ? status : txExisting.status,
          ...stockFields,
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_INVENTARIS',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Memperbarui data inventaris ${res.code} - ${res.name}`,
        },
      });

      return res;
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.startsWith('NOT_FOUND:')) {
      return NextResponse.json({ error: rawMsg.slice('NOT_FOUND:'.length) }, { status: 404 });
    }
    if (rawMsg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: rawMsg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/inventories/[id] PUT]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data inventaris.' }, { status: 500 });
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;

    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const inventory = await tx.inventory.findUnique({
        where: { id },
        include: {
          loanItems: { take: 1, select: { id: true } },
          requestItems: { take: 1, select: { id: true } },
        },
      });

      if (!inventory) {
        return { status: 404 as const, error: 'Inventaris tidak ditemukan.' };
      }

      const activeReqCount = await tx.loanRequestItem.count({
        where: {
          itemType: 'INVENTORY',
          inventoryId: id,
          loanRequest: { status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } },
        },
      });

      if (inventory.borrowedStock > 0 || inventory.repairStock > 0 || activeReqCount > 0) {
        return {
          status: 400 as const,
          error:
            'Inventaris tidak dapat dihapus atau dinonaktifkan selama masih ada unit dipinjam, disiapkan pada request aktif, atau dalam perbaikan.',
        };
      }

      if (inventory.loanItems.length > 0 || inventory.requestItems.length > 0) {
        await tx.inventory.update({
          where: { id },
          data: { status: 'NONAKTIF' },
        });

        await tx.auditLog.create({
          data: {
            action: 'SOFT_DELETE_INVENTARIS',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Menonaktifkan inventaris ${inventory.code} karena memiliki histori peminjaman`,
          },
        });

        return {
          status: 200 as const,
          message: 'Inventaris dinonaktifkan (soft delete) karena memiliki histori peminjaman.',
        };
      }

      await tx.inventory.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          action: 'DELETE_INVENTARIS',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menghapus master inventaris: ${inventory.code}`,
        },
      });

      return { status: 200 as const, message: 'Inventaris berhasil dihapus permanen.' };
    });

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json({ success: true, message: outcome.message });
  } catch (err) {
    console.error('[api/inventories/[id] DELETE]', err);
    return NextResponse.json({ error: 'Gagal menghapus master inventaris.' }, { status: 500 });
  }
}
