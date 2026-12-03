'use client';

import { PartnerFooter } from '@/components/layout/PartnerFooter';
import { notifyActiveUserChanged } from '@/lib/active-user-client';
import React, { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { BottomNavbar } from './BottomNavbar';
import { PushNotificationControl } from '@/components/pwa/PushNotificationControl';
import { UserScanQuickModal } from '@/components/barcode/UserScanQuickModal';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { isUserBarcode } from '@/lib/user-barcode';
import {
  SUMMARY_REFRESH_EVENT,
  fetchAuthSessionStatus,
  fetchDashboardSummary,
  fetchHeaderSummary,
  fetchOperatorSummary,
  fetchWaitingRequestsCount,
} from '@/lib/dashboard-client';

export interface ActiveUser {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  mustChangePassword?: boolean;
  employeeId?: string | null;
  employeeNik?: string | null;
  avatarUpdatedAt?: string | null;
}

const isOperatorAllowedRoute = (path: string) =>
  path === '/operator' ||
  path.startsWith('/operator/') ||
  path === '/help' ||
  path === '/download';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [overdueCount, setOverdueCount] = useState(0);
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);
  const [operatorPendingCount, setOperatorPendingCount] = useState(0);
  const [currentUser, setCurrentUser] = useState<ActiveUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [scannedUserBarcode, setScannedUserBarcode] = useState<string | null>(null);

  const isAdminSession =
    authChecked && Boolean(currentUser) && currentUser?.role !== 'OPERATOR';

  useBarcodeScanner({
    enabled: isAdminSession && !scannedUserBarcode,
    onScan: (code) => {
      if (!isUserBarcode(code)) return;
      const evt = new CustomEvent('ypti-user-barcode-scan', {
        detail: { code },
        cancelable: true,
      });
      const shouldOpenGlobal = window.dispatchEvent(evt);
      if (shouldOpenGlobal) {
        setScannedUserBarcode(code);
      }
    },
  });

  useEffect(() => {
    if (!isAdminSession) return;
    const handleOpenProfile = (e: Event) => {
      const custom = e as CustomEvent<{ code?: string }>;
      const code = custom.detail?.code?.trim().toUpperCase();
      if (code) setScannedUserBarcode(code);
    };
    window.addEventListener('ypti-open-user-profile', handleOpenProfile);
    return () => window.removeEventListener('ypti-open-user-profile', handleOpenProfile);
  }, [isAdminSession]);

  useEffect(() => {
    let active = true;

    const verifyAuthAndStats = async () => {
      // 1. Cek cache session client untuk loading instan
      let hasLocalSession = false;
      if (typeof window !== 'undefined') {
        try {
          const cached = sessionStorage.getItem('ypti_erp_active_user');
          if (cached) {
            const parsed = JSON.parse(cached) as ActiveUser;
            if (parsed?.id) {
              if (parsed.mustChangePassword && pathname !== '/operator/change-password') {
                router.replace('/operator/change-password');
                return;
              }
              if (parsed.role === 'OPERATOR' && !isOperatorAllowedRoute(pathname)) {
                router.replace('/operator');
                return;
              }
              if (pathname === '/users' && parsed.role !== 'SUPER_ADMIN') {
                router.replace(parsed.role === 'OPERATOR' ? '/operator' : '/');
                return;
              }
              if (active) {
                setCurrentUser(parsed);
                setAuthChecked(true);
              }
              hasLocalSession = true;
            }
          }
        } catch {
          // ignore
        }
      }

      try {
        const authResult = await fetchAuthSessionStatus();
        if (!active) return;

        if (authResult.status === 'unauthenticated') {
          if (typeof window !== 'undefined') {
            sessionStorage.removeItem('ypti_erp_active_user');
          }
          const baseLogin = pathname.startsWith('/operator') ? '/login?mode=operator' : '/login';
          const dest = authResult.sessionReplaced
            ? `${baseLogin}${baseLogin.includes('?') ? '&' : '?'}reason=session_replaced`
            : baseLogin;
          router.replace(dest);
          return;
        }

        const user = authResult.user;
        if (!user) {
          if (hasLocalSession) {
            if (active) setAuthChecked(true);
            return;
          }
          router.replace(pathname.startsWith('/operator') ? '/login?mode=operator' : '/login');
          return;
        }

        setCurrentUser(user);
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(user));
          notifyActiveUserChanged();
        }

        if (user.mustChangePassword && pathname !== '/operator/change-password') {
          router.replace('/operator/change-password');
          return;
        }
        if (!user.mustChangePassword && pathname === '/operator/change-password') {
          router.replace(user.role === 'OPERATOR' ? '/operator' : '/');
          return;
        }

        // Proteksi rute portal Operator
        if (user.role === 'OPERATOR' && !isOperatorAllowedRoute(pathname)) {
          router.replace('/operator');
          return;
        }

        // Proteksi rute khusus Super Admin (Manajemen Akun Pengguna)
        if (pathname === '/users' && user.role !== 'SUPER_ADMIN') {
          router.replace(user.role === 'OPERATOR' ? '/operator' : '/');
          return;
        }

        setAuthChecked(true);

        const refreshCounters = (force = false) => {
          if (!active) return;
          if (user.role === 'OPERATOR') {
            const opPromise =
              pathname === '/operator'
                ? fetchOperatorSummary({ forceRefresh: force })
                : fetchOperatorSummary({ countOnly: true, forceRefresh: force });
            opPromise
              .then((json) => {
                if (active && typeof json?.pendingActionCount === 'number') {
                  setOperatorPendingCount(json.pendingActionCount);
                }
              })
              .catch(() => {});
          } else {
            const dashPromise =
              pathname === '/' ? fetchDashboardSummary(force) : fetchHeaderSummary(force);
            dashPromise
              .then((json) => {
                if (active && json?.kpi && typeof json.kpi.overdueLoansCount === 'number') {
                  setOverdueCount(json.kpi.overdueLoansCount);
                }
              })
              .catch(() => {});

            fetchWaitingRequestsCount(force)
              .then((count) => {
                if (active && typeof count === 'number') {
                  setPendingRequestsCount(count);
                }
              })
              .catch(() => {});
          }
        };

        refreshCounters(false);
        const onSummaryRefresh = () => refreshCounters(false);
        window.addEventListener(SUMMARY_REFRESH_EVENT, onSummaryRefresh);
        return () => {
          window.removeEventListener(SUMMARY_REFRESH_EVENT, onSummaryRefresh);
        };
      } catch {
        if (active) setAuthChecked(true);
      }
    };

    let cleanupSummaryListener: (() => void) | undefined;
    const timer = window.setTimeout(async () => {
      if (active) {
        cleanupSummaryListener = await verifyAuthAndStats();
      }
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
      if (cleanupSummaryListener) cleanupSummaryListener();
    };
  }, [pathname, router]);

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#F4F6FA] flex flex-col items-center justify-center p-4 gap-3">
        <svg
          className="animate-spin h-6 w-6 text-[#1E40AF]"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle
            className="opacity-20"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="3"
          />
          <path
            className="opacity-90"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
          />
        </svg>
        <span className="text-xs font-medium text-slate-600 tracking-tight">
          Memuat sesi akses sistem...
        </span>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F6FA] flex flex-col overflow-x-clip">
      <Sidebar
        isOpen={desktopSidebarOpen}
        overdueCount={overdueCount}
        pendingRequestsCount={pendingRequestsCount}
        operatorPendingCount={operatorPendingCount}
        userRole={currentUser?.role || ''}
      />

      <div
        className={`flex flex-col flex-1 min-w-0 transition-all duration-300 ease-in-out ${
          desktopSidebarOpen ? 'lg:pl-64' : 'lg:pl-0'
        }`}
        style={{
          transition: 'padding-left 300ms cubic-bezier(0.4, 0, 0.2, 1)',
        }}
      >
        <Header
          onToggleSidebar={() => setDesktopSidebarOpen((prev) => !prev)}
          userId={currentUser?.id}
          userName={currentUser?.name}
          userRole={currentUser?.role}
          userIdCode={currentUser?.email}
          userDepartment={currentUser?.department}
          employeeNik={currentUser?.employeeNik}
          avatarUpdatedAt={currentUser?.avatarUpdatedAt}
          onUserUpdated={(nextUser) => {
            setCurrentUser(nextUser);
            try {
              sessionStorage.setItem('ypti_erp_active_user', JSON.stringify(nextUser));
              notifyActiveUserChanged();
            } catch {
              // ignore storage errors
            }
          }}
        />
        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 pt-4 sm:pt-5 max-w-7xl w-full mx-auto pb-[calc(4.75rem+env(safe-area-inset-bottom))] lg:pb-8">
          <PushNotificationControl variant="banner" />
          {children}
          <PartnerFooter className="mt-8 -mx-4 sm:-mx-6 lg:-mx-8 rounded-none" />
        </main>
      </div>

      <BottomNavbar
        userRole={currentUser?.role || ''}
        pendingRequestsCount={pendingRequestsCount}
        overdueCount={overdueCount}
        operatorPendingCount={operatorPendingCount}
      />

      {isAdminSession && (
        <UserScanQuickModal
          scannedCode={scannedUserBarcode}
          onClose={() => setScannedUserBarcode(null)}
        />
      )}
    </div>
  );
}
