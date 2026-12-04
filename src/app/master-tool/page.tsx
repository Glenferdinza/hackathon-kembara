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
import { ResponsiveSelect } from '@/components/ui/ResponsiveSelect';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { ExpandableMetaLine } from '@/components/ui/ExpandableMetaLine';
import { ReasonPromptDialog } from '@/components/ui/ReasonPromptDialog';
import { ItemImageField } from '@/components/ui/ItemImageField';
import { StorageLocationPicker } from '@/components/ui/StorageLocationPicker';
import { StorageLocationsModal } from '@/components/modals/StorageLocationsModal';
import { useActiveUserRole } from '@/lib/active-user-client';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';
import { buildUnitCodePreview, normalizeCustomUnitCode, normalizeUnitSuffix } from '@/lib/tool-units';
import type { PrintableToolUnit } from '@/components/qr/QrStickerModal';

const ImportExcelModal = dynamic(
  () => import('@/components/modals/ImportExcelModal').then((m) => m.ImportExcelModal),
  { ssr: false }
);
const ExportExcelModal = dynamic(
  () => import('@/components/modals/ExportExcelModal').then((m) => m.ExportExcelModal),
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
  stockStage?: string;
  currentLocationLabel?: string | null;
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
  brand?: string | null;
  size?: string | null;
  materialNumber?: string | null;
  categoryId: string;
  category: { id: string; name: string };
  specifications?: string;
  isConsumable?: boolean;
  unit: string;
  price?: number;
  regrindPrice?: number;
  maxLifeMinutes?: number;
  lifeAlertPercent?: number;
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

function toolImageUrl(tool: { id: string; imageUpdatedAt?: string | null }): string | null {
  return tool.imageUpdatedAt
    ? `/api/tools/${tool.id}/image?v=${encodeURIComponent(tool.imageUpdatedAt)}`
    : null;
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
  const [consumableFilter, setConsumableFilter] = useState('');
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
  const [editingTool, setEditingTool] = useState<Tool | null>(null);
  const [detailTool, setDetailTool] = useState<ToolDetail | null>(null);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);

  // Unit & Barcode Stiker Management Modal
  const [unitsModalTool, setUnitsModalTool] = useState<Tool | null>(null);
  const [unitsList, setUnitsList] = useState<ToolUnitItem[]>([]);
  const [unitsLoading, setUnitsLoading] = useState(false);
  const [addUnitQty, setAddUnitQty] = useState('1');
  const [addUnitSuffix, setAddUnitSuffix] = useState('');
  const [addUnitNotes, setAddUnitNotes] = useState('');
  const [isAddingUnits, setIsAddingUnits] = useState(false);
  const [barcodePrintUnits, setBarcodePrintUnits] = useState<PrintableToolUnit[] | null>(null);
  const [editingUnit, setEditingUnit] = useState<ToolUnitItem | null>(null);
  const [editUnitCode, setEditUnitCode] = useState('');
  const [editUnitNotes, setEditUnitNotes] = useState('');
  const [editUnitSupplier, setEditUnitSupplier] = useState('');
  const [savingUnitEdit, setSavingUnitEdit] = useState(false);

  // Form inputs
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formSize, setFormSize] = useState('');
  const [formMaterialNumber, setFormMaterialNumber] = useState('');
  const [formCategory, setFormCategory] = useState('');
  const [formSpecs, setFormSpecs] = useState('');
  const [formIsConsumable, setFormIsConsumable] = useState(false);
  const [formUnit, setFormUnit] = useState('PCS');
  const [formStock, setFormStock] = useState('1');
  const [formPrice, setFormPrice] = useState('0');
  const [formRegrindPrice, setFormRegrindPrice] = useState('0');
  const [formMaxLife, setFormMaxLife] = useState('0');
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
  const [busyResharpenId, setBusyResharpenId] = useState<string | null>(null);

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
      .then(async (res) => {
        if (!res.ok) {
          showToast('Gagal memuat daftar kategori tool.', 'error');
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.data)) {
          const allCats = data.data as Array<{ id: string; name: string; itemType?: string }>;
          const toolCats = allCats.filter((c) => !c.itemType || c.itemType === 'TOOL');
          const effective = toolCats.length > 0 ? toolCats : allCats;
          setCategories(effective);
          if (effective.length > 0) {
            setFormCategory((prev) => prev || effective[0].id);
          }
        }
      })
      .catch(() => {
        showToast('Koneksi gagal saat memuat kategori tool.', 'error');
      });
  }, [showToast]);

  const fetchTools = useCallback(
    async (signal?: AbortSignal) => {
      setIsFetching(true);
      try {
        const query = new URLSearchParams({
          search,
          category: categoryFilter,
          ...(consumableFilter ? { isConsumable: consumableFilter } : {}),
          page: String(page),
          limit: String(pageSize),
        });
        const res = await fetch(`/api/tools?${query.toString()}`, { signal });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          showToast(errJson.error || 'Gagal memuat master tool.', 'error');
          return;
        }
        const json = await res.json().catch(() => ({}));
        const nextTotalPages = Math.max(1, json.pagination?.totalPages || 1);
        setTools(json.data || []);
        setTotalPages(nextTotalPages);
        setTotalCount(json.pagination?.total || 0);
        if (page > nextTotalPages) {
          setPage(nextTotalPages);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        showToast('Gagal memuat master tool.', 'error');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setIsFetching(false);
        }
      }
    },
    [search, categoryFilter, consumableFilter, page, pageSize, showToast]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchTools(controller.signal);
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [fetchTools]);

  const handleOpenAdd = () => {
    setEditingTool(null);
    setFormCode('');
    setFormName('');
    setFormBrand('');
    setFormSize('');
    setFormMaterialNumber('');
    setFormSpecs('');
    setFormIsConsumable(false);
    setFormUnit('PCS');
    setFormStock('1');
    setFormPrice('');
    setFormRegrindPrice('0');
    setFormMaxLife('0');
    setFormStorageSlotId(null);
    setFormLocation('');
    setFormRack('');
    setFormImage(undefined);
    setFormStockNote('');
    setFormCondition('BAIK');
    setIsAddOpen(true);
  };

  const handleOpenEdit = (tool: Tool) => {
    setEditingTool(tool);
    setFormCode(tool.code);
    setFormName(tool.name);
    setFormBrand(tool.brand || '');
    setFormSize(tool.size || '');
    setFormMaterialNumber(tool.materialNumber || '');
    setFormCategory(tool.categoryId);
    setFormSpecs(tool.specifications || '');
    setFormIsConsumable(Boolean(tool.isConsumable));
    setFormUnit(tool.unit);
    setFormStock(String(tool.totalStock));
    setFormPrice(String(tool.price ?? 0));
    setFormRegrindPrice(String(tool.regrindPrice ?? 0));
    setFormMaxLife(String(tool.maxLifeMinutes ?? 0));
    setFormStorageSlotId(tool.storageSlotId || null);
    setFormLocation(tool.location);
    setFormRack(tool.rack || '');
    setFormImage(undefined);
    setFormStockNote('');
    setFormCondition(tool.condition);
    setIsAddOpen(true);
  };

  const handleOpenUnitsModal = async (tool: Tool) => {
    setUnitsModalTool(tool);
    setUnitsLoading(true);
    setUnitsList([]);
    setAddUnitQty('1');
    setAddUnitSuffix('');
    setAddUnitNotes('');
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
      const cleanSuffix = normalizeUnitSuffix(addUnitSuffix);
      const res = await fetch('/api/tool-units', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toolId: unitsModalTool.id,
          quantity: qty,
          ...(cleanSuffix ? { variantSuffix: cleanSuffix } : {}),
          ...(addUnitNotes.trim() ? { notes: addUnitNotes.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal generate unit barcode baru.', 'error');
      } else {
        showToast(`${qty} unit barcode baru berhasil dibuat dan masuk stok.`, 'success');
        setAddUnitSuffix('');
        setAddUnitNotes('');
        await handleOpenUnitsModal(unitsModalTool);
        fetchTools();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setIsAddingUnits(false);
    }
  };

  const handleOpenEditUnit = (unit: ToolUnitItem) => {
    setEditingUnit(unit);
    setEditUnitCode(unit.unitCode);
    setEditUnitNotes(unit.notes || '');
    setEditUnitSupplier(unit.supplierCode || '');
  };

  const handleSaveUnitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUnit || !unitsModalTool) return;
    const cleanCode = normalizeCustomUnitCode(editUnitCode);
    if (cleanCode.length < 3) {
      showToast('Kode unit minimal 3 karakter alfanumerik (A-Z, 0-9, -).', 'error');
      return;
    }

    setSavingUnitEdit(true);
    try {
      const res = await fetch(`/api/tool-units/${editingUnit.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unitCode: cleanCode,
          notes: editUnitNotes.trim(),
          supplierCode: editUnitSupplier.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal memperbarui kode unit.', 'error');
      } else {
        showToast(`Unit ${cleanCode} berhasil diperbarui.`, 'success');
        setEditingUnit(null);
        await handleOpenUnitsModal(unitsModalTool);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSavingUnitEdit(false);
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

    setBusyResharpenId(unit.id);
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
    } finally {
      setBusyResharpenId(null);
    }
  };

  const handleOpenDetail = async (toolId: string) => {
    try {
      const res = await fetch(`/api/tools/${toolId}`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        showToast(j.error || 'Gagal memuat detail tool.', 'error');
        return;
      }
      const json = await res.json();
      setDetailTool(json.data);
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

    const parsedLife = formIsConsumable ? 0 : parseInt(formMaxLife || '0', 10);
    if (!formIsConsumable && (isNaN(parsedLife) || parsedLife < 0)) {
      showToast('Batas umur pakai harus berupa angka >= 0 menit.', 'error');
      return;
    }

    setFormSubmitting(true);
    try {
      const payload = {
        code: formCode,
        name: formName,
        brand: formBrand,
        size: formSize,
        materialNumber: formMaterialNumber,
        categoryId: formCategory,
        specifications: formSpecs,
        isConsumable: formIsConsumable,
        unit: formUnit,
        totalStock: parseInt(formStock, 10),
        price: parseInt(formPrice || '0', 10) || 0,
        regrindPrice: parseInt(formRegrindPrice || '0', 10) || 0,
        maxLifeMinutes: parsedLife,
        storageSlotId: formStorageSlotId,
        location: formLocation,
        rack: formRack,
        condition: formCondition,
        stockNote: formStockNote,
        ...(formImage !== undefined ? { imageData: formImage } : {}),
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

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menyimpan data tool.', 'error');
      } else {
        showToast(
          json.message || (editingTool ? 'Tool berhasil diperbarui!' : 'Tool baru berhasil ditambahkan!'),
          json.pendingApproval ? 'info' : 'success'
        );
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

  const handleDeleteTool = (toolId: string, toolCode: string) => {
    setDeleteTarget({ id: toolId, code: toolCode });
  };

  const submitDeleteTool = async (reason: string) => {
    if (!deleteTarget) return;
    const { id: toolId } = deleteTarget;
    setIsDeleting(toolId);
    try {
      const res = await fetch(`/api/tools/${toolId}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menghapus tool.', 'error');
      } else {
        showToast(json.message || 'Tool berhasil diproses.', json.pendingApproval ? 'info' : 'success');
        invalidateDashboardSummaryCache();
        fetchTools();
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
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] px-4 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-[#1D4ED8] rounded-md transition-colors inline-flex items-center justify-center sm:order-last whitespace-nowrap cursor-pointer"
            >
              + Tambah Tool
            </button>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <RefreshButton onRefresh={fetchTools} loading={loading} />
              <button
                type="button"
                onClick={() => setIsLocationsModalOpen(true)}
                className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                Kelola Rak
              </button>
              <button
                type="button"
                onClick={() => window.open('/api/excel/template?type=tool', '_blank')}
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

        {/* Unified Card: Search/Filter Toolbar + Mobile Cards / Desktop Table */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white">
            <div className="w-full sm:max-w-xs relative">
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cari kode, nama, brand, ukuran, material no..."
                className="w-full min-h-[44px] sm:min-h-[36px] bg-white border border-slate-300 rounded-md px-3.5 py-1.5 text-xs text-slate-800 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF] transition-colors"
              />
              {isFetching && (
                <span className="absolute right-3 top-2 text-[11px] text-slate-600 font-semibold">
                  Memuat...
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
              <div className="w-full sm:w-48 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Jenis Alat"
                  value={consumableFilter}
                  onChange={(val) => {
                    setConsumableFilter(val);
                    setPage(1);
                  }}
                  options={[
                    { value: '', label: 'Semua Jenis Alat' },
                    { value: 'false', label: 'Alat Berumur / Kembali' },
                    { value: 'true', label: 'Habis Pakai (Consumable)' },
                  ]}
                />
              </div>

              <div className="w-full sm:w-56 min-w-0">
                <ResponsiveSelect
                  ariaLabel="Filter Kategori Tool"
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

          {loading && tools.length === 0 ? (
            <SkeletonTable rows={8} cols={12} className="p-2" />
          ) : tools.length === 0 ? (
            <EmptyState
              title="Perkakas Tidak Ditemukan"
              description="Tidak ada data perkakas yang cocok dengan kriteria pencarian atau kategori ini."
              actionLabel="Reset Filter"
              onAction={() => { setSearchInput(''); setSearch(''); setCategoryFilter(''); setConsumableFilter(''); setPage(1); }}
            />
          ) : (
            <div className={`transition-opacity duration-150 ${isFetching ? 'opacity-60' : 'opacity-100'}`}>
              {/* Mobile Card View (< 768px) */}
              <div className="md:hidden divide-y divide-slate-100 bg-white">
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
                    <ExpandableMetaLine
                      text={[
                        t.category?.name || '-',
                        t.brand ? `Brand ${t.brand}` : '',
                        t.size ? `Ukuran ${t.size}` : '',
                        t.materialNumber ? `Mat ${t.materialNumber}` : '',
                        t.isConsumable ? 'Habis Pakai' : '',
                        `${t.location}${t.rack ? ` · Rak ${t.rack}` : ''}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    />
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
                      <div className="font-bold text-slate-800">
                        {t.isConsumable
                          ? 'Habis Pakai'
                          : `${(t.maxLifeMinutes ?? 0).toLocaleString('id-ID')} m`}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={Boolean(t.isConsumable)}
                      onClick={() => handleOpenUnitsModal(t)}
                      className="min-h-[42px] px-2 py-1.5 rounded border border-slate-300 bg-white text-[#1E40AF] font-semibold text-xs hover:bg-blue-50 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {t.isConsumable ? 'Consumable' : 'Unit QR'}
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
                    <th className="py-2.5 px-3 whitespace-nowrap">BRAND / UKURAN</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">KATEGORI</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">SPESIFIKASI TEKNIS</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">SATUAN</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">HARGA (RP)</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">UMUR PAKAI</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TOTAL</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">TERSEDIA</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">DIPINJAM</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">LOKASI</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">RAK</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">KONDISI</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">STATUS</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tools.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">
                        <div>{t.code}</div>
                        {t.materialNumber && (
                          <div className="text-[10px] font-mono font-normal text-slate-500">
                            Mat: {t.materialNumber}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        <div>{t.name}</div>
                        {t.isConsumable && (
                          <span className="text-[10px] font-semibold text-[#92400E]">
                            Habis Pakai
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        <div>{t.brand || '-'}</div>
                        {t.size && (
                          <div className="text-[11px] text-slate-500">{t.size}</div>
                        )}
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
                        {t.isConsumable
                          ? 'Habis Pakai'
                          : `${(t.maxLifeMinutes ?? 0).toLocaleString('id-ID')} mnt`}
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
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {t.rack || '-'}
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
                          {!t.isConsumable && (
                            <button
                              type="button"
                              onClick={() => handleOpenUnitsModal(t)}
                              aria-label="Kelola Unit & Stiker Barcode"
                              title="Kelola Unit & Stiker Barcode"
                              className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-[#1E40AF] hover:bg-blue-50 hover:border-[#1E40AF] flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <Barcode className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(t.id)}
                            aria-label="Detail Perkakas"
                            title="Detail Perkakas"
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
                            onClick={() => handleOpenEdit(t)}
                            aria-label="Edit Data Perkakas"
                            title="Edit Data Perkakas"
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
                            onClick={() => handleDeleteTool(t.id, t.code)}
                            disabled={isDeleting === t.id}
                            aria-label="Hapus Perkakas"
                            title="Hapus Perkakas"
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
            itemName="perkakas / tools"
          />
      </div>

      {/* Modal Add / Edit Master Tool - Clean Enterprise Precision Form */}
      <ModalDialog
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        title={editingTool ? `Edit Master Tool ${editingTool.code}` : 'Tambah Master Tool Baru'}
        maxWidthClass="max-w-lg"
        preventClose={formSubmitting}
      >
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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Brand / Merek
                  </label>
                  <input
                    type="text"
                    value={formBrand}
                    onChange={(e) => setFormBrand(e.target.value)}
                    placeholder="Contoh: OSG / Mitsubishi"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Ukuran (Size)
                  </label>
                  <input
                    type="text"
                    value={formSize}
                    onChange={(e) => setFormSize(e.target.value)}
                    placeholder="Contoh: D12 x 75L"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Material Number (PO)
                  </label>
                  <input
                    type="text"
                    value={formMaterialNumber}
                    onChange={(e) => setFormMaterialNumber(e.target.value.toUpperCase())}
                    placeholder="Kode supplier"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono uppercase focus:outline-none focus:border-[#1E40AF] focus:bg-white"
                  />
                </div>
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

              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded space-y-1.5">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formIsConsumable}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFormIsConsumable(next);
                      if (next) setFormMaxLife('0');
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF]"
                  />
                  <span>Barang Habis Pakai / Consumable (sekali pakai, tanpa lifetime &amp; pengembalian)</span>
                </label>
                <p className="text-[11px] text-slate-600 pl-6">
                  Centang untuk item seperti amplas atau cairan pembersih. Alat tidak habis pakai (cutting tool/endmill) dibiarkan tidak tercentang.
                </p>
              </div>

              <div className={`grid grid-cols-1 ${editingTool ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3`}>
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
                    min={editingTool ? '0' : '1'}
                    required
                    value={formStock}
                    onChange={(e) => setFormStock(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                {editingTool && (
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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Harga Baru (Rp)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={formPrice}
                    onChange={(e) => setFormPrice(e.target.value)}
                    placeholder="Contoh: 1000000"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Nilai Asahan / Regrind (Rp)
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={formIsConsumable}
                    value={formIsConsumable ? '0' : formRegrindPrice}
                    onChange={(e) => setFormRegrindPrice(e.target.value)}
                    placeholder="Contoh: 200000"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums disabled:bg-slate-100 focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Batas Umur Pakai (Menit) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={formIsConsumable}
                    required={!formIsConsumable}
                    value={formIsConsumable ? '0' : formMaxLife}
                    onChange={(e) => setFormMaxLife(e.target.value)}
                    placeholder="0 (hitung minus) atau mis. 1200"
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 tabular-nums disabled:bg-slate-100 focus:outline-none focus:border-[#1E40AF]"
                  />
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    {formIsConsumable
                      ? 'Barang habis pakai tidak memakai pencatatan umur.'
                      : 'Isi 0 agar pemakaian terakumulasi ke nilai minus hingga aus.'}
                  </p>
                </div>
              </div>

              <StorageLocationPicker
                storageSlotId={formStorageSlotId}
                location={formLocation}
                rack={formRack}
                currentTotalStock={editingTool ? editingTool.totalStock : 0}
                onChange={(next) => {
                  setFormStorageSlotId(next.storageSlotId);
                  setFormLocation(next.location);
                  setFormRack(next.rack);
                }}
                onError={(msg) => showToast(msg, 'error')}
                onSuccess={(msg) => showToast(msg, 'info')}
              />

              {(() => {
                const nextStock = parseInt(formStock, 10);
                const prevStock = editingTool?.totalStock ?? 0;
                const changed = Number.isFinite(nextStock) && (!editingTool || nextStock !== prevStock);
                if (!changed) return null;
                const needsApproval = Boolean(editingTool) && nextStock < prevStock && !isSuperAdmin;
                return (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      {!editingTool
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
                        nextStock >= prevStock || !editingTool
                          ? 'Contoh: PO-2026-118 / Surat Jalan supplier'
                          : 'Contoh: 2 unit patah, sudah dicek QC'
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
                <label className="block font-semibold text-slate-700 mb-1">Foto Tool</label>
                <ItemImageField
                  existingUrl={editingTool ? toolImageUrl(editingTool) : null}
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
                  {formSubmitting ? 'Menyimpan...' : editingTool ? 'Simpan Perubahan' : 'Tambah Tool'}
                </button>
              </div>
            </form>
      </ModalDialog>

      {/* Modal Detail & Histori Tool */}
      <ModalDialog
        isOpen={Boolean(detailTool)}
        onClose={() => setDetailTool(null)}
        title={detailTool ? `Detail & Histori ${detailTool.code} (${detailTool.name})` : undefined}
        maxWidthClass="max-w-2xl"
      >
        {detailTool && (
          <>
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
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Lokasi / Rak</span>
                  <p className="font-bold text-sm text-slate-800">
                    {detailTool.location}
                    {detailTool.rack ? ` · ${detailTool.rack}` : ''}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Brand</span>
                  <p className="font-semibold text-xs text-slate-800 mt-0.5">{detailTool.brand || '-'}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Ukuran (Size)</span>
                  <p className="font-semibold text-xs text-slate-800 mt-0.5">{detailTool.size || '-'}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Material Number</span>
                  <p className="font-mono font-semibold text-xs text-slate-800 mt-0.5">
                    {detailTool.materialNumber || '-'}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Jenis / Lifetime</span>
                  <p className="font-semibold text-xs text-slate-800 mt-0.5 tabular-nums">
                    {detailTool.isConsumable
                      ? 'Habis Pakai (Sekali Pakai)'
                      : (detailTool.maxLifeMinutes ?? 0) === 0
                      ? 'Tidak Habis Pakai (Default 0 mnt)'
                      : `${(detailTool.maxLifeMinutes ?? 0).toLocaleString('id-ID')} menit`}
                  </p>
                </div>
              </div>

              {toolImageUrl(detailTool) && (
                <div>
                  <span className="font-semibold text-slate-800">Foto Tool</span>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={toolImageUrl(detailTool) || ''}
                    alt={`Foto ${detailTool.name}`}
                    className="mt-1 max-h-56 w-auto rounded border border-slate-200 bg-white object-contain"
                  />
                </div>
              )}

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
                type="button"
                onClick={() => setDetailTool(null)}
                className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </>
        )}
      </ModalDialog>
      {/* Modal Kelola Unit Unik & Stiker Barcode 1D */}
      <ModalDialog
        isOpen={Boolean(unitsModalTool)}
        onClose={() => setUnitsModalTool(null)}
        maxWidthClass="max-w-4xl"
        preventClose={isAddingUnits}
      >
        {unitsModalTool && (
          <>
            <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-heading font-bold text-slate-900">
                  Daftar Unit Barcode &amp; Sisa Umur Pakai — {unitsModalTool.code}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {unitsModalTool.name} | Harga Rp{(unitsModalTool.price || 0).toLocaleString('id-ID')} |{' '}
                  {(unitsModalTool.maxLifeMinutes ?? 0) === 0
                    ? 'Akumulasi Waktu Pakai (Default 0 mnt)'
                    : `Batas Umur ${(unitsModalTool.maxLifeMinutes ?? 0).toLocaleString('id-ID')} menit`}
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
                className="space-y-3 pb-3 border-b border-slate-200"
              >
                <div className="space-y-1">
                  <div className="font-semibold text-slate-800">Tambah Stok Unit Baru &amp; Kode Unik Tipe</div>
                  <div className="text-[11px] text-slate-600">
                    Isi akhiran opsional (misal <span className="font-mono font-semibold">4F</span> atau <span className="font-mono font-semibold">R05</span>) untuk membedakan varian di dalam satu alat. Kosongkan jika memakai urut standar.
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-6 md:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Akhiran Tipe (Opsional)
                    </label>
                    <input
                      type="text"
                      value={addUnitSuffix}
                      onChange={(e) => setAddUnitSuffix(e.target.value.toUpperCase())}
                      placeholder="Misal 4F, 2F, CAR"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs font-semibold uppercase focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                  <div className="sm:col-span-6 md:col-span-4">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Keterangan Varian (Opsional)
                    </label>
                    <input
                      type="text"
                      value={addUnitNotes}
                      onChange={(e) => setAddUnitNotes(e.target.value)}
                      placeholder="Contoh 4 Flute TiAlN"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                  <div className="sm:col-span-4 md:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Jumlah
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="200"
                      value={addUnitQty}
                      onChange={(e) => setAddUnitQty(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-bold tabular-nums focus:outline-none focus:border-[#1E40AF]"
                    />
                  </div>
                  <div className="sm:col-span-8 md:col-span-3">
                    <button
                      type="submit"
                      disabled={isAddingUnits}
                      className="w-full min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {isAddingUnits ? 'Membuat...' : '+ Tambah Unit'}
                    </button>
                  </div>
                </div>
                <div className="text-[11px] text-slate-600">
                  Contoh kode terbentuk{' '}
                  <span className="font-mono font-bold text-[#1E40AF]">
                    {buildUnitCodePreview(unitsModalTool.code, addUnitSuffix)}
                  </span>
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
                <>
                  {/* Tampilan Daftar Kartu Mobile (< 768px) agar nyaman tanpa scroll horizontal */}
                  <div className="md:hidden border border-slate-200 rounded divide-y divide-slate-100 bg-white">
                    {unitsList.map((u) => {
                      const pct =
                        u.maxLifeMinutes > 0
                          ? Math.max(0, Math.min(100, Math.round((u.remainingLifeMinutes / u.maxLifeMinutes) * 100)))
                          : 0;
                      const activeLoan = u.loanItems?.[0];
                      const holder = activeLoan?.currentHolder || activeLoan?.loanTransaction?.employee;

                      return (
                        <div key={u.id} className="p-3 space-y-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono font-bold text-slate-900 break-all">
                                {u.unitCode}
                              </div>
                              {(u.notes || u.supplierCode) && (
                                <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                                  {[u.notes, u.supplierCode ? `Sup: ${u.supplierCode}` : ''].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </div>
                            <span
                              className={`text-[11px] font-semibold shrink-0 ${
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
                          </div>

                          <div className="text-slate-700 flex items-center justify-between gap-2">
                            <span className="truncate">
                              {holder
                                ? `${holder.name} (${holder.nik})`
                                : u.currentLocationLabel || unitsModalTool.location}
                            </span>
                            <span className="text-slate-600 tabular-nums shrink-0">
                              {u.stockStage === 'REGRIND'
                                ? 'Regrind'
                                : u.stockStage === 'BEKAS_PAKAI'
                                ? 'Bekas'
                                : 'Baru'}{' '}
                              · Asah {u.resharpenCount}x
                            </span>
                          </div>

                          <div className="space-y-1">
                            {u.maxLifeMinutes > 0 ? (
                              <>
                                <div className="flex items-center justify-between text-[11px] tabular-nums">
                                  <span
                                    className={
                                      pct <= (unitsModalTool.lifeAlertPercent || 15)
                                        ? 'font-bold text-red-800'
                                        : 'font-semibold text-slate-800'
                                    }
                                  >
                                    {u.remainingLifeMinutes.toLocaleString('id-ID')} / {u.maxLifeMinutes.toLocaleString('id-ID')} mnt
                                  </span>
                                  <span className="text-slate-500">{pct}%</span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${
                                      pct <= (unitsModalTool.lifeAlertPercent || 15) ? 'bg-red-700' : 'bg-[#1E40AF]'
                                    }`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </>
                            ) : (
                              <div className="flex items-center justify-between text-[11px] tabular-nums">
                                <span className="font-semibold text-slate-800">
                                  Akumulasi: {u.remainingLifeMinutes.toLocaleString('id-ID')} mnt
                                </span>
                                <span className="text-slate-500">Terpakai {u.usedLifeMinutes.toLocaleString('id-ID')} mnt</span>
                              </div>
                            )}
                          </div>

                          <div className="pt-1 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setBarcodePrintUnits([u])}
                              className="min-h-[40px] px-2.5 text-xs font-semibold text-[#1E40AF] border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                            >
                              Cetak Barcode
                            </button>
                            {u.status !== 'DIPINJAM' && u.status !== 'DISIAPKAN' && (
                              <button
                                type="button"
                                onClick={() => handleOpenEditUnit(u)}
                                className="min-h-[40px] px-2.5 text-xs font-semibold text-slate-700 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                Ubah Kode
                              </button>
                            )}
                            {(u.status === 'PERLU_ASAH' ||
                              u.status === 'RUSAK' ||
                              pct <= (unitsModalTool.lifeAlertPercent || 15)) &&
                              u.status !== 'DIPINJAM' &&
                              u.status !== 'DISIAPKAN' && (
                                <button
                                  type="button"
                                  disabled={busyResharpenId === u.id}
                                  onClick={() => handleResharpenUnit(u)}
                                  className="min-h-[40px] px-2.5 text-xs font-semibold text-slate-800 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                                >
                                  {busyResharpenId === u.id ? 'Mereset...' : 'Reset Asah'}
                                </button>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Tampilan Tabel Desktop (>= 768px) */}
                  <div className="hidden md:block overflow-x-auto border border-slate-200 rounded">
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
                              <td className="py-2 px-3">
                                <div className="font-mono font-bold text-slate-900 whitespace-nowrap">
                                  {u.unitCode}
                                </div>
                                {(u.notes || u.supplierCode) && (
                                  <div className="text-[11px] text-slate-600 truncate max-w-[200px]">
                                    {[u.notes, u.supplierCode ? `Sup: ${u.supplierCode}` : ''].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <div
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
                                </div>
                                <div className="text-[10px] text-slate-600 font-medium">
                                  {u.stockStage === 'REGRIND'
                                    ? 'Stok Regrind / Asahan'
                                    : u.stockStage === 'BEKAS_PAKAI'
                                    ? 'Bekas Pakai'
                                    : 'Stok Baru'}
                                </div>
                              </td>
                              <td className="py-2 px-3 text-slate-700">
                                {holder
                                  ? `${holder.name} (${holder.nik})`
                                  : u.currentLocationLabel || unitsModalTool.location}
                              </td>
                              <td className="py-2 px-3">
                                {u.maxLifeMinutes > 0 ? (
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                                      <span
                                        className={
                                          pct <= (unitsModalTool.lifeAlertPercent || 15)
                                            ? 'font-bold text-red-800'
                                            : 'font-semibold text-slate-800'
                                        }
                                      >
                                        {u.remainingLifeMinutes.toLocaleString('id-ID')} / {u.maxLifeMinutes.toLocaleString('id-ID')} mnt
                                      </span>
                                      <span className="text-slate-500">{pct}%</span>
                                    </div>
                                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full rounded-full ${
                                          pct <= (unitsModalTool.lifeAlertPercent || 15) ? 'bg-red-700' : 'bg-[#1E40AF]'
                                        }`}
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                  </div>
                                ) : (
                                  <div className="text-[11px] tabular-nums">
                                    <div className="font-semibold text-slate-800">
                                      {u.remainingLifeMinutes.toLocaleString('id-ID')} mnt
                                    </div>
                                    <div className="text-slate-500">
                                      Terpakai {u.usedLifeMinutes.toLocaleString('id-ID')} mnt
                                    </div>
                                  </div>
                                )}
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
                                {u.status !== 'DIPINJAM' && u.status !== 'DISIAPKAN' && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditUnit(u)}
                                    className="text-slate-700 hover:text-slate-900 hover:underline font-semibold cursor-pointer"
                                  >
                                    Ubah Kode
                                  </button>
                                )}
                                {(u.status === 'PERLU_ASAH' ||
                                  u.status === 'RUSAK' ||
                                  pct <= (unitsModalTool.lifeAlertPercent || 15)) &&
                                  u.status !== 'DIPINJAM' &&
                                  u.status !== 'DISIAPKAN' && (
                                    <button
                                      type="button"
                                      disabled={busyResharpenId === u.id}
                                      onClick={() => handleResharpenUnit(u)}
                                      className="text-slate-800 hover:underline font-semibold cursor-pointer disabled:opacity-50"
                                    >
                                      {busyResharpenId === u.id ? 'Mereset...' : 'Reset Asah'}
                                    </button>
                                  )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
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
          </>
        )}
      </ModalDialog>

      {/* Modal Ubah Kode Unik & Keterangan Varian Unit */}
      <ModalDialog
        isOpen={Boolean(editingUnit)}
        onClose={() => setEditingUnit(null)}
        title={editingUnit ? `Ubah Kode Unit (${editingUnit.unitCode})` : undefined}
        maxWidthClass="max-w-md"
        preventClose={savingUnitEdit}
      >
        {editingUnit && (
          <form onSubmit={handleSaveUnitEdit} className="p-4 sm:p-5 space-y-3.5 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Kode Barcode Unit *
              </label>
              <input
                type="text"
                required
                value={editUnitCode}
                onChange={(e) => setEditUnitCode(e.target.value.toUpperCase())}
                placeholder="Contoh TOL-001-4F-01"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold uppercase focus:outline-none focus:border-[#1E40AF]"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Gunakan akhiran spesifik agar tipe benda langsung dikenali saat discan maupun dipantau.
              </p>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Keterangan Tipe / Varian (Opsional)
              </label>
              <input
                type="text"
                value={editUnitNotes}
                onChange={(e) => setEditUnitNotes(e.target.value)}
                placeholder="Contoh 4 Flute Carbide TiAlN"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Kode Supplier Bawaan (Opsional)
              </label>
              <input
                type="text"
                value={editUnitSupplier}
                onChange={(e) => setEditUnitSupplier(e.target.value.toUpperCase())}
                placeholder="Barcode bawaan kemasan jika ada"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono uppercase focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingUnitEdit}
                onClick={() => setEditingUnit(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded bg-white cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingUnitEdit}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded disabled:opacity-50 cursor-pointer"
              >
                {savingUnitEdit ? 'Menyimpan...' : 'Simpan Kode Unit'}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>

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
          defaultType="tool"
          allowedTypes={['tool']}
          onSuccess={fetchTools}
        />
      )}
      {isExportOpen && (
        <ExportExcelModal
          isOpen={true}
          onClose={() => setIsExportOpen(false)}
          defaultType="tools"
          allowedTypes={['tools']}
        />
      )}
      <StorageLocationsModal
        isOpen={isLocationsModalOpen}
        onClose={() => setIsLocationsModalOpen(false)}
        onChanged={fetchTools}
      />
      <ReasonPromptDialog
        key={deleteTarget?.id || 'none'}
        isOpen={deleteTarget !== null}
        title={isSuperAdmin ? 'Hapus / Nonaktifkan Tool' : 'Ajukan Penghapusan Tool'}
        message={
          isSuperAdmin
            ? `Hapus master tool "${deleteTarget?.code || ''}"? Tool yang memiliki histori akan dinonaktifkan dan tidak dapat dipinjam lagi.`
            : `Penghapusan "${deleteTarget?.code || ''}" akan dikirim ke Admin dan baru dijalankan setelah disetujui.`
        }
        confirmText={isSuperAdmin ? 'Hapus Tool' : 'Kirim Pengajuan'}
        reasonLabel="Alasan penghapusan"
        reasonRequired={!isSuperAdmin}
        submitting={isDeleting !== null}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={submitDeleteTool}
      />
    </AppShell>
  );
}
