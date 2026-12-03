'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import {
  GUIDEBOOK_CHAPTERS,
  GUIDEBOOK_META,
  type GuideBlock,
} from '@/lib/guidebook-data';
import {
  BookOpen,
  Download,
  ExternalLink,
  Printer,
  Search,
  X,
} from 'lucide-react';

function renderBlock(block: GuideBlock, keyPrefix: string) {
  switch (block.type) {
    case 'paragraph':
      return (
        <p key={keyPrefix} className="text-sm text-slate-700 leading-relaxed">
          {block.boldPrefix ? (
            <strong className="font-semibold text-slate-900">
              {block.boldPrefix}
            </strong>
          ) : null}
          {block.text}
        </p>
      );

    case 'list':
      if (block.ordered) {
        return (
          <ol
            key={keyPrefix}
            className="list-decimal pl-5 space-y-1.5 text-sm text-slate-700 leading-relaxed"
          >
            {block.items.map((item, idx) => (
              <li key={`${keyPrefix}-ol-${idx}`}>{item}</li>
            ))}
          </ol>
        );
      }
      return (
        <ul
          key={keyPrefix}
          className="list-disc pl-5 space-y-1.5 text-sm text-slate-700 leading-relaxed"
        >
          {block.items.map((item, idx) => (
            <li key={`${keyPrefix}-ul-${idx}`}>{item}</li>
          ))}
        </ul>
      );

    case 'note':
      return (
        <div
          key={keyPrefix}
          className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-sm text-slate-700 leading-relaxed"
        >
          <span className="font-semibold text-slate-900">{block.label}: </span>
          <span>{block.text}</span>
        </div>
      );

    case 'table':
      return (
        <div key={keyPrefix} className="space-y-2">
          <p className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
            {block.caption}
          </p>
          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200">
                  {block.headers.map((header, idx) => (
                    <th
                      key={`${keyPrefix}-th-${idx}`}
                      className="px-3.5 py-2.5 text-xs font-semibold text-slate-800 uppercase tracking-wide whitespace-nowrap"
                    >
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {block.rows.map((row, rIdx) => (
                  <tr
                    key={`${keyPrefix}-tr-${rIdx}`}
                    className="hover:bg-slate-50 align-top"
                  >
                    {row.map((cell, cIdx) => (
                      <td
                        key={`${keyPrefix}-td-${rIdx}-${cIdx}`}
                        className={`px-3.5 py-2.5 text-sm leading-relaxed ${
                          cIdx === 0
                            ? 'font-medium text-slate-900'
                            : 'text-slate-700'
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
  }
}

export default function HelpPage() {
  const { showToast } = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeChapterId, setActiveChapterId] = useState<string>('ALL');
  const [downloading, setDownloading] = useState(false);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredChapters = useMemo(() => {
    return GUIDEBOOK_CHAPTERS.filter((ch) => {
      if (activeChapterId !== 'ALL' && ch.id !== activeChapterId) return false;
      if (!normalizedQuery) return true;

      const chapterText = [
        ch.number,
        ch.title,
        ch.summary,
        ...ch.sections.flatMap((sec) => [
          sec.code,
          sec.title,
          ...sec.blocks.flatMap((b) =>
            b.type === 'paragraph'
              ? [b.boldPrefix ?? '', b.text]
              : b.type === 'list'
                ? b.items
                : b.type === 'note'
                  ? [b.label, b.text]
                  : [b.caption, ...b.headers, ...b.rows.flat()]
          ),
          ...(sec.subheadings ?? []).flatMap((sub) => [
            sub.title,
            ...sub.blocks.flatMap((b) =>
              b.type === 'paragraph'
                ? [b.boldPrefix ?? '', b.text]
                : b.type === 'list'
                  ? b.items
                  : b.type === 'note'
                    ? [b.label, b.text]
                    : [b.caption, ...b.headers, ...b.rows.flat()]
            ),
          ]),
        ]),
      ]
        .join(' ')
        .toLowerCase();

      return chapterText.includes(normalizedQuery);
    });
  }, [activeChapterId, normalizedQuery]);

  const handleDownloadDocx = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const response = await fetch('/api/help/guidebook', {
        method: 'GET',
        credentials: 'same-origin',
      });

      if (!response.ok) {
        let errMessage = 'Gagal mengunduh buku panduan.';
        try {
          const data = (await response.json()) as { error?: string };
          if (data?.error) errMessage = data.error;
        } catch {
          // Ignore non-JSON error body
        }
        showToast(errMessage, 'error');
        return;
      }

      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = GUIDEBOOK_META.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      showToast('Buku panduan DOCX berhasil diunduh.', 'success');
    } catch {
      showToast('Koneksi gagal saat mengunduh buku panduan.', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto space-y-6 pb-12">
        {/* Header Buku Panduan Resmi */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="bg-slate-50 border-b border-slate-200 px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center text-[#1E40AF] shrink-0">
                <BookOpen className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 font-medium">
                  <span>{GUIDEBOOK_META.company}</span>
                  <span>/</span>
                  <span>{GUIDEBOOK_META.version}</span>
                  <span>/</span>
                  <span>{GUIDEBOOK_META.dateLabel}</span>
                </div>
                <h1 className="text-xl font-bold text-slate-900 mt-0.5">
                  {GUIDEBOOK_META.title} — {GUIDEBOOK_META.subtitle}
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  {GUIDEBOOK_META.audience} ({GUIDEBOOK_META.hardwareNote}).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 print:hidden shrink-0">
              <button
                type="button"
                onClick={handleDownloadDocx}
                disabled={downloading}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-md bg-[#1E40AF] text-white text-sm font-semibold hover:bg-blue-900 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>
                  {downloading
                    ? 'Menyiapkan DOCX...'
                    : 'Unduh Buku Panduan (.docx)'}
                </span>
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-md bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak / Simpan PDF</span>
              </button>
            </div>
          </div>

          {/* Kontrol Pencarian & Filter Bab */}
          <div className="p-5 space-y-4 print:hidden">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari topik di buku panduan (misal: Toolman, RFID, umur pakai, rak, CSV, handover, sesi)..."
                aria-label="Cari topik di buku panduan"
                className="w-full min-h-[44px] pl-10 pr-10 py-2 bg-white border border-slate-300 rounded-md text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Hapus kata kunci pencarian"
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveChapterId('ALL')}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                  activeChapterId === 'ALL'
                    ? 'bg-[#1E40AF] text-white border-[#1E40AF]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                Semua Bab (BAB 1–6)
              </button>
              {GUIDEBOOK_CHAPTERS.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveChapterId(ch.id)}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                    activeChapterId === ch.id
                      ? 'bg-[#1E40AF] text-white border-[#1E40AF]'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {ch.number}
                </button>
              ))}
            </div>
          </div>

          {/* Daftar Isi Cepat */}
          <div className="border-t border-slate-200 px-5 py-4 bg-slate-50/70">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-3">
              Daftar Isi Buku Panduan ({GUIDEBOOK_META.version})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2.5 text-sm">
              {GUIDEBOOK_CHAPTERS.map((ch) => (
                <div key={`toc-${ch.id}`} className="space-y-1">
                  <a
                    href={`#${ch.id}`}
                    onClick={() => {
                      if (activeChapterId !== 'ALL') setActiveChapterId('ALL');
                    }}
                    className="font-semibold text-[#1E40AF] hover:underline block"
                  >
                    {ch.number}: {ch.title}
                  </a>
                  <ul className="space-y-0.5 pl-3 text-xs text-slate-600">
                    {ch.sections.map((sec) => (
                      <li key={`toc-sec-${sec.id}`}>
                        <a
                          href={`#${sec.id}`}
                          onClick={() => {
                            if (activeChapterId !== 'ALL') {
                              setActiveChapterId('ALL');
                            }
                          }}
                          className="hover:text-slate-900 hover:underline"
                        >
                          {sec.code} {sec.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Konten Bab Buku Panduan */}
        {filteredChapters.length === 0 ? (
          <section className="bg-white border border-slate-200 rounded-lg p-8 text-center">
            <p className="text-sm font-semibold text-slate-900">
              Topik yang Anda cari tidak ditemukan di Buku Panduan.
            </p>
            <p className="text-sm text-slate-600 mt-1">
              Coba kata kunci lain atau tampilkan semua bab.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setActiveChapterId('ALL');
              }}
              className="mt-4 inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-md border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Reset Filter Panduan
            </button>
          </section>
        ) : (
          <div className="space-y-6">
            {filteredChapters.map((chapter) => (
              <section
                key={chapter.id}
                id={chapter.id}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden scroll-mt-20"
              >
                <div className="bg-slate-50 border-b border-slate-200 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-[#1E40AF]">
                      {chapter.number}
                    </span>
                    <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                      {chapter.title}
                    </h2>
                    <p className="text-sm text-slate-600 mt-1">
                      {chapter.summary}
                    </p>
                  </div>
                  {chapter.actionLink && chapter.actionLabel ? (
                    <Link
                      href={chapter.actionLink}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 shrink-0 print:hidden"
                    >
                      <span>{chapter.actionLabel}</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Link>
                  ) : null}
                </div>

                <div className="divide-y divide-slate-200">
                  {chapter.sections.map((section) => (
                    <article
                      key={section.id}
                      id={section.id}
                      className="p-5 space-y-4 scroll-mt-20"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-slate-900">
                          <span className="text-[#1E40AF] mr-2 font-mono text-sm">
                            {section.code}
                          </span>
                          {section.title}
                        </h3>
                        {section.actionLink ? (
                          <Link
                            href={section.actionLink}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#1E40AF] hover:underline print:hidden"
                          >
                            <span>{section.actionLabel ?? 'Buka Menu'}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </Link>
                        ) : null}
                      </div>

                      <div className="space-y-3">
                        {section.blocks.map((block, bIdx) =>
                          renderBlock(block, `${section.id}-b-${bIdx}`)
                        )}
                      </div>

                      {section.subheadings && section.subheadings.length > 0 ? (
                        <div className="space-y-4 pt-2 border-t border-slate-100">
                          {section.subheadings.map((sub, sIdx) => (
                            <div
                              key={`${section.id}-sub-${sIdx}`}
                              className="space-y-2.5"
                            >
                              <h4 className="text-sm font-semibold text-slate-900">
                                {sub.title}
                              </h4>
                              <div className="space-y-2.5">
                                {sub.blocks.map((block, sbIdx) =>
                                  renderBlock(
                                    block,
                                    `${section.id}-sub-${sIdx}-b-${sbIdx}`
                                  )
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
