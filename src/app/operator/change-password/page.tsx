'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { unsubscribeCurrentPushDevice } from '@/lib/push-client';
import {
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
        const res = await fetch('/api/auth');
        if (!active) return;
        if (!res.ok) {
          router.replace('/operator/login');
          return;
        }
        const json = await res.json();
        const u = json.user as SessionUser | null;
        if (!u) {
          router.replace('/operator/login');
          return;
        }
        if (!u.mustChangePassword) {
          router.replace(u.role === 'OPERATOR' ? '/operator' : '/');
          return;
        }
        setUser(u);
      } catch {
        if (active) router.replace('/operator/login');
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
    setError('');

    const cleanNew = newPassword;
    const cleanConfirm = confirmPassword;

    if (cleanNew.length < 6) {
      setError('Kata sandi baru minimal terdiri dari 6 karakter.');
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
      const json = await res.json();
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
      await unsubscribeCurrentPushDevice();
      invalidateAuthSessionCache();
      invalidateDashboardSummaryCache();
      invalidateOperatorSummaryCache();
      invalidateWaitingRequestsCountCache();
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('ypti_erp_active_user');
      }
      await fetch('/api/auth', { method: 'DELETE' });
    } finally {
      router.replace('/operator/login');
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
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-4">
      <div className="max-w-sm w-full bg-white rounded border border-slate-200 p-6 sm:p-7 space-y-5">
        <div className="text-center space-y-2 pb-3 border-b border-slate-100">
          <Image
            src="/ypti-logo.png"
            alt="Logo PT YPTI"
            width={160}
            height={40}
            priority
            className="h-10 w-auto mx-auto object-contain"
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
          <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs space-y-0.5">
            <div className="font-bold text-slate-900">{user.name}</div>
            <div className="font-mono text-[11px] text-slate-600 tabular-nums">
              NIK {user.employeeNik || user.email} | {user.department}
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 bg-[#FEF2F2] border border-red-200 rounded text-xs text-[#991B1B] font-semibold leading-snug">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="new-password" className="font-semibold text-slate-700">
                Kata Sandi Baru *
              </label>
              <button
                type="button"
                onClick={() => setShowPasswords((p) => !p)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                {showPasswords ? 'Sembunyikan' : 'Tampilkan'}
              </button>
            </div>
            <input
              id="new-password"
              type={showPasswords ? 'text' : 'password'}
              required
              minLength={6}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimal 6 karakter"
              className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
            />
          </div>

          <div>
            <label htmlFor="confirm-password" className="block font-semibold text-slate-700 mb-1.5">
              Konfirmasi Kata Sandi Baru *
            </label>
            <input
              id="confirm-password"
              type={showPasswords ? 'text' : 'password'}
              required
              minLength={6}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Ketik ulang kata sandi baru"
              className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[42px] py-2.5 px-4 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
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
  );
}
