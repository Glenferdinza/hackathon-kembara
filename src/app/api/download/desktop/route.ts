import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ensureDefaultUsers, getSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

const TOKEN_TTL_MS = 5 * 60 * 1000;
const GATE_TOKEN_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const DEFAULT_GITHUB_LATEST_API =
  'https://api.github.com/repos/Glenferdinza/hackathon-kembara/releases/latest';
const DEV_FALLBACK_DOWNLOAD_SECRET = 'ypti-erp-desktop-download-fallback-secret';

const failedAttemptStore = new Map<string, { count: number; resetAt: number }>();

function extractClientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp || 'unknown';
}

function buildRateLimitKey(request: Request, email: string): string {
  return `${extractClientIp(request)}::${email.trim().toLowerCase() || 'anonymous'}`;
}

function checkRateLimit(key: string): { blocked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = failedAttemptStore.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };
  if (now >= entry.resetAt) {
    failedAttemptStore.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordFailedAttempt(key: string): void {
  const now = Date.now();
  if (failedAttemptStore.size > 1000) {
    for (const [k, v] of failedAttemptStore.entries()) {
      if (now >= v.resetAt) failedAttemptStore.delete(k);
    }
  }
  const existing = failedAttemptStore.get(key);
  if (!existing || now >= existing.resetAt) {
    failedAttemptStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    existing.count += 1;
  }
}

function clearFailedAttempts(key: string): void {
  failedAttemptStore.delete(key);
}

interface DownloadTokenPayload {
  uid: string;
  email: string;
  deviceName: string;
  exp: number;
}

interface AdminGateTokenPayload {
  uid: string;
  email: string;
  role: string;
  exp: number;
}

function getSigningSecret(): string | null {
  const envSecret =
    process.env.SESSION_SECRET?.trim() ||
    process.env.NEXTAUTH_SECRET?.trim() ||
    '';
  if (envSecret) return envSecret;
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return DEV_FALLBACK_DOWNLOAD_SECRET;
}

function signToken<T extends object>(payload: T): string {
  const secret = getSigningSecret();
  if (!secret) {
    throw new Error(
      'Konfigurasi SESSION_SECRET atau NEXTAUTH_SECRET wajib disetel pada mode production.'
    );
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

function verifySignedToken<T extends { exp?: number }>(token: string): T | null {
  const secret = getSigningSecret();
  if (!secret) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const bufProvided = Buffer.from(providedSig, 'utf8');
  const bufExpected = Buffer.from(expectedSig, 'utf8');
  if (bufProvided.length !== bufExpected.length) return null;
  if (!crypto.timingSafeEqual(bufProvided, bufExpected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function createDownloadToken(payload: DownloadTokenPayload): string {
  return signToken(payload);
}

function verifyDownloadToken(token: string): DownloadTokenPayload | null {
  return verifySignedToken<DownloadTokenPayload>(token);
}

function createAdminGateToken(payload: AdminGateTokenPayload): string {
  return signToken(payload);
}

function verifyAdminGateToken(token: string): AdminGateTokenPayload | null {
  const parsed = verifySignedToken<AdminGateTokenPayload>(token);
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
    await ensureDefaultUsers();
    const body = await request.json();
    const mode = body?.mode === 'VERIFY_ADMIN' ? 'VERIFY_ADMIN' : 'DESKTOP_EXE';
    const email = String(body?.email || '').trim();
    const password = String(body?.password || '');
    const gateToken = String(body?.gateToken || '').trim();
    const deviceName = String(body?.deviceName || '').trim();
    const notes = String(body?.notes || '').trim();

    if (mode === 'VERIFY_ADMIN') {
      if (!email || !password) {
        return NextResponse.json(
          { error: 'Username Admin dan kata sandi wajib diisi.' },
          { status: 400 }
        );
      }

      const rateKey = buildRateLimitKey(request, email);
      const limitCheck = checkRateLimit(rateKey);
      if (limitCheck.blocked) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(
              limitCheck.retryAfterSec / 60
            )} menit.`,
          },
          { status: 429 }
        );
      }

      const candidate = await prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
      });

      if (!candidate || candidate.status === 'NONAKTIF') {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          { error: 'Akun Admin tidak ditemukan atau berstatus nonaktif.' },
          { status: 401 }
        );
      }

      if (candidate.role !== 'SUPER_ADMIN' && candidate.role !== 'ADMIN') {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          { error: 'Halaman distribusi internal ini hanya dapat dibuka oleh Admin atau Super Admin.' },
          { status: 403 }
        );
      }

      const valid = await bcrypt.compare(password, candidate.passwordHash);
      if (!valid) {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          { error: 'Kata sandi Admin tidak sesuai.' },
          { status: 401 }
        );
      }

      clearFailedAttempts(rateKey);
      const gateExp = Date.now() + GATE_TOKEN_TTL_MS;
      const issuedGateToken = createAdminGateToken({
        uid: candidate.id,
        email: candidate.email,
        role: candidate.role,
        exp: gateExp,
      });

      return NextResponse.json({
        success: true,
        verified: true,
        role: candidate.role,
        verifiedBy: `${candidate.name} (${candidate.email})`,
        gateToken: issuedGateToken,
        expiresAt: new Date(gateExp).toISOString(),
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
      const parsedGate = verifyAdminGateToken(gateToken);
      if (parsedGate) {
        const dbUser = await prisma.user.findUnique({ where: { id: parsedGate.uid } });
        if (dbUser && dbUser.status !== 'NONAKTIF' && (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN')) {
          authorizedUser = dbUser;
        }
      }
    }

    if (!authorizedUser) {
      const session = await getSession();
      if (session && (session.role === 'ADMIN' || session.role === 'SUPER_ADMIN')) {
        const dbUser = await prisma.user.findUnique({ where: { id: session.id } });
        if (dbUser && dbUser.status !== 'NONAKTIF' && (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN')) {
          authorizedUser = dbUser;
        }
      }
    }

    if (!authorizedUser) {
      if (!email || !password) {
        return NextResponse.json(
          { error: 'ID Pengguna Admin dan kata sandi wajib diisi untuk verifikasi unduhan.' },
          { status: 400 }
        );
      }

      const rateKey = buildRateLimitKey(request, email);
      const limitCheck = checkRateLimit(rateKey);
      if (limitCheck.blocked) {
        return NextResponse.json(
          {
            error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.ceil(
              limitCheck.retryAfterSec / 60
            )} menit.`,
          },
          { status: 429 }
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

      if (!candidate || candidate.status === 'NONAKTIF') {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          { error: 'Akun Admin tidak ditemukan atau berstatus nonaktif.' },
          { status: 401 }
        );
      }

      if (candidate.role !== 'SUPER_ADMIN' && candidate.role !== 'ADMIN') {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          {
            error:
              'Unduhan installer desktop (.exe) hanya diizinkan untuk Admin atau Super Admin Tool Room.',
          },
          { status: 403 }
        );
      }

      const isValidPassword = await bcrypt.compare(password, candidate.passwordHash);
      if (!isValidPassword) {
        recordFailedAttempt(rateKey);
        return NextResponse.json(
          { error: 'Kata sandi verifikasi tidak sesuai.' },
          { status: 401 }
        );
      }

      clearFailedAttempts(rateKey);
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

    const exp = Date.now() + TOKEN_TTL_MS;
    const token = createDownloadToken({
      uid: user.id,
      email: user.email,
      deviceName,
      exp,
    });

    const localInstaller = findLocalInstaller();
    const remoteInstaller = localInstaller ? null : await resolveRemoteInstallerUrl();

    return NextResponse.json({
      success: true,
      downloadUrl: `/api/download/desktop?token=${encodeURIComponent(token)}`,
      expiresAt: new Date(exp).toISOString(),
      expiresInSeconds: Math.floor(TOKEN_TTL_MS / 1000),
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
    return NextResponse.json(
      { error: 'Gagal memverifikasi akses unduhan: ' + String(err) },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get('token') || '';
  const verified = verifyDownloadToken(token);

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
