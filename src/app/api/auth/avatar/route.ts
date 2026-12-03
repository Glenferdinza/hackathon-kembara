import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { decodeItemImageDataUrl } from '@/lib/item-image';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const requestedUserId = searchParams.get('userId')?.trim();
    const targetUserId = requestedUserId || auth.session.id;

    if (auth.session.role === 'OPERATOR' && targetUserId !== auth.session.id) {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
    }

    const row = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        imageData: true,
        employee: { select: { imageData: true } },
      },
    });

    const rawData = row?.imageData || row?.employee?.imageData || null;
    const decoded = rawData ? decodeItemImageDataUrl(rawData) : null;
    if (!decoded) {
      return NextResponse.json({ error: 'Foto profil belum diunggah.' }, { status: 404 });
    }

    return new Response(new Uint8Array(decoded.bytes), {
      headers: {
        'Content-Type': decoded.mime,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (err) {
    console.error('[api/auth/avatar GET]', err);
    return NextResponse.json({ error: 'Gagal memuat foto profil.' }, { status: 500 });
  }
}
