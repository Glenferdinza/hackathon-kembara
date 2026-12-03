import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import {
  applyToolTotalStockTx,
  createStockApprovalTx,
  deleteToolTx,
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
    const tool = await prisma.tool.findUnique({
      where: { id },
      omit: { imageData: true },
      include: {
        category: true,
        storageSlot: true,
        units: {
          orderBy: { unitCode: 'asc' },
        },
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

    if (!tool) {
      return NextResponse.json({ error: 'Tool tidak ditemukan.' }, { status: 404 });
    }

    return NextResponse.json({ data: tool });
  } catch (err) {
    console.error('[api/tools/[id] GET]', err);
    return NextResponse.json({ error: 'Gagal memuat detail tool.' }, { status: 500 });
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
      brand,
      size,
      materialNumber,
      categoryId,
      specifications,
      isConsumable,
      unit,
      location,
      condition,
      status,
      totalStock,
      price,
      regrindPrice,
      maxLifeMinutes,
      lifeAlertPercent,
      rack,
      storageSlotId,
      imageData,
      stockNote,
    } = body;

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: 'Nama tool wajib diisi dan tidak boleh kosong.' }, { status: 400 });
    }
    if (
      location !== undefined &&
      storageSlotId === undefined &&
      (typeof location !== 'string' || !location.trim())
    ) {
      return NextResponse.json({ error: 'Lokasi rak wajib diisi dan tidak boleh kosong.' }, { status: 400 });
    }

    let parsedTotalCheck: number | null = null;
    if (totalStock !== undefined) {
      parsedTotalCheck = parseStrictInt(totalStock);
      if (parsedTotalCheck === null || parsedTotalCheck < 0 || parsedTotalCheck > INT4_MAX) {
        return NextResponse.json(
          { error: 'Total stok harus berupa angka bulat non-negatif yang valid.' },
          { status: 400 }
        );
      }
    }

    let parsedPrice: number | null = null;
    if (price !== undefined) {
      parsedPrice = parseStrictInt(price);
      if (parsedPrice === null || parsedPrice < 0 || parsedPrice > INT4_MAX) {
        return NextResponse.json(
          { error: 'Harga satuan harus berupa angka bulat non-negatif.' },
          { status: 400 }
        );
      }
    }

    let parsedRegrindPrice: number | null = null;
    if (regrindPrice !== undefined) {
      parsedRegrindPrice = parseStrictInt(regrindPrice);
      if (parsedRegrindPrice === null || parsedRegrindPrice < 0 || parsedRegrindPrice > INT4_MAX) {
        return NextResponse.json(
          { error: 'Harga asahan / regrind harus berupa angka bulat non-negatif.' },
          { status: 400 }
        );
      }
    }

    let parsedMaxLife: number | null = null;
    if (maxLifeMinutes !== undefined) {
      parsedMaxLife = parseStrictInt(maxLifeMinutes);
      if (parsedMaxLife === null || parsedMaxLife < 0 || parsedMaxLife > INT4_MAX) {
        return NextResponse.json(
          { error: 'Umur pakai maksimal harus berupa angka bulat >= 0 menit.' },
          { status: 400 }
        );
      }
    }

    let parsedAlertPct: number | null = null;
    if (lifeAlertPercent !== undefined) {
      parsedAlertPct = parseStrictInt(lifeAlertPercent);
      if (parsedAlertPct === null || parsedAlertPct < 5 || parsedAlertPct > 50) {
        return NextResponse.json(
          { error: 'Ambang peringatan umur pakai harus antara 5% sampai 50%.' },
          { status: 400 }
        );
      }
    }

    if (categoryId !== undefined) {
      if (typeof categoryId !== 'string' || !categoryId.trim()) {
        return NextResponse.json({ error: 'Kategori tidak valid.' }, { status: 400 });
      }
      const cat = await prisma.category.findUnique({ where: { id: categoryId.trim() }, select: { id: true } });
      if (!cat) {
        return NextResponse.json({ error: 'Kategori yang dipilih tidak ditemukan.' }, { status: 400 });
      }
    }

    const imageInput = parseItemImageInput(imageData);
    if (imageInput.kind === 'invalid') {
      return NextResponse.json({ error: imageInput.error }, { status: 400 });
    }
    const stockNoteText = parseStockNote(stockNote);
    const isSuperAdmin = session.role === 'SUPER_ADMIN';
    const actor = { id: session.id, name: session.name || 'Admin', role: session.role };

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const txExisting = await tx.tool.findUnique({ where: { id } });
      if (!txExisting) {
        throw new Error('NOT_FOUND:Tool tidak ditemukan.');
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
              `VALIDATION:Lokasi tidak dapat dilepas (Unbind) karena stok fisik barang masih ada (${txExisting.totalStock} ${txExisting.unit}). Pindahkan ke slot rak lain atau kosongkan stok terlebih dahulu.`
            );
          }
          nextSlotId = null;
          if (typeof location === 'string' && location.trim()) {
            nextLocation = location.trim();
          } else {
            nextLocation = 'Belum Ditempatkan';
          }
          if (rack === undefined) nextRack = null;
        } else if (typeof storageSlotId === 'string') {
          const slot = await tx.storageSlot.findUnique({
            where: { id: storageSlotId.trim() },
            include: {
              tools: { where: { status: 'AKTIF', id: { not: id } }, select: { id: true, code: true } },
              inventories: { where: { status: 'AKTIF' }, select: { id: true, code: true } },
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

      const nextConsumable = isConsumable !== undefined ? Boolean(isConsumable) : txExisting.isConsumable;

      await tx.tool.update({
        where: { id },
        data: {
          name: typeof name === 'string' ? name.trim() : txExisting.name,
          brand:
            brand !== undefined
              ? typeof brand === 'string' && brand.trim()
                ? brand.trim().slice(0, 120)
                : null
              : txExisting.brand,
          size:
            size !== undefined
              ? typeof size === 'string' && size.trim()
                ? size.trim().slice(0, 120)
                : null
              : txExisting.size,
          materialNumber:
            materialNumber !== undefined
              ? typeof materialNumber === 'string' && materialNumber.trim()
                ? materialNumber.trim().toUpperCase().slice(0, 120)
                : null
              : txExisting.materialNumber,
          categoryId: typeof categoryId === 'string' ? categoryId.trim() : txExisting.categoryId,
          specifications:
            specifications !== undefined
              ? typeof specifications === 'string' && specifications.trim()
                ? specifications.trim()
                : null
              : txExisting.specifications,
          isConsumable: nextConsumable,
          unit: typeof unit === 'string' && unit.trim() ? unit.trim().toUpperCase() : txExisting.unit,
          location: nextLocation,
          rack: nextRack,
          storageSlotId: nextSlotId,
          condition: typeof condition === 'string' && condition.trim() ? condition.trim() : txExisting.condition,
          status: status === 'AKTIF' || status === 'NONAKTIF' ? status : txExisting.status,
          price: parsedPrice !== null ? parsedPrice : txExisting.price,
          regrindPrice: parsedRegrindPrice !== null ? parsedRegrindPrice : txExisting.regrindPrice,
          maxLifeMinutes: nextConsumable
            ? 0
            : parsedMaxLife !== null
            ? parsedMaxLife
            : txExisting.maxLifeMinutes,
          lifeAlertPercent: parsedAlertPct !== null ? parsedAlertPct : txExisting.lifeAlertPercent,
          ...(imageInput.kind === 'set'
            ? { imageData: imageInput.dataUrl, imageUpdatedAt: new Date() }
            : imageInput.kind === 'remove'
            ? { imageData: null, imageUpdatedAt: null }
            : {}),
        },
      });

      let pendingApproval: { requestNumber: string } | null = null;
      if (parsedTotalCheck !== null && parsedTotalCheck !== txExisting.totalStock) {
        const isReduction = parsedTotalCheck < txExisting.totalStock;
        if (isReduction && !isSuperAdmin) {
          const preparedCount = await tx.toolUnit.count({ where: { toolId: id, status: 'DISIAPKAN' } });
          const locked = txExisting.borrowedStock + txExisting.repairStock + preparedCount;
          if (parsedTotalCheck < locked) {
            throw new Error(
              `VALIDATION:Total stok tidak boleh kurang dari unit sedang dipinjam/disiapkan/servis (${locked} unit).`
            );
          }
          if (!stockNoteText) {
            throw new Error('VALIDATION:Alasan pengurangan stok wajib diisi untuk diajukan ke Admin.');
          }
          pendingApproval = await createStockApprovalTx(tx, {
            itemType: 'TOOL',
            itemId: txExisting.id,
            itemCode: txExisting.code,
            itemName: txExisting.name,
            requestType: 'KURANGI_STOK',
            currentStock: txExisting.totalStock,
            targetStock: parsedTotalCheck,
            reason: stockNoteText,
            actor,
          });
        } else {
          await applyToolTotalStockTx(tx, id, parsedTotalCheck, {
            actor,
            source: isReduction ? 'PENGURANGAN_STOK' : 'EDIT_STOK',
            notes: stockNoteText,
          });
        }
      }

      const u = await tx.tool.findUniqueOrThrow({ where: { id }, omit: { imageData: true } });

      await tx.auditLog.create({
        data: {
          action: 'UPDATE_TOOL',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Memperbarui data tool ${u.code} - ${u.name}${
            imageInput.kind === 'set' ? ' (foto diperbarui)' : imageInput.kind === 'remove' ? ' (foto dihapus)' : ''
          }`,
        },
      });

      return { tool: u, pendingApproval };
    });

    return NextResponse.json({
      success: true,
      data: result.tool,
      pendingApproval: result.pendingApproval,
      message: result.pendingApproval
        ? `Data tool disimpan. Pengurangan stok menunggu persetujuan Admin (${result.pendingApproval.requestNumber}).`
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
    console.error('[api/tools/[id] PUT]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data tool.' }, { status: 500 });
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
        return deleteToolTx(tx, id, { actor, notes: reason });
      }

      const check = await deleteToolTx(tx, id, { actor, dryRun: true });
      if (check.status !== 200) return check;
      if (!reason) {
        return { status: 400 as const, error: 'Alasan penghapusan wajib diisi untuk diajukan ke Admin.' };
      }
      const approval = await createStockApprovalTx(tx, {
        itemType: 'TOOL',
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
    console.error('[api/tools/[id] DELETE]', err);
    return NextResponse.json({ error: 'Gagal menghapus tool.' }, { status: 500 });
  }
}
