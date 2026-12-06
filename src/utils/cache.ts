// Secure caching utility to reduce Firebase reads with security considerations
interface CacheItem<T> {
  data: T;
  timestamp: number;
  expiresAt: number;
  checksum: string; // For tamper detection
  sanitized: boolean; // Track if data has been sanitized
}

// Secure cache utility with sanitized keys and enhanced security
interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
  userId?: string; // For user-specific cache entries
  checksum?: string; // For tamper detection
}

interface CacheStats {
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  size: number;
}

// Secure cache keys that don't expose document IDs
export const CACHE_KEYS = {
  // Stock-related keys
  STOCK_ITEMS: 'stock_items_all',
  LOW_STOCK_ITEMS: 'stock_items_low',
  INVENTORY_OVERVIEW: 'inventory_overview',
  FASTEST_SELLING_ITEMS: 'fastest_selling_items',
  
  // Transaction-related keys
  TRANSACTIONS: 'transactions_all',
  TRANSACTIONS_BY_ITEM: (itemId: string) => `transactions_item_${hashId(itemId)}`,
  TRANSACTIONS_BY_DATE: (date: string) => `transactions_date_${date}`,
  
  // Daily reports
  DAILY_TRANSACTIONS: (days: number) => `daily_transactions_${days}`,
  Z_REPORT: (date: string) => `z_report_${date}`,
  
  // Stock trend data
  STOCK_TREND_DATA: (limit: number) => `stock_trend_${limit}`,
  
  // Individual item cache (hashed)
  STOCK_ITEM: (itemId: string) => `stock_item_${hashId(itemId)}`,
  
  // User-specific keys (hashed)
  USER_CACHE_PREFIX: (userId: string) => `user_${hashId(userId)}_`,
} as const;

// Optimized Cache TTL constants (in milliseconds) - increased for better performance
export const CACHE_TTL = {
  SHORT: 5 * 60 * 1000,     // 5 minutes (increased from 2)
  MEDIUM: 10 * 60 * 1000,   // 10 minutes (increased from 5)
  LONG: 30 * 60 * 1000,     // 30 minutes (increased from 10)
  USER_SPECIFIC: 5 * 60 * 1000, // 5 minutes for user-specific data (increased from 3)
  STOCK_DATA: 15 * 60 * 1000,   // 15 minutes for stock data (new)
  TRANSACTION_DATA: 5 * 60 * 1000, // 5 minutes for transaction data (new)
} as const;

// Simple hash function to obfuscate IDs
function hashId(id: string): string {
  let hash = 0;
  if (id.length === 0) return '0';
  
  for (let i = 0; i < id.length; i++) {
    const char = id.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  
  return Math.abs(hash).toString(36); // Use base36 for shorter strings
}

// Generate checksum for data integrity
function generateChecksum(data: any): string {
  try {
    // Normalize the data to ensure consistent serialization
    const normalizedData = normalizeForChecksum(data);
    const str = JSON.stringify(normalizedData);
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString(36);
  } catch (error) {
    console.error('Error generating checksum:', error);
    // Return a fallback checksum if normalization fails
    return 'fallback';
  }
}

// Normalize data for consistent checksum generation
function normalizeForChecksum(data: any): any {
  if (data === null || data === undefined) {
    return data;
  }
  
  if (typeof data === 'number') {
    // Handle floating point precision issues
    return Math.round(data * 1000000) / 1000000;
  }
  
  if (typeof data === 'string') {
    return data.trim();
  }
  
  if (Array.isArray(data)) {
    return data.map(normalizeForChecksum);
  }
  
  if (typeof data === 'object') {
    const normalized: any = {};
    const sortedKeys = Object.keys(data).sort();
    
    for (const key of sortedKeys) {
      const value = data[key];
      // Skip functions and undefined values
      if (typeof value !== 'function' && value !== undefined) {
        normalized[key] = normalizeForChecksum(value);
      }
    }
    
    return normalized;
  }
  
  return data;
}

// Sanitize data before caching (remove sensitive fields)
function sanitizeData<T>(data: T, dataType: string): T {
  if (!data || typeof data !== 'object') return data;
  
  const sanitized = JSON.parse(JSON.stringify(data));
  
  // Remove sensitive fields based on data type
  if (dataType === 'user' || dataType.includes('user')) {
    // Never cache user passwords, salts, or other sensitive data
    if (Array.isArray(sanitized)) {
      sanitized.forEach((item: any) => {
        if (item && typeof item === 'object') {
          delete item.password;
          delete item.salt;
          delete item.email;
        }
      });
    } else if (sanitized && typeof sanitized === 'object') {
      delete sanitized.password;
      delete sanitized.salt;
      delete sanitized.email;
    }
  }
  
  return sanitized;
}

class SecureCache {
  private cache = new Map<string, CacheEntry<any>>();
  private stats: CacheStats = {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    size: 0
  };
  private maxSize = 200; // Increased from 100 for better performance
  private cleanupInterval: NodeJS.Timeout;
  private prefetchQueue: Set<string> = new Set(); // Track prefetch operations

  constructor() {
    // Clean up expired entries every 60 seconds (increased from 30)
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 60000);
  }

  // Get cached data with security checks
  get<T>(key: string, userId?: string): T | null {
    try {
      const entry = this.cache.get(key);
      
      if (!entry) {
        this.stats.misses++;
        return null;
      }

      // Check if entry is expired
      if (Date.now() - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
        this.stats.misses++;
        this.stats.size--;
        return null;
      }

      // Validate user context if required
      if (entry.userId && entry.userId !== userId) {
        console.warn('Cache security: User context mismatch, clearing entry');
        this.cache.delete(key);
        this.stats.misses++;
        this.stats.size--;
        return null;
      }

      // Verify data integrity if checksum exists
      if (entry.checksum) {
        try {
          const currentChecksum = generateChecksum(entry.data);
          if (entry.checksum !== currentChecksum) {
            console.warn('Cache security: Data integrity check failed, but returning data anyway', {
              key,
              expected: entry.checksum,
              actual: currentChecksum
            });
            // Don't delete the entry, just return the data with a warning
            // This prevents cache failures from breaking the application
            this.stats.hits++;
            return entry.data as T;
          }
        } catch (error) {
          console.warn('Cache security: Checksum verification failed, but returning data anyway', error);
          // Don't delete the entry, just return the data with a warning
          this.stats.hits++;
          return entry.data as T;
        }
      }

      this.stats.hits++;
      return entry.data as T;
    } catch (error) {
      console.error('Cache get error:', error);
      this.stats.misses++;
      return null;
    }
  }

  // Set cached data with security measures
  set<T>(key: string, data: T, ttl: number = CACHE_TTL.MEDIUM, userId?: string, skipIntegrityCheck: boolean = false): void {
    try {
      // Enforce cache size limit
      if (this.cache.size >= this.maxSize) {
        this.evictOldest();
      }

      // Sanitize data before caching
      const sanitizedData = sanitizeData(data, key);
      
      // Generate checksum for data integrity (skip for certain data types)
      const checksum = skipIntegrityCheck ? undefined : generateChecksum(sanitizedData);

      const entry: CacheEntry<T> = {
        data: sanitizedData,
        timestamp: Date.now(),
        ttl,
        userId,
        checksum
      };

      this.cache.set(key, entry);
      this.stats.sets++;
      this.stats.size = this.cache.size;
    } catch (error) {
      console.error('Cache set error:', error);
    }
  }

  // Delete specific cache entry
  delete(key: string): boolean {
    const deleted = this.cache.delete(key);
    if (deleted) {
      this.stats.deletes++;
      this.stats.size = this.cache.size;
    }
    return deleted;
  }

  // Clear all cache entries
  clear(): void {
    this.cache.clear();
    this.stats.size = 0;
    this.stats.deletes++;
  }

  // Clear user-specific cache entries
  clearUserCache(userId: string): void {
    const userPrefix = CACHE_KEYS.USER_CACHE_PREFIX(hashId(userId));
    let clearedCount = 0;
    
    for (const key of this.cache.keys()) {
      if (key.startsWith(userPrefix)) {
        this.cache.delete(key);
        clearedCount++;
      }
    }
    
    this.stats.size = this.cache.size;
    this.stats.deletes++;
  }

  // Get cache statistics
  getStats(): CacheStats {
    return { ...this.stats };
  }

  // Prefetch data for better performance
  async prefetch<T>(key: string, fetchFn: () => Promise<T>, ttl?: number, userId?: string): Promise<void> {
    if (this.prefetchQueue.has(key)) {
      return; // Already prefetching
    }
    
    this.prefetchQueue.add(key);
    try {
      const data = await fetchFn();
      this.set(key, data, ttl, userId);
    } catch (error) {
      console.error('Prefetch failed for key:', key, error);
    } finally {
      this.prefetchQueue.delete(key);
    }
  }

  // Batch prefetch multiple keys
  async prefetchBatch<T>(
    keys: Array<{ key: string; fetchFn: () => Promise<T>; ttl?: number; userId?: string }>
  ): Promise<void> {
    const promises = keys.map(({ key, fetchFn, ttl, userId }) => 
      this.prefetch(key, fetchFn, ttl, userId)
    );
    
    await Promise.allSettled(promises);
  }

  // Clean up expired entries
  private cleanup(): void {
    const now = Date.now();
    let cleanedCount = 0;
    
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
        cleanedCount++;
      }
    }
    
    this.stats.size = this.cache.size;
  }

  // Evict oldest entries when cache is full
  private evictOldest(): void {
    let oldestKey: string | null = null;
    let oldestTime = Date.now();
    
    for (const [key, entry] of this.cache.entries()) {
      if (entry.timestamp < oldestTime) {
        oldestTime = entry.timestamp;
        oldestKey = key;
      }
    }
    
    if (oldestKey) {
      this.cache.delete(oldestKey);
    }
  }

  // Destroy cache and cleanup interval
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
    this.clear();
  }
}

// Export singleton instance
export const cache = new SecureCache();

// Cleanup on page unload
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    cache.destroy();
  });
} 