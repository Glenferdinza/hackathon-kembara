/**
 * Utilitas Barcode 1D Khusus User / Karyawan (PT YPTI).
 * Menggunakan prefix baku "USR-" agar 100% terpisah dan tidak pernah bentrok
 * dengan barcode Tool ("TOL-..."), Inventaris ("INV-..."), atau kode supplier.
 */

export const USER_BARCODE_PREFIX = 'USR-';

/**
 * Membangun kode barcode 1D unik untuk karyawan berdasarkan NIK (7 digit) dan versi kartu.
 * - Versi 1: USR-<NIK> (contoh: USR-2600101)
 * - Versi >= 2 (kartu pengganti): USR-<NIK>-V<versi> (contoh: USR-2600101-V2)
 */
export function buildUserBarcode(nik: string, cardVersion = 1): string {
  const cleanNik = nik.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const safeVersion = Number.isInteger(cardVersion) && cardVersion > 1 ? cardVersion : 1;
  if (!cleanNik) return '';
  return safeVersion > 1
    ? `${USER_BARCODE_PREFIX}${cleanNik}-V${safeVersion}`
    : `${USER_BARCODE_PREFIX}${cleanNik}`;
}

/**
 * Mengecek apakah suatu string barcode merupakan barcode khusus user ("USR-...").
 */
export function isUserBarcode(rawCode?: string | null): boolean {
  if (typeof rawCode !== 'string') return false;
  return rawCode.trim().toUpperCase().startsWith(USER_BARCODE_PREFIX);
}

/**
 * Mengekstrak NIK dasar dari format barcode user ("USR-2600101" atau "USR-2600101-V2").
 * Mengembalikan null bila format tidak valid.
 */
export function parseUserBarcodeNik(rawCode?: string | null): { nik: string; version: number } | null {
  if (typeof rawCode !== 'string') return null;
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized.startsWith(USER_BARCODE_PREFIX)) return null;
  const body = normalized.slice(USER_BARCODE_PREFIX.length);
  const match = /^(\d{7})(?:-V(\d+))?$/.exec(body);
  if (!match) return null;
  const version = match[2] ? parseInt(match[2], 10) : 1;
  return {
    nik: match[1],
    version: Number.isInteger(version) && version >= 1 ? version : 1,
  };
}

/**
 * Mengembalikan pesan error apabila suatu kode barang/unit memakai prefix khusus user ("USR-").
 */
export function getReservedUserBarcodeError(
  rawCode?: string | null,
  fieldLabel = 'Kode barang'
): string | null {
  if (!rawCode || typeof rawCode !== 'string') return null;
  const trimmed = rawCode.trim().toUpperCase();
  if (trimmed.startsWith(USER_BARCODE_PREFIX)) {
    return `${fieldLabel} tidak boleh diawali "${USER_BARCODE_PREFIX}" karena prefix tersebut khusus untuk barcode User/Karyawan.`;
  }
  return null;
}

/**
 * Memastikan setiap object karyawan memiliki nilai userBarcode yang konsisten.
 */
export function resolveEmployeeBarcode(emp: {
  nik?: string | null;
  cardVersion?: number | null;
  userBarcode?: string | null;
}): string {
  const existing = typeof emp.userBarcode === 'string' ? emp.userBarcode.trim().toUpperCase() : '';
  if (existing) return existing;
  if (!emp.nik) return '';
  return buildUserBarcode(emp.nik, emp.cardVersion ?? 1);
}
