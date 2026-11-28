import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { parsePaginationParams } from '@/lib/pagination';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;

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
                toolUnit: { select: { unitCode: true, notes: true } },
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
      const lateLoanRows = await prisma.$queryRaw<Array<{ employeeId: string }>>`
        SELECT DISTINCT "employeeId"
        FROM "LoanTransaction"
        WHERE ("status" <> 'SELESAI' AND "expectedReturnDate" < NOW())
           OR ("status" = 'SELESAI' AND "actualReturnDate" IS NOT NULL AND "actualReturnDate" > "expectedReturnDate")
      `;
      const lateEmpIds = lateLoanRows.map((r) => r.employeeId);
      if (lateEmpIds.length === 0) {
        return NextResponse.json({ data: [], total: 0 });
      }

      const employees = await prisma.employee.findMany({
        where: {
          id: { in: lateEmpIds },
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
      const [conditionGroups, usageLogs, tools, inventories] = await Promise.all([
        prisma.returnTransaction.groupBy({
          by: ['condition'],
          _count: { _all: true },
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

      const countByCondition = (cond: string) =>
        conditionGroups.find((g) => g.condition === cond)?._count._all ?? 0;

      const conditionSummary = {
        totalReturns: conditionGroups.reduce((sum, g) => sum + g._count._all, 0),
        baikCount: countByCondition('BAIK'),
        ausCount: countByCondition('PERLU_ASAH') + countByCondition('AUS'),
        rusakCount: countByCondition('RUSAK'),
        hilangCount: countByCondition('HILANG'),
      };

      const itemsInMaintenance = [
        ...tools.map((t) => ({ ...t, itemType: 'TOOL' as const, type: t.category?.name || '-' })),
        ...inventories.map((i) => ({ ...i, itemType: 'INVENTORY' as const, type: i.category?.name || '-' })),
      ].filter((i) => i.repairStock > 0 || i.scrapStock > 0);

      return NextResponse.json({
        summary: conditionSummary,
        maintenanceItems: itemsInMaintenance,
        usageLogs,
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
    console.error('[api/history GET]', err);
    return NextResponse.json({ error: 'Gagal memuat log riwayat sistem.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const { action, id, itemType } = body;

    if (action !== 'complete_repair' || !id || (itemType !== 'TOOL' && itemType !== 'INVENTORY')) {
      return NextResponse.json({ error: 'Parameter penyelesaian servis tidak valid.' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${String(id)}))`;

      if (itemType === 'TOOL') {
        const tool = await tx.tool.findUnique({ where: { id } });
        if (!tool || tool.repairStock <= 0) {
          throw new Error('Perkakas tidak memiliki antrean servis/regrind aktif.');
        }

        const totalUnitsForTool = await tx.toolUnit.count({ where: { toolId: id } });
        const repairUnits = await tx.toolUnit.findMany({
          where: { toolId: id, status: { in: ['PERLU_ASAH', 'RUSAK'] } },
          take: tool.repairStock,
          orderBy: { unitCode: 'asc' },
        });

        const restoredQty = totalUnitsForTool > 0 ? repairUnits.length : tool.repairStock;
        if (restoredQty <= 0) {
          throw new Error(
            'Tidak ditemukan unit fisik berstatus PERLU_ASAH / RUSAK untuk dipulihkan. Gunakan Reset Asah per unit di Master Tool.'
          );
        }

        const remainingRepair = Math.max(0, tool.repairStock - restoredQty);
        const claimed = await tx.tool.updateMany({
          where: { id, repairStock: tool.repairStock },
          data: {
            availableStock: { increment: restoredQty },
            repairStock: remainingRepair,
            condition: remainingRepair === 0 ? 'BAIK' : 'PERAWATAN',
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Status servis perkakas telah diperbarui oleh permintaan lain.');
        }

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
