import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { dispatchPushToUsers } from '@/lib/web-push';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const countOnly = searchParams.get('countOnly') === 'true';
    const statusFilter = searchParams.get('status') || '';

    if (countOnly) {
      const [waitingAdminCount, readyForOperatorCount] = await Promise.all([
        session.role === 'OPERATOR'
          ? Promise.resolve(0)
          : prisma.loanRequest.count({ where: { status: 'MENUNGGU_ADMIN' } }),
        session.employeeId
          ? prisma.loanRequest.count({
              where: { employeeId: session.employeeId, status: 'SIAP_DIAMBIL' },
            })
          : Promise.resolve(0),
      ]);
      return NextResponse.json({ waitingAdminCount, readyForOperatorCount });
    }

    const where: Record<string, unknown> = {};
    if (session.role === 'OPERATOR') {
      if (!session.employeeId) {
        return NextResponse.json({ data: [] });
      }
      where.employeeId = session.employeeId;
    }
    if (statusFilter) {
      where.status = statusFilter;
    }

    const requests = await prisma.loanRequest.findMany({
      where,
      include: {
        employee: { select: { id: true, nik: true, name: true, department: true, shift: true } },
        admin: { select: { id: true, name: true, email: true } },
        items: {
          include: {
            tool: {
              select: {
                id: true,
                code: true,
                name: true,
                location: true,
                unit: true,
                maxLifeMinutes: true,
                availableStock: true,
                isConsumable: true,
              },
            },
            inventory: { select: { id: true, code: true, name: true, location: true, unit: true, availableStock: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    // Kumpulkan seluruh unitId yang sudah di-assign agar bisa ditampilkan detail unitCode + umur pakainya
    const allUnitIds = new Set<string>();
    for (const req of requests) {
      for (const item of req.items) {
        if (item.assignedUnitIds) {
          try {
            const parsed = JSON.parse(item.assignedUnitIds) as string[];
            if (Array.isArray(parsed)) parsed.forEach((uid) => allUnitIds.add(uid));
          } catch {
            // ignore
          }
        }
      }
    }

    const units =
      allUnitIds.size > 0
        ? await prisma.toolUnit.findMany({
            where: { id: { in: Array.from(allUnitIds) } },
            select: {
              id: true,
              unitCode: true,
              notes: true,
              maxLifeMinutes: true,
              remainingLifeMinutes: true,
              status: true,
            },
          })
        : [];
    const unitMap = Object.fromEntries(units.map((u) => [u.id, u]));

    const enriched = requests.map((req) => ({
      ...req,
      items: req.items.map((item) => {
        let assignedUnits: typeof units = [];
        if (item.assignedUnitIds) {
          try {
            const ids = JSON.parse(item.assignedUnitIds) as string[];
            if (Array.isArray(ids)) {
              assignedUnits = ids.map((id) => unitMap[id]).filter(Boolean);
            }
          } catch {
            // ignore
          }
        }
        return { ...item, assignedUnits };
      }),
    }));

    return NextResponse.json({ data: enriched });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memuat antrean request pinjam: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { employeeId: bodyEmpId, purpose, expectedReturnDate, items } = body;

    const targetEmployeeId =
      session.role === 'OPERATOR' ? session.employeeId : bodyEmpId || session.employeeId;

    if (!targetEmployeeId) {
      return NextResponse.json(
        { error: 'Akun Operator belum terhubung ke profil Data Karyawan.' },
        { status: 400 }
      );
    }

    if (!expectedReturnDate || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: 'Tenggat kembali dan minimal 1 perkakas/inventaris wajib dipilih.' },
        { status: 400 }
      );
    }

    const expDate = new Date(expectedReturnDate);
    if (isNaN(expDate.getTime())) {
      return NextResponse.json({ error: 'Format tenggat pengembalian tidak valid.' }, { status: 400 });
    }

    const employee = await prisma.employee.findUnique({ where: { id: targetEmployeeId } });
    if (!employee || employee.status === 'NONAKTIF') {
      return NextResponse.json({ error: 'Profil karyawan tidak aktif atau tidak ditemukan.' }, { status: 400 });
    }

    const typedItems = items as Array<{
      itemType?: string;
      toolId?: string;
      inventoryId?: string;
      requestedQty?: number | string;
      quantity?: number | string;
    }>;

    // Validasi bentuk & agregasi kuantitas per item sebelum transaksi
    const toolTotals = new Map<string, number>();
    const invTotals = new Map<string, number>();
    const normalizedItems: Array<{
      itemType: 'TOOL' | 'INVENTORY';
      toolId: string | null;
      inventoryId: string | null;
      requestedQty: number;
    }> = [];

    for (const item of typedItems) {
      const qty = parseInt(String(item.requestedQty || item.quantity || '1'), 10);
      if (!qty || qty <= 0) {
        return NextResponse.json({ error: 'Jumlah permintaan tiap item minimal 1.' }, { status: 400 });
      }
      if (item.itemType === 'TOOL' && item.toolId) {
        const tid = String(item.toolId);
        toolTotals.set(tid, (toolTotals.get(tid) || 0) + qty);
        normalizedItems.push({
          itemType: 'TOOL',
          toolId: tid,
          inventoryId: null,
          requestedQty: qty,
        });
      } else if (item.itemType === 'INVENTORY' && item.inventoryId) {
        const iid = String(item.inventoryId);
        invTotals.set(iid, (invTotals.get(iid) || 0) + qty);
        normalizedItems.push({
          itemType: 'INVENTORY',
          toolId: null,
          inventoryId: iid,
          requestedQty: qty,
        });
      } else {
        return NextResponse.json({ error: 'Item request tidak valid.' }, { status: 400 });
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      for (const [tid, qty] of toolTotals.entries()) {
        const tool = await tx.tool.findUnique({ where: { id: tid } });
        if (!tool || tool.status !== 'AKTIF') {
          throw new Error(`Tool "${tool?.name || tid}" tidak ditemukan atau sedang nonaktif.`);
        }
        const totalUnits = await tx.toolUnit.count({ where: { toolId: tid } });
        const readyUnits =
          totalUnits > 0
            ? await tx.toolUnit.count({ where: { toolId: tid, status: 'TERSEDIA' } })
            : tool.availableStock;
        const effectiveAvail = Math.min(tool.availableStock, readyUnits);
        if (effectiveAvail < qty) {
          throw new Error(
            `Stok "${tool.name}" tidak mencukupi (tersedia ${effectiveAvail}, diminta ${qty}).`
          );
        }
      }

      for (const [iid, qty] of invTotals.entries()) {
        const inv = await tx.inventory.findUnique({ where: { id: iid } });
        if (!inv || inv.status !== 'AKTIF') {
          throw new Error(`Inventaris "${inv?.name || iid}" tidak ditemukan atau sedang nonaktif.`);
        }
        const reservedAgg = await tx.loanRequestItem.aggregate({
          where: {
            itemType: 'INVENTORY',
            inventoryId: iid,
            loanRequest: { status: 'SIAP_DIAMBIL' },
          },
          _sum: { requestedQty: true },
        });
        const reservedQty = reservedAgg._sum.requestedQty || 0;
        const effectiveAvail = Math.max(0, inv.availableStock - reservedQty);
        if (effectiveAvail < qty) {
          throw new Error(
            `Stok "${inv.name}" tidak mencukupi (tersedia ${inv.availableStock}${
              reservedQty > 0 ? `, ${reservedQty} sedang disiapkan di antrean` : ''
            }, diminta ${qty}).`
          );
        }
      }

      const requestNumber = await nextSequentialDocNumberTx(tx, 'REQ');

      const req = await tx.loanRequest.create({
        data: {
          requestNumber,
          employeeId: employee.id,
          purpose: purpose?.trim() || 'Keperluan Pekerjaan Lantai Produksi',
          expectedReturnDate: expDate,
          status: 'MENUNGGU_ADMIN',
          items: {
            create: normalizedItems,
          },
        },
        include: { items: true },
      });

      await tx.notification.create({
        data: {
          title: `Request Pinjam Baru: ${requestNumber}`,
          message: `${employee.name} (${employee.nik}) mengajukan ${normalizedItems.length} jenis barang. Segera siapkan dan scan barcode unit.`,
          type: 'INFO',
          targetRole: 'ADMIN',
          link: '/requests',
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'REQUEST_PINJAM',
          adminId: session.id,
          adminName: employee.name,
          details: `Operator ${employee.name} (${employee.nik}) mengajukan request peminjaman ${requestNumber} (${normalizedItems.length} item).`,
        },
      });

      return req;
    });

    await dispatchPushToUsers({
      targetRoles: ['ADMIN', 'SUPER_ADMIN'],
      payload: {
        title: `Request Pinjam Baru (${created.requestNumber})`,
        body: `${employee.name} mengajukan ${normalizedItems.length} jenis barang. Siapkan & scan unit barcode di antrean request.`,
        url: '/requests',
        tag: `loan-req-${created.requestNumber}`,
        urgent: true,
      },
    });

    return NextResponse.json({ success: true, data: created });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isValidation =
      message.includes('tidak mencukupi') ||
      message.includes('tidak ditemukan') ||
      message.includes('nonaktif');
    return NextResponse.json(
      { error: isValidation ? message : 'Gagal mengirim request peminjaman: ' + message },
      { status: isValidation ? 400 : 500 }
    );
  }
}
