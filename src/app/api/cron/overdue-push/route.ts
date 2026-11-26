import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { dispatchPushToUsers } from '@/lib/web-push';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const authHeader = request.headers.get('authorization')?.trim();
    const session = await getSession();

    const authorizedBySecret = Boolean(
      cronSecret && authHeader && authHeader === `Bearer ${cronSecret}`
    );
    const authorizedByAdmin = Boolean(
      session && (session.role === 'ADMIN' || session.role === 'SUPER_ADMIN')
    );

    if (!authorizedBySecret && !authorizedByAdmin) {
      return NextResponse.json(
        { error: 'Akses cron pengingat keterlambatan ditolak.' },
        { status: 401 }
      );
    }

    const now = new Date();
    const overdueLoans = await prisma.loanTransaction.findMany({
      where: {
        status: { not: 'SELESAI' },
        expectedReturnDate: { lt: now },
      },
      include: {
        employee: { select: { id: true, name: true, nik: true } },
        items: {
          where: { status: 'DIPINJAM' },
          select: {
            currentHolderId: true,
            tool: { select: { code: true, name: true } },
            toolUnit: { select: { unitCode: true } },
            inventory: { select: { code: true, name: true } },
          },
        },
      },
      orderBy: { expectedReturnDate: 'asc' },
      take: 50,
    });

    if (overdueLoans.length === 0) {
      return NextResponse.json({
        success: true,
        checked: 0,
        notifiedLoans: 0,
        pushDelivery: { sent: 0, failed: 0, removed: 0 },
      });
    }

    const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000);
    const recentOverdueNotifs = await prisma.notification.findMany({
      where: {
        type: 'OVERDUE',
        createdAt: { gte: cutoff },
      },
      select: { title: true },
    });

    const freshOverdueLoans = overdueLoans.filter(
      (loan) => !recentOverdueNotifs.some((n) => n.title.includes(loan.transactionNumber))
    );

    if (freshOverdueLoans.length === 0) {
      return NextResponse.json({
        success: true,
        checked: overdueLoans.length,
        notifiedLoans: 0,
        skippedAlreadyNotified: overdueLoans.length,
      });
    }

    const targetEmployeeIds = new Set<string>();
    const holderNotifications: Array<{
      txNumber: string;
      employeeId: string;
      summary: string;
    }> = [];

    for (const loan of freshOverdueLoans) {
      const holderId =
        loan.items.find((i) => i.currentHolderId)?.currentHolderId || loan.employeeId;
      targetEmployeeIds.add(holderId);

      const firstItem = loan.items[0];
      const itemSummary =
        firstItem?.toolUnit?.unitCode ||
        firstItem?.tool?.name ||
        firstItem?.inventory?.name ||
        'Perkakas Tool Room';

      holderNotifications.push({
        txNumber: loan.transactionNumber,
        employeeId: holderId,
        summary: itemSummary,
      });

      await prisma.notification.create({
        data: {
          title: `Transaksi Terlambat (${loan.transactionNumber})`,
          message: `Peminjaman atas nama ${loan.employee.name} (${itemSummary}) telah melewati tenggat pengembalian.`,
          type: 'OVERDUE',
          targetRole: 'ADMIN',
          employeeId: holderId,
          link: '/monitoring',
        },
      });
    }

    const adminPush = await dispatchPushToUsers({
      targetRoles: ['ADMIN', 'SUPER_ADMIN'],
      payload: {
        title: `${freshOverdueLoans.length} Peminjaman Melewati Tenggat`,
        body:
          freshOverdueLoans.length === 1
            ? `${freshOverdueLoans[0].transactionNumber} (${freshOverdueLoans[0].employee.name}) belum dikembalikan ke Tool Room.`
            : `${freshOverdueLoans.length} transaksi melewati tenggat kembali. Cek Monitoring Keterlambatan.`,
        url: '/monitoring',
        tag: 'ypti-overdue-admin',
        urgent: true,
      },
    });

    let operatorSent = 0;
    for (const h of holderNotifications) {
      const res = await dispatchPushToUsers({
        employeeIds: [h.employeeId],
        payload: {
          title: `Pengingat Pengembalian (${h.txNumber})`,
          body: `${h.summary} sudah melewati tenggat waktu. Segera kembalikan atau lakukan oper shift.`,
          url: '/operator/return',
          tag: `ypti-overdue-${h.txNumber}`,
          urgent: true,
        },
      });
      operatorSent += res.sent;
    }

    return NextResponse.json({
      success: true,
      checked: overdueLoans.length,
      notifiedLoans: freshOverdueLoans.length,
      adminPush,
      operatorSent,
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal menjalankan cron pengingat keterlambatan: ' + String(err) },
      { status: 500 }
    );
  }
}
