import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import {
  applyInventoryTotalStockTx,
  createStockApprovalTx,
  deleteInventoryTx,
  parseStockNote,
} from '@/lib/stock-ledger';
import { parseItemImageInput } from '@/lib/item-image';

const INT4_MAX = 2_147_483_647;

function parseStrictInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;
    const isOperator = auth.session.role === 'OPERATOR';

    const { id } = await context.params;
    const inventory = await prisma.inventory.findUnique({
      where: { id },
      omit: { imageData: true },
      include: {
        category: true,
        storageSlot: true,
        ...(isOperator
          ? {}
          : {
              loanItems: {
                include: {
                  loanTransaction: {
                    include: {
                      employee: {
                        select: {
                          id: true,
                          nik: true,
                          employeeCode: true,
                          name: true,
                          department: true,
                          shift: true,
                        },
                      },
                    },
                  },
                },
                orderBy: { createdAt: 'desc' },
                take: 10,
              },
            }),
      },
    });

    if (!inventory) {
      return NextResponse.json({ error: 'Inventaris tidak ditemukan.' }, { status: 404 });
    }

    return NextResponse.json({ data: inventory });
  } catch (err) {
    console.error('[api/inventories/[id] GET]', err);
    return NextResponse.json({ error: 'Gagal memuat detail inventaris.' }, { status: 500 });
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const body = await request.json();

    const {
      name,
      categoryId,
      brand,
      model,
      serialNumber,
      trackingType,
      unit,
      location,
      condition,
      status,
      totalStock,
      rack,
      storageSlotId,
      imageData,
      stockNote,
    } = body;

    const imageInput = parseItemImageInput(imageData);
    if (imageInput.kind === 'invalid') {
      return NextResponse.json({ error: imageInput.error }, { status: 400 });
    }
    const stockNoteText = parseStockNote(stockNote);
    const isSuperAdmin = session.role === 'SUPER_ADMIN';
    const actor = { id: session.id, name: session.name || 'Admin', role: session.role };

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: 'Nama inventaris wajib diisi.' }, { status: 400 });
    }
    if (
      location !== undefined &&
      storageSlotId === undefined &&
      (typeof location !== 'string' || !location.trim())
    ) {
      return NextResponse.json({ error: 'Lokasi inventaris wajib diisi.' }, { status: 400 });
    }

    let parsedStockCheck: number | null = null;
    if (totalStock !== undefined && trackingType !== 'INDIVIDUAL') {
      parsedStockCheck = parseStrictInt(totalStock);
      if (parsedStockCheck === null || parsedStockCheck < 0 || parsedStockCheck > INT4_MAX) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif yang valid.' },
          { status: 400 }
        );
      }
    }

    if (categoryId !== undefined) {
      if (typeof categoryId !== 'string' || !categoryId.trim()) {
        return NextResponse.json({ error: 'Kategori inventaris tidak valid.' }, { status: 400 });
      }
      const cat = await prisma.category.findUnique({ where: { id: categoryId.trim() }, select: { id: true } });
      if (!cat) {
        return NextResponse.json({ error: 'Kategori yang dipilih tidak ditemukan.' }, { status: 400 });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const txExisting = await tx.inventory.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Inventaris tidak ditemukan.');
      }

      const nextTrackingType =
        trackingType === 'INDIVIDUAL' || trackingType === 'QUANTITATIVE'
          ? trackingType
          : txExisting.trackingType;

      let targetTotal: number | null = null;
      if (nextTrackingType === 'INDIVIDUAL' && txExisting.trackingType !== 'INDIVIDUAL') {
        targetTotal = 1;
      } else if (parsedStockCheck !== null && nextTrackingType !== 'INDIVIDUAL') {
        targetTotal = parsedStockCheck;
      }

      const isReduction = targetTotal !== null && targetTotal < txExisting.totalStock;
      if (isReduction && !isSuperAdmin && nextTrackingType !== txExisting.trackingType) {
        throw new Error(
          'VALIDATION:Mengubah ke pelacakan Individual akan mengurangi stok. Ajukan pengurangan stok ke 1 terlebih dahulu dan tunggu persetujuan Admin.'
        );
      }

      let nextSlotId = txExisting.storageSlotId;
      let nextLocation = typeof location === 'string' && location.trim() ? location.trim() : txExisting.location;
      let nextRack =
        rack !== undefined
          ? typeof rack === 'string' && rack.trim()
            ? rack.trim().slice(0, 120)
            : null
          : txExisting.rack;

      if (storageSlotId !== undefined) {
        if (storageSlotId === null || storageSlotId === '') {
          const isExplicitUnbind =
            typeof location !== 'string' || !location.trim() || location.trim() === 'Belum Ditempatkan';
          if (txExisting.storageSlotId && txExisting.totalStock > 0 && isExplicitUnbind) {
            throw new Error(
              `VALIDATION:Lokasi tidak dapat dilepas (Unbind) karena stok fisik inventaris masih ada (${txExisting.totalStock} ${txExisting.unit}). Pindahkan ke slot rak lain atau kosongkan stok terlebih dahulu.`
            );
          }
          nextSlotId = null;
          nextLocation = typeof location === 'string' && location.trim() ? location.trim() : 'Belum Ditempatkan';
          if (rack === undefined) nextRack = null;
        } else if (typeof storageSlotId === 'string') {
          const slot = await tx.storageSlot.findUnique({
            where: { id: storageSlotId.trim() },
            include: {
              tools: { where: { status: 'AKTIF' }, select: { id: true, code: true } },
              inventories: { where: { status: 'AKTIF', id: { not: id } }, select: { id: true, code: true } },
            },
          });
          if (!slot) {
            throw new Error('VALIDATION:Slot lokasi yang dipilih tidak ditemukan.');
          }
          if (slot.tools.length > 0 || slot.inventories.length > 0) {
            const blockerCode = slot.tools[0]?.code || slot.inventories[0]?.code || '';
            throw new Error(
              `VALIDATION:Slot lokasi ${slot.room} > ${slot.cabinet} > ${slot.rack} sudah terisi oleh ${blockerCode}.`
            );
          }
          nextSlotId = slot.id;
          nextLocation = `${slot.room} / ${slot.cabinet}`;
          nextRack = slot.rack;
        }
      }

      await tx.inventory.update({
        where: { id },
        data: {
          name: typeof name === 'string' ? name.trim() : txExisting.name,
          categoryId: typeof categoryId === 'string' ? categoryId.trim() : txExisting.categoryId,
          brand: brand !== undefined ? (typeof brand === 'string' && brand.trim() ? brand.trim() : null) : txExisting.brand,
          model: model !== undefined ? (typeof model === 'string' && model.trim() ? model.trim() : null) : txExisting.model,
          serialNumber:
            serialNumber !== undefined
              ? typeof serialNumber === 'string' && serialNumber.trim()
                ? serialNumber.trim()
                : null
              : txExisting.serialNumber,
          trackingType: nextTrackingType,
          unit: typeof unit === 'string' && unit.trim() ? unit.trim().toUpperCase() : txExisting.unit,
          location: nextLocation,
          rack: nextRack,
          storageSlotId: nextSlotId,
          condition: typeof condition === 'string' && condition.trim() ? condition.trim() : txExisting.condition,
          status: status === 'AKTIF' || status === 'NONAKTIF' ? status : txExisting.status,
          ...(imageInput.kind === 'set'
            ? { imageData: imageInput.dataUrl, imageUpdatedAt: new Date() }
            : imageInput.kind === 'remove'
            ? { imageData: null, imageUpdatedAt: null }
            : {}),
        },
      });

      let pendingApproval: { requestNumber: string } | null = null;
      if (targetTotal !== null && targetTotal !== txExisting.totalStock) {
        if (isReduction && !isSuperAdmin) {
          const reservedAgg = await tx.loanRequestItem.aggregate({
            where: { itemType: 'INVENTORY', inventoryId: id, loanRequest: { status: 'SIAP_DIAMBIL' } },
            _sum: { requestedQty: true },
          });
          const locked = txExisting.borrowedStock + txExisting.repairStock + (reservedAgg._sum.requestedQty || 0);
          if (targetTotal < locked) {
            throw new Error(
              `VALIDATION:Total stok tidak boleh kurang dari jumlah sedang dipinjam/disiapkan/servis (${locked} unit).`
            );
          }
          if (!stockNoteText) {
            throw new Error('VALIDATION:Alasan pengurangan stok wajib diisi untuk diajukan ke Admin.');
          }
          pendingApproval = await createStockApprovalTx(tx, {
            itemType: 'INVENTORY',
            itemId: txExisting.id,
            itemCode: txExisting.code,
            itemName: txExisting.name,
            requestType: 'KURANGI_STOK',
            currentStock: txExisting.totalStock,
            targetStock: targetTotal,
            reason: stockNoteText,
            actor,
          });
        } else {
          await applyInventoryTotalStockTx(tx, id, targetTotal, {
            actor,
            source: isReduction ? 'PENGURANGAN_STOK' : 'EDIT_STOK',
            notes: stockNoteText,
          });
        }
      }

      const res = await tx.inventory.findUniqueOrThrow({ where: { id }, omit: { imageData: true } });

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_INVENTARIS',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Memperbarui data inventaris ${res.code} - ${res.name}${
            imageInput.kind === 'set' ? ' (foto diperbarui)' : imageInput.kind === 'remove' ? ' (foto dihapus)' : ''
          }`,
        },
      });

      return { inventory: res, pendingApproval };
    });

    return NextResponse.json({
      success: true,
      data: result.inventory,
      pendingApproval: result.pendingApproval,
      message: result.pendingApproval
        ? `Data inventaris disimpan. Pengurangan stok menunggu persetujuan Admin (${result.pendingApproval.requestNumber}).`
        : undefined,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.startsWith('NOT_FOUND:')) {
      return NextResponse.json({ error: rawMsg.slice('NOT_FOUND:'.length) }, { status: 404 });
    }
    if (rawMsg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: rawMsg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/inventories/[id] PUT]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data inventaris.' }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const { searchParams } = new URL(request.url);
    const reason = parseStockNote(searchParams.get('reason'));
    const actor = { id: session.id, name: session.name || 'Admin', role: session.role };

    const outcome = await prisma.$transaction(async (tx) => {
      if (session.role === 'SUPER_ADMIN') {
        return deleteInventoryTx(tx, id, { actor, notes: reason });
      }

      const check = await deleteInventoryTx(tx, id, { actor, dryRun: true });
      if (check.status !== 200) return check;
      if (!reason) {
        return { status: 400 as const, error: 'Alasan penghapusan wajib diisi untuk diajukan ke Admin.' };
      }
      const approval = await createStockApprovalTx(tx, {
        itemType: 'INVENTORY',
        itemId: id,
        itemCode: check.code || '',
        itemName: check.name || '',
        requestType: 'HAPUS_ITEM',
        currentStock: check.stock ?? 0,
        reason,
        actor,
      });
      return {
        status: 202 as const,
        message: `Pengajuan penghapusan ${check.code} dikirim ke Admin (${approval.requestNumber}).`,
      };
    });

    if (outcome.status !== 200 && outcome.status !== 202) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    return NextResponse.json(
      { success: true, pendingApproval: outcome.status === 202, message: outcome.message },
      { status: outcome.status }
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: rawMsg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/inventories/[id] DELETE]', err);
    return NextResponse.json({ error: 'Gagal menghapus master inventaris.' }, { status: 500 });
  }
}
