import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { checkRateLimit, clearRateLimit, recordFailedRateLimit } from '@/lib/rate-limit';
import {
  generateRfidDeviceToken,
  hashRfidDeviceToken,
  isUnpairedRfidDevice,
} from '@/lib/rfid-server';
import {
  RFID_DEVICE_ID,
  RFID_PAIR_TTL_MS,
  RFID_SCAN_MAX_AGE_MS,
  isRfidDeviceOnline,
  isRfidMode,
  normalizeRfidPairCode,
  normalizeRfidUid,
  sanitizeRfidDeviceMessage,
  sanitizeRfidFirmware,
  sanitizeRfidIp,
} from '@/lib/rfid';

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'] as const;

/**
 * GET /api/rfid/station           -> status alat + permintaan pairing aktif + cursor tap terbaru
 * GET /api/rfid/station?after=123 -> status alat + permintaan pairing aktif + tap baru setelah id 123
 */
export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(ADMIN_ROLES);
    if (auth.response) return auth.response;

    const device = await prisma.rfidDevice.findUnique({ where: { deviceId: RFID_DEVICE_ID } });
    if (!device) {
      return NextResponse.json({ device: null, pendingPair: null, scans: [], cursor: 0 });
    }

    const minPairTime = new Date(Date.now() - RFID_PAIR_TTL_MS);
    const latestPair = await prisma.rfidMessage.findFirst({
      where: {
        deviceId: device.id,
        direction: 'PAIR_REQ',
        deliveredAt: null,
        createdAt: { gte: minPairTime },
      },
      orderBy: { id: 'desc' },
      select: { payload: true, createdAt: true },
    });

    let pendingPair: { ip: string | null; createdAt: Date } | null = null;
    if (latestPair) {
      try {
        const parsed = JSON.parse(latestPair.payload) as Record<string, unknown>;
        pendingPair = {
          ip: sanitizeRfidIp(parsed.ip),
          createdAt: latestPair.createdAt,
        };
      } catch {
        pendingPair = { ip: null, createdAt: latestPair.createdAt };
      }
    }

    if (isUnpairedRfidDevice(device)) {
      return NextResponse.json({ device: null, pendingPair, scans: [], cursor: 0 });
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
      return NextResponse.json({ device: deviceInfo, pendingPair, scans: [], cursor: latest?.id ?? 0 });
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
      pendingPair,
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
 * { action: 'PAIR', code: '482910' }                                       -> hubungkan alat pakai kode 6 digit
 * { action: 'GENERATE_TOKEN' }                                             -> buat/ganti token manual (lanjutan)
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
        select: { id: true, tokenHash: true, tokenHint: true },
      });
      if (!device || isUnpairedRfidDevice(device)) {
        return NextResponse.json({ error: 'Alat RFID belum dihubungkan ke web.' }, { status: 404 });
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

    if (body?.action === 'PAIR') {
      const limit = checkRateLimit('rfid-pair', request, session.id, { maxAttempts: 10 });
      if (limit.blocked) {
        return NextResponse.json(
          { error: `Terlalu banyak percobaan kode salah. Coba lagi dalam ${limit.retryAfterSec} detik.` },
          { status: 429 }
        );
      }

      const code = normalizeRfidPairCode(body.code);
      if (!code) {
        return NextResponse.json({ error: 'Kode pairing harus 6 digit angka dari layar LCD alat.' }, { status: 400 });
      }

      const device = await prisma.rfidDevice.findUnique({
        where: { deviceId: RFID_DEVICE_ID },
        select: { id: true },
      });
      if (!device) {
        recordFailedRateLimit('rfid-pair', request, session.id);
        return NextResponse.json(
          { error: 'Belum ada permintaan pairing dari alat. Pastikan alat sudah tersambung ke WiFi.' },
          { status: 404 }
        );
      }

      const now = new Date();
      const minPairTime = new Date(now.getTime() - RFID_PAIR_TTL_MS);

      const matched = await prisma.$transaction(async (tx) => {
        const reqs = await tx.rfidMessage.findMany({
          where: {
            deviceId: device.id,
            direction: 'PAIR_REQ',
            deliveredAt: null,
            createdAt: { gte: minPairTime },
          },
          orderBy: { id: 'desc' },
          take: 15,
          select: { id: true, payload: true },
        });

        for (const reqRow of reqs) {
          try {
            const parsed = JSON.parse(reqRow.payload) as Record<string, unknown>;
            if (parsed.code === code && typeof parsed.secretHash === 'string') {
              const token = generateRfidDeviceToken();
              const tokenHash = hashRfidDeviceToken(token);
              const tokenHint = token.slice(-4);
              const reqIp = sanitizeRfidIp(parsed.ip);
              const reqFw = sanitizeRfidFirmware(parsed.fw);

              await tx.rfidDevice.update({
                where: { id: device.id },
                data: {
                  tokenHash,
                  tokenHint,
                  lastSeenAt: now,
                  ...(reqIp ? { ip: reqIp } : {}),
                  ...(reqFw ? { firmware: reqFw } : {}),
                },
              });
              await tx.rfidMessage.update({
                where: { id: reqRow.id },
                data: { deliveredAt: now },
              });
              await tx.rfidMessage.create({
                data: {
                  deviceId: device.id,
                  direction: 'PAIR_GRANT',
                  payload: JSON.stringify({ code, secretHash: parsed.secretHash, token }),
                },
              });
              await tx.auditLog.create({
                data: {
                  action: 'RFID_DEVICE_TOKEN',
                  adminId: session.id,
                  adminName: session.name,
                  details: `Alat ${RFID_DEVICE_ID} dihubungkan melalui kode pairing 6 digit.`,
                },
              });
              return { tokenHint };
            }
          } catch {
            // abaikan payload rusak
          }
        }
        return null;
      });

      if (!matched) {
        recordFailedRateLimit('rfid-pair', request, session.id);
        return NextResponse.json(
          { error: 'Kode pairing tidak cocok atau sudah kedaluwarsa. Periksa angka 6 digit di layar alat.' },
          { status: 404 }
        );
      }

      clearRateLimit('rfid-pair', request, session.id);
      return NextResponse.json({ success: true, data: { deviceId: RFID_DEVICE_ID, tokenHint: matched.tokenHint } });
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
