'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { AppShell } from '@/components/layout/AppShell';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { Download, Smartphone, CheckCircle2 } from 'lucide-react';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { fetchAuthSessionCached } from '@/lib/dashboard-client';

function OperatorPwaContent() {
  const {
    deferredPrompt,
    isStandalone: pwaInstalled,
    installing: installingPwa,
    feedback: installFeedback,
    promptInstall: handleInstallPwa,
  } = usePwaInstall({
    installedMessage: 'Aplikasi Portal Operator berhasil dipasang di layar utama.',
    acceptedMessage: 'Pemasangan aplikasi Portal Operator diterima oleh browser.',
    dismissedMessage: 'Pemasangan dibatalkan. Anda dapat memasang kapan saja dari menu browser.',
  });

  return (
    <div className="space-y-6 max-w-2xl mx-auto w-full">
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#1E40AF]">
            Portal Mobile Produksi PT YPTI
          </div>
          <h1 className="text-lg font-bold font-heading text-slate-900 text-balance">
            Pasang Web App Portal Operator
          </h1>
          <p className="text-[13px] text-slate-600 max-w-lg leading-relaxed text-pretty">
            Tambahkan Portal Operator PT YPTI ke layar utama HP atau tablet kerja Anda untuk akses cepat peminjaman perkakas, konfirmasi pengembalian, serta notifikasi pengalihan shift.
          </p>
        </div>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-[#1E40AF]" />
            <h2 className="text-sm font-bold font-heading text-slate-900">
              Aplikasi Web (PWA) YPTI Operator
            </h2>
          </div>
          <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
            Android &amp; iOS
          </span>
        </div>

        <div className="p-5 space-y-5 text-xs text-slate-600">
          <div className="space-y-2">
            <p className="leading-relaxed">
              Setelah dipasang ke layar utama, ikon <strong>YPTI Operator</strong> langsung membuka portal Operator dan siap menerima notifikasi pengalihan shift serta konfirmasi kesiapan barang.
            </p>
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-2">
            <p className="font-semibold text-slate-800">Langkah Pemasangan Berdasarkan Perangkat</p>
            <ul className="list-disc pl-4 space-y-1.5 text-slate-600 leading-relaxed">
              <li>
                <strong>Android (Chrome)</strong> — Ketuk tombol biru di bawah atau buka menu titik tiga kanan atas lalu pilih <strong>Instal Aplikasi</strong>.
              </li>
              <li>
                <strong>iPhone / iPad (Safari iOS 16.4+)</strong> — Ketuk ikon <strong>Bagikan</strong> di bawah layar lalu pilih <strong>Tambah ke Layar Utama</strong> agar notifikasi push aktif.
              </li>
              <li>
                <strong>Desktop Chrome / Edge</strong> — Klik ikon pasang di sisi kanan kolom alamat browser.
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
                <span>Portal Operator Sudah Terpasang di Perangkat Ini</span>
              </div>
            ) : deferredPrompt ? (
              <button
                type="button"
                onClick={handleInstallPwa}
                disabled={installingPwa}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{installingPwa ? 'Memasang Aplikasi...' : 'Pasang Web App Operator Sekarang'}</span>
              </button>
            ) : (
              <div className="w-full min-h-[44px] flex items-center justify-center px-4 py-2.5 text-center text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg">
                Gunakan Menu Instalasi Browser Anda (Chrome / Safari / Edge)
              </div>
            )}

            <p className="text-xs text-slate-600 text-center text-pretty">
              Login menggunakan 7 digit NIK karyawan produksi Anda setelah aplikasi terbuka.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

export default function DownloadPage() {
  const [authState, setAuthState] = useState<'checking' | 'auth' | 'guest'>('checking');

  useEffect(() => {
    let active = true;
    const verifySession = async () => {
      try {
        const user = await fetchAuthSessionCached();
        if (!active) return;
        setAuthState(user?.id ? 'auth' : 'guest');
      } catch {
        if (active) setAuthState('guest');
      }
    };

    verifySession();
    return () => {
      active = false;
    };
  }, []);

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between">
          <Image
            src="/ypti-logo.png"
            alt="PT YPTI Logo"
            width={168}
            height={36}
            priority
            className="h-9 w-auto object-contain"
          />
        </header>
        <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-8">
          <SkeletonTable rows={4} cols={2} />
        </main>
      </div>
    );
  }

  if (authState === 'auth') {
    return (
      <AppShell>
        <OperatorPwaContent />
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
            Portal Operator PT YPTI
          </span>
        </div>

        <Link
          href="/login?mode=operator"
          className="px-3.5 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors"
        >
          Masuk Operator
        </Link>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8">
        <OperatorPwaContent />
      </main>
    </div>
  );
}
