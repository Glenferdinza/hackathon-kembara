'use client';

import React from 'react';
import { parseDurationMinutesInput } from '@/lib/usage-time';

interface UsageTimeWindowInputProps {
  usedMinutes: string;
  isUnused: boolean;
  onUsedMinutesChange: (val: string) => void;
  onIsUnusedChange: (val: boolean) => void;
  compact?: boolean;
  labelPrefix?: string;
  referenceTimeHint?: string;
}

const QUICK_MINUTE_ADDITIONS = [15, 30, 60, 120] as const;

function formatDurationLabel(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${mins.toLocaleString('id-ID')} menit (${h} jam ${m} mnt)`;
  if (h > 0) return `${mins.toLocaleString('id-ID')} menit (${h} jam)`;
  return `${mins.toLocaleString('id-ID')} menit`;
}

/**
 * Input total akumulasi durasi pemakaian alat dalam satuan MENIT (tanpa jam mulai/selesai dan tanpa detik).
 * Wajib diisi >= 1 menit atau mencentang opsi "Belum sempat dipakai (0 menit)".
 */
export function UsageTimeWindowInput({
  usedMinutes,
  isUnused,
  onUsedMinutesChange,
  onIsUnusedChange,
  compact = false,
  labelPrefix,
  referenceTimeHint,
}: UsageTimeWindowInputProps) {
  const parsedMinutes = parseDurationMinutesInput(usedMinutes, isUnused);
  const currentNumeric = /^\d+$/.test(usedMinutes.trim()) ? parseInt(usedMinutes.trim(), 10) : 0;

  const handleAddMinutes = (delta: number) => {
    if (isUnused) {
      onIsUnusedChange(false);
    }
    const next = Math.min(99999, currentNumeric + delta);
    onUsedMinutesChange(String(next));
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">
          {labelPrefix || 'Durasi Pemakaian (Menit) *'}
        </span>
        <label className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 py-1 sm:py-0 text-xs font-medium text-slate-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isUnused}
            onChange={(e) => {
              const checked = e.target.checked;
              onIsUnusedChange(checked);
              if (checked) {
                onUsedMinutesChange('0');
              } else if (usedMinutes === '0') {
                onUsedMinutesChange('');
              }
            }}
            className="w-4 h-4 rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF] cursor-pointer"
          />
          <span>Belum sempat dipakai (0 menit)</span>
        </label>
      </div>

      <div className={`flex flex-col sm:flex-row sm:items-center gap-2 ${compact ? '' : 'sm:gap-3'}`}>
        <div className="relative flex-1">
          <input
            type="text"
            inputMode="numeric"
            aria-label="Durasi pemakaian dalam menit"
            placeholder="Isi total menit pemakaian (mis. 45)"
            disabled={isUnused}
            required={!isUnused}
            value={isUnused ? '0' : usedMinutes}
            onChange={(e) => {
              const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 5);
              onUsedMinutesChange(digits);
            }}
            className="w-full min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-lg pl-3 pr-16 py-2 text-sm font-mono font-semibold text-slate-900 tabular-nums disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
            menit
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_MINUTE_ADDITIONS.map((add) => (
            <button
              key={add}
              type="button"
              disabled={isUnused}
              onClick={() => handleAddMinutes(add)}
              className="min-h-[38px] sm:min-h-[36px] px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:border-[#1E40AF] hover:text-[#1E40AF] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer tabular-nums transition-colors"
            >
              +{add}m
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
        {isUnused ? (
          <span className="font-semibold text-slate-600">
            Durasi tercatat: 0 menit (alat belum sempat dipakai)
          </span>
        ) : parsedMinutes !== null ? (
          <span className="font-semibold text-[#1E40AF]">
            Total akumulasi pemakaian: {formatDurationLabel(parsedMinutes)}
          </span>
        ) : (
          <span className="text-[#92400E] font-medium">
            Wajib isi durasi pemakaian (minimal 1 menit) atau centang Belum sempat dipakai.
          </span>
        )}
        {referenceTimeHint && <span className="text-slate-600">{referenceTimeHint}</span>}
      </div>
    </div>
  );
}
