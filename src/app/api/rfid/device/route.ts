import { prisma } from '@/lib/prisma';
import {
  deviceJson,
  generateRfidDeviceToken,
  generateRfidPairCode,
  hashRfidDeviceToken,
} from '@/lib/rfid-server';
import {
  RFID_DEVICE_ID,
  RFID_PAIR_TTL_MS,
  isValidRfidDeviceToken,
  normalizeRfidPairCode,
  parseRfidDevicePoll,
  sanitizeRfidFirmware,
  sanitizeRfidIp,
} from '@/lib/rfid';

/** Balasan web yang lebih tua dari ini tidak dikirim lagi (mis. alat baru menyala ulang). */
const DEVICE_MESSAGE_TTL_MS = 60_000;
const MESSAGE_RETENTION_MS = 24 * 60 * 60 * 1000;

async function handlePairStart(body: Record<string, unknown>) {
  const ip = sanitizeRfidIp(body.ip);
  const fw = sanitizeRfidFirmware(body.fw);
  const now = new Date();
  const expireCutoff = new Date(now.getTime() - RFID_PAIR_TTL_MS);

  const pairCode = generateRfidPairCode();
  const claimSecret = generateRfidDeviceToken();
  const secretHash = hashRfidDeviceToken(claimSecret);

  await prisma.$transaction(async (tx) => {
    const device = await tx.rfidDevice.upsert({
      where: { deviceId: RFID_DEVICE_ID },
      update: {},
      create: {
        deviceId: RFID_DEVICE_ID,
        tokenHash: `unpaired:${generateRfidDeviceToken()}`,
        tokenHint: '----',
        ip,
        firmware: fw,
      },
      select: { id: true },
    });

    await tx.rfidMessage.deleteMany({
      where: {
        deviceId: device.id,
        direction: { in: ['PAIR_REQ', 'PAIR_GRANT'] },
        createdAt: { lt: expireCutoff },
      },
    });

    await tx.rfidMessage.create({
      data: {
        deviceId: device.id,
        direction: 'PAIR_REQ',
        payload: JSON.stringify({ code: pairCode, secretHash, ip, fw }),
      },
    });
  });

  return deviceJson({ ok: true, pair_code: pairCode, claim_secret: claimSecret });
}

async function handlePairPoll(body: Record<string, unknown>) {
  const pairCode = normalizeRfidPairCode(body.pair_code);
  const claimSecret = typeof body.claim_secret === 'string' ? body.claim_secret.trim().toLowerCase() : '';
  if (!pairCode || !isValidRfidDeviceToken(claimSecret)) {
    return deviceJson({ ok: false, error: 'BODY' }, 400);
  }

  const device = await prisma.rfidDevice.findUnique({
    where: { deviceId: RFID_DEVICE_ID },
    select: { id: true },
  });
  if (!device) {
    return deviceJson({ ok: false, error: 'EXPIRED' }, 410);
  }

  const now = new Date();
  const minTime = new Date(now.getTime() - RFID_PAIR_TTL_MS);
  const secretHash = hashRfidDeviceToken(claimSecret);

  const result = await prisma.$transaction(async (tx) => {
    const grants = await tx.rfidMessage.findMany({
      where: {
        deviceId: device.id,
        direction: 'PAIR_GRANT',
        deliveredAt: null,
        createdAt: { gte: minTime },
      },
      orderBy: { id: 'desc' },
      take: 10,
      select: { id: true, payload: true },
    });

    for (const g of grants) {
      try {
        const data = JSON.parse(g.payload) as Record<string, unknown>;
        if (
          data.code === pairCode &&
          data.secretHash === secretHash &&
          typeof data.token === 'string' &&
          isValidRfidDeviceToken(data.token)
        ) {
          await tx.rfidMessage.update({
            where: { id: g.id },
            data: { deliveredAt: now, payload: '{}' },
          });
          return { state: 'paired' as const, token: data.token };
        }
      } catch {
        // abaikan payload rusak
      }
    }

    const reqs = await tx.rfidMessage.findMany({
      where: {
        deviceId: device.id,
        direction: 'PAIR_REQ',
        deliveredAt: null,
        createdAt: { gte: minTime },
      },
      orderBy: { id: 'desc' },
      take: 10,
      select: { payload: true },
    });

    const active = reqs.some((r) => {
      try {
        const data = JSON.parse(r.payload) as Record<string, unknown>;
        return data.code === pairCode && data.secretHash === secretHash;
      } catch {
        return false;
      }
    });

    return { state: active ? ('waiting' as const) : ('expired' as const) };
  });

  if (result.state === 'paired') {
    return deviceJson({ ok: true, paired: true, token: result.token });
  }
  if (result.state === 'expired') {
    return deviceJson({ ok: false, error: 'EXPIRED' }, 410);
  }
  return deviceJson({ ok: true, paired: false });
}

/**
 * POST /api/rfid/device  (dipanggil firmware ESP32, bukan browser)
 * Header: Authorization: Bearer <token alat dari halaman Stasiun RFID>
 * Body:   {"mode":"checkout","ip":"192.168.1.20","fw":"2.1-http","scan":{"uid":"A3 4F 2B 11"}}
 *         Tanpa `scan` = polling/heartbeat.
 *         Atau {"action":"pair_start",...} / {"action":"pair_poll",...} tanpa token saat pairing 6 digit.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && typeof body === 'object') {
      if (body.action === 'pair_start') {
        return await handlePairStart(body);
      }
      if (body.action === 'pair_poll') {
        return await handlePairPoll(body);
      }
    }

    const header = request.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim().toLowerCase() : '';
    if (!isValidRfidDeviceToken(token)) {
      return deviceJson({ ok: false, error: 'TOKEN' }, 401);
    }

    const device = await prisma.rfidDevice.findUnique({
      where: { tokenHash: hashRfidDeviceToken(token) },
      select: { id: true, mode: true },
    });
    if (!device) {
      return deviceJson({ ok: false, error: 'TOKEN' }, 401);
    }

    const poll = parseRfidDevicePoll(body);
    if (!poll) {
      return deviceJson({ ok: false, error: 'BODY' }, 400);
    }

    const now = new Date();
    const pending = await prisma.$transaction(async (tx) => {
      await tx.rfidDevice.update({
        where: { id: device.id },
        data: {
          lastSeenAt: now,
          ...(poll.mode ? { mode: poll.mode } : {}),
          ...(poll.ip ? { ip: poll.ip } : {}),
          ...(poll.firmware ? { firmware: poll.firmware } : {}),
        },
      });

      if (poll.scanUid) {
        await tx.rfidMessage.create({
          data: {
            deviceId: device.id,
            direction: 'TO_WEB',
            payload: JSON.stringify({ uid: poll.scanUid, mode: poll.mode ?? device.mode }),
          },
        });
      }

      const queued = await tx.rfidMessage.findMany({
        where: {
          deviceId: device.id,
          direction: 'TO_DEVICE',
          deliveredAt: null,
          createdAt: { gte: new Date(now.getTime() - DEVICE_MESSAGE_TTL_MS) },
        },
        orderBy: { id: 'asc' },
        take: 10,
        select: { id: true, payload: true },
      });
      if (queued.length > 0) {
        await tx.rfidMessage.updateMany({
          where: { id: { in: queued.map((m) => m.id) } },
          data: { deliveredAt: now },
        });
      }
      return queued;
    });

    // Pembersihan ringan antrean lama tanpa cron terpisah
    if (Math.random() < 0.02) {
      await prisma.rfidMessage
        .deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - MESSAGE_RETENTION_MS) } } })
        .catch(() => undefined);
    }

    const messages = pending.flatMap((m) => {
      try {
        return [JSON.parse(m.payload) as unknown];
      } catch {
        return [];
      }
    });
    return deviceJson({ ok: true, messages });
  } catch (err) {
    console.error('[api/rfid/device POST]', err);
    return deviceJson({ ok: false, error: 'SERVER' }, 500);
  }
}
