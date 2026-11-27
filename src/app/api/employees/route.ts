import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import bcrypt from 'bcryptjs';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json(
        { error: 'Sesi login tidak sah atau telah berakhir.' },
        { status: 401 }
      );
    }
    const isOperator = session.role === 'OPERATOR';

    const { searchParams } = new URL(request.url);
    const nik = searchParams.get('nik');
    const search = searchParams.get('search');
    const compact = searchParams.get('compact') === '1';

    if (nik) {
      const cleanLookup = nik.trim();
      const employee = isOperator
        ? await prisma.employee.findFirst({
            where: {
              OR: [{ employeeCode: cleanLookup.toUpperCase() }],
            },
            select: {
              id: true,
              employeeCode: true,
              name: true,
              role: true,
              department: true,
              shift: true,
              status: true,
            },
          })
        : await prisma.employee.findFirst({
            where: {
              OR: [{ nik: cleanLookup }, { employeeCode: cleanLookup.toUpperCase() }],
            },
            include: {
              user: { select: { id: true, email: true, role: true, status: true } },
              loans: {
                where: { status: { not: 'SELESAI' } },
                include: {
                  items: {
                    include: { tool: true, inventory: true, toolUnit: true },
                  },
                },
              },
            },
          });

      if (!employee) {
        return NextResponse.json(
          { error: `Karyawan dengan NIK / Barcode "${nik}" tidak ditemukan.` },
          { status: 404 }
        );
      }

      return NextResponse.json({ data: employee });
    }

    const where: Record<string, unknown> = {};
    if (search) {
      where.OR = isOperator
        ? [
            { employeeCode: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
            { department: { contains: search, mode: 'insensitive' } },
          ]
        : [
            { nik: { contains: search, mode: 'insensitive' } },
            { employeeCode: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
            { department: { contains: search, mode: 'insensitive' } },
          ];
    }

    const employees = isOperator || compact
      ? await prisma.employee.findMany({
          where,
          select: {
            id: true,
            ...(isOperator ? {} : { nik: true, phone: true, email: true }),
            employeeCode: true,
            name: true,
            role: true,
            department: true,
            shift: true,
            status: true,
          },
          orderBy: isOperator ? { name: 'asc' } : { nik: 'asc' },
        })
      : await prisma.employee.findMany({
          where,
          include: {
            user: { select: { id: true, email: true, role: true, status: true } },
          },
          orderBy: { nik: 'asc' },
        });

    return NextResponse.json({ data: employees });
  } catch (err) {
    console.error('[api/employees GET]', err);
    return NextResponse.json(
      { error: 'Gagal memuat data karyawan.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json(
        { error: 'Sesi login tidak sah atau telah berakhir.' },
        { status: 401 }
      );
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Hanya Admin atau Super Admin yang dapat mengelola data karyawan.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const {
      action,
      id,
      nik,
      employeeCode,
      name,
      role,
      department,
      shift,
      phone,
      email,
      operatorPassword,
    } = body;

    // 1. Aktivasi / Reset Akun Login Operator untuk Karyawan yang sudah ada
    if (action === 'sync_operator_account' && id) {
      const emp = await prisma.employee.findUnique({
        where: { id },
        include: { user: true },
      });
      if (!emp) {
        return NextResponse.json({ error: 'Karyawan tidak ditemukan.' }, { status: 404 });
      }

      const rawPassword =
        typeof operatorPassword === 'string' && operatorPassword.trim().length >= 6
          ? operatorPassword.trim()
          : 'operator123';
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(rawPassword, salt);

      if (emp.user) {
        const collision = await prisma.user.findFirst({
          where: {
            email: emp.nik,
            id: { not: emp.user.id },
          },
        });
        if (collision) {
          return NextResponse.json(
            { error: `ID Login "${emp.nik}" sudah dipakai oleh akun lain.` },
            { status: 409 }
          );
        }
        await prisma.user.update({
          where: { id: emp.user.id },
          data: {
            email: emp.nik,
            passwordHash,
            status: emp.status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
            mustChangePassword: true,
            name: emp.name,
            department: emp.department,
          },
        });
      } else {
        const collision = await prisma.user.findUnique({ where: { email: emp.nik } });
        if (collision) {
          return NextResponse.json(
            { error: `ID Login "${emp.nik}" sudah dipakai oleh akun lain.` },
            { status: 409 }
          );
        }
        await prisma.user.create({
          data: {
            email: emp.nik,
            name: emp.name,
            passwordHash,
            role: 'OPERATOR',
            department: emp.department,
            status: emp.status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF',
            mustChangePassword: true,
            employeeId: emp.id,
          },
        });
      }

      await prisma.auditLog.create({
        data: {
          action: 'AKTIVASI_AKUN_OPERATOR',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Aktivasi / reset akun login Operator untuk ${emp.nik} (${emp.name}).`,
        },
      });

      return NextResponse.json({
        success: true,
        message: `Akun login Operator aktif (ID: ${emp.nik}, Sandi: ${rawPassword})`,
      });
    }

    // 2. Handle Kartu Hilang / Rusak (Versi + 1)
    if (action === 'replace_card' && id) {
      const emp = await prisma.employee.findUnique({ where: { id } });
      if (!emp) {
        return NextResponse.json({ error: 'Karyawan tidak ditemukan.' }, { status: 404 });
      }

      const updated = await prisma.employee.update({
        where: { id },
        data: { cardVersion: (emp.cardVersion || 1) + 1 },
      });

      await prisma.auditLog.create({
        data: {
          action: 'PENGGANTIAN_KARTU',
          adminId: session.id,
          adminName: session.name || 'Admin',
          details: `Penerbitan kartu baru versi ${updated.cardVersion} untuk ${emp.nik} (${emp.name}) karena kartu lama hilang/rusak.`,
        },
      });

      return NextResponse.json({
        success: true,
        data: updated,
        message: `Kartu baru diterbitkan: Versi ${updated.cardVersion}`,
      });
    }

    if (!nik || !name || !department) {
      return NextResponse.json(
        { error: 'NIK KTP (16 digit), Nama, dan Departemen wajib diisi.' },
        { status: 400 }
      );
    }

    const cleanNik = String(nik).replace(/\D/g, '').trim();
    if (!/^\d{16}$/.test(cleanNik)) {
      return NextResponse.json(
        { error: 'NIK wajib berupa tepat 16 digit angka sesuai KTP.' },
        { status: 400 }
      );
    }

    const existing = await prisma.employee.findUnique({ where: { nik: cleanNik } });
    if (existing) {
      return NextResponse.json(
        { error: `NIK "${cleanNik}" sudah terdaftar. Gunakan NIK yang berbeda.` },
        { status: 409 }
      );
    }

    const cleanEmployeeCode =
      typeof employeeCode === 'string' && employeeCode.trim()
        ? employeeCode.trim().toUpperCase()
        : null;
    if (cleanEmployeeCode) {
      const codeCollision = await prisma.employee.findUnique({
        where: { employeeCode: cleanEmployeeCode },
      });
      if (codeCollision) {
        return NextResponse.json(
          { error: `Kode Karyawan "${cleanEmployeeCode}" sudah digunakan.` },
          { status: 409 }
        );
      }
    }

    const userCollision = await prisma.user.findUnique({ where: { email: cleanNik } });
    if (userCollision) {
      return NextResponse.json(
        { error: `NIK "${cleanNik}" sudah digunakan oleh akun login pengguna lain.` },
        { status: 409 }
      );
    }

    const rawPassword =
      typeof operatorPassword === 'string' && operatorPassword.trim().length >= 6
        ? operatorPassword.trim()
        : 'operator123';
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(rawPassword, salt);

    const newEmp = await prisma.$transaction(async (tx) => {
      const emp = await tx.employee.create({
        data: {
          nik: cleanNik,
          employeeCode: cleanEmployeeCode,
          name: String(name).trim(),
          role: role || 'Operator CNC',
          department: String(department).trim(),
          shift: shift || 'Shift 1 (Pagi)',
          phone: phone ? String(phone).trim() : null,
          email: email ? String(email).trim() : null,
          status: 'AKTIF',
          cardVersion: 1,
        },
      });

      await tx.user.create({
        data: {
          email: cleanNik,
          name: emp.name,
          passwordHash,
          role: 'OPERATOR',
          department: emp.department,
          status: 'AKTIF',
          mustChangePassword: true,
          employeeId: emp.id,
        },
      });

      return emp;
    });

    await prisma.auditLog.create({
      data: {
        action: 'TAMBAH_KARYAWAN',
        adminId: session.id,
        adminName: session.name || 'Admin',
        details: `Pendaftaran anggota baru & akun login Operator: ${newEmp.nik} - ${newEmp.name} (${newEmp.department})`,
      },
    });

    return NextResponse.json({
      success: true,
      data: newEmp,
      defaultLoginInfo: { id: cleanNik, password: rawPassword },
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal menambahkan karyawan: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json(
        { error: 'Sesi login tidak sah atau telah berakhir.' },
        { status: 401 }
      );
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { id, employeeCode, name, role, department, shift, phone, email, status } = body;

    if (!id) {
      return NextResponse.json({ error: 'ID karyawan wajib disertakan.' }, { status: 400 });
    }

    if (status === 'NONAKTIF') {
      const [activeLoans, activeHeldItems] = await Promise.all([
        prisma.loanTransaction.count({
          where: {
            employeeId: id,
            status: { not: 'SELESAI' },
          },
        }),
        prisma.loanItem.count({
          where: {
            currentHolderId: id,
            status: 'DIPINJAM',
          },
        }),
      ]);

      if (activeLoans > 0 || activeHeldItems > 0) {
        return NextResponse.json(
          {
            error: `Tidak dapat menonaktifkan karyawan! Karyawan masih memiliki ${Math.max(activeLoans, activeHeldItems)} pinjaman atau penguasaan unit aktif (termasuk hasil oper shift) yang belum dikembalikan.`,
          },
          { status: 400 }
        );
      }
    }

    const nextEmployeeCode =
      employeeCode !== undefined
        ? typeof employeeCode === 'string' && employeeCode.trim()
          ? employeeCode.trim().toUpperCase()
          : null
        : undefined;

    if (nextEmployeeCode) {
      const codeCollision = await prisma.employee.findFirst({
        where: {
          employeeCode: nextEmployeeCode,
          id: { not: id },
        },
      });
      if (codeCollision) {
        return NextResponse.json(
          { error: `Kode Karyawan "${nextEmployeeCode}" sudah digunakan oleh karyawan lain.` },
          { status: 409 }
        );
      }
    }

    const updated = await prisma.employee.update({
      where: { id },
      data: {
        ...(nextEmployeeCode !== undefined ? { employeeCode: nextEmployeeCode } : {}),
        ...(name ? { name: String(name).trim() } : {}),
        ...(role ? { role: String(role).trim() } : {}),
        ...(department ? { department: String(department).trim() } : {}),
        ...(shift ? { shift: String(shift).trim() } : {}),
        ...(phone !== undefined ? { phone: phone?.trim() || null } : {}),
        ...(email !== undefined ? { email: email?.trim() || null } : {}),
        ...(status ? { status } : {}),
      },
      include: { user: true },
    });

    // Sinkronkan status & nama pada akun login Operator terkait jika ada
    if (updated.user) {
      await prisma.user
        .update({
          where: { id: updated.user.id },
          data: {
            name: updated.name,
            department: updated.department,
            ...(status ? { status: status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF' } : {}),
          },
        })
        .catch(() => {});
    }

    await prisma.auditLog.create({
      data: {
        action: 'UPDATE_KARYAWAN',
        adminId: session.id,
        adminName: session.name || 'Admin',
        details: `Pembaruan data karyawan: ${updated.nik} - ${updated.name} (Status: ${updated.status})`,
      },
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memperbarui data karyawan: ' + String(err) },
      { status: 500 }
    );
  }
}
