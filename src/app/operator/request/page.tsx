'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pagination } from '@/components/ui/Pagination';
import {
  fetchOperatorSummary,
  invalidateOperatorSummaryCache,
  invalidateWaitingRequestsCountCache,
} from '@/lib/dashboard-client';

interface MyReadyRequest {
  id: string;
  requestNumber: string;
  items: Array<{
    id: string;
    requestedQty: number;
    tool?: { name: string } | null;
    inventory?: { name: string } | null;
    assignedUnits?: Array<{ id: string; unitCode: string }>;
  }>;
}

interface MyWaitingRequest {
  id: string;
  requestNumber: string;
  purpose?: string | null;
  items: Array<{
    requestedQty: number;
    tool?: { name: string } | null;
    inventory?: { name: string } | null;
  }>;
}

interface CatalogItem {
  id: string;
  code: string;
  name: string;
  brand?: string | null;
  size?: string | null;
  isConsumable?: boolean;
  location: string;
  availableStock: number;
  unit: string;
  maxLifeMinutes?: number;
  category?: { name: string } | null;
}

interface CartRequestItem {
  id: string;
  itemType: 'TOOL' | 'INVENTORY';
  code: string;
  name: string;
  availableStock: number;
  unit: string;
  requestedQty: number;
}

function computePresetDate(hours: number) {
  const d = new Date(Date.now() + hours * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function OperatorRequestPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [activeTab, setActiveTab] = useState<'TOOL' | 'INVENTORY'>('TOOL');
  const [search, setSearch] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('search') || '';
    }
    return '';
  });
  const [tools, setTools] = useState<CatalogItem[]>([]);
  const [inventories, setInventories] = useState<CatalogItem[]>([]);
  const [totalTools, setTotalTools] = useState(0);
  const [totalInventories, setTotalInventories] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 8;

  const [cart, setCart] = useState<CartRequestItem[]>([]);
  const [purpose, setPurpose] = useState('');
  const [expectedReturnDate, setExpectedReturnDate] = useState(() => computePresetDate(8));
  const [activePreset, setActivePreset] = useState<number>(8);
  const [submitting, setSubmitting] = useState(false);

  const [readyRequests, setReadyRequests] = useState<MyReadyRequest[]>([]);
  const [waitingRequests, setWaitingRequests] = useState<MyWaitingRequest[]>([]);
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);

  const loadMyRequests = useCallback(async (forceRefresh = false) => {
    try {
      const json = await fetchOperatorSummary<{
        readyRequests?: MyReadyRequest[];
        waitingAdminRequests?: MyWaitingRequest[];
      }>({ forceRefresh });
      if (json) {
        setReadyRequests(json.readyRequests || []);
        setWaitingRequests(json.waitingAdminRequests || []);
      }
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadMyRequests();
    }, 0);
    return () => window.clearTimeout(t);
  }, [loadMyRequests]);

  const applyDeadlinePreset = (hours: number) => {
    setActivePreset(hours);
    if (hours <= 0) return;
    setExpectedReturnDate(computePresetDate(hours));
  };

  const prevSearchRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const trimmedSearch = search.trim();
    const shouldFetchBoth = prevSearchRef.current === null || prevSearchRef.current !== trimmedSearch;

    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const q = encodeURIComponent(trimmedSearch);
        if (shouldFetchBoth) {
          const [toolRes, invRes] = await Promise.all([
            fetch(`/api/tools?limit=${pageSize}&page=${activeTab === 'TOOL' ? page : 1}&status=AKTIF&search=${q}`),
            fetch(`/api/inventories?limit=${pageSize}&page=${activeTab === 'INVENTORY' ? page : 1}&status=AKTIF&search=${q}`),
          ]);
          if (!active) return;
          if (toolRes.ok) {
            const j = await toolRes.json();
            setTools(j.data || []);
            setTotalTools(j.pagination?.total ?? (j.data || []).length);
          }
          if (invRes.ok) {
            const j = await invRes.json();
            setInventories(j.data || []);
            setTotalInventories(j.pagination?.total ?? (j.data || []).length);
          }
          prevSearchRef.current = trimmedSearch;
        } else if (activeTab === 'TOOL') {
          const toolRes = await fetch(`/api/tools?limit=${pageSize}&page=${page}&status=AKTIF&search=${q}`);
          if (!active) return;
          if (toolRes.ok) {
            const j = await toolRes.json();
            setTools(j.data || []);
            setTotalTools(j.pagination?.total ?? (j.data || []).length);
          }
        } else {
          const invRes = await fetch(`/api/inventories?limit=${pageSize}&page=${page}&status=AKTIF&search=${q}`);
          if (!active) return;
          if (invRes.ok) {
            const j = await invRes.json();
            setInventories(j.data || []);
            setTotalInventories(j.pagination?.total ?? (j.data || []).length);
          }
        }
      } catch {
        if (active) showToast('Gagal memuat katalog perkakas.', 'error');
      } finally {
        if (active) setLoading(false);
      }
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [activeTab, page, search, showToast]);

  const paginated = activeTab === 'TOOL' ? tools : inventories;
  const totalFilteredCount = activeTab === 'TOOL' ? totalTools : totalInventories;
  const totalPages = Math.ceil(totalFilteredCount / pageSize) || 1;

  const handleAddToCart = (item: CatalogItem, itemType: 'TOOL' | 'INVENTORY') => {
    if (item.availableStock <= 0) {
      showToast(`Stok "${item.name}" sedang kosong.`, 'error');
      return;
    }
    const idx = cart.findIndex((c) => c.id === item.id && c.itemType === itemType);
    if (idx >= 0) {
      if (cart[idx].requestedQty + 1 > item.availableStock) {
        showToast(`Maksimal stok tersedia adalah ${item.availableStock}.`, 'error');
        return;
      }
      const next = [...cart];
      next[idx].requestedQty += 1;
      setCart(next);
    } else {
      setCart([
        ...cart,
        {
          id: item.id,
          itemType,
          code: item.code,
          name: item.name,
          availableStock: item.availableStock,
          unit: item.unit || 'PCS',
          requestedQty: 1,
        },
      ]);
    }
  };

  const handleQtyChange = (id: string, itemType: 'TOOL' | 'INVENTORY', qty: number) => {
    if (qty <= 0) {
      const removed = cart.find((c) => c.id === id && c.itemType === itemType);
      setCart((prev) => prev.filter((c) => !(c.id === id && c.itemType === itemType)));
      if (removed) {
        showToast(`${removed.name} dihapus dari daftar request.`, 'info');
      }
      return;
    }
    setCart((prev) =>
      prev.map((c) => {
        if (c.id === id && c.itemType === itemType) {
          return { ...c, requestedQty: Math.min(c.availableStock, qty) };
        }
        return c;
      })
    );
  };

  const handleClearCart = async () => {
    if (cart.length <= 1) {
      setCart([]);
      return;
    }
    const ok = await confirm({
      title: 'Kosongkan Daftar Request',
      message: `Hapus seluruh (${cart.length}) jenis barang yang sudah dipilih?`,
      confirmText: 'Ya, Kosongkan',
      cancelText: 'Batal',
      type: 'warning',
    });
    if (ok) {
      setCart([]);
      showToast('Daftar request dikosongkan.', 'info');
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) {
      showToast('Pilih minimal 1 perkakas atau inventaris terlebih dahulu.', 'error');
      return;
    }
    if (!expectedReturnDate) {
      showToast('Tenggat waktu kembali wajib ditentukan.', 'error');
      return;
    }

    const parsedDue = new Date(expectedReturnDate);
    if (isNaN(parsedDue.getTime())) {
      showToast('Format tenggat waktu kembali tidak valid.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/loan-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose,
          expectedReturnDate: parsedDue.toISOString(),
          items: cart.map((c) => ({
            itemType: c.itemType,
            toolId: c.itemType === 'TOOL' ? c.id : undefined,
            inventoryId: c.itemType === 'INVENTORY' ? c.id : undefined,
            requestedQty: c.requestedQty,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal mengirim request pinjam.', 'error');
      } else {
        showToast(
          `Request ${json.data?.requestNumber} berhasil dikirim ke antrean Toolman.`,
          'success'
        );
        setCart([]);
        setPurpose('');
        invalidateOperatorSummaryCache();
        invalidateWaitingRequestsCountCache();
        await loadMyRequests(true);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelWaiting = async (reqId: string, requestNumber: string) => {
    const ok = await confirm({
      title: `Batalkan Request ${requestNumber}`,
      message: 'Batalkan pengajuan pinjam yang masih menunggu diproses Toolman ini?',
      confirmText: 'Ya, Batalkan Request',
      cancelText: 'Tutup',
      type: 'danger',
    });
    if (!ok) return;

    setQueueBusyId(reqId);
    try {
      const res = await fetch(`/api/loan-requests/${reqId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CANCEL' }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(json.error || 'Gagal membatalkan request.', 'error');
      } else {
        showToast(`Request ${requestNumber} berhasil dibatalkan.`, 'info');
        invalidateOperatorSummaryCache();
        invalidateWaitingRequestsCountCache();
        await loadMyRequests(true);
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setQueueBusyId(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg lg:text-xl font-bold font-heading text-slate-900 tracking-tight">
              Peminjaman Alat &amp; Inventaris
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Pilih barang yang dibutuhkan agar langsung masuk ke antrean loket Toolman untuk disiapkan.
            </p>
          </div>
          <Link
            href="/operator"
            className="min-h-[40px] sm:min-h-0 inline-flex items-center px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-full transition-colors self-start sm:self-auto"
          >
            &larr; Kembali ke Beranda
          </Link>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Katalog Barang (Kiri - 7 kolom) */}
          <div className="lg:col-span-7 min-w-0 bg-white border border-slate-200 rounded-lg p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-200">
              <div className="inline-flex items-center bg-slate-100 border border-slate-200 p-0.5 rounded-md gap-0.5 self-start">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('TOOL');
                    setPage(1);
                  }}
                  className={`min-h-[40px] sm:min-h-[32px] px-3.5 py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
                    activeTab === 'TOOL'
                      ? 'bg-white text-[#1E40AF] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Data Tool ({totalTools})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('INVENTORY');
                    setPage(1);
                  }}
                  className={`min-h-[40px] sm:min-h-[32px] px-3.5 py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
                    activeTab === 'INVENTORY'
                      ? 'bg-white text-[#1E40AF] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Data Inventaris ({totalInventories})
                </button>
              </div>

              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari kode, nama, rak..."
                className="sm:w-56 min-h-[44px] sm:min-h-[36px] bg-white border border-slate-300 rounded-md px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF] transition-colors"
              />
            </div>

            {loading ? (
              <SkeletonTable rows={6} cols={4} />
            ) : paginated.length === 0 ? (
              <EmptyState
                title="Barang Tidak Ditemukan"
                description="Coba kata kunci lain atau ubah kategori antara Tool dan Inventaris."
              />
            ) : (
              <>
                {/* Mobile Card List (< 768px) */}
                <div className="md:hidden divide-y divide-slate-100">
                  {paginated.map((item) => {
                    const inCart = cart.find((c) => c.id === item.id && c.itemType === activeTab);
                    return (
                      <div key={item.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-semibold text-slate-900 leading-snug">{item.name}</div>
                          <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
                            <span className="font-mono font-semibold text-slate-800">{item.code}</span> · Rak {item.location}
                          </div>
                          <div className={`text-xs font-semibold mt-1 tabular-nums ${item.availableStock > 0 ? 'text-[#1E40AF]' : 'text-[#991B1B]'}`}>
                            Siap {item.availableStock} {item.unit}
                            {activeTab === 'TOOL' && item.isConsumable
                              ? ' · Habis Pakai (Tanpa Pengembalian)'
                              : activeTab === 'TOOL' && typeof item.maxLifeMinutes === 'number'
                              ? ` · Std ${item.maxLifeMinutes.toLocaleString('id-ID')} mnt`
                              : ''}
                          </div>
                        </div>
                        {inCart ? (
                          <div className="inline-flex items-center bg-slate-50 border border-slate-300 rounded-md p-0.5 gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleQtyChange(item.id, activeTab, inCart.requestedQty - 1)}
                              aria-label={`Kurangi ${item.name}`}
                              className="w-9 h-9 rounded bg-white border border-slate-200 text-slate-800 font-semibold hover:bg-slate-100 cursor-pointer flex items-center justify-center"
                            >
                              -
                            </button>
                            <span className="min-w-[26px] text-center font-semibold text-[#1E40AF] tabular-nums">
                              {inCart.requestedQty}
                            </span>
                            <button
                              type="button"
                              disabled={inCart.requestedQty >= item.availableStock}
                              onClick={() => handleQtyChange(item.id, activeTab, inCart.requestedQty + 1)}
                              aria-label={`Tambah ${item.name}`}
                              className="w-9 h-9 rounded bg-[#1E40AF] text-white font-semibold hover:bg-blue-800 disabled:opacity-45 cursor-pointer flex items-center justify-center"
                            >
                              +
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={item.availableStock <= 0}
                            onClick={() => handleAddToCart(item, activeTab)}
                            className="min-h-[44px] px-4 py-2 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
                          >
                            + Pilih
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50/70 border-y border-slate-200 text-slate-600 font-heading font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">KODE &amp; NAMA</th>
                        <th className="py-2.5 px-3 text-center">STOK SIAP</th>
                        <th className="py-2.5 px-3 text-right">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginated.map((item) => {
                        const inCart = cart.find((c) => c.id === item.id && c.itemType === activeTab);
                        return (
                          <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-900">{item.name}</div>
                              <div className="text-[11px] text-slate-600">
                                <span className="font-mono font-semibold">{item.code}</span> · {item.location}
                                {activeTab === 'TOOL' && item.isConsumable
                                  ? ' · Habis Pakai (Tanpa Pengembalian)'
                                  : activeTab === 'TOOL' && typeof item.maxLifeMinutes === 'number'
                                  ? ` · Umur Std ${item.maxLifeMinutes.toLocaleString('id-ID')} mnt`
                                  : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center font-semibold tabular-nums">
                              <span className={item.availableStock > 0 ? 'text-[#1E40AF]' : 'text-[#991B1B]'}>
                                {item.availableStock} {item.unit}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {inCart ? (
                                <div className="inline-flex items-center bg-[#EFF6FF] border border-[#1E40AF]/25 rounded-full p-0.5 gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleQtyChange(item.id, activeTab, inCart.requestedQty - 1)}
                                    aria-label={`Kurangi ${item.name}`}
                                    className="w-6 h-6 rounded-full bg-white text-slate-800 font-bold hover:bg-slate-50 cursor-pointer"
                                  >
                                    -
                                  </button>
                                  <span className="w-5 text-center font-bold text-[#1E40AF] tabular-nums">
                                    {inCart.requestedQty}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={inCart.requestedQty >= item.availableStock}
                                    onClick={() => handleQtyChange(item.id, activeTab, inCart.requestedQty + 1)}
                                    aria-label={`Tambah ${item.name}`}
                                    className="w-6 h-6 rounded-full bg-[#1E40AF] text-white font-bold hover:bg-blue-800 disabled:opacity-45 cursor-pointer"
                                  >
                                    +
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={item.availableStock <= 0}
                                  onClick={() => handleAddToCart(item, activeTab)}
                                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-full disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer disabled:cursor-not-allowed transition-colors"
                                >
                                  + Pilih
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

            <Pagination
              currentPage={page}
              totalPages={totalPages}
              totalItems={totalFilteredCount}
              pageSize={pageSize}
              onPageChange={(p) => setPage(p)}
              itemName="item katalog"
            />
          </div>

          {/* Keranjang Pengajuan (Kanan - 5 kolom) */}
          <form
            id="operator-request-cart"
            onSubmit={handleSubmitRequest}
            className="lg:col-span-5 min-w-0 bg-white border border-slate-200 rounded-lg p-4 space-y-4 text-xs"
          >
            <div className="pb-2.5 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold font-heading text-slate-900">
                Daftar Request Pinjam ({cart.length})
              </h2>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearCart}
                  className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  Kosongkan
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <div className="py-6 px-4 text-center text-slate-600">
                Belum ada barang dipilih. Tekan <strong>+ Pilih</strong> pada daftar katalog.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {cart.map((c) => (
                  <div key={`${c.itemType}-${c.id}`} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-slate-900 truncate">{c.name}</div>
                      <div className="text-[11px] font-mono text-slate-600">
                        {c.code} · {c.itemType}
                      </div>
                    </div>
                    <div className="inline-flex items-center bg-slate-100 border border-slate-200 rounded-md p-0.5 gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleQtyChange(c.id, c.itemType, c.requestedQty - 1)}
                        aria-label={`Kurangi ${c.name}`}
                        className="w-8 h-8 sm:w-7 sm:h-7 rounded bg-white font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer flex items-center justify-center"
                      >
                        -
                      </button>
                      <span className="min-w-[24px] text-center font-semibold tabular-nums">{c.requestedQty}</span>
                      <button
                        type="button"
                        onClick={() => handleQtyChange(c.id, c.itemType, c.requestedQty + 1)}
                        aria-label={`Tambah ${c.name}`}
                        className="w-8 h-8 sm:w-7 sm:h-7 rounded bg-white font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer flex items-center justify-center"
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <label className="block font-semibold text-slate-700">
                Keperluan / Mesin / Job Order *
              </label>
              <input
                type="text"
                required
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="Contoh CNC Milling Makino V33i - Moulding Cavity"
                className="w-full min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-md px-3 py-2 text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-semibold text-slate-700">
                Estimasi Tenggat Kembali *
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {[
                  { label: '1 Shift (8 Jam)', hours: 8 },
                  { label: '1 Hari (24 Jam)', hours: 24 },
                  { label: '3 Hari (72 Jam)', hours: 72 },
                ].map((p) => (
                  <button
                    key={p.hours}
                    type="button"
                    onClick={() => applyDeadlinePreset(p.hours)}
                    className={`min-h-[40px] sm:min-h-[32px] px-3 py-1 rounded-md text-[11px] font-semibold border cursor-pointer transition-colors ${
                      activePreset === p.hours
                        ? 'bg-[#EFF6FF] text-[#1E40AF] border-[#1E40AF]/40'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <input
                type="datetime-local"
                required
                value={expectedReturnDate}
                onChange={(e) => {
                  setExpectedReturnDate(e.target.value);
                  setActivePreset(0);
                }}
                className="w-full min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-md px-3 py-2 tabular-nums focus:outline-none focus:border-[#1E40AF]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || cart.length === 0}
              className="w-full min-h-[44px] py-2.5 font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md transition-colors disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitting ? 'Mengirim Request...' : 'Kirim Request ke Toolman'}
            </button>
          </form>
        </div>

        {/* Mobile Sticky Request Bar above Docked Nav */}
        {cart.length > 0 && (
          <div className="lg:hidden fixed inset-x-0 bottom-[56px] z-20 bg-slate-900 text-white border-t border-slate-800 px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
            <span className="font-semibold tabular-nums truncate">
              {cart.length} jenis barang dipilih
            </span>
            <button
              type="button"
              onClick={() => {
                document.getElementById('operator-request-cart')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="min-h-[36px] px-3.5 py-1.5 rounded-md bg-[#1E40AF] hover:bg-blue-700 text-white font-semibold shrink-0 cursor-pointer"
            >
              Tinjau &amp; Kirim
            </button>
          </div>
        )}

        {(readyRequests.length > 0 || waitingRequests.length > 0) && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 bg-white border-b border-slate-200">
              <h2 className="text-sm font-semibold font-heading text-slate-900">
                Antrean Request Peminjaman Anda ({readyRequests.length + waitingRequests.length})
              </h2>
            </div>

            <div className="divide-y divide-slate-100 text-xs">
              {readyRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 sm:px-4 bg-[#FFFBEB]/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold text-[#1E40AF]">Siap Diambil</span>
                      <span className="font-mono font-semibold text-slate-900">{req.requestNumber}</span>
                    </div>
                    <div className="text-slate-800">
                      {req.items
                        .map(
                          (it) =>
                            `${it.tool?.name || it.inventory?.name} (${it.requestedQty})${
                              it.assignedUnits?.length
                                ? ` [${it.assignedUnits.map((u) => u.unitCode).join(', ')}]`
                                : ''
                            }`
                        )
                        .join(', ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      href="/operator"
                      className="min-h-[44px] sm:min-h-[36px] inline-flex items-center px-4 py-2 sm:py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded-md transition-colors"
                    >
                      Konfirmasi di Beranda
                    </Link>
                  </div>
                </div>
              ))}

              {waitingRequests.map((wr) => (
                <div
                  key={wr.id}
                  className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold text-[#92400E]">Menunggu Admin</span>
                      <span className="font-mono font-semibold text-slate-900">{wr.requestNumber}</span>
                    </div>
                    <div className="text-slate-700">
                      {wr.items
                        .map((it) => `${it.tool?.name || it.inventory?.name} (${it.requestedQty})`)
                        .join(', ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={queueBusyId === wr.id}
                    onClick={() => handleCancelWaiting(wr.id, wr.requestNumber)}
                    className="self-start sm:self-auto min-h-[44px] sm:min-h-[36px] px-4 py-1.5 text-xs font-semibold text-[#991B1B] bg-white border border-red-200 hover:bg-red-50 rounded-md cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
                  >
                    {queueBusyId === wr.id ? 'Membatalkan...' : 'Batalkan'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
