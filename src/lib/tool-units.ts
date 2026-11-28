import type { Prisma } from '@prisma/client';

/**
 * Normalisasi akhiran tipe/varian unit (misal "4F", "R05", "CAR-A").
 * Hanya mengizinkan huruf kapital A-Z, angka 0-9, dan tanda hubung (-).
 */
export function normalizeUnitSuffix(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 14);
}

/**
 * Validasi & normalisasi kode unit lengkap saat pengeditan manual oleh Admin.
 */
export function normalizeCustomUnitCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36);
}

/**
 * Membuat pratinjau contoh kode unit berikutnya dari kode alat & akhiran tipe opsional.
 */
export function buildUnitCodePreview(toolCode: string, variantSuffix?: string | null): string {
  const base = normalizeCustomUnitCode(toolCode) || 'TOL';
  const suffix = normalizeUnitSuffix(variantSuffix);
  return suffix ? `${base}-${suffix}-01` : `${base}-U01`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Menghasilkan record unit individual (ToolUnit) unik untuk suatu Master Tool
 * di dalam transaksi Prisma.
 * - Tanpa variantSuffix: <TOOL_CODE>-U01, -U02, dst.
 * - Dengan variantSuffix (mis. "4F"): <TOOL_CODE>-4F-01, -4F-02, dst. (dimulai 01 per akhiran).
 */
export async function generateToolUnitsTx(
  tx: Prisma.TransactionClient,
  params: {
    toolId: string;
    toolCode: string;
    maxLifeMinutes: number;
    count: number;
    status?: string;
    supplierCodes?: string[];
    variantSuffix?: string;
    notes?: string;
  }
) {
  const {
    toolId,
    toolCode,
    maxLifeMinutes,
    count,
    status = 'TERSEDIA',
    supplierCodes = [],
    variantSuffix,
    notes,
  } = params;
  if (count <= 0) return [];

  const cleanToolCode = toolCode.trim().toUpperCase();
  const cleanSuffix = normalizeUnitSuffix(variantSuffix);
  const cleanNotes = notes?.trim() || null;

  const existing = await tx.toolUnit.findMany({
    where: {
      OR: [{ toolId }, { unitCode: { startsWith: `${cleanToolCode}-` } }],
    },
    select: { unitCode: true },
  });

  const usedSet = new Set(existing.map((u) => u.unitCode.toUpperCase()));

  let maxSeq = 0;
  const seqRegex = cleanSuffix
    ? new RegExp(`^${escapeRegExp(cleanToolCode)}-${escapeRegExp(cleanSuffix)}-(\\d+)$`, 'i')
    : /-U(\d+)$/i;

  for (const row of existing) {
    const m = row.unitCode.match(seqRegex);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxSeq) maxSeq = n;
    }
  }

  const batchData: Prisma.ToolUnitCreateManyInput[] = [];
  for (let i = 0; i < count; i++) {
    maxSeq += 1;
    let candidate = cleanSuffix
      ? `${cleanToolCode}-${cleanSuffix}-${String(maxSeq).padStart(2, '0')}`
      : `${cleanToolCode}-U${String(maxSeq).padStart(2, '0')}`;

    while (usedSet.has(candidate)) {
      maxSeq += 1;
      candidate = cleanSuffix
        ? `${cleanToolCode}-${cleanSuffix}-${String(maxSeq).padStart(2, '0')}`
        : `${cleanToolCode}-U${String(maxSeq).padStart(2, '0')}`;
    }
    usedSet.add(candidate);

    batchData.push({
      toolId,
      unitCode: candidate,
      supplierCode: supplierCodes[i]?.trim() || null,
      maxLifeMinutes,
      usedLifeMinutes: 0,
      remainingLifeMinutes: maxLifeMinutes,
      resharpenCount: 0,
      status,
      notes: cleanNotes,
    });
  }

  return tx.toolUnit.createManyAndReturn({ data: batchData });
}

/**
 * Mengisi otomatis ToolUnit bagi data Tool lama yang belum memiliki baris unit individual.
 */
export async function backfillToolUnitsIfEmptyTx(
  tx: Prisma.TransactionClient,
  tool: {
    id: string;
    code: string;
    maxLifeMinutes: number;
    totalStock: number;
    availableStock: number;
    borrowedStock: number;
    repairStock: number;
  }
) {
  const existingCount = await tx.toolUnit.count({ where: { toolId: tool.id } });
  if (existingCount > 0 || tool.totalStock <= 0) return [];

  const availUnits = await generateToolUnitsTx(tx, {
    toolId: tool.id,
    toolCode: tool.code,
    maxLifeMinutes: tool.maxLifeMinutes || 1200,
    count: Math.max(0, tool.availableStock),
    status: 'TERSEDIA',
  });

  const borrowedUnits = await generateToolUnitsTx(tx, {
    toolId: tool.id,
    toolCode: tool.code,
    maxLifeMinutes: tool.maxLifeMinutes || 1200,
    count: Math.max(0, tool.borrowedStock),
    status: 'DIPINJAM',
  });

  const repairUnits = await generateToolUnitsTx(tx, {
    toolId: tool.id,
    toolCode: tool.code,
    maxLifeMinutes: tool.maxLifeMinutes || 1200,
    count: Math.max(0, tool.repairStock),
    status: 'PERLU_ASAH',
  });

  return [...availUnits, ...borrowedUnits, ...repairUnits];
}
