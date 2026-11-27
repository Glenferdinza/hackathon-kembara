import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { verifySessionToken } from '@/lib/session-token';

const SESSION_COOKIE = 'ypti_erp_session';

const OPERATOR_ALLOWED_API_PREFIXES = [
  '/api/auth',
  '/api/operator',
  '/api/loan-requests',
  '/api/return-requests',
  '/api/handovers',
  '/api/notifications',
  '/api/tools',
  '/api/inventories',
  '/api/employees',
  '/api/categories',
  '/api/tool-units',
];

const OPERATOR_READONLY_API_PREFIXES = [
  '/api/tools',
  '/api/inventories',
  '/api/employees',
  '/api/categories',
  '/api/tool-units',
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionCookie = request.cookies.get(SESSION_COOKIE)?.value;

  // 1. Abaikan berkas statis, favicon, logo, manifest Operator, sw, halaman unduhan Operator, healthcheck, cron, dan API publik
  const isStaticAsset =
    !pathname.startsWith('/api/') &&
    (pathname.endsWith('.png') ||
      pathname.endsWith('.svg') ||
      pathname.endsWith('.ico') ||
      pathname.endsWith('.webp') ||
      pathname.endsWith('.jpg') ||
      pathname.endsWith('.jpeg') ||
      pathname.endsWith('.txt') ||
      pathname.endsWith('.webmanifest'));

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/auth') ||
    pathname === '/api/health' ||
    pathname === '/api/cron/overdue-push' ||
    pathname === '/api/tool-usage/telemetry' ||
    pathname === '/api/download/desktop' ||
    pathname === '/favicon.ico' ||
    pathname === '/manifest.json' ||
    pathname === '/sw.js' ||
    pathname === '/download' ||
    isStaticAsset
  ) {
    return NextResponse.next();
  }

  let parsedRole: string | null = null;
  let parsedMustChangePassword = false;
  if (sessionCookie) {
    const parsed = await verifySessionToken<{
      id?: string;
      role?: string;
      status?: string;
      mustChangePassword?: boolean;
    }>(sessionCookie);
    if (parsed?.id && parsed?.role && parsed.status !== 'NONAKTIF') {
      parsedRole = parsed.role;
      parsedMustChangePassword = Boolean(parsed.mustChangePassword);
    }
  }

  // 1B. Halaman & manifest distribusi tersembunyi Admin (/download/admin & /admin-manifest.json):
  // Boleh diakses guest (untuk gerbang verifikasi Admin di PC baru) dan ADMIN/SUPER_ADMIN, namun tertutup total bagi OPERATOR.
  if (pathname === '/download/admin' || pathname === '/admin-manifest.json') {
    if (parsedRole === 'OPERATOR') {
      return NextResponse.redirect(new URL('/operator', request.url));
    }
    return NextResponse.next();
  }

  // 2. Jika sudah login dan mencoba mengakses halaman login, alihkan sesuai peran / status sandi
  if (pathname === '/login' || pathname === '/operator/login') {
    if (sessionCookie && parsedRole) {
      const dest = parsedMustChangePassword
        ? '/operator/change-password'
        : parsedRole === 'OPERATOR'
        ? '/operator'
        : '/';
      return NextResponse.redirect(new URL(dest, request.url));
    }
    return NextResponse.next();
  }

  // 3. Jika belum login dan mengakses halaman privat atau API mutasi privat
  if (!sessionCookie || !parsedRole) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json(
        { error: 'Akses ditolak. Sesi autentikasi tidak ditemukan.' },
        { status: 401 }
      );
    }
    const loginDest = pathname.startsWith('/operator')
      ? '/login?mode=operator'
      : pathname === '/' && request.nextUrl.searchParams.get('mode') === 'admin'
      ? '/login?mode=admin'
      : '/login';
    return NextResponse.redirect(new URL(loginDest, request.url));
  }

  // 3B. Paksa ganti kata sandi perdana sebelum mengakses fitur lain
  if (parsedMustChangePassword) {
    if (pathname.startsWith('/api/')) {
      if (pathname.startsWith('/api/auth')) {
        return NextResponse.next();
      }
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }
    if (pathname !== '/operator/change-password') {
      return NextResponse.redirect(new URL('/operator/change-password', request.url));
    }
    return NextResponse.next();
  }

  if (pathname === '/operator/change-password') {
    const dest = parsedRole === 'OPERATOR' ? '/operator' : '/';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  // 4. Isolasi portal khusus peran OPERATOR
  if (parsedRole === 'OPERATOR') {
    if (pathname.startsWith('/api/')) {
      const allowed = OPERATOR_ALLOWED_API_PREFIXES.some((prefix) =>
        pathname.startsWith(prefix)
      );
      const isReadonlyPrefix = OPERATOR_READONLY_API_PREFIXES.some((prefix) =>
        pathname.startsWith(prefix)
      );
      if (!allowed || (isReadonlyPrefix && request.method !== 'GET')) {
        return NextResponse.json(
          { error: 'Akses ditolak. Endpoint ini khusus petugas Admin Tool Room.' },
          { status: 403 }
        );
      }
      return NextResponse.next();
    }

    const isAllowedPage =
      pathname === '/operator' ||
      pathname.startsWith('/operator/') ||
      pathname === '/help' ||
      pathname === '/download';

    if (!isAllowedPage) {
      return NextResponse.redirect(new URL('/operator', request.url));
    }
    return NextResponse.next();
  }

  // 5. Pembatasan akses khusus Super Admin (Manajemen Akun Pengguna)
  if (pathname.startsWith('/users') || pathname.startsWith('/api/users')) {
    if (parsedRole !== 'SUPER_ADMIN') {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json(
          { error: 'Akses ditolak. Hanya Super Admin yang berhak mengelola akun pengguna.' },
          { status: 403 }
        );
      }
      return NextResponse.redirect(new URL('/', request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
};
