import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak sah atau telah berakhir.' }, { status: 401 });
    }
    const isOperator = session.role === 'OPERATOR';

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
    return NextResponse.json({ error: 'Gagal memuat detail inventaris: ' + String(err) }, { status: 500 });
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak sah atau telah berakhir.' }, { status: 401 });
    }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(session.role)) {
      return NextResponse.json({ error: 'Akses ditolak. Hanya Admin Tool Room yang berhak mengubah data inventaris.' }, { status: 403 });
    }
    const { id } = await context.params;
    const body = await request.json();

    const existing = await prisma.inventory.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Inventaris tidak ditemukan.' }, { status: 404 });
    }

    const { name, categoryId, brand, model, serialNumber, trackingType, unit, location, condition, status, totalStock } = body;

    if (totalStock !== undefined && (trackingType || existing.trackingType) !== 'INDIVIDUAL') {
      const parsedCheck = parseInt(totalStock, 10);
      if (isNaN(parsedCheck) || parsedCheck < 0) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif.' },
          { status: 400 }
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const txExisting = await tx.inventory.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Inventaris tidak ditemukan.');
      }

      const nextTrackingType = trackingType || txExisting.trackingType;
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

      let total = txExisting.totalStock;
      let available = txExisting.availableStock;

      if (nextTrackingType === 'INDIVIDUAL' && txExisting.trackingType !== 'INDIVIDUAL') {
        if (lockedStock > 1) {
          throw new Error(
            `VALIDATION:Tidak dapat mengubah ke pelacakan Individual saat ${lockedStock} unit sedang dipinjam/disiapkan/servis.`
          );
        }
        total = 1;
        available = Math.max(0, 1 - txExisting.borrowedStock - txExisting.repairStock);
      } else if (totalStock !== undefined && nextTrackingType !== 'INDIVIDUAL') {
        const newTotal = parseInt(totalStock, 10);
        if (isNaN(newTotal) || newTotal < lockedStock) {
          throw new Error(
            `VALIDATION:Total stok tidak boleh kurang dari jumlah sedang dipinjam/disiapkan/servis (${lockedStock} unit).`
          );
        }
        total = newTotal;
        available = Math.max(0, newTotal - txExisting.borrowedStock - txExisting.repairStock);
      }

      const res = await tx.inventory.update({
        where: { id },
        data: {
          name: name !== undefined ? name.trim() : txExisting.name,
          categoryId: categoryId || txExisting.categoryId,
          brand: brand !== undefined ? brand?.trim() || null : txExisting.brand,
          model: model !== undefined ? model?.trim() || null : txExisting.model,
          serialNumber: serialNumber !== undefined ? serialNumber?.trim() || null : txExisting.serialNumber,
          trackingType: nextTrackingType,
          unit: unit ? unit.toUpperCase() : txExisting.unit,
          location: location !== undefined ? location.trim() : txExisting.location,
          condition: condition || txExisting.condition,
          status: status || txExisting.status,
          totalStock: total,
          availableStock: available,
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_INVENTARIS',
          adminId: session?.id,
          adminName: session?.name || 'Admin',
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
    return NextResponse.json({ error: 'Gagal memperbarui inventaris: ' + rawMsg }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak sah atau telah berakhir.' }, { status: 401 });
    }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(session.role)) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi login tidak memiliki izin menghapus master inventaris.' }, { status: 403 });
    }
    const { id } = await context.params;

    const inventory = await prisma.inventory.findUnique({
      where: { id },
      include: {
        loanItems: { take: 1, select: { id: true } },
        requestItems: { take: 1, select: { id: true } },
      },
    });

    if (!inventory) {
      return NextResponse.json({ error: 'Inventaris tidak ditemukan.' }, { status: 404 });
    }

    if (inventory.loanItems.length > 0 || inventory.requestItems.length > 0 || inventory.borrowedStock > 0) {
      await prisma.inventory.update({
        where: { id },
        data: { status: 'NONAKTIF' },
      });

      await prisma.auditLog.create({
        data: {
          action: 'SOFT_DELETE_INVENTARIS',
          adminId: session?.id,
          adminName: session?.name || 'Admin',
          details: `Menonaktifkan inventaris ${inventory.code} karena memiliki histori peminjaman`,
        },
      });

      return NextResponse.json({ success: true, message: 'Inventaris dinonaktifkan (soft delete) karena memiliki histori peminjaman.' });
    }

    await prisma.inventory.delete({ where: { id } });

    await prisma.auditLog.create({
      data: {
        action: 'DELETE_INVENTARIS',
        adminId: session?.id,
        adminName: session?.name || 'Admin',
        details: `Menghapus master inventaris: ${inventory.code}`,
      },
    });

    return NextResponse.json({ success: true, message: 'Inventaris berhasil dihapus permanen.' });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal menghapus inventaris: ' + String(err) }, { status: 500 });
  }
}
