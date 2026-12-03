'use client';

import React, { useEffect, useState } from 'react';
import { PartnerFooter } from '@/components/layout/PartnerFooter';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { unsubscribeCurrentPushDevice } from '@/lib/push-client';
import {
  fetchAuthSessionCached,
  invalidateAuthSessionCache,
  invalidateDashboardSummaryCache,
  invalidateOperatorSummaryCache,
  invalidateWaitingRequestsCountCache,
} from '@/lib/dashboard-client';

interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  mustChangePassword?: boolean;
  employeeNik?: string | null;
}

export default function OperatorChangePasswordPage() {
  const router = useRouter();
  const { showToast } = useToast();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const verify = async () => {
      try {
        const u = (await fetchAuthSessionCached()) as SessionUser | null;
        if (!active) return;
        if (!u) {
          router.replace('/login?mode=operator');
          return;
        }
        if (!u.mustChangePassword) {
          router.replace(u.role === 'OPERATOR' ? '/operator' : '/');
          return;
        }
        setUser(u);
      } catch {
        if (active) router.replace('/login?mode=operator');
      } finally {
        if (active) setChecking(false);
      }
    };
    const timer = window.setTimeout(() => {
      if (active) void verify();
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const cleanNew = newPassword;
    const cleanConfirm = confirmPassword;

    if (cleanNew.trim().length < 6) {
      setError('Kata sandi baru minimal terdiri dari 6 karakter non-spasi.');
      return;
    }
    if (cleanNew.trim().toLowerCase() === 'operator123') {
      setError('Kata sandi baru tidak boleh sama dengan kata sandi bawaan sistem.');
      return;
    }
    if (cleanNew !== cleanConfirm) {
      setError('Konfirmasi kata sandi baru tidak cocok.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'mandatory_change',
          newPassword: cleanNew,
          confirmPassword: cleanConfirm,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || 'Gagal menyimpan kata sandi baru.');
        return;
      }
      invalidateAuthSessionCache();
      invalidateOperatorSummaryCache();
      if (typeof window !== 'undefined' && json.user) {
        sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(json.user));
      }
      showToast('Kata sandi pribadi berhasil disimpan. Selamat datang di Portal Operator.', 'success');
      const dest = json.user?.role === 'OPERATOR' ? '/operator' : '/';
      router.replace(dest);
      router.refresh();
    } catch {
      setError('Terjadi gangguan jaringan saat menyimpan kata sandi baru.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      const res = await fetch('/api/auth', { method: 'DELETE' });
      if (!res.ok) {
        showToast('Gagal mengakhiri sesi di server. Coba lagi saat koneksi kembali normal.', 'error');
        return;
      }
      await unsubscribeCurrentPushDevice().catch(() => {});
      invalidateAuthSessionCache();
      invalidateDashboardSummaryCache();
      invalidateOperatorSummaryCache();
      invalidateWaitingRequestsCountCache();
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('ypti_erp_active_user');
      }
      router.replace('/login?mode=operator');
      router.refresh();
    } catch {
      showToast('Koneksi bermasalah. Gagal keluar dari sesi saat ini.', 'error');
    }
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 text-xs text-slate-600">
        Memeriksa status keamanan akun...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <div className="flex-1 w-full flex flex-col items-center justify-center p-4">
      <div className="max-w-sm w-full bg-white rounded-xl border border-slate-200 shadow-xs p-6 sm:p-7 space-y-5">
        <div className="text-center space-y-2 pb-3 border-b border-slate-100">
          <Image
            src="/ypti-logo.png"
            alt="Logo PT YPTI"
            width={484}
            height={160}
            priority
            className="h-14 w-auto mx-auto object-contain"
          />
          <div className="inline-flex items-center justify-center gap-1.5 text-xs font-bold font-heading text-[#1E40AF] uppercase tracking-wider pt-1">
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>Buat Kata Sandi Pribadi</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Login perdana terdeteksi. Buat kata sandi pribadi baru untuk akses berikutnya pada perangkat mana pun.
          </p>
        </div>

        {user && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-0.5">
            <div className="font-bold text-slate-900">{user.name}</div>
            <div className="font-mono text-[11px] text-slate-600 tabular-nums">
              NIK {user.employeeNik || user.email} | {user.department}
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 bg-[#FEF2F2] border border-red-200 rounded-lg text-xs text-[#991B1B] font-semibold leading-snug">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <PasswordInput
            id="new-password"
            label="Kata Sandi Baru *"
            value={newPassword}
            onChange={setNewPassword}
            placeholder="Minimal 6 karakter"
            required
            minLength={6}
            autoComplete="new-password"
            showPassword={showPasswords}
            onToggleShow={() => setShowPasswords((p) => !p)}
          />

          <PasswordInput
            id="confirm-password"
            label="Konfirmasi Kata Sandi Baru *"
            value={confirmPassword}
            onChange={setConfirmPassword}
            placeholder="Ketik ulang kata sandi baru"
            required
            minLength={6}
            autoComplete="new-password"
            showPassword={showPasswords}
            hideToggle
          />

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
          >
            {submitting ? 'Menyimpan Kata Sandi...' : 'Simpan Sandi & Masuk Portal'}
          </button>
        </form>

        <div className="pt-2 border-t border-slate-100 text-center">
          <button
            type="button"
            onClick={handleLogout}
            className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
          >
            Keluar &amp; Ganti Akun
          </button>
        </div>
      </div>
      </div>
      <PartnerFooter className="w-full" />
    </div>
  );
}
