import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';

const ALLOWED_ZONES = ['BARU', 'REGRIND', 'UMUM'] as const;

function normalizeSlotZone(raw: unknown, fallback: string): string {
  const val = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return (ALLOWED_ZONES as readonly string[]).includes(val) ? val : fallback;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const body = await request.json().catch(() => null);

    if (body?.action === 'UNBIND') {
      const targetItemType =
        body?.itemType === 'INVENTORY'
          ? 'INVENTORY'
          : body?.itemType === 'TOOL'
          ? 'TOOL'
          : null;
      const targetItemId = typeof body?.itemId === 'string' ? body.itemId.trim() : '';

      const slot = await prisma.storageSlot.findUnique({
        where: { id },
        include: {
          tools: {
            select: { id: true, code: true, name: true, totalStock: true, status: true, unit: true },
          },
          inventories: {
            select: { id: true, code: true, name: true, totalStock: true, status: true, unit: true },
          },
          unitPlacements: {
            where: { status: { in: ['TERSEDIA', 'DISIAPKAN', 'PERLU_ASAH', 'RUSAK'] } },
            select: { id: true, unitCode: true },
          },
        },
      });
      if (!slot) {
        return NextResponse.json({ error: 'Slot lokasi tidak ditemukan.' }, { status: 404 });
      }

      // Validasi stok fisik sebelum mengizinkan Unbind
      const targetTools =
        targetItemType === 'TOOL' && targetItemId
          ? slot.tools.filter((t) => t.id === targetItemId)
          : targetItemType === 'INVENTORY'
          ? []
          : slot.tools;

      const targetInventories =
        targetItemType === 'INVENTORY' && targetItemId
          ? slot.inventories.filter((i) => i.id === targetItemId)
          : targetItemType === 'TOOL'
          ? []
          : slot.inventories;

      const stockedBlockers = [
        ...targetTools.filter((t) => t.totalStock > 0),
        ...targetInventories.filter((i) => i.totalStock > 0),
      ];

      if (stockedBlockers.length > 0) {
        const sample = stockedBlockers[0];
        return NextResponse.json(
          {
            error: `Lokasi tidak dapat dilepas (Unbind) karena stok fisik barang masih ada: ${sample.code} (${sample.name}, stok ${sample.totalStock} ${sample.unit}). Kosongkan stok atau pindahkan barang ke slot rak lain terlebih dahulu.`,
          },
          { status: 400 }
        );
      }

      const result = await prisma.$transaction(async (tx) => {
        let unboundCount = 0;
        if (targetItemType === 'TOOL' && targetItemId) {
          const r = await tx.tool.updateMany({
            where: { id: targetItemId, storageSlotId: id },
            data: { storageSlotId: null, rack: null, location: 'Belum Ditempatkan' },
          });
          unboundCount += r.count;
        } else if (targetItemType === 'INVENTORY' && targetItemId) {
          const r = await tx.inventory.updateMany({
            where: { id: targetItemId, storageSlotId: id },
            data: { storageSlotId: null, rack: null, location: 'Belum Ditempatkan' },
          });
          unboundCount += r.count;
        } else {
          const [rt, ri, ru] = await Promise.all([
            tx.tool.updateMany({
              where: { storageSlotId: id },
              data: { storageSlotId: null, rack: null, location: 'Belum Ditempatkan' },
            }),
            tx.inventory.updateMany({
              where: { storageSlotId: id },
              data: { storageSlotId: null, rack: null, location: 'Belum Ditempatkan' },
            }),
            tx.toolUnit.updateMany({
              where: { currentStorageSlotId: id },
              data: { currentStorageSlotId: null, currentLocationLabel: null },
            }),
          ]);
          unboundCount = rt.count + ri.count + ru.count;
        }

        await tx.auditLog.create({
          data: {
            action: 'LEPAS_LOKASI_RAK',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Melepas ${unboundCount} ikatan dari slot ${slot.room} > ${slot.cabinet} > ${slot.rack} tanpa menghapus master barang maupun histori.`,
          },
        });

        return unboundCount;
      });

      return NextResponse.json({
        success: true,
        unboundCount: result,
        message: 'Alat berhasil dilepaskan dari lokasi tanpa menghapus master data atau histori.',
      });
    }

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

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.storageSlot.findUnique({ where: { id } });
      if (!existing) throw new Error('NOT_FOUND:Slot lokasi tidak ditemukan.');

      const duplicate = await tx.storageSlot.findFirst({
        where: {
          id: { not: id },
          room: { equals: room, mode: 'insensitive' },
          cabinet: { equals: cabinet, mode: 'insensitive' },
          rack: { equals: rack, mode: 'insensitive' },
        },
      });
      if (duplicate) {
        throw new Error(`VALIDATION:Slot "${room} / ${cabinet} / ${rack}" sudah terdaftar.`);
      }

      const nextZone = normalizeSlotZone(body?.slotZone, existing.slotZone);
      const saved = await tx.storageSlot.update({
        where: { id },
        data: { room, cabinet, rack, slotZone: nextZone, notes },
      });

      const locationLabel = `${saved.room} / ${saved.cabinet}`;
      await Promise.all([
        tx.tool.updateMany({
          where: { storageSlotId: id },
          data: { location: locationLabel, rack: saved.rack },
        }),
        tx.inventory.updateMany({
          where: { storageSlotId: id },
          data: { location: locationLabel, rack: saved.rack },
        }),
        tx.toolUnit.updateMany({
          where: { currentStorageSlotId: id },
          data: { currentLocationLabel: `${saved.room} / ${saved.cabinet} / ${saved.rack}` },
        }),
      ]);

      return saved;
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('NOT_FOUND:')) {
      return NextResponse.json({ error: msg.slice('NOT_FOUND:'.length) }, { status: 404 });
    }
    if (msg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: msg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/locations/[id] PATCH]', err);
    return NextResponse.json({ error: 'Gagal memperbarui slot lokasi.' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const slot = await prisma.storageSlot.findUnique({
      where: { id },
      include: {
        tools: { select: { id: true, code: true, name: true, totalStock: true, status: true } },
        inventories: { select: { id: true, code: true, name: true, totalStock: true, status: true } },
        unitPlacements: {
          where: { status: { in: ['TERSEDIA', 'DISIAPKAN', 'PERLU_ASAH', 'RUSAK'] } },
          select: { id: true, unitCode: true },
        },
      },
    });

    if (!slot) {
      return NextResponse.json({ error: 'Slot lokasi tidak ditemukan.' }, { status: 404 });
    }

    const boundActiveOrStocked = [
      ...slot.tools.filter((t) => t.status === 'AKTIF' || t.totalStock > 0),
      ...slot.inventories.filter((i) => i.status === 'AKTIF' || i.totalStock > 0),
    ];

    if (boundActiveOrStocked.length > 0) {
      const sample = boundActiveOrStocked[0];
      return NextResponse.json(
        {
          error: `Slot lokasi tidak dapat dihapus karena masih ditempati oleh ${sample.code} (${sample.name}, stok: ${sample.totalStock}). Kosongkan stok dan lepaskan alat (Unbind) terlebih dahulu.`,
        },
        { status: 400 }
      );
    }

    if (slot.unitPlacements.length > 0) {
      const sampleUnit = slot.unitPlacements[0];
      return NextResponse.json(
        {
          error: `Slot lokasi tidak dapat dihapus karena masih menampung unit aktif ${sampleUnit.unitCode}. Pindahkan unit tersebut terlebih dahulu.`,
        },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.storageSlot.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          action: 'HAPUS_LOKASI_RAK',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menghapus slot lokasi kosong ${slot.room} > ${slot.cabinet} > ${slot.rack} (master alat & histori tetap aman).`,
        },
      });
    });

    return NextResponse.json({
      success: true,
      message: `Slot lokasi ${slot.room} / ${slot.cabinet} / ${slot.rack} berhasil dihapus.`,
    });
  } catch (err) {
    console.error('[api/locations/[id] DELETE]', err);
    return NextResponse.json({ error: 'Gagal menghapus slot lokasi.' }, { status: 500 });
  }
}
