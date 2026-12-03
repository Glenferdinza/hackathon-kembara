import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';

type StockBucket = 'AVAILABLE' | 'REPAIR' | 'SCRAP';

async function findUnitStatusBlocker(
  tx: Prisma.TransactionClient,
  unit: { id: string; unitCode: string; status: string },
  returnDate: Date,
  returnTransactionId: string,
  allowActiveLoanStatus: boolean
): Promise<string | null> {
  if (!allowActiveLoanStatus && (unit.status === 'DIPINJAM' || unit.status === 'DISIAPKAN')) {
    return `Unit ${unit.unitCode} saat ini berstatus ${unit.status} pada transaksi lain sehingga status/kondisinya tidak dapat diubah.`;
  }

  const newerLifecycleLog = await tx.toolUsageLog.findFirst({
    where: {
      toolUnitId: unit.id,
      createdAt: { gt: returnDate },
      actionType: { in: ['RESHARPEN', 'RETURN'] },
      OR: [
        { returnTransactionId: null },
        { returnTransactionId: { not: returnTransactionId } },
      ],
    },
    select: { id: true, actionType: true },
  });

  if (newerLifecycleLog) {
    return `Unit ${unit.unitCode} sudah memiliki aktivitas ${newerLifecycleLog.actionType} yang lebih baru sehingga status unit tidak dapat ditimpa.`;
  }

  return null;
}

function classifyBucket(cond: string): StockBucket {
  const upper = cond.toUpperCase();
  if (upper === 'BAIK') return 'AVAILABLE';
  if (upper === 'PERLU_ASAH' || upper === 'AUS' || upper === 'RUSAK' || upper === 'PERBAIKAN') {
    return 'REPAIR';
  }
  return 'SCRAP';
}

function unitStatusFromCondition(cond: string): string {
  const upper = cond.toUpperCase();
  if (upper === 'BAIK') return 'TERSEDIA';
  if (upper === 'PERLU_ASAH' || upper === 'AUS') return 'PERLU_ASAH';
  if (upper === 'RUSAK' || upper === 'PERBAIKAN') return 'RUSAK';
  return 'HILANG';
}

function extractConditionFromLogNotes(notes?: string | null): string | null {
  if (!notes) return null;
  const match = notes.match(/\((BAIK|PERLU_ASAH|AUS|RUSAK|PERBAIKAN|HILANG)\)/i);
  return match ? match[1].toUpperCase() : null;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Hanya Toolman / Admin yang dapat mengoreksi pengembalian.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json();
    const {
      condition,
      quantity,
      usedMinutes,
      startTime,
      endTime,
      usageStartAt,
      usageEndAt,
      isUnused,
      notes,
      editReason,
    } = body;

    const cleanReason = typeof editReason === 'string' ? editReason.trim() : '';
    if (!cleanReason) {
      return NextResponse.json(
        { error: 'Alasan koreksi wajib diisi oleh Admin untuk pencatatan Audit Log.' },
        { status: 400 }
      );
    }

    const validConditions = ['BAIK', 'PERLU_ASAH', 'RUSAK', 'HILANG'];
    const targetCondition =
      condition && validConditions.includes(String(condition).toUpperCase())
        ? String(condition).toUpperCase()
        : undefined;

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const ret = await tx.returnTransaction.findUnique({
        where: { id },
        include: {
          loanTransaction: {
            include: {
              employee: true,
              items: {
                include: { tool: true, inventory: true, toolUnit: true },
              },
              returns: {
                select: { id: true, condition: true, notes: true },
              },
              returnRequests: {
                where: { returnTransactionId: id },
                select: { id: true, loanItemId: true, quantity: true, condition: true },
              },
            },
          },
          usageLogs: {
            include: { toolUnit: true },
          },
        },
      });

      if (!ret) {
        throw new Error('Transaksi pengembalian tidak ditemukan.');
      }

      const lockCatalogIds = Array.from(
        new Set([
          ret.loanTransactionId,
          ...ret.loanTransaction.items.map((it) => it.inventoryId || it.toolId || '').filter(Boolean),
        ])
      ).sort();
      for (const lockId of lockCatalogIds) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockId}))`;
      }

      const nextCondition = targetCondition || ret.condition;
      const nextQty =
        quantity !== undefined ? parseInt(String(quantity), 10) : ret.quantity;
      if (isNaN(nextQty) || nextQty <= 0) {
        throw new Error('Jumlah unit pengembalian minimal 1.');
      }

      const parsedUsage = resolveUsageWindowInput({
        isUnused: isUnused !== undefined ? Boolean(isUnused) : ret.isUnused && usedMinutes === undefined && !startTime && !endTime,
        startTime,
        endTime,
        usageStartAt: usageStartAt !== undefined ? usageStartAt : (!startTime && !endTime && usedMinutes === undefined ? ret.usageStartAt : null),
        usageEndAt: usageEndAt !== undefined ? usageEndAt : (!startTime && !endTime && usedMinutes === undefined ? ret.usageEndAt : null),
        usedMinutes: usedMinutes !== undefined ? usedMinutes : ret.usedMinutes,
        referenceDate: ret.returnDate,
      });

      if (parsedUsage.error) {
        throw new Error(parsedUsage.error);
      }

      const conditionChanged = ret.condition.toUpperCase() !== nextCondition;
      const oldBucket = classifyBucket(ret.condition);
      const newBucket = classifyBucket(nextCondition);
      const qtyDelta = nextQty - ret.quantity;

      // Cari item yang terpengaruh
      const linkedLogItemIds = ret.usageLogs
        .map((l) => l.loanItemId)
        .filter((v): v is string => Boolean(v));
      const linkedReqItemIds = ret.loanTransaction.returnRequests
        .map((r) => r.loanItemId)
        .filter((v): v is string => Boolean(v));
      const explicitItemIdSet = new Set([...linkedLogItemIds, ...linkedReqItemIds]);
      const isOnlyReturnOnLoan = ret.loanTransaction.returns.length === 1;

      const affectedItems =
        isOnlyReturnOnLoan
          ? ret.loanTransaction.items.filter(
              (i) => i.returnedQuantity > 0 || explicitItemIdSet.has(i.id)
            )
          : explicitItemIdSet.size > 0
          ? ret.loanTransaction.items.filter((i) => explicitItemIdSet.has(i.id))
          : ret.loanTransaction.items.length === 1
          ? ret.loanTransaction.items
          : [];

      if (affectedItems.length === 0 && (oldBucket !== newBucket || qtyDelta !== 0)) {
        throw new Error(
          'Pengembalian multi-item lama tanpa tautan item log hanya dapat dikoreksi catatannya.'
        );
      }

      if (affectedItems.length > 1 && qtyDelta !== 0) {
        throw new Error(
          'Perubahan kuantitas pada pengembalian gabungan multi-item tidak didukung; koreksi kondisi atau waktu pakai saja.'
        );
      }

      // 1. Update stok & LoanItem untuk setiap item terkait
      if (affectedItems.length === 1) {
        const targetItem = affectedItems[0];
        const nextItemReturnedQty = targetItem.returnedQuantity + qtyDelta;
        if (nextItemReturnedQty < 0 || nextItemReturnedQty > targetItem.quantity) {
          throw new Error(
            `Kuantitas pengembalian melebihi batas pinjaman item (maks ${targetItem.quantity}).`
          );
        }

        if (targetItem.itemType === 'TOOL' && targetItem.toolId) {
          if (targetItem.toolUnit) {
            const blocker = await findUnitStatusBlocker(
              tx,
              targetItem.toolUnit,
              ret.returnDate,
              ret.id,
              targetItem.returnedQuantity < targetItem.quantity
            );
            if (blocker && (ret.condition.toUpperCase() !== nextCondition || qtyDelta !== 0)) {
              throw new Error(blocker);
            }
          }
          const tool = await tx.tool.findUnique({ where: { id: targetItem.toolId } });
          if (!tool) throw new Error('Master Tool tidak ditemukan.');

          let avail = tool.availableStock;
          let repair = tool.repairStock;
          let scrap = tool.scrapStock;
          let total = tool.totalStock;
          const borrowed = Math.max(0, tool.borrowedStock - qtyDelta);

          // Reverse old
          if (oldBucket === 'AVAILABLE') {
            if (avail < ret.quantity) {
              throw new Error('Stok tersedia saat ini lebih kecil dari kuantitas pengembalian yang akan dikoreksi.');
            }
            avail -= ret.quantity;
          } else if (oldBucket === 'REPAIR') {
            if (repair < ret.quantity) {
              throw new Error(
                `Unit pada pengembalian ini sudah selesai diasah/diperbaiki sehingga kondisi tidak dapat diubah dari ${ret.condition}.`
              );
            }
            repair -= ret.quantity;
          } else {
            if (scrap < ret.quantity) {
              throw new Error('Stok afkir/hilang lebih kecil dari kuantitas pengembalian.');
            }
            scrap -= ret.quantity;
            total += ret.quantity;
          }

          // Apply new
          if (newBucket === 'AVAILABLE') avail += nextQty;
          else if (newBucket === 'REPAIR') repair += nextQty;
          else {
            scrap += nextQty;
            total = Math.max(0, total - nextQty);
          }

          await tx.tool.update({
            where: { id: tool.id },
            data: {
              availableStock: avail,
              repairStock: repair,
              scrapStock: scrap,
              totalStock: total,
              borrowedStock: borrowed,
              condition: repair > 0 ? 'PERAWATAN' : 'BAIK',
            },
          });
        } else if (targetItem.itemType === 'INVENTORY' && targetItem.inventoryId) {
          const inv = await tx.inventory.findUnique({ where: { id: targetItem.inventoryId } });
          if (!inv) throw new Error('Master Inventaris tidak ditemukan.');

          let avail = inv.availableStock;
          let repair = inv.repairStock;
          let scrap = inv.scrapStock;
          let total = inv.totalStock;
          const borrowed = Math.max(0, inv.borrowedStock - qtyDelta);

          if (oldBucket === 'AVAILABLE') {
            if (avail < ret.quantity) {
              throw new Error('Stok tersedia inventaris lebih kecil dari kuantitas pengembalian.');
            }
            avail -= ret.quantity;
          } else if (oldBucket === 'REPAIR') {
            if (repair < ret.quantity) {
              throw new Error(
                `Inventaris pada pengembalian ini sudah selesai diperbaiki sehingga kondisi tidak dapat diubah dari ${ret.condition}.`
              );
            }
            repair -= ret.quantity;
          } else {
            if (scrap < ret.quantity) {
              throw new Error('Stok afkir inventaris lebih kecil dari kuantitas pengembalian.');
            }
            scrap -= ret.quantity;
            total += ret.quantity;
          }

          if (newBucket === 'AVAILABLE') avail += nextQty;
          else if (newBucket === 'REPAIR') repair += nextQty;
          else {
            scrap += nextQty;
            total = Math.max(0, total - nextQty);
          }

          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              availableStock: avail,
              repairStock: repair,
              scrapStock: scrap,
              totalStock: total,
              borrowedStock: borrowed,
              condition: repair > 0 ? 'PERAWATAN' : 'BAIK',
            },
          });
        }

        const isItemComplete = nextItemReturnedQty >= targetItem.quantity;
        await tx.loanItem.update({
          where: { id: targetItem.id },
          data: {
            returnedQuantity: nextItemReturnedQty,
            status: isItemComplete
              ? nextCondition === 'BAIK'
                ? 'SELESAI'
                : nextCondition === 'PERLU_ASAH'
                ? 'PERLU_ASAH'
                : nextCondition === 'HILANG'
                ? 'HILANG'
                : 'RUSAK'
              : 'DIPINJAM',
          },
        });
      } else if (affectedItems.length > 1 && conditionChanged) {
        // Koreksi multi-item hanya berjalan jika kondisi transaksi induk benar-benar diubah
        const reqByLoanItemId = new Map(
          ret.loanTransaction.returnRequests.map((r) => [r.loanItemId, r])
        );
        const logByLoanItemId = new Map(
          ret.usageLogs
            .filter((l): l is typeof l & { loanItemId: string } => Boolean(l.loanItemId))
            .map((l) => [l.loanItemId, l])
        );

        const hasExplicitHilangElsewhere =
          affectedItems.some((other) => {
            const oLog = logByLoanItemId.get(other.id);
            const oReq = reqByLoanItemId.get(other.id);
            return (
              extractConditionFromLogNotes(oLog?.notes) === 'HILANG' ||
              other.toolUnit?.status === 'HILANG' ||
              oReq?.condition === 'HILANG' ||
              other.status === 'HILANG'
            );
          });

        for (const item of affectedItems) {
          const itemLog = logByLoanItemId.get(item.id);
          const itemReq = reqByLoanItemId.get(item.id);

          const condFromNotes = extractConditionFromLogNotes(itemLog?.notes);
          const condFromUnit =
            item.toolUnit && item.toolUnit.status !== 'DIPINJAM'
              ? item.toolUnit.status === 'TERSEDIA'
                ? 'BAIK'
                : item.toolUnit.status
              : null;
          const condFromItemStatus =
            item.status === 'SELESAI'
              ? 'BAIK'
              : item.status === 'PERLU_ASAH'
              ? 'PERLU_ASAH'
              : item.status === 'HILANG'
              ? 'HILANG'
              : item.status === 'RUSAK'
              ? ret.condition === 'HILANG' && !hasExplicitHilangElsewhere
                ? 'HILANG'
                : 'RUSAK'
              : null;

          const itemOldCond =
            condFromNotes || itemReq?.condition || condFromUnit || condFromItemStatus || ret.condition;
          const itemOldBucket = classifyBucket(itemOldCond);

          const itemQty =
            item.itemType === 'TOOL' && item.toolUnitId
              ? 1
              : itemReq?.quantity && itemReq.quantity > 0
              ? itemReq.quantity
              : isOnlyReturnOnLoan && item.returnedQuantity > 0
              ? item.returnedQuantity
              : Math.max(1, Math.min(item.returnedQuantity || item.quantity, ret.quantity));

          if (item.itemType === 'TOOL' && item.toolUnit) {
            const blocker = await findUnitStatusBlocker(
              tx,
              item.toolUnit,
              ret.returnDate,
              ret.id,
              item.returnedQuantity < item.quantity
            );
            if (blocker && itemOldCond !== nextCondition) {
              throw new Error(blocker);
            }
          }

          if (itemOldBucket !== newBucket) {
            if (item.itemType === 'TOOL' && item.toolId) {
              const tool = await tx.tool.findUnique({ where: { id: item.toolId } });
              if (!tool) continue;
              let avail = tool.availableStock;
              let repair = tool.repairStock;
              let scrap = tool.scrapStock;
              let total = tool.totalStock;

              if (itemOldBucket === 'AVAILABLE') {
                if (avail < itemQty) {
                  throw new Error(`Stok tersedia ${tool.code} tidak mencukupi untuk koreksi.`);
                }
                avail -= itemQty;
              } else if (itemOldBucket === 'REPAIR') {
                if (repair < itemQty) {
                  throw new Error(
                    `Unit ${tool.code} sudah selesai diasah/diperbaiki sehingga tidak dapat diubah dari ${itemOldCond}.`
                  );
                }
                repair -= itemQty;
              } else {
                if (scrap < itemQty) {
                  throw new Error(`Stok afkir ${tool.code} tidak mencukupi untuk koreksi.`);
                }
                scrap -= itemQty;
                total += itemQty;
              }

              if (newBucket === 'AVAILABLE') avail += itemQty;
              else if (newBucket === 'REPAIR') repair += itemQty;
              else {
                scrap += itemQty;
                total = Math.max(0, total - itemQty);
              }

              await tx.tool.update({
                where: { id: tool.id },
                data: {
                  availableStock: avail,
                  repairStock: repair,
                  scrapStock: scrap,
                  totalStock: total,
                  condition: repair > 0 ? 'PERAWATAN' : 'BAIK',
                },
              });
            } else if (item.itemType === 'INVENTORY' && item.inventoryId) {
              const inv = await tx.inventory.findUnique({ where: { id: item.inventoryId } });
              if (!inv) continue;
              let avail = inv.availableStock;
              let repair = inv.repairStock;
              let scrap = inv.scrapStock;
              let total = inv.totalStock;

              if (itemOldBucket === 'AVAILABLE') {
                if (avail < itemQty) {
                  throw new Error(`Stok tersedia ${inv.code} tidak mencukupi untuk koreksi.`);
                }
                avail -= itemQty;
              } else if (itemOldBucket === 'REPAIR') {
                if (repair < itemQty) {
                  throw new Error(
                    `Inventaris ${inv.code} sudah selesai diperbaiki sehingga tidak dapat diubah dari ${itemOldCond}.`
                  );
                }
                repair -= itemQty;
              } else {
                if (scrap < itemQty) {
                  throw new Error(`Stok afkir ${inv.code} tidak mencukupi untuk koreksi.`);
                }
                scrap -= itemQty;
                total += itemQty;
              }

              if (newBucket === 'AVAILABLE') avail += itemQty;
              else if (newBucket === 'REPAIR') repair += itemQty;
              else {
                scrap += itemQty;
                total = Math.max(0, total - itemQty);
              }

              await tx.inventory.update({
                where: { id: inv.id },
                data: {
                  availableStock: avail,
                  repairStock: repair,
                  scrapStock: scrap,
                  totalStock: total,
                  condition: repair > 0 ? 'PERAWATAN' : 'BAIK',
                },
              });
            }
          }

          const isComplete = item.returnedQuantity >= item.quantity;
          await tx.loanItem.update({
            where: { id: item.id },
            data: {
              status: isComplete
                ? nextCondition === 'BAIK'
                  ? 'SELESAI'
                  : nextCondition === 'PERLU_ASAH'
                  ? 'PERLU_ASAH'
                  : nextCondition === 'HILANG'
                  ? 'HILANG'
                  : 'RUSAK'
                : 'DIPINJAM',
            },
          });
        }
      }

      // 2. Rekalkulasi umur unit & update ToolUsageLog
      const itemByUnitId = new Map(
        affectedItems
          .filter((item): item is typeof item & { toolUnitId: string } => Boolean(item.toolUnitId))
          .map((item) => [item.toolUnitId, item])
      );
      const updatedUnitIds = new Set<string>();
      if (ret.usageLogs.length > 1) {
        if (parsedUsage.usedMinutes !== ret.usedMinutes) {
          throw new Error(
            'Pengembalian gabungan beberapa unit tool hanya dapat dikoreksi kondisi atau catatannya agar umur masing-masing unit tidak tercampur.'
          );
        }
        for (const log of ret.usageLogs) {
          const linkedItem = itemByUnitId.get(log.toolUnit.id);
          const blocker = await findUnitStatusBlocker(
            tx,
            log.toolUnit,
            ret.returnDate,
            ret.id,
            Boolean(linkedItem && linkedItem.returnedQuantity < linkedItem.quantity)
          );
          if (!blocker) {
            await tx.toolUnit.update({
              where: { id: log.toolUnit.id },
              data: { status: unitStatusFromCondition(nextCondition) },
            });
          } else if (ret.condition.toUpperCase() !== nextCondition) {
            throw new Error(blocker);
          }
          updatedUnitIds.add(log.toolUnit.id);
          await tx.toolUsageLog.update({
            where: { id: log.id },
            data: { notes: `Koreksi Admin (${nextCondition}): ${cleanReason}` },
          });
        }
      } else if (ret.usageLogs.length === 1) {
        const log = ret.usageLogs[0];
        const unit = log.toolUnit;
        const usageChanged = parsedUsage.usedMinutes !== log.usedMinutes;
        if (affectedItems.length > 1 && usageChanged) {
          throw new Error(
            'Pengembalian gabungan beberapa item hanya dapat dikoreksi kondisi atau catatannya agar durasi unit tool tidak tercampur.'
          );
        }
        const diffUsed = parsedUsage.usedMinutes - log.usedMinutes;
        const nextUnitUsed = Math.max(0, unit.usedLifeMinutes + diffUsed);
        const maxCap = unit.maxLifeMinutes > 0 ? unit.maxLifeMinutes : 0;
        const nextUnitRem = Math.min(maxCap, unit.remainingLifeMinutes - diffUsed);
        const isPartialSingle =
          affectedItems.length === 1 && affectedItems[0].returnedQuantity + qtyDelta < affectedItems[0].quantity;
        const nextUnitStatus = isPartialSingle
          ? 'DIPINJAM'
          : unitStatusFromCondition(nextCondition);
        const blocker = await findUnitStatusBlocker(
          tx,
          unit,
          ret.returnDate,
          ret.id,
          affectedItems.length === 1 && affectedItems[0].returnedQuantity < affectedItems[0].quantity
        );
        if (blocker && (conditionChanged || qtyDelta !== 0 || usageChanged)) {
          throw new Error(blocker);
        }

        if (!blocker) {
          await tx.toolUnit.update({
            where: { id: unit.id },
            data: {
              usedLifeMinutes: nextUnitUsed,
              remainingLifeMinutes: nextUnitRem,
              status: nextUnitStatus,
            },
          });
        }
        updatedUnitIds.add(unit.id);

        await tx.toolUsageLog.update({
          where: { id: log.id },
          data: {
            usedMinutes: parsedUsage.usedMinutes,
            remainingAfter: !blocker ? nextUnitRem : log.remainingAfter,
            usageStartAt: parsedUsage.usageStartAt,
            usageEndAt: parsedUsage.usageEndAt,
            isUnused: parsedUsage.isUnused,
            notes: `Koreksi Admin (${nextCondition}): ${cleanReason}`,
          },
        });
      } else if (affectedItems.length === 1 && affectedItems[0].toolUnitId) {
        const unit = await tx.toolUnit.findUnique({ where: { id: affectedItems[0].toolUnitId } });
        if (unit) {
          const usageChanged = parsedUsage.usedMinutes !== ret.usedMinutes;
          const diffUsed = parsedUsage.usedMinutes - ret.usedMinutes;
          const nextUnitUsed = Math.max(0, unit.usedLifeMinutes + diffUsed);
          const maxCap = unit.maxLifeMinutes > 0 ? unit.maxLifeMinutes : 0;
          const nextUnitRem = Math.min(maxCap, unit.remainingLifeMinutes - diffUsed);
          const isPartialSingle =
            affectedItems[0].returnedQuantity + qtyDelta < affectedItems[0].quantity;
          const blocker = await findUnitStatusBlocker(
            tx,
            unit,
            ret.returnDate,
            ret.id,
            affectedItems[0].returnedQuantity < affectedItems[0].quantity
          );
          if (blocker && (conditionChanged || qtyDelta !== 0 || usageChanged)) {
            throw new Error(blocker);
          }

          if (!blocker) {
            await tx.toolUnit.update({
              where: { id: unit.id },
              data: {
                usedLifeMinutes: nextUnitUsed,
                remainingLifeMinutes: nextUnitRem,
                status: isPartialSingle ? 'DIPINJAM' : unitStatusFromCondition(nextCondition),
              },
            });
          }
          updatedUnitIds.add(unit.id);
          await tx.toolUsageLog.create({
            data: {
              toolUnitId: unit.id,
              employeeId: affectedItems[0].currentHolderId || ret.loanTransaction.employeeId,
              loanTransactionId: ret.loanTransactionId,
              loanItemId: affectedItems[0].id,
              returnTransactionId: ret.id,
              usedMinutes: parsedUsage.usedMinutes,
              remainingAfter: !blocker ? nextUnitRem : unit.remainingLifeMinutes,
              usageStartAt: parsedUsage.usageStartAt,
              usageEndAt: parsedUsage.usageEndAt,
              isUnused: parsedUsage.isUnused,
              trackingSource: 'MANUAL',
              actionType: 'RETURN',
              notes: `Koreksi Admin (${nextCondition}): ${cleanReason}`,
            },
          });
        }
      }

      if (affectedItems.length > 1 && conditionChanged) {
        for (const item of affectedItems) {
          if (item.itemType === 'TOOL' && item.toolUnitId && !updatedUnitIds.has(item.toolUnitId)) {
            const unit = item.toolUnit ?? (await tx.toolUnit.findUnique({ where: { id: item.toolUnitId } }));
            if (!unit) continue;
            const blocker = await findUnitStatusBlocker(
              tx,
              unit,
              ret.returnDate,
              ret.id,
              item.returnedQuantity < item.quantity
            );
            if (!blocker) {
              await tx.toolUnit.update({
                where: { id: item.toolUnitId },
                data: { status: unitStatusFromCondition(nextCondition) },
              });
            } else if (ret.condition.toUpperCase() !== nextCondition) {
              throw new Error(blocker);
            }
            updatedUnitIds.add(item.toolUnitId);
          }
        }
      }

      // 3. Sinkronkan status LoanTransaction (bisa terbuka kembali jika qty dikurangi)
      const latestLoanItems = await tx.loanItem.findMany({
        where: { loanTransactionId: ret.loanTransactionId },
      });
      const allDone = latestLoanItems.every((i) => i.returnedQuantity >= i.quantity);
      await tx.loanTransaction.update({
        where: { id: ret.loanTransactionId },
        data: {
          status: allDone ? 'SELESAI' : 'DIPINJAM',
          actualReturnDate: allDone ? ret.returnDate : null,
        },
      });

      // 4. Update ReturnTransaction
      const savedRet = await tx.returnTransaction.update({
        where: { id },
        data: {
          condition: nextCondition,
          quantity: nextQty,
          usedMinutes: parsedUsage.usedMinutes,
          usageStartAt: parsedUsage.usageStartAt,
          usageEndAt: parsedUsage.usageEndAt,
          isUnused: parsedUsage.isUnused,
          notes: notes !== undefined ? String(notes).trim() || null : ret.notes,
          editedByAdminId: session.id,
          editedAt: new Date(),
          editReason: cleanReason,
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'KOREKSI_PENGEMBALIAN_ADMIN',
          adminId: session.id,
          adminName: session.name,
          details: `Koreksi pengembalian ${ret.returnNumber} (${ret.loanTransaction.transactionNumber}): kondisi ${ret.condition} -> ${nextCondition}, qty ${ret.quantity} -> ${nextQty}, pakai ${ret.usedMinutes} -> ${parsedUsage.usedMinutes} mnt. Alasan: ${cleanReason}`,
        },
      });

      return savedRet;
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal mengoreksi pengembalian.' },
      { status: 400 }
    );
  }
}
