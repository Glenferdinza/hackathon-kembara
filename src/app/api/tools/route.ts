import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { generateToolUnitsTx } from '@/lib/tool-units';
import { parsePaginationParams } from '@/lib/pagination';
import { parseStockNote, recordStockMovementTx } from '@/lib/stock-ledger';
import { parseItemImageInput } from '@/lib/item-image';
import { getReservedUserBarcodeError } from '@/lib/user-barcode';

const INT4_MAX = 2_147_483_647;
const MAX_TOOL_UNITS_CREATE = 500;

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

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || '';
    const category = searchParams.get('category') || '';
    const condition = searchParams.get('condition') || '';
    const status = searchParams.get('status') || '';
    const consumableParam = searchParams.get('isConsumable');
    const brandParam = searchParams.get('brand') || '';
    const sizeParam = searchParams.get('size') || '';
    const { page, limit, skip } = parsePaginationParams(searchParams, 10);

    const where: Record<string, unknown> = {};

    if (search) {
      where.OR = [
        { code: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        { size: { contains: search, mode: 'insensitive' } },
        { materialNumber: { contains: search, mode: 'insensitive' } },
        { specifications: { contains: search, mode: 'insensitive' } },
        { location: { contains: search, mode: 'insensitive' } },
        { rack: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (category) where.categoryId = category;
    if (condition) where.condition = condition;
    if (status) where.status = status;
    if (consumableParam === 'true') where.isConsumable = true;
    else if (consumableParam === 'false') where.isConsumable = false;
    if (brandParam.trim()) where.brand = { contains: brandParam.trim(), mode: 'insensitive' };
    if (sizeParam.trim()) where.size = { contains: sizeParam.trim(), mode: 'insensitive' };

    const [tools, total] = await Promise.all([
      prisma.tool.findMany({
        where,
        omit: { imageData: true },
        include: {
          category: { select: { id: true, name: true } },
          storageSlot: { select: { id: true, room: true, cabinet: true, rack: true, slotZone: true } },
        },
        orderBy: { code: 'asc' },
        skip,
        take: limit,
      }),
      prisma.tool.count({ where }),
    ]);

    const res = NextResponse.json({
      data: tools,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
    res.headers.set('Cache-Control', 'private, no-store, max-age=0');
    return res;
  } catch (err) {
    console.error('[api/tools GET]', err);
    return NextResponse.json({ error: 'Gagal memuat master data tool.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const {
      code,
      name,
      brand,
      size,
      materialNumber,
      categoryId,
      specifications,
      isConsumable,
      unit,
      totalStock,
      location,
      condition,
      price,
      regrindPrice,
      maxLifeMinutes,
      lifeAlertPercent,
      rack,
      storageSlotId,
      imageData,
      stockNote,
    } = body;

    const consumableFlag = Boolean(isConsumable);

    const imageInput = parseItemImageInput(imageData);
    if (imageInput.kind === 'invalid') {
      return NextResponse.json({ error: imageInput.error }, { status: 400 });
    }

    const cleanSlotId = typeof storageSlotId === 'string' && storageSlotId.trim() ? storageSlotId.trim() : null;

    if (
      typeof code !== 'string' ||
      typeof name !== 'string' ||
      typeof categoryId !== 'string' ||
      !code.trim() ||
      !name.trim() ||
      !categoryId.trim() ||
      (!cleanSlotId && (typeof location !== 'string' || !location.trim()))
    ) {
      return NextResponse.json(
        { error: 'Kode, nama tool, kategori, dan lokasi penyimpanan wajib diisi dengan teks yang valid.' },
        { status: 400 }
      );
    }

    const cleanCode = code.trim().toUpperCase();
    const reservedCodeErr = getReservedUserBarcodeError(cleanCode, 'Kode tool');
    if (reservedCodeErr) {
      return NextResponse.json({ error: reservedCodeErr }, { status: 400 });
    }
    const cleanCategoryId = categoryId.trim();

    let stock = 1;
    if (totalStock !== undefined && totalStock !== null && totalStock !== '') {
      const parsedStock = parseStrictInt(totalStock);
      if (parsedStock === null || parsedStock < 0 || parsedStock > MAX_TOOL_UNITS_CREATE) {
        return NextResponse.json(
          { error: `Jumlah stok awal wajib bilangan bulat antara 0 sampai ${MAX_TOOL_UNITS_CREATE}.` },
          { status: 400 }
        );
      }
      stock = parsedStock;
    }

    let parsedPrice = 0;
    if (price !== undefined && price !== null && price !== '') {
      const p = parseStrictInt(price);
      if (p === null || p < 0 || p > INT4_MAX) {
        return NextResponse.json(
          { error: 'Harga satuan wajib bilangan bulat non-negatif.' },
          { status: 400 }
        );
      }
      parsedPrice = p;
    }

    let parsedRegrindPrice = 0;
    if (regrindPrice !== undefined && regrindPrice !== null && regrindPrice !== '') {
      const rp = parseStrictInt(regrindPrice);
      if (rp === null || rp < 0 || rp > INT4_MAX) {
        return NextResponse.json(
          { error: 'Harga asahan / regrind wajib bilangan bulat non-negatif.' },
          { status: 400 }
        );
      }
      parsedRegrindPrice = rp;
    }

    let parsedMaxLife = 0;
    if (!consumableFlag && maxLifeMinutes !== undefined && maxLifeMinutes !== null && maxLifeMinutes !== '') {
      const m = parseStrictInt(maxLifeMinutes);
      if (m === null || m < 0 || m > INT4_MAX) {
        return NextResponse.json(
          { error: 'Umur pakai maksimal wajib bilangan bulat >= 0 menit.' },
          { status: 400 }
        );
      }
      parsedMaxLife = m;
    }

    let parsedAlertPct = 15;
    if (lifeAlertPercent !== undefined && lifeAlertPercent !== null && lifeAlertPercent !== '') {
      const pct = parseStrictInt(lifeAlertPercent);
      if (pct === null || pct < 5 || pct > 50) {
        return NextResponse.json(
          { error: 'Ambang peringatan umur pakai wajib antara 5% sampai 50%.' },
          { status: 400 }
        );
      }
      parsedAlertPct = pct;
    }

    const [existing, catExists, slotRecord] = await Promise.all([
      prisma.tool.findUnique({ where: { code: cleanCode } }),
      prisma.category.findUnique({ where: { id: cleanCategoryId }, select: { id: true } }),
      cleanSlotId
        ? prisma.storageSlot.findUnique({
            where: { id: cleanSlotId },
            include: {
              tools: { where: { status: 'AKTIF' }, select: { id: true, code: true } },
              inventories: { where: { status: 'AKTIF' }, select: { id: true, code: true } },
            },
          })
        : Promise.resolve(null),
    ]);

    if (existing) {
      return NextResponse.json({ error: `Kode tool "${cleanCode}" sudah terdaftar di sistem.` }, { status: 400 });
    }
    if (!catExists) {
      return NextResponse.json({ error: 'Kategori yang dipilih tidak ditemukan.' }, { status: 400 });
    }
    if (cleanSlotId && !slotRecord) {
      return NextResponse.json({ error: 'Slot lokasi penyimpanan yang dipilih tidak ditemukan.' }, { status: 400 });
    }
    if (slotRecord && (slotRecord.tools.length > 0 || slotRecord.inventories.length > 0)) {
      const holderCode = slotRecord.tools[0]?.code || slotRecord.inventories[0]?.code || '';
      return NextResponse.json(
        { error: `Slot rak ${slotRecord.room} > ${slotRecord.cabinet} > ${slotRecord.rack} sudah terisi oleh ${holderCode}.` },
        { status: 400 }
      );
    }

    const effectiveLocation = slotRecord
      ? `${slotRecord.room} / ${slotRecord.cabinet}`
      : String(location || '').trim();
    const effectiveRack = slotRecord
      ? slotRecord.rack
      : typeof rack === 'string' && rack.trim()
      ? rack.trim().slice(0, 120)
      : null;

    const result = await prisma.$transaction(async (tx) => {
      const tool = await tx.tool.create({
        data: {
          code: cleanCode,
          name: name.trim(),
          brand: typeof brand === 'string' && brand.trim() ? brand.trim().slice(0, 120) : null,
          size: typeof size === 'string' && size.trim() ? size.trim().slice(0, 120) : null,
          materialNumber:
            typeof materialNumber === 'string' && materialNumber.trim()
              ? materialNumber.trim().toUpperCase().slice(0, 120)
              : null,
          categoryId: cleanCategoryId,
          specifications: typeof specifications === 'string' && specifications.trim() ? specifications.trim() : null,
          isConsumable: consumableFlag,
          unit: (typeof unit === 'string' && unit.trim() ? unit.trim() : 'PCS').toUpperCase(),
          price: parsedPrice,
          regrindPrice: parsedRegrindPrice,
          maxLifeMinutes: parsedMaxLife,
          lifeAlertPercent: parsedAlertPct,
          totalStock: stock,
          availableStock: stock,
          borrowedStock: 0,
          repairStock: 0,
          scrapStock: 0,
          location: effectiveLocation,
          rack: effectiveRack,
          storageSlotId: cleanSlotId,
          ...(imageInput.kind === 'set' ? { imageData: imageInput.dataUrl, imageUpdatedAt: new Date() } : {}),
          condition: typeof condition === 'string' && condition.trim() ? condition.trim() : 'BAIK',
          status: 'AKTIF',
        },
        omit: { imageData: true },
      });

      const generatedUnits = consumableFlag
        ? []
        : await generateToolUnitsTx(tx, {
            toolId: tool.id,
            toolCode: tool.code,
            maxLifeMinutes: parsedMaxLife,
            count: stock,
            status: 'TERSEDIA',
          });

      await recordStockMovementTx(tx, {
        itemType: 'TOOL',
        itemId: tool.id,
        itemCode: tool.code,
        itemName: tool.name,
        source: 'MASTER_BARU',
        stockBefore: 0,
        stockAfter: stock,
        notes: parseStockNote(stockNote),
        actor: { id: session.id, name: session.name || 'Admin', role: session.role },
      });

      await tx.auditLog.create({
        data: {
          action: 'TAMBAH_TOOL',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Menambahkan master tool baru: ${tool.code} - ${tool.name} (Stok: ${tool.totalStock}, Harga: Rp${parsedPrice.toLocaleString('id-ID')}, Umur: ${parsedMaxLife} menit)`,
        },
      });

      return { tool, units: generatedUnits };
    });

    return NextResponse.json({ success: true, data: result.tool, units: result.units });
  } catch (err) {
    console.error('[api/tools POST]', err);
    return NextResponse.json({ error: 'Gagal menyimpan master tool baru.' }, { status: 500 });
  }
}
