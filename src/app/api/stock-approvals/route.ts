import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

const VALID_STATUS = new Set(['MENUNGGU_SUPER_ADMIN', 'DISETUJUI', 'DITOLAK', 'DIBATALKAN']);

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || '';

    const where = VALID_STATUS.has(status) ? { status } : {};
    const [rows, pendingCount] = await Promise.all([
      prisma.stockApproval.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        take: 200,
      }),
      prisma.stockApproval.count({ where: { status: 'MENUNGGU_SUPER_ADMIN' } }),
    ]);

    const res = NextResponse.json({ data: rows, pendingCount });
    res.headers.set('Cache-Control', 'private, no-store, max-age=0');
    return res;
  } catch (err) {
    console.error('[api/stock-approvals GET]', err);
    return NextResponse.json({ error: 'Gagal memuat daftar persetujuan stok.' }, { status: 500 });
  }
}
