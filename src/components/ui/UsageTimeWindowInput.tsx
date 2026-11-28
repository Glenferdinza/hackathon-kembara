'use client';

import React from 'react';
import { computeMinutesFromTimePair } from '@/lib/usage-time';

interface UsageTimeWindowInputProps {
  startTime: string;
  endTime: string;
  isUnused: boolean;
  onStartTimeChange: (val: string) => void;
  onEndTimeChange: (val: string) => void;
  onIsUnusedChange: (val: boolean) => void;
  compact?: boolean;
  labelPrefix?: string;
  referenceTimeHint?: string;
}

export function UsageTimeWindowInput({
  startTime,
  endTime,
  isUnused,
  onStartTimeChange,
  onEndTimeChange,
  onIsUnusedChange,
  compact = false,
  labelPrefix,
  referenceTimeHint,
}: UsageTimeWindowInputProps) {
  const computedMinutes = isUnused
    ? 0
    : computeMinutesFromTimePair(startTime, endTime);

  const isOvernight =
    !isUnused &&
    Boolean(startTime) &&
    Boolean(endTime) &&
    computedMinutes !== null &&
    endTime < startTime;

  const formatDurationLabel = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `${mins} menit (${h} jam ${m} mnt)`;
    if (h > 0) return `${mins} menit (${h} jam)`;
    return `${mins} menit`;
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">
          {labelPrefix || 'Waktu Pemakaian Riil Alat (Jam Mulai - Jam Selesai)'}
        </span>
        <label className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 py-1 sm:py-0 text-xs font-medium text-slate-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isUnused}
            onChange={(e) => onIsUnusedChange(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF] cursor-pointer"
          />
          <span>Belum sempat dipakai (0 menit)</span>
        </label>
      </div>

      <div className={`grid grid-cols-2 gap-2 ${compact ? '' : 'sm:gap-3'}`}>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Jam Mulai Pakai
          </label>
          <input
            type="time"
            disabled={isUnused}
            required={!isUnused}
            value={isUnused ? '' : startTime}
            onChange={(e) => onStartTimeChange(e.target.value)}
            className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono font-semibold text-slate-900 tabular-nums disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Jam Selesai Pakai
          </label>
          <input
            type="time"
            disabled={isUnused}
            required={!isUnused}
            value={isUnused ? '' : endTime}
            onChange={(e) => onEndTimeChange(e.target.value)}
            className="w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono font-semibold text-slate-900 tabular-nums disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:border-[#1E40AF]"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
        {isUnused ? (
          <span className="font-semibold text-slate-600">
            Durasi tercatat: 0 menit (alat tidak jadi digunakan)
          </span>
        ) : computedMinutes !== null ? (
          <span className="font-semibold text-[#1E40AF]">
            Durasi terhitung: {formatDurationLabel(computedMinutes)}
            {isOvernight ? ' — Lintas tengah malam (+1 hari)' : ''}
          </span>
        ) : (
          <span className="text-slate-600">
            Isi Jam Mulai dan Jam Selesai pemakaian aktual pada mesin
          </span>
        )}
        {referenceTimeHint && (
          <span className="text-slate-600">{referenceTimeHint}</span>
        )}
      </div>
    </div>
  );
}
