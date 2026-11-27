'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, Smartphone } from 'lucide-react';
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

type LoginTab = 'OPERATOR' | 'ADMIN';

function LoginPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const modeParam = searchParams.get('mode')?.toUpperCase();
  const hasExplicitMode = modeParam === 'OPERATOR' || modeParam === 'ADMIN';

  const [activeTab, setActiveTab] = useState<LoginTab>(
    modeParam === 'OPERATOR' ? 'OPERATOR' : 'ADMIN'
  );
  const [contextReady, setContextReady] = useState<boolean>(hasExplicitMode);
  const userPickedTabRef = useRef(false);

  // State tab Admin
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);

  // State tab Operator
  const [operatorNik, setOperatorNik] = useState('');
  const [operatorPassword, setOperatorPassword] = useState('');
  const [showOperatorPassword, setShowOperatorPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // PWA Prompt untuk tab Operator
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [pwaNotice, setPwaNotice] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');

    const syncDeviceContext = () => {
      const standalone =
        standaloneQuery.matches ||
        Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
      setIsStandalonePwa(standalone);

      if (!hasExplicitMode && !userPickedTabRef.current) {
        const ref = document.referrer || '';
        const cameFromAdminChannel = ref.includes('/download/admin');
        if (!cameFromAdminChannel && (standalone || window.innerWidth < 768)) {
          setActiveTab('OPERATOR');
        }
      }
      setContextReady(true);
    };

    const timer = window.setTimeout(syncDeviceContext, 0);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalonePwa(true);
      setPwaNotice('Web App Operator berhasil dipasang di layar utama perangkat Anda.');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneQuery.addEventListener('change', syncDeviceContext);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneQuery.removeEventListener('change', syncDeviceContext);
    };
  }, [hasExplicitMode]);

  const handleSwitchTab = (nextTab: LoginTab) => {
    userPickedTabRef.current = true;
    setActiveTab(nextTab);
    setError('');
  };

  const handleInstallOperatorPwa = async () => {
    if (!deferredPrompt) return;
    setInstallingPwa(true);
    setPwaNotice('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setPwaNotice('Pemasangan Web App Operator diterima browser.');
      }
      setDeferredPrompt(null);
    } catch {
      setPwaNotice('Gunakan menu browser lalu pilih Tambah ke Layar Utama.');
    } finally {
      setInstallingPwa(false);
    }
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: adminUsername.trim(),
          password: adminPassword,
          loginScope: 'ADMIN',
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Autentikasi gagal. Periksa kembali username dan kata sandi.');
      } else {
        invalidateAuthSessionCache();
        invalidateDashboardSummaryCache();
        invalidateOperatorSummaryCache();
        invalidateWaitingRequestsCountCache();
        if (typeof window !== 'undefined' && json.user) {
          sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(json.user));
        }
        router.push('/');
        router.refresh();
      }
    } catch {
      setError('Terjadi gangguan jaringan saat menghubungkan ke server.');
    } finally {
      setLoading(false);
    }
  };

  const handleOperatorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanNik = operatorNik.replace(/\D/g, '').trim();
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
          password: operatorPassword,
          loginScope: 'OPERATOR',
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Autentikasi Operator gagal. Periksa NIK KTP dan kata sandi.');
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
            Tool Room &amp; Inventory ERP
          </h1>
          <p className="text-xs text-slate-600 text-balance">
            Pilih akses masuk sesuai peran Anda di{' '}
            <span className="whitespace-nowrap font-semibold text-slate-700">PT YPTI</span>
          </p>
        </div>

        {!contextReady ? (
          <div className="py-10 space-y-3 animate-pulse" aria-busy="true">
            <div className="h-9 bg-slate-100 rounded" />
            <div className="h-10 bg-slate-100 rounded" />
            <div className="h-10 bg-slate-100 rounded" />
            <div className="h-10 bg-slate-200 rounded" />
          </div>
        ) : (
          <>
            <div
              role="tablist"
              aria-label="Pilih tipe akses login"
              className="grid grid-cols-2 border-b border-slate-200"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'OPERATOR'}
                onClick={() => handleSwitchTab('OPERATOR')}
                className={`min-h-[44px] sm:min-h-0 py-2.5 text-xs font-semibold transition-colors cursor-pointer border-b-2 -mb-px ${
                  activeTab === 'OPERATOR'
                    ? 'border-[#1E40AF] text-[#1E40AF]'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Portal Operator
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'ADMIN'}
                onClick={() => handleSwitchTab('ADMIN')}
                className={`min-h-[44px] sm:min-h-0 py-2.5 text-xs font-semibold transition-colors cursor-pointer border-b-2 -mb-px ${
                  activeTab === 'ADMIN'
                    ? 'border-[#1E40AF] text-[#1E40AF]'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Admin Tool Room
              </button>
            </div>

        {error && (
          <div className="py-2.5 px-3 bg-[#FEF2F2] border-y border-red-200 text-xs text-[#991B1B] font-semibold leading-snug">
            {error}
          </div>
        )}

        {pwaNotice && activeTab === 'OPERATOR' && (
          <div className="py-2.5 px-3 bg-emerald-50 border-y border-emerald-200 text-xs text-emerald-900 font-medium leading-snug">
            {pwaNotice}
          </div>
        )}

        {activeTab === 'OPERATOR' ? (
          <>
            <p className="text-xs text-slate-600 leading-relaxed pb-2 border-b border-slate-100">
              Masuk memakai <strong>16 digit NIK KTP</strong> dan kata sandi awal dari Tool Room. Pada login perdana, sistem meminta penggantian kata sandi pribadi baru.
            </p>

            <form onSubmit={handleOperatorSubmit} className="space-y-4 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-op-nik" className="font-semibold text-slate-700">
                    NIK (16 Digit KTP) *
                  </label>
                  <span className="text-xs font-mono tabular-nums text-slate-600">
                    {operatorNik.length}/16
                  </span>
                </div>
                <input
                  id="login-op-nik"
                  type="text"
                  inputMode="numeric"
                  maxLength={16}
                  required
                  autoComplete="username"
                  value={operatorNik}
                  onChange={(e) => setOperatorNik(e.target.value.replace(/\D/g, '').slice(0, 16))}
                  placeholder="Masukkan 16 digit NIK KTP"
                  className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-op-password" className="font-semibold text-slate-700">
                    Kata Sandi *
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowOperatorPassword((prev) => !prev)}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer py-0.5"
                  >
                    {showOperatorPassword ? 'Sembunyikan' : 'Tampilkan'}
                  </button>
                </div>
                <input
                  id="login-op-password"
                  type={showOperatorPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={operatorPassword}
                  onChange={(e) => setOperatorPassword(e.target.value)}
                  placeholder="Masukkan kata sandi Operator"
                  className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[44px] sm:min-h-0 py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
              >
                {loading ? 'Memverifikasi NIK...' : 'Masuk ke Portal Operator'}
              </button>
            </form>

            {!isStandalonePwa && (
              <div className="pt-3 border-t border-slate-100 text-center">
                {deferredPrompt ? (
                  <button
                    type="button"
                    onClick={handleInstallOperatorPwa}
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
          </>
        ) : (
          <>
            <form onSubmit={handleAdminSubmit} className="space-y-4 text-xs">
              <div>
                <label htmlFor="admin-username" className="block font-semibold text-slate-700 mb-1.5">
                  Username / ID Admin *
                </label>
                <input
                  id="admin-username"
                  type="text"
                  required
                  autoComplete="username"
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value.replace(/\s+/g, ''))}
                  placeholder="Masukkan username Admin / Super Admin"
                  className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="admin-password" className="font-semibold text-slate-700">
                    Kata Sandi *
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowAdminPassword((prev) => !prev)}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer py-0.5"
                  >
                    {showAdminPassword ? 'Sembunyikan' : 'Tampilkan'}
                  </button>
                </div>
                <input
                  id="admin-password"
                  type={showAdminPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Masukkan kata sandi Admin"
                  className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[44px] sm:min-h-0 py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
              >
                {loading ? 'Memverifikasi Akses...' : 'Masuk ke Sistem Admin'}
              </button>
            </form>

            <div className="pt-3 border-t border-slate-100 text-center">
              <Link
                href="/download/admin"
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#1E40AF] transition-colors py-1"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span className="underline">Unduh Aplikasi Admin (.exe &amp; PWA)</span>
              </Link>
            </div>
          </>
        )}
          </>
        )}
      </div>
    </div>
  );
}

export default function UnifiedLoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}
