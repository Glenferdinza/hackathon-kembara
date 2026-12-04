'use client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { Pagination } from '@/components/ui/Pagination';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { ExpandableMetaLine } from '@/components/ui/ExpandableMetaLine';
import { ReasonPromptDialog } from '@/components/ui/ReasonPromptDialog';
import { ItemImageField } from '@/components/ui/ItemImageField';
import { StorageLocationPicker } from '@/components/ui/StorageLocationPicker';
import { StorageLocationsModal } from '@/components/modals/StorageLocationsModal';
import { useActiveUserRole } from '@/lib/active-user-client';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';

const ImportExcelModal = dynamic(
  () => import('@/components/modals/ImportExcelModal').then((m) => m.ImportExcelModal),
  { ssr: false }
);
const ExportExcelModal = dynamic(
  () => import('@/components/modals/ExportExcelModal').then((m) => m.ExportExcelModal),
  { ssr: false }
);

interface Inventory {
  id: string;
  code: string;
  name: string;
  categoryId: string;
  category: { id: string; name: string };
  brand?: string;
  model?: string;
  serialNumber?: string;
  trackingType: 'INDIVIDUAL' | 'QUANTITATIVE';
  unit: string;
  totalStock: number;
  availableStock: number;
  borrowedStock: number;
  repairStock: number;
  scrapStock: number;
  location: string;
  rack?: string | null;
  storageSlotId?: string | null;
  imageUpdatedAt?: string | null;
  condition: string;
  status: string;
}

function inventoryImageUrl(inv: { id: string; imageUpdatedAt?: string | null }): string | null {
  return inv.imageUpdatedAt
    ? `/api/inventories/${inv.id}/image?v=${encodeURIComponent(inv.imageUpdatedAt)}`
    : null;
}

interface InventoryLoanItem {
  id: string;
  quantity: number;
  status: string;
  loanTransaction?: {
    transactionNumber?: string;
    expectedReturnDate?: string;
    employee?: { name?: string; nik?: string } | null;
  } | null;
}

interface InventoryDetail extends Inventory {
  loanItems?: InventoryLoanItem[];
}

function getInitialUrlSearch(): string {
  if (typeof window !== 'undefined') {
    return new URLSearchParams(window.location.search).get('search') || '';
  }
  return '';
}

export default function MasterInventoryPage() {
  const { showToast } = useToast();
  const [inventories, setInventories] = useState<Inventory[]>([]);
  const [loading, setLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [searchInput, setSearchInput] = useState(getInitialUrlSearch);
  const [search, setSearch] = useState(getInitialUrlSearch);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [trackingFilter, setTrackingFilter] = useState('');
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
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isLocationsModalOpen, setIsLocationsModalOpen] = useState(false);
  const [editingInv, setEditingInv] = useState<Inventory | null>(null);
  const [detailInv, setDetailInv] = useState<InventoryDetail | null>(null);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);

  // Form inputs
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formModel, setFormModel] = useState('');
  const [formSerialNumber, setFormSerialNumber] = useState('');
  const [formTrackingType, setFormTrackingType] = useState<'INDIVIDUAL' | 'QUANTITATIVE'>('INDIVIDUAL');
  const [formUnit, setFormUnit] = useState('UNIT');
  const [formStock, setFormStock] = useState('1');
  const [formStorageSlotId, setFormStorageSlotId] = useState<string | null>(null);
  const [formLocation, setFormLocation] = useState('');
  const [formRack, setFormRack] = useState('');
  const [formImage, setFormImage] = useState<string | null | undefined>(undefined);
  const [formStockNote, setFormStockNote] = useState('');
  const [formCondition, setFormCondition] = useState('BAIK');
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; code: string } | null>(null);
  const activeRole = useActiveUserRole();
  const isSuperAdmin = activeRole === 'SUPER_ADMIN';

  useEffect(() => {
    const handleGlobalSearchEvent = (e: Event) => {
      const custom = e as CustomEvent<{ search?: string }>;
      if (custom.detail && typeof custom.detail.search === 'string') {
        setSearchInput(custom.detail.search);
        setSearch(custom.detail.search);
        setPage(1);
      }
    };
    window.addEventListener('ypti-global-search', handleGlobalSearchEvent);
    return () => window.removeEventListener('ypti-global-search', handleGlobalSearchEvent);
  }, []);

  useEffect(() => {
    fetch('/api/categories')
      .then(async (res) => {
        if (!res.ok) {
          showToast('Gagal memuat daftar kategori inventaris.', 'error');
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.data)) {
          const allCats = data.data as Array<{ id: string; name: string; itemType?: string }>;
          const invCats = allCats.filter((c) => !c.itemType || c.itemType === 'INVENTORY');
          const effective = invCats.length > 0 ? invCats : allCats;
          setCategories(effective);
          if (effective.length > 0) {
            setFormCategory((prev) => prev || effective[0].id);
          }
        }
      })
      .catch(() => {
        showToast('Koneksi gagal saat memuat kategori inventaris.', 'error');
      });
  }, [showToast]);

  const fetchInventories = useCallback(
    async (signal?: AbortSignal) => {
      setIsFetching(true);
      try {
        const query = new URLSearchParams({
          search,
          category: categoryFilter,
          trackingType: trackingFilter,
          page: String(page),
          limit: String(pageSize),
        });
        const res = await fetch(`/api/inventories?${query.toString()}`, { signal });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          showToast(errJson.error || 'Gagal memuat master inventaris.', 'error');
          return;
        }
        const json = await res.json().catch(() => ({}));
        const nextTotalPages = Math.max(1, json.pagination?.totalPages || 1);
        setInventories(json.data || []);
        setTotalPages(nextTotalPages);
        setTotalCount(json.pagination?.total || 0);
        if (page > nextTotalPages) {
          setPage(nextTotalPages);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        showToast('Gagal memuat master inventaris.', 'error');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setIsFetching(false);
        }
      }
    },
    [search, categoryFilter, trackingFilter, page, pageSize, showToast]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchInventories(controller.signal);
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [fetchInventories]);

  const handleOpenAdd = () => {
    setEditingInv(null);
    setFormCode('');
    setFormName('');
    setFormBrand('');
    setFormModel('');
    setFormSerialNumber('');
    setFormTrackingType('INDIVIDUAL');
    setFormUnit('UNIT');
    setFormStock('1');
    setFormStorageSlotId(null);
    setFormLocation('');
    setFormRack('');
    setFormImage(undefined);
    setFormStockNote('');
    setFormCondition('BAIK');
    setIsAddOpen(true);
  };

  const handleOpenEdit = (inv: Inventory) => {
    setEditingInv(inv);
    setFormCode(inv.code);
    setFormName(inv.name);
    setFormCategory(inv.categoryId);
    setFormBrand(inv.brand || '');
    setFormModel(inv.model || '');
    setFormSerialNumber(inv.serialNumber || '');
    setFormTrackingType(inv.trackingType);
    setFormUnit(inv.unit);
    setFormStock(String(inv.totalStock));
    setFormStorageSlotId(inv.storageSlotId || null);
    setFormLocation(inv.location);
    setFormRack(inv.rack || '');
    setFormImage(undefined);
    setFormStockNote('');
    setFormCondition(inv.condition);
    setIsAddOpen(true);
  };

  const handleOpenDetail = async (id: string) => {
    try {
      const res = await fetch(`/api/inventories/${id}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat detail inventaris.', 'error');
        return;
      }
      setDetailInv(json.data);
    } catch {
      showToast('Gagal memuat detail inventaris', 'error');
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
        brand: formBrand,
        model: formModel,
        serialNumber: formSerialNumber,
        trackingType: formTrackingType,
        unit: formUnit,
        totalStock: formTrackingType === 'INDIVIDUAL' ? 1 : parseInt(formStock, 10),
        storageSlotId: formStorageSlotId,
        location: formLocation,
        rack: formRack,
        condition: formCondition,
        stockNote: formStockNote,
        ...(formImage !== undefined ? { imageData: formImage } : {}),
      };

      let res;
      if (editingInv) {
        res = await fetch(`/api/inventories/${editingInv.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        res = await fetch('/api/inventories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menyimpan data inventaris.', 'error');
      } else {
        showToast(
          json.message || (editingInv ? 'Inventaris berhasil diperbarui!' : 'Inventaris baru berhasil ditambahkan!'),
          json.pendingApproval ? 'info' : 'success'
        );
        invalidateDashboardSummaryCache();
        setIsAddOpen(false);
        fetchInventories();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi.', 'error');
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleDeleteInventory = (id: string, code: string) => {
    setDeleteTarget({ id, code });
  };

  const submitDeleteInventory = async (reason: string) => {
    if (!deleteTarget) return;
    const { id } = deleteTarget;
    setIsDeleting(id);
    try {
      const res = await fetch(`/api/inventories/${id}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menghapus inventaris.', 'error');
      } else {
        showToast(json.message || 'Inventaris berhasil diproses.', json.pendingApproval ? 'info' : 'success');
        invalidateDashboardSummaryCache();
        fetchInventories();
      }
      setDeleteTarget(null);
    } catch {
      showToast('Terjadi kesalahan saat menghapus.', 'error');
    } finally {
      setIsDeleting(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-4">
        {/* Header Bar matching ERP Titian */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h1 className="text-sm sm:text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
              Data Inventaris &amp; Aset
            </h1>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              ({totalCount} data)
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={handleOpenAdd}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] px-4 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-md transition-colors inline-flex items-center justify-center sm:order-last whitespace-nowrap cursor-pointer"
            >
              + Tambah Inventaris
            </button>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <RefreshButton onRefresh={fetchInventories} loading={loading} />
              <button
                type="button"
                onClick={() => setIsLocationsModalOpen(true)}
                className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Kelola Rak
              </button>
              <button
                type="button"
                onClick={() => window.open('/api/excel/template?type=inventory', '_blank')}
                className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-[#1E40AF] bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Template XLSX
              </button>
              <button
                type="button"
                onClick={() => setIsImportOpen(true)}
                className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Impor CSV / Excel
              </button>

              <button
                type="button"
                onClick={() => setIsExportOpen(true)}
                className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Ekspor CSV / XLSX
              </button>
            </div>
          </div>
        </div>

        {/* Unified Card: Filter Toolbar + Mobile Cards / Desktop Table */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white">
            <div className="w-full sm:max-w-xs relative">
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cari kode, nama, serial number..."
                className="w-full min-h-[44px] sm:min-h-[36px] bg-white border border-slate-300 rounded-md px-3.5 py-1.5 text-xs text-slate-800 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF] transition-colors"
              />
              {isFetching && (
                <span className="absolute right-3 top-2 text-[11px] text-slate-600 font-semibold">
                  Memuat...
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:flex sm:items-center gap-2 w-full sm:w-auto">
              <div className="w-full sm:w-52 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Model Tracking Inventaris"
                  value={trackingFilter}
                  onChange={(val) => {
                    setTrackingFilter(val);
                    setPage(1);
                  }}
                  options={[
                    { value: '', label: 'Semua Model Tracking' },
                    { value: 'INDIVIDUAL', label: 'Individual (Serial Number)' },
                    { value: 'QUANTITATIVE', label: 'Kuantitatif (Massal)' },
                  ]}
                />
              </div>

              <div className="w-full sm:w-52 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Kategori Inventaris"
                  value={categoryFilter}
                  onChange={(val) => {
                    setCategoryFilter(val);
                    setPage(1);
                  }}
                  placeholder="Semua Kategori"
                  searchable={categories.length > 6}
                  searchPlaceholder="Cari kategori..."
                  options={[
                    { value: '', label: 'Semua Kategori' },
                    ...categories.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
              </div>
            </div>
          </div>

          {loading && inventories.length === 0 ? (
            <SkeletonTable rows={8} cols={12} className="p-2" />
          ) : inventories.length === 0 ? (
            <EmptyState
              title="Inventaris Tidak Ditemukan"
              description="Tidak ada data inventaris yang cocok dengan filter kategori, pelacakan, atau kata kunci pencarian."
              actionLabel="Reset Filter"
              onAction={() => { setSearchInput(''); setSearch(''); setCategoryFilter(''); setTrackingFilter(''); setPage(1); }}
            />
          ) : (
            <div className={`transition-opacity duration-150 ${isFetching ? 'opacity-60' : 'opacity-100'}`}>
              {/* Mobile Card View (< 768px) */}
              <div className="md:hidden divide-y divide-slate-100 bg-white">
              {inventories.map((i) => (
                <div key={i.id} className="p-3.5 space-y-2.5 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900">{i.code}</div>
                        <div className="text-[13px] font-bold text-slate-900 leading-snug mt-0.5">{i.name}</div>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-slate-700">
                        {i.condition}
                      </span>
                    </div>
                    <ExpandableMetaLine
                      text={`${i.category?.name || '-'} · ${i.location}${i.rack ? ` · Rak ${i.rack}` : ''}${
                        i.serialNumber ? ` · SN ${i.serialNumber}` : ''
                      }`}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-center tabular-nums">
                    <div>
                      <div className="text-[11px] text-slate-600">Total</div>
                      <div className="font-bold text-slate-900">{i.totalStock} {i.unit}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-600">Siap</div>
                      <div className="font-bold text-[#1E40AF]">{i.availableStock}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-600">Pinjam</div>
                      <div className="font-bold text-slate-700">{i.borrowedStock}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleOpenDetail(i.id)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      Detail
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(i)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-slate-700 font-semibold text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteInventory(i.id, i.code)}
                      disabled={isDeleting === i.id}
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
              <table className="min-w-[1100px] w-full text-left text-xs">
                <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-heading font-bold uppercase tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3 whitespace-nowrap">KODE</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">NAMA BARANG</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">KATEGORI</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">MEREK / MODEL</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">SERIAL NUMBER</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">MODEL ASET</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TOTAL</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TERSEDIA</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">DIPINJAM</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">LOKASI</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">RAK</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">KONDISI</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inventories.map((i) => (
                    <tr key={i.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">
                        {i.code}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {i.name}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {i.category?.name || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {i.brand ? `${i.brand} ${i.model || ''}` : '-'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {i.serialNumber || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span className="text-[11px] font-medium text-slate-600">
                          {i.trackingType === 'INDIVIDUAL' ? 'Serial Number' : 'Kuantitatif'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-900 whitespace-nowrap tabular-nums">
                        {i.totalStock} {i.unit}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-[#1E40AF] whitespace-nowrap tabular-nums">
                        {i.availableStock}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-600 whitespace-nowrap tabular-nums">
                        {i.borrowedStock}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {i.location}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {i.rack || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap font-medium text-[11px]">
                        {i.condition === 'BAIK' ? (
                          <span className="text-slate-700">{i.condition}</span>
                        ) : i.condition === 'PERAWATAN' ? (
                          <span className="text-[#1E40AF] font-semibold">{i.condition}</span>
                        ) : (
                          <span className="text-slate-900 font-bold">{i.condition}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(i.id)}
                            aria-label="Detail Inventaris"
                            title="Detail Inventaris"
                            className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-300 flex items-center justify-center transition-colors cursor-pointer"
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
                            onClick={() => handleOpenEdit(i)}
                            aria-label="Edit Data Inventaris"
                            title="Edit Data Inventaris"
                            className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 hover:border-slate-300 flex items-center justify-center transition-colors cursor-pointer"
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
                            onClick={() => handleDeleteInventory(i.id, i.code)}
                            disabled={isDeleting === i.id}
                            aria-label="Hapus Inventaris"
                            title="Hapus Inventaris"
                            className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-[#991B1B] hover:bg-red-50 hover:border-[#991B1B] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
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
        </div>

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
          itemName="inventaris"
        />
      </div>

      {/* Modal Add / Edit Inventaris - Clean Enterprise Precision Form */}
      {isAddOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => setIsAddOpen(false)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
              <h2 className="text-sm font-heading font-bold text-slate-900">
                {editingInv ? `Edit Inventaris ${editingInv.code}` : 'Tambah Inventaris Baru'}
              </h2>
            </div>

            <form onSubmit={handleSubmitForm} className="p-4 sm:p-5 space-y-3.5 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kode Inventaris *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!!editingInv}
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value.toUpperCase())}
                    placeholder="Contoh INV-010"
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
                  Nama Barang *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Contoh Digital Caliper 150mm"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Merek
                  </label>
                  <input
                    type="text"
                    value={formBrand}
                    onChange={(e) => setFormBrand(e.target.value)}
                    placeholder="Contoh Mitutoyo / Zebra"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Model / Tipe
                  </label>
                  <input
                    type="text"
                    value={formModel}
                    onChange={(e) => setFormModel(e.target.value)}
                    placeholder="Contoh 500-196-30"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>

              {/* Model Pengelolaan Barang */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded space-y-2.5">
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">
                    Model Pengelolaan Barang
                  </label>
                  <select
                    value={formTrackingType}
                    onChange={(e) => {
                      const val = e.target.value as 'INDIVIDUAL' | 'QUANTITATIVE';
                      setFormTrackingType(val);
                      if (val === 'INDIVIDUAL') {
                        setFormStock('1');
                      }
                    }}
                    className="w-full bg-white border border-slate-300 text-slate-800 rounded px-2.5 py-1.5 font-semibold focus:outline-none focus:border-[#1E40AF]"
                  >
                    <option value="INDIVIDUAL">Pelacakan Individual (Aset Berseri / Unit)</option>
                    <option value="QUANTITATIVE">Kuantitatif (Banyak Unit Sejenis)</option>
                  </select>
                </div>

                {formTrackingType === 'INDIVIDUAL' ? (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Nomor Seri (Serial Number)
                    </label>
                    <input
                      type="text"
                      value={formSerialNumber}
                      onChange={(e) => setFormSerialNumber(e.target.value)}
                      placeholder="Contoh MT-2024-9901"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Total Jumlah Unit *
                    </label>
                    <input
                      type="number"
                      min={editingInv ? '0' : '1'}
                      value={formStock}
                      onChange={(e) => setFormStock(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                )}
              </div>

              <div className={`grid grid-cols-1 ${editingInv ? 'sm:grid-cols-2' : ''} gap-3`}>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Satuan
                  </label>
                  <input
                    type="text"
                    value={formUnit}
                    onChange={(e) => setFormUnit(e.target.value.toUpperCase())}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 uppercase focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                {editingInv && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Kondisi Saat Ini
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
                )}
              </div>

              <StorageLocationPicker
                storageSlotId={formStorageSlotId}
                location={formLocation}
                rack={formRack}
                currentTotalStock={editingInv ? editingInv.totalStock : 0}
                onChange={(next) => {
                  setFormStorageSlotId(next.storageSlotId);
                  setFormLocation(next.location);
                  setFormRack(next.rack);
                }}
                onError={(msg) => showToast(msg, 'error')}
                onSuccess={(msg) => showToast(msg, 'info')}
              />

              {(() => {
                const nextStock = formTrackingType === 'INDIVIDUAL' ? 1 : parseInt(formStock, 10);
                const prevStock = editingInv?.totalStock ?? 0;
                const changed = Number.isFinite(nextStock) && (!editingInv || nextStock !== prevStock);
                if (!changed) return null;
                const needsApproval = Boolean(editingInv) && nextStock < prevStock && !isSuperAdmin;
                return (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      {!editingInv
                        ? 'Keterangan Barang Masuk (opsional)'
                        : nextStock > prevStock
                        ? `Keterangan Penambahan Stok ${prevStock} ke ${nextStock} (opsional)`
                        : `Alasan Pengurangan Stok ${prevStock} ke ${nextStock}${needsApproval ? ' *' : ''}`}
                    </label>
                    <input
                      type="text"
                      maxLength={500}
                      required={needsApproval}
                      value={formStockNote}
                      onChange={(e) => setFormStockNote(e.target.value)}
                      placeholder={
                        nextStock >= prevStock || !editingInv
                          ? 'Contoh: PO-2026-118 / Surat Jalan supplier'
                          : 'Contoh: 1 unit rusak permanen, sudah dicek QC'
                      }
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                    />
                    {needsApproval && (
                      <p className="mt-1 text-[11px] text-[#92400E]">
                        Pengurangan stok oleh Toolman dikirim sebagai pengajuan dan baru berlaku setelah disetujui Admin.
                      </p>
                    )}
                  </div>
                );
              })()}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Foto Inventaris</label>
                <ItemImageField
                  existingUrl={editingInv ? inventoryImageUrl(editingInv) : null}
                  value={formImage}
                  onChange={setFormImage}
                  onError={(msg) => showToast(msg, 'error')}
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
                  {formSubmitting ? 'Menyimpan...' : editingInv ? 'Simpan Perubahan' : 'Tambah Inventaris'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Detail & Histori Inventaris */}
      {detailInv && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          onClick={() => setDetailInv(null)}
        >
          <div
            className="bg-white rounded border border-slate-300 shadow-xl max-w-2xl w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-sm font-heading font-bold text-slate-900">
                Detail Inventaris {detailInv.code} ({detailInv.name})
              </h2>
            </div>

            <div className="p-5 space-y-4 text-xs overflow-y-auto max-h-[75vh]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-slate-50 border border-slate-200 rounded">
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Tipe Tracking</span>
                  <p className="font-bold text-slate-900">{detailInv.trackingType}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Serial Number</span>
                  <p className="font-bold text-slate-800">{detailInv.serialNumber || '-'}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Tersedia</span>
                  <p className="font-bold text-[#1E40AF] tabular-nums">{detailInv.availableStock} {detailInv.unit}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Lokasi / Rak</span>
                  <p className="font-bold text-slate-800">
                    {detailInv.location}
                    {detailInv.rack ? ` · ${detailInv.rack}` : ''}
                  </p>
                </div>
              </div>

              {inventoryImageUrl(detailInv) && (
                <div>
                  <span className="font-semibold text-slate-800">Foto Inventaris</span>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={inventoryImageUrl(detailInv) || ''}
                    alt={`Foto ${detailInv.name}`}
                    className="mt-1 max-h-56 w-auto rounded border border-slate-200 bg-white object-contain"
                  />
                </div>
              )}

              {/* History Table */}
              <div>
                <span className="font-semibold text-slate-800">Histori Peminjaman</span>
                <div className="mt-2 border border-slate-200 rounded overflow-x-auto">
                  <table className="w-full text-left min-w-[520px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-heading font-bold">
                      <tr>
                        <th className="py-2 px-2.5">No. Transaksi</th>
                        <th className="py-2 px-2.5">Peminjam</th>
                        <th className="py-2 px-2.5 text-center">Qty</th>
                        <th className="py-2 px-2.5">Tenggat</th>
                        <th className="py-2 px-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailInv.loanItems && detailInv.loanItems.length > 0 ? (
                        detailInv.loanItems.map((li: InventoryLoanItem) => (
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
                            Belum ada histori peminjaman untuk inventaris ini.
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
                onClick={() => setDetailInv(null)}
                className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal Import Excel */}
      {isImportOpen && (
        <ImportExcelModal
          isOpen={true}
          onClose={() => setIsImportOpen(false)}
          defaultType="inventory"
          allowedTypes={['inventory']}
          onSuccess={fetchInventories}
        />
      )}
      {isExportOpen && (
        <ExportExcelModal
          isOpen={true}
          onClose={() => setIsExportOpen(false)}
          defaultType="inventories"
          allowedTypes={['inventories']}
        />
      )}
      <StorageLocationsModal
        isOpen={isLocationsModalOpen}
        onClose={() => setIsLocationsModalOpen(false)}
        onChanged={fetchInventories}
      />
      <ReasonPromptDialog
        key={deleteTarget?.id || 'none'}
        isOpen={deleteTarget !== null}
        title={isSuperAdmin ? 'Hapus / Nonaktifkan Inventaris' : 'Ajukan Penghapusan Inventaris'}
        message={
          isSuperAdmin
            ? `Hapus master inventaris "${deleteTarget?.code || ''}"? Item yang memiliki histori akan dinonaktifkan.`
            : `Penghapusan "${deleteTarget?.code || ''}" akan dikirim ke Admin dan baru dijalankan setelah disetujui.`
        }
        confirmText={isSuperAdmin ? 'Hapus Inventaris' : 'Kirim Pengajuan'}
        reasonLabel="Alasan penghapusan"
        reasonRequired={!isSuperAdmin}
        submitting={isDeleting !== null}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={submitDeleteInventory}
      />
    </AppShell>
  );
}
