'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, Smartphone } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type LoginMode = 'OPERATOR' | 'ADMIN';

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const modeParam = searchParams.get('mode')?.toLowerCase();

  const [loginMode, setLoginMode] = useState<LoginMode>(
    modeParam === 'admin' ? 'ADMIN' : modeParam === 'operator' ? 'OPERATOR' : 'ADMIN'
  );
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [pwaNotice, setPwaNotice] = useState('');

  // Pada layar mobile atau saat dibuka dari PWA standalone tanpa ?mode=admin, fokuskan otomatis ke Portal Operator
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');

    const syncDeviceDefaults = () => {
      const standalone = standaloneQuery.matches;
      setIsStandalonePwa(standalone);
      if (!modeParam && (standalone || window.innerWidth < 768)) {
        setLoginMode('OPERATOR');
      }
    };

    const timer = window.setTimeout(syncDeviceDefaults, 0);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalonePwa(true);
      setPwaNotice('Aplikasi berhasil dipasang. Buka dari layar utama perangkat Anda.');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneQuery.addEventListener('change', syncDeviceDefaults);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneQuery.removeEventListener('change', syncDeviceDefaults);
    };
  }, [modeParam]);

  const handleSwitchMode = (nextMode: LoginMode) => {
    setLoginMode(nextMode);
    setError('');
    setPwaNotice('');
    setUserId('');
    setPassword('');
  };

  const handleInstallPwa = async () => {
    if (!deferredPrompt) return;
    setInstallingPwa(true);
    setPwaNotice('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setPwaNotice('Pemasangan aplikasi Web App (PWA) diterima.');
      }
      setDeferredPrompt(null);
    } catch {
      setPwaNotice('Gunakan menu browser Anda lalu pilih Tambah ke Layar Utama.');
    } finally {
      setInstallingPwa(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: userId.trim(),
          password,
          loginScope: loginMode,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Autentikasi gagal. Periksa kembali kredensial akun Anda.');
      } else {
        if (typeof window !== 'undefined' && json.user) {
          sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(json.user));
        }
        const targetDest = json.user?.mustChangePassword
          ? '/operator/change-password'
          : json.user?.role === 'OPERATOR'
          ? '/operator'
          : '/';
        router.push(targetDest);
        router.refresh();
      }
    } catch {
      setError('Terjadi gangguan jaringan saat menghubungkan ke server.');
    } finally {
      setLoading(false);
    }
  };

  const isOperator = loginMode === 'OPERATOR';

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-4">
      <div className="max-w-sm w-full bg-white rounded border border-slate-200 p-5 sm:p-7 space-y-5">
        <div className="text-center space-y-2 pb-3 border-b border-slate-100">
          <Image
            src="/ypti-logo.png"
            alt="Logo PT YPTI"
            width={176}
            height={44}
            priority
            className="h-11 w-auto mx-auto object-contain"
          />
          <h1 className="text-sm font-bold font-heading text-slate-900 tracking-tight uppercase">
            {isOperator ? 'Portal Operator Tool Room' : 'Tool Room & Inventory ERP'}
          </h1>
          <p className="text-xs text-slate-600 text-balance">
            {isOperator
              ? 'Masuk memakai NIK karyawan untuk Peminjaman, Pengembalian, atau Pergantian Shift'
              : 'Masuk khusus petugas Admin Tool Room dan Super Admin PT YPTI'}
          </p>
        </div>

        {/* Pemilih Mode Akses Operator vs Admin (Flat underline tabs, zero nested cards) */}
        <div
          role="tablist"
          aria-label="Pilih Jenis Akses Login"
          className="grid grid-cols-2 border-b border-slate-200 -mt-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={isOperator}
            onClick={() => handleSwitchMode('OPERATOR')}
            className={`min-h-[42px] sm:min-h-[36px] px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer border-b-2 -mb-px ${
              isOperator
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Portal Operator
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isOperator}
            onClick={() => handleSwitchMode('ADMIN')}
            className={`min-h-[42px] sm:min-h-[36px] px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer border-b-2 -mb-px ${
              !isOperator
                ? 'border-[#1E40AF] text-[#1E40AF]'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Admin Tool Room
          </button>
        </div>

        {isOperator && (
          <p className="text-xs text-slate-600 leading-relaxed pb-2 border-b border-slate-100">
            Login perdana pakai NIK dan kata sandi awal dari Tool Room. Sistem otomatis mengarahkan membuat sandi pribadi baru untuk akses berikutnya.
          </p>
        )}

        {error && (
          <div className="p-3 bg-[#FEF2F2] border border-red-200 rounded text-xs text-[#991B1B] font-semibold leading-snug">
            {error}
          </div>
        )}

        {pwaNotice && (
          <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded text-xs text-emerald-900 font-medium leading-snug">
            {pwaNotice}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4 text-xs">
          <div>
            <label htmlFor="login-userid" className="block font-semibold text-slate-700 mb-1.5">
              {isOperator ? 'NIK Karyawan *' : 'Username / ID Admin *'}
            </label>
            <input
              id="login-userid"
              type="text"
              required
              autoComplete="username"
              value={userId}
              onChange={(e) => {
                const raw = e.target.value;
                setUserId(
                  isOperator
                    ? raw.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase()
                    : raw.replace(/\s+/g, '')
                );
              }}
              placeholder={isOperator ? 'Masukkan NIK karyawan' : 'Masukkan username atau ID Admin'}
              className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="login-password" className="font-semibold text-slate-700">
                Kata Sandi *
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer py-0.5"
              >
                {showPassword ? 'Sembunyikan' : 'Tampilkan'}
              </button>
            </div>
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                isOperator ? 'Masukkan kata sandi atau sandi awal' : 'Masukkan kata sandi Admin'
              }
              className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] sm:min-h-0 py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
          >
            {loading
              ? 'Memverifikasi Akses...'
              : isOperator
              ? 'Masuk ke Portal Operator'
              : 'Masuk sebagai Admin'}
          </button>
        </form>

        {/* Footer sesuai role: Operator fokus PWA, Admin fokus Desktop .exe */}
        {isOperator ? (
          !isStandalonePwa && (
            <div className="pt-3 border-t border-slate-100 space-y-2 text-center">
              {deferredPrompt && (
                <button
                  type="button"
                  onClick={handleInstallPwa}
                  disabled={installingPwa}
                  className="w-full min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors cursor-pointer"
                >
                  <Smartphone className="w-4 h-4 shrink-0" />
                  <span>
                    {installingPwa ? 'Memasang Aplikasi...' : 'Pasang Web App (PWA) di Perangkat'}
                  </span>
                </button>
              )}
              <Link
                href="/download?target=pwa"
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#1E40AF] transition-colors py-1"
              >
                <Smartphone className="w-3.5 h-3.5 shrink-0" />
                <span className="underline">Panduan Pasang di Layar Utama HP (PWA)</span>
              </Link>
            </div>
          )
        ) : (
          <div className="pt-3 border-t border-slate-100 text-center">
            <Link
              href="/download?target=desktop"
              className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#1E40AF] transition-colors py-1"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="underline">Unduh Aplikasi Desktop (.exe)</span>
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginContent />
    </Suspense>
  );
}
