export type DatePeriodPreset = 'all' | 'today' | 'week' | 'month' | 'year' | 'custom';

export interface ResolvedDateRange {
  period: DatePeriodPreset;
  isFiltered: boolean;
  start: Date | null;
  end: Date | null;
  startDateStr: string;
  endDateStr: string;
  label: string;
}

function toYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseYmdStart(ymd: string): Date | null {
  const trimmed = ymd.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (isNaN(dt.getTime())) return null;
  return dt;
}

function parseYmdEnd(ymd: string): Date | null {
  const trimmed = ymd.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 23, 59, 59, 999);
  if (isNaN(dt.getTime())) return null;
  return dt;
}

export function resolveDateRange(
  rawPeriod?: string | null,
  rawStart?: string | null,
  rawEnd?: string | null,
  nowRef?: Date
): ResolvedDateRange {
  const now = nowRef ? new Date(nowRef) : new Date();
  const normalized = (rawPeriod || 'all').trim().toLowerCase();
  const period: DatePeriodPreset =
    normalized === 'today' ||
    normalized === 'week' ||
    normalized === 'month' ||
    normalized === 'year' ||
    normalized === 'custom'
      ? normalized
      : 'all';

  if (period === 'all') {
    return {
      period: 'all',
      isFiltered: false,
      start: null,
      end: null,
      startDateStr: '',
      endDateStr: '',
      label: 'Semua Waktu',
    };
  }

  if (period === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const ymd = toYmd(now);
    return {
      period: 'today',
      isFiltered: true,
      start,
      end,
      startDateStr: ymd,
      endDateStr: ymd,
      label: `Hari Ini (${ymd})`,
    };
  }

  if (period === 'week') {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const s = toYmd(monday);
    const e = toYmd(now);
    return {
      period: 'week',
      isFiltered: true,
      start: monday,
      end,
      startDateStr: s,
      endDateStr: e,
      label: `Minggu Ini (${s} s/d ${e})`,
    };
  }

  if (period === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const s = toYmd(start);
    const e = toYmd(now);
    return {
      period: 'month',
      isFiltered: true,
      start,
      end,
      startDateStr: s,
      endDateStr: e,
      label: `Bulan Ini (${s} s/d ${e})`,
    };
  }

  if (period === 'year') {
    const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const s = toYmd(start);
    const e = toYmd(now);
    return {
      period: 'year',
      isFiltered: true,
      start,
      end,
      startDateStr: s,
      endDateStr: e,
      label: `Tahun Ini (${s} s/d ${e})`,
    };
  }

  // Custom date range
  const parsedStart = rawStart ? parseYmdStart(rawStart) : null;
  const parsedEnd = rawEnd ? parseYmdEnd(rawEnd) : null;

  if (!parsedStart && !parsedEnd) {
    return {
      period: 'all',
      isFiltered: false,
      start: null,
      end: null,
      startDateStr: '',
      endDateStr: '',
      label: 'Semua Waktu',
    };
  }

  let start = parsedStart ?? new Date(parsedEnd!.getFullYear(), parsedEnd!.getMonth(), parsedEnd!.getDate(), 0, 0, 0, 0);
  let end = parsedEnd ?? new Date(parsedStart!.getFullYear(), parsedStart!.getMonth(), parsedStart!.getDate(), 23, 59, 59, 999);
  if (start.getTime() > end.getTime()) {
    const swapStart = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);
    const swapEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59, 999);
    start = swapStart;
    end = swapEnd;
  }
  const s = toYmd(start);
  const e = toYmd(end);
  return {
    period: 'custom',
    isFiltered: true,
    start,
    end,
    startDateStr: s,
    endDateStr: e,
    label: `Custom (${s} s/d ${e})`,
  };
}
