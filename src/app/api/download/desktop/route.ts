import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { signSessionToken, verifySessionToken } from '@/lib/session-token';
import { checkRateLimit, clearRateLimit, recordFailedRateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const TOKEN_TTL_SECONDS = 5 * 60;
const GATE_TOKEN_TTL_SECONDS = 10 * 60;
const DEFAULT_GITHUB_LATEST_API =
  'https://api.github.com/repos/Glenferdinza/hackathon-kembara/releases/latest';

interface DownloadTokenPayload {
  uid: string;
  email: string;
  deviceName: string;
}

interface AdminGateTokenPayload {
  uid: string;
  email: string;
  role: string;
}

async function createDownloadToken(payload: DownloadTokenPayload): Promise<string> {
  return signSessionToken(payload, TOKEN_TTL_SECONDS, 'desktop-download');
}

async function verifyDownloadToken(token: string): Promise<DownloadTokenPayload | null> {
  return verifySessionToken<DownloadTokenPayload>(token, 'desktop-download');
}

async function createAdminGateToken(payload: AdminGateTokenPayload): Promise<string> {
  return signSessionToken(payload, GATE_TOKEN_TTL_SECONDS, 'desktop-gate');
}

async function verifyAdminGateToken(token: string): Promise<AdminGateTokenPayload | null> {
  const parsed = await verifySessionToken<AdminGateTokenPayload>(token, 'desktop-gate');
  if (!parsed) return null;
  if (parsed.role !== 'ADMIN' && parsed.role !== 'SUPER_ADMIN') return null;
  return parsed;
}

function findLocalInstaller(): { filePath: string; fileName: string; sizeBytes: number } | null {
  try {
    const explicitPath = process.env.DESKTOP_EXE_PATH?.trim();
    if (explicitPath && fs.existsSync(/*turbopackIgnore: true*/ explicitPath)) {
      const stat = fs.statSync(/*turbopackIgnore: true*/ explicitPath);
      if (stat.isFile()) {
        return {
          filePath: explicitPath,
          fileName: path.basename(explicitPath),
          sizeBytes: stat.size,
        };
      }
    }

    const cwd = process.cwd();
    const candidateDirs = [
      path.resolve(/*turbopackIgnore: true*/ cwd, 'public', 'downloads'),
      path.resolve(/*turbopackIgnore: true*/ cwd, 'desktop', 'dist'),
      path.resolve(/*turbopackIgnore: true*/ cwd, '..', '..', 'public', 'downloads'),
      path.resolve(/*turbopackIgnore: true*/ cwd, '..', '..', 'desktop', 'dist'),
    ];

    for (const dir of candidateDirs) {
      if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) continue;
      const entries = fs.readdirSync(/*turbopackIgnore: true*/ dir);
      const exeFiles = entries
        .filter((name) => name.toLowerCase().endsWith('.exe') && !name.includes('__uninstaller'))
        .map((name) => {
          const full = path.join(/*turbopackIgnore: true*/ dir, name);
          const stat = fs.statSync(/*turbopackIgnore: true*/ full);
          return { filePath: full, fileName: name, sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
        })
        .filter((item) => item.sizeBytes > 1024 * 1024)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (exeFiles.length > 0) {
        const best = exeFiles[0];
        return { filePath: best.filePath, fileName: best.fileName, sizeBytes: best.sizeBytes };
      }
    }
  } catch {
    // Di runtime edge/serverless yang membatasi fs, lanjutkan ke lookup GitHub Releases
  }
  return null;
}

async function resolveRemoteInstallerUrl(): Promise<{
  url: string;
  apiAssetUrl?: string;
  fileName: string;
} | null> {
  const directEnvUrl = process.env.DESKTOP_EXE_DIRECT_URL?.trim();
  if (directEnvUrl) {
    const cleanName = directEnvUrl.split('/').pop()?.split('?')[0] || 'PT-YPTI-ToolRoom-Setup.exe';
    return { url: directEnvUrl, fileName: cleanName };
  }

  try {
    const apiUrl = process.env.GITHUB_RELEASE_API_URL?.trim() || DEFAULT_GITHUB_LATEST_API;
    const githubToken = process.env.GITHUB_RELEASE_TOKEN?.trim();
    const requestHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'pt-ypti-erp-desktop-gate',
    };
    if (githubToken) {
      requestHeaders.Authorization = `Bearer ${githubToken}`;
    }

    const res = await fetch(apiUrl, {
      headers: requestHeaders,
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    });

    if (!res.ok) return null;
    const release = (await res.json()) as {
      assets?: Array<{ name?: string; url?: string; browser_download_url?: string }>;
    };

    const exeAsset = release.assets?.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.exe') &&
        typeof a.browser_download_url === 'string'
    );

    if (exeAsset?.browser_download_url && exeAsset.name) {
      return {
        url: exeAsset.browser_download_url,
        apiAssetUrl: typeof exeAsset.url === 'string' ? exeAsset.url : undefined,
        fileName: exeAsset.name,
      };
    }
  } catch {
    // Abaikan timeout atau jaringan offline
  }

  return null;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const mode = body?.mode === 'VERIFY_ADMIN' ? 'VERIFY_ADMIN' : 'DESKTOP_EXE';
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const gateToken = typeof body?.gateToken === 'string' ? body.gateToken.trim() : '';
    const deviceName = typeof body?.deviceName === 'string' ? body.deviceName.trim() : '';
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';

    if (mode === 'VERIFY_ADMIN') {
      if (!email || !password) {
        return NextResponse.json(
          { error: 'Username Admin dan kata sandi wajib diisi.' },
          { status: 400 }
        );
      }

      const limitCheck = checkRateLimit('auth-login', request, email, {
        maxAttempts: 6,
        accountMaxAttempts: 10,
      });
      if (limitCheck.blocked) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(
              limitCheck.retryAfterSec / 60
            )} menit.`,
          },
          {
            status: 429,
            headers: { 'Retry-After': String(limitCheck.retryAfterSec) },
          }
        );
      }

      const candidate = await prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
      });

      if (
        !candidate ||
        candidate.status === 'NONAKTIF' ||
        (candidate.role !== 'SUPER_ADMIN' && candidate.role !== 'ADMIN')
      ) {
        recordFailedRateLimit('auth-login', request, email);
        return NextResponse.json(
          { error: 'ID Pengguna atau kata sandi Admin tidak sesuai.' },
          { status: 401 }
        );
      }

      const valid = await bcrypt.compare(password, candidate.passwordHash);
      if (!valid) {
        recordFailedRateLimit('auth-login', request, email);
        return NextResponse.json(
          { error: 'ID Pengguna atau kata sandi Admin tidak sesuai.' },
          { status: 401 }
        );
      }

      clearRateLimit('auth-login', request, email);
      const gateExpMs = Date.now() + GATE_TOKEN_TTL_SECONDS * 1000;
      const issuedGateToken = await createAdminGateToken({
        uid: candidate.id,
        email: candidate.email,
        role: candidate.role,
      });

      return NextResponse.json({
        success: true,
        verified: true,
        role: candidate.role,
        verifiedBy: `${candidate.name} (${candidate.email})`,
        gateToken: issuedGateToken,
        expiresAt: new Date(gateExpMs).toISOString(),
      });
    }

    if (deviceName.length < 3) {
      return NextResponse.json(
        { error: 'Nama perangkat atau lokasi PC wajib diisi minimal 3 karakter.' },
        { status: 400 }
      );
    }

    let authorizedUser: { id: string; email: string; name: string; role: string; status: string } | null = null;

    if (gateToken) {
      const parsedGate = await verifyAdminGateToken(gateToken);
      if (parsedGate) {
        const dbUser = await prisma.user.findUnique({ where: { id: parsedGate.uid } });
        if (dbUser && dbUser.status !== 'NONAKTIF' && (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN')) {
          authorizedUser = dbUser;
        }
      }
    }

    if (!authorizedUser) {
      const session = await getSession();
      if (
        session &&
        !session.mustChangePassword &&
        (session.role === 'ADMIN' || session.role === 'SUPER_ADMIN')
      ) {
        const dbUser = await prisma.user.findUnique({ where: { id: session.id } });
        if (dbUser && dbUser.status !== 'NONAKTIF' && (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN')) {
          authorizedUser = dbUser;
        }
      }
    }

    if (!authorizedUser) {
      if (!email || !password) {
        return NextResponse.json(
          {
            error:
              'Sesi verifikasi Admin telah habis atau belum terautentikasi. Silakan verifikasi ulang akun Admin.',
          },
          { status: 401 }
        );
      }

      const limitCheck = checkRateLimit('auth-login', request, email, {
        maxAttempts: 6,
        accountMaxAttempts: 10,
      });
      if (limitCheck.blocked) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(
              limitCheck.retryAfterSec / 60
            )} menit.`,
          },
          {
            status: 429,
            headers: { 'Retry-After': String(limitCheck.retryAfterSec) },
          }
        );
      }

      const candidate = await prisma.user.findFirst({
        where: {
          email: {
            equals: email,
            mode: 'insensitive',
          },
        },
      });

      if (
        !candidate ||
        candidate.status === 'NONAKTIF' ||
        (candidate.role !== 'SUPER_ADMIN' && candidate.role !== 'ADMIN')
      ) {
        recordFailedRateLimit('auth-login', request, email);
        return NextResponse.json(
          { error: 'ID Pengguna atau kata sandi Admin tidak sesuai.' },
          { status: 401 }
        );
      }

      const isValidPassword = await bcrypt.compare(password, candidate.passwordHash);
      if (!isValidPassword) {
        recordFailedRateLimit('auth-login', request, email);
        return NextResponse.json(
          { error: 'ID Pengguna atau kata sandi Admin tidak sesuai.' },
          { status: 401 }
        );
      }

      clearRateLimit('auth-login', request, email);
      authorizedUser = candidate;
    }

    const user = authorizedUser;

    await prisma.auditLog.create({
      data: {
        action: 'UNDUH_INSTALLER_DESKTOP',
        adminId: user.id,
        adminName: user.name,
        details: `Verifikasi unduhan installer Windows (.exe) untuk perangkat "${deviceName}"${
          notes ? ` | Keperluan: ${notes}` : ''
        } (${user.role}, ID: ${user.email}).`,
      },
    });

    const expMs = Date.now() + TOKEN_TTL_SECONDS * 1000;
    const token = await createDownloadToken({
      uid: user.id,
      email: user.email,
      deviceName,
    });

    const localInstaller = findLocalInstaller();
    const remoteInstaller = localInstaller ? null : await resolveRemoteInstallerUrl();

    return NextResponse.json({
      success: true,
      downloadUrl: `/api/download/desktop?token=${encodeURIComponent(token)}`,
      expiresAt: new Date(expMs).toISOString(),
      expiresInSeconds: TOKEN_TTL_SECONDS,
      deviceName,
      verifiedBy: `${user.name} (${user.email})`,
      installerReady: Boolean(localInstaller || remoteInstaller),
      sourceMode: localInstaller ? 'local' : remoteInstaller ? 'github' : 'unavailable',
      fileName:
        localInstaller?.fileName ||
        remoteInstaller?.fileName ||
        'PT-YPTI-ToolRoom-Setup-1.0.0.exe',
      fileSizeBytes: localInstaller?.sizeBytes || null,
    });
  } catch (err) {
    console.error('[api/download/desktop POST]', err);
    return NextResponse.json(
      { error: 'Gagal memverifikasi akses unduhan installer.' },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get('token') || '';
  const verified = await verifyDownloadToken(token);

  if (!verified) {
    return NextResponse.json(
      {
        error:
          'Token unduhan tidak valid atau sudah kedaluwarsa (batas 5 menit). Silakan verifikasi ulang form akses.',
      },
      { status: 401 }
    );
  }

  const localInstaller = findLocalInstaller();
  if (localInstaller) {
    const nodeStream = fs.createReadStream(/*turbopackIgnore: true*/ localInstaller.filePath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new NextResponse(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.microsoft.portable-executable',
        'Content-Disposition': `attachment; filename="${localInstaller.fileName}"`,
        'Content-Length': String(localInstaller.sizeBytes),
        'Cache-Control': 'no-store',
      },
    });
  }

  const remoteInstaller = await resolveRemoteInstallerUrl();
  if (remoteInstaller) {
    const githubToken = process.env.GITHUB_RELEASE_TOKEN?.trim();
    if (githubToken && remoteInstaller.apiAssetUrl) {
      try {
        const assetRes = await fetch(remoteInstaller.apiAssetUrl, {
          headers: {
            Accept: 'application/octet-stream',
            Authorization: `Bearer ${githubToken}`,
            'User-Agent': 'pt-ypti-erp-desktop-gate',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(10000),
          cache: 'no-store',
        });
        const signedLocation = assetRes.headers.get('location');
        if (signedLocation && assetRes.status >= 300 && assetRes.status < 400) {
          return NextResponse.redirect(signedLocation, { status: 302 });
        }
        if (assetRes.ok && assetRes.body) {
          return new NextResponse(assetRes.body, {
            status: 200,
            headers: {
              'Content-Type': 'application/vnd.microsoft.portable-executable',
              'Content-Disposition': `attachment; filename="${remoteInstaller.fileName}"`,
              'Cache-Control': 'no-store',
            },
          });
        }
      } catch {
        // Fallback ke browser_download_url
      }
    }
    return NextResponse.redirect(remoteInstaller.url, { status: 302 });
  }

  return NextResponse.json(
    {
      error:
        'Berkas installer Windows (.exe) belum tersedia di server lokal maupun GitHub Releases. Jalankan npm run build:win pada folder desktop atau terbitkan tag rilis v* terlebih dahulu.',
    },
    { status: 404 }
  );
}
