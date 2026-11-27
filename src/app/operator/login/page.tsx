'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Rute kompatibilitas `/operator/login`: langsung mengarahkan ke halaman login terpadu
 * tab Portal Operator (`/login?mode=operator`) agar hanya satu UI login yang dipelihara.
 */
export default function OperatorLoginRedirectPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/login?mode=operator');
  }, [router]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 text-xs text-slate-600">
      Mengalihkan ke Portal Login Operator...
    </div>
  );
}
