import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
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
    const { action, rejectionReason } = body;

    const retReq = await prisma.returnRequest.findUnique({
      where: { id },
      include: {
        employee: true,
        toolUnit: true,
        loanItem: {
          include: { tool: true, inventory: true },
        },
      },
    });

    if (!retReq) {
      return NextResponse.json({ error: 'Pengajuan pengembalian tidak ditemukan.' }, { status: 404 });
    }

    if (retReq.status !== 'MENUNGGU_VERIFIKASI_ADMIN') {
      return NextResponse.json(
        { error: `Pengajuan sudah berstatus ${retReq.status}.` },
        { status: 400 }
      );
    }

    if (action === 'CANCEL') {
      if (session.role === 'OPERATOR' && session.employeeId !== retReq.employeeId) {
        return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
      }

      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.returnRequest.updateMany({
          where: { id, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
          data: {
            status: 'DIBATALKAN',
            rejectionReason: 'Dibatalkan oleh Operator sebelum verifikasi fisik',
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Pengajuan pengembalian sudah diproses atau diverifikasi sebelumnya.');
        }

        const res = await tx.returnRequest.findUniqueOrThrow({ where: { id } });

        await tx.auditLog.create({
          data: {
            action: 'BATAL_PENGEMBALIAN_OPERATOR',
            adminId: session.id,
            adminName: retReq.employee.name,
            details: `Operator ${retReq.employee.name} membatalkan pengajuan pengembalian ${retReq.requestNumber}.`,
          },
        });

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
    }

    if (action === 'ADMIN_REJECT') {
      if (session.role === 'OPERATOR') {
        return NextResponse.json(
          { error: 'Hanya Toolman / Admin yang berhak menolak verifikasi pengembalian.' },
          { status: 403 }
        );
      }

      const reasonText =
        rejectionReason?.trim() || 'Fisik barang belum diterima di loket Tool Room.';

      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.returnRequest.updateMany({
          where: { id, status: 'MENUNGGU_VERIFIKASI_ADMIN' },
          data: {
            status: 'DITOLAK_ADMIN',
            verifiedById: session.id,
            verifiedAt: new Date(),
            rejectionReason: reasonText,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Pengajuan pengembalian sudah diproses atau dibatalkan sebelumnya.');
        }

        const res = await tx.returnRequest.findUniqueOrThrow({ where: { id } });

        await tx.notification.create({
          data: {
            title: `Pengembalian Ditolak Loket (${retReq.requestNumber})`,
            message: `Admin menolak pengajuan pengembalian ${retReq.toolUnit?.unitCode || retReq.loanItem.tool?.name || retReq.loanItem.inventory?.name}: ${reasonText}`,
            type: 'WARNING',
            targetRole: 'OPERATOR',
            employeeId: retReq.employeeId,
            link: '/operator/return',
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'TOLAK_PENGEMBALIAN_OPERATOR',
            adminId: session.id,
            adminName: session.name,
            details: `Admin ${session.name} menolak pengajuan pengembalian ${retReq.requestNumber}: ${reasonText}`,
          },
        });

        return res;
      });

      await dispatchPushToUsers({
        employeeIds: [retReq.employeeId],
        payload: {
          title: `Pengembalian Ditolak Loket (${retReq.requestNumber})`,
          body: reasonText,
          url: '/operator/return',
          tag: `retq-rej-${retReq.requestNumber}`,
          urgent: true,
        },
      });

      return NextResponse.json({ success: true, data: updated });
    }

    return NextResponse.json({ error: 'Aksi tidak dikenali.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memproses pengajuan pengembalian: ' + String(err) },
      { status: 500 }
    );
  }
}
