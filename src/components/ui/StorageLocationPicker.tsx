'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Folder, FolderOpen, MapPin, Plus, Unlink } from 'lucide-react';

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
  const [showManualInput, setShowManualInput] = useState(false);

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

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <FolderOpen className="w-3.5 h-3.5 text-[#1E40AF]" aria-hidden="true" />
          <span>Browse Lokasi Penyimpanan (Ruang &rarr; Lemari &rarr; Rak Kosong)</span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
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
          <Link
            href="/locations"
            target="_blank"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-[#1E40AF] hover:underline"
          >
            <span>Browse Folder</span>
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {showCreateSlot && (
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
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

      {slots.length > 0 ? (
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
              <option value="">-- Pilih Ruang --</option>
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
      ) : !loading ? (
        <div className="p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600">
          Belum ada folder lokasi terdaftar. Klik <strong>+ Slot Rak Baru</strong> atau buka menu{' '}
          <Link href="/locations" className="text-[#1E40AF] font-semibold underline">
            Manajemen Lokasi
          </Link>{' '}
          untuk membuat Ruang, Lemari, dan Rak.
        </div>
      ) : null}

      {occupiedCount > 0 && (
        <div className="text-[11px] text-slate-600 flex items-center gap-1.5">
          <Folder className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          <span>
            {occupiedCount} slot rak yang sudah terisi otomatis disembunyikan agar tidak ganda.
          </span>
        </div>
      )}

      {/* Ringkasan lokasi terpilih + toggle manual opsional */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <MapPin className="w-3.5 h-3.5 text-[#1E40AF] shrink-0" aria-hidden="true" />
          <span className="text-slate-600">Lokasi tersimpan:</span>
          <span className="font-semibold text-slate-900 truncate">
            {location || 'Belum Ditempatkan'}
            {rack ? ` > ${rack}` : ''}
          </span>
          {currentBoundSlot?.slotZone === 'REGRIND' && (
            <span className="text-[11px] font-semibold text-[#92400E]">
              (Zona Regrind/Koin)
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowManualInput((prev) => !prev)}
          className="text-[11px] font-semibold text-slate-600 hover:text-[#1E40AF] underline cursor-pointer shrink-0"
        >
          {showManualInput ? 'Tutup Input Manual' : 'Input Area Non-Rak'}
        </button>
      </div>

      {showManualInput && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded">
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Lokasi / Area Manual *
            </label>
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
              placeholder="Contoh: Tool Room A / 1001"
              className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Nomor Rak / Laci Manual
            </label>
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
              placeholder="Contoh: Laci 04"
              className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
