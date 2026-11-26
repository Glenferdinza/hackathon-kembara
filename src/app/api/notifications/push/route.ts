import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import {
  dispatchPushToUsers,
  getVapidPublicKey,
  isWebPushConfigured,
} from '@/lib/web-push';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const endpoint = searchParams.get('endpoint')?.trim() || '';

    const [subscriptionCount, matchingSub] = await Promise.all([
      prisma.pushSubscription.count({ where: { userId: session.id } }),
      endpoint
        ? prisma.pushSubscription.findUnique({
            where: { endpoint },
            select: { id: true, userId: true },
          })
        : Promise.resolve(null),
    ]);

    return NextResponse.json({
      configured: isWebPushConfigured(),
      publicKey: getVapidPublicKey(),
      subscriptionCount,
      subscribed: Boolean(matchingSub && matchingSub.userId === session.id),
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memeriksa status langganan notifikasi: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengaktifkan notifikasi.' },
        { status: 403 }
      );
    }

    if (!isWebPushConfigured()) {
      return NextResponse.json(
        {
          error:
            'Kunci VAPID Web Push belum dikonfigurasi di server. Hubungi tim IT untuk menambahkan Environment Variables.',
        },
        { status: 503 }
      );
    }

    const body = (await request.json()) as {
      action?: string;
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
      userAgent?: string;
    };

    if (body?.action === 'TEST') {
      const targetUrl = session.role === 'OPERATOR' ? '/operator' : '/';
      const res = await dispatchPushToUsers({
        userIds: [session.id],
        payload: {
          title: 'Uji Notifikasi Push PT YPTI Berhasil',
          body: `Perangkat ${session.name || session.email} siap menerima notifikasi latar belakang.`,
          url: targetUrl,
          tag: 'ypti-push-test',
          urgent: false,
        },
      });
      return NextResponse.json({ success: true, delivery: res });
    }

    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.trim() : '';
    const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh.trim() : '';
    const auth = typeof body?.keys?.auth === 'string' ? body.keys.auth.trim() : '';
    const userAgent =
      typeof body?.userAgent === 'string' ? body.userAgent.trim().slice(0, 250) : null;

    if (!endpoint.startsWith('https://') || !p256dh || !auth) {
      return NextResponse.json(
        { error: 'Payload langganan Web Push browser tidak lengkap atau tidak valid.' },
        { status: 400 }
      );
    }

    const saved = await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: {
        userId: session.id,
        employeeId: session.employeeId || null,
        role: session.role,
        endpoint,
        p256dh,
        auth,
        userAgent,
        lastActiveAt: new Date(),
      },
      update: {
        userId: session.id,
        employeeId: session.employeeId || null,
        role: session.role,
        p256dh,
        auth,
        userAgent,
        lastActiveAt: new Date(),
      },
    });

    return NextResponse.json({
      success: true,
      id: saved.id,
      subscribed: true,
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal menyimpan langganan notifikasi perangkat: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      endpoint?: string;
      all?: boolean;
    };

    if (body.all) {
      await prisma.pushSubscription.deleteMany({
        where: { userId: session.id },
      });
    } else if (body.endpoint) {
      await prisma.pushSubscription.deleteMany({
        where: {
          userId: session.id,
          endpoint: body.endpoint.trim(),
        },
      });
    }

    return NextResponse.json({ success: true, subscribed: false });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal menonaktifkan langganan notifikasi: ' + String(err) },
      { status: 500 }
    );
  }
}
