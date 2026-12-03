import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';
import { dispatchPushToUsers } from '@/lib/web-push';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json();
    const {
      action,
      notes,
      toEmployeeId,
      usedMinutes,
      startTime,
      endTime,
      usageStartAt,
      usageEndAt,
      isUnused,
      conditionNotes,
      editReason,
    } = body;

    const handover = await prisma.shiftHandover.findUnique({
      where: { id },
      include: {
        fromEmployee: true,
        toEmployee: true,
        toolUnit: true,
        loanItem: {
          include: { tool: true, inventory: true },
        },
      },
    });

    if (!handover) {
      return NextResponse.json({ error: 'Data pengalihan shift tidak ditemukan.' }, { status: 404 });
    }

    // -----------------------------------------------------------------
    // ADMIN_EDIT: Koreksi penerima, rentang jam pakai, menit, & catatan
    // -----------------------------------------------------------------
    if (action === 'ADMIN_EDIT') {
      if (session.role === 'OPERATOR') {
        return NextResponse.json(
          { error: 'Akses ditolak. Hanya Toolman / Admin yang dapat mengoreksi pengalihan shift.' },
          { status: 403 }
        );
      }

      const cleanReason = typeof editReason === 'string' ? editReason.trim() : '';
      if (!cleanReason) {
        return NextResponse.json(
          { error: 'Alasan koreksi wajib diisi untuk pencatatan Audit Log.' },
          { status: 400 }
        );
      }

      const nextToId = toEmployeeId ? String(toEmployeeId) : handover.toEmployeeId;
      if (nextToId === handover.fromEmployeeId) {
        return NextResponse.json(
          { error: 'Operator penerima tidak boleh sama dengan pengirim.' },
          { status: 400 }
        );
      }

      const nextToEmp = await prisma.employee.findUnique({ where: { id: nextToId } });
      if (!nextToEmp || nextToEmp.status === 'NONAKTIF') {
        return NextResponse.json(
          { error: 'Operator penerima pengganti tidak ditemukan atau tidak aktif.' },
          { status: 400 }
        );
      }

      const parsedUsage = resolveUsageWindowInput({
        isUnused: isUnused !== undefined ? Boolean(isUnused) : handover.isUnused && usedMinutes === undefined && !startTime && !endTime,
        startTime,
        endTime,
        usageStartAt:
          usageStartAt !== undefined
            ? usageStartAt
            : !startTime && !endTime && usedMinutes === undefined
            ? handover.usageStartAt
            : null,
        usageEndAt:
          usageEndAt !== undefined
            ? usageEndAt
            : !startTime && !endTime && usedMinutes === undefined
            ? handover.usageEndAt
            : null,
        usedMinutes: usedMinutes !== undefined ? usedMinutes : handover.usedMinutes,
        referenceDate: handover.createdAt,
      });

      if (parsedUsage.error) {
        return NextResponse.json({ error: parsedUsage.error }, { status: 400 });
      }

      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${handover.loanItemId}))`;

        const freshHandover = await tx.shiftHandover.findUnique({
          where: { id },
          include: { loanItem: true },
        });
        if (!freshHandover) {
          throw new Error('Data pengalihan shift tidak ditemukan.');
        }

        const freshItem = freshHandover.loanItem;
        if (!freshItem || freshItem.status !== 'DIPINJAM') {
          if (
            parsedUsage.usedMinutes !== freshHandover.usedMinutes ||
            nextToId !== freshHandover.toEmployeeId
          ) {
            throw new Error(
              'Item pinjaman sudah dikembalikan atau tidak lagi aktif sehingga hanya catatan yang dapat dikoreksi.'
            );
          }
        }

        const isActiveHandover = freshHandover.status === 'PENDING' || freshHandover.status === 'ACCEPTED';

        if (isActiveHandover && freshHandover.toolUnitId && parsedUsage.usedMinutes !== freshHandover.usedMinutes) {
          const newerResharpen = await tx.toolUsageLog.findFirst({
            where: {
              toolUnitId: freshHandover.toolUnitId,
              createdAt: { gt: freshHandover.createdAt },
              actionType: 'RESHARPEN',
            },
            select: { id: true },
          });
          if (newerResharpen) {
            throw new Error(
              'Unit tool sudah diasah ulang setelah pengalihan ini sehingga menit pemakaian tidak dapat diubah.'
            );
          }
        }

        if (isActiveHandover && freshHandover.toolUnitId) {
          const freshUnit = await tx.toolUnit.findUnique({ where: { id: freshHandover.toolUnitId } });
          const existingLog = await tx.toolUsageLog.findFirst({
            where: { handoverId: freshHandover.id },
          });

          if (freshUnit) {
            const prevDeducted = existingLog ? existingLog.usedMinutes : freshHandover.usedMinutes;
            const maxCap = freshUnit.maxLifeMinutes > 0 ? freshUnit.maxLifeMinutes : 0;
            const prevRemainingBeforeHandover = Math.min(
              maxCap,
              freshUnit.remainingLifeMinutes + prevDeducted
            );
            const nextUnitRem = prevRemainingBeforeHandover - parsedUsage.usedMinutes;
            const nextActualDeducted = parsedUsage.usedMinutes;
            const diffDeducted = nextActualDeducted - prevDeducted;
            const nextUnitUsed = Math.max(0, freshUnit.usedLifeMinutes + diffDeducted);

            await tx.toolUnit.update({
              where: { id: freshUnit.id },
              data: {
                usedLifeMinutes: nextUnitUsed,
                remainingLifeMinutes: nextUnitRem,
              },
            });

            if (existingLog) {
              await tx.toolUsageLog.update({
                where: { id: existingLog.id },
                data: {
                  usedMinutes: nextActualDeducted,
                  remainingAfter: nextUnitRem,
                  usageStartAt: parsedUsage.usageStartAt,
                  usageEndAt: parsedUsage.usageEndAt,
                  isUnused: parsedUsage.isUnused,
                  notes: `Koreksi Admin: ${cleanReason}`,
                },
              });
            } else {
              await tx.toolUsageLog.create({
                data: {
                  toolUnitId: freshUnit.id,
                  employeeId: freshHandover.fromEmployeeId,
                  loanTransactionId: freshHandover.loanTransactionId,
                  loanItemId: freshHandover.loanItemId,
                  handoverId: freshHandover.id,
                  usedMinutes: nextActualDeducted,
                  remainingAfter: nextUnitRem,
                  usageStartAt: parsedUsage.usageStartAt,
                  usageEndAt: parsedUsage.usageEndAt,
                  isUnused: parsedUsage.isUnused,
                  trackingSource: 'MANUAL',
                  actionType: 'HANDOVER',
                  notes: `Koreksi Admin: ${cleanReason}`,
                },
              });
            }
          }
        }

        // Jika handover sudah ACCEPTED dan penerima berubah, perbarui currentHolderId bila item masih dipinjam
        if (
          freshHandover.status === 'ACCEPTED' &&
          nextToId !== freshHandover.toEmployeeId &&
          freshItem &&
          freshItem.status === 'DIPINJAM' &&
          freshItem.currentHolderId === freshHandover.toEmployeeId
        ) {
          await tx.loanItem.update({
            where: { id: freshHandover.loanItemId },
            data: { currentHolderId: nextToId },
          });
        }

        const res = await tx.shiftHandover.update({
          where: { id },
          data: {
            toEmployeeId: nextToId,
            usedMinutes: parsedUsage.usedMinutes,
            usageStartAt: parsedUsage.usageStartAt,
            usageEndAt: parsedUsage.usageEndAt,
            isUnused: parsedUsage.isUnused,
            conditionNotes:
              conditionNotes !== undefined
                ? String(conditionNotes).trim() || null
                : freshHandover.conditionNotes,
            editedByAdminId: session.id,
            editedAt: new Date(),
            editReason: cleanReason,
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'KOREKSI_HANDOVER_ADMIN',
            adminId: session.id,
            adminName: session.name,
            details: `Admin ${session.name} mengoreksi pengalihan ${freshHandover.handoverNumber}: penerima ${handover.toEmployee.name} -> ${nextToEmp.name}, pakai ${freshHandover.usedMinutes} -> ${parsedUsage.usedMinutes} mnt. Alasan: ${cleanReason}`,
          },
        });

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
    }

    // -----------------------------------------------------------------
    // ADMIN_REVERT: Pembatalan/revert handover keliru (termasuk yang sudah ACCEPTED)
    // -----------------------------------------------------------------
    if (action === 'ADMIN_REVERT') {
      if (session.role === 'OPERATOR') {
        return NextResponse.json(
          { error: 'Akses ditolak. Hanya Toolman / Admin yang dapat membatalkan riwayat handover.' },
          { status: 403 }
        );
      }

      if (handover.status === 'REJECTED' || handover.status === 'CANCELLED') {
        return NextResponse.json(
          { error: `Handover sudah berstatus ${handover.status}.` },
          { status: 400 }
        );
      }

      const cleanReason = typeof editReason === 'string' ? editReason.trim() : '';
      if (!cleanReason) {
        return NextResponse.json(
          { error: 'Alasan pembatalan wajib diisi untuk pencatatan Audit Log.' },
          { status: 400 }
        );
      }

      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${handover.loanItemId}))`;

        const freshHandover = await tx.shiftHandover.findUnique({
          where: { id },
          include: { loanItem: { select: { id: true, status: true, currentHolderId: true } } },
        });
        if (!freshHandover) {
          throw new Error('Data pengalihan shift tidak ditemukan.');
        }

        const freshItem = freshHandover.loanItem;
        if (!freshItem || freshItem.status !== 'DIPINJAM') {
          throw new Error(
            'Item pinjaman sudah dikembalikan atau tidak berstatus DIPINJAM sehingga handover tidak dapat dibatalkan.'
          );
        }

        const previousStatus = freshHandover.status;
        const claimed = await tx.shiftHandover.updateMany({
          where: { id, status: { in: ['PENDING', 'ACCEPTED'] } },
          data: {
            status: 'CANCELLED',
            respondedAt: new Date(),
            editedByAdminId: session.id,
            editedAt: new Date(),
            editReason: cleanReason,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Handover sudah dibatalkan atau ditolak sebelumnya.');
        }

        let actualRestored = freshHandover.usedMinutes;
        if (freshHandover.toolUnitId) {
          const freshUnit = await tx.toolUnit.findUnique({ where: { id: freshHandover.toolUnitId } });
          const existingLog = await tx.toolUsageLog.findFirst({
            where: { handoverId: freshHandover.id },
          });
          actualRestored = existingLog ? existingLog.usedMinutes : freshHandover.usedMinutes;

          if (freshUnit && actualRestored > 0) {
            const maxCap = freshUnit.maxLifeMinutes > 0 ? freshUnit.maxLifeMinutes : 0;
            const restoredRem = Math.min(
              maxCap,
              freshUnit.remainingLifeMinutes + actualRestored
            );
            const restoredUsed = Math.max(0, freshUnit.usedLifeMinutes - actualRestored);

            await tx.toolUnit.update({
              where: { id: freshUnit.id },
              data: {
                remainingLifeMinutes: restoredRem,
                usedLifeMinutes: restoredUsed,
              },
            });
          }

          const byHandover = await tx.toolUsageLog.deleteMany({
            where: { handoverId: freshHandover.id },
          });
          if (byHandover.count === 0 && freshHandover.usedMinutes > 0) {
            const legacyLog = await tx.toolUsageLog.findFirst({
              where: {
                toolUnitId: freshHandover.toolUnitId,
                loanTransactionId: freshHandover.loanTransactionId,
                employeeId: freshHandover.fromEmployeeId,
                usedMinutes: freshHandover.usedMinutes,
                actionType: 'HANDOVER',
              },
              orderBy: { createdAt: 'desc' },
            });
            if (legacyLog) {
              await tx.toolUsageLog.delete({ where: { id: legacyLog.id } });
            }
          }
        }

        if (
          previousStatus === 'ACCEPTED' &&
          freshItem.status === 'DIPINJAM' &&
          freshItem.currentHolderId === freshHandover.toEmployeeId
        ) {
          await tx.loanItem.update({
            where: { id: freshHandover.loanItemId },
            data: { currentHolderId: freshHandover.fromEmployeeId },
          });
        }

        const res = await tx.shiftHandover.findUnique({ where: { id } });

        await tx.auditLog.create({
          data: {
            action: 'REVERT_HANDOVER_ADMIN',
            adminId: session.id,
            adminName: session.name,
            details: `Admin ${session.name} membatalkan pengalihan ${freshHandover.handoverNumber} (status sebelumnya: ${previousStatus}) dan memulihkan ${actualRestored} mnt umur pakai. Alasan: ${cleanReason}`,
          },
        });

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
    }

    if (handover.status !== 'PENDING') {
      return NextResponse.json(
        { error: `Pengalihan shift sudah diproses dengan status ${handover.status}.` },
        { status: 400 }
      );
    }

    if (action === 'ACCEPT') {
      if (session.role === 'OPERATOR' && session.employeeId !== handover.toEmployeeId) {
        return NextResponse.json(
          { error: 'Hanya Operator tujuan pengalihan yang berhak menerima serah terima ini.' },
          { status: 403 }
        );
      }

      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${handover.loanItemId}))`;
        const freshItem = await tx.loanItem.findUnique({
          where: { id: handover.loanItemId },
          include: { loanTransaction: { select: { status: true } } },
        });
        if (!freshItem || freshItem.status !== 'DIPINJAM' || freshItem.loanTransaction.status === 'SELESAI') {
          throw new Error(
            'Item pinjaman sudah dikembalikan atau selesai sehingga pengalihan shift tidak lagi berlaku.'
          );
        }

        const claimed = await tx.shiftHandover.updateMany({
          where: { id, status: 'PENDING' },
          data: {
            status: 'ACCEPTED',
            respondedAt: new Date(),
            conditionNotes: notes?.trim()
              ? `${handover.conditionNotes ? handover.conditionNotes + ' | ' : ''}Penerima: ${notes.trim()}`
              : handover.conditionNotes,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Pengalihan shift sudah diproses oleh permintaan lain.');
        }

        await tx.loanItem.update({
          where: { id: handover.loanItemId },
          data: { currentHolderId: handover.toEmployeeId },
        });

        const res = await tx.shiftHandover.findUnique({ where: { id } });

        await tx.auditLog.create({
          data: {
            action: 'TERIMA_PENGALIHAN_SHIFT',
            adminId: session.id,
            adminName: handover.toEmployee.name,
            details: `${handover.toEmployee.name} (${handover.toEmployee.nik}) menerima hak pinjam ${handover.handoverNumber} dari ${handover.fromEmployee.name} untuk ${handover.toolUnit?.unitCode || handover.loanItem.tool?.name || handover.loanItem.inventory?.name}.`,
          },
        });

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
    }

    if (action === 'REJECT' || action === 'CANCEL') {
      const isRecipient = session.employeeId === handover.toEmployeeId;
      const isSender = session.employeeId === handover.fromEmployeeId;
      if (session.role === 'OPERATOR') {
        if (action === 'REJECT' && !isRecipient) {
          return NextResponse.json(
            { error: 'Hanya Operator penerima yang dapat menolak oper shift masuk.' },
            { status: 403 }
          );
        }
        if (action === 'CANCEL' && !isSender) {
          return NextResponse.json(
            { error: 'Hanya Operator pengirim yang dapat membatalkan oper shift ini.' },
            { status: 403 }
          );
        }
      }

      const nextStatus = action === 'CANCEL' ? 'CANCELLED' : 'REJECTED';
      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${handover.loanItemId}))`;
        const freshItem = await tx.loanItem.findUnique({
          where: { id: handover.loanItemId },
          include: { loanTransaction: { select: { status: true } } },
        });
        if (!freshItem || freshItem.status !== 'DIPINJAM' || freshItem.loanTransaction.status === 'SELESAI') {
          throw new Error(
            'Item pinjaman sudah dikembalikan atau selesai sehingga pengalihan shift tidak lagi berlaku.'
          );
        }

        const claimed = await tx.shiftHandover.updateMany({
          where: { id, status: 'PENDING' },
          data: {
            status: nextStatus,
            respondedAt: new Date(),
            conditionNotes: notes?.trim()
              ? `${handover.conditionNotes ? handover.conditionNotes + ' | ' : ''}${nextStatus}: ${notes.trim()}`
              : handover.conditionNotes,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Pengalihan shift sudah diproses oleh permintaan lain.');
        }

        if (handover.toolUnitId) {
          const freshUnit = await tx.toolUnit.findUnique({ where: { id: handover.toolUnitId } });
          const existingLog = await tx.toolUsageLog.findFirst({
            where: { handoverId: handover.id },
          });
          const restoreMinutes = existingLog ? existingLog.usedMinutes : handover.usedMinutes;

          if (freshUnit && restoreMinutes > 0) {
            const maxCap = freshUnit.maxLifeMinutes > 0 ? freshUnit.maxLifeMinutes : 0;
            const restoredRemaining = Math.min(
              maxCap,
              freshUnit.remainingLifeMinutes + restoreMinutes
            );
            const restoredUsed = Math.max(0, freshUnit.usedLifeMinutes - restoreMinutes);

            await tx.toolUnit.update({
              where: { id: freshUnit.id },
              data: {
                remainingLifeMinutes: restoredRemaining,
                usedLifeMinutes: restoredUsed,
              },
            });
          }

          const deletedByHandover = await tx.toolUsageLog.deleteMany({
            where: { handoverId: handover.id },
          });
          if (deletedByHandover.count === 0 && handover.usedMinutes > 0) {
            const matchingLog = await tx.toolUsageLog.findFirst({
              where: {
                toolUnitId: handover.toolUnitId,
                loanTransactionId: handover.loanTransactionId,
                employeeId: handover.fromEmployeeId,
                usedMinutes: handover.usedMinutes,
                actionType: 'HANDOVER',
              },
              orderBy: { createdAt: 'desc' },
            });
            if (matchingLog) {
              await tx.toolUsageLog.delete({ where: { id: matchingLog.id } });
            }
          }
        }

        const res = await tx.shiftHandover.findUnique({ where: { id } });

        if (nextStatus === 'REJECTED') {
          await tx.notification.create({
            data: {
              title: `Pengalihan Shift Ditolak (${handover.handoverNumber})`,
              message: `${handover.toEmployee.name} menolak serah terima item ${handover.toolUnit?.unitCode || handover.loanItem.tool?.name}. Tanggung jawab barang tetap berada pada Anda.`,
              type: 'DANGER',
              targetRole: 'OPERATOR',
              employeeId: handover.fromEmployeeId,
              link: '/operator',
            },
          });
        }

        await tx.auditLog.create({
          data: {
            action: nextStatus === 'REJECTED' ? 'TOLAK_PENGALIHAN_SHIFT' : 'BATAL_PENGALIHAN_SHIFT',
            adminId: session.id,
            adminName: session.name || 'Operator',
            details: `Pengalihan shift ${handover.handoverNumber} berstatus ${nextStatus} (${notes || 'tanpa catatan tambahan'}).`,
          },
        });

        return res;
      });

      if (action === 'REJECT') {
        await dispatchPushToUsers({
          employeeIds: [handover.fromEmployeeId],
          payload: {
            title: `Oper Shift Ditolak (${handover.handoverNumber})`,
            body: `${handover.toEmployee.name} menolak serah terima ${handover.toolUnit?.unitCode || handover.loanItem.tool?.name || 'unit'}. Barang tetap menjadi tanggung jawab Anda.`,
            url: '/operator',
            tag: `handover-rej-${handover.handoverNumber}`,
            urgent: true,
          },
        });
      }

      return NextResponse.json({ success: true, data: updated });
    }

    return NextResponse.json({ error: 'Aksi tidak dikenali.' }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isConflict =
      message.includes('sudah diproses') ||
      message.includes('sudah dibatalkan') ||
      message.includes('sudah dikembalikan') ||
      message.includes('sudah diasah') ||
      message.includes('tidak aktif');
    return NextResponse.json(
      { error: isConflict ? message : 'Gagal memproses persetujuan pengalihan shift: ' + message },
      { status: isConflict ? 400 : 500 }
    );
  }
}
