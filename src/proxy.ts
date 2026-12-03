import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { verifySessionToken } from '@/lib/session-token';

const SESSION_COOKIE = 'ypti_erp_session';

const VALID_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'TOOLMAN', 'OPERATOR']);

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
  '/api/help',
];

const OPERATOR_READONLY_API_PREFIXES = [
  '/api/tools',
  '/api/inventories',
  '/api/employees',
  '/api/categories',
  '/api/tool-units',
  '/api/help',
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionCookie = request.cookies.get(SESSION_COOKIE)?.value;

  // 1. Abaikan aset statis, manifest, service worker, halaman publik, dan endpoint token-authenticated
  const isStaticAsset =
    !pathname.startsWith('/api/') &&
    (pathname === '/favicon.ico' ||
      pathname === '/manifest.json' ||
      pathname === '/admin-manifest.json' ||
      pathname === '/sw.js' ||
      pathname === '/apple-icon.png' ||
      pathname === '/icon.png' ||
      pathname === '/ypti-logo.png' ||
      pathname.startsWith('/icons/') ||
      /\.(?:png|svg|ico|webp|jpg|jpeg|webmanifest)$/i.test(pathname));

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/auth') ||
    pathname === '/api/health' ||
    pathname === '/api/cron/overdue-push' ||
    pathname === '/api/tool-usage/telemetry' ||
    pathname === '/api/rfid/device' ||
    pathname === '/api/download/desktop' ||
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
    }>(sessionCookie, 'session');
    if (
      parsed?.id &&
      parsed?.role &&
      VALID_ROLES.has(parsed.role) &&
      parsed.status !== 'NONAKTIF'
    ) {
      parsedRole = parsed.role;
      parsedMustChangePassword = Boolean(parsed.mustChangePassword);
    }
  }

  // 2. Paksa ganti kata sandi perdana SEBELUM akses ke halaman apa pun (/download, /download/admin, dll.)
  if (sessionCookie && parsedRole && parsedMustChangePassword) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }
    if (pathname !== '/operator/change-password' && pathname !== '/login' && pathname !== '/operator/login') {
      return NextResponse.redirect(new URL('/operator/change-password', request.url));
    }
    return NextResponse.next();
  }

  // 3. Halaman distribusi publik (/download) dan distribusi admin tersembunyi (/download/admin)
  if (pathname === '/download') {
    return NextResponse.next();
  }
  if (pathname === '/download/admin') {
    if (parsedRole === 'OPERATOR') {
      return NextResponse.redirect(new URL('/operator', request.url));
    }
    return NextResponse.next();
  }

  // 4. Jika sudah login dan mencoba mengakses halaman login, alihkan sesuai peran
  if (pathname === '/login' || pathname === '/operator/login') {
    if (sessionCookie && parsedRole) {
      const dest = parsedRole === 'OPERATOR' ? '/operator' : '/';
      return NextResponse.redirect(new URL(dest, request.url));
    }
    return NextResponse.next();
  }

  // 5. Jika belum login dan mengakses halaman privat atau API privat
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

  if (pathname === '/operator/change-password') {
    const dest = parsedRole === 'OPERATOR' ? '/operator' : '/';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  // 6. Isolasi portal khusus peran OPERATOR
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
          { error: 'Akses ditolak. Endpoint ini khusus petugas Toolman / Admin Tool Room.' },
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

  // 7. Pembatasan akses khusus Admin (Manajemen Akun Pengguna)
  if (pathname.startsWith('/users') || pathname.startsWith('/api/users')) {
    if (parsedRole !== 'SUPER_ADMIN') {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json(
          { error: 'Akses ditolak. Hanya Admin yang berhak mengelola akun pengguna.' },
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
