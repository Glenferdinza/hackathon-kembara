import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const DEFAULT_CATEGORIES = [
  { code: 'CAT-TOOL-ARB', name: 'Arbor & Toolholder Assembly', itemType: 'TOOL', description: 'BT40, BT50, HSK, ER Collet Arbors, Milling Chucks, Side Lock Arbors' },
  { code: 'CAT-TOOL-HLD', name: 'Cutting Insert Holders & Bars', itemType: 'TOOL', description: 'Endmill holders, Ballnose insert holders, Boring bars, Turning holders' },
  { code: 'CAT-TOOL-COL', name: 'Precision Collet System', itemType: 'TOOL', description: 'ER16, ER20, ER25, ER32, TG100 collet chucks' },
  { code: 'CAT-TOOL-FAS', name: 'Machine Fastener Keys & Wrenches', itemType: 'TOOL', description: 'Kunci L Long Ball Tekiro per mesin CNC & workshop' },
  { code: 'CAT-TOOL-CLP', name: 'Clamping Fixtures, Vise & Jigs', itemType: 'TOOL', description: 'Clamping kit, step blocks, toe clamps, vise presisi' },
  { code: 'CAT-TOOL-PLS', name: 'Pull Studs & Retention Knobs', itemType: 'TOOL', description: 'Pull stud retention knobs untuk spindle mesin milling' },
  { code: 'CAT-TOOL-TIP', name: 'Carbide Inserts & Cutting Tips', itemType: 'TOOL', description: 'Mata insert carbide, turning tips, milling tips' },
  { code: 'CAT-INV-MEAS', name: 'Precision Measuring & QC', itemType: 'INVENTORY', description: 'Dial indicators, calipers, micrometers, height gauges' },
  { code: 'CAT-INV-POW', name: 'Power & Pneumatic Tools', itemType: 'INVENTORY', description: 'Pneumatic grinders, industrial drills, power tools' },
  { code: 'CAT-INV-HAND', name: 'Industrial Hand Tools', itemType: 'INVENTORY', description: 'Palu, tang, obeng, kunci pas workshop' },
  { code: 'CAT-INV-FAC', name: 'Workshop Storage & Facilities', itemType: 'INVENTORY', description: 'Lemari perkakas, rak kabinet workshop' },
];

const DEFAULT_EMPLOYEES = [
  {
    nik: '2600101',
    employeeCode: 'EMP-0101',
    name: 'Budi Santoso',
    role: 'Operator CNC Milling',
    department: 'Machining CNC',
    shift: 'Shift 1 (Pagi)',
    phone: '6281234567890',
    email: 'budi.santoso@ypti.co.id',
  },
  {
    nik: '2600102',
    employeeCode: 'EMP-0102',
    name: 'Dian Pratama',
    role: 'Teknisi Mould Making',
    department: 'Mould Making',
    shift: 'Shift 1 (Pagi)',
    phone: '6281398765432',
    email: 'dian.pratama@ypti.co.id',
  },
  {
    nik: '2600103',
    employeeCode: 'EMP-0103',
    name: 'Eko Wahyudi',
    role: 'Quality Control Inspector',
    department: 'Quality Control',
    shift: 'Shift 2 (Siang)',
    phone: '6281512349876',
    email: 'eko.wahyudi@ypti.co.id',
  },
  {
    nik: '2600104',
    employeeCode: 'EMP-0104',
    name: 'Rizky Ramadhan',
    role: 'Maintenance Engineer',
    department: 'Maintenance & Facility',
    shift: 'Non-Shift (Jam Kantor)',
    phone: '6282145678901',
    email: 'rizky.r@ypti.co.id',
  },
  {
    nik: '2600105',
    employeeCode: 'EMP-0105',
    name: 'Siti Nurhaliza',
    role: 'CAD/CAM Programmer',
    department: 'Tooling Design & CAD/CAM',
    shift: 'Non-Shift (Jam Kantor)',
    phone: '6287789012345',
    email: 'siti.n@ypti.co.id',
  },
];

async function ensureDefaultAdminUsers(prisma) {
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash('admin123', salt);
  await prisma.user.createMany({
    data: [
      {
        email: '10001',
        name: 'Agung Setiawan',
        passwordHash,
        role: 'SUPER_ADMIN',
        department: 'Pimpinan & Tool Room Head',
        status: 'AKTIF',
      },
      {
        email: '10002',
        name: 'Rizky Pratama',
        passwordHash,
        role: 'ADMIN',
        department: 'Admin Tool Room & Gudang',
        status: 'AKTIF',
      },
    ],
    skipDuplicates: true,
  });
}

// Maintenance sekali jalan: aktif HANYA bila env RESET_OPERATOR_PASSWORDS=1 diset di Vercel.
// Hapus env tersebut setelah build selesai agar build berikutnya tidak mereset ulang.
async function resetOperatorPasswords(prisma) {
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash('operator123', salt);
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { role: 'OPERATOR' },
      data: { passwordHash, mustChangePassword: true },
    });
    await tx.auditLog.create({
      data: {
        action: 'RESET_SANDI_OPERATOR_MASSAL',
        adminName: 'Sistem (build maintenance)',
        details: `Reset ${updated.count} akun Operator ke sandi bawaan dengan wajib ganti sandi.`,
      },
    });
    return updated;
  });
  console.log(
    `[VERCEL BUILD 2C] RESET_OPERATOR_PASSWORDS=1 — ${result.count} akun Operator direset ke sandi bawaan (wajib ganti sandi).`
  );
}

function runCommand(command, args, env) {
  const isWin = process.platform === 'win32';
  const res = spawnSync(command, args, {
    stdio: 'inherit',
    shell: isWin,
    env,
  });
  if (res.status !== 0) {
    throw new Error(`Perintah gagal: ${command} ${args.join(' ')} (exit ${res.status})`);
  }
}

function isStandardPostgresUrl(val) {
  return typeof val === 'string' && /^postgres(ql)?:\/\//i.test(val.trim());
}

function resolveDatabaseEnv() {
  const rawDb =
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_PRISMA_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.PRISMA_DATABASE_URL?.trim() ||
    '';

  const rawDirect =
    process.env.DIRECT_URL?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    '';

  const pushUrl = isStandardPostgresUrl(rawDirect)
    ? rawDirect
    : isStandardPostgresUrl(rawDb)
    ? rawDb
    : '';

  const runtimeUrl = isStandardPostgresUrl(rawDb) ? rawDb : pushUrl;

  return {
    pushUrl,
    runtimeUrl,
    childEnv: {
      ...process.env,
      ...(runtimeUrl ? { DATABASE_URL: runtimeUrl } : {}),
      ...(pushUrl ? { DIRECT_URL: pushUrl } : {}),
    },
  };
}

async function main() {
  const { pushUrl, runtimeUrl, childEnv } = resolveDatabaseEnv();

  console.log('[VERCEL BUILD 1/3] Menjalankan prisma generate...');
  runCommand('npx', ['prisma', 'generate'], childEnv);

  if (pushUrl) {
    console.log('[VERCEL BUILD 2/3] Sinkronisasi skema Prisma ke database cloud (prisma db push)...');
    runCommand('npx', ['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
      ...childEnv,
      DATABASE_URL: pushUrl,
      DIRECT_URL: pushUrl,
    });

    const prisma = new PrismaClient({
      datasources: { db: { url: runtimeUrl || pushUrl } },
    });
    let userCount = 0;
    let categoryCount = 0;
    let toolCount = 0;
    let employeeCount = 0;
    let toolUnitCount = 0;
    try {
      await prisma.$connect();
      [userCount, categoryCount, toolCount, employeeCount, toolUnitCount] = await Promise.all([
        prisma.user.count(),
        prisma.category.count(),
        prisma.tool.count(),
        prisma.employee.count(),
        prisma.toolUnit.count(),
      ]);

      const isCompletelyEmpty =
        userCount === 0 && categoryCount === 0 && toolCount === 0 && employeeCount === 0;

      if (isCompletelyEmpty) {
        console.log('[VERCEL BUILD 2B] Database masih kosong total. Menjalankan seed awal + backfill v2...');
        const seedEnv = {
          ...childEnv,
          DATABASE_URL: pushUrl,
          DIRECT_URL: pushUrl,
        };
        runCommand('npx', ['tsx', 'prisma/seed.ts'], seedEnv);
        runCommand('npx', ['tsx', 'prisma/backfill-v2.ts'], seedEnv);
      } else {
        console.log(
          `[VERCEL BUILD 2B] Status tabel (user=${userCount}, category=${categoryCount}, tool=${toolCount}, employee=${employeeCount}, toolUnit=${toolUnitCount}).`
        );
        if (userCount === 0) {
          console.log('[VERCEL BUILD 2B] Tabel User kosong — memastikan akun Admin bawaan (10001/10002) tersedia tanpa menghapus data lain...');
          await ensureDefaultAdminUsers(prisma);
        }
        if (categoryCount === 0) {
          console.log('[VERCEL BUILD 2B] Tabel Category kosong — mengisi kategori standar PT YPTI secara non-destruktif...');
          await prisma.category.createMany({
            data: DEFAULT_CATEGORIES,
            skipDuplicates: true,
          });
        }
        if (employeeCount === 0) {
          console.log('[VERCEL BUILD 2B] Tabel Employee kosong — menambahkan 5 karyawan contoh PT YPTI secara non-destruktif...');
          await prisma.employee.createMany({
            data: DEFAULT_EMPLOYEES,
            skipDuplicates: true,
          });
        }

        const existingEmployees = await prisma.employee.findMany({
          select: {
            nik: true,
            user: { select: { id: true, email: true, role: true } },
          },
        });
        const hasLegacyOrMissingOperator = existingEmployees.some(
          (emp) =>
            !/^\d{7}$/.test(emp.nik) ||
            !emp.user ||
            (emp.user.role === 'OPERATOR' && emp.user.email !== emp.nik)
        );

        if ((toolCount > 0 && toolUnitCount === 0) || hasLegacyOrMissingOperator) {
          console.log('[VERCEL BUILD 2B] Menjalankan backfill v2 non-destruktif (NIK 7-digit, akun Operator, & ToolUnit)...');
          runCommand('npx', ['tsx', 'prisma/backfill-v2.ts'], {
            ...childEnv,
            DATABASE_URL: pushUrl,
            DIRECT_URL: pushUrl,
          });
        }
      }

      if (process.env.RESET_OPERATOR_PASSWORDS === '1') {
        await resetOperatorPasswords(prisma);
      }
    } finally {
      await prisma.$disconnect();
    }
  } else {
    console.warn(
      '[VERCEL BUILD WARN] Variabel DATABASE_URL / POSTGRES_URL belum ditemukan saat build; melewati prisma db push.'
    );
  }

  console.log('[VERCEL BUILD 3/3] Menjalankan next build...');
  runCommand('npx', ['next', 'build'], childEnv);
}

main().catch((err) => {
  console.error('[VERCEL BUILD ERROR]', err);
  process.exit(1);
});
