'use client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Barcode } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { Pagination } from '@/components/ui/Pagination';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { ExpandableMetaLine } from '@/components/ui/ExpandableMetaLine';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import type { PrintableToolUnit } from '@/components/qr/QrStickerModal';

const ImportExcelModal = dynamic(
  () => import('@/components/modals/ImportExcelModal').then((m) => m.ImportExcelModal),
  { ssr: false }
);
const BarcodeStickerModal = dynamic(
  () => import('@/components/qr/QrStickerModal').then((m) => m.BarcodeStickerModal),
  { ssr: false }
);

interface ToolUnitItem extends PrintableToolUnit {
  toolId: string;
  usedLifeMinutes: number;
  resharpenCount: number;
  status: string;
  notes?: string | null;
  loanItems?: Array<{
    currentHolder?: { nik: string; name: string; shift?: string | null } | null;
    loanTransaction?: { transactionNumber: string; employee?: { nik: string; name: string } | null } | null;
  }>;
}

interface Tool {
  id: string;
  code: string;
  name: string;
  categoryId: string;
  category: { id: string; name: string };
  specifications?: string;
  unit: string;
  price?: number;
  maxLifeMinutes?: number;
  lifeAlertPercent?: number;
  totalStock: number;
  availableStock: number;
  borrowedStock: number;
  repairStock: number;
  scrapStock: number;
  location: string;
  condition: string;
  status: string;
}

interface ToolDetail extends Tool {
  loanItems?: Array<{
    id: string;
    quantity: number;
    status: string;
    loanTransaction?: {
      transactionNumber?: string;
      expectedReturnDate?: string;
      employee?: { name: string; nik: string } | null;
    } | null;
  }>;
}

export default function MasterToolPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [tools, setTools] = useState<Tool[]>([]);
  const [loading, setLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // Debounce search to prevent query spam and eliminate loading flicker
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Modals state
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [editingTool, setEditingTool] = useState<Tool | null>(null);
  const [detailTool, setDetailTool] = useState<ToolDetail | null>(null);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);

  // Unit & Barcode Stiker Management Modal
  const [unitsModalTool, setUnitsModalTool] = useState<Tool | null>(null);
  const [unitsList, setUnitsList] = useState<ToolUnitItem[]>([]);
  const [unitsLoading, setUnitsLoading] = useState(false);
  const [addUnitQty, setAddUnitQty] = useState('1');
  const [isAddingUnits, setIsAddingUnits] = useState(false);
  const [barcodePrintUnits, setBarcodePrintUnits] = useState<PrintableToolUnit[] | null>(null);

  // Form inputs
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formSpecs, setFormSpecs] = useState('');
  const [formUnit, setFormUnit] = useState('PCS');
  const [formStock, setFormStock] = useState('1');
  const [formPrice, setFormPrice] = useState('0');
  const [formMaxLife, setFormMaxLife] = useState('1200');
  const [formLocation, setFormLocation] = useState('');
  const [formCondition, setFormCondition] = useState('BAIK');
  const [formSubmitting, setFormSubmitting] = useState(false);

  // Load categories & initial URL search param + global search listener
  useEffect(() => {
    let cancelled = false;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlSearch = params.get('search');
      if (urlSearch !== null) {
        queueMicrotask(() => {
          if (cancelled) return;
          setSearchInput(urlSearch);
          setSearch(urlSearch);
          setPage(1);
        });
      }
    }
    const handleGlobalSearchEvent = (e: Event) => {
      const custom = e as CustomEvent<{ search?: string }>;
      if (custom.detail && typeof custom.detail.search === 'string') {
        setSearchInput(custom.detail.search);
        setSearch(custom.detail.search);
        setPage(1);
      }
    };
    window.addEventListener('ypti-global-search', handleGlobalSearchEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('ypti-global-search', handleGlobalSearchEvent);
    };
  }, []);

  useEffect(() => {
    fetch('/api/categories')
      .then((res) => res.json())
      .then((data) => {
        if (data.data) {
          setCategories(data.data);
          if (data.data.length > 0) {
            setFormCategory((prev) => prev || data.data[0].id);
          }
        }
      })
      .catch(() => {});
  }, []);

  const fetchTools = useCallback(async () => {
    setIsFetching(true);
    try {
      const query = new URLSearchParams({
        search,
        category: categoryFilter,
        page: String(page),
        limit: String(pageSize),
      });
      const res = await fetch(`/api/tools?${query.toString()}`);
      if (res.ok) {
        const json = await res.json();
        setTools(json.data || []);
        setTotalPages(json.pagination?.totalPages || 1);
        setTotalCount(json.pagination?.total || 0);
      }
    } catch {
      showToast('Gagal memuat master tool.', 'error');
    } finally {
      setLoading(false);
      setIsFetching(false);
    }
  }, [search, categoryFilter, page, pageSize, showToast]);

  useEffect(() => {
    let active = true;
    const loadTools = async () => {
      try {
        const query = new URLSearchParams({
          search,
          category: categoryFilter,
          page: String(page),
          limit: String(pageSize),
        });
        const res = await fetch(`/api/tools?${query.toString()}`);
        if (res.ok && active) {
          const json = await res.json();
          setTools(json.data || []);
          setTotalPages(json.pagination?.totalPages || 1);
          setTotalCount(json.pagination?.total || 0);
        }
      } catch {
        if (active) showToast('Gagal memuat master tool.', 'error');
      } finally {
        if (active) {
          setLoading(false);
          setIsFetching(false);
        }
      }
    };
    void loadTools();
    return () => {
      active = false;
    };
  }, [search, categoryFilter, page, pageSize, showToast]);

  const handleOpenAdd = () => {
    setEditingTool(null);
    setFormCode('');
    setFormName('');
    setFormSpecs('');
    setFormUnit('PCS');
    setFormStock('5');
    setFormPrice('250000');
    setFormMaxLife('1200');
    setFormLocation('Rak A-01-A');
    setFormCondition('BAIK');
    setIsAddOpen(true);
  };

  const handleOpenEdit = (tool: Tool) => {
    setEditingTool(tool);
    setFormCode(tool.code);
    setFormName(tool.name);
    setFormCategory(tool.categoryId);
    setFormSpecs(tool.specifications || '');
    setFormUnit(tool.unit);
    setFormStock(String(tool.totalStock));
    setFormPrice(String(tool.price ?? 0));
    setFormMaxLife(String(tool.maxLifeMinutes ?? 1200));
    setFormLocation(tool.location);
    setFormCondition(tool.condition);
    setIsAddOpen(true);
  };

  const handleOpenUnitsModal = async (tool: Tool) => {
    setUnitsModalTool(tool);
    setUnitsLoading(true);
    setUnitsList([]);
    setAddUnitQty('1');
    try {
      const res = await fetch(`/api/tool-units?toolId=${tool.id}`);
      if (res.ok) {
        const json = await res.json();
        setUnitsList(json.data || []);
      } else {
        showToast('Gagal memuat daftar unit tool.', 'error');
      }
    } catch {
      showToast('Gagal memuat daftar unit tool.', 'error');
    } finally {
      setUnitsLoading(false);
    }
  };

  const handleAddMoreUnits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unitsModalTool) return;
    const qty = parseInt(addUnitQty, 10);
    if (!qty || qty <= 0) {
      showToast('Jumlah unit tambahan minimal 1.', 'error');
      return;
    }

    setIsAddingUnits(true);
    try {
      const res = await fetch('/api/tool-units', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toolId: unitsModalTool.id,
          quantity: qty,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal generate unit barcode baru.', 'error');
      } else {
        showToast(`${qty} unit barcode baru berhasil dibuat dan masuk stok.`, 'success');
        await handleOpenUnitsModal(unitsModalTool);
        fetchTools();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsAddingUnits(false);
    }
  };

  const handleResharpenUnit = async (unit: ToolUnitItem) => {
    const ok = await confirm({
      title: 'Konfirmasi Selesai Asah / Reset Umur Pakai',
      message: `Reset umur pakai unit ${unit.unitCode} kembali ke ${unit.maxLifeMinutes.toLocaleString('id-ID')} menit dan ubah status menjadi TERSEDIA?`,
      confirmText: 'Reset Umur Pakai',
      cancelText: 'Batal',
      type: 'primary',
    });
    if (!ok || !unitsModalTool) return;

    try {
      const res = await fetch(`/api/tool-units/${unit.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESHARPEN' }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal reset umur pakai unit.', 'error');
      } else {
        showToast(`Unit ${unit.unitCode} berhasil diasah ulang & siap dipinjam kembali.`, 'success');
        invalidateDashboardSummaryCache();
        await handleOpenUnitsModal(unitsModalTool);
        fetchTools();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    }
  };

  const handleOpenDetail = async (toolId: string) => {
    try {
      const res = await fetch(`/api/tools/${toolId}`);
      if (res.ok) {
        const json = await res.json();
        setDetailTool(json.data);
      }
    } catch {
      showToast('Gagal memuat detail tool', 'error');
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCode || !formName || !formCategory || !formLocation) {
      showToast('Mohon lengkapi seluruh kolom wajib.', 'error');
      return;
    }

    setFormSubmitting(true);
    try {
      const payload = {
        code: formCode,
        name: formName,
        categoryId: formCategory,
        specifications: formSpecs,
        unit: formUnit,
        totalStock: parseInt(formStock, 10),
        price: parseInt(formPrice || '0', 10) || 0,
        maxLifeMinutes: parseInt(formMaxLife || '1200', 10) || 1200,
        location: formLocation,
        condition: formCondition,
      };

      let res;
      if (editingTool) {
        res = await fetch(`/api/tools/${editingTool.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        res = await fetch('/api/tools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menyimpan data tool.', 'error');
      } else {
        showToast(editingTool ? 'Tool berhasil diperbarui!' : 'Tool baru berhasil ditambahkan!', 'success');
        invalidateDashboardSummaryCache();
        setIsAddOpen(false);
        fetchTools();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi.', 'error');
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleDeleteTool = async (toolId: string, toolCode: string) => {
    const ok = await confirm({
      title: 'Konfirmasi Penonaktifan Tool',
      message: `Konfirmasi penonaktifan / penghapusan master tool "${toolCode}"? Data terkait unit ini tidak akan dapat dipinjamkan kembali.`,
      confirmText: 'Nonaktifkan Tool',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;

    setIsDeleting(toolId);
    try {
      const res = await fetch(`/api/tools/${toolId}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal menghapus tool.', 'error');
      } else {
        showToast(json.message || 'Tool berhasil diproses.', 'success');
        invalidateDashboardSummaryCache();
        fetchTools();
      }
    } catch {
      showToast('Terjadi kesalahan saat menghapus.', 'error');
    } finally {
      setIsDeleting(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-4">
        {/* Header Bar matching ERP Titian Pic 3/4/5 */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h1 className="text-sm sm:text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              Data Tool &amp; Perkakas Mesin
            </h1>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              ({totalCount} data)
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={handleOpenAdd}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors inline-flex items-center justify-center sm:order-last whitespace-nowrap cursor-pointer"
            >
              + Tambah Tool
            </button>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <RefreshButton onRefresh={fetchTools} loading={loading} />
              <button
                type="button"
                onClick={() => setIsImportOpen(true)}
                className="flex-1 sm:flex-initial min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Impor Excel
              </button>

              <button
                type="button"
                onClick={() => window.open('/api/excel/export?type=tools', '_blank')}
                className="flex-1 sm:flex-initial min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Ekspor Excel
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Search Bar - Flat inline layout */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
          <div className="w-full sm:max-w-xs relative">
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Cari kode, nama perkakas, spesifikasi..."
              className="w-full bg-slate-50 border border-slate-200 rounded px-3 py-1.5 text-xs text-slate-800 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF] focus:bg-white transition-colors"
            />
            {isFetching && (
              <span className="absolute right-2.5 top-2 text-[11px] text-slate-600 font-semibold">
                Memuat...
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <select
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(1);
              }}
              className="w-full sm:w-auto max-w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-2 sm:py-1.5 text-xs text-slate-700 focus:outline-none focus:border-[#1E40AF]"
            >
              <option value="">Semua Kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* High-density Enterprise Table with persistent rows during background fetch */}
        {loading && tools.length === 0 ? (
          <div className="border-t border-slate-200 mt-2">
            <SkeletonTable rows={8} cols={12} />
          </div>
        ) : tools.length === 0 ? (
          <EmptyState
            title="Perkakas Tidak Ditemukan"
            description="Tidak ada data perkakas yang cocok dengan kriteria pencarian atau kategori ini."
            actionLabel="Reset Filter"
            onAction={() => { setSearchInput(''); setSearch(''); setCategoryFilter(''); setPage(1); }}
            className="border-t border-slate-200 mt-2"
          />
        ) : (
          <div className={`border-t border-slate-200 mt-2 transition-opacity duration-150 ${isFetching ? 'opacity-60' : 'opacity-100'}`}>
            {/* Mobile Card View (< 768px) */}
            <div className="md:hidden divide-y divide-slate-200 bg-white border-x border-b border-slate-200 rounded-b">
              {tools.map((t) => (
                <div key={t.id} className="p-3.5 space-y-2.5 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900">{t.code}</div>
                        <div className="text-[13px] font-bold text-slate-900 leading-snug mt-0.5">{t.name}</div>
                      </div>
                      <span className={`shrink-0 text-xs font-bold ${t.status === 'AKTIF' ? 'text-[#1E40AF]' : 'text-slate-600'}`}>
                        {t.status}
                      </span>
                    </div>
                    <ExpandableMetaLine text={`${t.category?.name || '-'} · Rak ${t.location}`} />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-center tabular-nums">
                    <div>
                      <div className="text-[11px] text-slate-600">Total</div>
                      <div className="font-bold text-slate-900">{t.totalStock} {t.unit}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-600">Siap</div>
                      <div className="font-bold text-[#1E40AF]">{t.availableStock}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-600">Umur Std</div>
                      <div className="font-bold text-slate-800">{(t.maxLifeMinutes || 1200).toLocaleString('id-ID')} m</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleOpenUnitsModal(t)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-[#1E40AF] font-semibold text-xs hover:bg-blue-50 cursor-pointer"
                    >
                      Unit QR
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenDetail(t.id)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      Detail
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(t)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTool(t.id, t.code)}
                      disabled={isDeleting === t.id}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-[#991B1B] font-semibold text-xs hover:bg-red-50 cursor-pointer disabled:opacity-40"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="min-w-[1000px] w-full text-left text-xs">
                <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-heading font-bold uppercase tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3 whitespace-nowrap">KODE</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">NAMA PERALATAN</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">KATEGORI</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">SPESIFIKASI TEKNIS</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">SATUAN</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">HARGA (RP)</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">UMUR PAKAI</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TOTAL</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TERSEDIA</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">DIPINJAM</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">LOKASI RAK</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">KONDISI</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tools.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">
                        {t.code}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {t.name}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {t.category?.name || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-[220px] truncate" title={t.specifications || ''}>
                        {t.specifications || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-center text-slate-600 whitespace-nowrap">
                        {t.unit}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap tabular-nums">
                        {t.price && t.price > 0 ? t.price.toLocaleString('id-ID') : '-'}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap tabular-nums">
                        {(t.maxLifeMinutes || 1200).toLocaleString('id-ID')} mnt
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-900 whitespace-nowrap tabular-nums">
                        {t.totalStock}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-[#1E40AF] whitespace-nowrap tabular-nums">
                        {t.availableStock}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-600 whitespace-nowrap tabular-nums">
                        {t.borrowedStock}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {t.location}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap font-medium text-[11px]">
                        {t.condition === 'BAIK' ? (
                          <span className="text-slate-700">{t.condition}</span>
                        ) : t.condition === 'PERAWATAN' ? (
                          <span className="text-[#1E40AF] font-semibold">{t.condition}</span>
                        ) : (
                          <span className="text-slate-900 font-bold">{t.condition}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap font-semibold text-xs">
                        {t.status === 'AKTIF' ? (
                          <span className="text-[#1E40AF]">{t.status}</span>
                        ) : (
                          <span className="text-slate-600">{t.status}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenUnitsModal(t)}
                            aria-label="Kelola Unit & Stiker Barcode"
                            title="Kelola Unit & Stiker Barcode"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-[#1E40AF] hover:bg-blue-50 hover:border-[#1E40AF] flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Barcode className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(t.id)}
                            aria-label="Detail Perkakas"
                            title="Detail Perkakas"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
                              />
                              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(t)}
                            aria-label="Edit Data Perkakas"
                            title="Edit Data Perkakas"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-400 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
                              />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTool(t.id, t.code)}
                            disabled={isDeleting === t.id}
                            aria-label="Hapus Perkakas"
                            title="Hapus Perkakas"
                            className="w-8 h-8 rounded border border-slate-300 bg-white text-[#991B1B] hover:bg-red-50 hover:border-[#991B1B] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                              />
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

          {/* Reusable Enterprise Pagination */}
          <Pagination
            currentPage={page}
            totalPages={totalPages}
            totalItems={totalCount}
            pageSize={pageSize}
            onPageChange={(p) => setPage(p)}
            onPageSizeChange={(newSize) => {
              setPageSize(newSize);
              setPage(1);
            }}
            pageSizeOptions={[10, 25, 50, 100]}
            itemName="perkakas / tools"
          />
      </div>

      {/* Modal Add / Edit Master Tool - Clean Enterprise Precision Form */}
      {isAddOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => setIsAddOpen(false)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
              <h2 className="text-sm font-heading font-bold text-slate-900">
                {editingTool ? `Edit Master Tool ${editingTool.code}` : 'Tambah Master Tool Baru'}
              </h2>
            </div>

            <form onSubmit={handleSubmitForm} className="p-4 sm:p-5 space-y-3.5 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kode Tool *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!!editingTool}
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value.toUpperCase())}
                    placeholder="Contoh: TOL-010"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 uppercase focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kategori *
                  </label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nama Tool *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Contoh: Endmill Carbide 4 Flute D12"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Spesifikasi &amp; Parameter Teknis
                </label>
                <textarea
                  rows={2}
                  value={formSpecs}
                  onChange={(e) => setFormSpecs(e.target.value)}
                  placeholder="Contoh: Solid Carbide, AlTiN Coating, HRC 55, Shank 12mm"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Satuan *
                  </label>
                  <input
                    type="text"
                    value={formUnit}
                    onChange={(e) => setFormUnit(e.target.value.toUpperCase())}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 uppercase focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Total Stok *
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={formStock}
                    onChange={(e) => setFormStock(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kondisi
                  </label>
                  <select
                    value={formCondition}
                    onChange={(e) => setFormCondition(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  >
                    <option value="BAIK">BAIK</option>
                    <option value="PERAWATAN">PERAWATAN</option>
                    <option value="RUSAK">RUSAK</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Harga Satuan (Rp)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={formPrice}
                    onChange={(e) => setFormPrice(e.target.value)}
                    placeholder="Contoh: 450000"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Batas Umur Pakai (Menit) *
                  </label>
                  <input
                    type="number"
                    min="10"
                    required
                    value={formMaxLife}
                    onChange={(e) => setFormMaxLife(e.target.value)}
                    placeholder="Contoh: 1200"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Lokasi Penyimpanan Rak / Kabinet *
                </label>
                <input
                  type="text"
                  required
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                  placeholder="Contoh: Rak A-02-B atau Kabinet QC-01"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded border border-slate-300"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={formSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded transition-colors"
                >
                  {formSubmitting ? 'Menyimpan...' : editingTool ? 'Simpan Perubahan' : 'Tambah Tool'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Detail & Histori Tool */}
      {detailTool && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in duration-150"
          onClick={() => setDetailTool(null)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-2xl w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-sm font-heading font-bold text-slate-900">
                Detail &amp; Histori {detailTool.code} ({detailTool.name})
              </h2>
            </div>

            <div className="p-5 space-y-4 text-xs overflow-y-auto max-h-[75vh]">
              {/* Info grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-slate-50 border border-slate-200 rounded">
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Total Unit</span>
                  <p className="font-bold text-sm text-slate-900 tabular-nums">{detailTool.totalStock} {detailTool.unit}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Tersedia</span>
                  <p className="font-bold text-sm text-[#1E40AF] tabular-nums">{detailTool.availableStock}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Sedang Dipinjam</span>
                  <p className="font-bold text-sm text-slate-600 tabular-nums">{detailTool.borrowedStock}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Lokasi Rak</span>
                  <p className="font-bold text-sm text-slate-800">{detailTool.location}</p>
                </div>
              </div>

              <div>
                <span className="font-semibold text-slate-800">Spesifikasi Lengkap</span>
                <p className="mt-1 p-2.5 bg-slate-50 border border-slate-200 rounded text-slate-700 leading-relaxed">
                  {detailTool.specifications || 'Tidak ada spesifikasi khusus tercatat.'}
                </p>
              </div>

              {/* History Table */}
              <div>
                <span className="font-semibold text-slate-800">10 Histori Peminjaman Terakhir</span>
                <div className="mt-2 border border-slate-200 rounded overflow-x-auto">
                  <table className="w-full text-left min-w-[520px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                      <tr>
                        <th className="py-2 px-2.5">No. Transaksi</th>
                        <th className="py-2 px-2.5">Peminjam</th>
                        <th className="py-2 px-2.5 text-center">Jumlah</th>
                        <th className="py-2 px-2.5">Tenggat</th>
                        <th className="py-2 px-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailTool.loanItems && detailTool.loanItems.length > 0 ? (
                        detailTool.loanItems.map((li) => (
                          <tr key={li.id} className="hover:bg-slate-50">
                            <td className="py-2 px-2.5 font-bold text-slate-900">
                              {li.loanTransaction?.transactionNumber}
                            </td>
                            <td className="py-2 px-2.5">
                              {li.loanTransaction?.employee?.name} ({li.loanTransaction?.employee?.nik})
                            </td>
                            <td className="py-2 px-2.5 text-center font-bold tabular-nums">
                              {li.quantity}
                            </td>
                            <td className="py-2 px-2.5 tabular-nums">
                              {li.loanTransaction?.expectedReturnDate
                                ? new Date(li.loanTransaction.expectedReturnDate).toLocaleDateString('id-ID')
                                : '-'}
                            </td>
                            <td className="py-2 px-2.5">
                              <span className="text-[11px] font-medium text-slate-700">
                                {li.status}
                              </span>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-slate-600">
                            Belum ada histori peminjaman untuk tool ini.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end">
              <button
                onClick={() => setDetailTool(null)}
                className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal Kelola Unit Unik & Stiker Barcode 1D */}
      {unitsModalTool && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
          onClick={() => setUnitsModalTool(null)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-heading font-bold text-slate-900">
                  Daftar Unit Barcode &amp; Sisa Umur Pakai — {unitsModalTool.code}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {unitsModalTool.name} | Harga Rp{(unitsModalTool.price || 0).toLocaleString('id-ID')} | Batas Umur {(unitsModalTool.maxLifeMinutes || 1200).toLocaleString('id-ID')} menit
                </p>
              </div>
              <div className="flex items-center gap-2">
                {unitsList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBarcodePrintUnits(unitsList)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded transition-colors cursor-pointer"
                  >
                    Cetak Semua Stiker Barcode ({unitsList.length})
                  </button>
                )}
              </div>
            </div>

            <div className="p-4 space-y-4 overflow-y-auto text-xs">
              {/* Bar Tambah Stok & Auto-Generate Unit Barcode Baru */}
              <form
                onSubmit={handleAddMoreUnits}
                className="flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-3 pb-3 border-b border-slate-200"
              >
                <div className="space-y-1">
                  <div className="font-semibold text-slate-800">Tambah Stok Unit Baru &amp; Generate Barcode Otomatis</div>
                  <div className="text-[11px] text-slate-500">
                    Unit yang ditambahkan otomatis menambah total stok tersedia dan langsung siap dicetak stiker barcode 1D-nya.
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="number"
                    min="1"
                    max="200"
                    value={addUnitQty}
                    onChange={(e) => setAddUnitQty(e.target.value)}
                    className="w-20 bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-bold tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                  <button
                    type="submit"
                    disabled={isAddingUnits}
                    className="px-3.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {isAddingUnits ? 'Membuat...' : '+ Tambah Unit Barcode'}
                  </button>
                </div>
              </form>

              {unitsLoading ? (
                <SkeletonTable rows={5} cols={6} />
              ) : unitsList.length === 0 ? (
                <EmptyState
                  title="Belum Ada Unit Barcode Terdaftar"
                  description="Gunakan formulir di atas untuk membuat kode unit barcode pertama bagi perkakas ini."
                />
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded">
                  <table className="w-full text-left text-xs min-w-[700px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold uppercase tracking-wider">
                      <tr>
                        <th className="py-2 px-3">KODE UNIT BARCODE</th>
                        <th className="py-2 px-3">STATUS</th>
                        <th className="py-2 px-3">PEMEGANG / LOKASI</th>
                        <th className="py-2 px-3 w-48">SISA UMUR PAKAI</th>
                        <th className="py-2 px-3 text-center">ASAH KE</th>
                        <th className="py-2 px-3 text-right">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {unitsList.map((u) => {
                        const pct =
                          u.maxLifeMinutes > 0
                            ? Math.max(0, Math.min(100, Math.round((u.remainingLifeMinutes / u.maxLifeMinutes) * 100)))
                            : 0;
                        const activeLoan = u.loanItems?.[0];
                        const holder = activeLoan?.currentHolder || activeLoan?.loanTransaction?.employee;

                        return (
                          <tr key={u.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                              {u.unitCode}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <span
                                className={`text-[11px] font-semibold ${
                                  u.status === 'TERSEDIA'
                                    ? 'text-emerald-800'
                                    : u.status === 'PERLU_ASAH'
                                    ? 'text-[#92400E]'
                                    : u.status === 'RUSAK' || u.status === 'HILANG'
                                    ? 'text-[#991B1B]'
                                    : 'text-slate-700'
                                }`}
                              >
                                {u.status}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-700">
                              {holder ? `${holder.name} (${holder.nik})` : unitsModalTool.location}
                            </td>
                            <td className="py-2 px-3">
                              <div className="space-y-1">
                                <div className="flex items-center justify-between text-[11px] tabular-nums">
                                  <span className={pct <= 15 ? 'font-bold text-red-800' : 'font-semibold text-slate-800'}>
                                    {u.remainingLifeMinutes.toLocaleString('id-ID')} / {u.maxLifeMinutes.toLocaleString('id-ID')} mnt
                                  </span>
                                  <span className="text-slate-500">{pct}%</span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${pct <= 15 ? 'bg-red-700' : 'bg-[#1E40AF]'}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="py-2 px-3 text-center tabular-nums text-slate-600">
                              {u.resharpenCount}x
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap space-x-2">
                              <button
                                type="button"
                                onClick={() => setBarcodePrintUnits([u])}
                                className="text-[#1E40AF] hover:underline font-semibold cursor-pointer"
                              >
                                Cetak Barcode
                              </button>
                              {(u.status === 'PERLU_ASAH' || u.status === 'RUSAK' || pct <= 15) &&
                                u.status !== 'DIPINJAM' &&
                                u.status !== 'DISIAPKAN' && (
                                  <button
                                    type="button"
                                    onClick={() => handleResharpenUnit(u)}
                                    className="text-slate-800 hover:underline font-semibold cursor-pointer"
                                  >
                                    Reset Asah
                                  </button>
                                )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setUnitsModalTool(null)}
                className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Cetak Stiker Barcode 1D */}
      {unitsModalTool && barcodePrintUnits && (
        <BarcodeStickerModal
          isOpen={true}
          onClose={() => setBarcodePrintUnits(null)}
          toolCode={unitsModalTool.code}
          toolName={unitsModalTool.name}
          toolSpecs={unitsModalTool.specifications}
          units={barcodePrintUnits}
        />
      )}

      {/* Modal Import Excel */}
      {isImportOpen && (
        <ImportExcelModal
          isOpen={true}
          onClose={() => setIsImportOpen(false)}
          onSuccess={fetchTools}
        />
      )}
    </AppShell>
  );
}
