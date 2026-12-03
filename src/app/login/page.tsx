'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PartnerFooter } from '@/components/layout/PartnerFooter';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, Smartphone } from 'lucide-react';
import {
  invalidateAuthSessionCache,
  invalidateDashboardSummaryCache,
  invalidateOperatorSummaryCache,
  invalidateWaitingRequestsCountCache,
} from '@/lib/dashboard-client';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { PasswordInput } from '@/components/ui/PasswordInput';

type LoginTab = 'OPERATOR' | 'ADMIN';

function LoginPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const modeParam = searchParams.get('mode')?.toUpperCase();
  const reasonParam = searchParams.get('reason');
  const hasExplicitMode = modeParam === 'OPERATOR' || modeParam === 'ADMIN';

  const [activeTab, setActiveTab] = useState<LoginTab>(
    modeParam === 'OPERATOR' ? 'OPERATOR' : 'ADMIN'
  );
  const [contextReady, setContextReady] = useState<boolean>(hasExplicitMode);
  const userPickedTabRef = useRef(false);

  // State tab Admin
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  // State tab Operator
  const [operatorNik, setOperatorNik] = useState('');
  const [operatorPassword, setOperatorPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // PWA Prompt untuk tab Operator
  const {
    deferredPrompt,
    isStandalone: isStandalonePwa,
    installing: installingPwa,
    feedback: pwaNotice,
    promptInstall: handleInstallOperatorPwa,
  } = usePwaInstall({
    installedMessage: 'Web App Operator berhasil dipasang di layar utama perangkat Anda.',
    acceptedMessage: 'Pemasangan Web App Operator diterima browser.',
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');

    const syncDeviceContext = () => {
      const standalone =
        standaloneQuery.matches ||
        Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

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
    return () => {
      window.clearTimeout(timer);
    };
  }, [hasExplicitMode]);

  const handleSwitchTab = (nextTab: LoginTab) => {
    userPickedTabRef.current = true;
    setActiveTab(nextTab);
    setError('');
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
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

      const json = await res.json().catch(() => ({}));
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
    if (loading) return;
    setError('');

    const cleanNik = operatorNik.replace(/\D/g, '').trim();
    if (!/^\d{7}$/.test(cleanNik)) {
      setError('NIK wajib berupa tepat 7 digit angka karyawan.');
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

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || 'Autentikasi Operator gagal. Periksa NIK karyawan dan kata sandi.');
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
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <div className="flex-1 w-full flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="max-w-sm w-full bg-white rounded-xl border border-slate-200 shadow-xs p-5 sm:p-7 space-y-5">
        <div className="text-center space-y-2 pb-3 border-b border-slate-100">
          <Image
            src="/ypti-logo.png"
            alt="Logo PT YPTI"
            width={484}
            height={160}
            priority
            className="h-14 w-auto mx-auto object-contain"
          />
          <h1 className="text-base font-semibold font-heading text-slate-900 tracking-tight">
            Tool Room &amp; Inventory ERP
          </h1>
        </div>

        {!contextReady ? (
          <div className="py-10 space-y-3" aria-busy="true">
            <div className="h-10 bg-slate-100 rounded-lg" />
            <div className="h-11 bg-slate-100 rounded-lg" />
            <div className="h-11 bg-slate-100 rounded-lg" />
            <div className="h-11 bg-slate-200 rounded-lg" />
          </div>
        ) : (
          <>
            <div
              role="tablist"
              aria-label="Pilih tipe akses login"
              className="grid grid-cols-2 bg-slate-100 p-1 rounded-lg gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'OPERATOR'}
                onClick={() => handleSwitchTab('OPERATOR')}
                className={`min-h-[40px] py-2 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                  activeTab === 'OPERATOR'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Portal Operator
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'ADMIN'}
                onClick={() => handleSwitchTab('ADMIN')}
                className={`min-h-[40px] py-2 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                  activeTab === 'ADMIN'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Toolman &amp; Admin
              </button>
            </div>

        {reasonParam === 'session_replaced' && !error && (
          <div className="py-2.5 px-3 rounded-lg bg-[#FFFBEB] border border-amber-200 text-xs text-[#92400E] font-medium leading-snug">
            Sesi perangkat ini telah diakhiri karena akun Anda baru saja masuk dari perangkat lain (batas 1 perangkat aktif per akun).
          </div>
        )}

        {error && (
          <div className="py-2.5 px-3 rounded-lg bg-[#FEF2F2] border border-red-200 text-xs text-[#991B1B] font-semibold leading-snug">
            {error}
          </div>
        )}

        {pwaNotice && activeTab === 'OPERATOR' && (
          <div className="py-2.5 px-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium leading-snug">
            {pwaNotice}
          </div>
        )}

        {activeTab === 'OPERATOR' ? (
          <>
            <p className="text-xs text-slate-600 leading-relaxed pb-2 border-b border-slate-100">
              Masuk memakai <strong>7 digit NIK Karyawan</strong> dan kata sandi awal dari Tool Room. Pada login perdana, sistem meminta penggantian kata sandi pribadi baru.
            </p>

            <form onSubmit={handleOperatorSubmit} className="space-y-4 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-op-nik" className="font-semibold text-slate-700">
                    NIK Karyawan (7 Digit) *
                  </label>
                  <span className="text-xs font-mono tabular-nums text-slate-600">
                    {operatorNik.length}/7
                  </span>
                </div>
                <input
                  id="login-op-nik"
                  type="text"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="username"
                  value={operatorNik}
                  onChange={(e) => setOperatorNik(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="Masukkan 7 digit NIK karyawan"
                  className="w-full min-h-[44px] bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <PasswordInput
                id="login-op-password"
                label="Kata Sandi *"
                value={operatorPassword}
                onChange={setOperatorPassword}
                placeholder="Masukkan kata sandi Operator"
                required
                autoComplete="current-password"
              />

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[44px] py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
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
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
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
                  ID Toolman / Admin *
                </label>
                <input
                  id="admin-username"
                  type="text"
                  required
                  autoComplete="username"
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value.replace(/\s+/g, ''))}
                  placeholder="Masukkan ID Toolman / Admin"
                  className="w-full min-h-[44px] bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono font-bold tabular-nums placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 text-slate-900 focus:outline-none focus:border-[#1E40AF] transition-colors"
                />
              </div>

              <PasswordInput
                id="admin-password"
                label="Kata Sandi *"
                value={adminPassword}
                onChange={setAdminPassword}
                placeholder="Masukkan kata sandi Admin"
                required
                autoComplete="current-password"
              />

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[44px] py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
              >
                {loading ? 'Memverifikasi Akses...' : 'Masuk ke Sistem Tool Room'}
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
      <PartnerFooter className="w-full" />
    </div>
  );
}

export default function UnifiedLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 text-xs text-slate-600">
          Memuat halaman autentikasi PT YPTI...
        </div>
      }
    >
      <LoginPageInner />
    </Suspense>
  );
}
