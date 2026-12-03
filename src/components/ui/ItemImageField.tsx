'use client';

import React, { useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { ITEM_IMAGE_MAX_DATA_URL_LENGTH } from '@/lib/item-image';

interface ItemImageFieldProps {
  /** URL foto tersimpan saat ini (endpoint /api/.../image), null bila belum ada. */
  existingUrl: string | null;
  /** undefined = tidak diubah, null = dihapus, string = foto baru (data URL). */
  value: string | null | undefined;
  onChange: (next: string | null | undefined) => void;
  onError: (message: string) => void;
  variant?: 'square' | 'avatar';
  maxDim?: number;
  helperText?: string;
  fallbackInitials?: string;
}

const CROP_VIEW_SIZE = 280;

export function ItemImageField({
  existingUrl,
  value,
  onChange,
  onError,
  variant = 'square',
  maxDim = 640,
  helperText,
  fallbackInitials,
}: ItemImageFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dragStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);

  const [busy, setBusy] = useState(false);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const previewSrc = typeof value === 'string' ? value : value === null ? null : existingUrl;
  const isAvatar = variant === 'avatar';

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) {
      onError('Format foto harus PNG, JPG, atau WEBP.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        setNaturalSize({ w: img.width || 1, h: img.height || 1 });
        setZoom(1);
        setOffset({ x: 0, y: 0 });
        setCropSrc(rawUrl);
      };
      img.onerror = () => onError('Gagal membaca file foto.');
      img.src = rawUrl;
    };
    reader.onerror = () => onError('Gagal memuat file foto.');
    reader.readAsDataURL(file);
    if (inputRef.current) inputRef.current.value = '';
  };

  // Base scale agar gambar menutupi penuh kotak CROP_VIEW_SIZE x CROP_VIEW_SIZE pada zoom=1
  const baseScale = Math.max(
    CROP_VIEW_SIZE / Math.max(1, naturalSize.w),
    CROP_VIEW_SIZE / Math.max(1, naturalSize.h)
  );
  const effectiveScale = baseScale * zoom;
  const drawnW = naturalSize.w * effectiveScale;
  const drawnH = naturalSize.h * effectiveScale;
  const maxOffsetX = Math.max(0, (drawnW - CROP_VIEW_SIZE) / 2);
  const maxOffsetY = Math.max(0, (drawnH - CROP_VIEW_SIZE) / 2);

  const clampOffset = (nx: number, ny: number, nextZoom = zoom) => {
    const nextScale = baseScale * nextZoom;
    const limX = Math.max(0, (naturalSize.w * nextScale - CROP_VIEW_SIZE) / 2);
    const limY = Math.max(0, (naturalSize.h * nextScale - CROP_VIEW_SIZE) / 2);
    return {
      x: Math.max(-limX, Math.min(limX, nx)),
      y: Math.max(-limY, Math.min(limY, ny)),
    };
  };

  const handleApplyCrop = async () => {
    if (!cropSrc) return;
    setBusy(true);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Gagal memproses gambar.'));
        el.src = cropSrc;
      });

      const outDim = Math.min(maxDim, 640);
      const canvas = document.createElement('canvas');
      canvas.width = outDim;
      canvas.height = outDim;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        onError('Canvas browser tidak tersedia.');
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, outDim, outDim);

      const ratio = outDim / CROP_VIEW_SIZE;
      const clamped = clampOffset(offset.x, offset.y, zoom);
      const drawX = (CROP_VIEW_SIZE / 2 + clamped.x - drawnW / 2) * ratio;
      const drawY = (CROP_VIEW_SIZE / 2 + clamped.y - drawnH / 2) * ratio;
      ctx.drawImage(img, drawX, drawY, drawnW * ratio, drawnH * ratio);

      let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      if (dataUrl.length > ITEM_IMAGE_MAX_DATA_URL_LENGTH) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.65);
      }
      if (dataUrl.length > ITEM_IMAGE_MAX_DATA_URL_LENGTH) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.5);
      }
      if (dataUrl.length > ITEM_IMAGE_MAX_DATA_URL_LENGTH) {
        onError('Foto masih terlalu besar setelah dikompresi. Gunakan foto lain.');
        return;
      }

      onChange(dataUrl);
      setCropSrc(null);
    } catch {
      onError('Gagal memotong & menyimpan foto.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-start gap-3">
      <div
        className={`${
          isAvatar ? 'w-16 h-16 rounded-full' : 'w-20 h-20 rounded-lg'
        } shrink-0 border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden`}
      >
        {previewSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={previewSrc}
            alt={isAvatar ? 'Foto profil' : 'Foto item'}
            className="w-full h-full object-cover"
          />
        ) : (
          <span
            className={`${
              isAvatar && fallbackInitials
                ? 'text-base font-bold text-slate-600'
                : 'text-[11px] text-slate-600 text-center px-1 leading-tight'
            }`}
          >
            {isAvatar && fallbackInitials ? fallbackInitials : 'Belum ada foto'}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1.5 min-w-0">
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0])}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            className="min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold text-xs hover:bg-slate-50 cursor-pointer"
          >
            {busy ? 'Memproses...' : previewSrc ? 'Ganti & Atur Foto' : 'Unggah & Atur Foto'}
          </button>
          {previewSrc && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange(existingUrl ? null : undefined)}
              className="min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-[#991B1B] font-semibold text-xs hover:bg-[#FEF2F2] cursor-pointer"
            >
              Hapus Foto
            </button>
          )}
        </div>
        <span className="text-[11px] text-slate-600 leading-snug">
          {helperText ||
            'Opsional. PNG/JPG/WEBP, dapat diatur posisi & zoom (crop) sebelum disimpan.'}
        </span>
      </div>

      {/* Modal Crop & Zoom Interaktif */}
      <ModalDialog
        isOpen={Boolean(cropSrc)}
        onClose={() => {
          if (!busy) setCropSrc(null);
        }}
        title={isAvatar ? 'Atur Posisi & Zoom Foto Profil' : 'Atur Posisi & Zoom Foto Alat'}
        subtitle="Geser foto untuk memposisikan bagian yang ingin ditampilkan"
        maxWidthClass="max-w-sm"
        zIndexClass="z-[70]"
        preventClose={busy}
      >
        <div className="p-4 space-y-4 text-xs">
          <div className="flex justify-center">
            <div
              className="relative bg-slate-900 overflow-hidden select-none touch-none border border-slate-300 rounded-lg cursor-grab active:cursor-grabbing"
              style={{ width: CROP_VIEW_SIZE, height: CROP_VIEW_SIZE }}
              onPointerDown={(e) => {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                dragStartRef.current = {
                  x: e.clientX,
                  y: e.clientY,
                  origX: offset.x,
                  origY: offset.y,
                };
              }}
              onPointerMove={(e) => {
                if (!dragStartRef.current) return;
                const dx = e.clientX - dragStartRef.current.x;
                const dy = e.clientY - dragStartRef.current.y;
                setOffset(
                  clampOffset(dragStartRef.current.origX + dx, dragStartRef.current.origY + dy)
                );
              }}
              onPointerUp={() => {
                dragStartRef.current = null;
              }}
              onPointerCancel={() => {
                dragStartRef.current = null;
              }}
            >
              {cropSrc && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={cropSrc}
                  alt="Pratinjau crop"
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: CROP_VIEW_SIZE / 2 + Math.max(-maxOffsetX, Math.min(maxOffsetX, offset.x)) - drawnW / 2,
                    top: CROP_VIEW_SIZE / 2 + Math.max(-maxOffsetY, Math.min(maxOffsetY, offset.y)) - drawnH / 2,
                    width: drawnW,
                    height: drawnH,
                    maxWidth: 'none',
                    pointerEvents: 'none',
                  }}
                />
              )}
              {isAvatar && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-full border-2 border-white/80 shadow-[0_0_0_9999px_rgba(15,23,42,0.45)]"
                />
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
              <span>Perbesaran (Zoom)</span>
              <span className="font-mono tabular-nums">{zoom.toFixed(2)}x</span>
            </div>
            <div className="flex items-center gap-2">
              <ZoomOut className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
              <input
                type="range"
                min="1"
                max="3"
                step="0.05"
                aria-label="Zoom foto"
                value={zoom}
                onChange={(e) => {
                  const nextZoom = parseFloat(e.target.value);
                  setZoom(nextZoom);
                  setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom));
                }}
                className="flex-1 accent-[#1E40AF] cursor-pointer"
              />
              <ZoomIn className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
                title="Reset posisi & zoom"
                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setCropSrc(null)}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleApplyCrop}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-[#1E40AF] hover:bg-blue-800 rounded cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Menyimpan...' : 'Terapkan Foto'}
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
