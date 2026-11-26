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
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const countOnly = searchParams.get('countOnly') === 'true';
    const statusFilter = searchParams.get('status') || '';

    if (countOnly) {
      if (session.role === 'OPERATOR' && !session.employeeId) {
        return NextResponse.json({ waitingVerifyCount: 0 });
      }
      const waitingVerifyCount = await prisma.returnRequest.count({
        where: {
          status: 'MENUNGGU_VERIFIKASI_ADMIN',
          ...(session.role === 'OPERATOR' && session.employeeId
            ? { employeeId: session.employeeId }
            : {}),
        },
      });
      return NextResponse.json({ waitingVerifyCount });
    }

    const where: Record<string, unknown> = {};
    if (session.role === 'OPERATOR') {
      if (!session.employeeId) {
        return NextResponse.json({ data: [] });
      }
      where.employeeId = session.employeeId;
    }
    if (statusFilter) {
      where.status = statusFilter;
    }

    const rows = await prisma.returnRequest.findMany({
      where,
      include: {
        employee: { select: { id: true, nik: true, name: true, department: true, shift: true } },
        verifiedBy: { select: { id: true, name: true } },
        toolUnit: {
          select: {
            id: true,
            unitCode: true,
            supplierCode: true,
            maxLifeMinutes: true,
            remainingLifeMinutes: true,
            usedLifeMinutes: true,
          },
        },
        loanItem: {
          include: {
            tool: { select: { id: true, code: true, name: true, location: true, unit: true } },
            inventory: { select: { id: true, code: true, name: true, location: true, unit: true } },
          },
        },
        loanTransaction: {
          select: {
            id: true,
            transactionNumber: true,
            loanDate: true,
            expectedReturnDate: true,
            purpose: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return NextResponse.json({ data: rows });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memuat antrean pengembalian: ' + String(err) },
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
      quantity,
      condition = 'BAIK',
      usedMinutes,
      startTime,
      endTime,
      usageStartAt,
      usageEndAt,
      isUnused = false,
      notes,
    } = body;

    if (!loanItemId) {
      return NextResponse.json(
        { error: 'Item pinjaman yang akan dikembalikan wajib dipilih.' },
        { status: 400 }
      );
    }

    const validConditions = ['BAIK', 'PERLU_ASAH', 'RUSAK', 'HILANG'];
    const cleanCondition = validConditions.includes(String(condition).toUpperCase())
      ? String(condition).toUpperCase()
      : 'BAIK';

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
          error: 'Item pinjaman tidak aktif atau sudah selesai dikembalikan.',
        };
      }

      const remainingToReturn = loanItem.quantity - loanItem.returnedQuantity;
      const reqQty = quantity !== undefined ? parseInt(String(quantity), 10) : remainingToReturn;
      if (isNaN(reqQty) || reqQty <= 0 || reqQty > remainingToReturn) {
        return {
          status: 400 as const,
          error: `Jumlah pengembalian harus antara 1 sampai ${remainingToReturn} unit.`,
        };
      }

      const activeHolderId = loanItem.currentHolderId || loanItem.loanTransaction.employeeId;
      if (session.role === 'OPERATOR' && session.employeeId !== activeHolderId) {
        return {
          status: 403 as const,
          error: 'Anda bukan pemegang aktif item ini sehingga tidak dapat mengajukannya.',
        };
      }

      const [pendingHandover, pendingReturn] = await Promise.all([
        tx.shiftHandover.findFirst({
          where: { loanItemId: loanItem.id, status: 'PENDING' },
        }),
        tx.returnRequest.findFirst({
          where: { loanItemId: loanItem.id, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
        }),
      ]);

      if (pendingHandover) {
        return {
          status: 400 as const,
          error: `Item ini sedang dalam pengalihan shift (${pendingHandover.handoverNumber}). Batalkan pengalihan terlebih dahulu sebelum mengembalikan ke Tool Room.`,
        };
      }

      if (pendingReturn) {
        return {
          status: 400 as const,
          error: `Item ini sudah diajukan pengembaliannya (${pendingReturn.requestNumber}) dan sedang menunggu verifikasi fisik Admin.`,
        };
      }

      const holder = await tx.employee.findUnique({ where: { id: activeHolderId } });
      if (!holder) {
        return {
          status: 404 as const,
          error: 'Data pemegang barang tidak ditemukan.',
        };
      }

      const requestNumber = await nextSequentialDocNumberTx(tx, 'RETQ');
      const req = await tx.returnRequest.create({
        data: {
          requestNumber,
          loanTransactionId: loanItem.loanTransactionId,
          loanItemId: loanItem.id,
          employeeId: holder.id,
          toolUnitId: loanItem.toolUnitId,
          quantity: reqQty,
          condition: cleanCondition,
          usedMinutes: parsedUsage.usedMinutes,
          usageStartAt: parsedUsage.usageStartAt,
          usageEndAt: parsedUsage.usageEndAt,
          isUnused: parsedUsage.isUnused,
          trackingSource: 'MANUAL',
          notes: notes?.trim() || null,
          status: 'MENUNGGU_VERIFIKASI_ADMIN',
        },
      });

      const itemLabel =
        loanItem.toolUnit?.unitCode ||
        loanItem.tool?.name ||
        loanItem.inventory?.name ||
        'Perkakas';

      await tx.notification.create({
        data: {
          title: `Pengembalian Operator Menunggu Verifikasi (${requestNumber})`,
          message: `${holder.name} (${holder.nik}) mengajukan pengembalian ${itemLabel} (${reqQty} unit, kondisi ${cleanCondition}, pakai ${parsedUsage.usedMinutes} menit). Periksa fisik di loket.`,
          type: cleanCondition === 'BAIK' ? 'INFO' : 'WARNING',
          targetRole: 'ADMIN',
          link: '/returns',
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'AJUKAN_PENGEMBALIAN_OPERATOR',
          adminId: session.id,
          adminName: holder.name,
          details: `Operator ${holder.name} (${holder.nik}) mengajukan pengembalian ${requestNumber} untuk ${itemLabel} (${reqQty} unit, kondisi ${cleanCondition}, pemakaian ${parsedUsage.usedMinutes} menit).`,
        },
      });

      return {
        status: 200 as const,
        req,
        reqQty,
        holderName: holder.name,
        itemLabel,
      };
    });

    if (txResult.status !== 200) {
      return NextResponse.json({ error: txResult.error }, { status: txResult.status });
    }

    await dispatchPushToUsers({
      targetRoles: ['ADMIN', 'SUPER_ADMIN'],
      payload: {
        title: `Pengembalian Operator Masuk (${txResult.req.requestNumber})`,
        body: `${txResult.holderName} mengajukan pengembalian ${txResult.itemLabel} (${txResult.reqQty} unit, kondisi ${cleanCondition}).`,
        url: '/returns',
        tag: `retq-${txResult.req.requestNumber}`,
        urgent: cleanCondition !== 'BAIK',
      },
    });

    return NextResponse.json({ success: true, data: txResult.req });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal mengirim pengajuan pengembalian: ' + String(err) },
      { status: 500 }
    );
  }
}
