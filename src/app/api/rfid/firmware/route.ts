import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireActiveSession } from '@/lib/auth';

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

export async function GET() {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;

    const mainPyPath = path.join(process.cwd(), 'hardware', 'rfid-esp32', 'main.py');
    const source = await readFile(mainPyPath, 'utf8');
    return new NextResponse(source, {
      status: 200,
      headers: {
        'Content-Type': 'text/x-python; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[api/rfid/firmware GET]', err);
    return NextResponse.json(
      { error: 'File firmware main.py tidak ditemukan di server.' },
      { status: 404 }
    );
  }
}
