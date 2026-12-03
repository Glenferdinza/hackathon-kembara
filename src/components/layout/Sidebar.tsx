'use client';

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import {
  ArrowLeftRight,
  ArrowUpRight,
  ClipboardList,
  Download,
  FilePlus2,
  HelpCircle,
  History,
  Home,
  Nfc,
  Package,
  PackageCheck,
  RotateCcw,
  ScanBarcode,
  ShieldAlert,
  UserCog,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { usePathname } from 'next/navigation';

interface SidebarProps {
  overdueCount?: number;
  pendingRequestsCount?: number;
  operatorPendingCount?: number;
  isOpen?: boolean;
  userRole?: string;
}

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  badge?: string;
  badgeColor?: string;
  allowedRoles: string[];
}

export function Sidebar({
  overdueCount = 0,
  pendingRequestsCount = 0,
  operatorPendingCount = 0,
  isOpen = true,
  userRole = '',
}: SidebarProps) {
  const pathname = usePathname();

  const navGroups: { group: string; items: NavItem[] }[] = [
    {
      group: 'Portal Operator',
      items: [
        {
          label: 'Beranda Operator',
          href: '/operator',
          icon: Home,
          badge: operatorPendingCount > 0 ? `${operatorPendingCount}` : undefined,
          allowedRoles: ['OPERATOR'],
        },
        {
          label: 'Peminjaman Alat',
          href: '/operator/request',
          icon: FilePlus2,
          allowedRoles: ['OPERATOR'],
        },
        {
          label: 'Pengembalian Alat',
          href: '/operator/return',
          icon: RotateCcw,
          allowedRoles: ['OPERATOR'],
        },
        {
          label: 'Pergantian Shift',
          href: '/operator/handover',
          icon: ArrowLeftRight,
          allowedRoles: ['OPERATOR'],
        },
      ],
    },
    {
      group: 'Menu Utama',
      items: [
        {
          label: 'Beranda',
          href: '/',
          icon: Home,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Cek Barcode & Umur Tool',
          href: '/scan-tool',
          icon: ScanBarcode,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Stasiun RFID',
          href: '/rfid',
          icon: Nfc,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'Data Master',
      items: [
        {
          label: 'Data Tool',
          href: '/master-tool',
          icon: Wrench,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Data Inventaris',
          href: '/master-inventory',
          icon: Package,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Data Karyawan',
          href: '/employees',
          icon: Users,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Kontrol Stok',
          href: '/stock-control',
          icon: PackageCheck,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'Transaksi & Operasional',
      items: [
        {
          label: 'Antrean Request Pinjam',
          href: '/requests',
          icon: ClipboardList,
          badge: pendingRequestsCount > 0 ? `${pendingRequestsCount}` : undefined,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Peminjaman',
          href: '/loans',
          icon: ArrowUpRight,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Pengembalian',
          href: '/returns',
          icon: RotateCcw,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'Kontrol & Audit',
      items: [
        {
          label: 'Monitoring Keterlambatan',
          href: '/monitoring',
          icon: ShieldAlert,
          badge: overdueCount > 0 ? `${overdueCount}` : undefined,
          badgeColor: 'bg-slate-100 text-slate-800 border border-slate-200',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Riwayat & Laporan',
          href: '/history',
          icon: History,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Manajemen Akun',
          href: '/users',
          icon: UserCog,
          allowedRoles: ['SUPER_ADMIN'],
        },
      ],
    },
  ];

  const visibleGroups = navGroups
    .map((grp) => ({
      ...grp,
      items: grp.items.filter((item) => item.allowedRoles.includes(userRole)),
    }))
    .filter((grp) => grp.items.length > 0);

  const closeMobileDrawer = () => {
    // Navigasi mobile ditangani penuh oleh BottomNavbar
  };

  return (
    <>
      <aside
        id="desktop-navigation-sidebar"
        className={`hidden lg:flex fixed top-0 bottom-0 left-0 z-40 w-64 bg-white border-r border-[#E2E8F0] flex-col print:hidden transition-transform duration-300 ease-in-out ${
          isOpen
            ? 'lg:translate-x-0 lg:pointer-events-auto lg:visible'
            : 'lg:-translate-x-full lg:pointer-events-none lg:invisible'
        }`}
      >
        <div className="h-16 px-4 sm:px-6 flex items-center justify-between border-b border-[#E2E8F0] bg-white shrink-0">
          <Link
            href={userRole === 'OPERATOR' ? '/operator' : '/'}
            onClick={closeMobileDrawer}
            className="flex items-center"
          >
            <Image
              src="/ypti-logo.png"
              alt="PT YPTI Logo"
              width={484}
              height={160}
              priority
              className="h-11 w-auto max-w-[180px] object-contain"
            />
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {visibleGroups.map((grp) => (
            <div key={grp.group} className="space-y-1">
              <div className="px-3 text-[11px] font-heading font-semibold text-slate-500">
                {grp.group}
              </div>
              <div className="space-y-0.5">
                {grp.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={closeMobileDrawer}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-heading transition-colors ${
                        isActive
                          ? 'bg-[#EFF6FF] text-[#1E40AF] font-semibold'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-[#1E40AF]' : 'text-slate-500'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge !== undefined && (
                        <span className="text-xs font-bold text-slate-700 tabular-nums shrink-0">
                          ({item.badge})
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div
          className="px-3 pt-2.5 border-t border-[#E2E8F0] bg-slate-50 lg:pb-3"
          style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
        >
          <div className="grid grid-cols-2 gap-1.5 lg:flex lg:items-center lg:justify-between">
            <div className="contents lg:flex lg:items-center lg:gap-1.5">
              <Link
                href="/help"
                onClick={closeMobileDrawer}
                aria-label="Panduan & Bantuan"
                className={`group relative flex items-center justify-center gap-1.5 min-h-[44px] lg:min-h-0 lg:w-9 lg:h-9 rounded-lg border transition-colors ${
                  pathname === '/help'
                    ? 'bg-blue-50 text-[#1E40AF] border-blue-200'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <HelpCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="text-xs font-medium lg:hidden">Bantuan</span>
                <span className="hidden lg:block pointer-events-none absolute bottom-full left-0 mb-2 px-2 py-1 rounded-md bg-slate-900 text-white text-xs font-medium whitespace-nowrap shadow-sm opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity z-50">
                  Bantuan
                </span>
              </Link>

              <Link
                href={userRole === 'OPERATOR' ? '/download' : '/download/admin'}
                onClick={closeMobileDrawer}
                aria-label={
                  userRole === 'OPERATOR'
                    ? 'Unduh Aplikasi Operator (PWA)'
                    : 'Unduh Aplikasi Admin (.exe & PWA)'
                }
                className={`group relative flex items-center justify-center gap-1.5 min-h-[44px] lg:min-h-0 lg:w-9 lg:h-9 rounded-lg border transition-colors ${
                  pathname.startsWith('/download')
                    ? 'bg-blue-50 text-[#1E40AF] border-blue-200'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-[#1E40AF]'
                }`}
              >
                <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="text-xs font-medium lg:hidden">Unduh App</span>
                <span className="hidden lg:block pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 rounded-md bg-slate-900 text-white text-xs font-medium whitespace-nowrap shadow-sm opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity z-50">
                  Unduh App
                </span>
              </Link>
            </div>

            <span className="hidden lg:inline text-xs font-medium text-slate-500 whitespace-nowrap">
              PT YPTI ERP
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
