export interface ActiveSessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  mustChangePassword?: boolean;
  employeeId?: string | null;
  employeeNik?: string | null;
}

export interface OperatorSummaryBase {
  pendingActionCount: number;
  incomingHandovers: unknown[];
  readyRequests: unknown[];
  waitingAdminRequests: unknown[];
  pendingReturnRequests: unknown[];
  heldItems: unknown[];
  criticalLifeCount: number;
  recentNotifications: unknown[];
}

export interface DashboardSummaryResponse {
  kpi: {
    totalPhysicalUnits: number;
    totalAvailable: number;
    totalBorrowed: number;
    totalToolTypes: number;
    totalToolUnits: number;
    availableTools: number;
    borrowedTools: number;
    totalInventoryTypes: number;
    totalInventoryUnits: number;
    availableInventories: number;
    borrowedInventories: number;
    activeLoansCount: number;
    overdueLoansCount: number;
    dueSoonCount: number;
    lowStockCount: number;
  };
  barChartData: Array<{
    name: string;
    total: number;
    available: number;
    borrowed: number;
  }>;
  donutChartData: Array<{
    name: string;
    value: number;
    color: string;
  }>;
  actionItems: Array<{
    id: string;
    dismissKey?: string;
    type: string;
    urgent?: boolean;
    title: string;
    description: string;
    link: string;
  }>;
  upcomingLoans: Array<{
    id: string;
    transactionNumber: string;
    borrowerName: string;
    borrowerNik: string;
    borrowerDept: string;
    borrowerPhone?: string | null;
    itemsSummary: string;
    loanDate: string;
    expectedReturnDate: string;
    statusLabel: string;
  }>;
  allStockItems: Array<{
    id: string;
    code: string;
    name: string;
    type: string;
    category: string;
    location: string;
    totalStock: number;
    availableStock: number;
    borrowedStock: number;
    repairStock: number;
    minStock: number;
    unit: string;
    isLowStock: boolean;
  }>;
  notifications: Array<{
    id: string;
    createdAt: string;
    type: string;
    title: string;
    message: string;
    link?: string | null;
  }>;
  filterMeta?: {
    period: string;
    startDate: string;
    endDate: string;
    label: string;
    periodLoansCount: number;
    periodReturnsCount: number;
  };
}

export interface HeaderSummaryResponse {
  kpi: Partial<DashboardSummaryResponse['kpi']>;
  actionItems: DashboardSummaryResponse['actionItems'];
  notifications: DashboardSummaryResponse['notifications'];
}

const CACHE_TTL_MS = 12_000;
let cachedData: DashboardSummaryResponse | null = null;
let cachedKey = 'all||';
let cachedAt = 0;
let inFlightPromise: Promise<DashboardSummaryResponse | null> | null = null;
let inFlightKey = 'all||';

let cachedSummaryData: HeaderSummaryResponse | null = null;
let cachedSummaryAt = 0;
let inFlightSummaryPromise: Promise<HeaderSummaryResponse | null> | null = null;

export interface DashboardFilterParams {
  period?: string;
  startDate?: string;
  endDate?: string;
}

/**
 * Deduplicates simultaneous `/api/dashboard` calls across AppShell, Header, and DashboardPage.
 */
export async function fetchDashboardSummary(
  forceRefresh = false,
  filter?: DashboardFilterParams
): Promise<DashboardSummaryResponse | null> {
  const period = filter?.period || 'all';
  const startDate = filter?.startDate || '';
  const endDate = filter?.endDate || '';
  const key = `${period}|${startDate}|${endDate}`;

  const now = Date.now();
  if (!forceRefresh && cachedData && cachedKey === key && now - cachedAt < CACHE_TTL_MS) {
    return cachedData;
  }

  if (!forceRefresh && inFlightPromise && inFlightKey === key) {
    return inFlightPromise;
  }

  const qs = new URLSearchParams();
  if (period && period !== 'all') qs.set('period', period);
  if (startDate) qs.set('startDate', startDate);
  if (endDate) qs.set('endDate', endDate);
  const url = qs.toString() ? `/api/dashboard?${qs.toString()}` : '/api/dashboard';

  const req = fetch(url)
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as DashboardSummaryResponse;
      cachedData = json;
      cachedKey = key;
      cachedAt = Date.now();
      if (key === 'all||') {
        cachedSummaryData = json;
        cachedSummaryAt = cachedAt;
      }
      return json;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightPromise === req) {
        inFlightPromise = null;
      }
    });

  inFlightKey = key;
  inFlightPromise = req;
  return req;
}

/**
 * Lightweight summary fetch for AppShell & Header (reuses full cache on `/`, otherwise `?summaryOnly=1`).
 */
export async function fetchHeaderSummary(forceRefresh = false): Promise<HeaderSummaryResponse | null> {
  const now = Date.now();
  if (!forceRefresh && cachedData && now - cachedAt < CACHE_TTL_MS) {
    return cachedData;
  }
  if (!forceRefresh && inFlightPromise) {
    return inFlightPromise;
  }
  if (!forceRefresh && cachedSummaryData && now - cachedSummaryAt < CACHE_TTL_MS) {
    return cachedSummaryData;
  }
  if (!forceRefresh && inFlightSummaryPromise) {
    return inFlightSummaryPromise;
  }

  const req = fetch('/api/dashboard?summaryOnly=1')
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as HeaderSummaryResponse;
      cachedSummaryData = json;
      cachedSummaryAt = Date.now();
      return json;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightSummaryPromise === req) {
        inFlightSummaryPromise = null;
      }
    });

  inFlightSummaryPromise = req;
  return req;
}

export const SUMMARY_REFRESH_EVENT = 'ypti-summary-refresh';

function broadcastSummaryRefresh() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SUMMARY_REFRESH_EVENT));
  }
}

export function invalidateDashboardSummaryCache() {
  cachedData = null;
  cachedAt = 0;
  inFlightPromise = null;
  cachedSummaryData = null;
  cachedSummaryAt = 0;
  inFlightSummaryPromise = null;
  broadcastSummaryRefresh();
}

const AUTH_CACHE_TTL_MS = 20000;
let cachedAuthUser: ActiveSessionUser | null = null;
let cachedAuthAt = 0;
let inFlightAuthPromise: Promise<ActiveSessionUser | null> | null = null;

export interface AuthSessionStatusResult {
  status: 'authenticated' | 'unauthenticated' | 'error';
  user: ActiveSessionUser | null;
  sessionReplaced?: boolean;
}

/**
 * Checks `/api/auth` while distinguishing confirmed unauthenticated responses from transient network errors.
 */
export async function fetchAuthSessionStatus(
  forceRefresh = false
): Promise<AuthSessionStatusResult> {
  const now = Date.now();
  if (!forceRefresh && cachedAuthUser && now - cachedAuthAt < AUTH_CACHE_TTL_MS) {
    return { status: 'authenticated', user: cachedAuthUser };
  }

  try {
    const res = await fetch('/api/auth', { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) {
      cachedAuthUser = null;
      cachedAuthAt = 0;
      return { status: 'unauthenticated', user: null };
    }
    if (!res.ok) {
      return { status: 'error', user: cachedAuthUser };
    }
    const json = (await res.json()) as {
      user?: ActiveSessionUser | null;
      sessionReplaced?: boolean;
    };
    const user = json.user ?? null;
    cachedAuthUser = user;
    cachedAuthAt = user ? Date.now() : 0;
    return user
      ? { status: 'authenticated', user }
      : { status: 'unauthenticated', user: null, sessionReplaced: Boolean(json.sessionReplaced) };
  } catch {
    return { status: 'error', user: cachedAuthUser };
  }
}

/**
 * Deduplicates `/api/auth` checks across AppShell route navigations and operator forms.
 */
export async function fetchAuthSessionCached(
  forceRefresh = false
): Promise<ActiveSessionUser | null> {
  const now = Date.now();
  if (!forceRefresh && cachedAuthUser && now - cachedAuthAt < AUTH_CACHE_TTL_MS) {
    return cachedAuthUser;
  }
  if (!forceRefresh && inFlightAuthPromise) {
    return inFlightAuthPromise;
  }

  const req = fetchAuthSessionStatus(forceRefresh)
    .then((result) => result.user)
    .finally(() => {
      if (inFlightAuthPromise === req) {
        inFlightAuthPromise = null;
      }
    });

  inFlightAuthPromise = req;
  return req;
}

export function invalidateAuthSessionCache() {
  cachedAuthUser = null;
  cachedAuthAt = 0;
  inFlightAuthPromise = null;
}

const WAITING_REQ_TTL_MS = 12_000;
let cachedWaitingReqCount: number | null = null;
let cachedWaitingReqAt = 0;
let inFlightWaitingReqPromise: Promise<number | null> | null = null;

export async function fetchWaitingRequestsCount(forceRefresh = false): Promise<number | null> {
  const now = Date.now();
  if (!forceRefresh && cachedWaitingReqCount !== null && now - cachedWaitingReqAt < WAITING_REQ_TTL_MS) {
    return cachedWaitingReqCount;
  }
  if (!forceRefresh && inFlightWaitingReqPromise) {
    return inFlightWaitingReqPromise;
  }

  const req = fetch('/api/loan-requests?countOnly=true')
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as { waitingAdminCount?: number };
      const count = typeof json.waitingAdminCount === 'number' ? json.waitingAdminCount : null;
      if (count !== null) {
        cachedWaitingReqCount = count;
        cachedWaitingReqAt = Date.now();
      }
      return count;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightWaitingReqPromise === req) {
        inFlightWaitingReqPromise = null;
      }
    });

  inFlightWaitingReqPromise = req;
  return req;
}

export function invalidateWaitingRequestsCountCache() {
  cachedWaitingReqCount = null;
  cachedWaitingReqAt = 0;
  inFlightWaitingReqPromise = null;
  broadcastSummaryRefresh();
}

const OP_SUMMARY_TTL_MS = 12_000;
let cachedOpFull: OperatorSummaryBase | null = null;
let cachedOpFullAt = 0;
let inFlightOpFull: Promise<OperatorSummaryBase | null> | null = null;
let cachedOpCount: { pendingActionCount: number } | null = null;
let cachedOpCountAt = 0;
let inFlightOpCount: Promise<{ pendingActionCount: number } | null> | null = null;

export async function fetchOperatorSummary<T = OperatorSummaryBase>(options?: {
  countOnly?: boolean;
  forceRefresh?: boolean;
}): Promise<T | null> {
  const countOnly = Boolean(options?.countOnly);
  const forceRefresh = Boolean(options?.forceRefresh);
  const now = Date.now();

  if (!forceRefresh && cachedOpFull && now - cachedOpFullAt < OP_SUMMARY_TTL_MS) {
    return cachedOpFull as unknown as T;
  }
  if (!forceRefresh && inFlightOpFull) {
    return (await inFlightOpFull) as unknown as T | null;
  }

  if (countOnly) {
    if (!forceRefresh && cachedOpCount && now - cachedOpCountAt < OP_SUMMARY_TTL_MS) {
      return cachedOpCount as unknown as T;
    }
    if (!forceRefresh && inFlightOpCount) {
      return (await inFlightOpCount) as unknown as T | null;
    }

    const req = fetch('/api/operator/summary?countOnly=true')
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { pendingActionCount?: number };
        const countPayload = {
          pendingActionCount:
            typeof json.pendingActionCount === 'number' ? json.pendingActionCount : 0,
        };
        cachedOpCount = countPayload;
        cachedOpCountAt = Date.now();
        return countPayload;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightOpCount === req) {
          inFlightOpCount = null;
        }
      });

    inFlightOpCount = req;
    return (await req) as unknown as T | null;
  }

  const req = fetch('/api/operator/summary')
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as OperatorSummaryBase;
      cachedOpFull = json;
      cachedOpFullAt = Date.now();
      cachedOpCount = { pendingActionCount: json.pendingActionCount ?? 0 };
      cachedOpCountAt = cachedOpFullAt;
      return json;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightOpFull === req) {
        inFlightOpFull = null;
      }
    });

  inFlightOpFull = req;
  return (await req) as unknown as T | null;
}

export function invalidateOperatorSummaryCache() {
  cachedOpFull = null;
  cachedOpFullAt = 0;
  inFlightOpFull = null;
  cachedOpCount = null;
  cachedOpCountAt = 0;
  inFlightOpCount = null;
  broadcastSummaryRefresh();
}
