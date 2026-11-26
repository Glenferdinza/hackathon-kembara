import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';

type StockBucket = 'AVAILABLE' | 'REPAIR' | 'SCRAP';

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
        { error: 'Akses ditolak. Hanya Admin Tool Room yang dapat mengoreksi pengembalian.' },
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
      const ret = await tx.returnTransaction.findUnique({
        where: { id },
        include: {
          loanTransaction: {
            include: {
              employee: true,
              items: {
                include: { tool: true, inventory: true, toolUnit: true },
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

      const oldBucket = classifyBucket(ret.condition);
      const newBucket = classifyBucket(nextCondition);
      const qtyDelta = nextQty - ret.quantity;

      // Cari item yang terpengaruh
      const linkedItemIds = Array.from(
        new Set(ret.usageLogs.map((l) => l.loanItemId).filter((v): v is string => Boolean(v)))
      );
      const affectedItems =
        linkedItemIds.length > 0
          ? ret.loanTransaction.items.filter((i) => linkedItemIds.includes(i.id))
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
                : 'RUSAK'
              : 'DIPINJAM',
          },
        });
      } else if (affectedItems.length > 1 && oldBucket !== newBucket) {
        // Multi-unit return with identical bucket change (both TOOL and INVENTORY)
        for (const item of affectedItems) {
          if (item.itemType === 'TOOL' && item.toolId) {
            const tool = await tx.tool.findUnique({ where: { id: item.toolId } });
            if (!tool) continue;
            let avail = tool.availableStock;
            let repair = tool.repairStock;
            let scrap = tool.scrapStock;
            let total = tool.totalStock;
            if (oldBucket === 'AVAILABLE') {
              if (avail < 1) throw new Error(`Stok tersedia ${tool.code} tidak mencukupi untuk koreksi.`);
              avail -= 1;
            } else if (oldBucket === 'REPAIR') {
              if (repair < 1) {
                throw new Error(`Unit ${tool.code} sudah selesai diasah/diperbaiki sehingga tidak dapat diubah dari ${ret.condition}.`);
              }
              repair -= 1;
            } else {
              if (scrap < 1) throw new Error(`Stok afkir ${tool.code} tidak mencukupi untuk koreksi.`);
              scrap -= 1;
              total += 1;
            }
            if (newBucket === 'AVAILABLE') avail += 1;
            else if (newBucket === 'REPAIR') repair += 1;
            else {
              scrap += 1;
              total = Math.max(0, total - 1);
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
            const itemQty = item.returnedQuantity > 0 ? item.returnedQuantity : 1;
            let avail = inv.availableStock;
            let repair = inv.repairStock;
            let scrap = inv.scrapStock;
            let total = inv.totalStock;
            if (oldBucket === 'AVAILABLE') {
              if (avail < itemQty) throw new Error(`Stok tersedia ${inv.code} tidak mencukupi untuk koreksi.`);
              avail -= itemQty;
            } else if (oldBucket === 'REPAIR') {
              if (repair < itemQty) {
                throw new Error(`Inventaris ${inv.code} sudah selesai diperbaiki sehingga tidak dapat diubah dari ${ret.condition}.`);
              }
              repair -= itemQty;
            } else {
              if (scrap < itemQty) throw new Error(`Stok afkir ${inv.code} tidak mencukupi untuk koreksi.`);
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
          const isComplete = item.returnedQuantity >= item.quantity;
          await tx.loanItem.update({
            where: { id: item.id },
            data: {
              status: isComplete
                ? nextCondition === 'BAIK'
                  ? 'SELESAI'
                  : nextCondition === 'PERLU_ASAH'
                  ? 'PERLU_ASAH'
                  : 'RUSAK'
                : 'DIPINJAM',
            },
          });
        }
      }

      // 2. Rekalkulasi umur unit & update ToolUsageLog
      if (ret.usageLogs.length > 1) {
        if (parsedUsage.usedMinutes !== ret.usedMinutes) {
          throw new Error(
            'Pengembalian gabungan beberapa unit tool hanya dapat dikoreksi kondisi atau catatannya agar umur masing-masing unit tidak tercampur.'
          );
        }
        for (const log of ret.usageLogs) {
          await tx.toolUnit.update({
            where: { id: log.toolUnit.id },
            data: { status: unitStatusFromCondition(nextCondition) },
          });
          await tx.toolUsageLog.update({
            where: { id: log.id },
            data: { notes: `Koreksi Admin (${nextCondition}): ${cleanReason}` },
          });
        }
      } else if (ret.usageLogs.length === 1) {
        const log = ret.usageLogs[0];
        const unit = log.toolUnit;
        const diffUsed = parsedUsage.usedMinutes - log.usedMinutes;
        const nextUnitUsed = Math.max(0, unit.usedLifeMinutes + diffUsed);
        const nextUnitRem = Math.max(
          0,
          Math.min(unit.maxLifeMinutes, unit.remainingLifeMinutes - diffUsed)
        );
        const nextUnitStatus =
          affectedItems.length === 1 && affectedItems[0].returnedQuantity + qtyDelta < affectedItems[0].quantity
            ? 'DIPINJAM'
            : unitStatusFromCondition(nextCondition);

        await tx.toolUnit.update({
          where: { id: unit.id },
          data: {
            usedLifeMinutes: nextUnitUsed,
            remainingLifeMinutes: nextUnitRem,
            status: nextUnitStatus,
          },
        });

        await tx.toolUsageLog.update({
          where: { id: log.id },
          data: {
            usedMinutes: parsedUsage.usedMinutes,
            remainingAfter: nextUnitRem,
            usageStartAt: parsedUsage.usageStartAt,
            usageEndAt: parsedUsage.usageEndAt,
            isUnused: parsedUsage.isUnused,
            notes: `Koreksi Admin (${nextCondition}): ${cleanReason}`,
          },
        });
      } else if (affectedItems.length === 1 && affectedItems[0].toolUnitId) {
        const unit = await tx.toolUnit.findUnique({ where: { id: affectedItems[0].toolUnitId } });
        if (unit) {
          const diffUsed = parsedUsage.usedMinutes - ret.usedMinutes;
          const nextUnitUsed = Math.max(0, unit.usedLifeMinutes + diffUsed);
          const nextUnitRem = Math.max(
            0,
            Math.min(unit.maxLifeMinutes, unit.remainingLifeMinutes - diffUsed)
          );
          await tx.toolUnit.update({
            where: { id: unit.id },
            data: {
              usedLifeMinutes: nextUnitUsed,
              remainingLifeMinutes: nextUnitRem,
              status: unitStatusFromCondition(nextCondition),
            },
          });
          await tx.toolUsageLog.create({
            data: {
              toolUnitId: unit.id,
              employeeId: affectedItems[0].currentHolderId || ret.loanTransaction.employeeId,
              loanTransactionId: ret.loanTransactionId,
              loanItemId: affectedItems[0].id,
              returnTransactionId: ret.id,
              usedMinutes: parsedUsage.usedMinutes,
              remainingAfter: nextUnitRem,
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
