import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { parsePaginationParams } from '@/lib/pagination';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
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

    if (category) {
      where.categoryId = category;
    }

    if (trackingType) {
      where.trackingType = trackingType;
    }

    if (condition) {
      where.condition = condition;
    }

    if (status) {
      where.status = status;
    }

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
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak sah atau telah berakhir.' }, { status: 401 });
    }
    if (!['SUPER_ADMIN', 'ADMIN'].includes(session.role)) {
      return NextResponse.json({ error: 'Akses ditolak. Hanya Admin Tool Room yang berhak menambah inventaris.' }, { status: 403 });
    }
    const body = await request.json();

    const { code, name, categoryId, brand, model, serialNumber, trackingType, unit, totalStock, location, condition } = body;

    if (!code || !name || !categoryId || !location) {
      return NextResponse.json({ error: 'Kode, nama inventaris, kategori, dan lokasi penyimpanan wajib diisi.' }, { status: 400 });
    }

    const normalizedCode = String(code).trim().toUpperCase();
    const existing = await prisma.inventory.findUnique({
      where: { code: normalizedCode },
    });

    if (existing) {
      return NextResponse.json({ error: `Kode inventaris "${normalizedCode}" sudah terdaftar di sistem!` }, { status: 400 });
    }

    const isIndividual = trackingType === 'INDIVIDUAL';
    let stock = 1;
    if (!isIndividual) {
      if (totalStock !== undefined && totalStock !== null && totalStock !== '') {
        const parsedStock = parseInt(String(totalStock), 10);
        if (!Number.isFinite(parsedStock) || parsedStock <= 0) {
          return NextResponse.json(
            { error: 'Total stok inventaris kuantitatif harus berupa angka minimal 1.' },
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
        categoryId,
        brand: brand?.trim() || null,
        model: model?.trim() || null,
        serialNumber: serialNumber?.trim() || null,
        trackingType: isIndividual ? 'INDIVIDUAL' : 'QUANTITATIVE',
        unit: (unit || (isIndividual ? 'UNIT' : 'PCS')).toUpperCase(),
        totalStock: stock,
        availableStock: stock,
        borrowedStock: 0,
        repairStock: 0,
        scrapStock: 0,
        location: location.trim(),
        condition: condition || 'BAIK',
        status: 'AKTIF',
      },
    });

    await prisma.auditLog.create({
      data: {
        action: 'TAMBAH_INVENTARIS',
        adminId: session?.id,
        adminName: session?.name || 'Admin',
        details: `Menambahkan inventaris baru: ${inventory.code} - ${inventory.name} (Tipe: ${inventory.trackingType})`,
      },
    });

    return NextResponse.json({ success: true, data: inventory });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal menyimpan master inventaris: ' + String(err) }, { status: 500 });
  }
}
