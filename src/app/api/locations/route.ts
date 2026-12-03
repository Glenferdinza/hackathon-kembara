import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const onlyEmpty = searchParams.get('onlyEmpty') === 'true';
    const includeSlotId = searchParams.get('includeSlotId')?.trim() || '';

    const slots = await prisma.storageSlot.findMany({
      include: {
        tools: {
          where: { status: 'AKTIF' },
          select: { id: true, code: true, name: true, totalStock: true, unit: true },
        },
        inventories: {
          where: { status: 'AKTIF' },
          select: { id: true, code: true, name: true, totalStock: true, unit: true },
        },
      },
      orderBy: [{ room: 'asc' }, { cabinet: 'asc' }, { rack: 'asc' }],
    });

    const formatted = slots
      .map((slot) => {
        const occupiedItems = [
          ...slot.tools.map((t) => ({
            itemType: 'TOOL' as const,
            id: t.id,
            code: t.code,
            name: t.name,
            totalStock: t.totalStock,
            unit: t.unit,
          })),
          ...slot.inventories.map((inv) => ({
            itemType: 'INVENTORY' as const,
            id: inv.id,
            code: inv.code,
            name: inv.name,
            totalStock: inv.totalStock,
            unit: inv.unit,
          })),
        ];
        const isOccupied = occupiedItems.length > 0;
        return {
          id: slot.id,
          room: slot.room,
          cabinet: slot.cabinet,
          rack: slot.rack,
          notes: slot.notes,
          isOccupied,
          occupiedItems,
        };
      })
      .filter((s) => !onlyEmpty || !s.isOccupied || s.id === includeSlotId);

    return NextResponse.json({ data: formatted });
  } catch (err) {
    console.error('[api/locations GET]', err);
    return NextResponse.json({ error: 'Gagal memuat daftar lokasi penyimpanan.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json().catch(() => null);
    const room = typeof body?.room === 'string' ? body.room.trim() : '';
    const cabinet = typeof body?.cabinet === 'string' ? body.cabinet.trim() : '';
    const rack = typeof body?.rack === 'string' ? body.rack.trim() : '';
    const notes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    if (!room || !cabinet || !rack) {
      return NextResponse.json(
        { error: 'Ruang, Lokasi Induk / Lemari, dan Nomor Rak / Laci wajib diisi.' },
        { status: 400 }
      );
    }

    const existing = await prisma.storageSlot.findFirst({
      where: {
        room: { equals: room, mode: 'insensitive' },
        cabinet: { equals: cabinet, mode: 'insensitive' },
        rack: { equals: rack, mode: 'insensitive' },
      },
    });
    if (existing) {
      return NextResponse.json(
        { error: `Slot lokasi "${room} / ${cabinet} / ${rack}" sudah terdaftar.` },
        { status: 400 }
      );
    }

    const created = await prisma.storageSlot.create({
      data: { room, cabinet, rack, notes },
    });

    await prisma.auditLog
      .create({
        data: {
          action: 'TAMBAH_LOKASI_RAK',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menambahkan slot lokasi ${created.room} > ${created.cabinet} > ${created.rack}.`,
        },
      })
      .catch(() => {});

    return NextResponse.json({
      success: true,
      data: {
        ...created,
        isOccupied: false,
        occupiedItems: [],
      },
    });
  } catch (err) {
    console.error('[api/locations POST]', err);
    return NextResponse.json({ error: 'Gagal membuat slot lokasi baru.' }, { status: 500 });
  }
}
