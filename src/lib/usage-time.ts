export interface ParsedUsageWindow {
  isUnused: boolean;
  usedMinutes: number;
  usageStartAt: Date | null;
  usageEndAt: Date | null;
  error?: string;
}

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Menghitung durasi pemakaian riil dari rentang Jam Mulai - Jam Selesai.
 * Mendukung pergantian lintas tengah malam (misal 22:00 -> 02:00 = 240 menit)
 * serta opsi eksplisit "Belum sempat dipakai / 0 menit".
 */
export function resolveUsageWindowInput(input: {
  isUnused?: boolean;
  startTime?: string | null;
  endTime?: string | null;
  usageStartAt?: string | Date | null;
  usageEndAt?: string | Date | null;
  usedMinutes?: number | string | null;
  referenceDate?: Date;
}): ParsedUsageWindow {
  if (input.isUnused) {
    return {
      isUnused: true,
      usedMinutes: 0,
      usageStartAt: null,
      usageEndAt: null,
    };
  }

  // 1. Jika durasi menit diisi langsung (standar baru tanpa Jam Mulai / Jam Selesai)
  if (
    input.usedMinutes !== undefined &&
    input.usedMinutes !== null &&
    String(input.usedMinutes).trim() !== '' &&
    !input.startTime &&
    !input.endTime &&
    !input.usageStartAt &&
    !input.usageEndAt
  ) {
    const rawStr = String(input.usedMinutes).trim();
    if (!/^\d+$/.test(rawStr)) {
      return {
        isUnused: false,
        usedMinutes: 0,
        usageStartAt: null,
        usageEndAt: null,
        error: 'Durasi pemakaian (menit) harus berupa bilangan bulat non-negatif (tanpa detik).',
      };
    }
    const rawMinutes = parseInt(rawStr, 10);
    if (isNaN(rawMinutes) || rawMinutes < 0) {
      return {
        isUnused: false,
        usedMinutes: 0,
        usageStartAt: null,
        usageEndAt: null,
        error: 'Durasi pemakaian (menit) harus berupa angka >= 0.',
      };
    }
    return {
      isUnused: rawMinutes === 0,
      usedMinutes: rawMinutes,
      usageStartAt: null,
      usageEndAt: null,
    };
  }

  // 2. Jika timestamp ISO eksplisit diberikan keduanya (kompatibilitas telemetri / data historis)
  if (input.usageStartAt && input.usageEndAt) {
    const start = new Date(input.usageStartAt);
    const end = new Date(input.usageEndAt);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return {
        isUnused: false,
        usedMinutes: 0,
        usageStartAt: null,
        usageEndAt: null,
        error: 'Format waktu mulai/selesai pemakaian tidak valid.',
      };
    }
    if (end.getTime() < start.getTime()) {
      return {
        isUnused: false,
        usedMinutes: 0,
        usageStartAt: null,
        usageEndAt: null,
        error: 'Waktu selesai pemakaian tidak boleh lebih awal dari waktu mulai.',
      };
    }
    const diffMins = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
    return {
      isUnused: diffMins === 0,
      usedMinutes: diffMins,
      usageStartAt: diffMins === 0 ? null : start,
      usageEndAt: diffMins === 0 ? null : end,
    };
  }

  const startStr = typeof input.startTime === 'string' ? input.startTime.trim() : '';
  const endStr = typeof input.endTime === 'string' ? input.endTime.trim() : '';

  // 2. Jika Jam Mulai & Jam Selesai (HH:mm) diisi
  if (startStr || endStr) {
    if (!HHMM_REGEX.test(startStr) || !HHMM_REGEX.test(endStr)) {
      return {
        isUnused: false,
        usedMinutes: 0,
        usageStartAt: null,
        usageEndAt: null,
        error: 'Format Jam Mulai dan Jam Selesai harus HH:MM (contoh 08:30 dan 14:15).',
      };
    }

    const [sh, sm] = startStr.split(':').map((v) => parseInt(v, 10));
    const [eh, em] = endStr.split(':').map((v) => parseInt(v, 10));
    const startMinOfDay = sh * 60 + sm;
    const endMinOfDay = eh * 60 + em;

    const isOvernight = endMinOfDay < startMinOfDay;
    const durationMinutes = isOvernight
      ? 24 * 60 - startMinOfDay + endMinOfDay
      : endMinOfDay - startMinOfDay;

    const ref = input.referenceDate ? new Date(input.referenceDate) : new Date();
    const startDt = new Date(ref);
    startDt.setHours(sh, sm, 0, 0);

    const endDt = new Date(ref);
    endDt.setHours(eh, em, 0, 0);

    if (isOvernight) {
      // Jika dilaporkan pada pagi hari (jam ref < 12) setelah shift malam,
      // Jam Mulai berada di hari sebelumnya dan Jam Selesai di hari ini.
      if (ref.getHours() < 12 && eh < 12) {
        startDt.setDate(startDt.getDate() - 1);
      } else {
        endDt.setDate(endDt.getDate() + 1);
      }
    }

    return {
      isUnused: durationMinutes === 0,
      usedMinutes: durationMinutes,
      usageStartAt: durationMinutes === 0 ? null : startDt,
      usageEndAt: durationMinutes === 0 ? null : endDt,
    };
  }

  // 3. Fallback: angka menit wajib ada bila rentang jam tidak diisi
  if (
    input.usedMinutes === undefined ||
    input.usedMinutes === null ||
    String(input.usedMinutes).trim() === ''
  ) {
    return {
      isUnused: false,
      usedMinutes: 0,
      usageStartAt: null,
      usageEndAt: null,
      error: 'Durasi pemakaian (menit) wajib diisi atau centang opsi Belum sempat dipakai.',
    };
  }

  const rawMinutes =
    typeof input.usedMinutes === 'number'
      ? input.usedMinutes
      : parseInt(String(input.usedMinutes), 10);

  if (isNaN(rawMinutes) || rawMinutes < 0) {
    return {
      isUnused: false,
      usedMinutes: 0,
      usageStartAt: null,
      usageEndAt: null,
      error: 'Durasi pemakaian (menit) harus berupa angka >= 0.',
    };
  }

  return {
    isUnused: rawMinutes === 0,
    usedMinutes: rawMinutes,
    usageStartAt: null,
    usageEndAt: null,
  };
}

export function parseDurationMinutesInput(usedMinutesStr: string, isUnused: boolean): number | null {
  if (isUnused) return 0;
  const trimmed = usedMinutesStr.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = parseInt(trimmed, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function buildDurationMinutesClientPayload(
  usedMinutesStr: string,
  isUnused: boolean
): {
  isUnused: boolean;
  startTime: null;
  endTime: null;
  usageStartAt: null;
  usageEndAt: null;
  usedMinutes: number;
} {
  if (isUnused) {
    return {
      isUnused: true,
      startTime: null,
      endTime: null,
      usageStartAt: null,
      usageEndAt: null,
      usedMinutes: 0,
    };
  }
  const mins = parseDurationMinutesInput(usedMinutesStr, false) ?? 0;
  return {
    isUnused: false,
    startTime: null,
    endTime: null,
    usageStartAt: null,
    usageEndAt: null,
    usedMinutes: mins,
  };
}

/**
 * Menghitung durasi menit dari string "HH:mm" di sisi client untuk live preview.
 */
export function computeMinutesFromTimePair(startTime: string, endTime: string): number | null {
  if (!HHMM_REGEX.test(startTime) || !HHMM_REGEX.test(endTime)) return null;
  const [sh, sm] = startTime.split(':').map((v) => parseInt(v, 10));
  const [eh, em] = endTime.split(':').map((v) => parseInt(v, 10));
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  return endMin < startMin ? 1440 - startMin + endMin : endMin - startMin;
}

export function buildUsageWindowClientPayload(
  startTime: string,
  endTime: string,
  isUnused: boolean,
  referenceDate?: Date | string
): {
  isUnused: boolean;
  startTime: string | null;
  endTime: string | null;
  usageStartAt: string | null;
  usageEndAt: string | null;
  usedMinutes: number;
} {
  if (isUnused) {
    return {
      isUnused: true,
      startTime: null,
      endTime: null,
      usageStartAt: null,
      usageEndAt: null,
      usedMinutes: 0,
    };
  }
  const ref = referenceDate ? new Date(referenceDate) : new Date();
  const parsed = resolveUsageWindowInput({
    isUnused: false,
    startTime,
    endTime,
    referenceDate: isNaN(ref.getTime()) ? new Date() : ref,
  });
  return {
    isUnused: parsed.isUnused,
    startTime: startTime || null,
    endTime: endTime || null,
    usageStartAt: parsed.usageStartAt ? parsed.usageStartAt.toISOString() : null,
    usageEndAt: parsed.usageEndAt ? parsed.usageEndAt.toISOString() : null,
    usedMinutes: parsed.usedMinutes,
  };
}

export function formatTimeHHMM(dateVal: string | Date | null | undefined): string {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatUsageWindowLabel(
  _usageStartAt: string | Date | null | undefined,
  _usageEndAt: string | Date | null | undefined,
  usedMinutes: number,
  isUnused?: boolean
): string {
  if (isUnused || usedMinutes === 0) {
    return 'Belum dipakai (0 mnt)';
  }
  const h = Math.floor(usedMinutes / 60);
  const m = usedMinutes % 60;
  if (h > 0 && m > 0) {
    return `${usedMinutes.toLocaleString('id-ID')} mnt (${h} jam ${m} mnt)`;
  }
  if (h > 0) {
    return `${usedMinutes.toLocaleString('id-ID')} mnt (${h} jam)`;
  }
  return `${usedMinutes.toLocaleString('id-ID')} mnt`;
}
