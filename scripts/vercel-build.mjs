import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';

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
    let toolCount = 0;
    try {
      await prisma.$connect();
      userCount = await prisma.user.count();
      toolCount = await prisma.tool.count();
    } finally {
      await prisma.$disconnect();
    }

    if (userCount === 0 && toolCount === 0) {
      console.log('[VERCEL BUILD 2B] Database masih kosong. Menjalankan seed awal + backfill v2...');
      const seedEnv = {
        ...childEnv,
        DATABASE_URL: pushUrl,
        DIRECT_URL: pushUrl,
      };
      runCommand('npx', ['tsx', 'prisma/seed.ts'], seedEnv);
      runCommand('npx', ['tsx', 'prisma/backfill-v2.ts'], seedEnv);
    } else {
      console.log(
        `[VERCEL BUILD 2B] Database sudah terisi (${userCount} user, ${toolCount} tool). Melewati seed.`
      );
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
