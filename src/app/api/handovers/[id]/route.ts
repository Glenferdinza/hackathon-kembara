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
          { error: 'Akses ditolak. Hanya Admin Tool Room yang dapat mengoreksi pengalihan shift.' },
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
        const diffUsed = parsedUsage.usedMinutes - handover.usedMinutes;
        const isActiveHandover = handover.status === 'PENDING' || handover.status === 'ACCEPTED';

        if (isActiveHandover && handover.toolUnitId && handover.toolUnit) {
          const nextUnitUsed = Math.max(0, handover.toolUnit.usedLifeMinutes + diffUsed);
          const nextUnitRem = Math.max(
            0,
            Math.min(handover.toolUnit.maxLifeMinutes, handover.toolUnit.remainingLifeMinutes - diffUsed)
          );

          await tx.toolUnit.update({
            where: { id: handover.toolUnitId },
            data: {
              usedLifeMinutes: nextUnitUsed,
              remainingLifeMinutes: nextUnitRem,
            },
          });

          const existingLog = await tx.toolUsageLog.findFirst({
            where: { handoverId: handover.id },
          });

          if (existingLog) {
            await tx.toolUsageLog.update({
              where: { id: existingLog.id },
              data: {
                usedMinutes: parsedUsage.usedMinutes,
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
                toolUnitId: handover.toolUnitId,
                employeeId: handover.fromEmployeeId,
                loanTransactionId: handover.loanTransactionId,
                loanItemId: handover.loanItemId,
                handoverId: handover.id,
                usedMinutes: parsedUsage.usedMinutes,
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

        // Jika handover sudah ACCEPTED dan penerima berubah, perbarui currentHolderId bila item masih dipinjam
        if (
          handover.status === 'ACCEPTED' &&
          nextToId !== handover.toEmployeeId &&
          handover.loanItem.status === 'DIPINJAM' &&
          handover.loanItem.currentHolderId === handover.toEmployeeId
        ) {
          await tx.loanItem.update({
            where: { id: handover.loanItemId },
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
                : handover.conditionNotes,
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
            details: `Admin ${session.name} mengoreksi pengalihan ${handover.handoverNumber}: penerima ${handover.toEmployee.name} -> ${nextToEmp.name}, pakai ${handover.usedMinutes} -> ${parsedUsage.usedMinutes} mnt. Alasan: ${cleanReason}`,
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
          { error: 'Akses ditolak. Hanya Admin Tool Room yang dapat membatalkan riwayat handover.' },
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
        if (handover.toolUnitId && handover.toolUnit) {
          const restoredRem = Math.min(
            handover.toolUnit.maxLifeMinutes,
            handover.toolUnit.remainingLifeMinutes + handover.usedMinutes
          );
          const restoredUsed = Math.max(0, handover.toolUnit.usedLifeMinutes - handover.usedMinutes);

          await tx.toolUnit.update({
            where: { id: handover.toolUnitId },
            data: {
              remainingLifeMinutes: restoredRem,
              usedLifeMinutes: restoredUsed,
            },
          });

          const byHandover = await tx.toolUsageLog.deleteMany({
            where: { handoverId: handover.id },
          });
          if (byHandover.count === 0 && handover.usedMinutes > 0) {
            const legacyLog = await tx.toolUsageLog.findFirst({
              where: {
                toolUnitId: handover.toolUnitId,
                loanTransactionId: handover.loanTransactionId,
                employeeId: handover.fromEmployeeId,
                usedMinutes: handover.usedMinutes,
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
          handover.status === 'ACCEPTED' &&
          handover.loanItem.status === 'DIPINJAM' &&
          handover.loanItem.currentHolderId === handover.toEmployeeId
        ) {
          await tx.loanItem.update({
            where: { id: handover.loanItemId },
            data: { currentHolderId: handover.fromEmployeeId },
          });
        }

        const res = await tx.shiftHandover.update({
          where: { id },
          data: {
            status: 'CANCELLED',
            respondedAt: new Date(),
            editedByAdminId: session.id,
            editedAt: new Date(),
            editReason: cleanReason,
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'REVERT_HANDOVER_ADMIN',
            adminId: session.id,
            adminName: session.name,
            details: `Admin ${session.name} membatalkan pengalihan ${handover.handoverNumber} (status sebelumnya: ${handover.status}) dan memulihkan ${handover.usedMinutes} mnt umur pakai. Alasan: ${cleanReason}`,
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
        await tx.loanItem.update({
          where: { id: handover.loanItemId },
          data: { currentHolderId: handover.toEmployeeId },
        });

        const res = await tx.shiftHandover.update({
          where: { id },
          data: {
            status: 'ACCEPTED',
            respondedAt: new Date(),
            conditionNotes: notes?.trim()
              ? `${handover.conditionNotes ? handover.conditionNotes + ' | ' : ''}Penerima: ${notes.trim()}`
              : handover.conditionNotes,
          },
        });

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
      if (session.role === 'OPERATOR' && !isRecipient && !isSender) {
        return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
      }

      const nextStatus = action === 'CANCEL' ? 'CANCELLED' : 'REJECTED';
      const updated = await prisma.$transaction(async (tx) => {
        if (handover.toolUnitId && handover.toolUnit) {
          if (handover.usedMinutes > 0) {
            const restoredRemaining = Math.min(
              handover.toolUnit.maxLifeMinutes,
              handover.toolUnit.remainingLifeMinutes + handover.usedMinutes
            );
            const restoredUsed = Math.max(0, handover.toolUnit.usedLifeMinutes - handover.usedMinutes);

            await tx.toolUnit.update({
              where: { id: handover.toolUnitId },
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

        const res = await tx.shiftHandover.update({
          where: { id },
          data: {
            status: nextStatus,
            respondedAt: new Date(),
            conditionNotes: notes?.trim()
              ? `${handover.conditionNotes ? handover.conditionNotes + ' | ' : ''}${nextStatus}: ${notes.trim()}`
              : handover.conditionNotes,
          },
        });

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
    return NextResponse.json(
      { error: 'Gagal memproses persetujuan pengalihan shift: ' + String(err) },
      { status: 500 }
    );
  }
}
