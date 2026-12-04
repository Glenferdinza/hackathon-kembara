'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, BookOpen, ChevronDown, Clock, Info, KeyRound, LogOut, Search, X } from 'lucide-react';
import {
  SUMMARY_REFRESH_EVENT,
  fetchHeaderSummary,
  fetchOperatorSummary,
  invalidateAuthSessionCache,
  invalidateDashboardSummaryCache,
  invalidateOperatorSummaryCache,
  invalidateWaitingRequestsCountCache,
} from '@/lib/dashboard-client';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { PushNotificationControl } from '@/components/pwa/PushNotificationControl';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { ItemImageField } from '@/components/ui/ItemImageField';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { unsubscribeCurrentPushDevice } from '@/lib/push-client';

function buildNotifStorageKey(prefix: string, scopeKey?: string): string {
  const clean = (scopeKey || 'anon').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${prefix}::${clean}`;
}

function loadReadNotifIds(scopeKey?: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(buildNotifStorageKey('ypti_read_notif_ids', scopeKey));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveReadNotifIds(ids: Set<string>, scopeKey?: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      buildNotifStorageKey('ypti_read_notif_ids', scopeKey),
      JSON.stringify(Array.from(ids).slice(-100))
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadDismissedNotifKeys(scopeKey?: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(buildNotifStorageKey('ypti_dismissed_notif_keys', scopeKey));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveDismissedNotifKeys(keys: Set<string>, scopeKey?: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      buildNotifStorageKey('ypti_dismissed_notif_keys', scopeKey),
      JSON.stringify(Array.from(keys).slice(-150))
    );
  } catch {
    // ignore storage quota errors
  }
}

interface HeaderUserSummary {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  employeeId?: string | null;
  employeeNik?: string | null;
  avatarUpdatedAt?: string | null;
}

interface HeaderProps {
  onToggleSidebar: () => void;
  userId?: string;
  userName?: string;
  userRole?: string;
  userIdCode?: string;
  userDepartment?: string;
  employeeNik?: string | null;
  avatarUpdatedAt?: string | null;
  onUserUpdated?: (user: HeaderUserSummary) => void;
}

interface NotificationItem {
  id: string;
  dismissKey: string;
  title: string;
  message: string;
  type: string;
  urgent: boolean;
  isRead: boolean;
  link?: string;
  createdAt: string;
}

interface SearchToolItem {
  id: string;
  code: string;
  name: string;
  location: string;
  availableStock: number;
  unit: string;
}

interface SearchInventoryItem {
  id: string;
  code: string;
  name: string;
  brand?: string | null;
  location: string;
  availableStock: number;
  unit: string;
}

interface SearchEmployeeItem {
  id: string;
  nik: string;
  name: string;
  department: string;
  shift?: string | null;
}

interface SearchLoanItem {
  id: string;
  transactionNumber: string;
  status: string;
  employee?: {
    nik: string;
    name: string;
    department: string;
  };
}

interface FlatSuggestion {
  id: string;
  category: 'MENU' | 'TOOL' | 'INVENTORY' | 'EMPLOYEE' | 'LOAN';
  code?: string;
  title: string;
  subtitle: string;
  meta: string;
  href: string;
  searchQuery?: string;
}

const MENU_SUGGESTIONS = [
  {
    id: 'menu-home',
    title: 'Beranda',
    subtitle: 'Ringkasan metrik operasional, grafik stok, dan antrean prioritas',
    keywords: 'beranda dashboard home grafik ringkasan utama stok',
    href: '/',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-loans',
    title: 'Peminjaman',
    subtitle: 'Formulir peminjaman cepat barcode scanner untuk tool dan inventaris',
    keywords: 'peminjaman pinjam loket dispatch barcode keranjang form baru',
    href: '/loans',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-returns',
    title: 'Pengembalian',
    subtitle: 'Inspeksi fisik pengembalian barang kondisi baik, aus, atau rusak',
    keywords: 'pengembalian kembali return verifikasi inspeksi fisik selesai',
    href: '/returns',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-monitoring',
    title: 'Monitoring Keterlambatan',
    subtitle: 'Pantau pinjaman lewat tenggat waktu dan kirim pengingat WhatsApp',
    keywords: 'monitoring keterlambatan terlambat overdue jatuh tempo whatsapp wa pengingat',
    href: '/monitoring',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-tool',
    title: 'Data Tool',
    subtitle: 'Katalog perkakas mesin CNC, endmill, collet, boring bar, dan lokasi rak',
    keywords: 'master data tool perkakas mesin endmill arbor collet katalog alat',
    href: '/master-tool',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-inventory',
    title: 'Data Inventaris',
    subtitle: 'Katalog aset pabrik, alat ukur digital, scanner, dan nomor seri',
    keywords: 'master data inventaris inventory aset barang elektronik caliper ukur serial',
    href: '/master-inventory',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-locations',
    title: 'Manajemen Lokasi',
    subtitle: 'Browse folder Ruang, Lemari, Rak kosong, unbind, dan zona Stok Baru vs Regrind',
    keywords: 'lokasi rak laci lemari ruang folder regrind unbind penyimpanan',
    href: '/locations',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-employees',
    title: 'Data Karyawan',
    subtitle: 'Daftar NIK peminjam, departemen, shift kerja, dan cetak kartu ID',
    keywords: 'data anggota karyawan pekerja peminjam nik kartu id barcode',
    href: '/employees',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-history',
    title: 'Riwayat & Laporan',
    subtitle: 'Log ketertelusuran transaksi, frekuensi pemakaian, dan servis regrind',
    keywords: 'riwayat histori laporan audit log servis regrind perawatan umur pakai',
    href: '/history',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-users',
    title: 'Manajemen Akun',
    subtitle: 'Kelola ID login angka, kata sandi, dan hak akses menu petugas',
    keywords: 'manajemen akun user pengguna login hak akses admin operator supervisor password',
    href: '/users',
    roles: ['SUPER_ADMIN'],
  },
  {
    id: 'menu-requests',
    title: 'Antrean Request Pinjam',
    subtitle: 'Proses pengajuan pinjam dari operator dan scan barcode unit tool',
    keywords: 'request pinjam antrean operator scan barcode qr siapkan',
    href: '/requests',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-scan-tool',
    title: 'Cek Barcode & Umur Tool',
    subtitle: 'Pindai stiker barcode wadah tool untuk cek sisa umur pakai dan pemegang',
    keywords: 'scan barcode stiker cek umur pakai tool life unit qr',
    href: '/scan-tool',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-operator-home',
    title: 'Beranda Operator',
    subtitle: '3 menu utama operator: Peminjaman, Pengembalian, dan Pergantian Shift',
    keywords: 'operator dasbor beranda pinjaman pengembalian oper shift',
    href: '/operator',
    roles: ['OPERATOR'],
  },
  {
    id: 'menu-operator-req',
    title: '1. Peminjaman Alat',
    subtitle: 'Ajukan permintaan peminjaman perkakas dan inventaris ke Tool Room',
    keywords: 'request pinjam peminjaman ajukan perkakas operator',
    href: '/operator/request',
    roles: ['OPERATOR'],
  },
  {
    id: 'menu-operator-return',
    title: '2. Pengembalian Alat',
    subtitle: 'Catat jam pemakaian riil dan ajukan pengembalian alat ke loket Tool Room',
    keywords: 'pengembalian kembali return jam mulai selesai operator',
    href: '/operator/return',
    roles: ['OPERATOR'],
  },
  {
    id: 'menu-operator-handover',
    title: '3. Pergantian Shift',
    subtitle: 'Catat jam pemakaian riil dan oper tanggung jawab alat ke shift berikutnya',
    keywords: 'pengalihan handover pergantian shift 2 alih pinjam jam pakai',
    href: '/operator/handover',
    roles: ['OPERATOR'],
  },
  {
    id: 'menu-help',
    title: 'Panduan Sistem',
    subtitle: 'Dokumentasi tata cara penggunaan sistem Tool Room PT YPTI',
    keywords: 'panduan bantuan sop cara pakai manual aturan',
    href: '/help',
    roles: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  },
  {
    id: 'menu-download-admin',
    title: 'Unduh Aplikasi Admin (.exe & PWA)',
    subtitle: 'Installer Windows .exe untuk PC loket dan Web App Admin untuk HP/tablet',
    keywords: 'download unduh exe desktop installer windows pwa aplikasi admin',
    href: '/download/admin',
    roles: ['SUPER_ADMIN', 'ADMIN'],
  },
  {
    id: 'menu-download-operator',
    title: 'Pasang Web App Portal Operator (PWA)',
    subtitle: 'Instalasi cepat aplikasi mobile Portal Operator ke layar utama HP/tablet',
    keywords: 'download unduh pwa aplikasi mobile operator android ios',
    href: '/download',
    roles: ['OPERATOR'],
  },
];

export function Header({
  onToggleSidebar,
  userId,
  userName,
  userRole,
  userIdCode,
  userDepartment,
  employeeNik,
  avatarUpdatedAt,
  onUserUpdated,
}: HeaderProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [showNotifications, setShowNotifications] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [avatarImageData, setAvatarImageData] = useState<string | null | undefined>(undefined);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(() => new Set());

  // Global search state + live autocomplete recommendations
  const [globalSearch, setGlobalSearch] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [isSearchingApi, setIsSearchingApi] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [apiResults, setApiResults] = useState<{
    tools: SearchToolItem[];
    inventories: SearchInventoryItem[];
    employees: SearchEmployeeItem[];
    loans: SearchLoanItem[];
  }>({
    tools: [],
    inventories: [],
    employees: [],
    loans: [],
  });

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const notificationsContainerRef = useRef<HTMLDivElement>(null);
  const accountContainerRef = useRef<HTMLDivElement>(null);

  const effectiveRole = userRole || '';
  const notifScopeKey = userIdCode || userName || effectiveRole || 'anon';
  const displayName = userName || 'Pengguna';
  const displayRole =
    effectiveRole === 'SUPER_ADMIN'
      ? 'Admin'
      : effectiveRole === 'OPERATOR'
      ? 'Operator'
      : effectiveRole === 'ADMIN' || effectiveRole === 'TOOLMAN'
      ? 'Toolman'
      : 'Memuat Peran';
  const initials = displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  // Close search, notifications & account popovers when clicking outside or pressing Escape
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setIsSearchOpen(false);
        setMobileSearchOpen(false);
      }
      if (
        notificationsContainerRef.current &&
        !notificationsContainerRef.current.contains(e.target as Node)
      ) {
        setShowNotifications(false);
      }
      if (
        accountContainerRef.current &&
        !accountContainerRef.current.contains(e.target as Node)
      ) {
        setShowAccountMenu(false);
      }
    };
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsSearchOpen(false);
        setMobileSearchOpen(false);
        setShowNotifications(false);
        setShowAccountMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscapeKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, []);

  const currentAvatarUrl =
    avatarUpdatedAt && userId
      ? `/api/auth/avatar?userId=${encodeURIComponent(userId)}&v=${encodeURIComponent(avatarUpdatedAt)}`
      : null;

  const openProfileModal = () => {
    setShowAccountMenu(false);
    setProfileName(displayName);
    setAvatarImageData(undefined);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setProfileError('');
    setShowProfileModal(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError('');

    const trimmedName = profileName.trim();
    const wantsNameChange = effectiveRole !== 'OPERATOR' && trimmedName !== displayName;
    const wantsPasswordChange = newPassword.length > 0;
    const wantsAvatarChange = avatarImageData !== undefined;

    if (effectiveRole !== 'OPERATOR' && trimmedName.length < 2) {
      setProfileError('Nama tampilan minimal terdiri dari 2 karakter.');
      return;
    }

    if (wantsPasswordChange) {
      if (!currentPassword) {
        setProfileError('Masukkan kata sandi saat ini untuk verifikasi.');
        return;
      }
      if (newPassword.length < 6) {
        setProfileError('Kata sandi baru minimal terdiri dari 6 karakter.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setProfileError('Konfirmasi kata sandi baru tidak cocok.');
        return;
      }
    }

    if (!wantsNameChange && !wantsPasswordChange && !wantsAvatarChange) {
      setProfileError('Belum ada perubahan foto profil, nama, atau kata sandi untuk disimpan.');
      return;
    }

    setSavingProfile(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: wantsNameChange ? trimmedName : undefined,
          currentPassword: wantsPasswordChange ? currentPassword : undefined,
          newPassword: wantsPasswordChange ? newPassword : undefined,
          imageData: wantsAvatarChange ? avatarImageData : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setProfileError(json.error || 'Gagal menyimpan perubahan akun.');
        return;
      }
      if (json.user && onUserUpdated) {
        invalidateAuthSessionCache();
        onUserUpdated(json.user);
      }
      setShowProfileModal(false);
      showToast('Pengaturan akun berhasil diperbarui.', 'success');
    } catch {
      setProfileError('Terjadi kesalahan jaringan saat memperbarui akun.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleHeaderLogout = async () => {
    setShowAccountMenu(false);
    const ok = await confirm({
      title: 'Konfirmasi Keluar Sistem',
      message: 'Apakah Anda yakin ingin mengakhiri sesi akses pada perangkat ini?',
      confirmText: 'Keluar Sistem',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;
    const logoutDest =
      effectiveRole === 'OPERATOR' ? '/login?mode=operator' : '/login?mode=admin';
    try {
      const res = await fetch('/api/auth', { method: 'DELETE' });
      if (!res.ok) {
        showToast('Gagal mengakhiri sesi di server. Silakan coba lagi.', 'error');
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
      router.push(logoutDest);
      router.refresh();
    } catch {
      showToast('Koneksi terputus saat keluar sistem. Sesi masih terjaga.', 'error');
    }
  };

  // Debounced live search fetch from /api/search (Admin & Super Admin)
  useEffect(() => {
    if (!isSearchOpen || effectiveRole === 'OPERATOR') return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setIsSearchingApi(true);
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(globalSearch.trim())}`,
          { signal: controller.signal }
        );
        if (res.ok) {
          const data = await res.json();
          setApiResults({
            tools: data.tools || [],
            inventories: data.inventories || [],
            employees: data.employees || [],
            loans: data.loans || [],
          });
        }
      } catch {
        // Ignore abort errors
      } finally {
        setIsSearchingApi(false);
      }
    }, 140);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [globalSearch, isSearchOpen, effectiveRole]);

  // Build unified flat list of recommendations for rendering & keyboard navigation
  const flatSuggestions = useMemo<FlatSuggestion[]>(() => {
    const q = globalSearch.trim().toLowerCase();
    const list: FlatSuggestion[] = [];

    // 1. Matching menu items allowed for current role
    const allowedMenus = MENU_SUGGESTIONS.filter((m) =>
      m.roles.includes(effectiveRole)
    );
    const matchedMenus = q
      ? allowedMenus.filter(
          (m) =>
            m.title.toLowerCase().includes(q) ||
            m.subtitle.toLowerCase().includes(q) ||
            m.keywords.toLowerCase().includes(q)
        )
      : allowedMenus.slice(0, 3);

    for (const m of matchedMenus.slice(0, 4)) {
      list.push({
        id: m.id,
        category: 'MENU',
        title: m.title,
        subtitle: m.subtitle,
        meta: 'Buka',
        href: m.href,
      });
    }

    // 2. Matching Tools
    for (const t of apiResults.tools) {
      list.push({
        id: `tool-${t.id}`,
        category: 'TOOL',
        code: t.code,
        title: t.name,
        subtitle: `Lokasi ${t.location}`,
        meta: `${t.availableStock} ${t.unit}`,
        href: `/master-tool?search=${encodeURIComponent(t.code)}`,
        searchQuery: t.code,
      });
    }

    // 3. Matching Inventories
    for (const inv of apiResults.inventories) {
      list.push({
        id: `inv-${inv.id}`,
        category: 'INVENTORY',
        code: inv.code,
        title: inv.name,
        subtitle: `${inv.brand ? `${inv.brand} · ` : ''}Lokasi ${inv.location}`,
        meta: `${inv.availableStock} ${inv.unit}`,
        href: `/master-inventory?search=${encodeURIComponent(inv.code)}`,
        searchQuery: inv.code,
      });
    }

    // 4. Matching Employees
    for (const emp of apiResults.employees) {
        list.push({
          id: `emp-${emp.id}`,
          category: 'EMPLOYEE',
          code: emp.nik,
          title: emp.name,
          subtitle: `${emp.department}${emp.shift ? ` · ${emp.shift}` : ''}`,
          meta: 'Karyawan',
          href: `/employees?search=${encodeURIComponent(emp.nik)}`,
          searchQuery: emp.nik,
        });
      }

    // 5. Matching Active Loans
    for (const ln of apiResults.loans) {
      list.push({
        id: `loan-${ln.id}`,
        category: 'LOAN',
        code: ln.transactionNumber,
        title: ln.employee?.name || 'Peminjam',
        subtitle: `${ln.employee?.nik || ''} ${ln.employee?.department ? `· ${ln.employee.department}` : ''}`,
        meta: ln.status === 'TERLAMBAT' ? 'Terlambat' : 'Dipinjam',
        href: `/returns?tx=${encodeURIComponent(ln.transactionNumber)}`,
        searchQuery: ln.transactionNumber,
      });
    }

    return list;
  }, [globalSearch, apiResults, effectiveRole]);

  const navigateToSuggestion = (item: FlatSuggestion) => {
    setIsSearchOpen(false);
    setMobileSearchOpen(false);
    if (item.searchQuery) {
      window.dispatchEvent(
        new CustomEvent('ypti-global-search', {
          detail: { search: item.searchQuery },
        })
      );
    }
    router.push(item.href);
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeIndex >= 0 && activeIndex < flatSuggestions.length) {
      navigateToSuggestion(flatSuggestions[activeIndex]);
      return;
    }

    const q = globalSearch.trim();
    if (!q) return;

    if (flatSuggestions.length > 0) {
      navigateToSuggestion(flatSuggestions[0]);
      return;
    }

    setIsSearchOpen(false);
    setMobileSearchOpen(false);
    if (effectiveRole === 'OPERATOR') {
      router.push(`/operator/request?search=${encodeURIComponent(q)}`);
      return;
    }

    const upper = q.toUpperCase();
    window.dispatchEvent(
      new CustomEvent('ypti-global-search', { detail: { search: q } })
    );
    if (upper.startsWith('TRX-') || upper.startsWith('LOAN-')) {
      router.push(`/returns?tx=${encodeURIComponent(upper)}`);
    } else if (upper.startsWith('EMP-')) {
      router.push(`/employees?search=${encodeURIComponent(upper)}`);
    } else if (upper.startsWith('INV-') || q.toLowerCase().includes('inventaris')) {
      router.push(`/master-inventory?search=${encodeURIComponent(q.toLowerCase() === 'inventaris' ? '' : q)}`);
    } else {
      router.push(`/master-tool?search=${encodeURIComponent(q)}`);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isSearchOpen) {
      if (e.key === 'ArrowDown') {
        setIsSearchOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) =>
        flatSuggestions.length === 0 ? -1 : (prev + 1) % flatSuggestions.length
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        flatSuggestions.length === 0
          ? -1
          : (prev - 1 + flatSuggestions.length) % flatSuggestions.length
      );
    } else if (e.key === 'Escape') {
      setIsSearchOpen(false);
    setMobileSearchOpen(false);
      setActiveIndex(-1);
    }
  };

  useEffect(() => {
    let active = true;
    const fetchNotifs = async (forceRefresh = false) => {
      if (!effectiveRole) return;
      try {
        const readIds = loadReadNotifIds(notifScopeKey);
        const storedDismissed = loadDismissedNotifKeys(notifScopeKey);

        if (effectiveRole === 'OPERATOR') {
          const data = await fetchOperatorSummary<{
            incomingHandovers?: Array<{ id: string; handoverNumber: string; fromEmployee?: { name?: string }; toolUnit?: { unitCode?: string } }>;
            readyRequests?: Array<{ id: string; requestNumber: string }>;
            criticalLifeCount?: number;
            recentNotifications?: Array<{ id: string; title: string; message: string; type: string; link?: string | null; createdAt: string }>;
          }>({ forceRefresh });
          if (data && active) {
            const items: NotificationItem[] = [];
            (data.incomingHandovers || []).forEach((h) => {
              const id = `hov-${h.id}`;
              items.push({
                id,
                dismissKey: id,
                title: `Menunggu Terima Shift (${h.handoverNumber})`,
                message: `Pengalihan dari ${h.fromEmployee?.name || 'Operator'} untuk unit ${h.toolUnit?.unitCode || 'Tool'}`,
                type: 'DANGER',
                urgent: true,
                isRead: readIds.has(id),
                link: '/operator',
                createdAt: new Date().toISOString(),
              });
            });
            (data.readyRequests || []).forEach((r) => {
              const id = `req-${r.id}`;
              items.push({
                id,
                dismissKey: id,
                title: `Barang Siap Diambil (${r.requestNumber})`,
                message: 'Toolman telah memindai unit perkakas. Cek dan klik Terima.',
                type: 'DANGER',
                urgent: true,
                isRead: readIds.has(id),
                link: '/operator',
                createdAt: new Date().toISOString(),
              });
            });
            if (typeof data.criticalLifeCount === 'number' && data.criticalLifeCount > 0) {
              const id = `op-crit-${data.criticalLifeCount}`;
              items.push({
                id,
                dismissKey: id,
                title: `Umur Pakai Kritis (${data.criticalLifeCount} unit)`,
                message: 'Perkakas yang Anda pegang mendekati batas umur pakai. Segera kembalikan ke Tool Room.',
                type: 'DANGER',
                urgent: true,
                isRead: readIds.has(id),
                link: '/operator',
                createdAt: new Date().toISOString(),
              });
            }
            (data.recentNotifications || []).forEach((rn) => {
              const lowerTitle = rn.title.toLowerCase();
              if (
                lowerTitle.includes('waiting list pengalihan shift') ||
                lowerTitle.includes('barang siap diambil') ||
                lowerTitle.includes('peringatan umur pakai kritis')
              ) {
                return;
              }
              const id = `op-db-${rn.id}`;
              items.push({
                id,
                dismissKey: id,
                title: rn.title,
                message: rn.message,
                type: rn.type || 'INFO',
                urgent: false,
                isRead: readIds.has(id),
                link: rn.link || '/operator',
                createdAt: rn.createdAt,
              });
            });
            setDismissedKeys(storedDismissed);
            setNotifications(items);
          }
          return;
        }

        const data = await fetchHeaderSummary(forceRefresh);
        if (data && active) {
          const items: NotificationItem[] = (data.actionItems || []).map((item) => {
            const id = `notif-${item.id}`;
            const isUrgent = Boolean(item.urgent ?? item.type === 'DANGER');
            return {
              id,
              dismissKey: item.dismissKey || id,
              title: item.title,
              message: item.description,
              type: item.type,
              urgent: isUrgent,
              isRead: readIds.has(id),
              link: item.link,
              createdAt: new Date().toISOString(),
            };
          });

          // Include recent non-urgent admin event notifications so they can be inspected and dismissed cleanly
          (data.notifications || []).slice(0, 5).forEach((dn) => {
            const lowerTitle = dn.title.toLowerCase();
            if (
              lowerTitle.includes('transaksi terlambat') ||
              lowerTitle.includes('request pinjam baru') ||
              lowerTitle.includes('umur pakai kritis') ||
              lowerTitle.includes('umur pakai mendekati habis') ||
              lowerTitle.includes('pengembalian operator menunggu verifikasi')
            ) {
              return;
            }
            const id = `db-${dn.id}`;
            items.push({
              id,
              dismissKey: id,
              title: dn.title,
              message: dn.message,
              type: dn.type || 'INFO',
              urgent: false,
              isRead: readIds.has(id),
              link: dn.link || '/',
              createdAt: dn.createdAt,
            });
          });

          setDismissedKeys(storedDismissed);
          setNotifications(items);
        }
      } catch {
        // silent fallback
      }
    };

    void fetchNotifs(false);
    const onRefresh = () => {
      void fetchNotifs(false);
    };
    window.addEventListener(SUMMARY_REFRESH_EVENT, onRefresh);
    return () => {
      active = false;
      window.removeEventListener(SUMMARY_REFRESH_EVENT, onRefresh);
    };
  }, [effectiveRole, notifScopeKey, pathname]);

  const markNotifRead = (id: string) => {
    const nextRead = loadReadNotifIds(notifScopeKey);
    nextRead.add(id);
    saveReadNotifIds(nextRead, notifScopeKey);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
  };

  const dismissNotif = (dismissKey: string, id: string) => {
    const nextDismissed = loadDismissedNotifKeys(notifScopeKey);
    nextDismissed.add(dismissKey);
    saveDismissedNotifKeys(nextDismissed, notifScopeKey);
    setDismissedKeys(nextDismissed);

    const nextRead = loadReadNotifIds(notifScopeKey);
    nextRead.add(id);
    saveReadNotifIds(nextRead, notifScopeKey);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
  };

  const visibleNotifications = useMemo(
    () => notifications.filter((n) => n.urgent || !dismissedKeys.has(n.dismissKey)),
    [notifications, dismissedKeys]
  );

  const dismissAllNonUrgent = () => {
    const nextDismissed = loadDismissedNotifKeys(notifScopeKey);
    const nextRead = loadReadNotifIds(notifScopeKey);
    visibleNotifications.forEach((n) => {
      if (!n.urgent) {
        nextDismissed.add(n.dismissKey);
        nextRead.add(n.id);
      }
    });
    saveDismissedNotifKeys(nextDismissed, notifScopeKey);
    saveReadNotifIds(nextRead, notifScopeKey);
    setDismissedKeys(nextDismissed);
    setNotifications((prev) => prev.map((n) => (!n.urgent ? { ...n, isRead: true } : n)));
  };

  const getBreadcrumbs = () => {
    switch (pathname) {
      case '/':
        return { parent: 'PT YPTI', current: 'Beranda' };
      case '/operator':
        return { parent: 'Portal Operator', current: 'Dasbor Operator' };
      case '/operator/login':
        return { parent: 'Portal Operator', current: 'Masuk Operator' };
      case '/operator/change-password':
        return { parent: 'Portal Operator', current: 'Buat Kata Sandi Baru' };
      case '/operator/request':
        return { parent: 'Portal Operator', current: 'Request Pinjam Tool' };
      case '/operator/return':
        return { parent: 'Portal Operator', current: 'Pengembalian Alat' };
      case '/operator/handover':
        return { parent: 'Portal Operator', current: 'Pengalihan Shift' };
      case '/requests':
        return { parent: 'Operasional', current: 'Antrean Request Pinjam' };
      case '/scan-tool':
        return { parent: 'Menu Utama', current: 'Cek Barcode & Umur Tool' };
      case '/master-tool':
        return { parent: 'Data Master', current: 'Data Tool' };
      case '/master-inventory':
        return { parent: 'Data Master', current: 'Data Inventaris' };
      case '/employees':
        return { parent: 'Data Master', current: 'Data Karyawan' };
      case '/loans':
        return { parent: 'Operasional', current: 'Peminjaman' };
      case '/returns':
        return { parent: 'Operasional', current: 'Pengembalian' };
      case '/monitoring':
        return { parent: 'Kontrol', current: 'Monitoring Keterlambatan' };
      case '/history':
        return { parent: 'Audit & Ketertelusuran', current: 'Riwayat & Laporan' };
      case '/users':
        return { parent: 'Kontrol & Audit', current: 'Manajemen Akun' };
      case '/help':
        return { parent: 'Panduan', current: 'Panduan Sistem' };
      case '/download':
        return { parent: 'Aplikasi', current: 'Unduh Desktop & PWA' };
      case '/download/admin':
        return { parent: 'Aplikasi', current: 'Distribusi Aplikasi Admin' };
      default:
        return { parent: 'PT YPTI', current: 'Beranda' };
    }
  };

  const breadcrumbs = getBreadcrumbs();
  const urgentCount = visibleNotifications.filter((n) => n.urgent).length;
  const dismissibleCount = visibleNotifications.filter((n) => !n.urgent).length;
  const unreadCount = visibleNotifications.filter((n) => n.urgent || !n.isRead).length;

  const getCategoryHeading = (cat: FlatSuggestion['category']) => {
    switch (cat) {
      case 'MENU':
        return 'Halaman & Fitur';
      case 'TOOL':
        return 'Data Tool';
      case 'INVENTORY':
        return 'Data Inventaris';
      case 'EMPLOYEE':
        return 'Data Karyawan';
      case 'LOAN':
        return 'Transaksi Aktif';
    }
  };

  return (
    <header className="sticky top-0 z-20 h-14 sm:h-16 bg-white border-b border-[#E2E8F0] px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 print:hidden">
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          id="sidebar-toggle-btn"
          type="button"
          onClick={onToggleSidebar}
          className="hidden lg:flex p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors border border-slate-200 items-center justify-center shrink-0 cursor-pointer"
          aria-label="Toggle navigasi menu"
          title="Buka / Tutup Menu"
        >
          <svg className="w-5 h-5 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>

        <div className="block text-sm lg:text-base font-heading font-semibold text-slate-900 tracking-tight leading-tight whitespace-nowrap truncate">
          {breadcrumbs.current}
        </div>
      </div>

      {/* Responsive Global Search with Live Recommendations Dropdown (Admin / Super Admin) */}
      {effectiveRole !== 'OPERATOR' ? (
        <div
          ref={searchContainerRef}
          className={
            mobileSearchOpen
              ? 'fixed sm:static top-0 inset-x-0 z-30 h-14 sm:h-auto px-3 sm:px-0 bg-white sm:bg-transparent border-b sm:border-b-0 border-slate-200 flex items-center gap-2 sm:block sm:relative sm:flex-1 sm:min-w-0 sm:max-w-lg sm:mx-4'
              : 'hidden sm:block relative flex-1 min-w-0 max-w-lg sm:mx-4'
          }
        >
          <form onSubmit={handleGlobalSearchSubmit} className="relative flex items-center flex-1 w-full">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 pointer-events-none" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={globalSearch}
              onFocus={() => setIsSearchOpen(true)}
              onChange={(e) => {
                setGlobalSearch(e.target.value);
                setIsSearchOpen(true);
                setActiveIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setMobileSearchOpen(false);
                }
                handleSearchKeyDown(e);
              }}
              placeholder="Cari kode, NIK, menu..."
              aria-label="Pencarian cepat global"
              className="w-full min-h-[40px] sm:min-h-0 bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-9 py-1.5 text-xs text-slate-900 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF] focus:bg-white transition-colors"
            />
            {globalSearch && (
              <button
                type="button"
                onClick={() => {
                  setGlobalSearch('');
                  setActiveIndex(-1);
                  searchInputRef.current?.focus();
                }}
                aria-label="Bersihkan kata kunci"
                className="absolute right-0.5 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-600 hover:text-slate-900 text-sm font-semibold cursor-pointer"
              >
                &times;
              </button>
            )}
          </form>

          {mobileSearchOpen && (
            <button
              type="button"
              onClick={() => {
                setMobileSearchOpen(false);
                setIsSearchOpen(false);
    setMobileSearchOpen(false);
              }}
              aria-label="Tutup pencarian"
              className="sm:hidden min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          )}

          {/* Live Recommendation Dropdown Panel */}
          {isSearchOpen && (
            <div className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-0 top-14 sm:top-full sm:mt-1.5 bg-white border border-slate-200 rounded-xl shadow-lg z-50 max-h-[70vh] overflow-y-auto divide-y divide-slate-100">
              <div className="px-3.5 py-2 bg-slate-50/80 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-medium text-slate-700">
                  {globalSearch.trim()
                    ? `Hasil pencarian "${globalSearch.trim()}"`
                    : 'Akses Cepat & Rekomendasi'}
                </span>
                <span className="text-[11px] text-slate-600 tabular-nums">
                  {isSearchingApi ? 'Memuat...' : `${flatSuggestions.length} saran`}
                </span>
              </div>

              {flatSuggestions.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">
                  Tidak ada saran untuk <span className="font-medium text-slate-800">&ldquo;{globalSearch}&rdquo;</span>. Tekan Enter untuk mencari di katalog.
                </div>
              ) : (
                <div className="py-1">
                  {flatSuggestions.map((item, idx) => {
                    const prevCategory = idx > 0 ? flatSuggestions[idx - 1].category : null;
                    const showCategoryHeader = item.category !== prevCategory;
                    const isHighlighted = idx === activeIndex;

                    return (
                      <React.Fragment key={item.id}>
                        {showCategoryHeader && (
                          <div className="px-3.5 pt-2.5 pb-1 text-[11px] font-semibold text-slate-600 bg-white">
                            {getCategoryHeading(item.category)}
                          </div>
                        )}
                        <button
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => {
                            setMobileSearchOpen(false);
                            navigateToSuggestion(item);
                          }}
                          className={`w-full text-left px-3.5 py-2 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                            isHighlighted ? 'bg-slate-100/80' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-xs truncate">
                              {item.code && (
                                <span className="font-semibold text-[#1E40AF] tabular-nums shrink-0">
                                  {item.code}
                                </span>
                              )}
                              <span className="font-medium text-slate-800 truncate">
                                {item.title}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 truncate mt-0.5 font-normal">
                              {item.subtitle}
                            </div>
                          </div>
                          <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap shrink-0 tabular-nums">
                            {item.meta} &rarr;
                          </span>
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1" />
      )}

      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <Link
          href="/help"
          aria-label="Buku Manual & Panduan Pengguna"
          title="Buku Manual & Panduan Pengguna"
          className={`inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
            pathname === '/help'
              ? 'bg-[#EFF6FF] text-[#1E40AF] border-blue-200'
              : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100 hover:text-[#1E40AF]'
          }`}
        >
          <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Buku Manual</span>
        </Link>
        {effectiveRole !== 'OPERATOR' && (
          <button
            type="button"
            onClick={() => {
              setShowNotifications(false);
              setShowAccountMenu(false);
              setMobileSearchOpen(true);
              setIsSearchOpen(true);
              window.setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
            aria-label="Cari cepat"
            title="Cari cepat"
            className="sm:hidden min-w-[40px] min-h-[40px] flex items-center justify-center p-2 text-slate-600 hover:text-slate-900 bg-slate-100/90 hover:bg-slate-200/80 rounded-full transition-colors cursor-pointer"
          >
            <Search className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
        <div ref={notificationsContainerRef} className="relative">
          <button
            onClick={() => {
              setShowAccountMenu(false);
              setShowNotifications((prev) => !prev);
            }}
            className="relative min-w-[40px] min-h-[40px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center p-2 text-slate-600 hover:text-slate-900 bg-slate-100/90 hover:bg-slate-200/80 rounded-full transition-colors cursor-pointer"
            aria-label="Lihat notifikasi"
            title="Pemberitahuan Sistem"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
              />
            </svg>
            {unreadCount > 0 && (
              <span
                className={`absolute top-1 right-1 flex items-center justify-center min-w-[16px] h-4 px-1 text-[10px] font-semibold text-white rounded-full ring-2 ring-white tabular-nums ${
                  urgentCount > 0 ? 'bg-[#991B1B]' : 'bg-[#1E40AF]'
                }`}
              >
                {unreadCount}
              </span>
            )}
          </button>

          {showNotifications && (
            <div className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-14 sm:top-full sm:mt-2 sm:w-96 bg-white border border-slate-200 rounded-xl shadow-lg py-2 z-50 animate-in fade-in zoom-in-95 duration-150 overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
                <span className="text-xs font-heading font-semibold text-slate-800">Pemberitahuan Sistem</span>
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] text-slate-600 font-medium tabular-nums">
                    {urgentCount > 0 ? `${urgentCount} wajib` : `${unreadCount} baru`}
                  </span>
                  {dismissibleCount > 0 && (
                    <button
                      type="button"
                      onClick={dismissAllNonUrgent}
                      className="text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                    >
                      Bersihkan info
                    </button>
                  )}
                </div>
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                {visibleNotifications.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500">
                    Tidak ada notifikasi aktif saat ini.
                  </div>
                ) : (
                  visibleNotifications.map((n) => (
                    <div
                      key={n.id}
                      className={`flex items-stretch hover:bg-slate-50 transition-colors ${
                        n.isRead && !n.urgent ? 'opacity-75' : ''
                      }`}
                    >
                      <Link
                        href={n.link || '#'}
                        onClick={() => {
                          markNotifRead(n.id);
                          setShowNotifications(false);
                        }}
                        className="group flex-1 min-w-0 p-3 flex items-center justify-between gap-2.5 text-left"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span
                            className="shrink-0 mt-0.5"
                            title={
                              n.urgent
                                ? 'Wajib diselesaikan'
                                : n.type === 'DANGER'
                                ? 'Peringatan Penting'
                                : n.type === 'WARNING'
                                ? 'Peringatan / Tenggat'
                                : 'Informasi'
                            }
                          >
                            {n.urgent || n.type === 'DANGER' ? (
                              <AlertCircle
                                className="w-4 h-4 text-[#991B1B]"
                                aria-label={n.urgent ? 'Wajib diselesaikan' : 'Peringatan Penting'}
                              />
                            ) : n.type === 'WARNING' ? (
                              <Clock
                                className="w-4 h-4 text-[#92400E]"
                                aria-label="Peringatan atau Tenggat"
                              />
                            ) : (
                              <Info
                                className="w-4 h-4 text-[#1E40AF]"
                                aria-label="Informasi"
                              />
                            )}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium text-slate-800 leading-snug truncate">
                              {n.title}
                            </p>
                            <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">
                              {n.message}
                            </p>
                            {n.urgent && (
                              <p className="text-[10px] font-semibold text-[#991B1B] mt-0.5">
                                Wajib diselesaikan
                              </p>
                            )}
                          </div>
                        </div>
                        <svg
                          className="w-4 h-4 text-slate-500 group-hover:text-[#1E40AF] group-hover:translate-x-0.5 transition-all shrink-0"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M9 5l7 7-7 7"
                          />
                        </svg>
                      </Link>
                      {!n.urgent && (
                        <button
                          type="button"
                          onClick={() => dismissNotif(n.dismissKey, n.id)}
                          aria-label={`Tutup notifikasi ${n.title}`}
                          title="Tutup notifikasi"
                          className="px-2.5 flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 border-l border-slate-100 cursor-pointer shrink-0"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M6 18L18 6M6 6l12 12"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
              <PushNotificationControl variant="compact" />
            </div>
          )}
        </div>

        <div ref={accountContainerRef} className="relative pl-2 border-l border-slate-200">
          <button
            type="button"
            onClick={() => {
              setShowNotifications(false);
              setShowAccountMenu((prev) => !prev);
            }}
            aria-expanded={showAccountMenu}
            aria-label="Menu Akun Pengguna"
            title={`${displayName} (${displayRole})`}
            className="flex items-center gap-2 py-1 px-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <UserAvatar
              src={currentAvatarUrl}
              name={displayName}
              sizeClass="w-8 h-8"
              textClass="text-[11px]"
            />
            <div className="hidden sm:flex flex-col text-left">
              <span className="text-xs font-semibold text-slate-900 leading-tight">
                {displayName}
              </span>
              <span className="text-[11px] text-slate-600 leading-tight">
                {displayRole}
              </span>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 hidden sm:block shrink-0" aria-hidden="true" />
          </button>

          {showAccountMenu && (
            <div className="fixed sm:absolute right-3 sm:right-0 top-14 sm:top-full sm:mt-2 w-64 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-50 overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 truncate">
                    {displayName}
                  </span>
                  <span className="text-[11px] font-semibold text-[#1E40AF] shrink-0">
                    {displayRole}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 tabular-nums truncate">
                  ID {employeeNik || userIdCode || '-'}
                  {userDepartment ? ` · ${userDepartment}` : ''}
                </div>
              </div>

              <div className="py-1 divide-y divide-slate-100">
                <button
                  type="button"
                  onClick={openProfileModal}
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                >
                  <KeyRound className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                  <span>Pengaturan Akun &amp; Notifikasi</span>
                </button>
                <button
                  type="button"
                  onClick={handleHeaderLogout}
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-left text-xs font-semibold text-[#991B1B] hover:bg-[#FEF2F2] flex items-center gap-2.5 cursor-pointer"
                >
                  <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Keluar dari Sistem</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal Pengaturan Akun & Ubah Kata Sandi Mandiri */}
      <ModalDialog
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        preventClose={savingProfile}
        maxWidthClass="max-w-md"
      >
        <div className="px-4 py-3 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
          <h2 className="text-sm font-heading font-semibold text-slate-900">
            Pengaturan Akun
          </h2>
          <button
            type="button"
            disabled={savingProfile}
            onClick={() => setShowProfileModal(false)}
            aria-label="Tutup pengaturan akun"
            className="min-w-[44px] min-h-[44px] sm:min-w-[36px] sm:min-h-[36px] -mr-2 inline-flex items-center justify-center rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSaveProfile} className="flex flex-col flex-1 min-h-0 text-xs">
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="pb-3 border-b border-slate-100 flex items-center justify-between gap-2 text-slate-600">
              <div>
                <div className="font-semibold text-slate-900">{displayRole}</div>
                <div className="text-[11px] text-slate-600 tabular-nums">
                  ID Pengguna {employeeNik || userIdCode || '-'}
                </div>
              </div>
              <UserAvatar
                src={currentAvatarUrl}
                name={displayName}
                sizeClass="w-9 h-9"
                textClass="text-xs"
                borderClass="border border-slate-200"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1.5">
                Foto Profil
              </label>
              <ItemImageField
                variant="avatar"
                maxDim={512}
                existingUrl={currentAvatarUrl}
                value={avatarImageData}
                onChange={setAvatarImageData}
                onError={setProfileError}
                fallbackInitials={initials || 'AD'}
                helperText="PNG/JPG/WEBP, otomatis dikompres. Dapat diubah oleh Admin maupun Operator."
              />
            </div>

            <div>
              <label
                htmlFor="account-display-name"
                className="block font-semibold text-slate-700 mb-1"
              >
                Nama Tampilan
              </label>
              <input
                id="account-display-name"
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                disabled={effectiveRole === 'OPERATOR'}
                className={`w-full min-h-[44px] sm:min-h-[38px] px-3 py-2 border rounded-md text-xs ${
                  effectiveRole === 'OPERATOR'
                    ? 'bg-slate-50 border-slate-200 text-slate-600 cursor-not-allowed'
                    : 'bg-white border-slate-300 text-slate-900 focus:outline-none focus:border-[#1E40AF]'
                }`}
              />
              {effectiveRole === 'OPERATOR' && (
                <p className="text-[11px] text-slate-500 mt-1">
                  Nama operator mengikuti Data Master Karyawan.
                </p>
              )}
            </div>

            <PushNotificationControl variant="settings" />

            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="font-semibold text-slate-900">Ubah Kata Sandi</div>
              <PasswordInput
                id="account-current-pw"
                label="Kata Sandi Saat Ini"
                value={currentPassword}
                onChange={setCurrentPassword}
                placeholder="Masukkan kata sandi lama..."
                autoComplete="current-password"
                className="w-full min-h-[44px] sm:min-h-[38px] px-3 py-2 bg-white border border-slate-300 rounded-md text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                labelClassName="text-[11px] font-medium text-slate-700"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <PasswordInput
                  id="account-new-pw"
                  label="Kata Sandi Baru"
                  value={newPassword}
                  onChange={setNewPassword}
                  placeholder="Minimal 6 karakter"
                  minLength={6}
                  autoComplete="new-password"
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3 py-2 bg-white border border-slate-300 rounded-md text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                  labelClassName="text-[11px] font-medium text-slate-700"
                />
                <PasswordInput
                  id="account-confirm-pw"
                  label="Konfirmasi Sandi Baru"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  placeholder="Ulangi sandi baru"
                  minLength={6}
                  autoComplete="new-password"
                  className="w-full min-h-[44px] sm:min-h-[38px] px-3 py-2 bg-white border border-slate-300 rounded-md text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
                  labelClassName="text-[11px] font-medium text-slate-700"
                />
              </div>
            </div>

            {profileError && (
              <div className="p-2.5 bg-[#FEF2F2] border border-red-200 rounded-md text-xs font-medium text-[#991B1B]">
                {profileError}
              </div>
            )}
          </div>

          <div
            className="shrink-0 px-4 py-3 bg-white border-t border-slate-200 flex items-center justify-end gap-2"
            style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
          >
            <button
              type="button"
              disabled={savingProfile}
              onClick={() => setShowProfileModal(false)}
              className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={savingProfile}
              className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-md disabled:opacity-60 cursor-pointer"
            >
              {savingProfile ? 'Menyimpan...' : 'Simpan Perubahan'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </header>
  );
}
