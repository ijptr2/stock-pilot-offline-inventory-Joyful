// Transaction reads are kept small for the Firebase free plan (50k reads/day):
// every query is bounded (one item's latest N, one day, a date range, the latest 10).
// Only an explicit export or the one-time stats rebuild reads the whole collection.

import {
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit as limitTo,
  doc,
  serverTimestamp,
  runTransaction,
  Timestamp
} from 'firebase/firestore';
import { StockItem, StockTransaction, TransactionType } from '../types';
import { getFirebase, COLLECTIONS, timestampToISO, toStockItem, invalidateTransactionCache, reportFirestoreError } from '../utils/firebaseUtils';
import { cache, CACHE_KEYS, CACHE_TTL } from '../utils/cache';
import { applyMovement, readStats, statsFields } from '../utils/stockStats';
import { itemsStore } from './itemsStore';
import { logger } from '../utils/logger';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toTransaction = (id: string, data: any): StockTransaction => ({
  id,
  stockItemId: data.stockItemId,
  type: data.type,
  quantity: data.quantity,
  previousQuantity: data.previousQuantity,
  newQuantity: data.newQuantity,
  reason: data.reason,
  createdBy: data.createdBy,
  createdAt: timestampToISO(data.createdAt),
  ...(data.containerId ? { containerId: data.containerId, containerRef: data.containerRef } : {})
});

const newestFirst = (a: StockTransaction, b: StockTransaction) =>
  new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();

const transactionsCol = () => collection(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS);

export interface ZReport {
  date: string;
  totalStockIn: number;
  totalStockOut: number;
  stockInTransactions: number;
  stockOutTransactions: number;
  transactions: Array<StockTransaction & { itemName: string }>;
}

export const transactionService = {
  /** Latest `max` transactions of one item, newest first. */
  async getItemTransactions(stockItemId: string, max: number = 100): Promise<StockTransaction[]> {
    const cacheKey = CACHE_KEYS.TRANSACTIONS_BY_ITEM(stockItemId);
    const cached = cache.get<StockTransaction[]>(cacheKey);
    if (cached) return cached;

    try {
      let transactions: StockTransaction[];
      try {
        // Uses the composite index (stockItemId ASC, createdAt DESC) from firestore.indexes.json
        const snapshot = await getDocs(query(transactionsCol(), where('stockItemId', '==', stockItemId), orderBy('createdAt', 'desc'), limitTo(max)));
        transactions = snapshot.docs.map(d => toTransaction(d.id, d.data()));
      } catch (indexError) {
        if ((indexError as { code?: string }).code !== 'failed-precondition') throw indexError;
        // Index not deployed yet: equality-only query (reads all of this item's transactions)
        logger.warn('Composite index missing; deploy firestore indexes to cut reads.', indexError);
        const snapshot = await getDocs(query(transactionsCol(), where('stockItemId', '==', stockItemId)));
        transactions = snapshot.docs.map(d => toTransaction(d.id, d.data())).sort(newestFirst).slice(0, max);
      }
      cache.set(cacheKey, transactions, CACHE_TTL.SHORT);
      return transactions;
    } catch (error) {
      logger.error('Error getting item transactions:', error);
      reportFirestoreError(error);
      return [];
    }
  },

  /** The most recent `count` transactions across all items. */
  async getRecentTransactions(count: number = 10): Promise<StockTransaction[]> {
    try {
      const snapshot = await getDocs(query(transactionsCol(), orderBy('createdAt', 'desc'), limitTo(count)));
      return snapshot.docs.map(d => toTransaction(d.id, d.data()));
    } catch (error) {
      logger.error('Error getting recent transactions:', error);
      reportFirestoreError(error);
      return [];
    }
  },

  /** Transactions with createdAt in [start, end], newest first. Reads only that period. */
  async getTransactionsInRange(start: Date, end: Date): Promise<StockTransaction[]> {
    const snapshot = await getDocs(query(
      transactionsCol(),
      where('createdAt', '>=', Timestamp.fromDate(start)),
      where('createdAt', '<=', Timestamp.fromDate(end)),
      orderBy('createdAt', 'desc')
    ));
    return snapshot.docs.map(d => toTransaction(d.id, d.data()));
  },

  /** Every transaction. Expensive on the free plan: only for exports and the one-time stats rebuild. */
  async getAllTransactions(): Promise<StockTransaction[]> {
    try {
      const snapshot = await getDocs(query(transactionsCol(), orderBy('createdAt', 'desc')));
      return snapshot.docs.map(d => toTransaction(d.id, d.data()));
    } catch (error) {
      reportFirestoreError(error);
      throw error;
    }
  },

  /** Z-report for one local day (reads only that day's transactions). */
  async getDailyZReport(date: string): Promise<ZReport> {
    const cacheKey = CACHE_KEYS.Z_REPORT(date);
    const cached = cache.get<ZReport>(cacheKey);
    if (cached) return cached;

    const empty: ZReport = { date, totalStockIn: 0, totalStockOut: 0, stockInTransactions: 0, stockOutTransactions: 0, transactions: [] };
    try {
      const [y, m, d] = date.split('-').map(Number);
      const start = new Date(y, m - 1, d, 0, 0, 0, 0);
      const end = new Date(y, m - 1, d, 23, 59, 59, 999);
      const [transactions, items] = await Promise.all([this.getTransactionsInRange(start, end), itemsStore.getAll()]);
      const names: Record<string, string> = Object.fromEntries(items.map(i => [i.id, i.name]));

      const report: ZReport = {
        ...empty,
        transactions: transactions.map(t => ({ ...t, itemName: names[t.stockItemId] || 'Unknown Item' }))
      };
      transactions.forEach(t => {
        if (t.type === TransactionType.STOCK_IN) {
          report.totalStockIn += t.quantity;
          report.stockInTransactions++;
        } else if (t.type === TransactionType.STOCK_OUT) {
          report.totalStockOut += t.quantity;
          report.stockOutTransactions++;
        }
      });

      cache.set(cacheKey, report, CACHE_TTL.SHORT);
      return report;
    } catch (error) {
      logger.error('Error getting daily Z-report:', error);
      reportFirestoreError(error);
      return empty;
    }
  },

  /**
   * Edit a transaction. A quantity change also corrects the item's current quantity, sales count
   * and stats; a date change moves it between days in the stats. All in one Firestore transaction.
   * `createdAt` only changes when provided. Returns the updated item when it was touched.
   */
  async updateTransaction(transactionId: string, updates: { quantity?: number; reason?: string; createdAt?: Date }, userId: string): Promise<StockItem | null> {
    try {
      const db = getFirebase().db;
      const transactionRef = doc(db, COLLECTIONS.STOCK_TRANSACTIONS, transactionId);
      const now = new Date();

      const result = await runTransaction(db, async (tx) => {
        const transactionDoc = await tx.get(transactionRef);
        if (!transactionDoc.exists()) throw new Error('Transaction not found');

        const current = toTransaction(transactionDoc.id, transactionDoc.data());
        const oldQty = current.quantity ?? 0;
        const newQty = updates.quantity ?? oldQty;
        const quantityDelta = newQty - oldQty;

        let stockDelta = 0;
        let salesDelta = 0;
        let direction = 1;
        if (current.type === TransactionType.STOCK_IN) {
          stockDelta = quantityDelta;
        } else if (current.type === TransactionType.STOCK_OUT) {
          direction = -1;
          stockDelta = -quantityDelta;
          salesDelta = quantityDelta;
        } else if (current.type === TransactionType.ADJUSTMENT) {
          direction = (current.newQuantity ?? 0) >= (current.previousQuantity ?? 0) ? 1 : -1;
          stockDelta = direction * quantityDelta;
        }

        const newDate = updates.createdAt ?? new Date(current.createdAt);
        const newNewQuantity = typeof current.previousQuantity === 'number'
          ? current.previousQuantity + direction * newQty
          : current.newQuantity;
        const statsChange = quantityDelta !== 0 || (updates.createdAt !== undefined && newDate.getTime() !== new Date(current.createdAt).getTime());

        // Reads must come before writes in a Firestore transaction
        const itemRef = doc(db, COLLECTIONS.STOCK_ITEMS, current.stockItemId);
        const itemDoc = statsChange ? await tx.get(itemRef) : null;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const updateData: Record<string, any> = { lastModifiedBy: userId, lastModifiedAt: serverTimestamp() };
        if (updates.quantity !== undefined) {
          updateData.quantity = newQty;
          if (typeof current.previousQuantity === 'number') updateData.newQuantity = newNewQuantity;
        }
        if (updates.reason !== undefined) updateData.reason = updates.reason;
        if (updates.createdAt !== undefined) updateData.createdAt = new Date(updates.createdAt);

        let updatedItem: StockItem | null = null;
        if (itemDoc && itemDoc.exists()) {
          const itemData = itemDoc.data();
          const currentQuantity: number = itemData.quantity ?? 0;
          const newItemQuantity = currentQuantity + stockDelta;
          if (newItemQuantity < 0) {
            throw new Error(`Cannot change quantity: item would go below zero (currently ${currentQuantity} in stock)`);
          }
          const salesCount = Math.max(0, (itemData.salesCount || 0) + salesDelta);

          // Remove the old version of the movement from the stats, then add the new one
          let stats = applyMovement(readStats(itemData), { ...current, date: current.createdAt }, -1, now);
          stats = applyMovement(stats, { ...current, quantity: newQty, newQuantity: newNewQuantity, date: newDate }, 1, now);
          const fields = statsFields(stats);

          tx.update(itemRef, { quantity: newItemQuantity, salesCount, lastUpdated: serverTimestamp(), ...fields });
          updatedItem = toStockItem(itemDoc.id, { ...itemData, ...fields, quantity: newItemQuantity, salesCount, lastUpdated: now.toISOString() });
        }

        tx.update(transactionRef, updateData);
        return { updatedItem, stockItemId: current.stockItemId };
      });

      invalidateTransactionCache(result.stockItemId);
      return result.updatedItem;
    } catch (error) {
      logger.error('Error updating transaction:', error);
      reportFirestoreError(error);
      throw error;
    }
  }
};
