import React from 'react';
import Image from 'next/image';

/** Urutan mengikuti penomoran file di folder `logo/` (1 sampai 6). */
const PARTNERS = [
  { src: '/partners/1-tutwuri.png', alt: 'Tut Wuri Handayani', width: 126, height: 128 },
  { src: '/partners/2-lpdp.png', alt: 'LPDP', width: 357, height: 128 },
  { src: '/partners/3-diktisaintek.png', alt: 'Kemdiktisaintek', width: 128, height: 128 },
  { src: '/partners/4-ypti.png', alt: 'PT YPTI', width: 387, height: 128 },
  { src: '/partners/5-hackathon-kembara.png', alt: 'Kembara UNYverse 2026 Hackathon Deeptech', width: 253, height: 128 },
  { src: '/partners/6-uny.png', alt: 'Universitas Negeri Yogyakarta', width: 126, height: 128 },
];

function PartnerRow({ hidden = false }: { hidden?: boolean }) {
  return (
    <ul className="partner-marquee-row" aria-hidden={hidden || undefined}>
      {PARTNERS.map((p) => (
        <li key={p.src} className="shrink-0 flex items-center">
          <Image
            src={p.src}
            alt={hidden ? '' : p.alt}
            width={p.width}
            height={p.height}
            className="h-10 sm:h-12 w-auto object-contain"
          />
        </li>
      ))}
    </ul>
  );
}

export function PartnerFooter({ className = '' }: { className?: string }) {
  return (
    <footer className={`border-t border-slate-200 bg-white ${className}`}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 space-y-3">
        <p className="text-center text-xs text-slate-700">
          Dikembangkan dalam <span className="font-semibold text-slate-900">Kembara UNYverse 2026 Hackathon Deeptech</span>{' '}
          bersama PT YPTI, didukung oleh
        </p>
        <div className="partner-marquee" aria-label="Lembaga pendukung">
          <div className="partner-marquee-track">
            <PartnerRow />
            <PartnerRow hidden />
          </div>
        </div>
      </div>
    </footer>
  );
}
