// Per-item running statistics stored on each stock_items document.
//
// Why: on the Firebase free plan (50k reads/day) we can't read the whole transaction
// history to compute consumption, usage rates, charts or fastest-selling items. Instead
// every stock movement updates these fields on the item in the same Firestore transaction,
// so all of those numbers come from the item documents alone.
//
//   totalIn / totalOut   all-time quantities stocked in / out
//   totalAdjust          all-time net quantity change from manual adjustments
//   daily                per local day (YYYY-MM-DD), last DAILY_RETENTION_DAYS days only
//   statsVersion         set once stats are complete (new items, or after a rebuild)

import { StockItem, StockTransaction, TransactionType } from '../types';
import { toLocalDateKey } from './date';
import { USAGE_WINDOW_DAYS } from '../constants';

export const STATS_VERSION = 1;
export const DAILY_RETENTION_DAYS = 40;

export interface DayStats {
  in: number;
  out: number;
  inCount: number;
  outCount: number;
}

export interface ItemStats {
  totalIn: number;
  totalOut: number;
  totalAdjust: number;
  daily: Record<string, DayStats>;
}

// The parts of a transaction that affect stats
export interface Movement {
  type: TransactionType;
  quantity: number;
  previousQuantity?: number;
  newQuantity?: number;
  date: Date | string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const emptyStats = (): ItemStats => ({ totalIn: 0, totalOut: 0, totalAdjust: 0, daily: {} });

export const readStats = (item: Partial<StockItem>): ItemStats => ({
  totalIn: item.totalIn ?? 0,
  totalOut: item.totalOut ?? 0,
  totalAdjust: item.totalAdjust ?? 0,
  daily: { ...(item.daily ?? {}) }
});

export const hasStats = (item: Partial<StockItem>): boolean => item.statsVersion === STATS_VERSION;

const retentionCutoffKey = (now: Date): string => toLocalDateKey(new Date(now.getTime() - DAILY_RETENTION_DAYS * DAY_MS));

const pruneDaily = (daily: Record<string, DayStats>, now: Date): Record<string, DayStats> => {
  const cutoff = retentionCutoffKey(now);
  const kept: Record<string, DayStats> = {};
  for (const [key, day] of Object.entries(daily)) {
    if (key >= cutoff && (day.in || day.out || day.inCount || day.outCount)) kept[key] = day;
  }
  return kept;
};

/** Add (sign = 1) or remove (sign = -1) one movement's effect. Pure: returns new stats. */
export const applyMovement = (stats: ItemStats, m: Movement, sign: 1 | -1, now: Date = new Date()): ItemStats => {
  const next: ItemStats = { ...stats, daily: { ...stats.daily } };
  const qty = m.quantity || 0;

  if (m.type === TransactionType.ADJUSTMENT) {
    next.totalAdjust += sign * ((m.newQuantity ?? 0) - (m.previousQuantity ?? 0));
    return next;
  }

  const isIn = m.type === TransactionType.STOCK_IN;
  if (isIn) next.totalIn += sign * qty;
  else next.totalOut += sign * qty;

  const key = toLocalDateKey(m.date);
  if (key >= retentionCutoffKey(now)) {
    const day = { ...(next.daily[key] ?? { in: 0, out: 0, inCount: 0, outCount: 0 }) };
    if (isIn) {
      day.in = Math.max(0, day.in + sign * qty);
      day.inCount = Math.max(0, day.inCount + sign);
    } else {
      day.out = Math.max(0, day.out + sign * qty);
      day.outCount = Math.max(0, day.outCount + sign);
    }
    next.daily[key] = day;
  }
  next.daily = pruneDaily(next.daily, now);
  return next;
};

/** Firestore fields to write for the given stats */
export const statsFields = (stats: ItemStats) => ({
  totalIn: stats.totalIn,
  totalOut: stats.totalOut,
  totalAdjust: stats.totalAdjust,
  daily: stats.daily,
  statsVersion: STATS_VERSION
});

/** Build stats from a full transaction history (used by the one-time rebuild) */
export const buildStats = (transactions: StockTransaction[], now: Date = new Date()): ItemStats =>
  transactions.reduce(
    (stats, t) => applyMovement(stats, { ...t, date: t.createdAt }, 1, now),
    emptyStats()
  );

// ---------- derived numbers (no database reads) ----------

export interface Consumption {
  initialQuantity: number;
  originalTotalQuantity: number; // initial + all stock-ins
  totalConsumed: number;
  remaining: number;
  consumptionPercentage: number;
  avgDailyUse: number;
  daysLeft: number | null;
  statsAvailable: boolean;
}

/** Sum of a day-stats field over [start, end] (inclusive, local days) */
export const sumDaily = (item: Partial<StockItem>, field: keyof DayStats, start: Date, end: Date): number => {
  const from = toLocalDateKey(start);
  const to = toLocalDateKey(end);
  let total = 0;
  for (const [key, day] of Object.entries(item.daily ?? {})) {
    if (key >= from && key <= to) total += day[field] || 0;
  }
  return total;
};

/** Average daily stock-out over the last USAGE_WINDOW_DAYS (or since creation, if newer) */
export const usageRate = (item: StockItem, now: Date = new Date()): { avgDailyUse: number; daysLeft: number | null } => {
  const windowStart = new Date(now.getTime() - (USAGE_WINDOW_DAYS - 1) * DAY_MS);
  const created = new Date(item.createdAt).getTime();
  const effectiveStart = Number.isFinite(created) && created > windowStart.getTime() ? new Date(created) : windowStart;
  const windowDays = Math.max(1, Math.round((now.getTime() - effectiveStart.getTime()) / DAY_MS) + 1);

  const used = sumDaily(item, 'out', effectiveStart, now);
  const avgDailyUse = used / windowDays;
  return { avgDailyUse, daysLeft: avgDailyUse > 0 ? item.quantity / avgDailyUse : null };
};

export const consumptionOf = (item: StockItem, now: Date = new Date()): Consumption => {
  const stats = readStats(item);
  const derivedInitial = Math.max(0, item.quantity - stats.totalIn + stats.totalOut - stats.totalAdjust);
  const initialQuantity = typeof item.initialQuantity === 'number' ? item.initialQuantity : derivedInitial;
  const originalTotalQuantity = initialQuantity + stats.totalIn;
  const { avgDailyUse, daysLeft } = usageRate(item, now);
  return {
    initialQuantity,
    originalTotalQuantity,
    totalConsumed: stats.totalOut,
    remaining: item.quantity,
    consumptionPercentage: originalTotalQuantity > 0 ? (stats.totalOut / originalTotalQuantity) * 100 : 0,
    avgDailyUse,
    daysLeft,
    statsAvailable: hasStats(item)
  };
};

/** Earliest date the daily buckets can answer for */
export const dailyCoverageStart = (now: Date = new Date()): Date =>
  new Date(now.getTime() - (DAILY_RETENTION_DAYS - 1) * DAY_MS);
