import React from 'react';
import Link from 'next/link';

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded p-6 space-y-4">
        <div className="pb-3 border-b border-slate-200">
          <div className="text-xs font-bold uppercase tracking-wider text-[#1E40AF]">
            PT YPTI Tool Room ERP
          </div>
          <h1 className="text-base font-bold font-heading text-slate-900 mt-1">
            Halaman Tidak Ditemukan (404)
          </h1>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed">
          Alamat halaman yang Anda buka tidak tersedia atau sudah dipindahkan ke rute baru.
        </p>

        <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <Link
            href="/"
            className="min-h-[44px] sm:min-h-0 inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors"
          >
            Ke Beranda Admin
          </Link>
          <Link
            href="/operator"
            className="min-h-[44px] sm:min-h-0 inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors"
          >
            Ke Portal Operator
          </Link>
        </div>
      </div>
    </div>
  );
}
