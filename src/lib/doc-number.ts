import type { Prisma } from '@prisma/client';

export type DocSequenceKind = 'REQ' | 'LOAN' | 'RET' | 'RETQ' | 'HOV' | 'APV';

function parseTrailingSeq(code: string, prefix: string): number {
  if (!code.startsWith(prefix)) return 0;
  const suffix = code.slice(prefix.length);
  if (!/^\d+$/.test(suffix)) return 0;
  const n = parseInt(suffix, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Menghasilkan nomor dokumen sekuensial atomik (<KIND>-YYYYMM-XXXX) di dalam prisma.$transaction.
 * Memakai PostgreSQL advisory lock per prefix agar aman dari race condition saat request paralel.
 */
export async function nextSequentialDocNumberTx(
  tx: Prisma.TransactionClient,
  kind: DocSequenceKind,
  referenceDate: Date = new Date()
): Promise<string> {
  const ym = `${referenceDate.getFullYear()}${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;
  const prefix = `${kind}-${ym}-`;

  try {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${prefix}))`;
  } catch {
    // Abaikan jika bukan runtime PostgreSQL standar
  }

  let existingCodes: string[] = [];
  if (kind === 'REQ') {
    const rows = await tx.loanRequest.findMany({
      where: { requestNumber: { startsWith: prefix } },
      select: { requestNumber: true },
    });
    existingCodes = rows.map((r) => r.requestNumber);
  } else if (kind === 'LOAN') {
    const rows = await tx.loanTransaction.findMany({
      where: { transactionNumber: { startsWith: prefix } },
      select: { transactionNumber: true },
    });
    existingCodes = rows.map((r) => r.transactionNumber);
  } else if (kind === 'RET') {
    const rows = await tx.returnTransaction.findMany({
      where: { returnNumber: { startsWith: prefix } },
      select: { returnNumber: true },
    });
    existingCodes = rows.map((r) => r.returnNumber);
  } else if (kind === 'RETQ') {
    const rows = await tx.returnRequest.findMany({
      where: { requestNumber: { startsWith: prefix } },
      select: { requestNumber: true },
    });
    existingCodes = rows.map((r) => r.requestNumber);
  } else if (kind === 'HOV') {
    const rows = await tx.shiftHandover.findMany({
      where: { handoverNumber: { startsWith: prefix } },
      select: { handoverNumber: true },
    });
    existingCodes = rows.map((r) => r.handoverNumber);
  } else if (kind === 'APV') {
    const rows = await tx.stockApproval.findMany({
      where: { requestNumber: { startsWith: prefix } },
      select: { requestNumber: true },
    });
    existingCodes = rows.map((r) => r.requestNumber);
  }

  let maxSeq = 0;
  for (const code of existingCodes) {
    const seq = parseTrailingSeq(code, prefix);
    if (seq > maxSeq) maxSeq = seq;
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}
