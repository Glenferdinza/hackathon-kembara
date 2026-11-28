import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isSessionSecretConfigured } from '@/lib/session-token';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!isSessionSecretConfigured()) {
    console.error('[api/health GET] SESSION_SECRET atau NEXTAUTH_SECRET belum dikonfigurasi pada production.');
    return NextResponse.json(
      {
        status: 'error',
        database: 'unknown',
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json(
      {
        status: 'ok',
        database: 'connected',
        timestamp: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('[api/health GET]', err);
    return NextResponse.json(
      {
        status: 'error',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
