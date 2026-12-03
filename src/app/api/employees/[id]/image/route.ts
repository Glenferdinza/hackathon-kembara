import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { decodeItemImageDataUrl } from '@/lib/item-image';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const { id } = await context.params;
    if (auth.session.role === 'OPERATOR' && auth.session.employeeId !== id) {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
    }

    const row = await prisma.employee.findUnique({
      where: { id },
      select: {
        imageData: true,
        user: { select: { imageData: true } },
      },
    });

    const rawData = row?.imageData || row?.user?.imageData || null;
    const decoded = rawData ? decodeItemImageDataUrl(rawData) : null;
    if (!decoded) {
      return NextResponse.json({ error: 'Foto karyawan belum diunggah.' }, { status: 404 });
    }

    return new Response(new Uint8Array(decoded.bytes), {
      headers: {
        'Content-Type': decoded.mime,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  } catch (err) {
    console.error('[api/employees/[id]/image GET]', err);
    return NextResponse.json({ error: 'Gagal memuat foto karyawan.' }, { status: 500 });
  }
}
