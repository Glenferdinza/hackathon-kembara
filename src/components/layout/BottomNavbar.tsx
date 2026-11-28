'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  ArrowLeftRight,
  ArrowUpRight,
  ClipboardList,
  Download,
  FilePlus2,
  HelpCircle,
  History,
  Home,
  LayoutGrid,
  Package,
  RotateCcw,
  ScanBarcode,
  ShieldAlert,
  UserCog,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';

interface BottomNavbarProps {
  userRole: string;
  pendingRequestsCount?: number;
  overdueCount?: number;
  operatorPendingCount?: number;
}

interface NavTabItem {
  key: string;
  label: string;
  href: string;
  count?: number;
  icon: LucideIcon;
}

interface SheetLinkItem {
  label: string;
  href: string;
  icon: LucideIcon;
  badgeCount?: number;
  superAdminOnly?: boolean;
}

interface SheetGroup {
  title: string;
  items: SheetLinkItem[];
}

function isRouteMatch(pathname: string, href: string): boolean {
  if (href === '/' || href === '/operator') return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

const ADMIN_SECONDARY_GROUPS: SheetGroup[] = [
  {
    title: 'Operasional & Kontrol',
    items: [
      { label: 'Pengembalian Alat', href: '/returns', icon: RotateCcw },
      { label: 'Monitoring Keterlambatan', href: '/monitoring', icon: ShieldAlert },
      { label: 'Riwayat & Laporan', href: '/history', icon: History },
    ],
  },
  {
    title: 'Data Master Workshop',
    items: [
      { label: 'Data Tool & Unit QR', href: '/master-tool', icon: Wrench },
      { label: 'Data Inventaris', href: '/master-inventory', icon: Package },
      { label: 'Data Karyawan', href: '/employees', icon: Users },
    ],
  },
  {
    title: 'Sistem & Aplikasi',
    items: [
      { label: 'Manajemen Akun', href: '/users', icon: UserCog, superAdminOnly: true },
      { label: 'Panduan & Bantuan', href: '/help', icon: HelpCircle },
      { label: 'Unduh Aplikasi (.exe & PWA)', href: '/download/admin', icon: Download },
    ],
  },
];

export function BottomNavbar({
  userRole,
  pendingRequestsCount = 0,
  overdueCount = 0,
  operatorPendingCount = 0,
}: BottomNavbarProps) {
  const pathname = usePathname();
  const [isMenuSheetOpen, setIsMenuSheetOpen] = useState(false);

  useEffect(() => {
    if (!isMenuSheetOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMenuSheetOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMenuSheetOpen]);

  if (!userRole) {
    return null;
  }

  const isOperator = userRole === 'OPERATOR';

  const tabs: NavTabItem[] = isOperator
    ? [
        {
          key: 'op-home',
          label: 'Beranda',
          href: '/operator',
          count: operatorPendingCount,
          icon: Home,
        },
        {
          key: 'op-request',
          label: 'Pinjam',
          href: '/operator/request',
          icon: FilePlus2,
        },
        {
          key: 'op-return',
          label: 'Kembali',
          href: '/operator/return',
          icon: RotateCcw,
        },
        {
          key: 'op-handover',
          label: 'Oper Shift',
          href: '/operator/handover',
          icon: ArrowLeftRight,
        },
      ]
    : [
        {
          key: 'admin-home',
          label: 'Beranda',
          href: '/',
          icon: Home,
        },
        {
          key: 'admin-scan',
          label: 'Scan',
          href: '/scan-tool',
          icon: ScanBarcode,
        },
        {
          key: 'admin-requests',
          label: 'Request',
          href: '/requests',
          count: pendingRequestsCount,
          icon: ClipboardList,
        },
        {
          key: 'admin-loans',
          label: 'Pinjam',
          href: '/loans',
          icon: ArrowUpRight,
        },
      ];

  const isSecondaryAdminRoute =
    !isOperator &&
    ADMIN_SECONDARY_GROUPS.some((group) =>
      group.items.some((item) => isRouteMatch(pathname, item.href))
    );

  return (
    <>
      {!isOperator && isMenuSheetOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden print:hidden bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setIsMenuSheetOpen(false)}
          aria-hidden="true"
        />
      )}

      {!isOperator && isMenuSheetOpen && (
        <section
          role="dialog"
          aria-modal="true"
          aria-label="Menu Navigasi Lainnya"
          className="fixed inset-x-0 bottom-0 z-50 lg:hidden print:hidden bg-white rounded-t-2xl border-t border-slate-200 shadow-2xl max-h-[82vh] flex flex-col overflow-hidden"
          style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}
        >
          <div className="pt-2.5 pb-2 px-4 border-b border-slate-100 shrink-0">
            <div className="w-9 h-1 rounded-full bg-slate-300 mx-auto mb-2.5" aria-hidden="true" />
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold font-heading text-slate-900">
                  Menu Tool Room
                </h2>
                <p className="text-xs text-slate-600">
                  Akses master data, kontrol, dan panduan
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsMenuSheetOpen(false)}
                aria-label="Tutup menu lainnya"
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-5">
            {ADMIN_SECONDARY_GROUPS.map((group) => {
              const filteredItems = group.items.filter(
                (item) => !item.superAdminOnly || userRole === 'SUPER_ADMIN'
              );
              if (filteredItems.length === 0) return null;

              return (
                <div key={group.title} className="space-y-1.5">
                  <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    {group.title}
                  </div>
                  <div className="space-y-0.5">
                    {filteredItems.map((item) => {
                      const Icon = item.icon;
                      const isActive = isRouteMatch(pathname, item.href);
                      const countBadge =
                        item.href === '/monitoring' && overdueCount > 0 ? overdueCount : item.badgeCount;

                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setIsMenuSheetOpen(false)}
                          aria-current={isActive ? 'page' : undefined}
                          className={`min-h-[48px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-3 text-xs transition-colors ${
                            isActive
                              ? 'bg-[#EFF6FF] text-[#1E40AF] font-semibold'
                              : 'text-slate-800 hover:bg-slate-50 font-medium'
                          }`}
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            <span
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                                isActive ? 'bg-white text-[#1E40AF]' : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                            </span>
                            <span className="truncate">{item.label}</span>
                          </span>
                          {typeof countBadge === 'number' && countBadge > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-red-50 text-[11px] font-semibold text-[#991B1B] tabular-nums shrink-0">
                              {countBadge} terlambat
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div
        className="fixed inset-x-3 bottom-3 z-30 lg:hidden print:hidden pointer-events-none"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <nav
          aria-label="Navigasi Utama Mobile"
          className="pointer-events-auto max-w-md mx-auto w-full bg-white/92 backdrop-blur-md border border-slate-200/85 rounded-full shadow-[0_10px_28px_-6px_rgba(15,23,42,0.14)] px-1.5 py-1.5 flex items-stretch gap-1"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = isRouteMatch(pathname, tab.href) && !isMenuSheetOpen;

            const badgeValue =
              typeof tab.count === 'number' && tab.count > 0
                ? tab.count > 99
                  ? '99+'
                  : String(tab.count)
                : null;

            const accessibleLabel =
              typeof tab.count === 'number' && tab.count > 0
                ? `${tab.label}, ${tab.count} menunggu`
                : tab.label;

            return (
              <Link
                key={tab.key}
                href={tab.href}
                onClick={() => setIsMenuSheetOpen(false)}
                aria-label={accessibleLabel}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex-1 min-w-0 flex flex-col items-center justify-center py-1.5 px-1 rounded-full transition-colors active:opacity-80 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF] ${
                  isActive
                    ? 'bg-[#EFF6FF] text-[#1E40AF]'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
                }`}
              >
                <span className="relative inline-flex items-center justify-center">
                  <Icon
                    aria-hidden="true"
                    strokeWidth={isActive ? 2.2 : 1.85}
                    className="w-[19px] h-[19px] shrink-0"
                  />
                  {badgeValue && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#1E40AF] text-white text-[10px] font-semibold leading-4 text-center tabular-nums ring-2 ring-white">
                      {badgeValue}
                    </span>
                  )}
                </span>
                <span
                  className={`text-[10.5px] leading-[13px] mt-0.5 whitespace-nowrap truncate max-w-full text-center ${
                    isActive ? 'text-[#1E40AF] font-semibold' : 'text-slate-600 font-medium'
                  }`}
                >
                  {tab.label}
                </span>
              </Link>
            );
          })}

          {!isOperator && (
            <button
              type="button"
              onClick={() => setIsMenuSheetOpen((prev) => !prev)}
              aria-expanded={isMenuSheetOpen}
              aria-label={
                overdueCount > 0
                  ? `Menu lainnya, ${overdueCount} keterlambatan`
                  : 'Menu lainnya'
              }
              className={`relative flex-1 min-w-0 flex flex-col items-center justify-center py-1.5 px-1 rounded-full transition-colors active:opacity-80 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF] ${
                isMenuSheetOpen || isSecondaryAdminRoute
                  ? 'bg-[#EFF6FF] text-[#1E40AF]'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
              }`}
            >
              <span className="relative inline-flex items-center justify-center">
                <LayoutGrid
                  aria-hidden="true"
                  strokeWidth={isMenuSheetOpen || isSecondaryAdminRoute ? 2.2 : 1.85}
                  className="w-[19px] h-[19px] shrink-0"
                />
                {overdueCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#991B1B] text-white text-[10px] font-semibold leading-4 text-center tabular-nums ring-2 ring-white">
                    {overdueCount > 99 ? '99+' : overdueCount}
                  </span>
                )}
              </span>
              <span
                className={`text-[10.5px] leading-[13px] mt-0.5 whitespace-nowrap truncate max-w-full text-center ${
                  isMenuSheetOpen || isSecondaryAdminRoute
                    ? 'text-[#1E40AF] font-semibold'
                    : 'text-slate-600 font-medium'
                }`}
              >
                Menu
              </span>
            </button>
          )}
        </nav>
      </div>
    </>
  );
}
