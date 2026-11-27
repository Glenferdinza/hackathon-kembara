import { NextResponse } from 'next/server';
import {
  loginAdmin,
  logoutAdmin,
  getSession,
  updateOwnAccountProfile,
  changeMandatoryOperatorPassword,
} from '@/lib/auth';
import { checkRateLimit, clearRateLimit, recordFailedRateLimit } from '@/lib/rate-limit';

export async function POST(request: Request) {
  try {
    const { email, password, loginScope } = await request.json();
    if (!email || !password) {
      return NextResponse.json({ error: 'ID Pengguna dan kata sandi wajib diisi.' }, { status: 400 });
    }

    const cleanIdentifier = String(email).trim();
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
    const result = await loginAdmin(cleanIdentifier, String(password), scope);
    if (!result.success) {
      recordFailedRateLimit('auth-login', request, cleanIdentifier);
      return NextResponse.json({ error: result.error }, { status: 401 });
    }

    clearRateLimit('auth-login', request, cleanIdentifier);
    return NextResponse.json({ success: true, user: result.user });
  } catch (err: unknown) {
    console.error('[api/auth POST]', err);
    return NextResponse.json({ error: 'Terjadi kesalahan server saat proses autentikasi.' }, { status: 500 });
  }
}

export async function DELETE() {
  await logoutAdmin();
  return NextResponse.json({ success: true });
}

export async function GET() {
  const session = await getSession();
  return NextResponse.json({ user: session });
}

export async function PATCH(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi login tidak ditemukan atau telah berakhir.' }, { status: 401 });
    }

    const body = await request.json();

    if (body?.action === 'mandatory_change') {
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
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ success: true, user: result.user });
    }

    const result = await updateOwnAccountProfile(session.id, {
      name: body?.name,
      currentPassword: body?.currentPassword,
      newPassword: body?.newPassword,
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
