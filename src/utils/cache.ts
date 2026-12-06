// Small in-memory TTL cache used to avoid repeating Firestore reads within a session.
// Entries live only in this tab's memory and are cleared on logout.

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

export const CACHE_KEYS = {
  TRANSACTIONS_BY_ITEM: (itemId: string) => `transactions_item_${itemId}`,
  Z_REPORT: (date: string) => `z_report_${date}`,
} as const;

export const CACHE_TTL = {
  SHORT: 5 * 60 * 1000,
  MEDIUM: 10 * 60 * 1000,
  LONG: 30 * 60 * 1000,
} as const;

class MemoryCache {
  private store = new Map<string, CacheEntry<unknown>>();

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.data as T;
  }

  set<T>(key: string, data: T, ttl: number = CACHE_TTL.MEDIUM): void {
    this.store.set(key, { data, expiresAt: Date.now() + ttl });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  deleteByPrefix(prefix: string): number {
    let count = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        count++;
      }
    }
    return count;
  }

  clear(): void {
    this.store.clear();
  }
}

export const cache = new MemoryCache();
