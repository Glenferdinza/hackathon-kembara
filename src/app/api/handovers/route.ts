import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { resolveUsageWindowInput } from '@/lib/usage-time';
import { dispatchPushToUsers } from '@/lib/web-push';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';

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

    if (proofImageData && String(proofImageData).length > 2_800_000) {
      return NextResponse.json(
        { error: 'Ukuran lampiran gambar bukti terlalu besar (maksimal 2 MB).' },
        { status: 400 }
      );
    }

    const loanItem = await prisma.loanItem.findUnique({
      where: { id: loanItemId },
      include: {
        loanTransaction: { include: { employee: true } },
        tool: true,
        inventory: true,
        toolUnit: true,
      },
    });

    if (!loanItem || loanItem.status !== 'DIPINJAM') {
      return NextResponse.json(
        { error: 'Item pinjaman tidak aktif atau sudah dikembalikan.' },
        { status: 400 }
      );
    }

    const activeHolderId = loanItem.currentHolderId || loanItem.loanTransaction.employeeId;
    if (session.role === 'OPERATOR' && session.employeeId !== activeHolderId) {
      return NextResponse.json(
        { error: 'Anda bukan pemegang aktif item ini sehingga tidak dapat mengalihkannya.' },
        { status: 403 }
      );
    }

    if (toEmployeeId === activeHolderId) {
      return NextResponse.json(
        { error: 'Operator penerima tidak boleh sama dengan pemegang saat ini.' },
        { status: 400 }
      );
    }

    const targetEmp = await prisma.employee.findUnique({ where: { id: toEmployeeId } });
    if (!targetEmp || targetEmp.status === 'NONAKTIF') {
      return NextResponse.json(
        { error: 'Operator penerima tidak ditemukan atau tidak aktif.' },
        { status: 400 }
      );
    }

    const [existingPending, pendingReturn] = await Promise.all([
      prisma.shiftHandover.findFirst({
        where: { loanItemId, status: 'PENDING' },
      }),
      prisma.returnRequest.findFirst({
        where: { loanItemId, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
      }),
    ]);

    if (existingPending) {
      return NextResponse.json(
        {
          error: `Item ini sudah memiliki pengalihan berstatus menunggu persetujuan (${existingPending.handoverNumber}).`,
        },
        { status: 400 }
      );
    }

    if (pendingReturn) {
      return NextResponse.json(
        {
          error: `Item ini sedang dalam antrean pengembalian (${pendingReturn.requestNumber}). Batalkan pengembalian terlebih dahulu jika ingin mengalihkan shift.`,
        },
        { status: 400 }
      );
    }

    const created = await prisma.$transaction(async (tx) => {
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
              employeeId: toEmployeeId,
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
        hov,
        fromName: fromHolder?.name || 'Operator',
        criticalUnitAlert,
      };
    });

    const itemLabel =
      loanItem.toolUnit?.unitCode || loanItem.tool?.name || loanItem.inventory?.name || 'Perkakas';

    await dispatchPushToUsers({
      employeeIds: [targetEmp.id],
      payload: {
        title: `Oper Shift Masuk (${created.hov.handoverNumber})`,
        body: `${created.fromName} mengalihkan ${itemLabel} ke Anda. Cek fisik & konfirmasi di Portal Operator.`,
        url: '/operator',
        tag: `handover-${created.hov.handoverNumber}`,
        urgent: true,
      },
    });

    if (created.criticalUnitAlert) {
      await dispatchPushToUsers({
        targetRoles: ['ADMIN', 'SUPER_ADMIN'],
        payload: {
          title: `Umur Tool Kritis (${created.criticalUnitAlert.unitCode})`,
          body: `Sisa umur pakai tinggal ${created.criticalUnitAlert.remainingAfter} menit (${created.criticalUnitAlert.pctLeft.toFixed(0)}%). Segera jadwalkan pengasahan.`,
          url: '/scan-tool',
          tag: `crit-life-admin-${created.criticalUnitAlert.unitCode}`,
          urgent: true,
        },
      });

      await dispatchPushToUsers({
        employeeIds: [targetEmp.id],
        payload: {
          title: `Umur Tool Kritis (${created.criticalUnitAlert.unitCode})`,
          body: `Sisa umur pakai tinggal ${created.criticalUnitAlert.remainingAfter} menit (${created.criticalUnitAlert.pctLeft.toFixed(0)}%). Segera kembalikan ke Tool Room setelah shift selesai.`,
          url: '/operator',
          tag: `crit-life-op-${created.criticalUnitAlert.unitCode}`,
          urgent: true,
        },
      });
    }

    return NextResponse.json({ success: true, data: created.hov });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal membuat pengalihan hak pinjam: ' + String(err) },
      { status: 500 }
    );
  }
}
