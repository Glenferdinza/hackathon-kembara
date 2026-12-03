import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import { normalizeCustomUnitCode } from '@/lib/tool-units';
import { getReservedUserBarcodeError } from '@/lib/user-barcode';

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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const body = await request.json();
    const { action, unitCode, supplierCode, notes, maxLifeMinutes, remainingLifeMinutes, reason } = body;

    if (action !== undefined && !['RESHARPEN', 'ADJUSTMENT', 'UPDATE_META'].includes(String(action))) {
      return NextResponse.json(
        { error: `Aksi unit "${String(action)}" tidak dikenali.` },
        { status: 400 }
      );
    }

    if (action === 'RESHARPEN') {
      let requestedMaxLife: number | null = null;
      if (maxLifeMinutes !== undefined && maxLifeMinutes !== null && maxLifeMinutes !== '') {
        const parsed = parseStrictInt(maxLifeMinutes);
        if (parsed === null || parsed < 10 || parsed > INT4_MAX) {
          return NextResponse.json(
            { error: 'Umur pakai maksimal baru wajib berupa bilangan bulat minimal 10 menit.' },
            { status: 400 }
          );
        }
        requestedMaxLife = parsed;
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

        const unit = await tx.toolUnit.findUnique({
          where: { id },
          include: { tool: true },
        });

        if (!unit) {
          return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${unit.toolId}))`;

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

        const nextMaxLife = requestedMaxLife !== null ? requestedMaxLife : unit.maxLifeMinutes;

        const claimed = await tx.toolUnit.updateMany({
          where: { id, status: unit.status },
          data: {
            maxLifeMinutes: nextMaxLife,
            remainingLifeMinutes: nextMaxLife,
            resharpenCount: { increment: 1 },
            status: 'TERSEDIA',
            stockStage: 'REGRIND',
            notes: typeof notes === 'string' && notes.trim()
              ? notes.trim()
              : `Diasah ulang & reset umur pakai (${nextMaxLife} menit)`,
          },
        });
        if (claimed.count !== 1) {
          return {
            status: 409 as const,
            error: 'Status unit berubah oleh permintaan lain. Silakan muat ulang dan coba lagi.',
          };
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
              (typeof notes === 'string' && notes.trim()) ||
              `Reset asah ulang ke-${res.resharpenCount} oleh ${session.name} (Umur direset ke ${nextMaxLife} menit)`,
          },
        });

        const wasRepairUnit = unit.status === 'PERLU_ASAH' || unit.status === 'RUSAK';
        if (wasRepairUnit && unit.tool.repairStock > 0) {
          await tx.tool.update({
            where: { id: unit.toolId },
            data: {
              repairStock: { decrement: 1 },
              availableStock: { increment: 1 },
            },
          });
        }

        const [remainingProblemUnits, freshTool] = await Promise.all([
          tx.toolUnit.count({
            where: {
              toolId: unit.toolId,
              status: { in: ['PERLU_ASAH', 'RUSAK'] },
            },
          }),
          tx.tool.findUniqueOrThrow({ where: { id: unit.toolId }, select: { repairStock: true } }),
        ]);

        await tx.tool.update({
          where: { id: unit.toolId },
          data: {
            condition: remainingProblemUnits === 0 && freshTool.repairStock === 0 ? 'BAIK' : 'PERAWATAN',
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
      const cleanReason =
        typeof reason === 'string' && reason.trim()
          ? reason.trim()
          : typeof notes === 'string' && notes.trim()
          ? notes.trim()
          : '';
      if (!cleanReason) {
        return NextResponse.json(
          { error: 'Alasan penyesuaian manual sisa umur pakai wajib diisi.' },
          { status: 400 }
        );
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

        const unit = await tx.toolUnit.findUnique({ where: { id } });
        if (!unit) {
          return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
        }
        if (unit.status === 'HILANG' || unit.status === 'NONAKTIF') {
          return {
            status: 400 as const,
            error: `Unit berstatus ${unit.status} tidak dapat disesuaikan umur pakainya.`,
          };
        }

        const targetRem = parseStrictInt(remainingLifeMinutes);
        if (targetRem === null || targetRem < -INT4_MAX || targetRem > unit.maxLifeMinutes) {
          return {
            status: 400 as const,
            error: `Sisa umur pakai maksimal ${unit.maxLifeMinutes} menit (boleh bernilai negatif bila akumulasi dari 0).`,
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

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

      const existingUnit = await tx.toolUnit.findUnique({
        where: { id },
        select: { id: true, unitCode: true, status: true, notes: true, supplierCode: true },
      });
      if (!existingUnit) {
        return { status: 404 as const, error: 'Unit tool tidak ditemukan.' };
      }

      let nextUnitCode: string | undefined;
      if (typeof unitCode === 'string') {
        const normalized = normalizeCustomUnitCode(unitCode);
        const reservedUnitErr = getReservedUserBarcodeError(normalized, 'Kode unit barcode');
        if (reservedUnitErr) {
          return { status: 400 as const, error: reservedUnitErr };
        }
        if (normalized.length < 3) {
          return {
            status: 400 as const,
            error: 'Kode unit barcode minimal 3 karakter alfanumerik (A-Z, 0-9, tanda hubung).',
          };
        }
        if (normalized !== existingUnit.unitCode) {
          if (existingUnit.status === 'DIPINJAM' || existingUnit.status === 'DISIAPKAN') {
            return {
              status: 400 as const,
              error: `Unit ${existingUnit.unitCode} sedang berstatus ${existingUnit.status}. Kembalikan dahulu sebelum mengubah kode unit.`,
            };
          }
          const collision = await tx.toolUnit.findFirst({
            where: { unitCode: normalized, id: { not: id } },
            select: { id: true },
          });
          if (collision) {
            return {
              status: 409 as const,
              error: `Kode unit "${normalized}" sudah dipakai oleh unit lain.`,
            };
          }
          nextUnitCode = normalized;
        }
      }

      const cleanSupplierCode =
        supplierCode !== undefined
          ? typeof supplierCode === 'string' && supplierCode.trim()
            ? supplierCode.trim().toUpperCase()
            : null
          : undefined;
      if (cleanSupplierCode) {
        const reservedSupErr = getReservedUserBarcodeError(cleanSupplierCode, 'Kode supplier');
        if (reservedSupErr) {
          return { status: 400 as const, error: reservedSupErr };
        }
      }

      const saved = await tx.toolUnit.update({
        where: { id },
        data: {
          ...(nextUnitCode ? { unitCode: nextUnitCode } : {}),
          ...(cleanSupplierCode !== undefined ? { supplierCode: cleanSupplierCode } : {}),
          ...(notes !== undefined
            ? { notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null }
            : {}),
        },
      });

      if (nextUnitCode) {
        await tx.auditLog.create({
          data: {
            action: 'UBAH_KODE_UNIT_TOOL',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Mengubah kode unit ${existingUnit.unitCode} menjadi ${nextUnitCode}${
              saved.notes ? ` (${saved.notes})` : ''
            }.`,
          },
        });
      }

      return { status: 200 as const, data: saved };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ success: true, data: result.data });
  } catch (err) {
    console.error('[api/tool-units/[id] PATCH]', err);
    return NextResponse.json({ error: 'Gagal memperbarui unit tool.' }, { status: 500 });
  }
}
