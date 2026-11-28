'use client';

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { HelpCircle, Download } from 'lucide-react';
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
      group: 'PORTAL OPERATOR',
      items: [
        {
          label: 'Beranda Operator',
          href: '/operator',
          badge: operatorPendingCount > 0 ? `${operatorPendingCount}` : undefined,
          allowedRoles: ['OPERATOR'],
        },
        {
          label: '1. Peminjaman',
          href: '/operator/request',
          allowedRoles: ['OPERATOR'],
        },
        {
          label: '2. Pengembalian',
          href: '/operator/return',
          allowedRoles: ['OPERATOR'],
        },
        {
          label: '3. Pergantian Shift',
          href: '/operator/handover',
          allowedRoles: ['OPERATOR'],
        },
      ],
    },
    {
      group: 'MENU UTAMA',
      items: [
        {
          label: 'Beranda',
          href: '/',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Cek Barcode & Umur Tool',
          href: '/scan-tool',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'DATA MASTER',
      items: [
        {
          label: 'Data Tool',
          href: '/master-tool',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Data Inventaris',
          href: '/master-inventory',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Data Karyawan',
          href: '/employees',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'TRANSAKSI & OPERASIONAL',
      items: [
        {
          label: 'Antrean Request Pinjam',
          href: '/requests',
          badge: pendingRequestsCount > 0 ? `${pendingRequestsCount}` : undefined,
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Peminjaman',
          href: '/loans',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Pengembalian',
          href: '/returns',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
      ],
    },
    {
      group: 'KONTROL & AUDIT',
      items: [
        {
          label: 'Monitoring Keterlambatan',
          href: '/monitoring',
          badge: overdueCount > 0 ? `${overdueCount}` : undefined,
          badgeColor: 'bg-slate-100 text-slate-800 border border-slate-200',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Riwayat & Laporan',
          href: '/history',
          allowedRoles: ['SUPER_ADMIN', 'ADMIN'],
        },
        {
          label: 'Manajemen Akun',
          href: '/users',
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
              width={168}
              height={36}
              priority
              className="h-9 w-auto max-w-[168px] object-contain"
            />
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {visibleGroups.map((grp) => (
            <div key={grp.group} className="space-y-1">
              <div className="px-3 text-xs font-heading font-bold tracking-wider text-slate-500 uppercase">
                {grp.group}
              </div>
              <div className="space-y-0.5">
                {grp.items.map((item) => {
                  const isActive = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={closeMobileDrawer}
                      className={`flex items-center justify-between px-3 py-2 rounded-lg text-xs font-heading transition-colors ${
                        isActive
                          ? 'bg-blue-50 text-[#1E40AF] font-bold'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <span className="truncate">{item.label}</span>
                      {item.badge !== undefined && (
                        <span className="text-xs font-bold text-slate-700 tabular-nums">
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
