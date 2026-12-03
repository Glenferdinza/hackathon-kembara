import type { Metadata } from 'next';
import React from 'react';

export const metadata: Metadata = {
  title: 'Distribusi Internal Toolman & Admin - PT YPTI Tool Room ERP',
  description: 'Portal instalasi khusus Toolman dan Admin Tool Room PT YPTI.',
  manifest: '/admin-manifest.json',
  robots: {
    index: false,
    follow: false,
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'YPTI Admin',
  },
};

export default function AdminDownloadLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
