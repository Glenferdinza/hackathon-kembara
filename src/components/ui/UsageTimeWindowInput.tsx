'use client';

import React, { useState } from 'react';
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

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_DURATION_MINUTES = 24 * 60 - 1;

function toHHMM(totalMinutesOfDay: number): string {
  const m = ((totalMinutesOfDay % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((v) => parseInt(v, 10));
  return h * 60 + m;
}

function nowHHMM(): string {
  const d = new Date();
  return toHHMM(d.getHours() * 60 + d.getMinutes());
}

function parseDurationPart(raw: string): number {
  const digits = raw.replace(/[^0-9]/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

/**
 * Input waktu pemakaian alat. Operator cukup mengetik DURASI (jam + menit);
 * Jam Mulai / Jam Selesai terisi otomatis dan tetap bisa dikoreksi manual.
 * Mengedit salah satu sisi selalu menjaga ketiganya konsisten.
 */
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
  const [draft, setDraft] = useState<{ h: string; m: string } | null>(null);

  const computedMinutes = isUnused ? 0 : computeMinutesFromTimePair(startTime, endTime);

  const isOvernight =
    !isUnused &&
    Boolean(startTime) &&
    Boolean(endTime) &&
    computedMinutes !== null &&
    endTime < startTime;

  const derivedH = computedMinutes !== null && !isUnused ? String(Math.floor(computedMinutes / 60)) : '';
  const derivedM = computedMinutes !== null && !isUnused ? String(computedMinutes % 60) : '';
  const shownH = draft ? draft.h : derivedH;
  const shownM = draft ? draft.m : derivedM;

  const applyDuration = (hRaw: string, mRaw: string) => {
    setDraft({ h: hRaw, m: mRaw });
    if (!hRaw.trim() && !mRaw.trim()) {
      onStartTimeChange('');
      onEndTimeChange('');
      return;
    }
    const total = Math.min(MAX_DURATION_MINUTES, parseDurationPart(hRaw) * 60 + parseDurationPart(mRaw));
    // Patokan utama Jam Selesai (saat lapor); bila hanya Jam Mulai yang diisi, Jam Selesai yang digeser.
    if (!HHMM_REGEX.test(endTime) && HHMM_REGEX.test(startTime)) {
      onEndTimeChange(toHHMM(minutesOfDay(startTime) + total));
      return;
    }
    const anchorEnd = HHMM_REGEX.test(endTime) ? endTime : nowHHMM();
    onEndTimeChange(anchorEnd);
    onStartTimeChange(toHHMM(minutesOfDay(anchorEnd) - total));
  };

  const formatDurationLabel = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `${mins} menit (${h} jam ${m} mnt)`;
    if (h > 0) return `${mins} menit (${h} jam)`;
    return `${mins} menit`;
  };

  const numberInputClass =
    'w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-sm font-mono font-semibold text-slate-900 tabular-nums text-right disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:border-[#1E40AF]';
  const timeInputClass =
    'w-full min-h-[44px] sm:min-h-0 bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono font-semibold text-slate-900 tabular-nums disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:border-[#1E40AF]';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">
          {labelPrefix || 'Durasi Pemakaian Alat'}
        </span>
        <label className="inline-flex items-center gap-2 min-h-[40px] sm:min-h-0 py-1 sm:py-0 text-xs font-medium text-slate-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isUnused}
            onChange={(e) => {
              setDraft(null);
              onIsUnusedChange(e.target.checked);
            }}
            className="w-4 h-4 rounded border-slate-300 text-[#1E40AF] focus:ring-[#1E40AF] cursor-pointer"
          />
          <span>Belum sempat dipakai (0 menit)</span>
        </label>
      </div>

      <div className={`grid grid-cols-2 gap-2 ${compact ? '' : 'sm:gap-3'}`}>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Durasi (jam)</label>
          <input
            type="text"
            inputMode="numeric"
            aria-label="Durasi pemakaian dalam jam"
            placeholder="0"
            disabled={isUnused}
            value={isUnused ? '' : shownH}
            onFocus={() => setDraft({ h: derivedH, m: derivedM })}
            onBlur={() => setDraft(null)}
            onChange={(e) => applyDuration(e.target.value.replace(/[^0-9]/g, '').slice(0, 2), shownM)}
            className={numberInputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Durasi (menit)</label>
          <input
            type="text"
            inputMode="numeric"
            aria-label="Durasi pemakaian dalam menit"
            placeholder="0"
            disabled={isUnused}
            value={isUnused ? '' : shownM}
            onFocus={() => setDraft({ h: derivedH, m: derivedM })}
            onBlur={() => setDraft(null)}
            onChange={(e) => applyDuration(shownH, e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
            className={numberInputClass}
          />
        </div>
      </div>

      <div className={`grid grid-cols-2 gap-2 ${compact ? '' : 'sm:gap-3'}`}>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Jam Mulai Pakai</label>
          <input
            type="time"
            disabled={isUnused}
            required={!isUnused}
            value={isUnused ? '' : startTime}
            onChange={(e) => {
              setDraft(null);
              onStartTimeChange(e.target.value);
            }}
            className={timeInputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Jam Selesai Pakai</label>
          <input
            type="time"
            disabled={isUnused}
            required={!isUnused}
            value={isUnused ? '' : endTime}
            onChange={(e) => {
              setDraft(null);
              onEndTimeChange(e.target.value);
            }}
            className={timeInputClass}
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
            Durasi tercatat: {formatDurationLabel(computedMinutes)} ({startTime} - {endTime}
            {isOvernight ? ', lintas tengah malam' : ''})
          </span>
        ) : (
          <span className="text-slate-600">
            Ketik durasi pemakaian; jam mulai dan selesai terisi otomatis dan bisa dikoreksi.
          </span>
        )}
        {referenceTimeHint && <span className="text-slate-600">{referenceTimeHint}</span>}
      </div>
    </div>
  );
}
