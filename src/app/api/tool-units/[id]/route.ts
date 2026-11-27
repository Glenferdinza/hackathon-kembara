import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak sah.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
    }

    const { id } = await context.params;
    const body = await request.json();
    const { action, supplierCode, notes, maxLifeMinutes, remainingLifeMinutes, reason } = body;

    if (action === 'RESHARPEN') {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.toolUnit.findUnique({
          where: { id },
          include: { tool: true },
        });

        if (!unit) {
          return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
        }
        if (unit.status === 'DIPINJAM' || unit.status === 'DISIAPKAN') {
          return {
            status: 400 as const,
            error: 'Unit sedang dipinjam atau disiapkan. Kembalikan terlebih dahulu sebelum reset asah.',
          };
        }
        if (unit.status === 'HILANG' || unit.status === 'NONAKTIF') {
          return {
            status: 400 as const,
            error: `Unit berstatus ${unit.status} tidak dapat direset asah.`,
          };
        }

        const nextMaxLife =
          maxLifeMinutes !== undefined && parseInt(String(maxLifeMinutes), 10) >= 10
            ? parseInt(String(maxLifeMinutes), 10)
            : unit.maxLifeMinutes;

        const claimed = await tx.toolUnit.updateMany({
          where: { id, status: unit.status },
          data: {
            maxLifeMinutes: nextMaxLife,
            remainingLifeMinutes: nextMaxLife,
            resharpenCount: { increment: 1 },
            status: 'TERSEDIA',
            notes: notes?.trim() || `Diasah ulang & reset umur pakai (${nextMaxLife} menit)`,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Status unit berubah oleh permintaan lain. Silakan muat ulang dan coba lagi.');
        }

        const res = await tx.toolUnit.findUniqueOrThrow({ where: { id } });

        await tx.toolUsageLog.create({
          data: {
            toolUnitId: unit.id,
            employeeId: session.employeeId || null,
            usedMinutes: 0,
            remainingAfter: nextMaxLife,
            isUnused: false,
            trackingSource: 'MANUAL',
            actionType: 'RESHARPEN',
            notes:
              notes?.trim() ||
              `Reset asah ulang ke-${res.resharpenCount} oleh ${session.name} (Umur direset ke ${nextMaxLife} menit)`,
          },
        });

        const freshTool = await tx.tool.findUnique({ where: { id: unit.toolId } });
        const remainingProblemUnits = await tx.toolUnit.count({
          where: {
            toolId: unit.toolId,
            status: { in: ['PERLU_ASAH', 'RUSAK'] },
          },
        });
        const wasRepairUnit = unit.status === 'PERLU_ASAH' || unit.status === 'RUSAK';
        const baseRepairStock = freshTool?.repairStock ?? unit.tool.repairStock;
        const nextRepairStock = wasRepairUnit ? Math.max(0, baseRepairStock - 1) : baseRepairStock;

        await tx.tool.update({
          where: { id: unit.toolId },
          data: {
            ...(wasRepairUnit
              ? {
                  repairStock: nextRepairStock,
                  availableStock: { increment: 1 },
                }
              : {}),
            condition: remainingProblemUnits === 0 && nextRepairStock === 0 ? 'BAIK' : 'PERAWATAN',
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'ASAH_RESET_UMUR_TOOL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Reset umur pakai unit ${unit.unitCode} pasca asah ulang (ke-${res.resharpenCount}) menjadi ${nextMaxLife} menit, status kembali TERSEDIA.`,
          },
        });

        return { status: 200 as const, data: res };
      });

      if (result.status !== 200) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, data: result.data });
    }

    if (action === 'ADJUSTMENT') {
      const cleanReason = typeof reason === 'string' ? reason.trim() : typeof notes === 'string' ? notes.trim() : '';
      if (!cleanReason) {
        return NextResponse.json(
          { error: 'Alasan penyesuaian manual sisa umur pakai wajib diisi.' },
          { status: 400 }
        );
      }

      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.toolUnit.findUnique({ where: { id } });
        if (!unit) {
          return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
        }

        const targetRem = parseInt(String(remainingLifeMinutes ?? ''), 10);
        if (isNaN(targetRem) || targetRem < 0 || targetRem > unit.maxLifeMinutes) {
          return {
            status: 400 as const,
            error: `Sisa umur pakai hasil penyesuaian harus antara 0 sampai ${unit.maxLifeMinutes} menit.`,
          };
        }

        const deltaUsed = unit.remainingLifeMinutes - targetRem;
        const nextUsedTotal = Math.max(0, unit.usedLifeMinutes + deltaUsed);

        const res = await tx.toolUnit.update({
          where: { id },
          data: {
            remainingLifeMinutes: targetRem,
            usedLifeMinutes: nextUsedTotal,
            notes: cleanReason,
          },
        });

        await tx.toolUsageLog.create({
          data: {
            toolUnitId: unit.id,
            employeeId: session.employeeId || null,
            usedMinutes: Math.max(0, deltaUsed),
            remainingAfter: targetRem,
            isUnused: false,
            trackingSource: 'MANUAL',
            actionType: 'ADJUSTMENT',
            notes: `Penyesuaian manual Admin (${session.name}): ${unit.remainingLifeMinutes} -> ${targetRem} mnt. Alasan: ${cleanReason}`,
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'PENYESUAIAN_UMUR_UNIT',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Penyesuaian manual sisa umur unit ${unit.unitCode}: ${unit.remainingLifeMinutes} -> ${targetRem} menit. Alasan: ${cleanReason}`,
          },
        });

        return { status: 200 as const, data: res };
      });

      if (result.status !== 200) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, data: result.data });
    }

    const existingUnit = await prisma.toolUnit.findUnique({ where: { id }, select: { id: true } });
    if (!existingUnit) {
      return NextResponse.json({ error: 'Unit tool tidak ditemukan.' }, { status: 404 });
    }

    const updated = await prisma.toolUnit.update({
      where: { id },
      data: {
        ...(supplierCode !== undefined ? { supplierCode: supplierCode?.trim().toUpperCase() || null } : {}),
        ...(notes !== undefined ? { notes: notes?.trim() || null } : {}),
      },
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memperbarui unit tool: ' + String(err) },
      { status: 500 }
    );
  }
}
