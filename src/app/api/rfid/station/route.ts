import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { generateRfidDeviceToken, hashRfidDeviceToken } from '@/lib/rfid-server';
import {
  RFID_DEVICE_ID,
  RFID_SCAN_MAX_AGE_MS,
  isRfidDeviceOnline,
  isRfidMode,
  normalizeRfidUid,
  sanitizeRfidDeviceMessage,
} from '@/lib/rfid';

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

/**
 * GET /api/rfid/station           -> status alat + cursor tap terbaru (tap lama tidak diputar ulang)
 * GET /api/rfid/station?after=123 -> status alat + tap baru setelah id 123
 */
export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;

    const device = await prisma.rfidDevice.findUnique({ where: { deviceId: RFID_DEVICE_ID } });
    if (!device) {
      return NextResponse.json({ device: null, scans: [], cursor: 0 });
    }

    const deviceInfo = {
      deviceId: device.deviceId,
      online: isRfidDeviceOnline(device.lastSeenAt),
      lastSeenAt: device.lastSeenAt,
      ip: device.ip,
      mode: device.mode,
      firmware: device.firmware,
      tokenHint: device.tokenHint,
    };

    const afterRaw = new URL(request.url).searchParams.get('after');
    const after = afterRaw === null ? NaN : Number(afterRaw);

    if (!Number.isInteger(after) || after < 0) {
      const latest = await prisma.rfidMessage.findFirst({
        where: { deviceId: device.id, direction: 'TO_WEB' },
        orderBy: { id: 'desc' },
        select: { id: true },
      });
      return NextResponse.json({ device: deviceInfo, scans: [], cursor: latest?.id ?? 0 });
    }

    const rows = await prisma.rfidMessage.findMany({
      where: { deviceId: device.id, direction: 'TO_WEB', id: { gt: after } },
      orderBy: { id: 'asc' },
      take: 20,
      select: { id: true, payload: true, createdAt: true },
    });

    const minTime = Date.now() - RFID_SCAN_MAX_AGE_MS;
    const scans = rows.flatMap((row) => {
      if (row.createdAt.getTime() < minTime) return [];
      try {
        const data = JSON.parse(row.payload) as Record<string, unknown>;
        const uid = normalizeRfidUid(data.uid);
        if (!uid) return [];
        return [{ id: row.id, uid, mode: isRfidMode(data.mode) ? data.mode : null, deviceId: device.deviceId }];
      } catch {
        return [];
      }
    });

    return NextResponse.json({
      device: deviceInfo,
      scans,
      cursor: rows.length > 0 ? rows[rows.length - 1].id : after,
    });
  } catch (err) {
    console.error('[api/rfid/station GET]', err);
    return NextResponse.json({ error: 'Gagal memuat status alat RFID.' }, { status: 500 });
  }
}

/**
 * POST /api/rfid/station
 * { action: 'SEND', message: {uid, ok, tool, msg, pending?} | {set_mode} } -> antre pesan ke alat
 * { action: 'GENERATE_TOKEN' }                                             -> buat/ganti token alat (tampil sekali)
 */
export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

    if (body?.action === 'SEND') {
      const message = sanitizeRfidDeviceMessage(body.message);
      if (!message) {
        return NextResponse.json({ error: 'Pesan untuk alat tidak valid.' }, { status: 400 });
      }
      const device = await prisma.rfidDevice.findUnique({
        where: { deviceId: RFID_DEVICE_ID },
        select: { id: true },
      });
      if (!device) {
        return NextResponse.json({ error: 'Alat RFID belum disiapkan. Buat token alat dulu.' }, { status: 404 });
      }
      await prisma.$transaction(async (tx) => {
        await tx.rfidMessage.create({
          data: { deviceId: device.id, direction: 'TO_DEVICE', payload: JSON.stringify(message) },
        });
        if ('set_mode' in message) {
          await tx.rfidDevice.update({ where: { id: device.id }, data: { mode: message.set_mode } });
        }
      });
      return NextResponse.json({ success: true });
    }

    if (body?.action === 'GENERATE_TOKEN') {
      const token = generateRfidDeviceToken();
      const tokenHash = hashRfidDeviceToken(token);
      const tokenHint = token.slice(-4);
      await prisma.$transaction(async (tx) => {
        const existing = await tx.rfidDevice.findUnique({
          where: { deviceId: RFID_DEVICE_ID },
          select: { id: true },
        });
        if (existing) {
          await tx.rfidDevice.update({ where: { id: existing.id }, data: { tokenHash, tokenHint } });
        } else {
          await tx.rfidDevice.create({ data: { deviceId: RFID_DEVICE_ID, tokenHash, tokenHint } });
        }
        await tx.auditLog.create({
          data: {
            action: 'RFID_DEVICE_TOKEN',
            adminId: session.id,
            adminName: session.name,
            details: existing
              ? `Token alat ${RFID_DEVICE_ID} diganti (token lama tidak berlaku lagi).`
              : `Token alat ${RFID_DEVICE_ID} dibuat.`,
          },
        });
      });
      return NextResponse.json({ success: true, data: { deviceId: RFID_DEVICE_ID, token, tokenHint } });
    }

    return NextResponse.json({ error: 'Aksi stasiun RFID tidak dikenali.' }, { status: 400 });
  } catch (err) {
    console.error('[api/rfid/station POST]', err);
    return NextResponse.json({ error: 'Gagal memproses permintaan stasiun RFID.' }, { status: 500 });
  }
}
