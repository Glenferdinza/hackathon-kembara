import { NextResponse } from 'next/server';
import { requireActiveSession } from '@/lib/auth';
import { GUIDEBOOK_META } from '@/lib/guidebook-data';
import { buildGuidebookDocxBuffer } from '@/lib/guidebook-docx';

export async function GET() {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const buffer = buildGuidebookDocxBuffer();
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${GUIDEBOOK_META.fileName}"`,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-store, max-age=0',
      },
    });
  } catch (err) {
    console.error('[api/help/guidebook GET]', err);
    return NextResponse.json(
      { error: 'Gagal menghasilkan berkas Buku Panduan (.docx).' },
      { status: 500 }
    );
  }
}
