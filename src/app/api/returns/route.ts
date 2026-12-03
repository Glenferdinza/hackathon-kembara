import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';
import { dispatchPushToUsers } from '@/lib/web-push';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Endpoint ini khusus Toolman / Admin Tool Room.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const search = (searchParams.get('search') || '').trim();
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '40', 10) || 40));

    const where: Record<string, unknown> = {};
    if (search) {
      where.OR = [
        { returnNumber: { contains: search, mode: 'insensitive' } },
        { loanTransaction: { transactionNumber: { contains: search, mode: 'insensitive' } } },
        { loanTransaction: { employee: { name: { contains: search, mode: 'insensitive' } } } },
        { loanTransaction: { employee: { nik: { contains: search, mode: 'insensitive' } } } },
        { loanTransaction: { employee: { employeeCode: { contains: search, mode: 'insensitive' } } } },
      ];
    }

    const returns = await prisma.returnTransaction.findMany({
      where,
      include: {
        admin: { select: { id: true, name: true, email: true } },
        loanTransaction: {
          include: {
            employee: { select: { id: true, nik: true, employeeCode: true, name: true, department: true } },
            items: {
              include: {
                tool: { select: { id: true, code: true, name: true } },
                inventory: { select: { id: true, code: true, name: true } },
                toolUnit: { select: { id: true, unitCode: true, maxLifeMinutes: true, remainingLifeMinutes: true } },
              },
            },
          },
        },
        usageLogs: {
          include: {
            toolUnit: { select: { id: true, unitCode: true, maxLifeMinutes: true, remainingLifeMinutes: true } },
            employee: { select: { id: true, nik: true, employeeCode: true, name: true } },
          },
        },
      },
      orderBy: { returnDate: 'desc' },
      take: limit,
    });

    return NextResponse.json({ data: returns });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memuat riwayat pengembalian: ' + String(err) },
      { status: 500 }
    );
  }
}

interface ReturnItemInput {
  loanItemId: string;
  quantity?: number | string;
  condition?: string;
  usedMinutes?: number | string;
  startTime?: string | null;
  endTime?: string | null;
  usageStartAt?: string | null;
  usageEndAt?: string | null;
  isUnused?: boolean;
  returnLocationTarget?: string;
  returnStorageSlotId?: string | null;
  returnLocationLabel?: string | null;
  returnRequestId?: string;
}

function normalizeReturnTarget(raw: unknown): 'RAK_ASAL' | 'AREA_REGRIND' {
  const val = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return val === 'AREA_REGRIND' ? 'AREA_REGRIND' : 'RAK_ASAL';
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Verifikasi fisik pengembalian hanya boleh dilakukan oleh Toolman / Admin.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const {
      loanTransactionId,
      condition = 'BAIK',
      returnItems,
      notes,
      returnRequestId: topLevelReturnRequestId,
      returnLocationTarget: topLevelTarget,
      returnStorageSlotId: topLevelSlotId,
      returnLocationLabel: topLevelLocLabel,
    } = body as {
      loanTransactionId?: string;
      condition?: string;
      returnItems?: ReturnItemInput[];
      notes?: string;
      returnRequestId?: string;
      returnLocationTarget?: string;
      returnStorageSlotId?: string | null;
      returnLocationLabel?: string | null;
    };

    if (!loanTransactionId || !returnItems || !Array.isArray(returnItems) || returnItems.length === 0) {
      return NextResponse.json(
        { error: 'ID transaksi peminjaman dan daftar unit yang dikembalikan wajib diisi.' },
        { status: 400 }
      );
    }

    const admin = await prisma.user.findUnique({ where: { id: session.id } });
    if (!admin || admin.status === 'NONAKTIF') {
      return NextResponse.json({ error: 'Akun petugas tidak aktif atau tidak ditemukan.' }, { status: 403 });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${loanTransactionId}))`;

      const returnNumber = await nextSequentialDocNumberTx(tx, 'RET');
      const loan = await tx.loanTransaction.findUnique({
        where: { id: loanTransactionId },
        include: {
          items: true,
          employee: true,
        },
      });

      if (!loan) {
        throw new Error('Transaksi peminjaman tidak ditemukan.');
      }

      if (loan.status === 'SELESAI') {
        throw new Error('Transaksi ini sudah berstatus SELESAI.');
      }

      const lockKeys = Array.from(
        new Set([
          ...returnItems.map((r) => r.loanItemId).filter(Boolean),
          ...loan.items.map((it) => it.inventoryId || it.toolId || '').filter(Boolean),
        ])
      ).sort();
      for (const lockKey of lockKeys) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      }

      // Validasi & hitung rentang waktu pakai seluruh item sebelum menulis ReturnTransaction
      const seenLoanItemIds = new Set<string>();
      const preparedItems: Array<{
        loanItem: (typeof loan.items)[number];
        qtyToReturn: number;
        itemCondition: string;
        usedMinutes: number;
        usageStartAt: Date | null;
        usageEndAt: Date | null;
        isUnused: boolean;
        returnLocationTarget: 'RAK_ASAL' | 'AREA_REGRIND';
        returnStorageSlotId: string | null;
        returnLocationLabel: string;
        returnedStockStage: 'BARU' | 'BEKAS_PAKAI' | 'REGRIND';
        returnRequestId?: string;
      }> = [];

      let totalReturnedQty = 0;
      let totalUsedMinutes = 0;
      let primaryUsageStart: Date | null = null;
      let primaryUsageEnd: Date | null = null;
      let allUnused = true;
      const returnedConditions: string[] = [];
      const itemTools = await tx.tool.findMany({
        where: { id: { in: loan.items.map((i) => i.toolId).filter((x): x is string => Boolean(x)) } },
        select: { id: true, location: true, rack: true, storageSlotId: true },
      });
      const itemToolMap = new Map(itemTools.map((t) => [t.id, t]));
      const itemInvs = await tx.inventory.findMany({
        where: { id: { in: loan.items.map((i) => i.inventoryId).filter((x): x is string => Boolean(x)) } },
        select: { id: true, location: true, rack: true, storageSlotId: true },
      });
      const itemInvMap = new Map(itemInvs.map((inv) => [inv.id, inv]));

      for (const ret of returnItems) {
        if (!ret.loanItemId || seenLoanItemIds.has(ret.loanItemId)) {
          throw new Error('Duplikasi atau ID item pengembalian tidak valid.');
        }
        seenLoanItemIds.add(ret.loanItemId);

        const loanItem = loan.items.find((i) => i.id === ret.loanItemId);
        if (!loanItem) {
          throw new Error(`Item peminjaman dengan ID ${ret.loanItemId} tidak ditemukan pada transaksi ini.`);
        }

        const qtyToReturn = parseInt(String(ret.quantity ?? '1'), 10);
        const remainingToReturn = loanItem.quantity - loanItem.returnedQuantity;

        if (isNaN(qtyToReturn) || qtyToReturn <= 0) {
          throw new Error('Jumlah unit pengembalian harus lebih dari 0.');
        }
        if (qtyToReturn > remainingToReturn) {
          throw new Error(
            `Jumlah pengembalian (${qtyToReturn}) melebihi sisa pinjaman (${remainingToReturn}) untuk item terkait!`
          );
        }

        const rawCondition = String(ret.condition || condition || 'BAIK').trim().toUpperCase();
        const allowedConditions = ['BAIK', 'PERLU_ASAH', 'AUS', 'RUSAK', 'PERBAIKAN', 'HILANG'];
        if (!allowedConditions.includes(rawCondition)) {
          throw new Error(`Kondisi pengembalian "${rawCondition}" tidak valid.`);
        }
        const itemCondition = rawCondition;
        returnedConditions.push(itemCondition);

        const parsedUsage = resolveUsageWindowInput({
          isUnused: Boolean(ret.isUnused),
          startTime: ret.startTime,
          endTime: ret.endTime,
          usageStartAt: ret.usageStartAt,
          usageEndAt: ret.usageEndAt,
          usedMinutes: ret.usedMinutes,
          referenceDate: new Date(),
        });

        if (parsedUsage.error) {
          throw new Error(parsedUsage.error);
        }

        totalReturnedQty += qtyToReturn;
        totalUsedMinutes += parsedUsage.usedMinutes;
        if (!parsedUsage.isUnused && parsedUsage.usedMinutes > 0) {
          allUnused = false;
        }
        if (!primaryUsageStart && parsedUsage.usageStartAt) {
          primaryUsageStart = parsedUsage.usageStartAt;
        }
        if (parsedUsage.usageEndAt) {
          primaryUsageEnd = parsedUsage.usageEndAt;
        }

        const rawTarget = ret.returnLocationTarget ?? topLevelTarget;
        const chosenTarget = normalizeReturnTarget(rawTarget);
        const requestedSlotId =
          typeof (ret.returnStorageSlotId ?? topLevelSlotId) === 'string' &&
          (ret.returnStorageSlotId ?? topLevelSlotId)?.trim()
            ? (ret.returnStorageSlotId ?? topLevelSlotId)!.trim()
            : null;
        const customLocLabel =
          typeof (ret.returnLocationLabel ?? topLevelLocLabel) === 'string' &&
          (ret.returnLocationLabel ?? topLevelLocLabel)?.trim()
            ? (ret.returnLocationLabel ?? topLevelLocLabel)!.trim()
            : '';

        let resolvedSlotId: string | null = requestedSlotId;
        let resolvedLocLabel = customLocLabel;
        if (requestedSlotId) {
          const destSlot = await tx.storageSlot.findUnique({ where: { id: requestedSlotId } });
          if (!destSlot) {
            throw new Error('Slot lokasi tujuan pengembalian tidak ditemukan.');
          }
          resolvedLocLabel = `${destSlot.room} / ${destSlot.cabinet} / ${destSlot.rack}`;
        } else if (chosenTarget === 'AREA_REGRIND') {
          if (!resolvedLocLabel) {
            resolvedLocLabel = 'Area Regrind / Sistem Koin';
          }
        } else {
          const parentTool = loanItem.toolId ? itemToolMap.get(loanItem.toolId) : null;
          const parentInv = loanItem.inventoryId ? itemInvMap.get(loanItem.inventoryId) : null;
          const originLoc = parentTool?.location || parentInv?.location || 'Tool Room Utama';
          const originRack = parentTool?.rack || parentInv?.rack || '';
          resolvedSlotId = parentTool?.storageSlotId || parentInv?.storageSlotId || null;
          if (!resolvedLocLabel) {
            resolvedLocLabel = originRack ? `${originLoc} / ${originRack}` : originLoc;
          }
        }

        const isRepairStage =
          itemCondition === 'PERLU_ASAH' ||
          itemCondition === 'AUS' ||
          itemCondition === 'RUSAK' ||
          itemCondition === 'PERBAIKAN';
        const resolvedStockStage: 'BARU' | 'BEKAS_PAKAI' | 'REGRIND' =
          isRepairStage || chosenTarget === 'AREA_REGRIND'
            ? 'REGRIND'
            : !parsedUsage.isUnused && parsedUsage.usedMinutes > 0
            ? 'BEKAS_PAKAI'
            : 'BARU';

        preparedItems.push({
          loanItem,
          qtyToReturn,
          itemCondition,
          usedMinutes: parsedUsage.usedMinutes,
          usageStartAt: parsedUsage.usageStartAt,
          usageEndAt: parsedUsage.usageEndAt,
          isUnused: parsedUsage.isUnused,
          returnLocationTarget: chosenTarget,
          returnStorageSlotId: resolvedSlotId,
          returnLocationLabel: resolvedLocLabel,
          returnedStockStage: resolvedStockStage,
          returnRequestId: ret.returnRequestId || topLevelReturnRequestId,
        });
      }

      const resolvedTxCondition = returnedConditions.includes('HILANG')
        ? 'HILANG'
        : returnedConditions.includes('RUSAK')
        ? 'RUSAK'
        : returnedConditions.includes('PERLU_ASAH') || returnedConditions.includes('AUS')
        ? 'PERLU_ASAH'
        : returnedConditions[0] || condition || 'BAIK';

      // Buat ReturnTransaction terlebih dahulu agar ID-nya langsung tertaut ke ToolUsageLog
      const primaryPrepared = preparedItems[0];
      const returnTx = await tx.returnTransaction.create({
        data: {
          returnNumber,
          loanTransactionId: loan.id,
          adminId: admin.id,
          returnDate: new Date(),
          condition: resolvedTxCondition,
          quantity: totalReturnedQty,
          usedMinutes: totalUsedMinutes,
          usageStartAt: primaryUsageStart,
          usageEndAt: primaryUsageEnd,
          isUnused: allUnused && totalUsedMinutes === 0,
          returnLocationTarget: primaryPrepared?.returnLocationTarget || 'RAK_ASAL',
          returnStorageSlotId: primaryPrepared?.returnStorageSlotId || null,
          returnLocationLabel: primaryPrepared?.returnLocationLabel || null,
          returnedStockStage: primaryPrepared?.returnedStockStage || 'BARU',
          trackingSource: 'MANUAL',
          notes: notes?.trim() || null,
        },
      });

      const criticalAlerts: Array<{ unitCode: string; remainingAfter: number; pctLeft: number }> =
        [];

      for (const prep of preparedItems) {
        const { loanItem, qtyToReturn, itemCondition, usedMinutes, usageStartAt, usageEndAt, isUnused } = prep;
        const isRepairCondition =
          itemCondition === 'PERLU_ASAH' ||
          itemCondition === 'AUS' ||
          itemCondition === 'RUSAK' ||
          itemCondition === 'PERBAIKAN';

        // Batalkan handover pending secara atomik sebelum memulihkan menit agar tidak terjadi double-restore
        const pendingHandovers = await tx.shiftHandover.findMany({
          where: { loanItemId: loanItem.id, status: 'PENDING' },
        });
        for (const pendingHov of pendingHandovers) {
          const claimedHov = await tx.shiftHandover.updateMany({
            where: { id: pendingHov.id, status: 'PENDING' },
            data: { status: 'CANCELLED', respondedAt: new Date() },
          });
          if (claimedHov.count !== 1) {
            continue;
          }
          if (pendingHov.toolUnitId) {
            const hovLog = await tx.toolUsageLog.findFirst({
              where: { handoverId: pendingHov.id },
            });
            const restoredMinutes = hovLog ? hovLog.usedMinutes : pendingHov.usedMinutes;
            if (restoredMinutes > 0) {
              const unitForRestore = await tx.toolUnit.findUnique({
                where: { id: pendingHov.toolUnitId },
              });
              if (unitForRestore) {
                const maxCap = unitForRestore.maxLifeMinutes > 0 ? unitForRestore.maxLifeMinutes : 0;
                await tx.toolUnit.update({
                  where: { id: unitForRestore.id },
                  data: {
                    remainingLifeMinutes: Math.min(
                      maxCap,
                      unitForRestore.remainingLifeMinutes + restoredMinutes
                    ),
                    usedLifeMinutes: Math.max(0, unitForRestore.usedLifeMinutes - restoredMinutes),
                  },
                });
              }
            }
            await tx.toolUsageLog.deleteMany({
              where: { handoverId: pendingHov.id },
            });
          }
        }

        if (loanItem.itemType === 'TOOL' && loanItem.toolId) {
          const tool = await tx.tool.findUnique({ where: { id: loanItem.toolId } });
          if (!tool) throw new Error('Tool tidak ditemukan di database.');

          const newBorrowed = Math.max(0, tool.borrowedStock - qtyToReturn);

          if (itemCondition === 'BAIK') {
            await tx.tool.update({
              where: { id: tool.id },
              data: {
                availableStock: tool.availableStock + qtyToReturn,
                borrowedStock: newBorrowed,
              },
            });
          } else if (isRepairCondition) {
            await tx.tool.update({
              where: { id: tool.id },
              data: {
                repairStock: tool.repairStock + qtyToReturn,
                borrowedStock: newBorrowed,
                condition: 'PERAWATAN',
              },
            });
          } else {
            await tx.tool.update({
              where: { id: tool.id },
              data: {
                scrapStock: tool.scrapStock + qtyToReturn,
                borrowedStock: newBorrowed,
                totalStock: Math.max(0, tool.totalStock - qtyToReturn),
              },
            });
          }

          if (loanItem.toolUnitId) {
            const unit = await tx.toolUnit.findUnique({ where: { id: loanItem.toolUnitId } });
            if (unit) {
              const remainingAfter = unit.remainingLifeMinutes - usedMinutes;
              const nextUnitStatus =
                itemCondition === 'BAIK'
                  ? 'TERSEDIA'
                  : itemCondition === 'PERLU_ASAH' || itemCondition === 'AUS'
                  ? 'PERLU_ASAH'
                  : itemCondition === 'RUSAK' || itemCondition === 'PERBAIKAN'
                  ? 'RUSAK'
                  : 'HILANG';

              const nextUnitStage =
                prep.returnedStockStage === 'BARU' && unit.stockStage !== 'BARU'
                  ? unit.stockStage
                  : prep.returnedStockStage;

              await tx.toolUnit.update({
                where: { id: unit.id },
                data: {
                  usedLifeMinutes: { increment: usedMinutes },
                  remainingLifeMinutes: remainingAfter,
                  status: nextUnitStatus,
                  stockStage: nextUnitStage,
                  currentStorageSlotId: prep.returnStorageSlotId,
                  currentLocationLabel: prep.returnLocationLabel,
                },
              });

              // Selalu catat ToolUsageLog termasuk jika 0 menit / belum dipakai
              await tx.toolUsageLog.create({
                data: {
                  toolUnitId: unit.id,
                  employeeId: loanItem.currentHolderId || loan.employeeId,
                  loanTransactionId: loan.id,
                  loanItemId: loanItem.id,
                  returnTransactionId: returnTx.id,
                  usedMinutes,
                  remainingAfter,
                  usageStartAt,
                  usageEndAt,
                  isUnused,
                  trackingSource: 'MANUAL',
                  actionType: 'RETURN',
                  notes: isUnused
                    ? `Pengembalian (${itemCondition}) via ${returnNumber} -> ${prep.returnLocationLabel} - Belum sempat dipakai (0 menit)`
                    : `Pengembalian (${itemCondition}, ${nextUnitStage}) via ${returnNumber} -> ${prep.returnLocationLabel}`,
                },
              });

              const alertPct = tool.lifeAlertPercent || 15;
              if (unit.maxLifeMinutes > 0) {
                const pctLeft = (remainingAfter / unit.maxLifeMinutes) * 100;
                if (itemCondition === 'BAIK' && pctLeft <= alertPct) {
                  criticalAlerts.push({
                    unitCode: unit.unitCode,
                    remainingAfter,
                    pctLeft,
                  });
                  await tx.notification.create({
                    data: {
                      title: `Umur Pakai Mendekati Habis (${unit.unitCode})`,
                      message: `Unit ${unit.unitCode} baru dikembalikan dengan sisa umur ${remainingAfter} menit (${pctLeft.toFixed(0)}%). Pertimbangkan untuk diasah sebelum dipinjamkan lagi.`,
                      type: 'WARNING',
                      targetRole: 'ADMIN',
                      link: '/scan-tool',
                    },
                  });
                }
              }
            }
          }
        } else if (loanItem.itemType === 'INVENTORY' && loanItem.inventoryId) {
          const inv = await tx.inventory.findUnique({ where: { id: loanItem.inventoryId } });
          if (!inv) throw new Error('Inventaris tidak ditemukan di database.');

          const newBorrowed = Math.max(0, inv.borrowedStock - qtyToReturn);

          if (itemCondition === 'BAIK') {
            await tx.inventory.update({
              where: { id: inv.id },
              data: {
                availableStock: inv.availableStock + qtyToReturn,
                borrowedStock: newBorrowed,
              },
            });
          } else if (isRepairCondition) {
            await tx.inventory.update({
              where: { id: inv.id },
              data: {
                repairStock: inv.repairStock + qtyToReturn,
                borrowedStock: newBorrowed,
                condition: 'PERAWATAN',
              },
            });
          } else {
            await tx.inventory.update({
              where: { id: inv.id },
              data: {
                scrapStock: inv.scrapStock + qtyToReturn,
                borrowedStock: newBorrowed,
                totalStock: Math.max(0, inv.totalStock - qtyToReturn),
              },
            });
          }
        }

        // Tandai ReturnRequest Operator yang menunggu sebagai DITERIMA_ADMIN
        await tx.returnRequest.updateMany({
          where: {
            ...(prep.returnRequestId ? { id: prep.returnRequestId } : { loanItemId: loanItem.id }),
            status: 'MENUNGGU_VERIFIKASI_ADMIN',
          },
          data: {
            status: 'DITERIMA_ADMIN',
            verifiedById: admin.id,
            verifiedAt: new Date(),
            returnTransactionId: returnTx.id,
          },
        });

        const newReturnedQty = loanItem.returnedQuantity + qtyToReturn;
        const isItemComplete = newReturnedQty >= loanItem.quantity;

        await tx.loanItem.update({
          where: { id: loanItem.id },
          data: {
            returnedQuantity: newReturnedQty,
            status: isItemComplete
              ? itemCondition === 'BAIK'
                ? 'SELESAI'
                : itemCondition === 'PERLU_ASAH' || itemCondition === 'AUS'
                ? 'PERLU_ASAH'
                : itemCondition === 'HILANG'
                ? 'HILANG'
                : 'RUSAK'
              : 'DIPINJAM',
          },
        });
      }

      const updatedItems = await tx.loanItem.findMany({
        where: { loanTransactionId: loan.id },
      });

      const allDone = updatedItems.every((it) => it.returnedQuantity >= it.quantity);

      if (allDone) {
        await tx.loanTransaction.update({
          where: { id: loan.id },
          data: {
            status: 'SELESAI',
            actualReturnDate: new Date(),
          },
        });
      }

      await tx.auditLog.create({
        data: {
          action: 'KEMBALI_TOOL',
          adminId: admin.id,
          adminName: admin.name,
          details: `Verifikasi pengembalian ${returnNumber} untuk transaksi ${loan.transactionNumber} (${totalReturnedQty} unit, kondisi: ${resolvedTxCondition}, pakai: ${totalUsedMinutes} mnt, lokasi: ${primaryPrepared?.returnLocationLabel || 'Rak Asal'}). Status transaksi: ${allDone ? 'SELESAI' : 'PENGEMBALIAN_PARSIAL'}`,
        },
      });

      return { returnTx, allDone, criticalAlerts };
    });

    if (result.criticalAlerts.length > 0) {
      const firstAlert = result.criticalAlerts[0];
      await dispatchPushToUsers({
        targetRoles: ['ADMIN', 'SUPER_ADMIN'],
        payload: {
          title:
            result.criticalAlerts.length === 1
              ? `Umur Tool Kritis (${firstAlert.unitCode})`
              : `${result.criticalAlerts.length} Unit Tool Umur Kritis`,
          body: `Unit ${firstAlert.unitCode} tersisa ${firstAlert.remainingAfter} menit (${firstAlert.pctLeft.toFixed(0)}%). Segera asah ulang.`,
          url: '/scan-tool',
          tag: `crit-ret-${firstAlert.unitCode}`,
          urgent: true,
        },
      });
    }

    return NextResponse.json({
      success: true,
      data: { returnTx: result.returnTx, allDone: result.allDone },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
