import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

const ALLOWED_ZONES = ['BARU', 'REGRIND', 'UMUM'] as const;
type SlotZone = (typeof ALLOWED_ZONES)[number];

function normalizeSlotZone(raw: unknown): SlotZone {
  const val = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return (ALLOWED_ZONES as readonly string[]).includes(val) ? (val as SlotZone) : 'BARU';
}

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const onlyEmpty = searchParams.get('onlyEmpty') === 'true';
    const includeSlotId = searchParams.get('includeSlotId')?.trim() || '';
    const zoneFilter = searchParams.get('zone')?.trim().toUpperCase() || '';

    const slots = await prisma.storageSlot.findMany({
      where:
        zoneFilter && (ALLOWED_ZONES as readonly string[]).includes(zoneFilter)
          ? { slotZone: zoneFilter }
          : undefined,
      include: {
        tools: {
          where: { status: 'AKTIF' },
          select: {
            id: true,
            code: true,
            name: true,
            totalStock: true,
            availableStock: true,
            repairStock: true,
            unit: true,
            price: true,
            regrindPrice: true,
            isConsumable: true,
          },
        },
        inventories: {
          where: { status: 'AKTIF' },
          select: {
            id: true,
            code: true,
            name: true,
            totalStock: true,
            availableStock: true,
            repairStock: true,
            unit: true,
          },
        },
        unitPlacements: {
          where: { status: { in: ['TERSEDIA', 'DISIAPKAN', 'PERLU_ASAH', 'RUSAK'] } },
          select: {
            id: true,
            unitCode: true,
            status: true,
            stockStage: true,
            remainingLifeMinutes: true,
            tool: { select: { id: true, code: true, name: true, regrindPrice: true } },
          },
          orderBy: { unitCode: 'asc' },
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
            availableStock: t.availableStock,
            repairStock: t.repairStock,
            unit: t.unit,
            price: t.price,
            regrindPrice: t.regrindPrice,
            isConsumable: t.isConsumable,
          })),
          ...slot.inventories.map((inv) => ({
            itemType: 'INVENTORY' as const,
            id: inv.id,
            code: inv.code,
            name: inv.name,
            totalStock: inv.totalStock,
            availableStock: inv.availableStock,
            repairStock: inv.repairStock,
            unit: inv.unit,
          })),
        ];
        const unitPlacements = slot.unitPlacements.map((u) => ({
          id: u.id,
          unitCode: u.unitCode,
          status: u.status,
          stockStage: u.stockStage,
          remainingLifeMinutes: u.remainingLifeMinutes,
          toolId: u.tool.id,
          toolCode: u.tool.code,
          toolName: u.tool.name,
          regrindPrice: u.tool.regrindPrice,
        }));
        const isOccupied = occupiedItems.length > 0 || unitPlacements.length > 0;
        return {
          id: slot.id,
          room: slot.room,
          cabinet: slot.cabinet,
          rack: slot.rack,
          slotZone: slot.slotZone,
          notes: slot.notes,
          isOccupied,
          occupiedItems,
          unitPlacements,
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
    const racksInput: unknown = body?.racks;
    const slotZone = normalizeSlotZone(body?.slotZone);
    const notes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

    // Mode batch create (banyak nomor rak/laci sekaligus dalam satu Ruang + Lemari)
    if (Array.isArray(racksInput) && racksInput.length > 0) {
      if (!room || !cabinet) {
        return NextResponse.json(
          { error: 'Ruang dan Lokasi Induk / Lemari wajib diisi untuk membuat slot rak.' },
          { status: 400 }
        );
      }

      const uniqueRacks = Array.from(
        new Set(
          racksInput
            .map((r) => (typeof r === 'string' ? r.trim() : ''))
            .filter(Boolean)
            .slice(0, 200)
        )
      );

      if (uniqueRacks.length === 0) {
        return NextResponse.json({ error: 'Daftar nomor rak/laci tidak boleh kosong.' }, { status: 400 });
      }

      const createdSlots = await prisma.$transaction(async (tx) => {
        const existingInCabinet = await tx.storageSlot.findMany({
          where: {
            room: { equals: room, mode: 'insensitive' },
            cabinet: { equals: cabinet, mode: 'insensitive' },
          },
          select: { rack: true },
        });
        const existingSet = new Set(existingInCabinet.map((e) => e.rack.toLowerCase()));

        const inserted: Array<{
          id: string;
          room: string;
          cabinet: string;
          rack: string;
          slotZone: string;
          notes: string | null;
        }> = [];

        for (const rk of uniqueRacks) {
          if (existingSet.has(rk.toLowerCase())) continue;
          existingSet.add(rk.toLowerCase());
          const row = await tx.storageSlot.create({
            data: { room, cabinet, rack: rk, slotZone, notes },
          });
          inserted.push(row);
        }

        if (inserted.length > 0) {
          await tx.auditLog.create({
            data: {
              action: 'TAMBAH_LOKASI_RAK',
              adminId: session.id,
              adminName: session.name || 'Admin',
              details: `Menambahkan ${inserted.length} slot lokasi di ${room} > ${cabinet} (Zona: ${slotZone}).`,
            },
          });
        }

        return inserted;
      });

      return NextResponse.json({
        success: true,
        createdCount: createdSlots.length,
        skippedCount: uniqueRacks.length - createdSlots.length,
        data: createdSlots.map((c) => ({
          ...c,
          isOccupied: false,
          occupiedItems: [],
          unitPlacements: [],
        })),
      });
    }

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
      data: { room, cabinet, rack, slotZone, notes },
    });

    await prisma.auditLog
      .create({
        data: {
          action: 'TAMBAH_LOKASI_RAK',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menambahkan slot lokasi ${created.room} > ${created.cabinet} > ${created.rack} (Zona: ${created.slotZone}).`,
        },
      })
      .catch(() => {});

    return NextResponse.json({
      success: true,
      data: {
        ...created,
        isOccupied: false,
        occupiedItems: [],
        unitPlacements: [],
      },
    });
  } catch (err) {
    console.error('[api/locations POST]', err);
    return NextResponse.json({ error: 'Gagal membuat slot lokasi baru.' }, { status: 500 });
  }
}
