import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { parsePaginationParams } from '@/lib/pagination';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Laporan riwayat hanya untuk Admin Tool Room.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const tab = searchParams.get('tab') || 'transactions'; // transactions, usage, delinquency, lifespan, audit
    const search = searchParams.get('search') || '';
    const { page, limit, skip } = parsePaginationParams(searchParams, 15);

    // 1. RIWAYAT TRANSAKSI (HAL. 8 - TAB 1)
    if (tab === 'transactions') {
      const now = new Date();
      const where: Record<string, unknown> = {};
      if (search) {
        where.OR = [
          { transactionNumber: { contains: search, mode: 'insensitive' } },
          { employee: { name: { contains: search, mode: 'insensitive' } } },
          { employee: { nik: { contains: search, mode: 'insensitive' } } },
          { employee: { employeeCode: { contains: search, mode: 'insensitive' } } },
          { purpose: { contains: search, mode: 'insensitive' } },
        ];
      }

      const [transactions, total] = await Promise.all([
        prisma.loanTransaction.findMany({
          where,
          include: {
            employee: true,
            admin: { select: { name: true, role: true } },
            items: {
              include: {
                tool: { select: { code: true, name: true, category: { select: { name: true } } } },
                inventory: { select: { code: true, name: true, category: { select: { name: true } } } },
              },
            },
            returns: true,
          },
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.loanTransaction.count({ where }),
      ]);

      const enrichedTransactions = transactions.map((tx) => {
        let computedStatus = tx.status;
        if (computedStatus !== 'SELESAI') {
          const expTime = new Date(tx.expectedReturnDate).getTime();
          const diffMs = expTime - now.getTime();
          if (diffMs < 0) {
            computedStatus = 'TERLAMBAT';
          } else if (diffMs <= 24 * 60 * 60 * 1000) {
            computedStatus = 'MENDEKATI_JATUH_TEMPO';
          } else {
            computedStatus = 'DIPINJAM';
          }
        }
        return {
          ...tx,
          computedStatus,
        };
      });

      return NextResponse.json({
        data: enrichedTransactions,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
      });
    }

    // 2. PEMAKAIAN & FREKUENSI (HAL. 8 - TAB 2)
    if (tab === 'usage') {
      const [toolGroups, invGroups] = await Promise.all([
        prisma.loanItem.groupBy({
          by: ['toolId'],
          where: { toolId: { not: null } },
          _count: { _all: true },
          _sum: { quantity: true },
        }),
        prisma.loanItem.groupBy({
          by: ['inventoryId'],
          where: { inventoryId: { not: null } },
          _count: { _all: true },
          _sum: { quantity: true },
        }),
      ]);

      const toolIds = toolGroups
        .map((g) => g.toolId)
        .filter((id): id is string => Boolean(id));
      const invIds = invGroups
        .map((g) => g.inventoryId)
        .filter((id): id is string => Boolean(id));

      const [usedTools, usedInvs] = await Promise.all([
        toolIds.length > 0
          ? prisma.tool.findMany({
              where: { id: { in: toolIds } },
              select: {
                id: true,
                code: true,
                name: true,
                category: { select: { name: true } },
                totalStock: true,
                availableStock: true,
                minStock: true,
              },
            })
          : Promise.resolve([]),
        invIds.length > 0
          ? prisma.inventory.findMany({
              where: { id: { in: invIds } },
              select: {
                id: true,
                code: true,
                name: true,
                category: { select: { name: true } },
                brand: true,
                totalStock: true,
                availableStock: true,
                minStock: true,
              },
            })
          : Promise.resolve([]),
      ]);

      const toolMap = new Map(usedTools.map((t) => [t.id, t]));
      const invMap = new Map(usedInvs.map((i) => [i.id, i]));

      let usageList = [
        ...toolGroups
          .map((g) => {
            const tool = g.toolId ? toolMap.get(g.toolId) : undefined;
            if (!tool) return null;
            return {
              code: tool.code,
              name: tool.name,
              category: tool.category?.name || '-',
              type: tool.category?.name || '-',
              brand: '-',
              totalStock: tool.totalStock,
              availableStock: tool.availableStock,
              minStock: tool.minStock ?? 0,
              timesBorrowed: g._count._all,
              totalQtyBorrowed: g._sum.quantity ?? 0,
            };
          })
          .filter((row): row is NonNullable<typeof row> => Boolean(row)),
        ...invGroups
          .map((g) => {
            const inv = g.inventoryId ? invMap.get(g.inventoryId) : undefined;
            if (!inv) return null;
            return {
              code: inv.code,
              name: inv.name,
              category: inv.category?.name || '-',
              type: inv.category?.name || '-',
              brand: inv.brand || '-',
              totalStock: inv.totalStock,
              availableStock: inv.availableStock,
              minStock: inv.minStock ?? 0,
              timesBorrowed: g._count._all,
              totalQtyBorrowed: g._sum.quantity ?? 0,
            };
          })
          .filter((row): row is NonNullable<typeof row> => Boolean(row)),
      ];

      if (search) {
        const lowerSearch = search.toLowerCase();
        usageList = usageList.filter(
          (u) =>
            u.code.toLowerCase().includes(lowerSearch) ||
            u.name.toLowerCase().includes(lowerSearch) ||
            u.category.toLowerCase().includes(lowerSearch)
        );
      }
      usageList.sort((a, b) => b.totalQtyBorrowed - a.totalQtyBorrowed);

      return NextResponse.json({
        data: usageList,
        total: usageList.length,
      });
    }

    // 3. KETERLAMBATAN PER PEKERJA (HAL. 8 - TAB 3)
    if (tab === 'delinquency') {
      const now = new Date();
      const employees = await prisma.employee.findMany({
        where: {
          loans: {
            some: {
              OR: [
                { status: { not: 'SELESAI' }, expectedReturnDate: { lt: now } },
                { status: 'SELESAI', actualReturnDate: { not: null } },
              ],
            },
          },
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { nik: { contains: search, mode: 'insensitive' } },
                  { employeeCode: { contains: search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          nik: true,
          employeeCode: true,
          name: true,
          department: true,
          shift: true,
          phone: true,
          status: true,
          loans: {
            where: {
              OR: [
                { status: { not: 'SELESAI' }, expectedReturnDate: { lt: now } },
                { status: 'SELESAI', actualReturnDate: { not: null } },
              ],
            },
            select: {
              transactionNumber: true,
              expectedReturnDate: true,
              actualReturnDate: true,
              status: true,
              items: {
                select: {
                  tool: { select: { name: true } },
                  inventory: { select: { name: true } },
                },
              },
            },
          },
        },
      });

      const delinquencyData = employees
        .map((emp) => {
          const overdueLoans = emp.loans.filter(
            (l) => l.status !== 'SELESAI' && new Date(l.expectedReturnDate) < now
          );
          const pastLateLoans = emp.loans.filter(
            (l) => l.status === 'SELESAI' && l.actualReturnDate && l.actualReturnDate > l.expectedReturnDate
          );
          const totalLateOccurrences = overdueLoans.length + pastLateLoans.length;

          return {
            id: emp.id,
            nik: emp.nik,
            employeeCode: emp.employeeCode || null,
            name: emp.name,
            department: emp.department,
            shift: emp.shift || '-',
            phone: emp.phone || '-',
            status: emp.status,
            currentOverdueCount: overdueLoans.length,
            pastLateCount: pastLateLoans.length,
            totalLateCount: totalLateOccurrences,
            overdueDetails: overdueLoans.map((l) => ({
              loanNumber: l.transactionNumber,
              expectedReturn: l.expectedReturnDate,
              items: l.items.map((i) => i.tool?.name || i.inventory?.name).join(', '),
            })),
          };
        })
        .filter((d) => d.totalLateCount > 0)
        .sort((a, b) => b.currentOverdueCount - a.currentOverdueCount || b.totalLateCount - a.totalLateCount);

      return NextResponse.json({
        data: delinquencyData,
        total: delinquencyData.length,
      });
    }

    // 4. UMUR PAKAI & KONDISI (HAL. 8 - TAB 4)
    if (tab === 'lifespan') {
      const [returns, usageLogs, toolUnits, tools, inventories] = await Promise.all([
        prisma.returnTransaction.findMany({
          include: {
            loanTransaction: {
              include: {
                employee: true,
                items: {
                  include: { tool: true, inventory: true },
                },
              },
            },
          },
          orderBy: { returnDate: 'desc' },
          take: 50,
        }),
        prisma.toolUsageLog.findMany({
          include: {
            toolUnit: {
              select: {
                id: true,
                unitCode: true,
                maxLifeMinutes: true,
                remainingLifeMinutes: true,
                usedLifeMinutes: true,
                tool: { select: { code: true, name: true, lifeAlertPercent: true } },
              },
            },
            employee: { select: { id: true, nik: true, name: true, shift: true } },
            loanTransaction: { select: { id: true, transactionNumber: true, loanDate: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        prisma.toolUnit.findMany({
          include: {
            tool: { select: { code: true, name: true, lifeAlertPercent: true } },
          },
          orderBy: { remainingLifeMinutes: 'asc' },
          take: 100,
        }),
        prisma.tool.findMany({
          where: { OR: [{ repairStock: { gt: 0 } }, { scrapStock: { gt: 0 } }] },
          select: {
            id: true,
            code: true,
            name: true,
            category: { select: { name: true } },
            totalStock: true,
            availableStock: true,
            repairStock: true,
            scrapStock: true,
          },
        }),
        prisma.inventory.findMany({
          where: { OR: [{ repairStock: { gt: 0 } }, { scrapStock: { gt: 0 } }] },
          select: {
            id: true,
            code: true,
            name: true,
            category: { select: { name: true } },
            totalStock: true,
            availableStock: true,
            repairStock: true,
            scrapStock: true,
          },
        }),
      ]);

      const conditionSummary = {
        totalReturns: returns.length,
        baikCount: returns.filter((r) => r.condition === 'BAIK').length,
        ausCount: returns.filter((r) => r.condition === 'PERLU_ASAH' || r.condition === 'AUS').length,
        rusakCount: returns.filter((r) => r.condition === 'RUSAK').length,
        hilangCount: returns.filter((r) => r.condition === 'HILANG').length,
      };

      const itemsInMaintenance = [
        ...tools.map((t) => ({ ...t, itemType: 'TOOL' as const, type: t.category?.name || '-' })),
        ...inventories.map((i) => ({ ...i, itemType: 'INVENTORY' as const, type: i.category?.name || '-' })),
      ].filter((i) => i.repairStock > 0 || i.scrapStock > 0);

      const unitWearStats = toolUnits.map((u) => {
        const wearPct =
          u.maxLifeMinutes > 0
            ? Math.min(100, Math.max(0, Math.round(((u.maxLifeMinutes - u.remainingLifeMinutes) / u.maxLifeMinutes) * 100)))
            : 0;
        const remainPct = 100 - wearPct;
        return {
          id: u.id,
          unitCode: u.unitCode,
          toolCode: u.tool.code,
          toolName: u.tool.name,
          status: u.status,
          maxLifeMinutes: u.maxLifeMinutes,
          usedLifeMinutes: u.usedLifeMinutes,
          remainingLifeMinutes: u.remainingLifeMinutes,
          resharpenCount: u.resharpenCount,
          wearPercent: wearPct,
          remainPercent: remainPct,
          isCritical: remainPct <= (u.tool.lifeAlertPercent || 15),
        };
      });

      return NextResponse.json({
        summary: conditionSummary,
        maintenanceItems: itemsInMaintenance,
        returnLogs: returns,
        usageLogs,
        unitWearStats,
      });
    }

    // 5. AUDIT LOGS (FALLBACK)
    const where: Record<string, unknown> = {};
    if (search) {
      where.OR = [
        { details: { contains: search, mode: 'insensitive' } },
        { adminName: { contains: search, mode: 'insensitive' } },
        { action: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return NextResponse.json({
      data: logs,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal memuat log riwayat ' + String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak sah atau telah berakhir.' }, { status: 401 });
    }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(session.role)) {
      return NextResponse.json({ error: 'Akses ditolak. Hanya Admin Tool Room yang dapat menyelesaikan servis.' }, { status: 403 });
    }

    const body = await request.json();
    const { action, id, itemType } = body;

    if (action !== 'complete_repair' || !id || !itemType) {
      return NextResponse.json({ error: 'Parameter penyelesaian servis tidak valid.' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${String(id)}))`;

      if (itemType === 'TOOL') {
        const tool = await tx.tool.findUnique({ where: { id } });
        if (!tool || tool.repairStock <= 0) {
          throw new Error('Perkakas tidak memiliki antrean servis/regrind aktif.');
        }
        const restoredQty = tool.repairStock;

        const claimed = await tx.tool.updateMany({
          where: { id, repairStock: restoredQty },
          data: {
            availableStock: { increment: restoredQty },
            repairStock: 0,
            condition: 'BAIK',
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Status servis perkakas telah diperbarui oleh permintaan lain.');
        }

        // Sinkronkan ToolUnit yang sedang PERLU_ASAH / RUSAK agar tidak desinkronisasi
        const repairUnits = await tx.toolUnit.findMany({
          where: { toolId: id, status: { in: ['PERLU_ASAH', 'RUSAK'] } },
          take: restoredQty,
          orderBy: { unitCode: 'asc' },
        });
        for (const u of repairUnits) {
          await tx.toolUnit.update({
            where: { id: u.id },
            data: {
              remainingLifeMinutes: u.maxLifeMinutes,
              resharpenCount: { increment: 1 },
              status: 'TERSEDIA',
              notes: `Selesai asah/servis massal & reset umur pakai (${u.maxLifeMinutes} menit)`,
            },
          });

          await tx.toolUsageLog.create({
            data: {
              toolUnitId: u.id,
              employeeId: session.employeeId || null,
              usedMinutes: 0,
              remainingAfter: u.maxLifeMinutes,
              isUnused: false,
              trackingSource: 'MANUAL',
              actionType: 'RESHARPEN',
              notes: `Selesai asah/servis massal oleh ${session.name || 'Admin'} (Umur direset ke ${u.maxLifeMinutes} menit)`,
            },
          });
        }

        const updated = await tx.tool.findUniqueOrThrow({ where: { id } });
        await tx.auditLog.create({
          data: {
            action: 'SELESAI_SERVIS',
            adminId: session.id,
            adminName: session.name || 'Admin Tool Room',
            details: `Servis / Regrind selesai untuk ${tool.code} (${tool.name}). ${restoredQty} unit dikembalikan ke stok tersedia.`,
          },
        });
        return updated;
      } else {
        const inv = await tx.inventory.findUnique({ where: { id } });
        if (!inv || inv.repairStock <= 0) {
          throw new Error('Inventaris tidak memiliki antrean servis aktif.');
        }
        const restoredQty = inv.repairStock;
        const claimed = await tx.inventory.updateMany({
          where: { id, repairStock: restoredQty },
          data: {
            availableStock: { increment: restoredQty },
            repairStock: 0,
            condition: 'BAIK',
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Status servis inventaris telah diperbarui oleh permintaan lain.');
        }
        const updated = await tx.inventory.findUniqueOrThrow({ where: { id } });
        await tx.auditLog.create({
          data: {
            action: 'SELESAI_SERVIS',
            adminId: session.id,
            adminName: session.name || 'Admin Tool Room',
            details: `Servis selesai untuk ${inv.code} (${inv.name}). ${restoredQty} unit dikembalikan ke stok tersedia.`,
          },
        });
        return updated;
      }
    });

    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menyelesaikan servis.' },
      { status: 400 }
    );
  }
}
