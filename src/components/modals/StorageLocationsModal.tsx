'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, ExternalLink, Folder, FolderOpen, Plus, Trash2, Unlink } from 'lucide-react';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import type { StorageSlotOption } from '@/components/ui/StorageLocationPicker';

interface StorageLocationsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

export function StorageLocationsModal({
  isOpen,
  onClose,
  onChanged,
}: StorageLocationsModalProps) {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [slots, setSlots] = useState<StorageSlotOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeRoom, setActiveRoom] = useState<string>('');
  const [activeCabinet, setActiveCabinet] = useState<string>('');

  const [newRoom, setNewRoom] = useState('');
  const [newCabinet, setNewCabinet] = useState('');
  const [newRack, setNewRack] = useState('');
  const [creating, setCreating] = useState(false);
  const [busySlotId, setBusySlotId] = useState<string | null>(null);

  const fetchSlots = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/locations');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memuat daftar lokasi.', 'error');
        return;
      }
      const list = (json.data || []) as StorageSlotOption[];
      setSlots(list);
    } catch {
      showToast('Terjadi kesalahan koneksi saat memuat lokasi.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/api/locations')
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          showToast(json.error || 'Gagal memuat daftar lokasi.', 'error');
          return;
        }
        setSlots((json.data || []) as StorageSlotOption[]);
      })
      .catch(() => {
        if (!cancelled) {
          showToast('Terjadi kesalahan koneksi saat memuat lokasi.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, showToast]);

  const rooms = useMemo(() => {
    const map = new Map<string, { total: number; occupied: number }>();
    for (const s of slots) {
      const entry = map.get(s.room) || { total: 0, occupied: 0 };
      entry.total += 1;
      if (s.isOccupied) entry.occupied += 1;
      map.set(s.room, entry);
    }
    return Array.from(map.entries())
      .map(([room, stats]) => ({ room, ...stats }))
      .sort((a, b) => a.room.localeCompare(b.room));
  }, [slots]);

  const cabinets = useMemo(() => {
    if (!activeRoom) return [];
    const map = new Map<string, { total: number; occupied: number }>();
    for (const s of slots) {
      if (s.room !== activeRoom) continue;
      const entry = map.get(s.cabinet) || { total: 0, occupied: 0 };
      entry.total += 1;
      if (s.isOccupied) entry.occupied += 1;
      map.set(s.cabinet, entry);
    }
    return Array.from(map.entries())
      .map(([cabinet, stats]) => ({ cabinet, ...stats }))
      .sort((a, b) => a.cabinet.localeCompare(b.cabinet));
  }, [slots, activeRoom]);

  const visibleRacks = useMemo(() => {
    if (!activeRoom || !activeCabinet) return [];
    return slots
      .filter((s) => s.room === activeRoom && s.cabinet === activeCabinet)
      .sort((a, b) => a.rack.localeCompare(b.rack));
  }, [slots, activeRoom, activeCabinet]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const room = (newRoom || activeRoom).trim();
    const cabinet = (newCabinet || activeCabinet).trim();
    const rack = newRack.trim();
    if (!room || !cabinet || !rack) {
      showToast('Ruang, Lokasi Induk / Lemari, dan Nomor Rak / Laci wajib diisi.', 'error');
      return;
    }
    setCreating(true);
    try {
      const res = await fetch('/api/locations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room, cabinet, rack }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal menambah lokasi rak.', 'error');
        return;
      }
      showToast(`Slot ${room} > ${cabinet} > ${rack} ditambahkan.`, 'success');
      setNewRack('');
      setActiveRoom(room);
      setActiveCabinet(cabinet);
      await fetchSlots();
      onChanged?.();
    } catch {
      showToast('Gagal menambah slot lokasi.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleUnbindSlot = async (slot: StorageSlotOption) => {
    const stockedItems = slot.occupiedItems.filter((i) => i.totalStock > 0);
    if (stockedItems.length > 0) {
      const first = stockedItems[0];
      showToast(
        `Tidak dapat melepas lokasi (Unbind): stok fisik ${first.code} (${first.name}) masih tersisa ${first.totalStock} ${first.unit}. Kosongkan stok atau pindahkan barang ke rak lain terlebih dahulu.`,
        'error'
      );
      return;
    }

    const ok = await confirm({
      title: `Lepas Alat dari ${slot.rack}`,
      message: `Lepaskan ${slot.occupiedItems.map((i) => i.code).join(', ')} dari slot ${slot.room} > ${slot.cabinet} > ${slot.rack}? Master alat dan seluruh histori transaksi tetap tersimpan aman.`,
      confirmText: 'Ya, Lepaskan dari Rak',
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
        showToast(json.error || 'Gagal melepas alat dari slot.', 'error');
      } else {
        showToast(json.message || 'Lokasi dilepaskan.', 'info');
        await fetchSlots();
        onChanged?.();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleDeleteSlot = async (slot: StorageSlotOption) => {
    if (slot.isOccupied) {
      const first = slot.occupiedItems[0];
      showToast(
        `Tidak dapat menghapus slot ini karena masih terisi ${first.code} (${first.name}, stok ${first.totalStock}). Lepas alat (Unbind) terlebih dahulu.`,
        'error'
      );
      return;
    }

    const ok = await confirm({
      title: `Hapus Slot Kosong ${slot.rack}`,
      message: `Hapus slot ${slot.room} > ${slot.cabinet} > ${slot.rack}? Master alat dan histori transaksi tidak akan terpengaruh.`,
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
        showToast(json.message || 'Slot dihapus.', 'info');
        await fetchSlots();
        onChanged?.();
      }
    } catch {
      showToast('Terjadi kesalahan jaringan.', 'error');
    } finally {
      setBusySlotId(null);
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Manajemen Folder Lokasi & Rak Penyimpanan"
      subtitle="Hierarki Ruang -> Lokasi Induk / Lemari -> Rak / Laci Spesifik"
      maxWidthClass="max-w-3xl"
    >
      <div className="p-4 sm:p-5 space-y-4 overflow-y-auto text-xs flex-1">
        <form onSubmit={handleCreate} className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
          <div className="font-semibold text-slate-800 flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5 text-[#1E40AF]" aria-hidden="true" />
            <span>Tambah Slot Rak / Laci Baru</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              value={newRoom}
              onChange={(e) => setNewRoom(e.target.value)}
              placeholder={activeRoom || 'Ruang (mis. Tool Room A)'}
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              value={newCabinet}
              onChange={(e) => setNewCabinet(e.target.value)}
              placeholder={activeCabinet || 'Induk/Lemari (mis. 1001)'}
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              required
              value={newRack}
              onChange={(e) => setNewRack(e.target.value)}
              placeholder="Rak/Laci (mis. Laci 01)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <button
              type="submit"
              disabled={creating}
              className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded disabled:opacity-50 cursor-pointer"
            >
              {creating ? 'Menyimpan...' : '+ Tambah Slot'}
            </button>
          </div>
        </form>

        {/* Breadcrumb folder */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs pb-2 border-b border-slate-200">
          <button
            type="button"
            onClick={() => {
              setActiveRoom('');
              setActiveCabinet('');
            }}
            className={`px-2 py-1 rounded font-semibold cursor-pointer ${
              !activeRoom ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Semua Ruang ({rooms.length})
          </button>
          {activeRoom && (
            <>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setActiveCabinet('')}
                className={`px-2 py-1 rounded font-semibold cursor-pointer ${
                  !activeCabinet ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {activeRoom}
              </button>
            </>
          )}
          {activeCabinet && (
            <>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <span className="px-2 py-1 rounded font-semibold bg-[#EFF6FF] text-[#1E40AF]">
                {activeCabinet}
              </span>
            </>
          )}
        </div>

        {loading ? (
          <div className="py-8 text-center text-slate-500">Memuat struktur folder lokasi...</div>
        ) : slots.length === 0 ? (
          <div className="py-8 text-center text-slate-600 border border-slate-200 rounded-lg">
            Belum ada slot lokasi terdaftar. Gunakan form di atas untuk menambah Ruang, Lokasi Induk, dan Rak.
          </div>
        ) : !activeRoom ? (
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
            {rooms.map((r) => (
              <button
                key={r.room}
                type="button"
                onClick={() => setActiveRoom(r.room)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-slate-50 text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-semibold text-slate-900">
                  <Folder className="w-4 h-4 text-[#1E40AF]" aria-hidden="true" />
                  <span>{r.room}</span>
                </span>
                <span className="text-[11px] text-slate-600 tabular-nums">
                  {r.total - r.occupied} kosong / {r.total} slot
                </span>
              </button>
            ))}
          </div>
        ) : !activeCabinet ? (
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
            {cabinets.map((c) => (
              <button
                key={c.cabinet}
                type="button"
                onClick={() => setActiveCabinet(c.cabinet)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-slate-50 text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-semibold text-slate-900">
                  <FolderOpen className="w-4 h-4 text-[#1E40AF]" aria-hidden="true" />
                  <span>{c.cabinet}</span>
                </span>
                <span className="text-[11px] text-slate-600 tabular-nums">
                  {c.total - c.occupied} kosong / {c.total} rak
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
            {visibleRacks.map((slot) => (
              <div
                key={slot.id}
                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">{slot.rack}</div>
                  {slot.isOccupied ? (
                    <div className="text-[11px] text-[#92400E] mt-0.5">
                      Terisi:{' '}
                      {slot.occupiedItems
                        .map((i) => `${i.code} - ${i.name} (${i.totalStock} ${i.unit})`)
                        .join(', ')}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#1E40AF] font-medium mt-0.5">
                      Kosong (tersedia dipilih untuk item baru)
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {slot.isOccupied && (
                    <button
                      type="button"
                      disabled={busySlotId === slot.id}
                      onClick={() => handleUnbindSlot(slot)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#92400E] bg-white border border-slate-300 rounded hover:bg-[#FFFBEB] cursor-pointer disabled:opacity-50"
                    >
                      <Unlink className="w-3 h-3" aria-hidden="true" />
                      <span>Lepas (Unbind)</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busySlotId === slot.id}
                    onClick={() => handleDeleteSlot(slot)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#991B1B] bg-white border border-slate-300 rounded hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    <span>Hapus Slot</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between shrink-0">
        <Link
          href="/locations"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1E40AF] hover:underline"
        >
          <span>Buka Halaman Manajemen Lokasi Penuh</span>
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
        >
          Tutup
        </button>
      </div>
    </ModalDialog>
  );
}
