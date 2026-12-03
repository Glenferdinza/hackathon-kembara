import type { Prisma } from '@prisma/client';
import { backfillToolUnitsIfEmptyTx, generateToolUnitsTx } from '@/lib/tool-units';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';

/**
 * Buku besar stok master data (barang masuk / keluar) + operasi stok yang
 * dipakai bersama oleh API master dan API persetujuan Super Admin.
 * Semua fungsi *Tx wajib dipanggil di dalam prisma.$transaction(...).
 */

export const MAX_UNIT_ADD_PER_EDIT = 500;

export type StockItemType = 'TOOL' | 'INVENTORY';
export type StockMovementSource =
  | 'MASTER_BARU'
  | 'TAMBAH_UNIT'
  | 'EDIT_STOK'
  | 'IMPORT_EXCEL'
  | 'PENGURANGAN_STOK'
  | 'PENGHAPUSAN_ITEM'
  | 'PEMAKAIAN_HABIS_PAKAI';

export interface StockActor {
  id: string | null;
  name: string;
  role: string;
}

export interface StockApprovalRef {
  approvalId: string;
  approvedByName: string;
}

export async function recordStockMovementTx(
  tx: Prisma.TransactionClient,
  input: {
    itemType: StockItemType;
    itemId: string;
    itemCode: string;
    itemName: string;
    source: StockMovementSource;
    stockBefore: number;
    stockAfter: number;
    notes?: string | null;
    actor: StockActor;
    approval?: StockApprovalRef | null;
  }
) {
  const delta = input.stockAfter - input.stockBefore;
  if (delta === 0 && input.source !== 'PENGHAPUSAN_ITEM') return null;
  const note = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, 500) : null;
  return tx.stockMovement.create({
    data: {
      itemType: input.itemType,
      toolId: input.itemType === 'TOOL' ? input.itemId : null,
      inventoryId: input.itemType === 'INVENTORY' ? input.itemId : null,
      itemCode: input.itemCode,
      itemName: input.itemName,
      movementType: delta >= 0 && input.source !== 'PENGHAPUSAN_ITEM' ? 'MASUK' : 'KELUAR',
      source: input.source,
      quantity: Math.abs(delta),
      stockBefore: input.stockBefore,
      stockAfter: input.stockAfter,
      notes: note,
      actorId: input.actor.id,
      actorName: input.actor.name || 'Admin',
      actorRole: input.actor.role,
      approvalId: input.approval?.approvalId ?? null,
      approvedByName: input.approval?.approvedByName ?? null,
    },
  });
}

/**
 * Mengubah total stok Tool (naik = generate unit baru, turun = hapus/nonaktifkan unit TERSEDIA).
 * Melempar Error berawalan VALIDATION:/NOT_FOUND: bila tidak valid.
 */
export async function applyToolTotalStockTx(
  tx: Prisma.TransactionClient,
  toolId: string,
  newTotal: number,
  ctx: { actor: StockActor; source: StockMovementSource; notes?: string | null; approval?: StockApprovalRef | null }
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toolId}))`;
  const tool = await tx.tool.findUnique({ where: { id: toolId } });
  if (!tool) throw new Error('NOT_FOUND:Tool tidak ditemukan.');

  const preparedCount = await tx.toolUnit.count({ where: { toolId, status: 'DISIAPKAN' } });
  const locked = tool.borrowedStock + tool.repairStock + preparedCount;
  if (newTotal < locked) {
    throw new Error(
      `VALIDATION:Total stok tidak boleh kurang dari unit sedang dipinjam/disiapkan/servis (${locked} unit).`
    );
  }
  const diff = newTotal - tool.totalStock;
  if (diff === 0) return { before: tool.totalStock, after: tool.totalStock };
  if (diff > MAX_UNIT_ADD_PER_EDIT) {
    throw new Error(`VALIDATION:Penambahan unit dalam satu kali edit maksimal ${MAX_UNIT_ADD_PER_EDIT} unit.`);
  }

  const available = Math.max(0, newTotal - tool.borrowedStock - tool.repairStock);
  await tx.tool.update({ where: { id: toolId }, data: { totalStock: newTotal, availableStock: available } });

  if (diff > 0 && !tool.isConsumable) {
    await backfillToolUnitsIfEmptyTx(tx, tool);
    await generateToolUnitsTx(tx, {
      toolId: tool.id,
      toolCode: tool.code,
      maxLifeMinutes: tool.maxLifeMinutes,
      count: diff,
      status: 'TERSEDIA',
    });
  } else if (diff < 0 && !tool.isConsumable) {
    const targetTersediaCount = Math.max(0, available - preparedCount);
    const currentTersediaUnits = await tx.toolUnit.findMany({
      where: { toolId, status: 'TERSEDIA' },
      include: {
        _count: { select: { loanItems: true, usageLogs: true, handovers: true, returnRequests: true } },
      },
      orderBy: { unitCode: 'desc' },
    });

    const historyOf = (u: (typeof currentTersediaUnits)[number]) =>
      u._count.loanItems + u._count.usageLogs + u._count.handovers + u._count.returnRequests;

    const excessCount = currentTersediaUnits.length - targetTersediaCount;
    if (excessCount > 0) {
      const prioritized = [...currentTersediaUnits].sort((a, b) => {
        if ((historyOf(a) === 0) !== (historyOf(b) === 0)) return historyOf(a) === 0 ? -1 : 1;
        return b.unitCode.localeCompare(a.unitCode);
      });
      const toRemove = prioritized.slice(0, excessCount);
      const deleteIds = toRemove.filter((u) => historyOf(u) === 0).map((u) => u.id);
      const deactivateIds = toRemove.filter((u) => historyOf(u) > 0).map((u) => u.id);
      if (deleteIds.length > 0) {
        await tx.toolUnit.deleteMany({ where: { id: { in: deleteIds }, status: 'TERSEDIA' } });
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

  await recordStockMovementTx(tx, {
    itemType: 'TOOL',
    itemId: tool.id,
    itemCode: tool.code,
    itemName: tool.name,
    source: ctx.source,
    stockBefore: tool.totalStock,
    stockAfter: newTotal,
    notes: ctx.notes,
    actor: ctx.actor,
    approval: ctx.approval,
  });

  return { before: tool.totalStock, after: newTotal };
}

/** Validasi + eksekusi hapus Tool (hard delete bila tanpa histori, selain itu soft delete). */
export async function deleteToolTx(
  tx: Prisma.TransactionClient,
  toolId: string,
  ctx: { actor: StockActor; notes?: string | null; approval?: StockApprovalRef | null; dryRun?: boolean }
): Promise<{ status: 200 | 400 | 404; message?: string; error?: string; code?: string; name?: string; stock?: number }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${toolId}))`;

  const tool = await tx.tool.findUnique({
    where: { id: toolId },
    include: {
      loanItems: { take: 1, select: { id: true } },
      requestItems: { take: 1, select: { id: true } },
    },
  });
  if (!tool) return { status: 404, error: 'Tool tidak ditemukan.' };

  const [activeUnitCount, activeReqCount, usageLogCount] = await Promise.all([
    tx.toolUnit.count({
      where: { toolId, status: { in: ['DIPINJAM', 'DISIAPKAN', 'PERLU_ASAH', 'RUSAK'] } },
    }),
    tx.loanRequestItem.count({
      where: { toolId, loanRequest: { status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } } },
    }),
    tx.toolUsageLog.count({ where: { toolUnit: { toolId } } }),
  ]);

  if (
    tool.totalStock > 0 ||
    tool.availableStock > 0 ||
    tool.borrowedStock > 0 ||
    tool.repairStock > 0 ||
    activeUnitCount > 0 ||
    activeReqCount > 0
  ) {
    return {
      status: 400,
      error: `Data alat ${tool.code} tidak dapat dihapus atau dinonaktifkan selama masih ada stok barang (${tool.totalStock} ${tool.unit}), unit dipinjam, disiapkan pada request aktif, atau dalam servis. Kosongkan stok menjadi 0 terlebih dahulu.`,
    };
  }
  if (ctx.dryRun) return { status: 200, code: tool.code, name: tool.name, stock: tool.totalStock };

  const actorRef = ctx.actor;
  const hasHistory = tool.loanItems.length > 0 || tool.requestItems.length > 0 || usageLogCount > 0;

  await recordStockMovementTx(tx, {
    itemType: 'TOOL',
    itemId: tool.id,
    itemCode: tool.code,
    itemName: tool.name,
    source: 'PENGHAPUSAN_ITEM',
    stockBefore: tool.totalStock,
    stockAfter: 0,
    notes: ctx.notes,
    actor: actorRef,
    approval: ctx.approval,
  });

  if (hasHistory) {
    await tx.tool.update({ where: { id: toolId }, data: { status: 'NONAKTIF' } });
    await tx.toolUnit.updateMany({ where: { toolId, status: 'TERSEDIA' }, data: { status: 'NONAKTIF' } });
    await tx.auditLog.create({
      data: {
        action: 'SOFT_DELETE_TOOL',
        adminId: actorRef.id,
        adminName: actorRef.name || 'Admin',
        details: `Menonaktifkan tool ${tool.code} karena memiliki histori transaksi${
          ctx.approval ? ` (persetujuan ${ctx.approval.approvedByName})` : ''
        }`,
      },
    });
    return {
      status: 200,
      code: tool.code,
      name: tool.name,
      message: 'Tool dinonaktifkan (soft delete) karena memiliki histori transaksi/penggunaan.',
    };
  }

  await tx.tool.delete({ where: { id: toolId } });
  await tx.auditLog.create({
    data: {
      action: 'DELETE_TOOL',
      adminId: actorRef.id,
      adminName: actorRef.name || 'Admin',
      details: `Menghapus master tool: ${tool.code}${ctx.approval ? ` (persetujuan ${ctx.approval.approvedByName})` : ''}`,
    },
  });
  return { status: 200, code: tool.code, name: tool.name, message: 'Tool berhasil dihapus permanen.' };
}

async function inventoryReservedQtyTx(tx: Prisma.TransactionClient, inventoryId: string) {
  const reservedAgg = await tx.loanRequestItem.aggregate({
    where: { itemType: 'INVENTORY', inventoryId, loanRequest: { status: 'SIAP_DIAMBIL' } },
    _sum: { requestedQty: true },
  });
  return reservedAgg._sum.requestedQty || 0;
}

export async function applyInventoryTotalStockTx(
  tx: Prisma.TransactionClient,
  inventoryId: string,
  newTotal: number,
  ctx: { actor: StockActor; source: StockMovementSource; notes?: string | null; approval?: StockApprovalRef | null }
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${inventoryId}))`;
  const inv = await tx.inventory.findUnique({ where: { id: inventoryId } });
  if (!inv) throw new Error('NOT_FOUND:Inventaris tidak ditemukan.');

  const reservedQty = await inventoryReservedQtyTx(tx, inventoryId);
  const locked = inv.borrowedStock + inv.repairStock + reservedQty;
  if (newTotal < locked) {
    throw new Error(
      `VALIDATION:Total stok tidak boleh kurang dari jumlah sedang dipinjam/disiapkan/servis (${locked} unit).`
    );
  }
  if (newTotal === inv.totalStock) return { before: inv.totalStock, after: inv.totalStock };

  await tx.inventory.update({
    where: { id: inventoryId },
    data: {
      totalStock: newTotal,
      availableStock: Math.max(0, newTotal - inv.borrowedStock - inv.repairStock),
    },
  });

  await recordStockMovementTx(tx, {
    itemType: 'INVENTORY',
    itemId: inv.id,
    itemCode: inv.code,
    itemName: inv.name,
    source: ctx.source,
    stockBefore: inv.totalStock,
    stockAfter: newTotal,
    notes: ctx.notes,
    actor: ctx.actor,
    approval: ctx.approval,
  });
  return { before: inv.totalStock, after: newTotal };
}

export async function deleteInventoryTx(
  tx: Prisma.TransactionClient,
  inventoryId: string,
  ctx: { actor: StockActor; notes?: string | null; approval?: StockApprovalRef | null; dryRun?: boolean }
): Promise<{ status: 200 | 400 | 404; message?: string; error?: string; code?: string; name?: string; stock?: number }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${inventoryId}))`;

  const inventory = await tx.inventory.findUnique({
    where: { id: inventoryId },
    include: {
      loanItems: { take: 1, select: { id: true } },
      requestItems: { take: 1, select: { id: true } },
    },
  });
  if (!inventory) return { status: 404, error: 'Inventaris tidak ditemukan.' };

  const activeReqCount = await tx.loanRequestItem.count({
    where: {
      itemType: 'INVENTORY',
      inventoryId,
      loanRequest: { status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } },
    },
  });

  if (
    inventory.totalStock > 0 ||
    inventory.availableStock > 0 ||
    inventory.borrowedStock > 0 ||
    inventory.repairStock > 0 ||
    activeReqCount > 0
  ) {
    return {
      status: 400,
      error: `Data inventaris ${inventory.code} tidak dapat dihapus atau dinonaktifkan selama masih ada stok barang (${inventory.totalStock} ${inventory.unit}), unit dipinjam, disiapkan pada request aktif, atau dalam perbaikan. Kosongkan stok menjadi 0 terlebih dahulu.`,
    };
  }
  if (ctx.dryRun) {
    return { status: 200, code: inventory.code, name: inventory.name, stock: inventory.totalStock };
  }

  const actorRef = ctx.actor;
  const hasHistory = inventory.loanItems.length > 0 || inventory.requestItems.length > 0;

  await recordStockMovementTx(tx, {
    itemType: 'INVENTORY',
    itemId: inventory.id,
    itemCode: inventory.code,
    itemName: inventory.name,
    source: 'PENGHAPUSAN_ITEM',
    stockBefore: inventory.totalStock,
    stockAfter: 0,
    notes: ctx.notes,
    actor: actorRef,
    approval: ctx.approval,
  });

  if (hasHistory) {
    await tx.inventory.update({ where: { id: inventoryId }, data: { status: 'NONAKTIF' } });
    await tx.auditLog.create({
      data: {
        action: 'SOFT_DELETE_INVENTARIS',
        adminId: actorRef.id,
        adminName: actorRef.name || 'Admin',
        details: `Menonaktifkan inventaris ${inventory.code} karena memiliki histori peminjaman${
          ctx.approval ? ` (persetujuan ${ctx.approval.approvedByName})` : ''
        }`,
      },
    });
    return {
      status: 200,
      code: inventory.code,
      name: inventory.name,
      message: 'Inventaris dinonaktifkan (soft delete) karena memiliki histori peminjaman.',
    };
  }

  await tx.inventory.delete({ where: { id: inventoryId } });
  await tx.auditLog.create({
    data: {
      action: 'DELETE_INVENTARIS',
      adminId: actorRef.id,
      adminName: actorRef.name || 'Admin',
      details: `Menghapus master inventaris: ${inventory.code}${
        ctx.approval ? ` (persetujuan ${ctx.approval.approvedByName})` : ''
      }`,
    },
  });
  return { status: 200, code: inventory.code, name: inventory.name, message: 'Inventaris berhasil dihapus permanen.' };
}

/**
 * Toolman (bukan Admin) mengajukan pengurangan / penghapusan stok.
 * Menolak bila sudah ada pengajuan menunggu untuk item yang sama.
 */
export async function createStockApprovalTx(
  tx: Prisma.TransactionClient,
  input: {
    itemType: StockItemType;
    itemId: string;
    itemCode: string;
    itemName: string;
    requestType: 'KURANGI_STOK' | 'HAPUS_ITEM';
    currentStock: number;
    targetStock?: number | null;
    reason: string;
    actor: StockActor;
  }
) {
  const itemFilter = input.itemType === 'TOOL' ? { toolId: input.itemId } : { inventoryId: input.itemId };
  const existing = await tx.stockApproval.findFirst({
    where: { ...itemFilter, status: 'MENUNGGU_SUPER_ADMIN' },
    select: { requestNumber: true },
  });
  if (existing) {
    throw new Error(
      `VALIDATION:Item ini masih memiliki pengajuan menunggu persetujuan Admin (${existing.requestNumber}).`
    );
  }

  const requestNumber = await nextSequentialDocNumberTx(tx, 'APV');
  const approval = await tx.stockApproval.create({
    data: {
      requestNumber,
      itemType: input.itemType,
      ...itemFilter,
      itemCode: input.itemCode,
      itemName: input.itemName,
      requestType: input.requestType,
      currentStock: input.currentStock,
      targetStock: input.requestType === 'KURANGI_STOK' ? input.targetStock ?? null : null,
      reason: input.reason.trim().slice(0, 500) || 'Tanpa keterangan',
      requestedById: input.actor.id || '',
      requestedByName: input.actor.name || 'Admin',
    },
  });

  const actionLabel =
    input.requestType === 'HAPUS_ITEM'
      ? `penghapusan ${input.itemCode}`
      : `pengurangan stok ${input.itemCode} dari ${input.currentStock} menjadi ${input.targetStock}`;

  await tx.notification.create({
    data: {
      title: 'Persetujuan Stok Menunggu Admin',
      message: `${input.actor.name} mengajukan ${actionLabel} (${requestNumber}).`,
      type: 'STOCK',
      targetRole: 'ADMIN',
      link: '/stock-control',
    },
  });
  await tx.auditLog.create({
    data: {
      action: 'AJUKAN_PERSETUJUAN_STOK',
      adminId: input.actor.id,
      adminName: input.actor.name || 'Admin',
      details: `Mengajukan ${actionLabel} (${requestNumber}). Alasan: ${approval.reason}`,
    },
  });
  return approval;
}

export function parseStockNote(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null;
}
