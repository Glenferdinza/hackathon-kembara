import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import bcrypt from 'bcryptjs';
import { ACCOUNT_ROLE_LABEL, getAccountLimits, isQuotaFull } from '@/lib/system-limits';

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await params;
    const body = await request.json();
    const { name, email, role, department, status, newPassword } = body;

    const targetUser = await prisma.user.findUnique({ where: { id } });
    if (!targetUser || !['SUPER_ADMIN', 'ADMIN', 'TOOLMAN'].includes(targetUser.role)) {
      return NextResponse.json({ error: 'Akun Toolman / Admin tidak ditemukan.' }, { status: 404 });
    }

    // Proteksi anti-lockout bagi akun Admin (SUPER_ADMIN) yang sedang aktif digunakan
    if (targetUser.id === session.id) {
      if (status === 'NONAKTIF') {
        return NextResponse.json(
          { error: 'Anda tidak dapat menonaktifkan akun Admin yang sedang Anda gunakan.' },
          { status: 400 }
        );
      }
      if (role && role !== 'SUPER_ADMIN') {
        return NextResponse.json(
          { error: 'Anda tidak dapat menurunkan level akses akun Admin Anda sendiri.' },
          { status: 400 }
        );
      }
    }

    // Pastikan minimal ada 1 Admin aktif tersisa
    const willDemoteOrDisableSuperAdmin =
      targetUser.role === 'SUPER_ADMIN' &&
      targetUser.status === 'AKTIF' &&
      ((role && role !== 'SUPER_ADMIN') || status === 'NONAKTIF');
    if (willDemoteOrDisableSuperAdmin) {
      const activeSuperCount = await prisma.user.count({
        where: { role: 'SUPER_ADMIN', status: 'AKTIF' },
      });
      if (activeSuperCount <= 1) {
        return NextResponse.json(
          { error: 'Minimal harus terdapat satu akun Admin aktif dalam sistem.' },
          { status: 400 }
        );
      }
    }

    const normalizedBodyRole = role === 'TOOLMAN' ? 'ADMIN' : role;
    const normalizedTargetRole = targetUser.role === 'TOOLMAN' ? 'ADMIN' : targetUser.role;
    const nextRole: 'SUPER_ADMIN' | 'ADMIN' =
      normalizedBodyRole === 'SUPER_ADMIN' || normalizedBodyRole === 'ADMIN'
        ? normalizedBodyRole
        : (normalizedTargetRole as 'SUPER_ADMIN' | 'ADMIN');
    const nextStatus = status === 'AKTIF' || status === 'NONAKTIF' ? status : targetUser.status;
    const entersActiveQuota =
      nextStatus === 'AKTIF' && (targetUser.status !== 'AKTIF' || normalizedTargetRole !== nextRole);
    if (entersActiveQuota) {
      const limit = getAccountLimits()[nextRole];
      const activeCount = await prisma.user.count({
        where: {
          role: nextRole === 'ADMIN' ? { in: ['ADMIN', 'TOOLMAN'] } : nextRole,
          status: 'AKTIF',
        },
      });
      if (isQuotaFull(limit, activeCount)) {
        return NextResponse.json(
          {
            error: `Kuota akun ${ACCOUNT_ROLE_LABEL[nextRole]} aktif sudah penuh (${activeCount}/${limit}).`,
          },
          { status: 400 }
        );
      }
    }

    const updateData: Record<string, unknown> = {};
    if (typeof name === 'string') {
      const cleanName = name.trim();
      if (!cleanName) {
        return NextResponse.json({ error: 'Nama pengguna tidak boleh kosong.' }, { status: 400 });
      }
      updateData.name = cleanName;
    }
    if (typeof email === 'string' && email.trim()) {
      const cleanEmail = email.trim();
      if (!/^\d+$/.test(cleanEmail)) {
        return NextResponse.json(
          { error: 'ID Login wajib berupa angka saja (contoh 10004).' },
          { status: 400 }
        );
      }
      if (cleanEmail !== targetUser.email) {
        const duplicate = await prisma.user.findUnique({ where: { email: cleanEmail } });
        if (duplicate) {
          return NextResponse.json(
            { error: `ID Login ${cleanEmail} sudah digunakan oleh akun lain.` },
            { status: 400 }
          );
        }
        updateData.email = cleanEmail;
      }
    }
    if (department !== undefined) updateData.department = String(department).trim();
    if (normalizedBodyRole && ['SUPER_ADMIN', 'ADMIN'].includes(normalizedBodyRole)) {
      updateData.role = normalizedBodyRole;
    }
    if (status && ['AKTIF', 'NONAKTIF'].includes(status)) {
      updateData.status = status;
    }

    if (typeof newPassword === 'string' && newPassword.length > 0) {
      if (newPassword.trim().length < 6) {
        return NextResponse.json(
          { error: 'Kata sandi baru minimal harus terdiri dari 6 karakter non-spasi.' },
          { status: 400 }
        );
      }
      const salt = await bcrypt.genSalt(10);
      updateData.passwordHash = await bcrypt.hash(newPassword, salt);
    }

    const updated = await prisma.user.update({
      where: { id },
      data: updateData,
    });

    await prisma.auditLog.create({
      data: {
        action: 'UBAH_AKSES_PENGGUNA',
        adminId: session.id,
        adminName: session.name,
        details: `Memperbarui akun ${updated.name} (${updated.email}) menjadi Role ${updated.role} dan Status ${updated.status}.`,
      },
    });

    return NextResponse.json({
      success: true,
      data: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        department: updated.department,
        status: updated.status,
      },
    });
  } catch (err) {
    console.error('[api/users/[id] PUT]', err);
    return NextResponse.json(
      { error: 'Gagal memperbarui akun pengguna.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await params;
    if (id === session.id) {
      return NextResponse.json(
        { error: 'Anda tidak dapat menghapus akun Admin yang sedang Anda gunakan.' },
        { status: 400 }
      );
    }

    const targetUser = await prisma.user.findUnique({
      where: { id },
      include: {
        _count: {
          select: { loans: true, returns: true },
        },
      },
    });

    if (!targetUser || !['SUPER_ADMIN', 'ADMIN', 'TOOLMAN'].includes(targetUser.role)) {
      return NextResponse.json({ error: 'Akun Toolman / Admin tidak ditemukan.' }, { status: 404 });
    }

    if (targetUser.role === 'SUPER_ADMIN' && targetUser.status === 'AKTIF') {
      const activeSuperCount = await prisma.user.count({
        where: { role: 'SUPER_ADMIN', status: 'AKTIF' },
      });
      if (activeSuperCount <= 1) {
        return NextResponse.json(
          { error: 'Minimal harus terdapat satu akun Admin aktif dalam sistem.' },
          { status: 400 }
        );
      }
    }

    if (targetUser._count.loans > 0 || targetUser._count.returns > 0) {
      await prisma.user.update({
        where: { id },
        data: { status: 'NONAKTIF' },
      });

      await prisma.auditLog.create({
        data: {
          action: 'HAPUS_AKUN_PENGGUNA',
          adminId: session.id,
          adminName: session.name,
          details: `Menonaktifkan dan mencabut seluruh hak akses akun pengguna ${targetUser.name} (${targetUser.email}).`,
        },
      });

      return NextResponse.json({
        success: true,
        message: `Hak akses akun ${targetUser.name} telah dicabut permanen dari sistem.`,
      });
    }

    await prisma.user.delete({ where: { id } });

    await prisma.auditLog.create({
      data: {
        action: 'HAPUS_AKUN_PENGGUNA',
        adminId: session.id,
        adminName: session.name,
        details: `Menghapus permanen akun pengguna ${targetUser.name} (${targetUser.email}).`,
      },
    });

    return NextResponse.json({
      success: true,
      message: `Akun ${targetUser.name} berhasil dihapus permanen.`,
    });
  } catch (err) {
    console.error('[api/users/[id] DELETE]', err);
    return NextResponse.json(
      { error: 'Gagal menghapus akun pengguna.' },
      { status: 500 }
    );
  }
}
