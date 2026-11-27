'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Smartphone } from 'lucide-react';
import {
  invalidateAuthSessionCache,
  invalidateDashboardSummaryCache,
  invalidateOperatorSummaryCache,
  invalidateWaitingRequestsCountCache,
} from '@/lib/dashboard-client';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export default function OperatorLoginPage() {
  const router = useRouter();
  const [nik, setNik] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [pwaNotice, setPwaNotice] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');

    const syncStandalone = () => {
      const iosStandalone =
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
      setIsStandalonePwa(standaloneQuery.matches || iosStandalone);
    };

    const timer = window.setTimeout(syncStandalone, 0);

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
    standaloneQuery.addEventListener('change', syncStandalone);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneQuery.removeEventListener('change', syncStandalone);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!deferredPrompt) return;
    setInstallingPwa(true);
    setPwaNotice('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setPwaNotice('Pemasangan Web App (PWA) diterima browser.');
      }
      setDeferredPrompt(null);
    } catch {
      setPwaNotice('Gunakan menu browser lalu pilih Tambah ke Layar Utama.');
    } finally {
      setInstallingPwa(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanNik = nik.replace(/\D/g, '').trim();
    if (!/^\d{16}$/.test(cleanNik)) {
      setError('NIK wajib berupa tepat 16 digit angka sesuai KTP.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanNik,
          password,
          loginScope: 'OPERATOR',
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Autentikasi gagal. Periksa kembali NIK dan kata sandi.');
      } else {
        invalidateAuthSessionCache();
        invalidateDashboardSummaryCache();
        invalidateOperatorSummaryCache();
        invalidateWaitingRequestsCountCache();
        if (typeof window !== 'undefined' && json.user) {
          sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(json.user));
        }
        const targetDest = json.user?.mustChangePassword ? '/operator/change-password' : '/operator';
        router.push(targetDest);
        router.refresh();
      }
    } catch {
      setError('Terjadi gangguan jaringan saat menghubungkan ke server.');
    } finally {
      setLoading(false);
    }
  };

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
            Portal Operator Tool Room
          </h1>
          <p className="text-xs text-slate-600 text-balance">
            Masuk memakai NIK KTP 16 digit untuk Peminjaman, Pengembalian, atau Pergantian Shift
          </p>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed pb-2 border-b border-slate-100">
          Login pertama kali memakai 16 digit NIK KTP dan kata sandi awal dari Tool Room. Setelah masuk, sistem langsung mengarahkan membuat kata sandi pribadi baru.
        </p>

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
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="op-nik" className="font-semibold text-slate-700">
                NIK (16 Digit KTP) *
              </label>
              <span className="text-xs font-mono tabular-nums text-slate-600">
                {nik.length}/16
              </span>
            </div>
            <input
              id="op-nik"
              type="text"
              inputMode="numeric"
              maxLength={16}
              required
              autoComplete="username"
              value={nik}
              onChange={(e) => setNik(e.target.value.replace(/\D/g, '').slice(0, 16))}
              placeholder="Masukkan 16 digit NIK KTP"
              className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="op-password" className="font-semibold text-slate-700">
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
              id="op-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Masukkan kata sandi atau sandi awal"
              className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] sm:min-h-0 py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
          >
            {loading ? 'Memverifikasi Akses...' : 'Masuk ke Portal Operator'}
          </button>
        </form>

        {!isStandalonePwa && (
          <div className="pt-3 border-t border-slate-100 text-center">
            {deferredPrompt ? (
              <button
                type="button"
                onClick={handleInstallPwa}
                disabled={installingPwa}
                className="w-full min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors cursor-pointer"
              >
                <Smartphone className="w-4 h-4 shrink-0" />
                <span>
                  {installingPwa
                    ? 'Memasang Aplikasi...'
                    : 'Pasang Web App (PWA) ke Layar Utama'}
                </span>
              </button>
            ) : (
              <Link
                href="/download"
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#1E40AF] transition-colors py-1"
              >
                <Smartphone className="w-3.5 h-3.5 shrink-0" />
                <span className="underline">Pasang Web App (PWA) ke Layar Utama</span>
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
