import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { parsePaginationParams } from '@/lib/pagination';
import type { Prisma } from '@prisma/client';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const movementType = searchParams.get('movementType') || '';
    const itemType = searchParams.get('itemType') || '';
    const search = (searchParams.get('search') || '').trim();
    const from = searchParams.get('from') || '';
    const to = searchParams.get('to') || '';
    const { page, limit, skip } = parsePaginationParams(searchParams, 20);

    const where: Prisma.StockMovementWhereInput = {};
    if (movementType === 'MASUK' || movementType === 'KELUAR') where.movementType = movementType;
    if (itemType === 'TOOL' || itemType === 'INVENTORY') where.itemType = itemType;
    if (search) {
      where.OR = [
        { itemCode: { contains: search, mode: 'insensitive' } },
        { itemName: { contains: search, mode: 'insensitive' } },
        { actorName: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ];
    }
    const createdAt: Prisma.DateTimeFilter = {};
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) createdAt.gte = new Date(`${from}T00:00:00`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) createdAt.lte = new Date(`${to}T23:59:59.999`);
    if (createdAt.gte || createdAt.lte) where.createdAt = createdAt;

    const [rows, total, sums] = await Promise.all([
      prisma.stockMovement.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
      prisma.stockMovement.count({ where }),
      prisma.stockMovement.groupBy({ by: ['movementType'], where, _sum: { quantity: true } }),
    ]);

    const totals = { MASUK: 0, KELUAR: 0 };
    for (const s of sums) {
      if (s.movementType === 'MASUK' || s.movementType === 'KELUAR') totals[s.movementType] = s._sum.quantity || 0;
    }

    const res = NextResponse.json({
      data: rows,
      totals,
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
    res.headers.set('Cache-Control', 'private, no-store, max-age=0');
    return res;
  } catch (err) {
    console.error('[api/stock-movements GET]', err);
    return NextResponse.json({ error: 'Gagal memuat riwayat stok.' }, { status: 500 });
  }
}
