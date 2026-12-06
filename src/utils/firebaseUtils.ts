import { getFirebaseServices } from '../firebase';
import { Timestamp, getDocs } from 'firebase/firestore';
import { cache, CACHE_KEYS } from './cache';

// Collection names
export const COLLECTIONS = {
  USERS: 'users',
  USERNAME_MAPPING: 'username_mapping',
  STOCK_ITEMS: 'stock_items',
  STOCK_TRANSACTIONS: 'stock_transactions'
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

// Convert ISO string to Firestore timestamp
export const isoToTimestamp = (isoString: string): Timestamp => {
  return Timestamp.fromDate(new Date(isoString));
};

// Cache invalidation helpers
export const invalidateStockCache = (itemId?: string) => {
  cache.delete(CACHE_KEYS.STOCK_ITEMS);
  cache.delete(CACHE_KEYS.LOW_STOCK_ITEMS);
  cache.delete(CACHE_KEYS.INVENTORY_OVERVIEW);
  if (itemId) cache.delete(CACHE_KEYS.STOCK_ITEM(itemId));
};

export const invalidateTransactionCache = (itemId?: string) => {
  cache.delete(CACHE_KEYS.TRANSACTIONS);
  if (itemId) cache.delete(CACHE_KEYS.TRANSACTIONS_BY_ITEM(itemId));
  cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(7));
  cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(30));
};

export const invalidateAllStockCache = (itemId?: string) => {
  invalidateStockCache(itemId);
  cache.delete(CACHE_KEYS.FASTEST_SELLING_ITEMS);
};

// Generic query execution helper
export const executeQuery = async (q: any) => {
  const querySnapshot = await getDocs(q);
  return querySnapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
}; 