import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { backfillToolUnitsIfEmptyTx, generateToolUnitsTx } from '@/lib/tool-units';

const INT4_MAX = 2_147_483_647;
const MAX_UNIT_ADD_PER_EDIT = 500;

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
    console.error('[api/tools/[id] GET]', err);
    return NextResponse.json({ error: 'Gagal memuat detail tool.' }, { status: 500 });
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

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: 'Nama tool wajib diisi dan tidak boleh kosong.' }, { status: 400 });
    }
    if (location !== undefined && (typeof location !== 'string' || !location.trim())) {
      return NextResponse.json({ error: 'Lokasi rak wajib diisi dan tidak boleh kosong.' }, { status: 400 });
    }

    let parsedTotalCheck: number | null = null;
    if (totalStock !== undefined) {
      parsedTotalCheck = parseStrictInt(totalStock);
      if (parsedTotalCheck === null || parsedTotalCheck < 0 || parsedTotalCheck > INT4_MAX) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif yang valid.' },
          { status: 400 }
        );
      }
    }

    let parsedPrice: number | null = null;
    if (price !== undefined) {
      parsedPrice = parseStrictInt(price);
      if (parsedPrice === null || parsedPrice < 0 || parsedPrice > INT4_MAX) {
        return NextResponse.json(
          { error: 'Harga satuan harus berupa angka bulat non-negatif.' },
          { status: 400 }
        );
      }
    }

    let parsedMaxLife: number | null = null;
    if (maxLifeMinutes !== undefined) {
      parsedMaxLife = parseStrictInt(maxLifeMinutes);
      if (parsedMaxLife === null || parsedMaxLife < 10 || parsedMaxLife > INT4_MAX) {
        return NextResponse.json(
          { error: 'Umur pakai maksimal harus berupa angka bulat minimal 10 menit.' },
          { status: 400 }
        );
      }
    }

    let parsedAlertPct: number | null = null;
    if (lifeAlertPercent !== undefined) {
      parsedAlertPct = parseStrictInt(lifeAlertPercent);
      if (parsedAlertPct === null || parsedAlertPct < 5 || parsedAlertPct > 50) {
        return NextResponse.json(
          { error: 'Ambang peringatan umur pakai harus antara 5% sampai 50%.' },
          { status: 400 }
        );
      }
    }

    if (categoryId !== undefined) {
      if (typeof categoryId !== 'string' || !categoryId.trim()) {
        return NextResponse.json({ error: 'Kategori tidak valid.' }, { status: 400 });
      }
      const cat = await prisma.category.findUnique({ where: { id: categoryId.trim() }, select: { id: true } });
      if (!cat) {
        return NextResponse.json({ error: 'Kategori yang dipilih tidak ditemukan.' }, { status: 400 });
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const txExisting = await tx.tool.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Tool tidak ditemukan.');
      }

      const txPreparedCount = await tx.toolUnit.count({
        where: { toolId: id, status: 'DISIAPKAN' },
      });

      let addedQty = 0;
      const stockUpdateFields: { totalStock?: number; availableStock?: number } = {};

      if (parsedTotalCheck !== null) {
        const txLocked = txExisting.borrowedStock + txExisting.repairStock + txPreparedCount;
        if (parsedTotalCheck < txLocked) {
          throw new Error(
            `VALIDATION:Total stok tidak boleh kurang dari unit sedang dipinjam/disiapkan/servis (${txLocked} unit).`
          );
        }
        const diff = parsedTotalCheck - txExisting.totalStock;
        if (diff > MAX_UNIT_ADD_PER_EDIT) {
          throw new Error(
            `VALIDATION:Penambahan unit dalam satu kali edit maksimal ${MAX_UNIT_ADD_PER_EDIT} unit.`
          );
        }
        const available = Math.max(0, parsedTotalCheck - txExisting.borrowedStock - txExisting.repairStock);
        stockUpdateFields.totalStock = parsedTotalCheck;
        stockUpdateFields.availableStock = available;
        if (diff > 0) addedQty = diff;
      }

      const nextMaxLife = parsedMaxLife !== null ? parsedMaxLife : txExisting.maxLifeMinutes;

      const u = await tx.tool.update({
        where: { id },
        data: {
          name: typeof name === 'string' ? name.trim() : txExisting.name,
          categoryId: typeof categoryId === 'string' ? categoryId.trim() : txExisting.categoryId,
          specifications:
            specifications !== undefined
              ? typeof specifications === 'string' && specifications.trim()
                ? specifications.trim()
                : null
              : txExisting.specifications,
          unit: typeof unit === 'string' && unit.trim() ? unit.trim().toUpperCase() : txExisting.unit,
          location: typeof location === 'string' ? location.trim() : txExisting.location,
          condition: typeof condition === 'string' && condition.trim() ? condition.trim() : txExisting.condition,
          status: status === 'AKTIF' || status === 'NONAKTIF' ? status : txExisting.status,
          ...stockUpdateFields,
          price: parsedPrice !== null ? parsedPrice : txExisting.price,
          maxLifeMinutes: nextMaxLife,
          lifeAlertPercent: parsedAlertPct !== null ? parsedAlertPct : txExisting.lifeAlertPercent,
        },
      });

      if (addedQty > 0) {
        await backfillToolUnitsIfEmptyTx(tx, {
          id: u.id,
          code: u.code,
          totalStock: txExisting.totalStock,
          availableStock: txExisting.availableStock,
          borrowedStock: txExisting.borrowedStock,
          repairStock: txExisting.repairStock,
          maxLifeMinutes: nextMaxLife,
        });

        await generateToolUnitsTx(tx, {
          toolId: u.id,
          toolCode: u.code,
          maxLifeMinutes: nextMaxLife,
          count: addedQty,
          status: 'TERSEDIA',
        });
      } else if (stockUpdateFields.availableStock !== undefined) {
        const targetTersediaCount = Math.max(0, stockUpdateFields.availableStock - txPreparedCount);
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

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_TOOL',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Memperbarui data tool ${u.code} - ${u.name}`,
        },
      });

      return u;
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
    console.error('[api/tools/[id] PUT]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data tool.' }, { status: 500 });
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

      const tool = await tx.tool.findUnique({
        where: { id },
        include: {
          loanItems: { take: 1, select: { id: true } },
          requestItems: { take: 1, select: { id: true } },
        },
      });

      if (!tool) {
        return { status: 404 as const, error: 'Tool tidak ditemukan.' };
      }

      const [activeUnitCount, activeReqCount, usageLogCount] = await Promise.all([
        tx.toolUnit.count({
          where: { toolId: id, status: { in: ['DIPINJAM', 'DISIAPKAN', 'PERLU_ASAH', 'RUSAK'] } },
        }),
        tx.loanRequestItem.count({
          where: {
            toolId: id,
            loanRequest: { status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } },
          },
        }),
        tx.toolUsageLog.count({ where: { toolUnit: { toolId: id } } }),
      ]);

      if (tool.borrowedStock > 0 || tool.repairStock > 0 || activeUnitCount > 0 || activeReqCount > 0) {
        return {
          status: 400 as const,
          error:
            'Tool tidak dapat dihapus atau dinonaktifkan selama masih ada unit dipinjam, disiapkan pada request aktif, atau dalam antrean asah/perbaikan.',
        };
      }

      if (tool.loanItems.length > 0 || tool.requestItems.length > 0 || usageLogCount > 0) {
        await tx.tool.update({
          where: { id },
          data: { status: 'NONAKTIF' },
        });
        await tx.toolUnit.updateMany({
          where: { toolId: id, status: 'TERSEDIA' },
          data: { status: 'NONAKTIF' },
        });

        await tx.auditLog.create({
          data: {
            action: 'SOFT_DELETE_TOOL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Menonaktifkan tool ${tool.code} karena memiliki histori transaksi`,
          },
        });

        return {
          status: 200 as const,
          message: 'Tool dinonaktifkan (soft delete) karena memiliki histori transaksi/penggunaan.',
        };
      }

      await tx.tool.delete({ where: { id } });

      await tx.auditLog.create({
        data: {
          action: 'DELETE_TOOL',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menghapus master tool: ${tool.code}`,
        },
      });

      return { status: 200 as const, message: 'Tool berhasil dihapus permanen.' };
    });

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json({ success: true, message: outcome.message });
  } catch (err) {
    console.error('[api/tools/[id] DELETE]', err);
    return NextResponse.json({ error: 'Gagal menghapus tool.' }, { status: 500 });
  }
}
