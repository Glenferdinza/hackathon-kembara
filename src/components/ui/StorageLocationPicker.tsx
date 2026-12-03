'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Folder, FolderOpen, MapPin, Plus, Unlink } from 'lucide-react';

export interface StorageSlotOption {
  id: string;
  room: string;
  cabinet: string;
  rack: string;
  notes?: string | null;
  isOccupied: boolean;
  occupiedItems: Array<{
    itemType: 'TOOL' | 'INVENTORY';
    id: string;
    code: string;
    name: string;
    totalStock: number;
    unit: string;
  }>;
}

interface StorageLocationPickerProps {
  storageSlotId: string | null;
  location: string;
  rack: string;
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
 * Slot rak yang sudah terisi otomatis disembunyikan (kecuali slot milik item yang sedang diedit).
 */
export function StorageLocationPicker({
  storageSlotId,
  location,
  rack,
  onChange,
  onError,
  onSuccess,
}: StorageLocationPickerProps) {
  const [slots, setSlots] = useState<StorageSlotOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRoom, setSelectedRoom] = useState('');
  const [selectedCabinet, setSelectedCabinet] = useState('');

  // Inline create slot state
  const [showCreateSlot, setShowCreateSlot] = useState(false);
  const [newRoom, setNewRoom] = useState('');
  const [newCabinet, setNewCabinet] = useState('');
  const [newRack, setNewRack] = useState('');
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

  // Sinkronkan pilihan folder saat membuka item edit yang sudah memiliki storageSlotId
  const currentBoundSlot = useMemo(
    () => (storageSlotId ? slots.find((s) => s.id === storageSlotId) || null : null),
    [slots, storageSlotId]
  );

  const effectiveRoom = currentBoundSlot?.room || selectedRoom;
  const effectiveCabinet = currentBoundSlot?.cabinet || selectedCabinet;

  // Hanya tampilkan slot kosong (atau slot yang sedang ditempati item ini sendiri)
  const availableSlots = useMemo(
    () => slots.filter((s) => !s.isOccupied || s.id === storageSlotId),
    [slots, storageSlotId]
  );

  const rooms = useMemo(() => {
    const set = new Set<string>();
    for (const s of availableSlots) set.add(s.room);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [availableSlots]);

  const cabinets = useMemo(() => {
    if (!effectiveRoom) return [];
    const set = new Set<string>();
    for (const s of availableSlots) {
      if (s.room === effectiveRoom) set.add(s.cabinet);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [availableSlots, effectiveRoom]);

  const racks = useMemo(() => {
    if (!effectiveRoom || !effectiveCabinet) return [];
    return availableSlots
      .filter((s) => s.room === effectiveRoom && s.cabinet === effectiveCabinet)
      .sort((a, b) => a.rack.localeCompare(b.rack));
  }, [availableSlots, effectiveRoom, effectiveCabinet]);

  const handleRoomChange = (roomVal: string) => {
    setSelectedRoom(roomVal);
    setSelectedCabinet('');
    onChange({
      storageSlotId: null,
      location: roomVal || location,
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
    setSelectedRoom('');
    setSelectedCabinet('');
    onChange({
      storageSlotId: null,
      location: 'Belum Ditempatkan',
      rack: '',
    });
    if (onSuccess) {
      onSuccess('Lokasi slot dilepaskan dari form. Simpan perubahan untuk menerapkan.');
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
        body: JSON.stringify({ room: r, cabinet: c, rack: rk }),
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

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <FolderOpen className="w-3.5 h-3.5 text-[#1E40AF]" aria-hidden="true" />
          <span>Lokasi Penyimpanan Berjenjang (Ruang &rarr; Lemari &rarr; Rak)</span>
        </div>
        <div className="flex items-center gap-2">
          {(storageSlotId || (location && location !== 'Belum Ditempatkan')) && (
            <button
              type="button"
              onClick={handleUnbind}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#92400E] hover:underline cursor-pointer"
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
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-700">
            Daftarkan Slot Rak / Laci Kosong Baru
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={newRoom}
              onChange={(e) => setNewRoom(e.target.value)}
              placeholder="1. Ruang (mis. Tool Room A)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              value={newCabinet}
              onChange={(e) => setNewCabinet(e.target.value)}
              placeholder="2. Induk / Lemari (mis. 1001)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
            <input
              type="text"
              value={newRack}
              onChange={(e) => setNewRack(e.target.value)}
              placeholder="3. Rak / Laci (mis. Laci 04)"
              className="bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF]"
            />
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

      {slots.length > 0 && (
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
              <option value="">-- Pilih Induk / Lemari --</option>
              {cabinets.map((cab) => (
                <option key={cab} value={cab}>
                  {cab}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              3. Rak / Laci (Hanya Kosong)
            </label>
            <select
              value={storageSlotId || ''}
              disabled={loading || !effectiveCabinet}
              onChange={(e) => handleRackSlotSelect(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100 focus:outline-none focus:border-[#1E40AF]"
            >
              <option value="">-- Pilih Rak Kosong --</option>
              {racks.map((sl) => (
                <option key={sl.id} value={sl.id}>
                  {sl.rack}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {occupiedCount > 0 && (
        <div className="text-[11px] text-slate-600 flex items-center gap-1.5">
          <Folder className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          <span>
            {occupiedCount} slot rak yang sudah terisi otomatis disembunyikan dari daftar pilihan.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Lokasi / Area Penyimpanan *
          </label>
          <div className="relative">
            <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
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
              className="w-full bg-slate-50 border border-slate-300 rounded pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF] focus:bg-white"
            />
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Nomor Rak / Laci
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
            className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#1E40AF] focus:bg-white"
          />
        </div>
      </div>
    </div>
  );
}
