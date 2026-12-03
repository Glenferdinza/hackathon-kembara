'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { Pagination } from '@/components/ui/Pagination';
import { ReasonPromptDialog } from '@/components/ui/ReasonPromptDialog';
import { useActiveUserRole } from '@/lib/active-user-client';
import { invalidateDashboardSummaryCache } from '@/lib/dashboard-client';

interface StockApproval {
  id: string;
  requestNumber: string;
  itemType: 'TOOL' | 'INVENTORY';
  itemCode: string;
  itemName: string;
  requestType: 'KURANGI_STOK' | 'HAPUS_ITEM';
  currentStock: number;
  targetStock: number | null;
  reason: string;
  status: 'MENUNGGU_SUPER_ADMIN' | 'DISETUJUI' | 'DITOLAK' | 'DIBATALKAN';
  requestedById: string;
  requestedByName: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

interface StockMovement {
  id: string;
  itemType: 'TOOL' | 'INVENTORY';
  itemCode: string;
  itemName: string;
  movementType: 'MASUK' | 'KELUAR';
  source: string;
  quantity: number;
  stockBefore: number;
  stockAfter: number;
  notes: string | null;
  actorName: string;
  actorRole: string;
  approvedByName: string | null;
  createdAt: string;
}

const SOURCE_LABEL: Record<string, string> = {
  MASTER_BARU: 'Master baru',
  TAMBAH_UNIT: 'Tambah unit',
  EDIT_STOK: 'Edit stok',
  IMPORT_EXCEL: 'Impor Excel',
  PENGURANGAN_STOK: 'Pengurangan stok',
  PENGHAPUSAN_ITEM: 'Penghapusan item',
};

const STATUS_LABEL: Record<StockApproval['status'], string> = {
  MENUNGGU_SUPER_ADMIN: 'Menunggu Super Admin',
  DISETUJUI: 'Disetujui',
  DITOLAK: 'Ditolak',
  DIBATALKAN: 'Dibatalkan',
};

function formatDateTime(value: string | null): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function describeApproval(a: StockApproval): string {
  return a.requestType === 'HAPUS_ITEM'
    ? `Hapus item (stok ${a.currentStock})`
    : `Kurangi stok ${a.currentStock} ke ${a.targetStock ?? '-'}`;
}

function statusClass(status: StockApproval['status']): string {
  if (status === 'MENUNGGU_SUPER_ADMIN') return 'text-[#92400E] font-semibold';
  if (status === 'DISETUJUI') return 'text-[#1E40AF] font-semibold';
  if (status === 'DITOLAK') return 'text-[#991B1B] font-semibold';
  return 'text-slate-600';
}

type TabKey = 'APPROVAL' | 'LEDGER';

export default function StockControlPage() {
  const { showToast } = useToast();
  const activeRole = useActiveUserRole();
  const isSuperAdmin = activeRole === 'SUPER_ADMIN';

  const [tab, setTab] = useState<TabKey>('APPROVAL');

  // Persetujuan
  const [approvals, setApprovals] = useState<StockApproval[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [approvalFilter, setApprovalFilter] = useState<'MENUNGGU_SUPER_ADMIN' | ''>('MENUNGGU_SUPER_ADMIN');
  const [approvalsLoading, setApprovalsLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{ approval: StockApproval; action: 'APPROVE' | 'REJECT' | 'CANCEL' } | null>(
    null
  );

  // Buku besar stok
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [totals, setTotals] = useState({ MASUK: 0, KELUAR: 0 });
  const [movementType, setMovementType] = useState<'' | 'MASUK' | 'KELUAR'>('MASUK');
  const [itemType, setItemType] = useState<'' | 'TOOL' | 'INVENTORY'>('');
  const [searchInput, setSearchInput] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [movementsLoading, setMovementsLoading] = useState(true);

  const loadApprovals = useCallback(
    async (signal?: AbortSignal) => {
      const qs = approvalFilter ? `?status=${approvalFilter}` : '';
      const res = await fetch(`/api/stock-approvals${qs}`, { signal });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat pengajuan stok.', 'error');
        return;
      }
      setApprovals(Array.isArray(json.data) ? json.data : []);
      setPendingCount(typeof json.pendingCount === 'number' ? json.pendingCount : 0);
    },
    [approvalFilter, showToast]
  );

  const loadMovements = useCallback(
    async (signal?: AbortSignal) => {
      const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
      if (movementType) params.set('movementType', movementType);
      if (itemType) params.set('itemType', itemType);
      if (searchInput.trim()) params.set('search', searchInput.trim());
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      const res = await fetch(`/api/stock-movements?${params.toString()}`, { signal });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat riwayat stok.', 'error');
        return;
      }
      setMovements(Array.isArray(json.data) ? json.data : []);
      if (json.totals) setTotals(json.totals);
      setTotalPages(json.pagination?.totalPages || 1);
      setTotalCount(json.pagination?.total || 0);
    },
    [page, pageSize, movementType, itemType, searchInput, fromDate, toDate, showToast]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setApprovalsLoading(true);
      try {
        await loadApprovals(controller.signal);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') showToast('Gagal memuat pengajuan stok.', 'error');
      } finally {
        if (!controller.signal.aborted) setApprovalsLoading(false);
      }
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [loadApprovals, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setMovementsLoading(true);
      try {
        await loadMovements(controller.signal);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') showToast('Gagal memuat riwayat stok.', 'error');
      } finally {
        if (!controller.signal.aborted) setMovementsLoading(false);
      }
    }, searchInput ? 300 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [loadMovements, searchInput, showToast]);

  const refreshAll = useCallback(async () => {
    setApprovalsLoading(true);
    setMovementsLoading(true);
    try {
      await Promise.all([loadApprovals(), loadMovements()]);
    } finally {
      setApprovalsLoading(false);
      setMovementsLoading(false);
    }
  }, [loadApprovals, loadMovements]);

  const submitReview = async (note: string) => {
    if (!reviewTarget) return;
    const { approval, action } = reviewTarget;
    setBusyId(approval.id);
    try {
      const res = await fetch(`/api/stock-approvals/${approval.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses pengajuan.', 'error');
      } else {
        showToast(json.message || 'Pengajuan diproses.', 'success');
        invalidateDashboardSummaryCache();
        setReviewTarget(null);
        await refreshAll();
      }
    } catch {
      showToast('Terjadi kesalahan koneksi.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const reviewCopy = (() => {
    if (!reviewTarget) return null;
    const a = reviewTarget.approval;
    if (reviewTarget.action === 'APPROVE') {
      return {
        title: 'Setujui Pengajuan Stok',
        message: `Setujui ${a.requestNumber}: ${describeApproval(a)} untuk ${a.itemCode} - ${a.itemName}? Perubahan langsung diterapkan ke master data.`,
        confirmText: 'Setujui',
        reasonLabel: 'Catatan Super Admin',
        reasonRequired: false,
        danger: false,
      };
    }
    if (reviewTarget.action === 'REJECT') {
      return {
        title: 'Tolak Pengajuan Stok',
        message: `Tolak ${a.requestNumber} (${a.itemCode})? Stok tidak berubah.`,
        confirmText: 'Tolak Pengajuan',
        reasonLabel: 'Alasan penolakan',
        reasonRequired: true,
        danger: true,
      };
    }
    return {
      title: 'Batalkan Pengajuan',
      message: `Batalkan ${a.requestNumber} (${a.itemCode})?`,
      confirmText: 'Batalkan Pengajuan',
      reasonLabel: 'Catatan',
      reasonRequired: false,
      danger: true,
    };
  })();

  const tabButton = (key: TabKey, label: string) => (
    <button
      type="button"
      onClick={() => setTab(key)}
      className={`min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold border-b-2 -mb-px transition-colors ${
        tab === key ? 'border-[#1E40AF] text-[#1E40AF]' : 'border-transparent text-slate-600 hover:text-slate-900'
      }`}
    >
      {label}
    </button>
  );

  const inputClass =
    'min-h-[42px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-3 py-2 sm:py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]';

  return (
    <AppShell>
      <div className="space-y-4 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h1 className="text-sm sm:text-base lg:text-lg font-semibold text-slate-900 tracking-tight">
                Kontrol Stok &amp; Persetujuan
              </h1>
              {pendingCount > 0 && (
                <span className="text-xs font-semibold text-[#92400E] tabular-nums whitespace-nowrap">
                  ({pendingCount} menunggu persetujuan)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              Jejak barang masuk/keluar master data dan persetujuan Super Admin atas pengurangan atau penghapusan stok
            </p>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
            <RefreshButton onRefresh={refreshAll} loading={approvalsLoading || movementsLoading} />
          </div>
        </div>

        <div className="flex gap-1 border-b border-slate-200">
          {tabButton('APPROVAL', `Persetujuan${pendingCount > 0 ? ` (${pendingCount})` : ''}`)}
          {tabButton('LEDGER', 'Riwayat Stok Masuk / Keluar')}
        </div>

        {tab === 'APPROVAL' && (
          <div className="border border-slate-200 rounded-lg bg-white overflow-hidden">
            <div className="px-3.5 sm:px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="text-xs text-slate-700">
                {isSuperAdmin
                  ? 'Pengajuan dari Admin baru berlaku setelah Anda setujui.'
                  : 'Pengurangan dan penghapusan stok yang Anda ajukan menunggu keputusan Super Admin.'}
              </p>
              <select
                aria-label="Filter status pengajuan"
                value={approvalFilter}
                onChange={(e) => setApprovalFilter(e.target.value as 'MENUNGGU_SUPER_ADMIN' | '')}
                className={inputClass}
              >
                <option value="MENUNGGU_SUPER_ADMIN">Menunggu persetujuan</option>
                <option value="">Semua status</option>
              </select>
            </div>

            {approvalsLoading ? (
              <SkeletonTable rows={4} cols={6} />
            ) : approvals.length === 0 ? (
              <EmptyState
                title={approvalFilter ? 'Tidak ada pengajuan yang menunggu' : 'Belum ada pengajuan stok'}
                description="Pengurangan stok atau penghapusan item oleh Admin akan muncul di sini."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100">
                  {approvals.map((a) => (
                    <div key={a.id} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-slate-900">{a.requestNumber}</div>
                          <div className="text-[13px] font-semibold text-slate-900 leading-snug">
                            {a.itemCode} - {a.itemName}
                          </div>
                        </div>
                        <span className={`shrink-0 ${statusClass(a.status)}`}>{STATUS_LABEL[a.status]}</span>
                      </div>
                      <div className="text-slate-800 font-semibold tabular-nums">{describeApproval(a)}</div>
                      <div className="text-slate-700">Alasan: {a.reason}</div>
                      <div className="text-[11px] text-slate-600 tabular-nums">
                        Diajukan {a.requestedByName} · {formatDateTime(a.createdAt)}
                      </div>
                      {a.reviewedByName && (
                        <div className="text-[11px] text-slate-600">
                          Diproses {a.reviewedByName} · {formatDateTime(a.reviewedAt)}
                          {a.reviewNote ? ` · ${a.reviewNote}` : ''}
                        </div>
                      )}
                      {a.status === 'MENUNGGU_SUPER_ADMIN' && (
                        <ApprovalActions
                          approval={a}
                          isSuperAdmin={isSuperAdmin}
                          busy={busyId === a.id}
                          onAction={(action) => setReviewTarget({ approval: a, action })}
                        />
                      )}
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-heading font-bold uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">NO. PENGAJUAN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">ITEM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">PERMINTAAN</th>
                        <th className="py-2.5 px-3">ALASAN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">DIAJUKAN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">STATUS</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">AKSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {approvals.map((a) => (
                        <tr key={a.id} className="hover:bg-slate-50/80 align-top">
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {a.requestNumber}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900 whitespace-nowrap">{a.itemCode}</div>
                            <div className="text-slate-700">{a.itemName}</div>
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap tabular-nums">
                            {describeApproval(a)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 max-w-[260px]">{a.reason}</td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="text-slate-900">{a.requestedByName}</div>
                            <div className="text-[11px] text-slate-600 tabular-nums">{formatDateTime(a.createdAt)}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className={statusClass(a.status)}>{STATUS_LABEL[a.status]}</div>
                            {a.reviewedByName && (
                              <div className="text-[11px] text-slate-600 max-w-[200px]">
                                {a.reviewedByName} · {formatDateTime(a.reviewedAt)}
                                {a.reviewNote ? ` · ${a.reviewNote}` : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {a.status === 'MENUNGGU_SUPER_ADMIN' && (
                              <ApprovalActions
                                approval={a}
                                isSuperAdmin={isSuperAdmin}
                                busy={busyId === a.id}
                                onAction={(action) => setReviewTarget({ approval: a, action })}
                              />
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'LEDGER' && (
          <div className="border border-slate-200 rounded-lg bg-white overflow-hidden">
            <div className="px-3.5 sm:px-4 py-3 border-b border-slate-200 grid grid-cols-2 lg:grid-cols-6 gap-2">
              <input
                type="text"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari kode, nama item, admin..."
                className={`${inputClass} col-span-2`}
              />
              <select
                aria-label="Jenis pergerakan"
                value={movementType}
                onChange={(e) => {
                  setMovementType(e.target.value as '' | 'MASUK' | 'KELUAR');
                  setPage(1);
                }}
                className={inputClass}
              >
                <option value="MASUK">Barang masuk</option>
                <option value="KELUAR">Barang keluar</option>
                <option value="">Masuk &amp; keluar</option>
              </select>
              <select
                aria-label="Jenis item"
                value={itemType}
                onChange={(e) => {
                  setItemType(e.target.value as '' | 'TOOL' | 'INVENTORY');
                  setPage(1);
                }}
                className={inputClass}
              >
                <option value="">Tool &amp; inventaris</option>
                <option value="TOOL">Tool</option>
                <option value="INVENTORY">Inventaris</option>
              </select>
              <input
                type="date"
                aria-label="Dari tanggal"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className={inputClass}
              />
              <input
                type="date"
                aria-label="Sampai tanggal"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className={inputClass}
              />
            </div>

            <div className="px-3.5 sm:px-4 py-2.5 border-b border-slate-100 flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
              <span className="text-slate-700">
                Total masuk: <strong className="text-[#1E40AF]">{totals.MASUK.toLocaleString('id-ID')}</strong> unit
              </span>
              <span className="text-slate-700">
                Total keluar: <strong className="text-[#991B1B]">{totals.KELUAR.toLocaleString('id-ID')}</strong> unit
              </span>
              <span className="text-slate-600">sesuai filter</span>
            </div>

            {movementsLoading ? (
              <SkeletonTable rows={6} cols={7} />
            ) : movements.length === 0 ? (
              <EmptyState
                title="Belum ada pergerakan stok"
                description="Penambahan master baru, tambah unit, impor Excel, dan pengurangan stok tercatat otomatis di sini."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100">
                  {movements.map((m) => (
                    <div key={m.id} className="p-3.5 space-y-1.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-slate-900">{m.itemCode}</div>
                          <div className="text-[13px] text-slate-900 leading-snug">{m.itemName}</div>
                        </div>
                        <span
                          className={`shrink-0 font-bold tabular-nums ${
                            m.movementType === 'MASUK' ? 'text-[#1E40AF]' : 'text-[#991B1B]'
                          }`}
                        >
                          {m.movementType === 'MASUK' ? '+' : '-'}
                          {m.quantity}
                        </span>
                      </div>
                      <div className="text-slate-700 tabular-nums">
                        {SOURCE_LABEL[m.source] || m.source} · stok {m.stockBefore} ke {m.stockAfter}
                      </div>
                      {m.notes && <div className="text-slate-700 break-words">{m.notes}</div>}
                      <div className="text-[11px] text-slate-600 tabular-nums">
                        {formatDateTime(m.createdAt)} · {m.actorName}
                        {m.approvedByName ? ` · disetujui ${m.approvedByName}` : ''}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-heading font-bold uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 whitespace-nowrap">WAKTU</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">ITEM</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">JENIS</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">JUMLAH</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">STOK</th>
                        <th className="py-2.5 px-3">KETERANGAN</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">OLEH</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {movements.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-50/80 align-top">
                          <td className="py-2.5 px-3 whitespace-nowrap text-slate-800 tabular-nums">
                            {formatDateTime(m.createdAt)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900 whitespace-nowrap">{m.itemCode}</div>
                            <div className="text-slate-700">{m.itemName}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">
                            {m.movementType === 'MASUK' ? 'Masuk' : 'Keluar'} · {SOURCE_LABEL[m.source] || m.source}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-bold tabular-nums whitespace-nowrap ${
                              m.movementType === 'MASUK' ? 'text-[#1E40AF]' : 'text-[#991B1B]'
                            }`}
                          >
                            {m.movementType === 'MASUK' ? '+' : '-'}
                            {m.quantity}
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-700 tabular-nums whitespace-nowrap">
                            {m.stockBefore} ke {m.stockAfter}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 max-w-[280px] break-words">{m.notes || '-'}</td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="text-slate-900">{m.actorName}</div>
                            {m.approvedByName && (
                              <div className="text-[11px] text-slate-600">Disetujui {m.approvedByName}</div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <Pagination
                  currentPage={page}
                  totalPages={totalPages}
                  totalItems={totalCount}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setPage(1);
                  }}
                  itemName="catatan"
                />
              </>
            )}
          </div>
        )}
      </div>

      {reviewCopy && (
        <ReasonPromptDialog
          key={`${reviewTarget?.approval.id}-${reviewTarget?.action}`}
          isOpen={reviewTarget !== null}
          title={reviewCopy.title}
          message={reviewCopy.message}
          confirmText={reviewCopy.confirmText}
          reasonLabel={reviewCopy.reasonLabel}
          reasonRequired={reviewCopy.reasonRequired}
          danger={reviewCopy.danger}
          submitting={busyId !== null}
          onCancel={() => setReviewTarget(null)}
          onConfirm={submitReview}
        />
      )}
    </AppShell>
  );
}

function ApprovalActions({
  approval,
  isSuperAdmin,
  busy,
  onAction,
}: {
  approval: StockApproval;
  isSuperAdmin: boolean;
  busy: boolean;
  onAction: (action: 'APPROVE' | 'REJECT' | 'CANCEL') => void;
}) {
  const btn =
    'min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-50';
  if (isSuperAdmin) {
    return (
      <div className="flex gap-2 md:justify-end">
        <button
          type="button"
          disabled={busy}
          onClick={() => onAction('APPROVE')}
          className={`${btn} border-[#1E40AF] bg-[#1E40AF] text-white hover:bg-[#1D4ED8]`}
        >
          Setujui
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAction('REJECT')}
          className={`${btn} border-slate-300 bg-white text-[#991B1B] hover:bg-[#FEF2F2]`}
        >
          Tolak
        </button>
      </div>
    );
  }
  return (
    <div className="flex gap-2 md:justify-end">
      <button
        type="button"
        disabled={busy}
        onClick={() => onAction('CANCEL')}
        className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
        title={`Batalkan ${approval.requestNumber}`}
      >
        Batalkan
      </button>
    </div>
  );
}
