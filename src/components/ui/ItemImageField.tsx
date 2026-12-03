'use client';

import React, { useRef, useState } from 'react';
import { compressImageFileToDataUrl, ITEM_IMAGE_MAX_DATA_URL_LENGTH } from '@/lib/item-image';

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

export function ItemImageField({
  existingUrl,
  value,
  onChange,
  onError,
  variant = 'square',
  maxDim = 1024,
  helperText,
  fallbackInitials,
}: ItemImageFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const previewSrc = typeof value === 'string' ? value : value === null ? null : existingUrl;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) {
      onError('Format foto harus PNG, JPG, atau WEBP.');
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, maxDim);
      if (dataUrl.length > ITEM_IMAGE_MAX_DATA_URL_LENGTH) {
        onError('Foto masih terlalu besar setelah dikompresi. Gunakan foto beresolusi lebih kecil.');
        return;
      }
      onChange(dataUrl);
    } catch {
      onError('Gagal membaca file foto.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const isAvatar = variant === 'avatar';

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
            {busy ? 'Memproses...' : previewSrc ? 'Ganti Foto' : 'Unggah Foto'}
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
            'Opsional. PNG/JPG/WEBP, otomatis dikompres. Boleh dikosongkan dan diunggah belakangan.'}
        </span>
      </div>
    </div>
  );
}
