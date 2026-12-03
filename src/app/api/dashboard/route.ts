import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { resolveDateRange } from '@/lib/date-range';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const summaryOnly = searchParams.get('summaryOnly') === '1';
    const range = resolveDateRange(
      searchParams.get('period'),
      searchParams.get('startDate'),
      searchParams.get('endDate')
    );
    const now = new Date();

    const summarizeBucket = (
      rows: Array<{
        totalStock: number;
        availableStock: number;
        borrowedStock: number;
        repairStock: number;
        scrapStock: number;
        minStock: number;
      }>
    ) => {
      let totalUnits = 0;
      let available = 0;
      let borrowed = 0;
      let repair = 0;
      let scrap = 0;
      let lowStock = 0;
      for (const r of rows) {
        totalUnits += r.totalStock;
        available += r.availableStock;
        borrowed += r.borrowedStock;
        repair += r.repairStock;
        scrap += r.scrapStock;
        const effectiveMin = r.minStock > 0 ? r.minStock : 0;
        const isLow =
          r.totalStock > 0 &&
          (effectiveMin > 0
            ? r.availableStock <= effectiveMin && r.availableStock < r.totalStock
            : r.availableStock === 0);
        if (isLow) lowStock++;
      }
      return {
        types: rows.length,
        totalUnits,
        available,
        borrowed,
        repair,
        scrap,
        lowStock,
      };
    };

    const countCriticalUnits = (
      units: Array<{
        maxLifeMinutes: number;
        remainingLifeMinutes: number;
        tool: { lifeAlertPercent: number } | null;
      }>
    ) => {
      let count = 0;
      for (const unit of units) {
        if (unit.maxLifeMinutes > 0) {
          const pct = (unit.remainingLifeMinutes / unit.maxLifeMinutes) * 100;
          const alertPct = unit.tool?.lifeAlertPercent || 15;
          if (pct <= alertPct) count++;
        }
      }
      return count;
    };

    const buildActionItems = (counts: {
      overdueCount: number;
      pendingRequestsCount: number;
      pendingReturnsCount: number;
      criticalLifeCount: number;
      dueSoonCount: number;
      lowStockCount: number;
      totalRepair: number;
    }) => {
      const items: Array<{
        id: string;
        dismissKey: string;
        type: string;
        urgent: boolean;
        title: string;
        description: string;
        link: string;
      }> = [];

      if (counts.overdueCount > 0) {
        items.push({
          id: 'act-overdue',
          dismissKey: `act-overdue:${counts.overdueCount}`,
          type: 'DANGER',
          urgent: true,
          title: 'Tindak Lanjut Keterlambatan',
          description: `${counts.overdueCount} transaksi telah melewati tenggat waktu pengembalian. Segera hubungi peminjam via WhatsApp.`,
          link: '/monitoring',
        });
      }
      if (counts.pendingRequestsCount > 0) {
        items.push({
          id: 'act-pending-requests',
          dismissKey: `act-pending-requests:${counts.pendingRequestsCount}`,
          type: 'DANGER',
          urgent: true,
          title: 'Antrean Request Pinjam Baru',
          description: `${counts.pendingRequestsCount} pengajuan pinjaman operator menunggu disiapkan dan scan barcode unit.`,
          link: '/requests',
        });
      }
      if (counts.pendingReturnsCount > 0) {
        items.push({
          id: 'act-pending-returns',
          dismissKey: `act-pending-returns:${counts.pendingReturnsCount}`,
          type: 'DANGER',
          urgent: true,
          title: 'Antrean Pengembalian Operator',
          description: `${counts.pendingReturnsCount} pengajuan pengembalian dari operator menunggu verifikasi fisik di loket.`,
          link: '/returns',
        });
      }
      if (counts.criticalLifeCount > 0) {
        items.push({
          id: 'act-critical-life',
          dismissKey: `act-critical-life:${counts.criticalLifeCount}`,
          type: 'DANGER',
          urgent: true,
          title: 'Peringatan Umur Pakai Kritis',
          description: `${counts.criticalLifeCount} unit perkakas mendekati batas umur pakai kritis. Perlu pengecekan dan jadwal pengasahan segera.`,
          link: '/scan-tool',
        });
      }
      if (counts.dueSoonCount > 0) {
        items.push({
          id: 'act-due-soon',
          dismissKey: `act-due-soon:${counts.dueSoonCount}`,
          type: 'WARNING',
          urgent: false,
          title: 'Jatuh Tempo Hari Ini',
          description: `${counts.dueSoonCount} transaksi jatuh tempo dalam waktu kurang dari 24 jam shift kerja.`,
          link: '/monitoring',
        });
      }
      if (counts.lowStockCount > 0) {
        items.push({
          id: 'act-low-stock',
          dismissKey: `act-low-stock:${counts.lowStockCount}`,
          type: 'WARNING',
          urgent: false,
          title: 'Peringatan Stok Menipis',
          description: `${counts.lowStockCount} barang memiliki stok siap pakai di bawah batas minimum. Perlu pengadaan stok baru.`,
          link: '/master-tool',
        });
      }
      if (counts.totalRepair > 0) {
        items.push({
          id: 'act-repair',
          dismissKey: `act-repair:${counts.totalRepair}`,
          type: 'INFO',
          urgent: false,
          title: 'Verifikasi Barang Rusak / Asah',
          description: `${counts.totalRepair} unit barang berada di status perlu asah atau perbaikan.`,
          link: '/history?tab=umur_pakai',
        });
      }
      return items;
    };

    if (summaryOnly) {
      const [
        toolAggRows,
        invAggRows,
        loanAggRows,
        pendingRequestsCount,
        pendingReturnsCount,
        criticalUnitRows,
        notifications,
      ] = await Promise.all([
        prisma.$queryRaw<
          Array<{
            types: bigint;
            total_units: bigint;
            available: bigint;
            borrowed: bigint;
            repair: bigint;
            scrap: bigint;
            low_stock: bigint;
          }>
        >`
          SELECT
            COUNT(*)::bigint AS types,
            COALESCE(SUM("totalStock"), 0)::bigint AS total_units,
            COALESCE(SUM("availableStock"), 0)::bigint AS available,
            COALESCE(SUM("borrowedStock"), 0)::bigint AS borrowed,
            COALESCE(SUM("repairStock"), 0)::bigint AS repair,
            COALESCE(SUM("scrapStock"), 0)::bigint AS scrap,
            COUNT(*) FILTER (
              WHERE "totalStock" > 0 AND (
                ("minStock" > 0 AND "availableStock" <= "minStock" AND "availableStock" < "totalStock")
                OR ("minStock" <= 0 AND "availableStock" = 0)
              )
            )::bigint AS low_stock
          FROM "Tool"
          WHERE "status" = 'AKTIF'
        `,
        prisma.$queryRaw<
          Array<{
            types: bigint;
            total_units: bigint;
            available: bigint;
            borrowed: bigint;
            repair: bigint;
            scrap: bigint;
            low_stock: bigint;
          }>
        >`
          SELECT
            COUNT(*)::bigint AS types,
            COALESCE(SUM("totalStock"), 0)::bigint AS total_units,
            COALESCE(SUM("availableStock"), 0)::bigint AS available,
            COALESCE(SUM("borrowedStock"), 0)::bigint AS borrowed,
            COALESCE(SUM("repairStock"), 0)::bigint AS repair,
            COALESCE(SUM("scrapStock"), 0)::bigint AS scrap,
            COUNT(*) FILTER (
              WHERE "totalStock" > 0 AND (
                ("minStock" > 0 AND "availableStock" <= "minStock" AND "availableStock" < "totalStock")
                OR ("minStock" <= 0 AND "availableStock" = 0)
              )
            )::bigint AS low_stock
          FROM "Inventory"
          WHERE "status" = 'AKTIF'
        `,
        prisma.$queryRaw<
          Array<{
            active_count: bigint;
            overdue_count: bigint;
            due_soon_count: bigint;
          }>
        >`
          SELECT
            COUNT(*)::bigint AS active_count,
            COUNT(*) FILTER (WHERE "expectedReturnDate" < NOW())::bigint AS overdue_count,
            COUNT(*) FILTER (
              WHERE "expectedReturnDate" >= NOW()
                AND "expectedReturnDate" <= NOW() + INTERVAL '24 hours'
            )::bigint AS due_soon_count
          FROM "LoanTransaction"
          WHERE "status" <> 'SELESAI'
        `,
        prisma.loanRequest.count({ where: { status: 'MENUNGGU_ADMIN' } }),
        prisma.returnRequest.count({ where: { status: 'MENUNGGU_VERIFIKASI_ADMIN' } }),
        prisma.$queryRaw<Array<{ critical_count: bigint }>>`
          SELECT COUNT(*)::bigint AS critical_count
          FROM "ToolUnit" tu
          JOIN "Tool" t ON t."id" = tu."toolId"
          WHERE t."status" = 'AKTIF'
            AND tu."status" IN ('TERSEDIA', 'DISIAPKAN', 'DIPINJAM')
            AND tu."maxLifeMinutes" > 0
            AND (tu."remainingLifeMinutes"::double precision / tu."maxLifeMinutes"::double precision) * 100
                <= COALESCE(NULLIF(t."lifeAlertPercent", 0), 15)
        `,
        prisma.notification.findMany({
          where: {
            OR: [{ targetRole: null }, { targetRole: { in: ['ADMIN', 'ALL'] } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
      ]);

      const tAgg = toolAggRows[0];
      const iAgg = invAggRows[0];
      const lAgg = loanAggRows[0];
      const tSummary = {
        types: Number(tAgg?.types ?? 0),
        totalUnits: Number(tAgg?.total_units ?? 0),
        available: Number(tAgg?.available ?? 0),
        borrowed: Number(tAgg?.borrowed ?? 0),
        repair: Number(tAgg?.repair ?? 0),
        scrap: Number(tAgg?.scrap ?? 0),
        lowStock: Number(tAgg?.low_stock ?? 0),
      };
      const iSummary = {
        types: Number(iAgg?.types ?? 0),
        totalUnits: Number(iAgg?.total_units ?? 0),
        available: Number(iAgg?.available ?? 0),
        borrowed: Number(iAgg?.borrowed ?? 0),
        repair: Number(iAgg?.repair ?? 0),
        scrap: Number(iAgg?.scrap ?? 0),
        lowStock: Number(iAgg?.low_stock ?? 0),
      };
      const lowStockCount = tSummary.lowStock + iSummary.lowStock;
      const totalRepair = tSummary.repair + iSummary.repair;
      const activeLoansCount = Number(lAgg?.active_count ?? 0);
      const overdueCount = Number(lAgg?.overdue_count ?? 0);
      const dueSoonCount = Number(lAgg?.due_soon_count ?? 0);
      const criticalLifeCount = Number(criticalUnitRows[0]?.critical_count ?? 0);

      const actionItems = buildActionItems({
        overdueCount,
        pendingRequestsCount,
        pendingReturnsCount,
        criticalLifeCount,
        dueSoonCount,
        lowStockCount,
        totalRepair,
      });

      return NextResponse.json({
        kpi: {
          totalToolTypes: tSummary.types,
          totalToolUnits: tSummary.totalUnits,
          availableTools: tSummary.available,
          borrowedTools: tSummary.borrowed,
          totalInventoryTypes: iSummary.types,
          totalInventoryUnits: iSummary.totalUnits,
          availableInventories: iSummary.available,
          borrowedInventories: iSummary.borrowed,
          totalPhysicalUnits: tSummary.totalUnits + iSummary.totalUnits,
          totalAvailable: tSummary.available + iSummary.available,
          totalBorrowed: tSummary.borrowed + iSummary.borrowed,
          activeLoansCount,
          overdueLoansCount: overdueCount,
          dueSoonCount,
          lowStockCount,
        },
        barChartData: [],
        donutChartData: [],
        actionItems,
        upcomingLoans: [],
        allStockItems: [],
        notifications,
      });
    }

    // Full Dashboard Payload (all queries run in parallel with lean select projections)
    const dateWindow =
      range.isFiltered && range.start && range.end
        ? { gte: range.start, lte: range.end }
        : undefined;

    const [
      tools,
      inventories,
      activeLoans,
      pendingRequestsCount,
      pendingReturnsCount,
      activeToolUnits,
      notifications,
      periodLoansCount,
      periodReturnsCount,
    ] = await Promise.all([
      prisma.tool.findMany({
        where: dateWindow
          ? {
              status: 'AKTIF',
              OR: [
                { createdAt: dateWindow },
                { updatedAt: dateWindow },
                { loanItems: { some: { loanTransaction: { loanDate: dateWindow } } } },
              ],
            }
          : { status: 'AKTIF' },
        select: {
          id: true,
          code: true,
          name: true,
          location: true,
          unit: true,
          totalStock: true,
          availableStock: true,
          borrowedStock: true,
          repairStock: true,
          scrapStock: true,
          minStock: true,
          category: { select: { name: true } },
        },
        orderBy: { code: 'asc' },
      }),
      prisma.inventory.findMany({
        where: dateWindow
          ? {
              status: 'AKTIF',
              OR: [
                { createdAt: dateWindow },
                { updatedAt: dateWindow },
                { loanItems: { some: { loanTransaction: { loanDate: dateWindow } } } },
              ],
            }
          : { status: 'AKTIF' },
        select: {
          id: true,
          code: true,
          name: true,
          location: true,
          unit: true,
          totalStock: true,
          availableStock: true,
          borrowedStock: true,
          repairStock: true,
          scrapStock: true,
          minStock: true,
          category: { select: { name: true } },
        },
        orderBy: { code: 'asc' },
      }),
      prisma.loanTransaction.findMany({
        where: dateWindow
          ? { status: { not: 'SELESAI' }, loanDate: dateWindow }
          : { status: { not: 'SELESAI' } },
        select: {
          id: true,
          transactionNumber: true,
          loanDate: true,
          expectedReturnDate: true,
          purpose: true,
          employee: {
            select: { id: true, nik: true, name: true, department: true, phone: true },
          },
          items: {
            select: {
              quantity: true,
              status: true,
              tool: { select: { name: true } },
              inventory: { select: { name: true } },
              currentHolder: {
                select: { id: true, nik: true, name: true, department: true, phone: true },
              },
            },
          },
        },
        orderBy: { expectedReturnDate: 'asc' },
      }),
      prisma.loanRequest.count({ where: { status: 'MENUNGGU_ADMIN' } }),
      prisma.returnRequest.count({ where: { status: 'MENUNGGU_VERIFIKASI_ADMIN' } }),
      prisma.toolUnit.findMany({
        where: {
          status: { in: ['TERSEDIA', 'DISIAPKAN', 'DIPINJAM'] },
          tool: { status: 'AKTIF' },
        },
        select: {
          maxLifeMinutes: true,
          remainingLifeMinutes: true,
          tool: { select: { lifeAlertPercent: true } },
        },
      }),
      prisma.notification.findMany({
        where: {
          OR: [{ targetRole: null }, { targetRole: { in: ['ADMIN', 'ALL'] } }],
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      prisma.loanTransaction.count({
        where: dateWindow ? { loanDate: dateWindow } : undefined,
      }),
      prisma.returnTransaction.count({
        where: dateWindow ? { returnDate: dateWindow } : undefined,
      }),
    ]);

    const tSummary = summarizeBucket(tools);
    const iSummary = summarizeBucket(inventories);

    let overdueCount = 0;
    let dueSoonCount = 0;
    for (const loan of activeLoans) {
      const exp = new Date(loan.expectedReturnDate).getTime();
      const diffHours = (exp - now.getTime()) / (1000 * 60 * 60);

      if (diffHours < 0) {
        overdueCount++;
      } else if (diffHours <= 24) {
        dueSoonCount++;
      }
    }

    const allStockItems = [
      ...tools.map((t) => {
        const effectiveMin = t.minStock > 0 ? t.minStock : 0;
        const isLowStock =
          t.totalStock > 0 &&
          (effectiveMin > 0
            ? t.availableStock <= effectiveMin && t.availableStock < t.totalStock
            : t.availableStock === 0);
        return {
          id: t.id,
          code: t.code,
          name: t.name,
          type: 'Tool',
          category: t.category.name,
          location: t.location,
          unit: t.unit,
          totalStock: t.totalStock,
          availableStock: t.availableStock,
          borrowedStock: t.borrowedStock,
          repairStock: t.repairStock,
          scrapStock: t.scrapStock,
          minStock: effectiveMin,
          isLowStock,
        };
      }),
      ...inventories.map((i) => {
        const effectiveMin = i.minStock > 0 ? i.minStock : 0;
        const isLowStock =
          i.totalStock > 0 &&
          (effectiveMin > 0
            ? i.availableStock <= effectiveMin && i.availableStock < i.totalStock
            : i.availableStock === 0);
        return {
          id: i.id,
          code: i.code,
          name: i.name,
          type: 'Inventaris',
          category: i.category.name,
          location: i.location,
          unit: i.unit,
          totalStock: i.totalStock,
          availableStock: i.availableStock,
          borrowedStock: i.borrowedStock,
          repairStock: i.repairStock,
          scrapStock: i.scrapStock,
          minStock: effectiveMin,
          isLowStock,
        };
      }),
    ];

    const lowStockCount = tSummary.lowStock + iSummary.lowStock;

    const categoryStats: Record<string, { name: string; total: number; available: number; borrowed: number }> = {};
    for (const t of tools) {
      const catName = t.category.name;
      if (!categoryStats[catName]) {
        categoryStats[catName] = { name: catName, total: 0, available: 0, borrowed: 0 };
      }
      categoryStats[catName].total += t.totalStock;
      categoryStats[catName].available += t.availableStock;
      categoryStats[catName].borrowed += t.borrowedStock;
    }
    for (const inv of inventories) {
      const catName = inv.category.name;
      if (!categoryStats[catName]) {
        categoryStats[catName] = { name: catName, total: 0, available: 0, borrowed: 0 };
      }
      categoryStats[catName].total += inv.totalStock;
      categoryStats[catName].available += inv.availableStock;
      categoryStats[catName].borrowed += inv.borrowedStock;
    }

    const barChartData = Object.values(categoryStats);

    const totalPhysicalUnits = tSummary.totalUnits + iSummary.totalUnits;
    const totalAvailable = tSummary.available + iSummary.available;
    const totalBorrowed = tSummary.borrowed + iSummary.borrowed;
    const totalRepair = tSummary.repair + iSummary.repair;
    const totalScrap = tSummary.scrap + iSummary.scrap;

    const donutChartData = [
      { name: 'Stok Tersedia', value: totalAvailable, color: '#1E40AF' },
      { name: 'Sedang Dipinjam', value: totalBorrowed, color: '#64748B' },
      { name: 'Dalam Perbaikan', value: totalRepair, color: '#D97706' },
      { name: 'Rusak / Afkir', value: totalScrap, color: '#991B1B' },
    ];

    const criticalLifeCount = countCriticalUnits(activeToolUnits);
    const actionItems = buildActionItems({
      overdueCount,
      pendingRequestsCount,
      pendingReturnsCount,
      criticalLifeCount,
      dueSoonCount,
      lowStockCount,
      totalRepair,
    });

    const upcomingLoans = activeLoans.map((l) => {
      const exp = new Date(l.expectedReturnDate).getTime();
      const diffHours = (exp - now.getTime()) / (1000 * 60 * 60);
      const isOverdue = diffHours < 0;
      const isDueToday = !isOverdue && diffHours <= 24;
      const isDueH1 = !isOverdue && !isDueToday && diffHours <= 48;

      let statusLabel = 'Aman';
      if (isOverdue) statusLabel = 'Terlambat';
      else if (isDueToday) statusLabel = 'Hari Ini';
      else if (isDueH1) statusLabel = 'H-1';

      const activeHolder =
        l.items.find((it) => it.status === 'DIPINJAM' && it.currentHolder && it.currentHolder.id !== l.employee.id)
          ?.currentHolder ||
        l.items.find((it) => it.status === 'DIPINJAM' && it.currentHolder)?.currentHolder ||
        l.employee;

      return {
        id: l.id,
        transactionNumber: l.transactionNumber,
        borrowerName: activeHolder.name,
        borrowerNik: activeHolder.nik,
        borrowerDept: activeHolder.department,
        borrowerPhone: activeHolder.phone,
        loanDate: l.loanDate,
        expectedReturnDate: l.expectedReturnDate,
        purpose: l.purpose,
        itemsCount: l.items.reduce((acc, it) => acc + it.quantity, 0),
        itemsSummary: l.items
          .map((it) => `${it.tool ? it.tool.name : it.inventory?.name} (${it.quantity})`)
          .filter(Boolean)
          .join(', '),
        status: isOverdue ? 'TERLAMBAT' : isDueToday ? 'MENDEKATI_JATUH_TEMPO' : 'DIPINJAM',
        statusLabel,
      };
    });

    return NextResponse.json({
      kpi: {
        totalToolTypes: tSummary.types,
        totalToolUnits: tSummary.totalUnits,
        availableTools: tSummary.available,
        borrowedTools: tSummary.borrowed,
        totalInventoryTypes: iSummary.types,
        totalInventoryUnits: iSummary.totalUnits,
        availableInventories: iSummary.available,
        borrowedInventories: iSummary.borrowed,
        totalPhysicalUnits,
        totalAvailable,
        totalBorrowed,
        activeLoansCount: activeLoans.length,
        overdueLoansCount: overdueCount,
        dueSoonCount,
        lowStockCount,
      },
      barChartData,
      donutChartData,
      actionItems,
      upcomingLoans,
      allStockItems,
      notifications,
      filterMeta: {
        period: range.period,
        startDate: range.startDateStr,
        endDate: range.endDateStr,
        label: range.label,
        periodLoansCount,
        periodReturnsCount,
      },
    });
  } catch (error) {
    console.error('[api/dashboard GET]', error);
    return NextResponse.json({ error: 'Gagal memuat analitik dashboard.' }, { status: 500 });
  }
}
