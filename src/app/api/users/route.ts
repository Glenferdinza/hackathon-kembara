import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import bcrypt from 'bcryptjs';
import { ACCOUNT_ROLE_LABEL, getAccountLimits, isQuotaFull } from '@/lib/system-limits';

export async function GET(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN']);
    if (auth.response) return auth.response;

    const { searchParams } = new URL(request.url);
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const roleFilter = searchParams.get('role') || '';
    const statusFilter = searchParams.get('status') || '';

    const users = await prisma.user.findMany({
      where: { role: { in: ['SUPER_ADMIN', 'ADMIN', 'TOOLMAN'] } },
      orderBy: { createdAt: 'asc' },
      include: {
        _count: {
          select: {
            loans: true,
            returns: true,
          },
        },
      },
    });

    const filtered = users
      .filter((u) => {
        const normalizedUserRole = u.role === 'TOOLMAN' ? 'ADMIN' : u.role;
        if (roleFilter && normalizedUserRole !== roleFilter && u.role !== roleFilter) return false;
        if (statusFilter && u.status !== statusFilter) return false;
        if (search) {
          const matchName = u.name.toLowerCase().includes(search);
          const matchEmail = u.email.toLowerCase().includes(search);
          const matchDept = (u.department || '').toLowerCase().includes(search);
          return matchName || matchEmail || matchDept;
        }
        return true;
      })
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        department: u.department || 'Tool Room & Warehouse',
        status: u.status || 'AKTIF',
        createdAt: u.createdAt,
        loansHandled: u._count.loans,
        returnsHandled: u._count.returns,
      }));

    const limits = getAccountLimits();
    const activeCounts = await prisma.user.groupBy({
      by: ['role'],
      where: { status: 'AKTIF' },
      _count: { _all: true },
    });
    const countOf = (r: string) =>
      r === 'ADMIN'
        ? (activeCounts.find((c) => c.role === 'ADMIN')?._count._all ?? 0) +
          (activeCounts.find((c) => c.role === 'TOOLMAN')?._count._all ?? 0)
        : activeCounts.find((c) => c.role === r)?._count._all ?? 0;
    const quota = (['SUPER_ADMIN', 'ADMIN', 'OPERATOR'] as const).map((r) => ({
      role: r,
      label: ACCOUNT_ROLE_LABEL[r],
      active: countOf(r),
      limit: limits[r],
    }));

    return NextResponse.json({ data: filtered, quota });
  } catch (err) {
    console.error('[api/users GET]', err);
    return NextResponse.json(
      { error: 'Gagal memuat daftar akun pengguna.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const body = await request.json();
    const { name, email, password, role, department, status } = body;

    if (
      typeof name !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !name.trim() ||
      !email.trim() ||
      !password
    ) {
      return NextResponse.json(
        { error: 'Nama lengkap, ID Login (angka), dan kata sandi wajib diisi.' },
        { status: 400 }
      );
    }

    const cleanEmail = email.trim();
    if (!/^\d+$/.test(cleanEmail)) {
      return NextResponse.json(
        { error: 'ID Login wajib berupa angka saja (contoh 10004).' },
        { status: 400 }
      );
    }

    if (password.trim().length < 6) {
      return NextResponse.json(
        { error: 'Kata sandi minimal harus terdiri dari 6 karakter non-spasi.' },
        { status: 400 }
      );
    }

    const existing = await prisma.user.findUnique({ where: { email: cleanEmail } });
    if (existing) {
      return NextResponse.json(
        { error: `ID Login ${cleanEmail} sudah terdaftar pada akun lain.` },
        { status: 400 }
      );
    }

    const requestedRole = role === 'TOOLMAN' ? 'ADMIN' : role;
    const validRoles = ['SUPER_ADMIN', 'ADMIN'];
    const targetRole = validRoles.includes(requestedRole) ? requestedRole : 'ADMIN';
    const targetStatus = status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF';

    if (targetStatus === 'AKTIF') {
      const limit = getAccountLimits()[targetRole as 'SUPER_ADMIN' | 'ADMIN'];
      const activeCount = await prisma.user.count({ where: { role: targetRole, status: 'AKTIF' } });
      if (isQuotaFull(limit, activeCount)) {
        return NextResponse.json(
          {
            error: `Kuota akun ${ACCOUNT_ROLE_LABEL[targetRole as 'SUPER_ADMIN' | 'ADMIN']} aktif sudah penuh (${activeCount}/${limit}). Nonaktifkan akun lain atau buat akun berstatus NONAKTIF.`,
          },
          { status: 400 }
        );
      }
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const created = await prisma.user.create({
      data: {
        name: name.trim(),
        email: cleanEmail,
        passwordHash,
        role: targetRole,
        department: typeof department === 'string' && department.trim() ? department.trim() : 'Tool Room & Warehouse',
        status: targetStatus,
      },
    });

    await prisma.auditLog.create({
      data: {
        action: 'TAMBAH_AKUN_PENGGUNA',
        adminId: session.id,
        adminName: session.name,
        details: `Menambahkan akun pengguna baru ${created.name} (${created.email}) dengan hak akses ${created.role}.`,
      },
    });

    return NextResponse.json({
      success: true,
      data: {
        id: created.id,
        name: created.name,
        email: created.email,
        role: created.role,
        department: created.department,
        status: created.status,
      },
    });
  } catch (err) {
    console.error('[api/users POST]', err);
    return NextResponse.json(
      { error: 'Gagal menambahkan akun pengguna baru.' },
      { status: 500 }
    );
  }
}
