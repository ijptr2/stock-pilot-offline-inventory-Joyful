import { getFirebaseServices } from '../firebase';
import { Timestamp } from 'firebase/firestore';
import { cache, CACHE_KEYS } from './cache';
import { StockItem, StockItemStatus } from '../types';
import { LOW_STOCK_THRESHOLD } from '../constants';

// Collection names
export const COLLECTIONS = {
  USERS: 'users',
  USERNAME_MAPPING: 'username_mapping',
  STOCK_ITEMS: 'stock_items',
  STOCK_TRANSACTIONS: 'stock_transactions',
  CONTAINERS: 'containers'
} as const;

// Helper function to get Firebase services
export const getFirebase = () => {
  const { auth, db } = getFirebaseServices();
  return { auth, db };
};

// Password hashing utilities
export async function hashPassword(password: string, salt: string): Promise<string> {
  try {
    // Check if Web Crypto API is available
    if (window.crypto && window.crypto.subtle) {
      const encoder = new TextEncoder();
      const data = encoder.encode(password + salt);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    } else {
      // Fallback for environments without Web Crypto API
      return simpleHash(password + salt);
    }
  } catch (error) {
    // Fallback for environments without Web Crypto API
    return simpleHash(password + salt);
  }
}

// Simple hash fallback function
function simpleHash(str: string): string {
  let hash = 0;
  if (str.length === 0) return hash.toString(16);
  
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  
  return Math.abs(hash).toString(16).padStart(8, '0');
}

export function generateSalt(length = 16): string {
  try {
    // Check if Web Crypto API is available
    if (window.crypto && window.crypto.getRandomValues) {
      const array = new Uint8Array(length);
      window.crypto.getRandomValues(array);
      return Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
    } else {
      // Fallback for environments without Web Crypto API
      return Array.from({ length }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('');
    }
  } catch (error) {
    // Fallback for environments without Web Crypto API
    return Array.from({ length }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('');
  }
}

// Convert Firestore timestamp to ISO string
export const timestampToISO = (timestamp: any): string => {
  if (timestamp instanceof Timestamp) {
    return timestamp.toDate().toISOString();
  }
  return timestamp || new Date().toISOString();
};

// Determine stock status from a quantity
export const getEffectiveMinStock = (minStock?: number | null): number =>
  typeof minStock === 'number' && minStock >= 0 ? minStock : LOW_STOCK_THRESHOLD;

export const getStockStatus = (quantity: number, minStock?: number | null): StockItemStatus => {
  if (quantity <= 0) return StockItemStatus.OUT_OF_STOCK;
  if (quantity <= getEffectiveMinStock(minStock)) return StockItemStatus.LOW_STOCK;
  return StockItemStatus.IN_STOCK;
};

// Map a raw Firestore stock_items document to a StockItem
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const toStockItem = (id: string, data: any): StockItem => ({
  id,
  name: data.name,
  quantity: data.quantity ?? 0,
  unit: data.unit,
  packingPerUnit: data.packingPerUnit,
  status: getStockStatus(data.quantity ?? 0, data.minStock),
  lastUpdated: timestampToISO(data.lastUpdated),
  createdAt: timestampToISO(data.createdAt),
  salesCount: data.salesCount || 0,
  unitHierarchy: data.unitHierarchy || undefined,
  initialQuantity: typeof data.initialQuantity === 'number' ? data.initialQuantity : undefined,
  minStock: typeof data.minStock === 'number' ? data.minStock : undefined,
  archived: data.archived === true,
  totalIn: typeof data.totalIn === 'number' ? data.totalIn : undefined,
  totalOut: typeof data.totalOut === 'number' ? data.totalOut : undefined,
  totalAdjust: typeof data.totalAdjust === 'number' ? data.totalAdjust : undefined,
  daily: data.daily && typeof data.daily === 'object' ? data.daily : undefined,
  statsVersion: typeof data.statsVersion === 'number' ? data.statsVersion : undefined
});

// ---------- Free-plan quota errors ----------
// Firestore answers 429 / "resource-exhausted" once the daily free quota is used up.
// Services call reportFirestoreError so the app can show one clear banner instead of failing silently.
type QuotaListener = () => void;
const quotaListeners = new Set<QuotaListener>();
let quotaExceeded = false;

export const isQuotaError = (error: unknown): boolean =>
  !!error && typeof error === 'object' && (error as { code?: string }).code === 'resource-exhausted';

export const reportFirestoreError = (error: unknown): void => {
  if (isQuotaError(error) && !quotaExceeded) {
    quotaExceeded = true;
    quotaListeners.forEach(listener => listener());
  }
};

export const onQuotaExceeded = (listener: QuotaListener): (() => void) => {
  quotaListeners.add(listener);
  if (quotaExceeded) listener();
  return () => quotaListeners.delete(listener);
};

/** The free quota resets at midnight US Pacific time. Returns that moment as a Date. */
export const nextQuotaReset = (now: Date = new Date()): Date => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(now).reduce<Record<string, number>>((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = Number(p.value);
    return acc;
  }, {});
  const hour = parts.hour === 24 ? 0 : parts.hour;
  const msSincePacificMidnight = ((hour * 60 + parts.minute) * 60 + parts.second) * 1000;
  return new Date(now.getTime() - msSincePacificMidnight + 24 * 60 * 60 * 1000);
};

// Normalized form of an item name for duplicate detection ("  Gloves " == "gloves")
export const normalizeItemName = (name: string): string =>
  name.trim().replace(/\s+/g, ' ').toLowerCase();

// Cache invalidation: stock items come from a live listener (always fresh), so only the
// transaction-derived caches (per-item history, Z-reports) need clearing after a write.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const invalidateTransactionCache = (_itemId?: string) => {
  cache.deleteByPrefix('transactions_item_');
  cache.deleteByPrefix('z_report_');
};

