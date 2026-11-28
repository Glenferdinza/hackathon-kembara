import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { dispatchPushToUsers } from '@/lib/web-push';

export const dynamic = 'force-dynamic';

function timingSafeBearerMatch(authHeader?: string, secret?: string): boolean {
  if (!authHeader || !secret) return false;
  const expected = `Bearer ${secret}`;
  const bufA = Buffer.from(authHeader, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const authHeader = request.headers.get('authorization')?.trim();
    const session = await getSession();

    const authorizedBySecret = timingSafeBearerMatch(authHeader, cronSecret);
    const authorizedByAdmin = Boolean(
      session && !session.mustChangePassword && (session.role === 'ADMIN' || session.role === 'SUPER_ADMIN')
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
      take: 500,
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

    const notifiedMarkers = new Set(recentOverdueNotifs.map((n) => n.title));
    const freshOverdueLoans = overdueLoans.filter((loan) => {
      const marker = `(${loan.transactionNumber})`;
      for (const title of notifiedMarkers) {
        if (title.includes(marker)) return false;
      }
      return true;
    });

    if (freshOverdueLoans.length === 0) {
      return NextResponse.json({
        success: true,
        checked: overdueLoans.length,
        notifiedLoans: 0,
        skippedAlreadyNotified: overdueLoans.length,
      });
    }

    const holderNotifications: Array<{
      txNumber: string;
      employeeId: string;
      summary: string;
    }> = [];

    const notificationPayloads: Array<{
      title: string;
      message: string;
      type: string;
      targetRole: string;
      employeeId: string;
      link: string;
    }> = [];

    for (const loan of freshOverdueLoans) {
      const itemsByHolder = new Map<string, string[]>();
      for (const item of loan.items) {
        const itemHolderId = item.currentHolderId || loan.employeeId;
        const label =
          item.toolUnit?.unitCode ||
          item.tool?.name ||
          item.inventory?.name ||
          'Perkakas Tool Room';
        const list = itemsByHolder.get(itemHolderId) || [];
        list.push(label);
        itemsByHolder.set(itemHolderId, list);
      }

      if (itemsByHolder.size === 0) {
        itemsByHolder.set(loan.employeeId, ['Perkakas Tool Room']);
      }

      const uniqueHolders = Array.from(itemsByHolder.keys());
      const allItemLabels = Array.from(itemsByHolder.values()).flat();
      const adminSummary = allItemLabels.slice(0, 3).join(', ') || 'Perkakas Tool Room';

      for (const [holderId, labels] of itemsByHolder.entries()) {
        const holderSummary = labels.slice(0, 3).join(', ') || 'Perkakas Tool Room';
        holderNotifications.push({
          txNumber: loan.transactionNumber,
          employeeId: holderId,
          summary: holderSummary,
        });

        notificationPayloads.push({
          title: `Pengingat Pengembalian (${loan.transactionNumber})`,
          message: `${holderSummary} sudah melewati tenggat pengembalian. Segera kembalikan atau lakukan oper shift.`,
          type: 'OVERDUE',
          targetRole: 'OPERATOR',
          employeeId: holderId,
          link: '/operator/return',
        });
      }

      notificationPayloads.push({
        title: `Transaksi Terlambat (${loan.transactionNumber})`,
        message: `Peminjaman atas nama ${loan.employee.name} (${adminSummary}) telah melewati tenggat pengembalian.`,
        type: 'OVERDUE',
        targetRole: 'ADMIN',
        employeeId: uniqueHolders[0] || loan.employeeId,
        link: '/monitoring',
      });
    }

    if (notificationPayloads.length > 0) {
      await prisma.notification.createMany({ data: notificationPayloads });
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
    for (let i = 0; i < holderNotifications.length; i += 5) {
      const batch = holderNotifications.slice(i, i + 5);
      const results = await Promise.allSettled(
        batch.map((h) =>
          dispatchPushToUsers({
            employeeIds: [h.employeeId],
            payload: {
              title: `Pengingat Pengembalian (${h.txNumber})`,
              body: `${h.summary} sudah melewati tenggat waktu. Segera kembalikan atau lakukan oper shift.`,
              url: '/operator/return',
              tag: `ypti-overdue-${h.txNumber}`,
              urgent: true,
            },
          })
        )
      );
      for (const res of results) {
        if (res.status === 'fulfilled') {
          operatorSent += res.value.sent;
        }
      }
    }

    return NextResponse.json({
      success: true,
      checked: overdueLoans.length,
      notifiedLoans: freshOverdueLoans.length,
      adminPush,
      operatorSent,
    });
  } catch (err) {
    console.error('[api/cron/overdue-push GET]', err);
    return NextResponse.json(
      { error: 'Gagal menjalankan cron pengingat keterlambatan.' },
      { status: 500 }
    );
  }
}
