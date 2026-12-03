import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireActiveSession } from '@/lib/auth';

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const isBundle = searchParams.get('bundle') === '1';

    const baseDir = path.join(process.cwd(), 'hardware', 'rfid-esp32');
    const mainPySource = await readFile(path.join(baseDir, 'main.py'), 'utf8');

    if (!isBundle) {
      return new NextResponse(mainPySource, {
        status: 200,
        headers: {
          'Content-Type': 'text/x-python; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    const [mfrc522Source, httpClientSource, setupPortalSource] = await Promise.all([
      readFile(path.join(baseDir, 'lib', 'mfrc522.py'), 'utf8'),
      readFile(path.join(baseDir, 'lib', 'http_client.py'), 'utf8'),
      readFile(path.join(baseDir, 'lib', 'setup_portal.py'), 'utf8'),
    ]);

    return NextResponse.json(
      {
        mainPy: mainPySource,
        files: [
          { path: '/lib/mfrc522.py', content: mfrc522Source },
          { path: '/lib/http_client.py', content: httpClientSource },
          { path: '/lib/setup_portal.py', content: setupPortalSource },
          { path: '/main.py', content: mainPySource },
        ],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[api/rfid/firmware GET]', err);
    return NextResponse.json(
      { error: 'File firmware ESP32 tidak ditemukan di server.' },
      { status: 404 }
    );
  }
}
