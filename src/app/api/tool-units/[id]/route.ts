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

    const unit = await prisma.toolUnit.findUnique({
      where: { id },
      include: { tool: true },
    });

    if (!unit) {
      return NextResponse.json({ error: 'Unit tool tidak ditemukan.' }, { status: 404 });
    }

    if (action === 'RESHARPEN') {
      if (unit.status === 'DIPINJAM' || unit.status === 'DISIAPKAN') {
        return NextResponse.json(
          { error: 'Unit sedang dipinjam atau disiapkan. Kembalikan terlebih dahulu sebelum reset asah.' },
          { status: 400 }
        );
      }
      if (unit.status === 'HILANG') {
        return NextResponse.json(
          { error: 'Unit berstatus HILANG/afkir tidak dapat direset asah.' },
          { status: 400 }
        );
      }

      const nextMaxLife =
        maxLifeMinutes !== undefined && parseInt(String(maxLifeMinutes), 10) >= 10
          ? parseInt(String(maxLifeMinutes), 10)
          : unit.maxLifeMinutes;

      const updated = await prisma.$transaction(async (tx) => {
        const res = await tx.toolUnit.update({
          where: { id },
          data: {
            maxLifeMinutes: nextMaxLife,
            remainingLifeMinutes: nextMaxLife,
            resharpenCount: { increment: 1 },
            status: 'TERSEDIA',
            notes: notes?.trim() || `Diasah ulang & reset umur pakai (${nextMaxLife} menit)`,
          },
        });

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

        const remainingProblemUnits = await tx.toolUnit.count({
          where: {
            toolId: unit.toolId,
            status: { in: ['PERLU_ASAH', 'RUSAK'] },
          },
        });
        const wasRepairUnit = unit.status === 'PERLU_ASAH' || unit.status === 'RUSAK';
        const nextRepairStock = wasRepairUnit
          ? Math.max(0, unit.tool.repairStock - 1)
          : unit.tool.repairStock;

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

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
    }

    if (action === 'ADJUSTMENT') {
      const cleanReason = typeof reason === 'string' ? reason.trim() : typeof notes === 'string' ? notes.trim() : '';
      if (!cleanReason) {
        return NextResponse.json(
          { error: 'Alasan penyesuaian manual sisa umur pakai wajib diisi.' },
          { status: 400 }
        );
      }

      const targetRem = parseInt(String(remainingLifeMinutes ?? ''), 10);
      if (isNaN(targetRem) || targetRem < 0 || targetRem > unit.maxLifeMinutes) {
        return NextResponse.json(
          {
            error: `Sisa umur pakai hasil penyesuaian harus antara 0 sampai ${unit.maxLifeMinutes} menit.`,
          },
          { status: 400 }
        );
      }

      const deltaUsed = unit.remainingLifeMinutes - targetRem;
      const nextUsedTotal = Math.max(0, unit.usedLifeMinutes + deltaUsed);

      const updated = await prisma.$transaction(async (tx) => {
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

        return res;
      });

      return NextResponse.json({ success: true, data: updated });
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
