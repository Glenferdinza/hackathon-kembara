import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { prisma } from './prisma';
import bcrypt from 'bcryptjs';
import { signSessionToken, verifySessionToken } from './session-token';
import { parseItemImageInput } from './item-image';

const SESSION_COOKIE = 'ypti_erp_session';
const VALID_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN', 'OPERATOR']);

async function resolveSecureCookieFlag(): Promise<boolean> {
  if (process.env.FORCE_SECURE_COOKIE === 'false') return false;
  if (process.env.ALLOW_INSECURE_HTTP_COOKIE === 'true') return false;
  if (process.env.FORCE_SECURE_COOKIE === 'true') return true;
  if (process.env.NODE_ENV === 'production') return true;
  try {
    const h = await headers();
    const proto = h.get('x-forwarded-proto') || '';
    if (proto.toLowerCase().includes('https')) return true;
  } catch {
    // ignore headers access errors
  }
  return false;
}

export interface AdminSession {
  id: string;
  name: string;
  email: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR' | string;
  department: string;
  status: string;
  mustChangePassword?: boolean;
  employeeId?: string | null;
  employeeNik?: string | null;
  avatarUpdatedAt?: string | null;
  sv?: string;
  sid?: string;
}

export type SessionLookupResult =
  | { status: 'authenticated'; session: AdminSession }
  | { status: 'replaced' | 'unauthenticated'; session: null };

export async function computeSessionVersion(user: {
  passwordHash: string;
  role: string;
  status: string;
  mustChangePassword: boolean;
}): Promise<string> {
  const material = new TextEncoder().encode(
    `${user.passwordHash}|${user.role}|${user.status}|${user.mustChangePassword ? '1' : '0'}`
  );
  const digest = await globalThis.crypto.subtle.digest('SHA-256', material);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateTemporaryPassword(length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789abcdefghjkmnpqrstuvwxyz';
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

export async function getSessionWithStatus(): Promise<SessionLookupResult> {
  const cookieStore = await cookies();
  const sessionValue = cookieStore.get(SESSION_COOKIE)?.value;

  if (!sessionValue) return { status: 'unauthenticated', session: null };

  try {
    const parsed = await verifySessionToken<AdminSession>(sessionValue, 'session');
    if (!parsed?.id || !parsed.role || !VALID_ROLES.has(parsed.role) || !parsed.sv || !parsed.sid) {
      return { status: 'unauthenticated', session: null };
    }

    // Timeout guard 3500ms: fail-closed agar token nonaktif / reset sandi / sesi tergantikan tidak pernah lolos
    let dbUser = null;
    try {
      const dbPromise = prisma.user.findUnique({
        where: { id: parsed.id },
        select: {
          id: true,
          name: true,
          email: true,
          passwordHash: true,
          role: true,
          department: true,
          status: true,
          mustChangePassword: true,
          activeSessionId: true,
          imageUpdatedAt: true,
          employeeId: true,
          employee: {
            select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
          },
        },
      });
      const timeoutPromise = new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error('DB_TIMEOUT')), 3500)
      );
      dbUser = await Promise.race([dbPromise, timeoutPromise]);
    } catch {
      return { status: 'unauthenticated', session: null };
    }

    if (!dbUser || dbUser.status === 'NONAKTIF') {
      return { status: 'unauthenticated', session: null };
    }
    if (dbUser.employee && dbUser.employee.status === 'NONAKTIF') {
      return { status: 'unauthenticated', session: null };
    }
    if (!VALID_ROLES.has(dbUser.role)) {
      return { status: 'unauthenticated', session: null };
    }

    // Single active session guard: jika akun sudah login di perangkat lain, sesi lama ditolak
    if (!dbUser.activeSessionId || parsed.sid !== dbUser.activeSessionId) {
      return {
        status: dbUser.activeSessionId ? 'replaced' : 'unauthenticated',
        session: null,
      };
    }

    const expectedSv = await computeSessionVersion({
      passwordHash: dbUser.passwordHash,
      role: dbUser.role,
      status: dbUser.status,
      mustChangePassword: Boolean(dbUser.mustChangePassword),
    });
    if (parsed.sv !== expectedSv) {
      return { status: 'unauthenticated', session: null };
    }

    return {
      status: 'authenticated',
      session: {
        id: dbUser.id,
        name: dbUser.name,
        email: dbUser.email,
        role: dbUser.role,
        department: dbUser.department || dbUser.employee?.department || 'Tool Room & Warehouse',
        status: dbUser.status || 'AKTIF',
        mustChangePassword: Boolean(dbUser.mustChangePassword),
        employeeId: dbUser.employeeId ?? dbUser.employee?.id ?? null,
        employeeNik: dbUser.employee?.nik ?? null,
        avatarUpdatedAt:
          (dbUser.imageUpdatedAt ?? dbUser.employee?.imageUpdatedAt)?.toISOString() ?? null,
        sv: expectedSv,
        sid: dbUser.activeSessionId,
      },
    };
  } catch {
    return { status: 'unauthenticated', session: null };
  }
}

export async function getSession(): Promise<AdminSession | null> {
  const result = await getSessionWithStatus();
  return result.session;
}

export async function requireActiveSession(
  allowedRoles?: readonly string[]
): Promise<
  | { session: AdminSession; response: null }
  | { session: null; response: NextResponse }
> {
  const session = await getSession();
  if (!session) {
    return {
      session: null,
      response: NextResponse.json(
        { error: 'Akses ditolak. Sesi autentikasi tidak valid atau telah berakhir.' },
        { status: 401 }
      ),
    };
  }

  if (session.mustChangePassword) {
    return {
      session: null,
      response: NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses layanan sistem.' },
        { status: 403 }
      ),
    };
  }

  const normalizedRole = session.role === 'TOOLMAN' ? 'ADMIN' : session.role;
  if (
    allowedRoles &&
    !allowedRoles.includes(session.role) &&
    !allowedRoles.includes(normalizedRole)
  ) {
    return {
      session: null,
      response: NextResponse.json(
        { error: 'Akses ditolak. Peran akun Anda tidak memiliki otorisasi.' },
        { status: 403 }
      ),
    };
  }

  return { session, response: null };
}

export async function loginAdmin(
  usernameInput: string,
  passwordPlain: string,
  loginScope?: 'OPERATOR' | 'ADMIN'
): Promise<{ success: boolean; error?: string; user?: AdminSession }> {
  const cleanUsername = usernameInput.trim();
  const genericAuthError = 'ID Pengguna atau kata sandi tidak sesuai.';

  let user = await prisma.user.findUnique({
    where: { email: cleanUsername },
    include: {
      employee: {
        select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
      },
    },
  });

  if (!user && cleanUsername.toUpperCase() !== cleanUsername) {
    user = await prisma.user.findUnique({
      where: { email: cleanUsername.toUpperCase() },
      include: {
        employee: {
          select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
        },
      },
    });
  }

  if (!user) {
    user = await prisma.user.findFirst({
      where: { email: { equals: cleanUsername, mode: 'insensitive' } },
      include: {
        employee: {
          select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
        },
      },
    });
  }

  let pendingLegacyNikSyncEmp: { id: string; userId: string; nik: string } | null = null;
  if (!user && /^\d{7}$/.test(cleanUsername)) {
    const matchingEmp = await prisma.employee.findUnique({
      where: { nik: cleanUsername },
      include: {
        user: {
          include: {
            employee: {
              select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
            },
          },
        },
      },
    });
    if (
      matchingEmp &&
      matchingEmp.status !== 'NONAKTIF' &&
      matchingEmp.user &&
      matchingEmp.user.role === 'OPERATOR'
    ) {
      user = matchingEmp.user;
      if (matchingEmp.user.email !== matchingEmp.nik) {
        pendingLegacyNikSyncEmp = {
          id: matchingEmp.id,
          userId: matchingEmp.user.id,
          nik: matchingEmp.nik,
        };
      }
    }
  }

  if (!user || user.status === 'NONAKTIF' || (user.employee && user.employee.status === 'NONAKTIF')) {
    return { success: false, error: genericAuthError };
  }

  // Keyboard HP (Gboard/autocorrect) sering menyisipkan spasi tak terlihat di awal/akhir.
  // Coba sandi apa adanya dulu, lalu versi ter-trim bila berbeda.
  let isValid = await bcrypt.compare(passwordPlain, user.passwordHash);
  const trimmedPassword = passwordPlain.trim();
  if (!isValid && trimmedPassword && trimmedPassword !== passwordPlain) {
    isValid = await bcrypt.compare(trimmedPassword, user.passwordHash);
  }
  if (!isValid) {
    return { success: false, error: genericAuthError };
  }

  // Sandi sudah terverifikasi: aman memberi tahu tab login yang benar.
  if (loginScope === 'OPERATOR' && user.role !== 'OPERATOR') {
    return {
      success: false,
      error: 'Akun ini adalah akun Toolman / Admin. Silakan masuk melalui tab Toolman & Admin.',
    };
  }
  if (loginScope === 'ADMIN' && user.role === 'OPERATOR') {
    return {
      success: false,
      error: 'Akun ini adalah akun Operator. Silakan masuk melalui tab Portal Operator.',
    };
  }

  // Jalankan penyelarasan ID NIK & tetapkan activeSessionId tunggal (menonaktifkan sesi perangkat lain)
  const newSessionId = globalThis.crypto.randomUUID();
  const updatedWithSession = await prisma.user
    .update({
      where: { id: user.id },
      data: {
        ...(pendingLegacyNikSyncEmp ? { email: pendingLegacyNikSyncEmp.nik } : {}),
        activeSessionId: newSessionId,
        activeSessionAt: new Date(),
      },
      include: {
        employee: {
          select: { id: true, nik: true, department: true, status: true, imageUpdatedAt: true },
        },
      },
    })
    .catch(() => null);
  if (updatedWithSession) {
    user = updatedWithSession;
  }

  const sv = await computeSessionVersion({
    passwordHash: user.passwordHash,
    role: user.role,
    status: user.status,
    mustChangePassword: Boolean(user.mustChangePassword),
  });

  const sessionData: AdminSession = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    department: user.department || user.employee?.department || 'Tool Room & Central Warehouse',
    status: user.status || 'AKTIF',
    mustChangePassword: Boolean(user.mustChangePassword),
    employeeId: user.employeeId ?? user.employee?.id ?? null,
    employeeNik: user.employee?.nik ?? null,
    avatarUpdatedAt:
      (user.imageUpdatedAt ?? user.employee?.imageUpdatedAt)?.toISOString() ?? null,
    sv,
    sid: newSessionId,
  };

  const [cookieStore, signedToken, isSecure] = await Promise.all([
    cookies(),
    signSessionToken(sessionData, undefined, 'session'),
    resolveSecureCookieFlag(),
  ]);
  cookieStore.set(SESSION_COOKIE, signedToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  });

  await prisma.auditLog
    .create({
      data: {
        action: 'LOGIN_SISTEM',
        adminId: user.id,
        adminName: user.name,
        details: `Pengguna ${user.name} (ID ${user.email}, ${user.role}) masuk ke dalam sistem.`,
      },
    })
    .catch(() => {});

  return { success: true, user: sessionData };
}

export async function updateOwnAccountProfile(
  userId: string,
  payload: {
    name?: string;
    currentPassword?: string;
    newPassword?: string;
    imageData?: string | null;
  }
): Promise<{ success: boolean; error?: string; user?: AdminSession }> {
  const imageInput = parseItemImageInput(payload.imageData);
  if (imageInput.kind === 'invalid') {
    return { success: false, error: imageInput.error };
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      employee: {
        select: { id: true, nik: true, department: true, imageUpdatedAt: true },
      },
    },
  });

  if (!dbUser || dbUser.status === 'NONAKTIF') {
    return { success: false, error: 'Akun pengguna tidak ditemukan atau berstatus nonaktif.' };
  }

  const updateData: {
    name?: string;
    passwordHash?: string;
    mustChangePassword?: boolean;
    imageData?: string | null;
    imageUpdatedAt?: Date | null;
  } = {};
  const trimmedName = typeof payload.name === 'string' ? payload.name.trim() : '';
  const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
  const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';

  if (trimmedName && dbUser.role !== 'OPERATOR' && trimmedName !== dbUser.name) {
    if (trimmedName.length < 2) {
      return { success: false, error: 'Nama tampilan minimal terdiri dari 2 karakter.' };
    }
    updateData.name = trimmedName;
  }

  if (newPassword) {
    if (!currentPassword) {
      return { success: false, error: 'Kata sandi saat ini wajib diisi untuk mengganti sandi.' };
    }
    const isMatch = await bcrypt.compare(currentPassword, dbUser.passwordHash);
    if (!isMatch) {
      return { success: false, error: 'Kata sandi saat ini tidak sesuai.' };
    }
    if (newPassword.trim().length < 6) {
      return { success: false, error: 'Kata sandi baru minimal terdiri dari 6 karakter non-spasi.' };
    }
    if (dbUser.role === 'OPERATOR' && newPassword.trim().toLowerCase() === 'operator123') {
      return { success: false, error: 'Kata sandi baru tidak boleh sama dengan kata sandi bawaan sistem.' };
    }
    const salt = await bcrypt.genSalt(10);
    updateData.passwordHash = await bcrypt.hash(newPassword.trim(), salt);
    updateData.mustChangePassword = false;
  }

  const now = new Date();
  if (imageInput.kind === 'set') {
    updateData.imageData = imageInput.dataUrl;
    updateData.imageUpdatedAt = now;
  } else if (imageInput.kind === 'remove') {
    updateData.imageData = null;
    updateData.imageUpdatedAt = null;
  }

  if (Object.keys(updateData).length === 0) {
    return { success: false, error: 'Tidak ada perubahan profil atau kata sandi untuk disimpan.' };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const savedUser = await tx.user.update({
      where: { id: dbUser.id },
      data: updateData,
    });
    if (dbUser.employeeId && imageInput.kind !== 'unchanged') {
      await tx.employee.update({
        where: { id: dbUser.employeeId },
        data: {
          imageData: imageInput.kind === 'set' ? imageInput.dataUrl : null,
          imageUpdatedAt: imageInput.kind === 'set' ? now : null,
        },
      });
    }
    return savedUser;
  });

  const sv = await computeSessionVersion({
    passwordHash: updated.passwordHash,
    role: updated.role,
    status: updated.status,
    mustChangePassword: Boolean(updated.mustChangePassword),
  });

  const effectiveAvatarDate =
    imageInput.kind === 'unchanged'
      ? updated.imageUpdatedAt ?? dbUser.employee?.imageUpdatedAt ?? null
      : updated.imageUpdatedAt ?? null;

  const sessionData: AdminSession = {
    id: updated.id,
    name: updated.name,
    email: updated.email,
    role: updated.role,
    department: updated.department || dbUser.employee?.department || 'Tool Room & Central Warehouse',
    status: updated.status || 'AKTIF',
    mustChangePassword: Boolean(updated.mustChangePassword),
    employeeId: updated.employeeId ?? dbUser.employee?.id ?? null,
    employeeNik: dbUser.employee?.nik ?? null,
    avatarUpdatedAt: effectiveAvatarDate ? effectiveAvatarDate.toISOString() : null,
    sv,
    sid: updated.activeSessionId ?? undefined,
  };

  const [cookieStore, signedToken, isSecure] = await Promise.all([
    cookies(),
    signSessionToken(sessionData, undefined, 'session'),
    resolveSecureCookieFlag(),
  ]);
  cookieStore.set(SESSION_COOKIE, signedToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  });

  await prisma.auditLog
    .create({
      data: {
        action: 'PERBARUI_PROFIL_MANDIRI',
        adminId: updated.id,
        adminName: updated.name,
        details: `Pengguna ${updated.name} (ID ${updated.email}) memperbarui ${
          [
            updateData.name ? 'nama tampilan' : '',
            updateData.passwordHash ? 'kata sandi' : '',
            imageInput.kind === 'set' ? 'foto profil' : imageInput.kind === 'remove' ? 'hapus foto profil' : '',
          ]
            .filter(Boolean)
            .join(', ') || 'profil'
        } secara mandiri.`,
      },
    })
    .catch(() => {});

  return { success: true, user: sessionData };
}

export async function changeMandatoryOperatorPassword(
  userId: string,
  newPasswordPlain: string
): Promise<{ success: boolean; error?: string; status?: number; user?: AdminSession }> {
  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      employee: {
        select: { id: true, nik: true, department: true, imageUpdatedAt: true },
      },
    },
  });

  if (!dbUser || dbUser.status === 'NONAKTIF') {
    return {
      success: false,
      status: 403,
      error: 'Akun pengguna tidak ditemukan atau berstatus nonaktif.',
    };
  }

  if (!dbUser.mustChangePassword) {
    return {
      success: false,
      status: 403,
      error: 'Akses ditolak. Akun Anda tidak berada pada mode wajib ganti sandi awal.',
    };
  }

  const cleanPass = typeof newPasswordPlain === 'string' ? newPasswordPlain : '';
  if (cleanPass.trim().length < 6) {
    return {
      success: false,
      status: 400,
      error: 'Kata sandi baru minimal terdiri dari 6 karakter non-spasi.',
    };
  }
  if (cleanPass.trim().toLowerCase() === 'operator123') {
    return {
      success: false,
      status: 400,
      error: 'Kata sandi baru tidak boleh menggunakan sandi bawaan sistem. Gunakan kata sandi pribadi Anda.',
    };
  }

  const isSameAsOld = await bcrypt.compare(cleanPass.trim(), dbUser.passwordHash);
  if (isSameAsOld) {
    return {
      success: false,
      status: 400,
      error: 'Kata sandi baru harus berbeda dari kata sandi sementara sebelumnya.',
    };
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(cleanPass.trim(), salt);

  const updated = await prisma.user.update({
    where: { id: dbUser.id },
    data: {
      passwordHash,
      mustChangePassword: false,
    },
  });

  const sv = await computeSessionVersion({
    passwordHash: updated.passwordHash,
    role: updated.role,
    status: updated.status,
    mustChangePassword: false,
  });

  const sessionData: AdminSession = {
    id: updated.id,
    name: updated.name,
    email: updated.email,
    role: updated.role,
    department: updated.department || dbUser.employee?.department || 'Tool Room & Central Warehouse',
    status: updated.status || 'AKTIF',
    mustChangePassword: false,
    employeeId: updated.employeeId ?? dbUser.employee?.id ?? null,
    employeeNik: dbUser.employee?.nik ?? null,
    avatarUpdatedAt:
      (updated.imageUpdatedAt ?? dbUser.employee?.imageUpdatedAt)?.toISOString() ?? null,
    sv,
    sid: updated.activeSessionId ?? undefined,
  };

  const [cookieStore, signedToken, isSecure] = await Promise.all([
    cookies(),
    signSessionToken(sessionData, undefined, 'session'),
    resolveSecureCookieFlag(),
  ]);
  cookieStore.set(SESSION_COOKIE, signedToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/',
  });

  await prisma.auditLog
    .create({
      data: {
        action: 'GANTI_SANDI_WAJIB',
        adminId: updated.id,
        adminName: updated.name,
        details: `Pengguna ${updated.name} (ID ${updated.email}) menyelesaikan penggantian kata sandi wajib login perdana.`,
      },
    })
    .catch(() => {});

  return { success: true, user: sessionData };
}

export async function logoutAdmin() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (token) {
    const parsed = await verifySessionToken<AdminSession>(token, 'session').catch(() => null);
    if (parsed?.id && parsed?.sid) {
      await prisma.user
        .updateMany({
          where: { id: parsed.id, activeSessionId: parsed.sid },
          data: { activeSessionId: null, activeSessionAt: null },
        })
        .catch(() => {});
    }
  }
  cookieStore.delete(SESSION_COOKIE);
}
