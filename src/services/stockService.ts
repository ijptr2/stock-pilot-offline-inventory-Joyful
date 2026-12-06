import {
  collection,
  doc,
  getDoc,
  addDoc,
  serverTimestamp,
  deleteField,
  runTransaction,
  writeBatch
} from 'firebase/firestore';
import { StockItem, StockTransaction, TransactionType, InventoryOverview, DailyTransaction } from '../types';
import { toLocalDateKey } from '../utils/date';
import {
  getFirebase, COLLECTIONS, timestampToISO, invalidateTransactionCache,
  getStockStatus, toStockItem, normalizeItemName, getEffectiveMinStock, reportFirestoreError
} from '../utils/firebaseUtils';
import { REORDER_WARNING_DAYS, REORDER_COVER_DAYS } from '../constants';
import {
  applyMovement, readStats, statsFields, emptyStats, buildStats, consumptionOf, usageRate,
  sumDaily, dailyCoverageStart, hasStats, Consumption
} from '../utils/stockStats';
import { itemsStore } from './itemsStore';
import { transactionService } from './transactionService';
import { logger } from '../utils/logger';

export type { Consumption } from '../utils/stockStats';

export interface ReorderSuggestion {
  item: StockItem;
  minStock: number;
  avgDailyUse: number;
  daysLeft: number | null;
  suggestedQuantity: number;
  reason: 'OUT_OF_STOCK' | 'BELOW_MINIMUM' | 'RUNNING_OUT';
}

// Thrown when another active item already has the same name
export class DuplicateItemNameError extends Error {
  constructor(name: string) {
    super(`An item named "${name.trim()}" already exists`);
    this.name = 'DuplicateItemNameError';
  }
}

// Thrown when a stock-out would take an item below zero
export class InsufficientStockError extends Error {
  constructor(public available: number, public requested: number) {
    super(`Insufficient stock: only ${available} available, ${requested} requested`);
    this.name = 'InsufficientStockError';
  }
}

const withQuotaReport = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    logger.error(`Error ${label}:`, error);
    reportFirestoreError(error);
    throw error;
  }
};

export const stockService = {
  // ---------- reading (served by the shared live listener: no repeated full reads) ----------

  /** All items, including archived (needed to show names in history and reports) */
  async getAllItems(): Promise<StockItem[]> {
    try {
      return await itemsStore.getAll();
    } catch (error) {
      logger.error('Error getting all items:', error);
      return [];
    }
  },

  /** Items that are not archived: what stock lists and reports should show */
  async getActiveItems(): Promise<StockItem[]> {
    const items = await this.getAllItems();
    return items.filter(item => !item.archived);
  },

  async getItemById(id: string): Promise<StockItem | null> {
    const known = itemsStore.peek()?.find(item => item.id === id);
    if (known) return known;
    try {
      const itemDoc = await getDoc(doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id));
      return itemDoc.exists() ? toStockItem(itemDoc.id, itemDoc.data()) : null;
    } catch (error) {
      logger.error('Error getting item by ID:', error);
      reportFirestoreError(error);
      return null;
    }
  },

  // ---------- derived numbers (no database reads) ----------

  consumptionOf(item: StockItem, now: Date = new Date()): Consumption {
    return consumptionOf(item, now);
  },

  getInventoryOverview(items: StockItem[]): InventoryOverview {
    const active = items.filter(item => !item.archived);
    return {
      totalItems: active.length,
      totalQuantity: active.reduce((sum, item) => sum + item.quantity, 0),
      inStockCount: active.filter(item => item.status === 'IN_STOCK').length,
      lowStockCount: active.filter(item => item.status === 'LOW_STOCK').length,
      outOfStockCount: active.filter(item => item.status === 'OUT_OF_STOCK').length
    };
  },

  /**
   * Items that need ordering: out of stock, at/below their minimum, or running out within
   * REORDER_WARNING_DAYS at the current usage rate. Suggested quantity brings stock up to
   * max(2 x minimum, REORDER_COVER_DAYS of usage). Most urgent first.
   */
  buildReorderList(items: StockItem[], now: Date = new Date()): ReorderSuggestion[] {
    const suggestions: ReorderSuggestion[] = [];
    for (const item of items) {
      if (item.archived) continue;
      const minStock = getEffectiveMinStock(item.minStock);
      const { avgDailyUse, daysLeft } = usageRate(item, now);

      let reason: ReorderSuggestion['reason'] | null = null;
      if (item.quantity <= 0) reason = 'OUT_OF_STOCK';
      else if (item.quantity <= minStock) reason = 'BELOW_MINIMUM';
      else if (daysLeft !== null && daysLeft <= REORDER_WARNING_DAYS) reason = 'RUNNING_OUT';
      if (!reason) continue;

      const target = Math.max(minStock * 2, Math.ceil(avgDailyUse * REORDER_COVER_DAYS), 1);
      const suggestedQuantity = Math.max(0, Math.ceil(target - item.quantity));
      suggestions.push({ item, minStock, avgDailyUse, daysLeft, suggestedQuantity, reason });
    }

    const rank = { OUT_OF_STOCK: 0, BELOW_MINIMUM: 1, RUNNING_OUT: 2 } as const;
    return suggestions.sort((a, b) =>
      rank[a.reason] - rank[b.reason] || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity)
    );
  },

  /**
   * Top items by quantity stocked out in [start, end]. Ranges inside the last ~40 days come
   * from the per-item daily stats (0 reads); older ranges query only that period's transactions.
   */
  async getFastestSellingItems(items: StockItem[], limit: number, start: Date, end: Date): Promise<StockItem[]> {
    const active = items.filter(item => !item.archived);
    let soldById: Record<string, number>;

    if (start >= dailyCoverageStart() && active.every(hasStats)) {
      soldById = Object.fromEntries(active.map(item => [item.id, sumDaily(item, 'out', start, end)]));
    } else {
      const transactions = await transactionService.getTransactionsInRange(start, end);
      soldById = {};
      transactions
        .filter(t => t.type === TransactionType.STOCK_OUT)
        .forEach(t => { soldById[t.stockItemId] = (soldById[t.stockItemId] || 0) + t.quantity; });
    }

    return active
      .map(item => ({ ...item, salesCount: soldById[item.id] || 0 }))
      .filter(item => item.salesCount > 0)
      .sort((a, b) => b.salesCount - a.salesCount)
      .slice(0, limit);
  },

  /** Per-day totals across all items for the last `days` days (from daily stats, 0 reads) */
  getDailyTotals(items: StockItem[], days: number, now: Date = new Date()) {
    const result: DailyTransaction[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const totals: DailyTransaction = { date: toLocalDateKey(date), stockInCount: 0, stockOutCount: 0, totalStockIn: 0, totalStockOut: 0 };
      for (const item of items) {
        totals.totalStockIn += sumDaily(item, 'in', date, date);
        totals.totalStockOut += sumDaily(item, 'out', date, date);
        totals.stockInCount += sumDaily(item, 'inCount', date, date);
        totals.stockOutCount += sumDaily(item, 'outCount', date, date);
      }
      result.push(totals);
    }
    return result;
  },

  // ---------- writing ----------

  /** Throw DuplicateItemNameError if another active item already uses this name (0 reads: uses the live list) */
  async assertUniqueName(name: string, excludeId?: string): Promise<void> {
    const wanted = normalizeItemName(name);
    const items = await this.getAllItems();
    const clash = items.some(item => item.id !== excludeId && !item.archived && normalizeItemName(item.name || '') === wanted);
    if (clash) throw new DuplicateItemNameError(name);
  },

  async createItem(itemData: Omit<StockItem, 'id' | 'status' | 'lastUpdated' | 'createdAt' | 'salesCount' | 'archived'>): Promise<StockItem> {
    return withQuotaReport('creating item', async () => {
      await this.assertUniqueName(itemData.name);

      const stats = statsFields(emptyStats());
      const docRef = await addDoc(collection(getFirebase().db, COLLECTIONS.STOCK_ITEMS), {
        name: itemData.name,
        quantity: itemData.quantity,
        unit: itemData.unit,
        packingPerUnit: itemData.packingPerUnit,
        lastUpdated: serverTimestamp(),
        createdAt: serverTimestamp(),
        salesCount: 0,
        archived: false,
        ...stats,
        ...(itemData.unitHierarchy ? { unitHierarchy: itemData.unitHierarchy } : {}),
        ...(typeof itemData.minStock === 'number' ? { minStock: itemData.minStock } : {})
      });

      return {
        id: docRef.id,
        name: itemData.name,
        quantity: itemData.quantity,
        unit: itemData.unit,
        packingPerUnit: itemData.packingPerUnit,
        status: getStockStatus(itemData.quantity, itemData.minStock),
        lastUpdated: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        salesCount: 0,
        unitHierarchy: itemData.unitHierarchy || undefined,
        minStock: itemData.minStock,
        archived: false,
        ...stats
      };
    });
  },

  /**
   * Update an item. If `userId` is given and the quantity changes, one ADJUSTMENT transaction is
   * recorded atomically (reason: `adjustmentReason`). Pass `initialQuantity: null` / `minStock: null`
   * to clear those fields.
   */
  async updateItem(
    id: string,
    updates: Omit<Partial<StockItem>, 'initialQuantity' | 'minStock'> & { initialQuantity?: number | null; minStock?: number | null },
    userId?: string,
    adjustmentReason?: string
  ): Promise<StockItem> {
    return withQuotaReport('updating item', async () => {
      if (updates.name !== undefined) {
        await this.assertUniqueName(updates.name, id);
      }

      const db = getFirebase().db;
      const itemRef = doc(db, COLLECTIONS.STOCK_ITEMS, id);

      const result = await runTransaction(db, async (tx) => {
        const itemDoc = await tx.get(itemRef);
        if (!itemDoc.exists()) throw new Error('Item not found');

        const currentData = itemDoc.data();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const updateData: Record<string, any> = { lastUpdated: serverTimestamp() };

        if (updates.name !== undefined) updateData.name = updates.name;
        if (updates.quantity !== undefined) updateData.quantity = updates.quantity;
        if (updates.unit !== undefined) updateData.unit = updates.unit;
        if (updates.packingPerUnit !== undefined) updateData.packingPerUnit = updates.packingPerUnit;
        if (updates.unitHierarchy !== undefined) updateData.unitHierarchy = updates.unitHierarchy;
        if (updates.archived !== undefined) updateData.archived = updates.archived;
        if (updates.initialQuantity !== undefined) {
          updateData.initialQuantity = updates.initialQuantity === null ? deleteField() : updates.initialQuantity;
        }
        if (updates.minStock !== undefined) {
          updateData.minStock = updates.minStock === null ? deleteField() : updates.minStock;
        }

        const previousQuantity: number = currentData.quantity ?? 0;
        let adjustmentRecorded = false;
        if (userId && updates.quantity !== undefined && updates.quantity !== previousQuantity) {
          const now = new Date();
          const movement = { type: TransactionType.ADJUSTMENT, quantity: Math.abs(updates.quantity - previousQuantity), previousQuantity, newQuantity: updates.quantity, date: now };
          Object.assign(updateData, statsFields(applyMovement(readStats(currentData), movement, 1, now)));

          tx.set(doc(collection(db, COLLECTIONS.STOCK_TRANSACTIONS)), {
            stockItemId: id,
            type: TransactionType.ADJUSTMENT,
            quantity: movement.quantity,
            previousQuantity,
            newQuantity: updates.quantity,
            reason: adjustmentReason || `Item updated by ${userId}`,
            createdBy: userId,
            createdAt: serverTimestamp()
          });
          adjustmentRecorded = true;
        }

        tx.update(itemRef, updateData);

        const merged = {
          ...currentData,
          ...updateData,
          initialQuantity: updates.initialQuantity === undefined ? currentData.initialQuantity : (updates.initialQuantity ?? undefined),
          minStock: updates.minStock === undefined ? currentData.minStock : (updates.minStock ?? undefined),
          lastUpdated: new Date().toISOString()
        };
        return { item: toStockItem(id, merged), adjustmentRecorded };
      });

      if (result.adjustmentRecorded) invalidateTransactionCache(id);
      return result.item;
    });
  },

  /** Archive (hide) or restore an item. History is kept, so reports still show its name. */
  async setArchived(id: string, archived: boolean): Promise<StockItem> {
    if (!archived) {
      const item = await this.getItemById(id);
      if (item) await this.assertUniqueName(item.name, id);
    }
    return this.updateItem(id, { archived });
  },

  /**
   * Stock-in / stock-out in one Firestore transaction: read the item, update quantity and stats,
   * and write the transaction record, so concurrent users can't overwrite each other.
   */
  async applyStockMovement(
    id: string,
    type: TransactionType.STOCK_IN | TransactionType.STOCK_OUT,
    quantity: number,
    reason: string,
    userId: string,
    customDate?: Date
  ): Promise<StockItem> {
    if (!(quantity > 0)) throw new Error('Quantity must be greater than 0');

    return withQuotaReport(type === TransactionType.STOCK_IN ? 'performing stock in' : 'performing stock out', async () => {
      const db = getFirebase().db;
      const itemRef = doc(db, COLLECTIONS.STOCK_ITEMS, id);
      const now = new Date();
      const date = customDate ? new Date(customDate) : now;

      const updatedItem = await runTransaction(db, async (tx) => {
        const itemDoc = await tx.get(itemRef);
        if (!itemDoc.exists()) throw new Error('Item not found');

        const currentData = itemDoc.data();
        const previousQuantity: number = currentData.quantity ?? 0;
        let newQuantity: number;
        let salesCount: number = currentData.salesCount || 0;

        if (type === TransactionType.STOCK_IN) {
          newQuantity = previousQuantity + quantity;
        } else {
          if (quantity > previousQuantity) throw new InsufficientStockError(previousQuantity, quantity);
          newQuantity = previousQuantity - quantity;
          salesCount += quantity;
        }

        const stats = statsFields(applyMovement(readStats(currentData), { type, quantity, date }, 1, now));
        tx.update(itemRef, { quantity: newQuantity, salesCount, lastUpdated: serverTimestamp(), ...stats });

        tx.set(doc(collection(db, COLLECTIONS.STOCK_TRANSACTIONS)), {
          stockItemId: id,
          type,
          quantity,
          previousQuantity,
          newQuantity,
          reason,
          createdBy: userId,
          createdAt: customDate ? date : serverTimestamp()
        });

        return toStockItem(id, { ...currentData, ...stats, quantity: newQuantity, salesCount, lastUpdated: now.toISOString() });
      });

      invalidateTransactionCache(id);
      return updatedItem;
    });
  },

  async stockIn(id: string, quantity: number, reason: string, userId: string, customDate?: Date): Promise<StockItem> {
    return this.applyStockMovement(id, TransactionType.STOCK_IN, quantity, reason, userId, customDate);
  },

  /** Rejects quantities larger than the available stock */
  async stockOut(id: string, quantity: number, reason: string, userId: string, customDate?: Date): Promise<StockItem> {
    return this.applyStockMovement(id, TransactionType.STOCK_OUT, quantity, reason, userId, customDate);
  },

  /** Delete a transaction and reverse its effect on the item's quantity and stats, atomically. */
  async deleteTransactionAndReverse(transactionId: string): Promise<{ transaction: StockTransaction; updatedItem: StockItem | null }> {
    return withQuotaReport('deleting transaction', async () => {
      const db = getFirebase().db;
      const txnRef = doc(db, COLLECTIONS.STOCK_TRANSACTIONS, transactionId);
      const now = new Date();

      const result = await runTransaction(db, async (tx) => {
        const txnDoc = await tx.get(txnRef);
        if (!txnDoc.exists()) throw new Error('Transaction not found');
        const t = txnDoc.data();
        const transaction: StockTransaction = {
          id: txnDoc.id,
          stockItemId: t.stockItemId,
          type: t.type,
          quantity: t.quantity,
          previousQuantity: t.previousQuantity,
          newQuantity: t.newQuantity,
          reason: t.reason,
          createdBy: t.createdBy,
          createdAt: timestampToISO(t.createdAt)
        };

        const itemRef = doc(db, COLLECTIONS.STOCK_ITEMS, transaction.stockItemId);
        const itemDoc = await tx.get(itemRef);

        tx.delete(txnRef);

        if (!itemDoc.exists()) return { transaction, updatedItem: null };

        const currentData = itemDoc.data();
        const currentQuantity: number = currentData.quantity ?? 0;
        let newQuantity = currentQuantity;
        let salesCount: number = currentData.salesCount || 0;

        if (transaction.type === TransactionType.STOCK_IN) {
          newQuantity = currentQuantity - transaction.quantity;
        } else if (transaction.type === TransactionType.STOCK_OUT) {
          newQuantity = currentQuantity + transaction.quantity;
          salesCount = Math.max(0, salesCount - transaction.quantity);
        } else if (transaction.type === TransactionType.ADJUSTMENT) {
          newQuantity = currentQuantity - ((transaction.newQuantity ?? 0) - (transaction.previousQuantity ?? 0));
        }
        newQuantity = Math.max(0, newQuantity);

        const stats = statsFields(applyMovement(readStats(currentData), { ...transaction, date: transaction.createdAt }, -1, now));
        tx.update(itemRef, { quantity: newQuantity, salesCount, lastUpdated: serverTimestamp(), ...stats });

        return {
          transaction,
          updatedItem: toStockItem(itemDoc.id, { ...currentData, ...stats, quantity: newQuantity, salesCount, lastUpdated: now.toISOString() })
        };
      });

      invalidateTransactionCache(result.transaction.stockItemId);
      return result;
    });
  },

  /**
   * One-time (admin) rebuild of every item's statistics from the full transaction history.
   * Costs one read per transaction plus one write per item, so run it once after upgrading,
   * not routinely. Items created after the upgrade already have complete stats.
   */
  async rebuildAllStats(onProgress?: (message: string) => void): Promise<{ items: number; transactions: number }> {
    return withQuotaReport('rebuilding statistics', async () => {
      const db = getFirebase().db;
      onProgress?.('Reading transaction history…');
      const transactions = await transactionService.getAllTransactions();
      const items = await this.getAllItems();

      const byItem: Record<string, StockTransaction[]> = {};
      transactions.forEach(t => { (byItem[t.stockItemId] ||= []).push(t); });

      const now = new Date();
      for (let i = 0; i < items.length; i += 400) {
        onProgress?.(`Saving statistics ${i + 1}–${Math.min(i + 400, items.length)} of ${items.length}…`);
        const batch = writeBatch(db);
        for (const item of items.slice(i, i + 400)) {
          batch.update(doc(db, COLLECTIONS.STOCK_ITEMS, item.id), statsFields(buildStats(byItem[item.id] || [], now)));
        }
        await batch.commit();
      }
      return { items: items.length, transactions: transactions.length };
    });
  }
};
