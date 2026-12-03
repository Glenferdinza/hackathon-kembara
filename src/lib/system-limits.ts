/**
 * Batas operasional sistem yang dapat diatur lewat environment variable server.
 * Nilai 0 berarti tanpa batas.
 */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export type AccountRole = 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR';

/** Kuota akun AKTIF per peran. Akun NONAKTIF tidak dihitung. */
export function getAccountLimits(): Record<AccountRole, number> {
  return {
    SUPER_ADMIN: envInt('MAX_SUPER_ADMIN_ACCOUNTS', 2),
    ADMIN: envInt('MAX_ADMIN_ACCOUNTS', 0),
    OPERATOR: envInt('MAX_OPERATOR_ACCOUNTS', 0),
  };
}

export const ACCOUNT_ROLE_LABEL: Record<AccountRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  OPERATOR: 'Operator',
};

/** Default tanpa batas (0). Batas berapa kali satu unit pinjaman boleh dioper antar shift sebelum wajib dikembalikan. */
export function getMaxHandoversPerItem(): number {
  return envInt('MAX_HANDOVERS_PER_ITEM', 0);
}

export function isQuotaFull(limit: number, activeCount: number): boolean {
  return limit > 0 && activeCount >= limit;
}
