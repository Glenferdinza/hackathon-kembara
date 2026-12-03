import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { decodeItemImageDataUrl } from '@/lib/item-image';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const { id } = await context.params;
    const row = await prisma.inventory.findUnique({ where: { id }, select: { imageData: true } });
    const decoded = row?.imageData ? decodeItemImageDataUrl(row.imageData) : null;
    if (!decoded) {
      return NextResponse.json({ error: 'Foto inventaris belum diunggah.' }, { status: 404 });
    }

    return new Response(new Uint8Array(decoded.bytes), {
      headers: {
        'Content-Type': decoded.mime,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (err) {
    console.error('[api/inventories/[id]/image GET]', err);
    return NextResponse.json({ error: 'Gagal memuat foto.' }, { status: 500 });
  }
}
