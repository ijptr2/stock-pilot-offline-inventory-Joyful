// One live Firestore listener on stock_items, shared by every page.
//
// Free-plan friendly: with the persistent local cache, a page reload that reconnects within
// ~30 minutes is only billed for the item documents that changed, not the whole collection.
// It also keeps every open screen up to date when someone else records stock in/out.

import { collection, onSnapshot, Unsubscribe } from 'firebase/firestore';
import { StockItem } from '../types';
import { getFirebase, COLLECTIONS, toStockItem, reportFirestoreError } from '../utils/firebaseUtils';
import { logger } from '../utils/logger';

type Listener = (items: StockItem[]) => void;

let items: StockItem[] | null = null;
let unsubscribe: Unsubscribe | null = null;
const listeners = new Set<Listener>();
let firstSnapshot: Promise<StockItem[]> | null = null;
let resolveFirst: ((items: StockItem[]) => void) | null = null;
let rejectFirst: ((error: unknown) => void) | null = null;

const start = () => {
  if (unsubscribe) return;
  firstSnapshot = new Promise<StockItem[]>((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  unsubscribe = onSnapshot(
    collection(getFirebase().db, COLLECTIONS.STOCK_ITEMS),
    snapshot => {
      items = snapshot.docs.map(d => toStockItem(d.id, d.data()));
      resolveFirst?.(items);
      resolveFirst = null;
      listeners.forEach(listener => listener(items as StockItem[]));
    },
    error => {
      logger.error('Stock items listener failed:', error);
      reportFirestoreError(error);
      rejectFirst?.(error);
      rejectFirst = null;
      // Allow a later subscribe() to retry
      unsubscribe = null;
      firstSnapshot = null;
    }
  );
};

export const itemsStore = {
  /** Receive the item list now (if loaded) and on every change. Returns an unsubscribe function. */
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    start();
    if (items) listener(items);
    return () => {
      listeners.delete(listener);
    };
  },

  /** Current items; waits for the first snapshot if the listener just started. */
  async getAll(): Promise<StockItem[]> {
    if (items) return items;
    start();
    return firstSnapshot as Promise<StockItem[]>;
  },

  /** Last known items without waiting (may be null before the first snapshot) */
  peek(): StockItem[] | null {
    return items;
  },

  /** Stop listening and forget the data (call before signing out) */
  stop(): void {
    unsubscribe?.();
    unsubscribe = null;
    items = null;
    firstSnapshot = null;
    resolveFirst = null;
    rejectFirst = null;
  }
};
