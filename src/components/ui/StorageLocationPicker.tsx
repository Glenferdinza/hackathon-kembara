'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, ChevronRight, Folder, FolderOpen, MoreHorizontal, Plus, Search, Unlink } from 'lucide-react';
import { ModalDialog } from '@/components/ui/ModalDialog';

export interface StorageSlotOption {
  id: string;
  room: string;
  cabinet: string;
  rack: string;
  slotZone?: string;
  notes?: string | null;
  isOccupied: boolean;
  occupiedItems: Array<{
    itemType: 'TOOL' | 'INVENTORY';
    id: string;
    code: string;
    name: string;
    totalStock: number;
    availableStock?: number;
    repairStock?: number;
    unit: string;
    price?: number;
    regrindPrice?: number;
    isConsumable?: boolean;
  }>;
  unitPlacements?: Array<{
    id: string;
    unitCode: string;
    status: string;
    stockStage: string;
    remainingLifeMinutes: number;
    toolId: string;
    toolCode: string;
    toolName: string;
    regrindPrice?: number;
  }>;
}

interface StorageLocationPickerProps {
  storageSlotId: string | null;
  location: string;
  rack: string;
  currentTotalStock?: number;
  onChange: (next: {
    storageSlotId: string | null;
    location: string;
    rack: string;
  }) => void;
  onError: (msg: string) => void;
  onSuccess?: (msg: string) => void;
}

/**
 * Pemilih lokasi berjenjang model folder: Ruang -> Lokasi Induk/Lemari -> Nomor Rak/Laci.
 * Saat Ruang atau Lemari dipilih, dropdown di sebelahnya terisi otomatis,
 * dan slot rak yang sudah terisi otomatis disembunyikan (auto-hide).
 */
export function StorageLocationPicker({
  storageSlotId,
  location,
  rack,
  currentTotalStock = 0,
  onChange,
  onError,
  onSuccess,
}: StorageLocationPickerProps) {
  const [slots, setSlots] = useState<StorageSlotOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRoom, setSelectedRoom] = useState('');
  const [selectedCabinet, setSelectedCabinet] = useState('');
  const [isBrowseOpen, setIsBrowseOpen] = useState(false);
  const [browseSearch, setBrowseSearch] = useState('');
  const [browseRoom, setBrowseRoom] = useState('');
  const [browseCabinet, setBrowseCabinet] = useState('');
  const [showOccupiedInBrowse, setShowOccupiedInBrowse] = useState(false);

  // Inline create slot state
  const [showCreateSlot, setShowCreateSlot] = useState(false);
  const [newRoom, setNewRoom] = useState('');
  const [newCabinet, setNewCabinet] = useState('');
  const [newRack, setNewRack] = useState('');
  const [newZone, setNewZone] = useState<'BARU' | 'REGRIND' | 'UMUM'>('BARU');
  const [creatingSlot, setCreatingSlot] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/locations')
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => ({}));
        if (!cancelled) {
          setSlots((json.data || []) as StorageSlotOption[]);
        }
      })
      .catch(() => {
        // Ignore silent mount fetch error
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const currentBoundSlot = useMemo(
    () => (storageSlotId ? slots.find((s) => s.id === storageSlotId) || null : null),
    [slots, storageSlotId]
  );

  const effectiveRoom = currentBoundSlot?.room || selectedRoom;
  const effectiveCabinet = currentBoundSlot?.cabinet || selectedCabinet;

  // Hanya tampilkan slot kosong (atau slot milik item yang sedang diedit)
  const availableSlots = useMemo(
    () => slots.filter((s) => !s.isOccupied || s.id === storageSlotId),
    [slots, storageSlotId]
  );

  // Semua room yang terdaftar (tetap tampil walau sebagian rak terisi agar admin tahu status penuh)
  const rooms = useMemo(() => {
    const set = new Set<string>();
    for (const s of slots) set.add(s.room);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [slots]);

  // Lemari di dalam Ruang terpilih (otomatis terisi saat Ruang berubah)
  const cabinets = useMemo(() => {
    if (!effectiveRoom) return [];
    const set = new Set<string>();
    for (const s of slots) {
      if (s.room === effectiveRoom) set.add(s.cabinet);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [slots, effectiveRoom]);

  // Rak/Laci di dalam Lemari terpilih — HANYA yang masih kosong (terisi otomatis di-hide)
  const racks = useMemo(() => {
    if (!effectiveRoom || !effectiveCabinet) return [];
    return availableSlots
      .filter((s) => s.room === effectiveRoom && s.cabinet === effectiveCabinet)
      .sort((a, b) => a.rack.localeCompare(b.rack));
  }, [availableSlots, effectiveRoom, effectiveCabinet]);

  const totalRacksInCabinet = useMemo(() => {
    if (!effectiveRoom || !effectiveCabinet) return 0;
    return slots.filter((s) => s.room === effectiveRoom && s.cabinet === effectiveCabinet).length;
  }, [slots, effectiveRoom, effectiveCabinet]);

  const handleRoomChange = (roomVal: string) => {
    setSelectedRoom(roomVal);
    // Otomatis pilih lemari pertama jika hanya 1 lemari di ruang tersebut, atau kosongkan
    const cabsInRoom = Array.from(
      new Set(slots.filter((s) => s.room === roomVal).map((s) => s.cabinet))
    ).sort((a, b) => a.localeCompare(b));
    const autoCab = cabsInRoom.length === 1 ? cabsInRoom[0] : '';
    setSelectedCabinet(autoCab);
    onChange({
      storageSlotId: null,
      location: roomVal ? (autoCab ? `${roomVal} / ${autoCab}` : roomVal) : location,
      rack: '',
    });
  };

  const handleCabinetChange = (cabVal: string) => {
    setSelectedCabinet(cabVal);
    onChange({
      storageSlotId: null,
      location: effectiveRoom && cabVal ? `${effectiveRoom} / ${cabVal}` : effectiveRoom || location,
      rack: '',
    });
  };

  const handleRackSlotSelect = (slotId: string) => {
    const chosen = availableSlots.find((s) => s.id === slotId);
    if (!chosen) {
      onChange({
        storageSlotId: null,
        location: effectiveRoom && effectiveCabinet ? `${effectiveRoom} / ${effectiveCabinet}` : location,
        rack: '',
      });
      return;
    }
    setSelectedRoom(chosen.room);
    setSelectedCabinet(chosen.cabinet);
    onChange({
      storageSlotId: chosen.id,
      location: `${chosen.room} / ${chosen.cabinet}`,
      rack: chosen.rack,
    });
  };

  const handleUnbind = () => {
    if (currentTotalStock > 0) {
      onError(
        `Lokasi tidak dapat dilepas (Unbind) karena stok fisik barang masih ada (${currentTotalStock} unit). Pindahkan ke slot rak kosong lain atau kosongkan stok terlebih dahulu.`
      );
      return;
    }
    setSelectedRoom('');
    setSelectedCabinet('');
    onChange({
      storageSlotId: null,
      location: 'Belum Ditempatkan',
      rack: '',
    });
    if (onSuccess) {
      onSuccess('Lokasi slot dilepaskan dari form. Simpan perubahan untuk menerapkan (master & histori tetap aman).');
    }
  };

  const handleCreateSlot = async () => {
    const r = (newRoom || effectiveRoom).trim();
    const c = (newCabinet || effectiveCabinet).trim();
    const rk = newRack.trim();
    if (!r || !c || !rk) {
      onError('Ruang, Lokasi Induk / Lemari, dan Nomor Rak / Laci wajib diisi.');
      return;
    }
    setCreatingSlot(true);
    try {
      const res = await fetch('/api/locations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: r, cabinet: c, rack: rk, slotZone: newZone }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(json.error || 'Gagal membuat slot rak baru.');
        return;
      }
      const created = json.data as StorageSlotOption;
      setSlots((prev) => [...prev, created]);
      setSelectedRoom(created.room);
      setSelectedCabinet(created.cabinet);
      onChange({
        storageSlotId: created.id,
        location: `${created.room} / ${created.cabinet}`,
        rack: created.rack,
      });
      setNewRoom('');
      setNewCabinet('');
      setNewRack('');
      setShowCreateSlot(false);
      if (onSuccess) {
        onSuccess(`Slot baru "${created.room} > ${created.cabinet} > ${created.rack}" siap digunakan.`);
      }
    } catch {
      onError('Terjadi kesalahan jaringan saat membuat slot rak.');
    } finally {
      setCreatingSlot(false);
    }
  };

  const occupiedCount = slots.filter((s) => s.isOccupied && s.id !== storageSlotId).length;
  const cabinetFull = Boolean(effectiveRoom && effectiveCabinet && totalRacksInCabinet > 0 && racks.length === 0);

  const openBrowseModal = () => {
    const startRoom = effectiveRoom || rooms[0] || '';
    const cabsForStartRoom = Array.from(
      new Set(slots.filter((s) => s.room === startRoom).map((s) => s.cabinet))
    ).sort((a, b) => a.localeCompare(b));
    const startCab =
      effectiveCabinet && cabsForStartRoom.includes(effectiveCabinet)
        ? effectiveCabinet
        : cabsForStartRoom[0] || '';
    setBrowseRoom(startRoom);
    setBrowseCabinet(startCab);
    setBrowseSearch('');
    setIsBrowseOpen(true);
  };

  const handleSelectSlotFromBrowse = (slot: StorageSlotOption) => {
    if (slot.isOccupied && slot.id !== storageSlotId) return;
    setSelectedRoom(slot.room);
    setSelectedCabinet(slot.cabinet);
    onChange({
      storageSlotId: slot.id,
      location: `${slot.room} / ${slot.cabinet}`,
      rack: slot.rack,
    });
    setIsBrowseOpen(false);
  };

  const roomStatsMap = useMemo(() => {
    const map = new Map<string, { total: number; empty: number }>();
    for (const s of slots) {
      const prev = map.get(s.room) || { total: 0, empty: 0 };
      prev.total += 1;
      if (!s.isOccupied || s.id === storageSlotId) prev.empty += 1;
      map.set(s.room, prev);
    }
    return map;
  }, [slots, storageSlotId]);

  const browseCabinets = useMemo(() => {
    if (!browseRoom) return [];
    const map = new Map<string, { total: number; empty: number }>();
    for (const s of slots) {
      if (s.room !== browseRoom) continue;
      const prev = map.get(s.cabinet) || { total: 0, empty: 0 };
      prev.total += 1;
      if (!s.isOccupied || s.id === storageSlotId) prev.empty += 1;
      map.set(s.cabinet, prev);
    }
    return Array.from(map.entries())
      .map(([cabinet, stats]) => ({ cabinet, ...stats }))
      .sort((a, b) => a.cabinet.localeCompare(b.cabinet));
  }, [slots, browseRoom, storageSlotId]);

  const browseRacks = useMemo(() => {
    if (!browseRoom || !browseCabinet) return [];
    return slots
      .filter((s) => {
        if (s.room !== browseRoom || s.cabinet !== browseCabinet) return false;
        if (!showOccupiedInBrowse && s.isOccupied && s.id !== storageSlotId) return false;
        return true;
      })
      .sort((a, b) => a.rack.localeCompare(b.rack));
  }, [slots, browseRoom, browseCabinet, showOccupiedInBrowse, storageSlotId]);

  const browseSearchMatches = useMemo(() => {
    const q = browseSearch.trim().toLowerCase();
    if (!q) return [];
    return slots
      .filter((s) => {
        if (!showOccupiedInBrowse && s.isOccupied && s.id !== storageSlotId) return false;
        return (
          s.room.toLowerCase().includes(q) ||
          s.cabinet.toLowerCase().includes(q) ||
          s.rack.toLowerCase().includes(q) ||
          (s.notes || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) =>
        `${a.room}/${a.cabinet}/${a.rack}`.localeCompare(`${b.room}/${b.cabinet}/${b.rack}`)
      )
      .slice(0, 40);
  }, [slots, browseSearch, showOccupiedInBrowse, storageSlotId]);

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      {/* Baris Utama Lokasi + Tombol Titik 3 Horizontal (...) Browse Folder */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            Lokasi / Area Penyimpanan *
          </label>
          <div className="flex items-stretch border border-slate-300 rounded bg-white focus-within:border-[#1E40AF] overflow-hidden">
            <input
              type="text"
              required
              value={location}
              onChange={(e) =>
                onChange({
                  storageSlotId: null,
                  location: e.target.value,
                  rack,
                })
              }
              placeholder="Pilih folder / ketik area (klik tombol ...)"
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs text-slate-900 placeholder-slate-500 bg-transparent focus:outline-none"
            />
            <button
              type="button"
              onClick={openBrowseModal}
              title="Browse Folder Lokasi (Ruang -> Lemari -> Rak Kosong)"
              aria-label="Browse Folder Lokasi"
              className="px-2.5 bg-slate-50 hover:bg-slate-100 border-l border-slate-300 text-slate-700 hover:text-[#1E40AF] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            Informasi Rak / Nomor Laci
          </label>
          <div className="flex items-stretch border border-slate-300 rounded bg-white focus-within:border-[#1E40AF] overflow-hidden">
            <input
              type="text"
              maxLength={120}
              value={rack}
              onChange={(e) =>
                onChange({
                  storageSlotId: null,
                  location,
                  rack: e.target.value,
                })
              }
              placeholder="Nomor rak kosong (klik ... untuk browse)"
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs text-slate-900 placeholder-slate-500 bg-transparent focus:outline-none"
            />
            <button
              type="button"
              onClick={openBrowseModal}
              title="Browse Slot Rak Kosong"
              aria-label="Browse Slot Rak Kosong"
              className="px-2.5 bg-slate-50 hover:bg-slate-100 border-l border-slate-300 text-slate-700 hover:text-[#1E40AF] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Pilihan Cepat Dropdown Berjenjang (Ruang -> Lemari -> Rak Kosong) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
          <FolderOpen className="w-3.5 h-3.5 text-[#1E40AF]" aria-hidden="true" />
          <span>Pilih Cepat Berjenjang (Ruang &rarr; Lemari &rarr; Rak Kosong)</span>
          {currentBoundSlot?.slotZone === 'REGRIND' && (
            <span className="text-[11px] font-semibold text-[#92400E]">
              (Zona Regrind / Koin)
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {(storageSlotId || (location && location !== 'Belum Ditempatkan')) && (
            <button
              type="button"
              onClick={handleUnbind}
              className={`inline-flex items-center gap-1 text-[11px] font-semibold hover:underline cursor-pointer ${
                currentTotalStock > 0 ? 'text-slate-500' : 'text-[#92400E]'
              }`}
              title={
                currentTotalStock > 0
                  ? 'Stok fisik masih ada (> 0); kosongkan stok atau pilih rak lain'
                  : 'Lepaskan dari slot rak'
              }
            >
              <Unlink className="w-3 h-3" aria-hidden="true" />
              <span>Lepas Lokasi</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setNewRoom(effectiveRoom);
              setNewCabinet(effectiveCabinet);
              setShowCreateSlot((prev) => !prev);
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            <span>{showCreateSlot ? 'Tutup Form Slot' : 'Slot Rak Baru'}</span>
          </button>
        </div>
      </div>

      {showCreateSlot && (
        <div className="p-2.5 bg-slate-50 border border-slate-200 rounded space-y-2">
          <div className="text-[11px] font-semibold text-slate-700">
            Daftarkan Slot Rak / Laci Kosong Baru
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              value={newRoom}
              onChange={(e) => setNewRoom(e.target.value)}
              placeholder="1. Ruang (mis. Tool Room)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              value={newCabinet}
              onChange={(e) => setNewCabinet(e.target.value)}
              placeholder="2. Lemari (mis. 1001)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              value={newRack}
              onChange={(e) => setNewRack(e.target.value)}
              placeholder="3. Rak/Laci (mis. 1156)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <select
              value={newZone}
              onChange={(e) => setNewZone(e.target.value as 'BARU' | 'REGRIND' | 'UMUM')}
              className="bg-white border border-slate-300 rounded px-2 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
            >
              <option value="BARU">Zona Stok Baru</option>
              <option value="REGRIND">Zona Regrind / Koin</option>
              <option value="UMUM">Zona Umum / Inv</option>
            </select>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={creatingSlot}
              onClick={handleCreateSlot}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded disabled:opacity-50 cursor-pointer"
            >
              {creatingSlot ? 'Menyimpan...' : 'Simpan & Pilih Slot'}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            1. Ruang
          </label>
          <select
            value={effectiveRoom}
            disabled={loading}
            onChange={(e) => handleRoomChange(e.target.value)}
            className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#1E40AF]"
          >
            <option value="">
              {loading ? 'Memuat ruang...' : rooms.length > 0 ? '-- Pilih Ruang --' : '-- Belum ada ruang --'}
            </option>
            {rooms.map((rm) => (
              <option key={rm} value={rm}>
                {rm}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            2. Lokasi Induk / Lemari
          </label>
          <select
            value={effectiveCabinet}
            disabled={loading || !effectiveRoom}
            onChange={(e) => handleCabinetChange(e.target.value)}
            className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100 focus:outline-none focus:border-[#1E40AF]"
          >
            <option value="">
              {effectiveRoom ? '-- Pilih Induk / Lemari --' : 'Pilih Ruang dulu'}
            </option>
            {cabinets.map((cab) => (
              <option key={cab} value={cab}>
                {cab}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            3. Rak / Laci Kosong
          </label>
          <select
            value={storageSlotId || ''}
            disabled={loading || !effectiveCabinet || cabinetFull}
            onChange={(e) => handleRackSlotSelect(e.target.value)}
            className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100 focus:outline-none focus:border-[#1E40AF]"
          >
            <option value="">
              {cabinetFull
                ? 'Semua slot di lemari ini penuh'
                : effectiveCabinet
                ? `-- Pilih Rak Kosong (${racks.length}) --`
                : 'Pilih Lemari dulu'}
            </option>
            {racks.map((sl) => (
              <option key={sl.id} value={sl.id}>
                {sl.rack}
                {sl.slotZone === 'REGRIND' ? ' [Regrind/Koin]' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!loading && slots.length === 0 && (
        <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600">
          Belum ada folder lokasi terdaftar. Klik <strong>+ Slot Rak Baru</strong> atau buka menu{' '}
          <Link href="/locations" className="text-[#1E40AF] font-semibold underline">
            Manajemen Lokasi
          </Link>{' '}
          untuk membuat Ruang, Lemari, dan Rak.
        </div>
      )}

      {occupiedCount > 0 && (
        <div className="text-[11px] text-slate-600 flex items-center gap-1.5">
          <Folder className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          <span>
            {occupiedCount} slot rak yang sudah terisi otomatis disembunyikan agar tidak ganda.
          </span>
        </div>
      )}

      {/* Modal Browse Folder Lokasi Inline (Klik tombol ... tanpa pindah halaman) */}
      <ModalDialog
        isOpen={isBrowseOpen}
        onClose={() => setIsBrowseOpen(false)}
        title="Browse Folder Lokasi Penyimpanan"
        subtitle="Klik Ruang -> Lemari -> Nomor Rak Kosong untuk mengisi form lokasi secara otomatis."
        maxWidthClass="max-w-3xl"
        zIndexClass="z-[60]"
      >
        <div className="space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="text"
                value={browseSearch}
                onChange={(e) => setBrowseSearch(e.target.value)}
                placeholder="Cari nama ruang, kode lemari (1001), atau nomor rak (1156)..."
                className="w-full bg-white border border-slate-300 rounded pl-8 pr-2.5 py-1.5 text-xs text-slate-900 placeholder-slate-500 focus:outline-none focus:border-[#1E40AF]"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={showOccupiedInBrowse}
                onChange={(e) => setShowOccupiedInBrowse(e.target.checked)}
                className="rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF]"
              />
              <span>Lihat juga slot terisi ({occupiedCount})</span>
            </label>
          </div>

          {browseSearch.trim() ? (
            <div className="border border-slate-200 rounded max-h-72 overflow-y-auto divide-y divide-slate-100">
              {browseSearchMatches.length === 0 ? (
                <div className="p-4 text-center text-slate-600">
                  Tidak ada slot yang cocok dengan pencarian &quot;{browseSearch}&quot;.
                </div>
              ) : (
                browseSearchMatches.map((sl) => {
                  const locked = sl.isOccupied && sl.id !== storageSlotId;
                  return (
                    <button
                      key={sl.id}
                      type="button"
                      disabled={locked}
                      onClick={() => handleSelectSlotFromBrowse(sl)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                        locked
                          ? 'bg-slate-50 text-slate-500 cursor-not-allowed'
                          : sl.id === storageSlotId
                          ? 'bg-blue-50 text-[#1E40AF] font-semibold cursor-pointer'
                          : 'hover:bg-slate-50 text-slate-900 cursor-pointer'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold truncate">
                          {sl.room} &rarr; {sl.cabinet} &rarr; <span className="font-mono">{sl.rack}</span>
                        </div>
                        {locked && sl.occupiedItems?.[0] && (
                          <div className="text-[11px] text-[#991B1B] truncate">
                            Sudah terisi: {sl.occupiedItems[0].code} - {sl.occupiedItems[0].name}
                          </div>
                        )}
                      </div>
                      <span className="text-[11px] shrink-0">
                        {locked ? 'Terisi' : sl.id === storageSlotId ? 'Terpilih' : 'Pilih'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 border border-slate-200 rounded divide-y md:divide-y-0 md:divide-x divide-slate-200">
              {/* Kolom 1: Ruang */}
              <div className="max-h-72 overflow-y-auto">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  1. Ruang ({rooms.length})
                </div>
                <div className="divide-y divide-slate-100">
                  {rooms.length === 0 ? (
                    <div className="p-3 text-slate-500 text-[11px]">Belum ada ruang.</div>
                  ) : (
                    rooms.map((rm) => {
                      const stats = roomStatsMap.get(rm) || { total: 0, empty: 0 };
                      const active = browseRoom === rm;
                      return (
                        <button
                          key={rm}
                          type="button"
                          onClick={() => {
                            setBrowseRoom(rm);
                            const nextCabs = Array.from(
                              new Set(slots.filter((s) => s.room === rm).map((s) => s.cabinet))
                            ).sort((a, b) => a.localeCompare(b));
                            setBrowseCabinet(nextCabs[0] || '');
                          }}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active
                              ? 'bg-blue-50 text-[#1E40AF] font-semibold'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0 truncate">
                            <FolderOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{rm}</span>
                          </span>
                          <span className="flex items-center gap-1 text-[11px] text-slate-500 shrink-0 tabular-nums">
                            <span>{stats.empty} kosong</span>
                            <ChevronRight className="w-3 h-3" aria-hidden="true" />
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Kolom 2: Lemari */}
              <div className="max-h-72 overflow-y-auto">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  2. Lemari ({browseCabinets.length})
                </div>
                <div className="divide-y divide-slate-100">
                  {!browseRoom ? (
                    <div className="p-3 text-slate-500 text-[11px]">Pilih Ruang di kolom kiri.</div>
                  ) : browseCabinets.length === 0 ? (
                    <div className="p-3 text-slate-500 text-[11px]">Tidak ada lemari.</div>
                  ) : (
                    browseCabinets.map((c) => {
                      const active = browseCabinet === c.cabinet;
                      return (
                        <button
                          key={c.cabinet}
                          type="button"
                          onClick={() => setBrowseCabinet(c.cabinet)}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            active
                              ? 'bg-blue-50 text-[#1E40AF] font-semibold'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0 truncate">
                            <Folder className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{c.cabinet}</span>
                          </span>
                          <span className="flex items-center gap-1 text-[11px] text-slate-500 shrink-0 tabular-nums">
                            <span>{c.empty}/{c.total}</span>
                            <ChevronRight className="w-3 h-3" aria-hidden="true" />
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Kolom 3: Slot Rak Kosong */}
              <div className="max-h-72 overflow-y-auto">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  3. Rak / Laci ({browseRacks.length})
                </div>
                <div className="divide-y divide-slate-100">
                  {!browseCabinet ? (
                    <div className="p-3 text-slate-500 text-[11px]">Pilih Lemari di kolom tengah.</div>
                  ) : browseRacks.length === 0 ? (
                    <div className="p-3 text-slate-600 text-[11px]">
                      Semua slot di lemari {browseCabinet} sudah terisi. Pilih lemari lain atau tambah slot baru.
                    </div>
                  ) : (
                    browseRacks.map((sl) => {
                      const locked = sl.isOccupied && sl.id !== storageSlotId;
                      const selected = sl.id === storageSlotId;
                      return (
                        <button
                          key={sl.id}
                          type="button"
                          disabled={locked}
                          onClick={() => handleSelectSlotFromBrowse(sl)}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                            locked
                              ? 'bg-slate-50 text-slate-500 cursor-not-allowed'
                              : selected
                              ? 'bg-blue-50 text-[#1E40AF] font-semibold cursor-pointer'
                              : 'hover:bg-slate-50 text-slate-900 cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-semibold truncate">
                              {sl.rack}
                              {sl.slotZone === 'REGRIND' ? ' [Regrind]' : ''}
                            </div>
                            {locked && sl.occupiedItems?.[0] && (
                              <div className="text-[10px] text-[#991B1B] truncate">
                                Terisi: {sl.occupiedItems[0].code}
                              </div>
                            )}
                          </div>
                          {selected ? (
                            <Check className="w-3.5 h-3.5 text-[#1E40AF] shrink-0" aria-hidden="true" />
                          ) : locked ? (
                            <span className="text-[10px] text-[#991B1B] shrink-0">Penuh</span>
                          ) : (
                            <span className="text-[11px] text-[#1E40AF] font-semibold shrink-0">Pilih</span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-600">
              Menghapus atau melepas lokasi tidak menghapus master alat maupun riwayat pemakaian.
            </span>
            <button
              type="button"
              onClick={() => setIsBrowseOpen(false)}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
