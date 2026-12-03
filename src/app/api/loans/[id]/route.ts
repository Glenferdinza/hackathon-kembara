import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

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
        { error: 'Akses ditolak. Hanya Toolman / Admin yang dapat mengoreksi peminjaman.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json();
    const {
      employeeId,
      expectedReturnDate,
      purpose,
      notes,
      swapItems,
      editReason,
    } = body as {
      employeeId?: string;
      expectedReturnDate?: string;
      purpose?: string;
      notes?: string;
      swapItems?: Array<{ loanItemId: string; newToolUnitId: string }>;
      editReason?: string;
    };

    const cleanReason = typeof editReason === 'string' ? editReason.trim() : '';
    if (!cleanReason) {
      return NextResponse.json(
        { error: 'Alasan koreksi wajib diisi untuk pencatatan Audit Log.' },
        { status: 400 }
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const loan = await tx.loanTransaction.findUnique({
        where: { id },
        include: {
          employee: true,
          items: {
            include: { tool: true, toolUnit: true },
          },
        },
      });

      if (!loan) {
        throw new Error('Transaksi peminjaman tidak ditemukan.');
      }
      if (loan.status === 'SELESAI') {
        throw new Error('Transaksi yang sudah selesai tidak dapat dikoreksi.');
      }

      const changes: string[] = [];
      const loanUpdateData: Record<string, unknown> = {};

      if (employeeId && employeeId !== loan.employeeId) {
        const nextEmp = await tx.employee.findUnique({ where: { id: employeeId } });
        if (!nextEmp || nextEmp.status === 'NONAKTIF') {
          throw new Error('Karyawan peminjam pengganti tidak ditemukan atau berstatus NONAKTIF.');
        }
        loanUpdateData.employeeId = nextEmp.id;
        await tx.loanItem.updateMany({
          where: {
            loanTransactionId: loan.id,
            status: 'DIPINJAM',
            OR: [{ currentHolderId: loan.employeeId }, { currentHolderId: null }],
          },
          data: { currentHolderId: nextEmp.id },
        });
        await tx.returnRequest.updateMany({
          where: {
            loanTransactionId: loan.id,
            employeeId: loan.employeeId,
            status: 'MENUNGGU_VERIFIKASI_ADMIN',
          },
          data: { employeeId: nextEmp.id },
        });
        const pendingHandovers = await tx.shiftHandover.findMany({
          where: {
            loanTransactionId: loan.id,
            fromEmployeeId: loan.employeeId,
            status: 'PENDING',
          },
        });
        for (const hov of pendingHandovers) {
          if (hov.toEmployeeId === nextEmp.id) {
            await tx.shiftHandover.update({
              where: { id: hov.id },
              data: { status: 'CANCELLED', respondedAt: new Date() },
            });
            if (hov.toolUnitId) {
              const hovLog = await tx.toolUsageLog.findFirst({ where: { handoverId: hov.id } });
              const restoreMins = hovLog ? hovLog.usedMinutes : hov.usedMinutes;
              if (restoreMins > 0) {
                const u = await tx.toolUnit.findUnique({ where: { id: hov.toolUnitId } });
                if (u) {
                  await tx.toolUnit.update({
                    where: { id: u.id },
                    data: {
                      remainingLifeMinutes: Math.min(u.maxLifeMinutes, u.remainingLifeMinutes + restoreMins),
                      usedLifeMinutes: Math.max(0, u.usedLifeMinutes - restoreMins),
                    },
                  });
                }
              }
              await tx.toolUsageLog.deleteMany({ where: { handoverId: hov.id } });
            }
          } else {
            await tx.shiftHandover.update({
              where: { id: hov.id },
              data: { fromEmployeeId: nextEmp.id },
            });
          }
        }
        changes.push(`peminjam ${loan.employee.name} -> ${nextEmp.name}`);
      }

      if (expectedReturnDate) {
        const exp = new Date(expectedReturnDate);
        if (isNaN(exp.getTime())) {
          throw new Error('Format tenggat pengembalian tidak valid.');
        }
        loanUpdateData.expectedReturnDate = exp;
        changes.push(`tenggat -> ${exp.toLocaleString('id-ID')}`);
      }

      if (purpose !== undefined) {
        loanUpdateData.purpose = purpose.trim() || null;
      }
      if (notes !== undefined) {
        loanUpdateData.notes = notes.trim() || null;
      }

      if (Array.isArray(swapItems)) {
        for (const sw of swapItems) {
          if (!sw.loanItemId || !sw.newToolUnitId) continue;
          const item = loan.items.find((i) => i.id === sw.loanItemId);
          if (!item) {
            throw new Error('Item pinjaman untuk penukaran unit tidak ditemukan.');
          }
          if (item.returnedQuantity > 0 || item.status !== 'DIPINJAM') {
            throw new Error('Item yang sudah dikembalikan sebagian/penuh tidak dapat ditukar unitnya.');
          }
          if (item.toolUnitId === sw.newToolUnitId) continue;

          const usedHandover = await tx.shiftHandover.findFirst({
            where: {
              loanItemId: item.id,
              status: { in: ['PENDING', 'ACCEPTED'] },
              usedMinutes: { gt: 0 },
            },
          });
          if (usedHandover) {
            throw new Error(
              `Item sudah memiliki riwayat pemakaian oper shift (${usedHandover.handoverNumber}); batalkan handover terlebih dahulu sebelum menukar unit.`
            );
          }

          const newUnit = await tx.toolUnit.findUnique({ where: { id: sw.newToolUnitId } });
          if (!newUnit || newUnit.toolId !== item.toolId) {
            throw new Error('Unit barcode pengganti tidak valid atau bukan milik perkakas yang sama.');
          }
          if (newUnit.status !== 'TERSEDIA') {
            throw new Error(`Unit ${newUnit.unitCode} berstatus ${newUnit.status} dan tidak tersedia.`);
          }

          if (item.toolUnitId) {
            await tx.toolUnit.update({
              where: { id: item.toolUnitId },
              data: { status: 'TERSEDIA' },
            });
          }
          await tx.toolUnit.update({
            where: { id: newUnit.id },
            data: { status: 'DIPINJAM' },
          });
          await tx.loanItem.update({
            where: { id: item.id },
            data: { toolUnitId: newUnit.id },
          });
          await tx.shiftHandover.updateMany({
            where: { loanItemId: item.id, status: 'PENDING' },
            data: { toolUnitId: newUnit.id },
          });
          await tx.returnRequest.updateMany({
            where: { loanItemId: item.id, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
            data: { toolUnitId: newUnit.id },
          });
          changes.push(`unit ${item.toolUnit?.unitCode || '-'} -> ${newUnit.unitCode}`);
        }
      }

      const saved = await tx.loanTransaction.update({
        where: { id },
        data: loanUpdateData,
        include: {
          employee: true,
          items: { include: { tool: true, inventory: true, toolUnit: true, currentHolder: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'KOREKSI_PINJAMAN_ADMIN',
          adminId: session.id,
          adminName: session.name,
          details: `Admin ${session.name} mengoreksi pinjaman aktif ${loan.transactionNumber} (${changes.join(', ') || 'catatan/keperluan'}). Alasan: ${cleanReason}`,
        },
      });

      return saved;
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal mengoreksi peminjaman.' },
      { status: 400 }
    );
  }
}

export async function DELETE(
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
        { error: 'Akses ditolak. Hanya Toolman / Admin yang dapat membatalkan peminjaman.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    let reason = '';
    try {
      const body = await request.json();
      reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    } catch {
      const { searchParams } = new URL(request.url);
      reason = (searchParams.get('reason') || '').trim();
    }

    if (!reason) {
      return NextResponse.json(
        { error: 'Alasan pembatalan peminjaman wajib diisi.' },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const loan = await tx.loanTransaction.findUnique({
        where: { id },
        include: {
          employee: true,
          items: true,
          returns: true,
        },
      });

      if (!loan) {
        throw new Error('Transaksi peminjaman tidak ditemukan.');
      }

      const catalogIds = Array.from(
        new Set(loan.items.map((i) => i.inventoryId || i.toolId || '').filter(Boolean))
      ).sort();
      for (const catalogId of catalogIds) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${catalogId}))`;
      }
      if (loan.status === 'SELESAI' || loan.returns.length > 0 || loan.items.some((i) => i.returnedQuantity > 0)) {
        throw new Error(
          'Peminjaman yang sudah memiliki pengembalian tidak dapat dibatalkan; gunakan Koreksi Pengembalian.'
        );
      }

      // Pulihkan sisa umur pakai jika transaksi sempat memiliki oper shift yang memotong menit unit
      const activeHandovers = await tx.shiftHandover.findMany({
        where: {
          loanTransactionId: loan.id,
          status: { in: ['PENDING', 'ACCEPTED'] },
        },
      });
      for (const hov of activeHandovers) {
        if (hov.toolUnitId) {
          const existingLog = await tx.toolUsageLog.findFirst({
            where: { handoverId: hov.id },
          });
          const restoreMinutes = existingLog ? existingLog.usedMinutes : hov.usedMinutes;
          const unit = await tx.toolUnit.findUnique({ where: { id: hov.toolUnitId } });
          if (unit && restoreMinutes > 0) {
            await tx.toolUnit.update({
              where: { id: unit.id },
              data: {
                remainingLifeMinutes: Math.min(
                  unit.maxLifeMinutes,
                  unit.remainingLifeMinutes + restoreMinutes
                ),
                usedLifeMinutes: Math.max(0, unit.usedLifeMinutes - restoreMinutes),
              },
            });
          }
        }
        await tx.toolUsageLog.deleteMany({ where: { handoverId: hov.id } });
      }

      // Kembalikan stok & status ToolUnit secara atomik
      for (const item of loan.items) {
        if (item.itemType === 'TOOL' && item.toolId) {
          await tx.tool.update({
            where: { id: item.toolId },
            data: {
              availableStock: { increment: item.quantity },
              borrowedStock: { decrement: item.quantity },
            },
          });
          if (item.toolUnitId) {
            await tx.toolUnit.updateMany({
              where: { id: item.toolUnitId, status: 'DIPINJAM' },
              data: { status: 'TERSEDIA' },
            });
          }
        } else if (item.itemType === 'INVENTORY' && item.inventoryId) {
          await tx.inventory.update({
            where: { id: item.inventoryId },
            data: {
              availableStock: { increment: item.quantity },
              borrowedStock: { decrement: item.quantity },
            },
          });
        }
      }

      await tx.loanRequest.updateMany({
        where: { loanTransactionId: loan.id },
        data: { status: 'DIBATALKAN', loanTransactionId: null, rejectionReason: `Dibatalkan Admin: ${reason}` },
      });

      await tx.loanTransaction.delete({ where: { id: loan.id } });

      await tx.auditLog.create({
        data: {
          action: 'BATALKAN_PINJAMAN_ADMIN',
          adminId: session.id,
          adminName: session.name,
          details: `Admin ${session.name} membatalkan peminjaman ${loan.transactionNumber} (${loan.employee.name}) dan mengembalikan seluruh stok. Alasan: ${reason}`,
        },
      });
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membatalkan peminjaman.' },
      { status: 400 }
    );
  }
}
