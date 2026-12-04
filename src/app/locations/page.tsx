'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  MapPin,
  Search,
  Trash2,
  Unlink,
} from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { RefreshButton } from '@/components/ui/RefreshButton';
import { SkeletonTable } from '@/components/ui/SkeletonTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModalDialog } from '@/components/ui/ModalDialog';
import type { StorageSlotOption } from '@/components/ui/StorageLocationPicker';

const ImportExcelModal = dynamic(
  () => import('@/components/modals/ImportExcelModal').then((m) => m.ImportExcelModal),
  { ssr: false }
);
const ExportExcelModal = dynamic(
  () => import('@/components/modals/ExportExcelModal').then((m) => m.ExportExcelModal),
  { ssr: false }
);

type ZoneFilter = 'ALL' | 'BARU' | 'REGRIND' | 'UMUM';

function formatZoneLabel(zone?: string): string {
  if (zone === 'REGRIND') return 'Area Bekas / Regrind (Koin)';
  if (zone === 'UMUM') return 'Area Umum / Inventaris';
  return 'Tool Room Utama (Stok Baru)';
}

function buildBatchRackNames(prefix: string, startNum: number, endNum: number, commaList: string): string[] {
  if (commaList.trim()) {
    return Array.from(
      new Set(
        commaList
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }
  if (!Number.isInteger(startNum) || !Number.isInteger(endNum) || endNum < startNum) {
    return [];
  }
  const count = Math.min(200, endNum - startNum + 1);
  const padWidth = Math.max(String(startNum).length, String(endNum).length, 2);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const numStr = String(startNum + i).padStart(padWidth, '0');
    out.push(prefix.trim() ? `${prefix.trim()}${numStr}` : numStr);
  }
  return out;
}

export default function LocationsPage() {
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [slots, setSlots] = useState<StorageSlotOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>('ALL');
  const [onlyEmpty, setOnlyEmpty] = useState(false);

  const [selectedRoom, setSelectedRoom] = useState('');
  const [selectedCabinet, setSelectedCabinet] = useState('');
  const [busySlotId, setBusySlotId] = useState<string | null>(null);

  // Modal Tambah Slot / Batch
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'SINGLE' | 'BATCH'>('SINGLE');
  const [formRoom, setFormRoom] = useState('');
  const [formCabinet, setFormCabinet] = useState('');
  const [formRack, setFormRack] = useState('');
  const [formZone, setFormZone] = useState<'BARU' | 'REGRIND' | 'UMUM'>('BARU');
  const [formNotes, setFormNotes] = useState('');
  const [batchPrefix, setBatchPrefix] = useState('Laci ');
  const [batchStart, setBatchStart] = useState('1');
  const [batchEnd, setBatchEnd] = useState('10');
  const [batchComma, setBatchComma] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);

  const loadSlots = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/locations');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat daftar lokasi penyimpanan.', 'error');
        return;
      }
      setSlots((json.data || []) as StorageSlotOption[]);
    } catch {
      showToast('Koneksi gagal saat memuat lokasi rak.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/locations')
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          showToast(json.error || 'Gagal memuat daftar lokasi penyimpanan.', 'error');
          return;
        }
        setSlots((json.data || []) as StorageSlotOption[]);
      })
      .catch(() => {
        if (!cancelled) {
          showToast('Koneksi gagal saat memuat lokasi rak.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const filteredSlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return slots.filter((slot) => {
      if (zoneFilter !== 'ALL' && (slot.slotZone || 'BARU') !== zoneFilter) return false;
      if (onlyEmpty && slot.isOccupied) return false;
      if (!q) return true;
      const itemText = slot.occupiedItems
        .map((it) => `${it.code} ${it.name}`)
        .join(' ')
        .toLowerCase();
      const unitText = (slot.unitPlacements || [])
        .map((u) => `${u.unitCode} ${u.toolCode} ${u.toolName}`)
        .join(' ')
        .toLowerCase();
      return (
        slot.room.toLowerCase().includes(q) ||
        slot.cabinet.toLowerCase().includes(q) ||
        slot.rack.toLowerCase().includes(q) ||
        itemText.includes(q) ||
        unitText.includes(q)
      );
    });
  }, [slots, zoneFilter, onlyEmpty, searchQuery]);

  // Hirarki Level 1: Ruang
  const rooms = useMemo(() => {
    const map = new Map<string, { total: number; empty: number; regrind: number }>();
    for (const s of filteredSlots) {
      const entry = map.get(s.room) || { total: 0, empty: 0, regrind: 0 };
      entry.total += 1;
      if (!s.isOccupied) entry.empty += 1;
      if (s.slotZone === 'REGRIND') entry.regrind += 1;
      map.set(s.room, entry);
    }
    return Array.from(map.entries())
      .map(([room, stats]) => ({ room, ...stats }))
      .sort((a, b) => a.room.localeCompare(b.room));
  }, [filteredSlots]);

  const activeRoom = useMemo(() => {
    if (selectedRoom && rooms.some((r) => r.room === selectedRoom)) return selectedRoom;
    return rooms[0]?.room || '';
  }, [rooms, selectedRoom]);

  // Hirarki Level 2: Lokasi Induk / Lemari (terisi otomatis dari Ruang aktif)
  const cabinets = useMemo(() => {
    if (!activeRoom) return [];
    const map = new Map<string, { total: number; empty: number; zones: Set<string> }>();
    for (const s of filteredSlots) {
      if (s.room !== activeRoom) continue;
      const entry = map.get(s.cabinet) || { total: 0, empty: 0, zones: new Set<string>() };
      entry.total += 1;
      if (!s.isOccupied) entry.empty += 1;
      entry.zones.add(s.slotZone || 'BARU');
      map.set(s.cabinet, entry);
    }
    return Array.from(map.entries())
      .map(([cabinet, stats]) => ({
        cabinet,
        total: stats.total,
        empty: stats.empty,
        zones: Array.from(stats.zones),
      }))
      .sort((a, b) => a.cabinet.localeCompare(b.cabinet));
  }, [filteredSlots, activeRoom]);

  const activeCabinet = useMemo(() => {
    if (selectedCabinet && cabinets.some((c) => c.cabinet === selectedCabinet)) {
      return selectedCabinet;
    }
    return cabinets[0]?.cabinet || '';
  }, [cabinets, selectedCabinet]);

  // Hirarki Level 3: Nomor Rak / Laci Spesifik (terisi otomatis di kolom sebelah saat Lemari dipilih)
  const visibleRacks = useMemo(() => {
    if (!activeRoom || !activeCabinet) return [];
    return filteredSlots
      .filter((s) => s.room === activeRoom && s.cabinet === activeCabinet)
      .sort((a, b) => a.rack.localeCompare(b.rack));
  }, [filteredSlots, activeRoom, activeCabinet]);

  // Ringkasan KPI Stock Opname
  const stats = useMemo(() => {
    const total = slots.length;
    const empty = slots.filter((s) => !s.isOccupied).length;
    const newZone = slots.filter((s) => (s.slotZone || 'BARU') === 'BARU').length;
    const regrindZone = slots.filter((s) => s.slotZone === 'REGRIND').length;
    const regrindUnits = slots.reduce((acc, s) => acc + (s.unitPlacements?.length || 0), 0);
    return { total, empty, occupied: total - empty, newZone, regrindZone, regrindUnits };
  }, [slots]);

  const openAddModal = (mode: 'SINGLE' | 'BATCH') => {
    setCreateMode(mode);
    setFormRoom(activeRoom || '');
    setFormCabinet(activeCabinet || '');
    setFormRack('');
    setFormNotes('');
    setFormZone(zoneFilter === 'REGRIND' ? 'REGRIND' : zoneFilter === 'UMUM' ? 'UMUM' : 'BARU');
    setIsAddOpen(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const room = formRoom.trim();
    const cabinet = formCabinet.trim();
    if (!room || !cabinet) {
      showToast('Ruang dan Lokasi Induk / Lemari wajib diisi.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      if (createMode === 'SINGLE') {
        const rack = formRack.trim();
        if (!rack) {
          showToast('Nomor Rak / Laci wajib diisi.', 'error');
          setSubmitting(false);
          return;
        }
        const res = await fetch('/api/locations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room,
            cabinet,
            rack,
            slotZone: formZone,
            notes: formNotes.trim() || null,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(json.error || 'Gagal menambah slot rak.', 'error');
          return;
        }
        showToast(`Slot ${room} > ${cabinet} > ${rack} berhasil ditambahkan.`, 'success');
      } else {
        const racks = buildBatchRackNames(
          batchPrefix,
          parseInt(batchStart, 10),
          parseInt(batchEnd, 10),
          batchComma
        );
        if (racks.length === 0) {
          showToast('Rentang nomor awal-akhir atau daftar nama rak belum valid.', 'error');
          setSubmitting(false);
          return;
        }
        const res = await fetch('/api/locations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room,
            cabinet,
            racks,
            slotZone: formZone,
            notes: formNotes.trim() || null,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(json.error || 'Gagal membuat slot rak massal.', 'error');
          return;
        }
        showToast(
          `${json.createdCount ?? racks.length} slot baru ditambahkan di ${room} > ${cabinet}${
            json.skippedCount ? ` (${json.skippedCount} duplikat dilewati)` : ''
          }.`,
          'success'
        );
      }

      setSelectedRoom(room);
      setSelectedCabinet(cabinet);
      setIsAddOpen(false);
      await loadSlots();
    } catch {
      showToast('Koneksi gagal saat menyimpan slot lokasi.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnbind = async (slot: StorageSlotOption) => {
    const stockedItems = slot.occupiedItems.filter((i) => i.totalStock > 0);
    if (stockedItems.length > 0) {
      const sample = stockedItems[0];
      showToast(
        `Tidak dapat melepas lokasi (Unbind): stok fisik ${sample.code} (${sample.name}) masih tersisa ${sample.totalStock} ${sample.unit}. Kosongkan stok atau pindahkan barang ke rak lain terlebih dahulu.`,
        'error'
      );
      return;
    }

    const ok = await confirm({
      title: `Lepas Ikatan Rak ${slot.rack}`,
      message: `Lepaskan barang dari slot ${slot.room} > ${slot.cabinet} > ${slot.rack}? Slot akan kembali berstatus KOSONG, sedangkan data master barang dan histori pemakaian tetap tersimpan aman di sistem.`,
      confirmText: 'Ya, Lepas dari Lokasi',
      cancelText: 'Batal',
      type: 'warning',
    });
    if (!ok) return;

    setBusySlotId(slot.id);
    try {
      const res = await fetch(`/api/locations/${slot.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'UNBIND' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal melepas lokasi.', 'error');
      } else {
        showToast(json.message || 'Lokasi berhasil dilepas.', 'success');
        await loadSlots();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan saat melepas lokasi.', 'error');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleDeleteSlot = async (slot: StorageSlotOption) => {
    if (slot.isOccupied) {
      const first = slot.occupiedItems[0];
      const msg = first
        ? `Slot tidak bisa dihapus karena masih terisi ${first.code} (${first.name}, stok ${first.totalStock} ${first.unit}).`
        : 'Slot tidak bisa dihapus karena masih menampung unit alat aktif.';
      showToast(msg, 'error');
      return;
    }

    const ok = await confirm({
      title: `Hapus Slot Kosong ${slot.rack}`,
      message: `Hapus slot ${slot.room} > ${slot.cabinet} > ${slot.rack}? Penghapusan slot lokasi tidak akan menghapus artikel master barang maupun riwayat transaksinya.`,
      confirmText: 'Hapus Slot',
      cancelText: 'Batal',
      type: 'danger',
    });
    if (!ok) return;

    setBusySlotId(slot.id);
    try {
      const res = await fetch(`/api/locations/${slot.id}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menghapus slot lokasi.', 'error');
      } else {
        showToast(json.message || 'Slot lokasi dihapus.', 'info');
        await loadSlots();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan saat menghapus slot.', 'error');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleToggleZone = async (slot: StorageSlotOption, nextZone: 'BARU' | 'REGRIND' | 'UMUM') => {
    setBusySlotId(slot.id);
    try {
      const res = await fetch(`/api/locations/${slot.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: slot.room,
          cabinet: slot.cabinet,
          rack: slot.rack,
          slotZone: nextZone,
          notes: slot.notes || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memperbarui zona slot.', 'error');
      } else {
        showToast(`Zona slot ${slot.rack} diubah ke ${formatZoneLabel(nextZone)}.`, 'success');
        await loadSlots();
      }
    } catch {
      showToast('Koneksi gagal saat memperbarui zona lokasi.', 'error');
    } finally {
      setBusySlotId(null);
    }
  };

  return (
    <AppShell>
      <div className="space-y-5 pb-6">
        {/* Header Halaman */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-base lg:text-lg font-semibold font-heading text-slate-900 tracking-tight">
              Manajemen Lokasi &amp; Rak Penyimpanan (Browse Folder)
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Hierarki Ruang &rarr; Lokasi Induk / Lemari &rarr; Nomor Rak / Laci. Pemisahan zona Stok Baru vs Area Bekas / Regrind untuk akurasi Stock Opname.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <RefreshButton onRefresh={loadSlots} loading={loading} />
            <button
              type="button"
              onClick={() => window.open('/api/excel/template?type=location', '_blank')}
              className="min-h-[40px] sm:min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#1E40AF] bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Template XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => setIsImportOpen(true)}
              className="min-h-[40px] sm:min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Impor CSV / XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => setIsExportOpen(true)}
              className="min-h-[40px] sm:min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Ekspor CSV / XLSX</span>
            </button>
            <button
              type="button"
              onClick={() => openAddModal('BATCH')}
              className="min-h-[40px] sm:min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Buat Rak Massal</span>
            </button>
            <button
              type="button"
              onClick={() => openAddModal('SINGLE')}
              className="min-h-[40px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-900 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>+ Tambah Slot Lokasi</span>
            </button>
          </div>
        </div>

        {/* KPI Ringkas Pemisahan Lokasi & Stock Opname */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="text-xs font-medium text-slate-600">Total Slot Terdaftar</div>
            <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1.5">
              {loading ? '—' : stats.total}
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              {stats.occupied} terisi / {stats.empty} kosong
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="text-xs font-medium text-slate-600">Slot Kosong (Siap Pilih)</div>
            <div className="text-2xl font-semibold text-[#1E40AF] tabular-nums mt-1.5">
              {loading ? '—' : stats.empty}
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Muncul otomatis di dropdown form alat
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="text-xs font-medium text-slate-600">Zona Stok Baru (Tool Room)</div>
            <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1.5">
              {loading ? '—' : stats.newZone}
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              Rak aset baru terpisah dari bekas
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="text-xs font-medium text-slate-600">Zona Bekas / Regrind (Koin)</div>
            <div className="text-2xl font-semibold text-[#92400E] tabular-nums mt-1.5">
              {loading ? '—' : stats.regrindZone}
            </div>
            <div className="text-[11px] text-slate-600 mt-1">
              {stats.regrindUnits} unit tertaut di zona pengembalian
            </div>
          </div>
        </div>

        {/* Kontrol Filter & Pencarian */}
        <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'Semua Zona' },
                { id: 'BARU', label: 'Tool Room (Stok Baru)' },
                { id: 'REGRIND', label: 'Area Bekas / Regrind (Koin)' },
                { id: 'UMUM', label: 'Umum / Inventaris' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setZoneFilter(tab.id)}
                className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                  zoneFilter === tab.id
                    ? 'bg-[#1E40AF] text-white border-[#1E40AF]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 lg:max-w-lg">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari ruang, nomor lemari (1001), rak, atau kode tool..."
                className="w-full min-h-[38px] pl-9 pr-3 py-1.5 bg-white border border-slate-300 rounded-md text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyEmpty}
                onChange={(e) => setOnlyEmpty(e.target.checked)}
                className="rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF]"
              />
              <span>Hanya rak kosong</span>
            </label>
          </div>
        </div>

        {/* Browser Folder 3 Kolom Berdampingan */}
        {loading ? (
          <SkeletonTable rows={6} />
        ) : filteredSlots.length === 0 ? (
          <EmptyState
            title="Belum Ada Slot Lokasi Sesuai Filter"
            description="Tambahkan struktur Ruang, Lokasi Induk / Lemari (mis. 1001), dan Nomor Rak / Laci baru, atau reset filter pencarian."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-700">
                <MapPin className="w-3.5 h-3.5 text-[#1E40AF]" aria-hidden="true" />
                <span>Lokasi Aktif:</span>
                <span className="text-[#1E40AF]">{activeRoom || '-'}</span>
                {activeCabinet ? (
                  <>
                    <span className="text-slate-400">/</span>
                    <span className="text-[#1E40AF]">{activeCabinet}</span>
                  </>
                ) : null}
              </div>
              <span className="text-[11px] text-slate-600">
                Klik Ruang &rarr; Lemari otomatis terbuka di kolom tengah &rarr; Daftar rak tampil di kanan
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 min-h-[420px]">
              {/* Level 1: Ruang */}
              <div className="lg:col-span-3 flex flex-col">
                <div className="px-3.5 py-2.5 bg-slate-50/70 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                  1. Folder Ruang ({rooms.length})
                </div>
                <div className="divide-y divide-slate-100 overflow-y-auto max-h-[520px]">
                  {rooms.map((rm) => {
                    const isSelected = rm.room === activeRoom;
                    return (
                      <button
                        key={rm.room}
                        type="button"
                        onClick={() => {
                          setSelectedRoom(rm.room);
                          setSelectedCabinet('');
                        }}
                        className={`w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#EFF6FF] text-[#1E40AF]'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isSelected ? (
                            <FolderOpen className="w-4 h-4 shrink-0 text-[#1E40AF]" aria-hidden="true" />
                          ) : (
                            <Folder className="w-4 h-4 shrink-0 text-slate-500" aria-hidden="true" />
                          )}
                          <span className="text-xs font-semibold truncate">{rm.room}</span>
                        </div>
                        <span className="text-[11px] font-medium tabular-nums shrink-0 text-slate-600">
                          {rm.empty}/{rm.total}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Level 2: Lokasi Induk / Lemari */}
              <div className="lg:col-span-4 flex flex-col">
                <div className="px-3.5 py-2.5 bg-slate-50/70 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                  2. Lokasi Induk / Lemari ({cabinets.length})
                </div>
                <div className="divide-y divide-slate-100 overflow-y-auto max-h-[520px]">
                  {cabinets.map((cab) => {
                    const isSelected = cab.cabinet === activeCabinet;
                    return (
                      <button
                        key={cab.cabinet}
                        type="button"
                        onClick={() => setSelectedCabinet(cab.cabinet)}
                        className={`w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#EFF6FF] text-[#1E40AF]'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            {isSelected ? (
                              <FolderOpen className="w-4 h-4 shrink-0 text-[#1E40AF]" aria-hidden="true" />
                            ) : (
                              <Folder className="w-4 h-4 shrink-0 text-slate-500" aria-hidden="true" />
                            )}
                            <span className="text-xs font-semibold truncate">
                              {cab.cabinet}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 pl-6 mt-0.5">
                            {cab.zones.map((z) => formatZoneLabel(z)).join(' · ')}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium tabular-nums shrink-0 text-slate-600">
                          {cab.empty} kosong / {cab.total}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Level 3: Daftar Slot Rak / Laci Spesifik */}
              <div className="lg:col-span-5 flex flex-col">
                <div className="px-3.5 py-2.5 bg-slate-50/70 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                  3. Nomor Rak / Laci Spesifik ({visibleRacks.length})
                </div>
                <div className="divide-y divide-slate-200 overflow-y-auto max-h-[520px]">
                  {visibleRacks.map((slot) => {
                    const hasStockedItem = slot.occupiedItems.some((i) => i.totalStock > 0);
                    const zone = (slot.slotZone || 'BARU') as 'BARU' | 'REGRIND' | 'UMUM';
                    return (
                      <div key={slot.id} className="p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-slate-900">
                                {slot.rack}
                              </span>
                              <span
                                className={`text-[11px] font-semibold ${
                                  zone === 'REGRIND'
                                    ? 'text-[#92400E]'
                                    : zone === 'UMUM'
                                    ? 'text-slate-700'
                                    : 'text-[#1E40AF]'
                                }`}
                              >
                                · {formatZoneLabel(zone)}
                              </span>
                            </div>
                            {slot.notes ? (
                              <p className="text-[11px] text-slate-600 mt-0.5">{slot.notes}</p>
                            ) : null}
                          </div>

                          <span
                            className={`text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 ${
                              slot.isOccupied ? 'text-[#92400E]' : 'text-[#1E40AF]'
                            }`}
                          >
                            {!slot.isOccupied && (
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>{slot.isOccupied ? 'Terisi' : 'Kosong'}</span>
                          </span>
                        </div>

                        {slot.occupiedItems.length > 0 && (
                          <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                            {slot.occupiedItems.map((it) => (
                              <div
                                key={`${it.itemType}-${it.id}`}
                                className="flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <Link
                                    href={
                                      it.itemType === 'TOOL'
                                        ? `/master-tool?search=${encodeURIComponent(it.code)}`
                                        : `/master-inventory?search=${encodeURIComponent(it.code)}`
                                    }
                                    className="font-mono font-bold text-[#1E40AF] hover:underline"
                                  >
                                    {it.code}
                                  </Link>
                                  <span className="text-slate-800 ml-1.5 font-medium">
                                    {it.name}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-700 tabular-nums shrink-0">
                                  Stok: <strong>{it.totalStock}</strong> {it.unit}
                                  {typeof it.regrindPrice === 'number' && it.regrindPrice > 0
                                    ? ` · Regrind Rp${it.regrindPrice.toLocaleString('id-ID')}`
                                    : ''}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {slot.unitPlacements && slot.unitPlacements.length > 0 && (
                          <div className="space-y-1 bg-amber-50/60 border border-amber-200 rounded-md p-2.5">
                            <div className="text-[11px] font-semibold text-[#92400E]">
                              Unit Fisik Terparkir ({slot.unitPlacements.length} pcs):
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-800">
                              {slot.unitPlacements.map((u) => (
                                <span key={u.id} className="font-mono">
                                  {u.unitCode} ({u.stockStage}, sisa {u.remainingLifeMinutes} mnt)
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex items-center gap-1.5">
                            <label className="text-[11px] text-slate-600" htmlFor={`zone-${slot.id}`}>
                              Zona:
                            </label>
                            <select
                              id={`zone-${slot.id}`}
                              disabled={busySlotId === slot.id}
                              value={zone}
                              onChange={(e) =>
                                handleToggleZone(
                                  slot,
                                  e.target.value as 'BARU' | 'REGRIND' | 'UMUM'
                                )
                              }
                              className="bg-white border border-slate-300 rounded px-2 py-1 text-[11px] text-slate-800 focus:outline-none focus:border-[#1E40AF]"
                            >
                              <option value="BARU">Stok Baru (Tool Room)</option>
                              <option value="REGRIND">Bekas / Regrind (Koin)</option>
                              <option value="UMUM">Umum / Inventaris</option>
                            </select>
                          </div>

                          <div className="flex items-center gap-2">
                            {slot.isOccupied && (
                              <button
                                type="button"
                                disabled={busySlotId === slot.id}
                                onClick={() => handleUnbind(slot)}
                                title={
                                  hasStockedItem
                                    ? 'Stok fisik masih ada (> 0); kosongkan atau pindah rak sebelum Unbind'
                                    : 'Lepaskan barang dari slot rak tanpa menghapus master/histori'
                                }
                                className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer disabled:opacity-50 ${
                                  hasStockedItem
                                    ? 'text-slate-500 bg-slate-100 border-slate-200'
                                    : 'text-[#92400E] bg-white border-slate-300 hover:bg-[#FFFBEB]'
                                }`}
                              >
                                <Unlink className="w-3 h-3" aria-hidden="true" />
                                <span>Lepas (Unbind)</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busySlotId === slot.id}
                              onClick={() => handleDeleteSlot(slot)}
                              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 text-[11px] font-semibold text-[#991B1B] bg-white border border-slate-300 rounded hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden="true" />
                              <span>Hapus Slot</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modal Tambah Slot Tunggal / Massal */}
      <ModalDialog
        isOpen={isAddOpen}
        onClose={() => !submitting && setIsAddOpen(false)}
        title={createMode === 'SINGLE' ? 'Tambah Slot Lokasi Baru' : 'Buat Banyak Slot Rak Sekaligus'}
        subtitle="Struktur hierarki: Ruang -> Lokasi Induk / Lemari -> Nomor Rak / Laci"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreateSubmit} className="p-4 sm:p-5 space-y-3.5 text-xs">
          <div className="flex items-center gap-2 bg-slate-100 border border-slate-200 p-1 rounded-md">
            <button
              type="button"
              onClick={() => setCreateMode('SINGLE')}
              className={`flex-1 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                createMode === 'SINGLE'
                  ? 'bg-white text-[#1E40AF]'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              1 Slot Rak
            </button>
            <button
              type="button"
              onClick={() => setCreateMode('BATCH')}
              className={`flex-1 py-1.5 rounded text-xs font-semibold cursor-pointer ${
                createMode === 'BATCH'
                  ? 'bg-white text-[#1E40AF]'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Banyak Slot (Batch)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                1. Nama Ruang *
              </label>
              <input
                type="text"
                required
                value={formRoom}
                onChange={(e) => setFormRoom(e.target.value)}
                placeholder="Mis. Tool Room Utama / Ruang YPTI"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 text-xs focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                2. Lokasi Induk / Lemari *
              </label>
              <input
                type="text"
                required
                value={formCabinet}
                onChange={(e) => setFormCabinet(e.target.value)}
                placeholder="Mis. 1001 / Lemari CNC"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 text-xs focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Zona / Kategori Penyimpanan (Pemisahan Stock Opname)
            </label>
            <select
              value={formZone}
              onChange={(e) => setFormZone(e.target.value as 'BARU' | 'REGRIND' | 'UMUM')}
              className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
            >
              <option value="BARU">Tool Room Utama — Khusus Stok Baru</option>
              <option value="REGRIND">Area Luar / Regrind (Sistem Koin) — Khusus Bekas &amp; Asahan</option>
              <option value="UMUM">Area Umum / Inventaris</option>
            </select>
          </div>

          {createMode === 'SINGLE' ? (
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                3. Nomor Rak / Laci Spesifik *
              </label>
              <input
                type="text"
                required
                value={formRack}
                onChange={(e) => setFormRack(e.target.value)}
                placeholder="Mis. 1156 atau Laci 04"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 text-xs focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
          ) : (
            <div className="space-y-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Awalan Nama
                  </label>
                  <input
                    type="text"
                    value={batchPrefix}
                    onChange={(e) => setBatchPrefix(e.target.value)}
                    placeholder="Mis. Laci "
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Nomor Awal
                  </label>
                  <input
                    type="number"
                    value={batchStart}
                    onChange={(e) => setBatchStart(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Nomor Akhir
                  </label>
                  <input
                    type="number"
                    value={batchEnd}
                    onChange={(e) => setBatchEnd(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs tabular-nums focus:outline-none focus:border-[#1E40AF]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Atau Daftar Manual Dipisah Koma (opsional, menimpa rentang di atas)
                </label>
                <input
                  type="text"
                  value={batchComma}
                  onChange={(e) => setBatchComma(e.target.value)}
                  placeholder="Contoh: 1151, 1152, 1153, 1154"
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Catatan Slot (Opsional)
            </label>
            <input
              type="text"
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
              placeholder="Mis. Rak khusus endmill carbide diameter < 10mm"
              className="w-full bg-white border border-slate-300 rounded px-2.5 py-2 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setIsAddOpen(false)}
              className="min-h-[38px] px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[38px] px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-900 rounded-md disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Menyimpan...' : 'Simpan Slot'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {isImportOpen && (
        <ImportExcelModal
          isOpen={true}
          onClose={() => setIsImportOpen(false)}
          defaultType="location"
          allowedTypes={['location']}
          onSuccess={() => void loadSlots()}
        />
      )}
      {isExportOpen && (
        <ExportExcelModal
          isOpen={true}
          onClose={() => setIsExportOpen(false)}
          defaultType="locations"
          allowedTypes={['locations']}
        />
      )}
    </AppShell>
  );
}
