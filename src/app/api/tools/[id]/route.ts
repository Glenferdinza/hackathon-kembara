import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { generateToolUnitsTx } from '@/lib/tool-units';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    const isOperator = session.role === 'OPERATOR';

    const { id } = await context.params;
    const tool = await prisma.tool.findUnique({
      where: { id },
      include: {
        category: true,
        units: {
          orderBy: { unitCode: 'asc' },
        },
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

    if (!tool) {
      return NextResponse.json({ error: 'Tool tidak ditemukan.' }, { status: 404 });
    }

    return NextResponse.json({ data: tool });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal memuat detail tool: ' + String(err) }, { status: 500 });
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
    }
    const { id } = await context.params;
    const body = await request.json();

    const existing = await prisma.tool.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Tool tidak ditemukan.' }, { status: 404 });
    }

    const {
      name,
      categoryId,
      specifications,
      unit,
      location,
      condition,
      status,
      totalStock,
      price,
      maxLifeMinutes,
      lifeAlertPercent,
    } = body;

    if (totalStock !== undefined) {
      const parsedTotalCheck = parseInt(totalStock, 10);
      if (isNaN(parsedTotalCheck) || parsedTotalCheck < 0) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif.' },
          { status: 400 }
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const txExisting = await tx.tool.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Tool tidak ditemukan.');
      }

      const txPreparedCount = await tx.toolUnit.count({
        where: { toolId: id, status: 'DISIAPKAN' },
      });

      let total = txExisting.totalStock;
      let available = txExisting.availableStock;
      let addedQty = 0;

      if (totalStock !== undefined) {
        const newTotal = parseInt(totalStock, 10);
        const txLocked = txExisting.borrowedStock + txExisting.repairStock + txPreparedCount;
        if (isNaN(newTotal) || newTotal < txLocked) {
          throw new Error(
            `VALIDATION:Total stok tidak boleh kurang dari unit sedang dipinjam/disiapkan/servis (${txLocked} unit).`
          );
        }
        const diff = newTotal - txExisting.totalStock;
        total = newTotal;
        available = Math.max(0, newTotal - txExisting.borrowedStock - txExisting.repairStock);
        if (diff > 0) addedQty = diff;
      }

      const updatedMaxLife =
        maxLifeMinutes !== undefined
          ? Math.max(10, parseInt(maxLifeMinutes, 10) || txExisting.maxLifeMinutes)
          : txExisting.maxLifeMinutes;

      const u = await tx.tool.update({
        where: { id },
        data: {
          name: name !== undefined ? name.trim() : txExisting.name,
          categoryId: categoryId || txExisting.categoryId,
          specifications:
            specifications !== undefined ? specifications?.trim() || null : txExisting.specifications,
          unit: unit ? unit.toUpperCase() : txExisting.unit,
          location: location !== undefined ? location.trim() : txExisting.location,
          condition: condition || txExisting.condition,
          status: status || txExisting.status,
          totalStock: total,
          availableStock: available,
          price: price !== undefined ? Math.max(0, parseInt(price, 10) || 0) : txExisting.price,
          maxLifeMinutes: updatedMaxLife,
          lifeAlertPercent:
            lifeAlertPercent !== undefined
              ? Math.min(50, Math.max(5, parseInt(lifeAlertPercent, 10) || txExisting.lifeAlertPercent))
              : txExisting.lifeAlertPercent,
        },
      });

      if (addedQty > 0) {
        await generateToolUnitsTx(tx, {
          toolId: u.id,
          toolCode: u.code,
          maxLifeMinutes: updatedMaxLife,
          count: addedQty,
          status: 'TERSEDIA',
        });
      } else if (totalStock !== undefined) {
        const targetTersediaCount = Math.max(0, available - txPreparedCount);
        const currentTersediaUnits = await tx.toolUnit.findMany({
          where: { toolId: id, status: 'TERSEDIA' },
          include: {
            _count: {
              select: {
                loanItems: true,
                usageLogs: true,
                handovers: true,
                returnRequests: true,
              },
            },
          },
          orderBy: { unitCode: 'desc' },
        });

        const excessCount = currentTersediaUnits.length - targetTersediaCount;
        if (excessCount > 0) {
          const prioritized = [...currentTersediaUnits].sort((a, b) => {
            const aHistory =
              a._count.loanItems + a._count.usageLogs + a._count.handovers + a._count.returnRequests;
            const bHistory =
              b._count.loanItems + b._count.usageLogs + b._count.handovers + b._count.returnRequests;
            if ((aHistory === 0) !== (bHistory === 0)) {
              return aHistory === 0 ? -1 : 1;
            }
            return b.unitCode.localeCompare(a.unitCode);
          });

          const toRemove = prioritized.slice(0, excessCount);
          const deleteIds: string[] = [];
          const deactivateIds: string[] = [];
          for (const unitRow of toRemove) {
            const hasHistory =
              unitRow._count.loanItems +
                unitRow._count.usageLogs +
                unitRow._count.handovers +
                unitRow._count.returnRequests >
              0;
            if (hasHistory) {
              deactivateIds.push(unitRow.id);
            } else {
              deleteIds.push(unitRow.id);
            }
          }

          if (deleteIds.length > 0) {
            await tx.toolUnit.deleteMany({
              where: { id: { in: deleteIds }, status: 'TERSEDIA' },
            });
          }
          if (deactivateIds.length > 0) {
            await tx.toolUnit.updateMany({
              where: { id: { in: deactivateIds }, status: 'TERSEDIA' },
              data: {
                status: 'NONAKTIF',
                notes: 'Dinonaktifkan otomatis saat penyesuaian turun total stok master tool.',
              },
            });
          }
        }
      }

      return u;
    });

    await prisma.auditLog.create({
      data: {
        action: 'UPDATE_TOOL',
        adminId: session?.id,
        adminName: session?.name || 'Admin',
        details: `Memperbarui data tool ${updated.code} - ${updated.name}`,
      },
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
    return NextResponse.json({ error: 'Gagal memperbarui tool: ' + rawMsg }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session || !['SUPER_ADMIN', 'ADMIN'].includes(session.role)) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi login tidak memiliki izin menghapus master tool.' }, { status: 403 });
    }
    const { id } = await context.params;

    const tool = await prisma.tool.findUnique({
      where: { id },
      include: {
        loanItems: { take: 1, select: { id: true } },
        requestItems: { take: 1, select: { id: true } },
      },
    });

    if (!tool) {
      return NextResponse.json({ error: 'Tool tidak ditemukan.' }, { status: 404 });
    }

    // Jika sudah pernah dipinjam atau diajukan pada LoanRequest, lakukan soft delete untuk menjaga integritas FK & audit
    if (tool.loanItems.length > 0 || tool.requestItems.length > 0 || tool.borrowedStock > 0) {
      await prisma.tool.update({
        where: { id },
        data: { status: 'NONAKTIF' },
      });

      await prisma.auditLog.create({
        data: {
          action: 'SOFT_DELETE_TOOL',
          adminId: session?.id,
          adminName: session?.name || 'Admin',
          details: `Menonaktifkan tool ${tool.code} karena memiliki histori transaksi`,
        },
      });

      return NextResponse.json({ success: true, message: 'Tool dinonaktifkan (soft delete) karena memiliki histori peminjaman.' });
    }

    // Jika belum pernah ada transaksi, bisa hard delete
    await prisma.tool.delete({ where: { id } });

    await prisma.auditLog.create({
      data: {
        action: 'DELETE_TOOL',
        adminId: session?.id,
        adminName: session?.name || 'Admin',
        details: `Menghapus master tool: ${tool.code}`,
      },
    });

    return NextResponse.json({ success: true, message: 'Tool berhasil dihapus permanen.' });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal menghapus tool: ' + String(err) }, { status: 500 });
  }
}
