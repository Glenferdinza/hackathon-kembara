'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { ModalDialog } from '@/components/ui/ModalDialog';

interface UserAccount {
  id: string;
  name: string;
  email: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | string;
  department: string;
  status: 'AKTIF' | 'NONAKTIF' | string;
  createdAt: string;
  loansHandled: number;
  returnsHandled: number;
}

export default function UsersAccessPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [users, setUsers] = useState<UserAccount[]>([]);
  const [quota, setQuota] = useState<Array<{ role: string; label: string; active: number; limit: number }>>([]);
  const [highestUserNumericId, setHighestUserNumericId] = useState(10002);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formDepartment, setFormDepartment] = useState('Tool Room & Central Warehouse');
  const [formRole, setFormRole] = useState<'SUPER_ADMIN' | 'ADMIN'>('ADMIN');
  const [formStatus, setFormStatus] = useState<'AKTIF' | 'NONAKTIF'>('AKTIF');
  const [formPassword, setFormPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadUsersData = useCallback(async () => {
    const query = new URLSearchParams();
    if (search.trim()) query.set('search', search.trim());
    if (roleFilter) query.set('role', roleFilter);
    if (statusFilter) query.set('status', statusFilter);

    const res = await fetch(`/api/users?${query.toString()}`);
    if (res.ok) {
      const json = await res.json().catch(() => ({}));
      const list = (json.data || []) as UserAccount[];
      setUsers(list);
      if (Array.isArray(json.quota)) setQuota(json.quota);
      const maxNumeric = list.reduce((max, u) => {
        const parsed = parseInt(u.email, 10);
        return !isNaN(parsed) && parsed > max ? parsed : max;
      }, 10002);
      setHighestUserNumericId((prev) => Math.max(prev, maxNumeric));
    } else {
      const json = await res.json().catch(() => ({}));
      showToast(json.error || 'Gagal memuat daftar akun pengguna.', 'error');
    }
  }, [search, roleFilter, statusFilter, showToast]);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    try {
      await loadUsersData();
    } catch {
      showToast('Terjadi kesalahan koneksi saat memuat daftar akun.', 'error');
    } finally {
      setLoading(false);
    }
  }, [loadUsersData, showToast]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      setLoading(true);
      try {
        await loadUsersData();
      } catch {
        if (active) showToast('Terjadi kesalahan koneksi saat memuat daftar akun.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadUsersData, showToast]);

  const getRoleLabel = (role: string) => {
    if (role === 'SUPER_ADMIN') return 'Admin (Pengelola Stok & Akun)';
    if (role === 'ADMIN' || role === 'TOOLMAN') return 'Toolman';
    return role;
  };

  const getRoleScopeSummary = (role: string) => {
    if (role === 'SUPER_ADMIN') {
      return 'Admin: pengelola sirkulasi, persetujuan pengurangan stok, laporan, serta manajemen akun pengguna';
    }
    if (role === 'ADMIN' || role === 'TOOLMAN') {
      return 'Toolman: petugas Tool Room yang menyiapkan fisik barang, scan barcode unit, verifikasi RFID operator, serta memvalidasi transaksi peminjaman dan pengembalian';
    }
    return 'Akses standar';
  };

  const suggestedNextId = String(highestUserNumericId + 1);

  const handleOpenAdd = (defaultRole: 'SUPER_ADMIN' | 'ADMIN' = 'ADMIN') => {
    setEditingUser(null);
    setFormName('');
    setFormEmail(suggestedNextId);
    setFormDepartment(
      defaultRole === 'SUPER_ADMIN' ? 'Manajemen Stok & Sirkulasi' : 'Loket Tool Room'
    );
    setFormRole(defaultRole);
    setFormStatus('AKTIF');
    setFormPassword('');
    setIsModalOpen(true);
  };

  const handleOpenEdit = (u: UserAccount) => {
    setEditingUser(u);
    setFormName(u.name);
    setFormEmail(u.email);
    setFormDepartment(u.department || 'Tool Room & Warehouse');
    setFormRole(u.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN');
    setFormStatus((u.status === 'NONAKTIF' ? 'NONAKTIF' : 'AKTIF') as 'AKTIF' | 'NONAKTIF');
    setFormPassword('');
    setIsModalOpen(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    if (!editingUser && formPassword.trim().length < 6) {
      showToast('Kata sandi minimal harus terdiri dari 6 karakter non-spasi.', 'error');
      return;
    }
    if (editingUser && formPassword.length > 0 && formPassword.trim().length < 6) {
      showToast('Kata sandi baru minimal harus terdiri dari 6 karakter non-spasi.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      if (editingUser) {
        const res = await fetch(`/api/users/${editingUser.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: formName,
            email: formEmail,
            department: formDepartment,
            role: formRole,
            status: formStatus,
            newPassword: formPassword,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(json.error || 'Gagal memperbarui hak akses akun.', 'error');
        } else {
          showToast(`Hak akses akun ${formName} berhasil diperbarui.`, 'info');
          setIsModalOpen(false);
          fetchUsers();
        }
      } else {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: formName,
            email: formEmail,
            department: formDepartment,
            role: formRole,
            status: formStatus,
            password: formPassword,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(json.error || 'Gagal membuat akun baru.', 'error');
        } else {
          showToast(`Akun ${formName} berhasil didaftarkan.`, 'info');
          setIsModalOpen(false);
          fetchUsers();
        }
      }
    } catch {
      showToast('Terjadi gangguan jaringan saat menyimpan akun.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteUser = async (u: UserAccount) => {
    const ok = await confirm({
      title: `Hapus Akun Pengguna ${u.name}`,
      message: `Apakah Anda yakin ingin menghapus akun ${u.name} (ID ${u.email})? Hak akses login akun ini akan langsung dicabut seketika.`,
      confirmText: 'Ya, Cabut & Hapus',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;

    try {
      const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menghapus akun pengguna.', 'error');
      } else {
        showToast(json.message || `Akun ${u.name} berhasil dihapus.`, 'info');
        fetchUsers();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi saat menghapus akun.', 'error');
    }
  };

  return (
    <AppShell>
      <div className="space-y-4 pb-4">
        {/* Header Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-sm sm:text-base lg:text-lg font-semibold font-heading text-slate-900 tracking-tight">
              Manajemen Akun &amp; Hak Akses
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Kelola siapa saja petugas yang diizinkan masuk ke sistem dan batasan menu per akun
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <RefreshButton onRefresh={fetchUsers} loading={loading} />
            <button
              type="button"
              onClick={() => handleOpenAdd('ADMIN')}
              className="min-h-[44px] sm:min-h-[36px] px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
            >
              + Tambah Toolman
            </button>
            <button
              type="button"
              onClick={() => handleOpenAdd('SUPER_ADMIN')}
              className="min-h-[44px] sm:min-h-[36px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
            >
              + Tambah Admin
            </button>
          </div>
        </div>

        {quota.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap gap-x-6 gap-y-1.5 text-xs tabular-nums">
            <span className="font-semibold text-slate-800">Kuota akun aktif</span>
            {quota.map((q) => {
              const full = q.limit > 0 && q.active >= q.limit;
              return (
                <span key={q.role} className="text-slate-700">
                  {q.label}:{' '}
                  <strong className={full ? 'text-[#92400E]' : 'text-slate-900'}>
                    {q.active}
                    {q.limit > 0 ? ` / ${q.limit}` : ''}
                  </strong>
                  {q.limit > 0 ? (full ? ' (penuh)' : '') : ' (tanpa batas)'}
                </span>
              );
            })}
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama pengguna, ID Login angka, atau departemen..."
              className="flex-1 min-h-[44px] sm:min-h-[36px] bg-white border border-slate-300 rounded-md px-3.5 py-1.5 text-xs text-slate-800 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF]"
            />

            <div className="grid grid-cols-1 sm:flex sm:items-center gap-2">
              <div className="w-full sm:w-48 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Role Akses"
                  value={roleFilter}
                  onChange={setRoleFilter}
                  options={[
                    { value: '', label: 'Semua Level Akses' },
                    { value: 'SUPER_ADMIN', label: 'Admin (Pengelola Stok)' },
                    { value: 'ADMIN', label: 'Toolman (Petugas Tool Room)' },
                  ]}
                />
              </div>

              <div className="w-full sm:w-44 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Status Akun"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: '', label: 'Semua Status' },
                    { value: 'AKTIF', label: 'Status Aktif' },
                    { value: 'NONAKTIF', label: 'Akses Dicabut' },
                  ]}
                />
              </div>
            </div>
          </div>

          {/* Users List (Mobile Cards + Desktop Table) */}
          <div className="border-t border-slate-200 -mx-4 -mb-4 overflow-hidden">
            {loading ? (
              <div className="p-3">
                <SkeletonTable rows={4} cols={6} />
              </div>
            ) : users.length === 0 ? (
              <EmptyState
                title="Tidak Ada Akun Pengguna Ditemukan"
                description="Belum ada akun yang sesuai dengan filter pencarian saat ini."
                actionLabel="Reset Filter"
                onAction={() => {
                  setSearch('');
                  setRoleFilter('');
                  setStatusFilter('');
                }}
              />
            ) : (
              <>
                {/* Mobile Cards (< 768px) */}
                <div className="md:hidden divide-y divide-slate-200 bg-white">
                  {users.map((u) => (
                    <div key={u.id} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-slate-900 tabular-nums">{u.email}</div>
                          <div className="text-[13px] font-bold text-slate-900 mt-0.5">{u.name}</div>
                          <div className="text-xs text-slate-600 mt-0.5">
                            {getRoleLabel(u.role)} | {u.department}
                          </div>
                        </div>
                        <span className={`shrink-0 text-xs font-semibold ${u.status === 'AKTIF' ? 'text-[#1E40AF]' : 'text-slate-600'}`}>
                          {u.status === 'AKTIF' ? 'AKTIF' : 'DICABUT'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(u)}
                          className="min-h-[44px] px-3 py-1.5 rounded-md bg-white border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 cursor-pointer transition-colors"
                        >
                          Edit Hak Akses
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(u)}
                          className="min-h-[44px] px-3 py-1.5 rounded-md bg-white border border-red-200 text-[#991B1B] font-semibold text-xs hover:bg-red-50 cursor-pointer transition-colors"
                        >
                          Hapus Akun
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs min-w-[700px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold font-heading uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">ID LOGIN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">NAMA PENGGUNA</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DEPARTEMEN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">HAK AKSES</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS LOGIN</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {users.map((u) => (
                        <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            {u.email}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">
                            {u.name}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                            {u.department}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`font-semibold text-xs ${
                                u.role === 'SUPER_ADMIN' ? 'text-[#1E40AF]' : 'text-slate-800'
                              }`}
                            >
                              {getRoleLabel(u.role)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {u.status === 'AKTIF' ? (
                              <span className="text-xs font-semibold text-[#1E40AF]">
                                AKTIF
                              </span>
                            ) : (
                              <span className="text-xs font-semibold text-slate-600">
                                AKSES DICABUT
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(u)}
                                aria-label="Edit Hak Akses"
                                title="Edit Hak Akses"
                                className="w-8 h-8 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
                                  />
                                </svg>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteUser(u)}
                                aria-label="Hapus Akun"
                                title="Hapus Akun"
                                className="w-8 h-8 rounded border border-slate-300 bg-white text-[#991B1B] hover:bg-red-50 hover:border-[#991B1B] flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                                  />
                                </svg>
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Modal Tambah / Edit Akun Pengguna */}
      <ModalDialog
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingUser ? `Edit Hak Akses (${editingUser.name})` : 'Tambah Akun Pengguna Baru'}
        maxWidthClass="max-w-md"
        preventClose={submitting}
      >
        <form onSubmit={handleSubmitForm} className="p-4 sm:p-5 space-y-3.5 text-xs overflow-y-auto">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nama Lengkap Petugas *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Contoh Budi Hartono"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  ID Login (Angka) *
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  required
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value.replace(/\D/g, ''))}
                  placeholder="Contoh 10004"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 font-mono font-bold tabular-nums text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Departemen / Unit Kerja *
                </label>
                <input
                  type="text"
                  required
                  value={formDepartment}
                  onChange={(e) => setFormDepartment(e.target.value)}
                  placeholder="Contoh Loket Dispatch Tool Room"
                  className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Level Hak Akses (Role) *
                </label>
                <select
                  value={formRole}
                  onChange={(e) =>
                    setFormRole(e.target.value as 'SUPER_ADMIN' | 'ADMIN')
                  }
                  className="w-full bg-white border border-slate-300 text-slate-800 font-semibold rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] cursor-pointer"
                >
                  <option value="ADMIN">Toolman (Petugas Tool Room &amp; Validasi Transaksi)</option>
                  <option value="SUPER_ADMIN">Admin (Pengelola Sirkulasi, Stok &amp; Akun)</option>
                </select>
              </div>

              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600">
                {getRoleScopeSummary(formRole)}
              </div>

              {editingUser && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Status Akun
                  </label>
                  <select
                    value={formStatus}
                    onChange={(e) =>
                      setFormStatus(e.target.value as 'AKTIF' | 'NONAKTIF')
                    }
                    className="w-full bg-white border border-slate-300 text-slate-800 font-semibold rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] cursor-pointer"
                  >
                    <option value="AKTIF">AKTIF (Dapat Masuk Sistem)</option>
                    <option value="NONAKTIF">NONAKTIF (Akses Dibekukan)</option>
                  </select>
                </div>
              )}

              <PasswordInput
                key={editingUser?.id || 'new-user'}
                id="user-account-password"
                label={editingUser ? 'Ganti Kata Sandi Baru (Kosongkan jika tetap)' : 'Kata Sandi Login *'}
                value={formPassword}
                onChange={setFormPassword}
                placeholder={editingUser ? 'Minimal 6 karakter untuk reset sandi' : 'Minimal 6 karakter'}
                required={!editingUser}
                minLength={6}
                autoComplete="new-password"
                className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                labelClassName="font-semibold text-slate-700"
              />

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 disabled:bg-slate-300 rounded transition-colors cursor-pointer"
                >
                  {submitting
                    ? 'Menyimpan...'
                    : editingUser
                    ? 'Simpan Perubahan Akses'
                    : 'Daftarkan Akun'}
                </button>
              </div>
            </form>
      </ModalDialog>
    </AppShell>
  );
}

