'use client';

import React, { useState } from 'react';
import { ModalDialog } from '@/components/ui/ModalDialog';

interface ReasonPromptDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  reasonLabel?: string;
  reasonRequired?: boolean;
  danger?: boolean;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

/**
 * Dialog konfirmasi dengan kolom alasan. Tombol konfirmasi hanya aktif lewat klik,
 * sehingga suffix Enter dari scanner USB tidak dapat mengeksekusi aksi.
 */
export function ReasonPromptDialog({
  isOpen,
  title,
  message,
  confirmText,
  reasonLabel = 'Alasan',
  reasonRequired = true,
  danger = true,
  submitting = false,
  onCancel,
  onConfirm,
}: ReasonPromptDialogProps) {
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const canSubmit = !submitting && (!reasonRequired || trimmed.length >= 3);

  const close = () => {
    setReason('');
    onCancel();
  };

  return (
    <ModalDialog isOpen={isOpen} onClose={close} title={title} maxWidthClass="max-w-md" preventClose={submitting}>
      <div className="p-4 sm:p-5 space-y-3 text-sm">
        <p className="text-slate-700 leading-relaxed">{message}</p>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            {reasonLabel}
            {reasonRequired ? ' *' : ' (opsional)'}
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 500))}
            rows={3}
            placeholder="Contoh: unit patah saat setting mesin, sudah dicek QC"
            className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#1E40AF]"
          />
        </div>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={close}
            disabled={submitting}
            className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold text-xs hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onConfirm(trimmed)}
            className={`min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg font-semibold text-xs text-white disabled:opacity-50 disabled:cursor-not-allowed ${
              danger ? 'bg-[#991B1B] hover:bg-[#7F1D1D]' : 'bg-[#1E40AF] hover:bg-[#1D4ED8]'
            }`}
          >
            {submitting ? 'Memproses...' : confirmText}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
