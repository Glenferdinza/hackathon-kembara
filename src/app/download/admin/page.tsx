'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { CheckCircle2, Download, KeyRound, Monitor, RefreshCw, Smartphone } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface UnlockedDownloadState {
  downloadUrl: string;
  expiresAtMs: number;
  deviceName: string;
  verifiedBy: string;
  installerReady: boolean;
  sourceMode: 'local' | 'github' | 'unavailable';
  fileName: string;
  fileSizeBytes: number | null;
}

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return 'Sekitar 85 - 95 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCountdown(secondsLeft: number): string {
  const safe = Math.max(0, secondsLeft);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function AdminDistributionContent({
  isAuthenticated,
  sessionUser,
}: {
  isAuthenticated: boolean;
  sessionUser: SessionUser | null;
}) {
  const isAdminSession =
    sessionUser?.role === 'ADMIN' || sessionUser?.role === 'SUPER_ADMIN';

  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [pwaInstalled, setPwaInstalled] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [installFeedback, setInstallFeedback] = useState('');

  // State gerbang verifikasi kredensial Admin (untuk guest yang membuka dari /login)
  const [gateEmail, setGateEmail] = useState('');
  const [gatePassword, setGatePassword] = useState('');
  const [showGatePassword, setShowGatePassword] = useState(false);
  const [gateToken, setGateToken] = useState('');
  const [gateVerifiedBy, setGateVerifiedBy] = useState('');
  const [gateLoading, setGateLoading] = useState(false);
  const [gateError, setGateError] = useState('');

  // State unduhan .exe Desktop Windows
  const [deviceName, setDeviceName] = useState('');
  const [notes, setNotes] = useState('');
  const [exeLoading, setExeLoading] = useState(false);
  const [exeError, setExeError] = useState('');
  const [unlockedExe, setUnlockedExe] = useState<UnlockedDownloadState | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  const isUnlockedForAdmin = isAdminSession || Boolean(gateToken);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const syncDisplayMode = () => {
      const iosStandalone =
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
      if (mediaQuery.matches || iosStandalone) {
        setPwaInstalled(true);
      }
    };

    const timer = window.setTimeout(syncDisplayMode, 0);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setPwaInstalled(true);
      setInstallFeedback('Aplikasi YPTI Admin ERP berhasil dipasang ke layar utama.');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    mediaQuery.addEventListener('change', syncDisplayMode);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mediaQuery.removeEventListener('change', syncDisplayMode);
    };
  }, []);

  useEffect(() => {
    if (!unlockedExe) return undefined;

    const updateTimer = () => {
      const remaining = Math.max(0, Math.floor((unlockedExe.expiresAtMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };
    const initTimer = window.setTimeout(updateTimer, 0);
    const interval = window.setInterval(updateTimer, 1000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, [unlockedExe]);

  const handleVerifyAdminGate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGateError('');
    setGateLoading(true);
    try {
      const res = await fetch('/api/download/desktop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'VERIFY_ADMIN',
          email: gateEmail.trim(),
          password: gatePassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGateError(data?.error || 'Verifikasi kredensial Admin gagal.');
        return;
      }
      setGateToken(String(data.gateToken || ''));
      setGateVerifiedBy(String(data.verifiedBy || gateEmail.trim()));
      setGatePassword('');
    } catch {
      setGateError('Gagal terhubung ke server verifikasi.');
    } finally {
      setGateLoading(false);
    }
  };

  const handleGenerateExeLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setExeError('');
    setExeLoading(true);
    try {
      const res = await fetch('/api/download/desktop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'DESKTOP_EXE',
          gateToken: gateToken || undefined,
          email: gateEmail.trim() || sessionUser?.email,
          deviceName: deviceName.trim(),
          notes: notes.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setExeError(data?.error || 'Gagal menyiapkan tautan installer .exe.');
        return;
      }

      const expiresAtMs = new Date(data.expiresAt).getTime();
      setUnlockedExe({
        downloadUrl: data.downloadUrl,
        expiresAtMs,
        deviceName: data.deviceName,
        verifiedBy: data.verifiedBy,
        installerReady: Boolean(data.installerReady),
        sourceMode: data.sourceMode,
        fileName: data.fileName,
        fileSizeBytes: data.fileSizeBytes ?? null,
      });
      setSecondsLeft(Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000)));
    } catch {
      setExeError('Gagal menghubungi server verifikasi unduhan.');
    } finally {
      setExeLoading(false);
    }
  };

  const handleInstallAdminPwa = async () => {
    if (!deferredPrompt) return;
    setInstallingPwa(true);
    setInstallFeedback('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setInstallFeedback('Pemasangan Web App Admin diterima oleh browser.');
      } else {
        setInstallFeedback('Pemasangan dibatalkan. Anda masih dapat memasang lewat menu browser.');
      }
      setDeferredPrompt(null);
    } catch {
      setInstallFeedback('Browser tidak memunculkan dialog pemasangan otomatis.');
    } finally {
      setInstallingPwa(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#1E40AF]">
            Distribusi Internal Admin PT YPTI
          </div>
          <h1 className="text-lg font-bold font-heading text-slate-900 text-balance">
            Instalasi Aplikasi Admin (.exe &amp; PWA Mobile)
          </h1>
          <p className="text-[13px] text-slate-600 max-w-[65ch] leading-relaxed text-pretty">
            Saluran distribusi tertutup khusus Admin dan Super Admin Tool Room. Unduh installer desktop Windows untuk PC loket barcode atau pasang Web App Admin ke HP dan tablet untuk pemantauan real-time.
          </p>
        </div>

        {!isAuthenticated && (
          <Link
            href="/login?mode=admin"
            className="shrink-0 min-h-[44px] sm:min-h-0 inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors"
          >
            Kembali ke Login Admin
          </Link>
        )}
      </div>

      {!isUnlockedForAdmin ? (
        <section className="max-w-md mx-auto bg-white border border-slate-200 rounded">
          <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-[#1E40AF]" />
            <h2 className="text-sm font-bold font-heading text-slate-900">
              Verifikasi Kredensial Admin Tool Room
            </h2>
          </div>

          <form onSubmit={handleVerifyAdminGate} className="p-5 space-y-4 text-xs">
            <p className="text-slate-600 leading-relaxed">
              Masukkan akun Admin atau Super Admin sebelum mengakses tautan unduhan installer desktop Windows (.exe) maupun paket instalasi Web App Admin.
            </p>

            {gateError && (
              <div className="py-2.5 px-3 bg-[#FEF2F2] border-y border-red-200 text-xs font-semibold text-[#991B1B]">
                {gateError}
              </div>
            )}

            <div>
              <label htmlFor="admin-gate-email" className="block font-semibold text-slate-700 mb-1.5">
                Username / ID Admin *
              </label>
              <input
                id="admin-gate-email"
                type="text"
                required
                autoComplete="username"
                value={gateEmail}
                onChange={(e) => setGateEmail(e.target.value.replace(/\s+/g, ''))}
                placeholder="Masukkan username Admin atau Super Admin"
                className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="admin-gate-password" className="font-semibold text-slate-700">
                  Kata Sandi Admin *
                </label>
                <button
                  type="button"
                  onClick={() => setShowGatePassword((prev) => !prev)}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  {showGatePassword ? 'Sembunyikan' : 'Tampilkan'}
                </button>
              </div>
              <input
                id="admin-gate-password"
                type={showGatePassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={gatePassword}
                onChange={(e) => setGatePassword(e.target.value)}
                placeholder="Masukkan kata sandi akun Admin"
                className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>

            <button
              type="submit"
              disabled={gateLoading}
              className="w-full min-h-[44px] sm:min-h-0 py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
            >
              {gateLoading ? 'Memverifikasi Kredensial...' : 'Verifikasi & Buka Distribusi Admin'}
            </button>
          </form>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          {/* Panel 1: Installer Desktop Windows (.exe) */}
          <section className="bg-white border border-slate-200 rounded flex flex-col">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Monitor className="w-4 h-4 text-[#1E40AF]" />
                <h2 className="text-sm font-bold font-heading text-slate-900">
                  Aplikasi Desktop Windows (.exe)
                </h2>
              </div>
              <span className="text-xs font-semibold text-[#1E40AF] uppercase tracking-wider">
                PC Loket Tool Room
              </span>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-600">
              <p className="leading-relaxed max-w-[65ch]">
                Aplikasi thin-client khusus komputer loket Admin Tool Room. Mendukung pemindai barcode USB otomatis, cetak stiker QR/Barcode 1D, serta tetap ringan tanpa menyimpan kredensial database di perangkat lokal.
              </p>

              <div className="border-t border-slate-100 pt-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Petugas Terverifikasi</span>
                  <span className="font-semibold text-slate-900">
                    {isAdminSession && sessionUser
                      ? `${sessionUser.name} (${sessionUser.email})`
                      : gateVerifiedBy}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Target Sistem</span>
                  <span className="font-semibold text-slate-900">Windows 10 / 11 (64-bit)</span>
                </div>
              </div>

              {unlockedExe ? (
                <div className="border-t border-slate-100 pt-4 space-y-3">
                  <div className="py-2.5 px-3 bg-emerald-50 border-y border-emerald-200 text-emerald-950 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-emerald-900">Tautan Unduhan Siap</span>
                      <span className="font-mono font-bold tabular-nums text-xs text-emerald-900">
                        {secondsLeft > 0
                          ? `Berlaku ${formatCountdown(secondsLeft)}`
                          : 'Token Kedaluwarsa'}
                      </span>
                    </div>
                    <div className="text-xs text-emerald-900">
                      Perangkat {unlockedExe.deviceName} | {unlockedExe.fileName} (
                      {formatFileSize(unlockedExe.fileSizeBytes)})
                    </div>
                  </div>

                  {!unlockedExe.installerReady && (
                    <div className="py-2.5 px-3 bg-[#FFFBEB] border-y border-amber-200 text-xs text-amber-900 leading-relaxed">
                      Berkas .exe belum terpasang di GitHub Releases maupun penyimpanan lokal. Pastikan pipeline rilis desktop sudah menerbitkan tag versi terlebih dahulu.
                    </div>
                  )}

                  {secondsLeft > 0 ? (
                    unlockedExe.installerReady ? (
                      <a
                        href={unlockedExe.downloadUrl}
                        download={unlockedExe.fileName}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors"
                      >
                        <Download className="w-4 h-4 shrink-0" />
                        <span>Unduh {unlockedExe.fileName}</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-600 bg-slate-200 rounded cursor-not-allowed"
                      >
                        <Download className="w-4 h-4 shrink-0" />
                        <span>Installer .exe Belum Tersedia</span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => setUnlockedExe(null)}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4 shrink-0" />
                      <span>Token Kedaluwarsa, Buat Ulang Tautan</span>
                    </button>
                  )}

                  <div className="text-right">
                    <button
                      type="button"
                      onClick={() => setUnlockedExe(null)}
                      className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                    >
                      Daftarkan Perangkat PC Lain
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleGenerateExeLink} className="border-t border-slate-100 pt-4 space-y-3">
                  {exeError && (
                    <div className="py-2 px-3 bg-[#FEF2F2] border-y border-red-200 text-xs font-semibold text-[#991B1B]">
                      {exeError}
                    </div>
                  )}

                  <div>
                    <label htmlFor="dl-admin-device" className="block font-semibold text-slate-700 mb-1">
                      Nama Perangkat / Lokasi PC *
                    </label>
                    <input
                      id="dl-admin-device"
                      type="text"
                      required
                      minLength={3}
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="Contoh PC Loket Tool Room Shift 1"
                      className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>

                  <div>
                    <label htmlFor="dl-admin-notes" className="block font-semibold text-slate-700 mb-1">
                      Keterangan Audit (Opsional)
                    </label>
                    <input
                      id="dl-admin-notes"
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Contoh Instalasi awal komputer loket utama"
                      className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={exeLoading}
                    className="w-full min-h-[44px] inline-flex items-center justify-center px-4 py-2.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
                  >
                    {exeLoading ? 'Menyiapkan Tautan Audit...' : 'Siapkan Tautan Unduh (.exe)'}
                  </button>
                </form>
              )}
            </div>
          </section>

          {/* Panel 2: Admin Web App (PWA) untuk HP / Tablet Admin */}
          <section className="bg-white border border-slate-200 rounded flex flex-col">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Smartphone className="w-4 h-4 text-[#1E40AF]" />
                <h2 className="text-sm font-bold font-heading text-slate-900">
                  Web App (PWA) YPTI Admin ERP
                </h2>
              </div>
              <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
                HP / Tablet Admin
              </span>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-600">
              <p className="leading-relaxed max-w-[65ch]">
                Memasang ikon khusus <strong>YPTI Admin</strong> ke beranda HP atau tablet Anda agar langsung masuk ke dashboard manajemen Tool Room, antrean permintaan pinjam, serta menerima notifikasi push real-time saat ada request baru atau pengembalian masuk.
              </p>

              <div className="border-t border-slate-100 pt-3 space-y-1.5">
                <p className="font-semibold text-slate-800">Langkah Pemasangan dari Halaman Ini</p>
                <ul className="list-disc pl-4 space-y-1.5 text-slate-600 leading-relaxed">
                  <li>
                    <strong>Android Chrome</strong> — Klik tombol biru di bawah atau pilih <strong>Instal Aplikasi</strong> pada menu browser saat berada di halaman ini agar ikon mengarah langsung ke Dashboard Admin.
                  </li>
                  <li>
                    <strong>iOS Safari (iPhone / iPad)</strong> — Ketuk tombol <strong>Bagikan</strong> lalu pilih <strong>Tambah ke Layar Utama</strong> dari halaman ini.
                  </li>
                </ul>
              </div>

              {installFeedback && (
                <div className="border-t border-slate-100 pt-3 text-xs font-medium text-slate-800">
                  {installFeedback}
                </div>
              )}

              <div className="border-t border-slate-100 pt-4 space-y-2.5">
                {pwaInstalled ? (
                  <div className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border-y border-emerald-200">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Web App Admin Sudah Terpasang</span>
                  </div>
                ) : deferredPrompt ? (
                  <button
                    type="button"
                    onClick={handleInstallAdminPwa}
                    disabled={installingPwa}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>
                      {installingPwa ? 'Memasang Web App Admin...' : 'Pasang Web App (PWA) Admin'}
                    </span>
                  </button>
                ) : (
                  <div className="w-full min-h-[44px] flex items-center justify-center px-4 py-2.5 text-center text-xs font-semibold text-slate-700 bg-slate-100 rounded">
                    Gunakan Menu Instalasi Browser dari Halaman Ini
                  </div>
                )}

                <p className="text-xs text-slate-600 text-center text-pretty">
                  Setelah login di Web App Admin, aktifkan <strong>Notifikasi Perangkat</strong> melalui ikon lonceng di header kanan atas.
                </p>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export default function AdminDownloadPage() {
  const router = useRouter();
  const [authState, setAuthState] = useState<'checking' | 'admin' | 'guest'>('checking');
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null);

  useEffect(() => {
    let active = true;
    const verifySession = async () => {
      try {
        const res = await fetch('/api/auth', { cache: 'no-store' });
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as { user?: SessionUser };
          if (data?.user?.role === 'OPERATOR') {
            router.replace('/operator');
            return;
          }
          if (data?.user?.role === 'ADMIN' || data?.user?.role === 'SUPER_ADMIN') {
            setSessionUser(data.user);
            setAuthState('admin');
            return;
          }
        }
        setSessionUser(null);
        setAuthState('guest');
      } catch {
        if (active) {
          setSessionUser(null);
          setAuthState('guest');
        }
      }
    };

    verifySession();
    return () => {
      active = false;
    };
  }, [router]);

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center">
          <Image
            src="/ypti-logo.png"
            alt="PT YPTI Logo"
            width={168}
            height={36}
            priority
            className="h-9 w-auto object-contain"
          />
        </header>
        <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8">
          <SkeletonTable rows={5} cols={3} />
        </main>
      </div>
    );
  }

  if (authState === 'admin') {
    return (
      <AppShell>
        <AdminDistributionContent isAuthenticated sessionUser={sessionUser} />
      </AppShell>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Image
            src="/ypti-logo.png"
            alt="PT YPTI Logo"
            width={168}
            height={36}
            priority
            className="h-9 w-auto object-contain"
          />
          <span className="hidden sm:inline-block text-xs font-bold font-heading text-slate-800 uppercase tracking-tight">
            Admin Tool Room Distribution
          </span>
        </div>

        <Link
          href="/login?mode=admin"
          className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors"
        >
          Login Admin
        </Link>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8">
        <AdminDistributionContent isAuthenticated={false} sessionUser={null} />
      </main>
    </div>
  );
}
