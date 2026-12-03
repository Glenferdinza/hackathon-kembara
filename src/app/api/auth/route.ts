import { NextResponse } from 'next/server';
import {
  loginAdmin,
  logoutAdmin,
  getSession,
  getSessionWithStatus,
  updateOwnAccountProfile,
  changeMandatoryOperatorPassword,
} from '@/lib/auth';
import { checkRateLimit, clearRateLimit, recordFailedRateLimit } from '@/lib/rate-limit';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const email = body?.email;
    const password = body?.password;
    const loginScope = body?.loginScope;

    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      !password
    ) {
      return NextResponse.json(
        { error: 'ID Pengguna dan kata sandi wajib berupa teks yang valid.' },
        { status: 400 }
      );
    }

    const cleanIdentifier = email.trim();
    const limit = checkRateLimit('auth-login', request, cleanIdentifier, {
      maxAttempts: 6,
      accountMaxAttempts: 10,
    });
    if (limit.blocked) {
      return NextResponse.json(
        {
          error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${Math.ceil(
            limit.retryAfterSec / 60
          )} menit.`,
        },
        {
          status: 429,
          headers: { 'Retry-After': String(limit.retryAfterSec) },
        }
      );
    }

    const scope =
      loginScope === 'OPERATOR' || loginScope === 'ADMIN'
        ? (loginScope as 'OPERATOR' | 'ADMIN')
        : undefined;
    const result = await loginAdmin(cleanIdentifier, password, scope);
    if (!result.success) {
      recordFailedRateLimit('auth-login', request, cleanIdentifier);
      return NextResponse.json({ error: result.error }, { status: 401 });
    }

    clearRateLimit('auth-login', request, cleanIdentifier);
    return NextResponse.json({ success: true, user: result.user });
  } catch (err: unknown) {
    console.error('[api/auth POST]', err);
    return NextResponse.json(
      { error: 'Terjadi kesalahan server saat proses autentikasi.' },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  await logoutAdmin();
  return NextResponse.json({ success: true });
}

export async function GET() {
  const result = await getSessionWithStatus();
  if (!result.session) {
    const res = NextResponse.json({
      user: null,
      sessionReplaced: result.status === 'replaced',
    });
    res.cookies.delete('ypti_erp_session');
    return res;
  }
  return NextResponse.json({ user: result.session, sessionReplaced: false });
}

export async function PATCH(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json(
        { error: 'Sesi login tidak ditemukan atau telah berakhir.' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);

    if (body?.action === 'mandatory_change') {
      if (!session.mustChangePassword) {
        return NextResponse.json(
          { error: 'Akses ditolak. Akun Anda tidak berada pada mode wajib ganti sandi awal.' },
          { status: 403 }
        );
      }

      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
      const confirmPassword = typeof body?.confirmPassword === 'string' ? body.confirmPassword : '';
      if (!newPassword || !confirmPassword) {
        return NextResponse.json(
          { error: 'Kata sandi baru dan konfirmasi kata sandi wajib diisi.' },
          { status: 400 }
        );
      }
      if (newPassword !== confirmPassword) {
        return NextResponse.json(
          { error: 'Konfirmasi kata sandi baru tidak cocok.' },
          { status: 400 }
        );
      }
      const result = await changeMandatoryOperatorPassword(session.id, newPassword);
      if (!result.success) {
        return NextResponse.json({ error: result.error }, { status: result.status || 400 });
      }
      return NextResponse.json({ success: true, user: result.user });
    }

    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib menyelesaikan pengaturan kata sandi awal terlebih dahulu.' },
        { status: 403 }
      );
    }

    const result = await updateOwnAccountProfile(session.id, {
      name: body?.name,
      currentPassword: body?.currentPassword,
      newPassword: body?.newPassword,
      imageData: body?.imageData,
    });

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json({ success: true, user: result.user });
  } catch (err: unknown) {
    console.error('[api/auth PATCH]', err);
    return NextResponse.json({ error: 'Gagal memperbarui data akun pengguna.' }, { status: 500 });
  }
}
