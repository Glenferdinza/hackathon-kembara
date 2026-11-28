import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { parsePaginationParams } from '@/lib/pagination';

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

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession();
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || '';
    const category = searchParams.get('category') || '';
    const trackingType = searchParams.get('trackingType') || '';
    const condition = searchParams.get('condition') || '';
    const status = searchParams.get('status') || '';
    const { page, limit, skip } = parsePaginationParams(searchParams, 10);

    const where: Record<string, unknown> = {};

    if (search) {
      where.OR = [
        { code: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        { model: { contains: search, mode: 'insensitive' } },
        { serialNumber: { contains: search, mode: 'insensitive' } },
        { location: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (category) where.categoryId = category;
    if (trackingType) where.trackingType = trackingType;
    if (condition) where.condition = condition;
    if (status) where.status = status;

    const [inventories, total] = await Promise.all([
      prisma.inventory.findMany({
        where,
        include: { category: { select: { id: true, name: true } } },
        orderBy: { code: 'asc' },
        skip,
        take: limit,
      }),
      prisma.inventory.count({ where }),
    ]);

    const res = NextResponse.json({
      data: inventories,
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
    console.error('[api/inventories GET]', err);
    return NextResponse.json({ error: 'Gagal memuat master data inventaris.' }, { status: 500 });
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
      categoryId,
      brand,
      model,
      serialNumber,
      trackingType,
      unit,
      totalStock,
      location,
      condition,
    } = body;

    if (
      typeof code !== 'string' ||
      typeof name !== 'string' ||
      typeof categoryId !== 'string' ||
      typeof location !== 'string' ||
      !code.trim() ||
      !name.trim() ||
      !categoryId.trim() ||
      !location.trim()
    ) {
      return NextResponse.json(
        { error: 'Kode, nama inventaris, kategori, dan lokasi penyimpanan wajib diisi.' },
        { status: 400 }
      );
    }

    const normalizedCode = code.trim().toUpperCase();
    const cleanCategoryId = categoryId.trim();

    const [existing, catExists] = await Promise.all([
      prisma.inventory.findUnique({ where: { code: normalizedCode } }),
      prisma.category.findUnique({ where: { id: cleanCategoryId }, select: { id: true } }),
    ]);

    if (existing) {
      return NextResponse.json(
        { error: `Kode inventaris "${normalizedCode}" sudah terdaftar di sistem.` },
        { status: 400 }
      );
    }
    if (!catExists) {
      return NextResponse.json({ error: 'Kategori inventaris tidak ditemukan.' }, { status: 400 });
    }

    const isIndividual = trackingType === 'INDIVIDUAL';
    let stock = 1;
    if (!isIndividual) {
      if (totalStock !== undefined && totalStock !== null && totalStock !== '') {
        const parsedStock = parseStrictInt(totalStock);
        if (parsedStock === null || parsedStock <= 0 || parsedStock > INT4_MAX) {
          return NextResponse.json(
            { error: 'Total stok inventaris kuantitatif wajib berupa bilangan bulat minimal 1.' },
            { status: 400 }
          );
        }
        stock = parsedStock;
      }
    }

    const inventory = await prisma.inventory.create({
      data: {
        code: normalizedCode,
        name: name.trim(),
        categoryId: cleanCategoryId,
        brand: typeof brand === 'string' && brand.trim() ? brand.trim() : null,
        model: typeof model === 'string' && model.trim() ? model.trim() : null,
        serialNumber: typeof serialNumber === 'string' && serialNumber.trim() ? serialNumber.trim() : null,
        trackingType: isIndividual ? 'INDIVIDUAL' : 'QUANTITATIVE',
        unit: (typeof unit === 'string' && unit.trim() ? unit.trim() : isIndividual ? 'UNIT' : 'PCS').toUpperCase(),
        totalStock: stock,
        availableStock: stock,
        borrowedStock: 0,
        repairStock: 0,
        scrapStock: 0,
        location: location.trim(),
        condition: typeof condition === 'string' && condition.trim() ? condition.trim() : 'BAIK',
        status: 'AKTIF',
      },
    });

    await prisma.auditLog.create({
      data: {
        action: 'TAMBAH_INVENTARIS',
        adminId: session.id,
        adminName: session.name || 'Admin',
        details: `Menambahkan inventaris baru: ${inventory.code} - ${inventory.name} (Tipe: ${inventory.trackingType})`,
      },
    });

    return NextResponse.json({ success: true, data: inventory });
  } catch (err) {
    console.error('[api/inventories POST]', err);
    return NextResponse.json({ error: 'Gagal menyimpan master inventaris.' }, { status: 500 });
  }
}
