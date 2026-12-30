import type {
  MembershipPlan,
  MembershipSubscription,
  UserProfile,
} from '../types.ts';
import {
  computeEffectiveMembershipFromSubscriptions,
  deriveCustomerSheetStatus,
} from './membershipRecalc.ts';
import { getPaymentMethodLabel, normalizePaymentMethodId } from './paymentMethods.ts';
import {
  getYangonDateString,
  getYangonDateTimeString,
  getYangonMonthKey,
  getYangonYear,
  parseAnyTimestampToMs,
  resolveBusinessPaymentDate,
} from './yangonTime.ts';

export const DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID = '12IZEyEtGIAGuUL1bVbJRptMuVpfDOfwJoKHZK6QeNrU';
export const GOOGLE_SHEETS_API_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

/**
 * Exact existing workbook tabs — must NEVER be renamed, dropped, or redesigned.
 */
export const SHEET_TABS = {
  DASHBOARD: 'Dashboard',
  CUSTOMERS: 'Customers',
  PLANS: 'Plans',
  DAILY_INCOME: 'Daily Income',
  MONTHLY_SUMMARY: 'Monthly Summary',
  YEARLY: 'Yearly',
  PAYMENTS: 'Payments',
  MEMBERSHIP_HISTORY: 'Membership History',
} as const;

export type SheetTabName = (typeof SHEET_TABS)[keyof typeof SHEET_TABS];

export const ALL_EXPECTED_SHEET_TABS: SheetTabName[] = [
  SHEET_TABS.DASHBOARD,
  SHEET_TABS.CUSTOMERS,
  SHEET_TABS.PLANS,
  SHEET_TABS.DAILY_INCOME,
  SHEET_TABS.MONTHLY_SUMMARY,
  SHEET_TABS.YEARLY,
  SHEET_TABS.PAYMENTS,
  SHEET_TABS.MEMBERSHIP_HISTORY,
];

/**
 * Existing `Payments` sheet preserves Payment Method in column I (0-based index 8).
 */
export const PAYMENTS_PAYMENT_METHOD_COL_INDEX = 8;

export function columnIndexToA1(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let result = '';
  do {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

/**
 * Neutralizes spreadsheet formula injection on untrusted user strings.
 * Real numbers and valid ISO dates should be written with their native type or
 * after formatting via trusted server helpers (not arbitrary user text).
 */
export function sanitizeSheetText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value).replace(/[\0\r\n]+/g, ' ').trim();
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Maps internal payment method IDs (`kbzpay`, `wavepay`, `ayapay`) to the
 * exact display labels preserved in Payments column I (`KBZPay`, `WavePay`, `AYA Pay`).
 */
export function formatPaymentMethodSheetLabel(raw: unknown): string {
  const normalized = normalizePaymentMethodId(raw);
  if (normalized) return getPaymentMethodLabel(normalized);
  const str = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!str) return 'Unknown';
  if (str.includes('kbz') || str.includes('kpay')) return 'KBZPay';
  if (str.includes('wave')) return 'WavePay';
  if (str.includes('aya')) return 'AYA Pay';
  return sanitizeSheetText(raw);
}

export type PaymentSheetStatus =
  | 'Pending / Manual Review'
  | 'Approved'
  | 'Rejected'
  | 'Revoked';

export function mapPaymentSheetStatus(sub: Partial<MembershipSubscription>): PaymentSheetStatus {
  if (sub.revocationStatus === 'revoked') return 'Revoked';
  if (sub.status === 'rejected') return 'Rejected';
  if (sub.status === 'verified' || sub.status === 'active') return 'Approved';
  if (sub.status === 'cancelled') return 'Revoked';
  return 'Pending / Manual Review';
}

/**
 * Only approved/verified non-revoked, non-rejected, non-cancelled payments count as revenue.
 */
export function isRevenueCountedPayment(sub: Partial<MembershipSubscription>): boolean {
  if (!sub) return false;
  if (sub.revocationStatus === 'revoked') return false;
  if (sub.status !== 'verified' && sub.status !== 'active') return false;
  return sub.paymentVerified !== false;
}

export type MembershipHistoryEventType =
  | 'New Subscription'
  | 'Renewal'
  | 'Extension'
  | 'Revocation'
  | 'Cancellation'
  | 'Rejection'
  | 'Archived'
  | 'Restored'
  | 'Payment Submitted';

export function buildMembershipHistoryEventId(
  subId: string,
  eventType: MembershipHistoryEventType,
  timestampOrKey?: string
): string {
  const cleanSub = String(subId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const cleanType = eventType.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const suffix = timestampOrKey
    ? `_${String(timestampOrKey).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`
    : '';
  return `evt_${cleanSub}_${cleanType}${suffix}`.slice(0, 140);
}

function normalizeHeader(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TAB_HEADER_ALIASES = {
  [SHEET_TABS.CUSTOMERS]: {
    uid: ['firebase uid', 'user id', 'uid', 'customer id', 'account id'],
    name: ['full name', 'customer name', 'student name', 'name', 'display name'],
    email: ['email', 'email address', 'user email'],
    status: ['membership status', 'status', 'customer status'],
    plan: ['plan', 'active plan', 'plan name', 'current plan', 'membership plan'],
    tier: ['tier', 'membership tier'],
    startDate: ['start date', 'membership start', 'activated date', 'activated at', 'join date', 'joined date'],
    expiryDate: ['expiry date', 'end date', 'expires at', 'membership expiry', 'expiration date'],
    lifetime: ['lifetime', 'lifetime access', 'is lifetime'],
    updatedAt: ['last updated', 'updated at', 'last synced', 'synced at'],
  },
  [SHEET_TABS.PAYMENTS]: {
    subscriptionId: ['subscription id', 'payment id', 'order id', 'record id', 'id'],
    paymentDate: ['payment date', 'date', 'paid date', 'business date'],
    uid: ['firebase uid', 'user id', 'uid', 'customer id'],
    customerName: ['customer name', 'student name', 'full name', 'name'],
    customerEmail: ['email', 'customer email', 'student email', 'user email'],
    planName: ['plan', 'plan name', 'membership plan'],
    amount: ['amount', 'price', 'paid amount', 'amount mmk', 'total'],
    currency: ['currency'],
    paymentMethod: ['payment method', 'method', 'payment channel', 'provider'],
    transactionId: ['transaction id', 'tx id', 'txid', 'reference', 'payment reference', 'ref'],
    status: ['status', 'payment status', 'verification status'],
    verifiedBy: ['verified by', 'approved by', 'reviewed by'],
    approvalDate: ['approval date', 'approved date', 'verified date', 'verified at'],
    source: ['source', 'channel', 'origin'],
    notes: ['notes', 'reason', 'remarks', 'rejection reason', 'revocation reason'],
    archived: ['archived', 'is archived'],
    updatedAt: ['updated at', 'last updated', 'last synced', 'synced at'],
  },
  [SHEET_TABS.MEMBERSHIP_HISTORY]: {
    eventId: ['event id', 'history id', 'log id', 'id'],
    eventDate: ['event date', 'date', 'timestamp', 'recorded at', 'occurred at'],
    uid: ['firebase uid', 'user id', 'uid', 'customer id'],
    customerEmail: ['email', 'customer email', 'user email'],
    customerName: ['customer name', 'student name', 'name'],
    subscriptionId: ['subscription id', 'payment id', 'order id'],
    eventType: ['event type', 'action', 'event', 'type'],
    planName: ['plan', 'plan name', 'membership plan'],
    previousStatus: ['previous status', 'old status', 'from status'],
    newStatus: ['new status', 'status', 'to status'],
    startDate: ['start date', 'effective start'],
    expiryDate: ['expiry date', 'end date', 'effective end'],
    actor: ['actor', 'changed by', 'performed by', 'verified by', 'admin'],
    source: ['source', 'channel'],
    notes: ['notes', 'reason', 'details', 'remarks'],
  },
} as const;

/**
 * Finds the 0-based header row index inside the first 10 rows of a sheet tab.
 */
export function detectHeaderRowIndex(
  rows: unknown[][],
  keyAliases: string[]
): number {
  const normalizedKeys = new Set(keyAliases.map(normalizeHeader));
  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(rows.length, 10);
  for (let r = 0; r < maxScan; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    let score = 0;
    for (const cell of row) {
      const h = normalizeHeader(cell);
      if (h && normalizedKeys.has(h)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestScore > 0 ? bestIdx : 0;
}

/**
 * Inspects cells returned with `valueRenderOption=FORMULA` and identifies
 * every column index containing at least one formula in data rows (below header row).
 * Mapped writes ALWAYS exclude these columns so workbook formulas are NEVER overwritten.
 */
export function detectFormulaColumns(
  formulaRows: unknown[][],
  headerRowIndex: number
): Set<number> {
  const cols = new Set<number>();
  for (let r = headerRowIndex + 1; r < formulaRows.length; r++) {
    const row = Array.isArray(formulaRows[r]) ? formulaRows[r] : [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (typeof cell === 'string' && cell.trim().startsWith('=')) {
        cols.add(c);
      }
    }
  }
  return cols;
}

export interface DiscoveredSheetColumnMap {
  headerRowIndex: number;
  headers: string[];
  formulaColumns: number[];
  keyColumnIndex: number;
  fieldToCol: Record<string, number>;
}

/**
 * Discovers writable column indices dynamically from actual workbook header row values.
 * Formula columns are excluded from `fieldToCol` so calculated cells stay untouched.
 */
export function buildDynamicColumnMap(
  tabName:
    | typeof SHEET_TABS.CUSTOMERS
    | typeof SHEET_TABS.PAYMENTS
    | typeof SHEET_TABS.MEMBERSHIP_HISTORY,
  valueRows: unknown[][],
  formulaRows: unknown[][] = []
): DiscoveredSheetColumnMap {
  const aliasTable = TAB_HEADER_ALIASES[tabName] as Record<string, readonly string[]>;
  const allAliases = Object.values(aliasTable).flat();
  const headerRowIndex = detectHeaderRowIndex(valueRows, allAliases);
  const rawHeaderRow = Array.isArray(valueRows[headerRowIndex]) ? valueRows[headerRowIndex] : [];
  const headers = rawHeaderRow.map((h) => String(h ?? '').trim());
  const normalizedHeaders = headers.map(normalizeHeader);

  const formulaSet = detectFormulaColumns(formulaRows, headerRowIndex);
  const fieldToCol: Record<string, number> = {};
  const usedIndices = new Set<number>();

  for (const [field, aliases] of Object.entries(aliasTable)) {
    const aliasSet = new Set(aliases.map(normalizeHeader));
    let matchedIdx = -1;

    // Exact match pass
    for (let c = 0; c < normalizedHeaders.length; c++) {
      if (usedIndices.has(c) || formulaSet.has(c)) continue;
      if (aliasSet.has(normalizedHeaders[c])) {
        matchedIdx = c;
        break;
      }
    }

    // Soft contains pass (only if not matched exactly)
    if (matchedIdx === -1) {
      for (let c = 0; c < normalizedHeaders.length; c++) {
        if (usedIndices.has(c) || formulaSet.has(c)) continue;
        const h = normalizedHeaders[c];
        if (!h) continue;
        if (aliases.some((a) => h.includes(normalizeHeader(a)))) {
          matchedIdx = c;
          break;
        }
      }
    }

    if (matchedIdx >= 0) {
      fieldToCol[field] = matchedIdx;
      usedIndices.add(matchedIdx);
    }
  }

  // Strictly preserve Payments Payment Method column I (index 8) when unmapped or blank,
  // provided column I is not a formula column.
  if (
    tabName === SHEET_TABS.PAYMENTS &&
    !('paymentMethod' in fieldToCol) &&
    !formulaSet.has(PAYMENTS_PAYMENT_METHOD_COL_INDEX) &&
    headers.length > PAYMENTS_PAYMENT_METHOD_COL_INDEX
  ) {
    fieldToCol.paymentMethod = PAYMENTS_PAYMENT_METHOD_COL_INDEX;
  }

  const keyField =
    tabName === SHEET_TABS.CUSTOMERS
      ? 'uid'
      : tabName === SHEET_TABS.PAYMENTS
        ? 'subscriptionId'
        : 'eventId';

  const keyColumnIndex = typeof fieldToCol[keyField] === 'number' ? fieldToCol[keyField] : -1;

  return {
    headerRowIndex,
    headers,
    formulaColumns: Array.from(formulaSet).sort((a, b) => a - b),
    keyColumnIndex,
    fieldToCol,
  };
}

export interface SheetCellWrite {
  colIndex: number;
  value: string | number | boolean;
}

export function buildCustomerSheetRowWrites(
  map: DiscoveredSheetColumnMap,
  user: Partial<UserProfile>,
  userSubscriptions: MembershipSubscription[],
  opts?: { now?: Date; fallbackPlans?: MembershipPlan[] }
): { keyValue: string; writes: SheetCellWrite[] } {
  const nowDate = opts?.now ?? new Date();
  const uid = String(user.uid || '').trim();
  const summary =
    userSubscriptions.length > 0
      ? computeEffectiveMembershipFromSubscriptions(userSubscriptions, {
          now: nowDate,
          fallbackPlans: opts?.fallbackPlans,
        })
      : null;

  const status = deriveCustomerSheetStatus(user, userSubscriptions, nowDate, opts?.fallbackPlans);
  const planName = summary
    ? summary.hasActiveAccess
      ? summary.activePlanName
      : ''
    : user.membershipStatus === 'approved'
      ? user.activePlanName || ''
      : '';
  const tier = summary
    ? summary.hasActiveAccess
      ? summary.membershipTier
      : 'free'
    : user.membershipTier || 'free';
  const isLifetime = summary ? summary.lifetimeAccess : user.lifetimeAccess === true;
  const startDate = summary
    ? summary.startDateYangon
    : user.lifetimeActivatedAt
      ? getYangonDateString(user.lifetimeActivatedAt)
      : '';
  const expiryDate = summary
    ? summary.expiryDateYangon
    : isLifetime
      ? 'Lifetime'
      : user.membershipExpiresAt
        ? getYangonDateString(user.membershipExpiresAt)
        : '';

  const values: Record<string, string | number | boolean> = {
    uid: sanitizeSheetText(uid),
    name: sanitizeSheetText(user.displayName || ''),
    email: sanitizeSheetText(user.email || ''),
    status,
    plan: sanitizeSheetText(planName),
    tier: sanitizeSheetText(tier),
    startDate,
    expiryDate,
    lifetime: isLifetime ? 'Yes' : 'No',
    updatedAt: getYangonDateTimeString(nowDate),
  };

  const writes: SheetCellWrite[] = [];
  for (const [field, val] of Object.entries(values)) {
    const colIndex = map.fieldToCol[field];
    if (typeof colIndex === 'number' && colIndex >= 0) {
      writes.push({ colIndex, value: val });
    }
  }
  return { keyValue: uid, writes };
}

export function buildPaymentSheetRowWrites(
  map: DiscoveredSheetColumnMap,
  sub: Partial<MembershipSubscription>,
  opts?: { now?: Date }
): { keyValue: string; writes: SheetCellWrite[] } {
  const nowDate = opts?.now ?? new Date();
  const subId = String(sub.id || '').trim();
  const createdMs = parseAnyTimestampToMs(sub.createdAt);
  const paymentDate = resolveBusinessPaymentDate(
    sub.paymentDate,
    createdMs ?? sub.verifiedAt ?? nowDate
  );
  const approvalDateRaw =
    (sub as { approvalDateYangon?: unknown }).approvalDateYangon || sub.verifiedAt || '';
  const approvalDate =
    typeof approvalDateRaw === 'string' && approvalDateRaw
      ? resolveBusinessPaymentDate(approvalDateRaw, nowDate)
      : '';

  const status = mapPaymentSheetStatus(sub);
  const sourceRaw = (sub as { source?: unknown }).source;
  const sourceLabel =
    sourceRaw === 'telegram' ? 'Telegram' : sourceRaw === 'web_app' ? 'Web App' : 'Web App';
  const notesRaw =
    status === 'Revoked'
      ? sub.revocationReason || ''
      : status === 'Rejected'
        ? sub.rejectionReason || ''
        : sub.paymentOcrError || '';

  const amountNum =
    typeof sub.amount === 'number' && Number.isFinite(sub.amount) ? sub.amount : Number(sub.amount || 0);

  const values: Record<string, string | number | boolean> = {
    subscriptionId: sanitizeSheetText(subId),
    paymentDate,
    uid: sanitizeSheetText(sub.userId || ''),
    customerName: sanitizeSheetText(sub.fullName || sub.userName || ''),
    customerEmail: sanitizeSheetText(sub.userEmail || ''),
    planName: sanitizeSheetText(sub.planName || ''),
    amount: Number.isFinite(amountNum) ? amountNum : 0,
    currency: sanitizeSheetText(sub.currency || 'MMK'),
    paymentMethod: formatPaymentMethodSheetLabel(sub.paymentMethod),
    transactionId: sanitizeSheetText(sub.transactionId || sub.paymentReference || ''),
    status,
    verifiedBy: sanitizeSheetText(sub.verifiedBy || ''),
    approvalDate,
    source: sourceLabel,
    notes: sanitizeSheetText(notesRaw),
    archived: sub.archived === true ? 'Yes' : 'No',
    updatedAt: getYangonDateTimeString(nowDate),
  };

  const writes: SheetCellWrite[] = [];
  for (const [field, val] of Object.entries(values)) {
    const colIndex = map.fieldToCol[field];
    if (typeof colIndex === 'number' && colIndex >= 0) {
      writes.push({ colIndex, value: val });
    }
  }
  return { keyValue: subId, writes };
}

export interface MembershipHistoryEventPayload {
  eventId: string;
  eventDate?: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  subscriptionId: string;
  eventType: MembershipHistoryEventType;
  planName?: string;
  previousStatus?: string;
  newStatus: string;
  startDate?: string;
  expiryDate?: string;
  actor?: string;
  source?: string;
  notes?: string;
}

export function buildMembershipHistorySheetRowWrites(
  map: DiscoveredSheetColumnMap,
  event: MembershipHistoryEventPayload
): { keyValue: string; writes: SheetCellWrite[] } {
  const eventDate = event.eventDate
    ? getYangonDateTimeString(event.eventDate)
    : getYangonDateTimeString(new Date());

  const values: Record<string, string | number | boolean> = {
    eventId: sanitizeSheetText(event.eventId),
    eventDate,
    uid: sanitizeSheetText(event.userId),
    customerEmail: sanitizeSheetText(event.userEmail || ''),
    customerName: sanitizeSheetText(event.userName || ''),
    subscriptionId: sanitizeSheetText(event.subscriptionId),
    eventType: sanitizeSheetText(event.eventType),
    planName: sanitizeSheetText(event.planName || ''),
    previousStatus: sanitizeSheetText(event.previousStatus || ''),
    newStatus: sanitizeSheetText(event.newStatus),
    startDate: event.startDate || '',
    expiryDate: event.expiryDate || '',
    actor: sanitizeSheetText(event.actor || ''),
    source: sanitizeSheetText(event.source || 'web_app'),
    notes: sanitizeSheetText(event.notes || ''),
  };

  const writes: SheetCellWrite[] = [];
  for (const [field, val] of Object.entries(values)) {
    const colIndex = map.fieldToCol[field];
    if (typeof colIndex === 'number' && colIndex >= 0) {
      writes.push({ colIndex, value: val });
    }
  }
  return { keyValue: event.eventId, writes };
}

export interface IncomeSummaryResult {
  daily: Record<string, { approvedCount: number; totalRevenue: number; totalSubmissions: number }>;
  monthly: Record<string, { approvedCount: number; totalRevenue: number; totalSubmissions: number }>;
  yearly: Record<number, { approvedCount: number; totalRevenue: number; totalSubmissions: number }>;
}

/**
 * Pure dynamic income aggregator using `Asia/Yangon` business dates.
 * Works for ANY year (no hardcoded 2026 limit; supports 2026..2080+).
 * Only approved, non-revoked payments contribute to `totalRevenue` and `approvedCount`.
 */
export function computeIncomeSummaryByYangonDate(
  subscriptions: Partial<MembershipSubscription>[]
): IncomeSummaryResult {
  const daily: IncomeSummaryResult['daily'] = {};
  const monthly: IncomeSummaryResult['monthly'] = {};
  const yearly: IncomeSummaryResult['yearly'] = {};

  for (const sub of subscriptions || []) {
    const businessDate = resolveBusinessPaymentDate(
      sub.paymentDate,
      parseAnyTimestampToMs(sub.createdAt) ?? sub.verifiedAt ?? new Date()
    );
    const monthKey = getYangonMonthKey(businessDate);
    const year = getYangonYear(businessDate);
    const counted = isRevenueCountedPayment(sub);
    const amount = counted ? Math.max(0, Number(sub.amount || 0)) : 0;

    if (!daily[businessDate]) {
      daily[businessDate] = { approvedCount: 0, totalRevenue: 0, totalSubmissions: 0 };
    }
    daily[businessDate].totalSubmissions += 1;
    if (counted) {
      daily[businessDate].approvedCount += 1;
      daily[businessDate].totalRevenue += amount;
    }

    if (!monthly[monthKey]) {
      monthly[monthKey] = { approvedCount: 0, totalRevenue: 0, totalSubmissions: 0 };
    }
    monthly[monthKey].totalSubmissions += 1;
    if (counted) {
      monthly[monthKey].approvedCount += 1;
      monthly[monthKey].totalRevenue += amount;
    }

    if (!yearly[year]) {
      yearly[year] = { approvedCount: 0, totalRevenue: 0, totalSubmissions: 0 };
    }
    yearly[year].totalSubmissions += 1;
    if (counted) {
      yearly[year].approvedCount += 1;
      yearly[year].totalRevenue += amount;
    }
  }

  return { daily, monthly, yearly };
}
