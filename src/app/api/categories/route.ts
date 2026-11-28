import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

export async function GET() {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;
    const categories = await prisma.category.findMany({
      orderBy: { name: 'asc' },
    });
    return NextResponse.json({ data: categories });
  } catch (err) {
    console.error('[api/categories GET]', err);
    return NextResponse.json({ error: 'Gagal memuat kategori data.' }, { status: 500 });
  }
}
