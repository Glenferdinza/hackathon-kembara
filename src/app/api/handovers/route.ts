import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';
import { dispatchPushToUsers } from '@/lib/web-push';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';
import { getMaxHandoversPerItem } from '@/lib/system-limits';

export async function GET() {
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

    if (session.role === 'OPERATOR' && !session.employeeId) {
      return NextResponse.json({ data: [] });
    }

    const where =
      session.role === 'OPERATOR' && session.employeeId
        ? {
            OR: [
              { toEmployeeId: session.employeeId },
              { fromEmployeeId: session.employeeId },
            ],
          }
        : {};

    const handovers = await prisma.shiftHandover.findMany({
      where,
      include: {
        fromEmployee: { select: { id: true, nik: true, name: true, shift: true, department: true } },
        toEmployee: { select: { id: true, nik: true, name: true, shift: true, department: true } },
        toolUnit: {
          select: {
            id: true,
            unitCode: true,
            maxLifeMinutes: true,
            remainingLifeMinutes: true,
            usedLifeMinutes: true,
            status: true,
          },
        },
        loanItem: {
          include: {
            tool: { select: { id: true, code: true, name: true, lifeAlertPercent: true } },
            inventory: { select: { id: true, code: true, name: true } },
          },
        },
        loanTransaction: {
          select: { id: true, transactionNumber: true, expectedReturnDate: true, purpose: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return NextResponse.json({ data: handovers });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memuat daftar pengalihan shift: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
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

    const body = await request.json();
    const {
      loanItemId,
      toEmployeeId,
      usedMinutes,
      startTime,
      endTime,
      usageStartAt,
      usageEndAt,
      isUnused = false,
      proofImageData,
      conditionNotes,
    } = body;

    if (!loanItemId || !toEmployeeId) {
      return NextResponse.json(
        { error: 'Item pinjaman dan Operator penerima pengalihan wajib dipilih.' },
        { status: 400 }
      );
    }

    const parsedUsage = resolveUsageWindowInput({
      isUnused: Boolean(isUnused),
      startTime,
      endTime,
      usageStartAt,
      usageEndAt,
      usedMinutes,
      referenceDate: new Date(),
    });

    if (parsedUsage.error) {
      return NextResponse.json({ error: parsedUsage.error }, { status: 400 });
    }

    if (proofImageData !== undefined && proofImageData !== null && String(proofImageData).trim() !== '') {
      const cleanImage = String(proofImageData).trim();
      if (cleanImage.length > 2_800_000) {
        return NextResponse.json(
          { error: 'Ukuran lampiran gambar bukti terlalu besar (maksimal 2 MB).' },
          { status: 400 }
        );
      }
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(cleanImage)) {
        return NextResponse.json(
          { error: 'Format foto bukti tidak valid. Gunakan gambar PNG, JPG, atau WEBP.' },
          { status: 400 }
        );
      }
    }

    const txResult = await prisma.$transaction(async (tx) => {
      const targetLoanItemId = String(loanItemId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${targetLoanItemId}))`;

      const loanItem = await tx.loanItem.findUnique({
        where: { id: targetLoanItemId },
        include: {
          loanTransaction: { include: { employee: true } },
          tool: true,
          inventory: true,
          toolUnit: true,
        },
      });

      if (!loanItem || loanItem.status !== 'DIPINJAM') {
        return {
          status: 400 as const,
          error: 'Item pinjaman tidak aktif atau sudah dikembalikan.',
        };
      }

      const activeHolderId = loanItem.currentHolderId || loanItem.loanTransaction.employeeId;
      if (session.role === 'OPERATOR' && session.employeeId !== activeHolderId) {
        return {
          status: 403 as const,
          error: 'Anda bukan pemegang aktif item ini sehingga tidak dapat mengalihkannya.',
        };
      }

      if (toEmployeeId === activeHolderId) {
        return {
          status: 400 as const,
          error: 'Operator penerima tidak boleh sama dengan pemegang saat ini.',
        };
      }

      const targetEmp = await tx.employee.findUnique({ where: { id: String(toEmployeeId) } });
      if (!targetEmp || targetEmp.status === 'NONAKTIF') {
        return {
          status: 400 as const,
          error: 'Operator penerima tidak ditemukan atau tidak aktif.',
        };
      }

      const [existingPending, pendingReturn] = await Promise.all([
        tx.shiftHandover.findFirst({
          where: { loanItemId: targetLoanItemId, status: 'PENDING' },
        }),
        tx.returnRequest.findFirst({
          where: { loanItemId: targetLoanItemId, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
        }),
      ]);

      if (existingPending) {
        return {
          status: 400 as const,
          error: `Item ini sudah memiliki pengalihan berstatus menunggu persetujuan (${existingPending.handoverNumber}).`,
        };
      }

      if (pendingReturn) {
        return {
          status: 400 as const,
          error: `Item ini sedang dalam antrean pengembalian (${pendingReturn.requestNumber}). Batalkan pengembalian terlebih dahulu jika ingin mengalihkan shift.`,
        };
      }

      const maxHandovers = getMaxHandoversPerItem();
      if (maxHandovers > 0) {
        const acceptedCount = await tx.shiftHandover.count({
          where: { loanItemId: targetLoanItemId, status: 'ACCEPTED' },
        });
        if (acceptedCount >= maxHandovers) {
          return {
            status: 400 as const,
            error: `Batas oper shift untuk item ini sudah tercapai (${acceptedCount}/${maxHandovers} kali). Kembalikan alat ke Tool Room untuk dicek sebelum dipinjam ulang.`,
          };
        }
      }

      const handoverNumber = await nextSequentialDocNumberTx(tx, 'HOV');
      const freshUnit = loanItem.toolUnitId
        ? await tx.toolUnit.findUnique({ where: { id: loanItem.toolUnitId } })
        : null;

      let remainingAfter = freshUnit?.remainingLifeMinutes ?? 0;
      const recordedUsedMinutes = parsedUsage.usedMinutes;
      let criticalUnitAlert: { unitCode: string; remainingAfter: number; pctLeft: number } | null =
        null;

      const hov = await tx.shiftHandover.create({
        data: {
          handoverNumber,
          loanTransactionId: loanItem.loanTransactionId,
          loanItemId: loanItem.id,
          toolUnitId: loanItem.toolUnitId,
          fromEmployeeId: activeHolderId,
          toEmployeeId: targetEmp.id,
          usedMinutes: recordedUsedMinutes,
          usageStartAt: parsedUsage.usageStartAt,
          usageEndAt: parsedUsage.usageEndAt,
          isUnused: parsedUsage.isUnused,
          trackingSource: 'MANUAL',
          proofImageData: proofImageData || null,
          conditionNotes: conditionNotes?.trim() || null,
          status: 'PENDING',
        },
      });

      if (loanItem.toolUnitId && freshUnit) {
        const prevRemaining = freshUnit.remainingLifeMinutes;
        remainingAfter = Math.max(0, prevRemaining - recordedUsedMinutes);
        const actualDeducted = Math.max(0, prevRemaining - remainingAfter);

        await tx.toolUnit.update({
          where: { id: freshUnit.id },
          data: {
            usedLifeMinutes: { increment: actualDeducted },
            remainingLifeMinutes: remainingAfter,
          },
        });

        await tx.toolUsageLog.create({
          data: {
            toolUnitId: freshUnit.id,
            employeeId: activeHolderId,
            loanTransactionId: loanItem.loanTransactionId,
            loanItemId: loanItem.id,
            handoverId: hov.id,
            usedMinutes: actualDeducted,
            remainingAfter,
            usageStartAt: parsedUsage.usageStartAt,
            usageEndAt: parsedUsage.usageEndAt,
            isUnused: parsedUsage.isUnused,
            trackingSource: 'MANUAL',
            actionType: 'HANDOVER',
            notes:
              conditionNotes?.trim() ||
              (parsedUsage.isUnused
                ? `Belum sempat dipakai (0 menit) sebelum dialihkan ke ${targetEmp.name}`
                : `Pemakaian sebelum dialihkan ke ${targetEmp.name}`),
          },
        });

        const alertPct = loanItem.tool?.lifeAlertPercent || 15;
        const pctLeft =
          freshUnit.maxLifeMinutes > 0
            ? (remainingAfter / freshUnit.maxLifeMinutes) * 100
            : 100;

        if (pctLeft <= alertPct) {
          criticalUnitAlert = {
            unitCode: freshUnit.unitCode,
            remainingAfter,
            pctLeft,
          };
          await tx.notification.create({
            data: {
              title: `Peringatan Umur Pakai Kritis: ${freshUnit.unitCode}`,
              message: `Sisa umur pakai tinggal ${remainingAfter} menit (${pctLeft.toFixed(0)}%). Segera kembalikan ke Tool Room setelah shift selesai.`,
              type: 'DANGER',
              targetRole: 'ALL',
              employeeId: targetEmp.id,
              link: '/operator',
            },
          });
        }
      }

      const fromHolder = await tx.employee.findUnique({ where: { id: activeHolderId } });

      await tx.notification.create({
        data: {
          title: `Waiting List Pengalihan Shift (${handoverNumber})`,
          message: `${fromHolder?.name || 'Operator'} mengalihkan ${loanItem.toolUnit?.unitCode || loanItem.tool?.name || loanItem.inventory?.name} kepada Anda. Cek fisik lalu Terima/Tolak.`,
          type: 'WARNING',
          targetRole: 'OPERATOR',
          employeeId: targetEmp.id,
          link: '/operator',
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'AJUKAN_PENGALIHAN_SHIFT',
          adminId: session.id,
          adminName: fromHolder?.name || session.name || 'Operator',
          details: `Pengajuan alih pinjam ${handoverNumber} dari ${fromHolder?.name} ke ${targetEmp.name} (Pemakaian: ${recordedUsedMinutes} mnt, Sisa umur: ${remainingAfter} mnt).`,
        },
      });

      return {
        status: 200 as const,
        hov,
        fromName: fromHolder?.name || 'Operator',
        targetEmpId: targetEmp.id,
        itemLabel:
          loanItem.toolUnit?.unitCode ||
          loanItem.tool?.name ||
          loanItem.inventory?.name ||
          'Perkakas',
        criticalUnitAlert,
      };
    });

    if (txResult.status !== 200) {
      return NextResponse.json({ error: txResult.error }, { status: txResult.status });
    }

    await dispatchPushToUsers({
      employeeIds: [txResult.targetEmpId],
      payload: {
        title: `Oper Shift Masuk (${txResult.hov.handoverNumber})`,
        body: `${txResult.fromName} mengalihkan ${txResult.itemLabel} ke Anda. Cek fisik & konfirmasi di Portal Operator.`,
        url: '/operator',
        tag: `handover-${txResult.hov.handoverNumber}`,
        urgent: true,
      },
    });

    if (txResult.criticalUnitAlert) {
      await dispatchPushToUsers({
        targetRoles: ['ADMIN', 'SUPER_ADMIN'],
        payload: {
          title: `Umur Tool Kritis (${txResult.criticalUnitAlert.unitCode})`,
          body: `Sisa umur pakai tinggal ${txResult.criticalUnitAlert.remainingAfter} menit (${txResult.criticalUnitAlert.pctLeft.toFixed(0)}%). Segera jadwalkan pengasahan.`,
          url: '/scan-tool',
          tag: `crit-life-admin-${txResult.criticalUnitAlert.unitCode}`,
          urgent: true,
        },
      });

      await dispatchPushToUsers({
        employeeIds: [txResult.targetEmpId],
        payload: {
          title: `Umur Tool Kritis (${txResult.criticalUnitAlert.unitCode})`,
          body: `Sisa umur pakai tinggal ${txResult.criticalUnitAlert.remainingAfter} menit (${txResult.criticalUnitAlert.pctLeft.toFixed(0)}%). Segera kembalikan ke Tool Room setelah shift selesai.`,
          url: '/operator',
          tag: `crit-life-op-${txResult.criticalUnitAlert.unitCode}`,
          urgent: true,
        },
      });
    }

    return NextResponse.json({ success: true, data: txResult.hov });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal membuat pengalihan hak pinjam: ' + String(err) },
      { status: 500 }
    );
  }
}
