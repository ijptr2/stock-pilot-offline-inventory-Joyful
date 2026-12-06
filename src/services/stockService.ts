import { 
  collection, 
  doc, 
  getDocs, 
  getDoc, 
  addDoc, 
  updateDoc, 
  query, 
  orderBy,
  serverTimestamp,
  deleteDoc
} from 'firebase/firestore';
import { StockItem, StockItemUnit, StockItemStatus, StockTransaction, TransactionType, StockTrendData } from '../types';
import { LOW_STOCK_THRESHOLD } from '../constants';
import { getFirebase, COLLECTIONS, timestampToISO, invalidateStockCache, invalidateAllStockCache } from '../utils/firebaseUtils';
import { cache, CACHE_KEYS, CACHE_TTL } from '../utils/cache';
import { transactionService } from './transactionService';

// Helper function to determine stock status
const getStockStatus = (quantity: number): StockItemStatus => {
  if (quantity === 0) return StockItemStatus.OUT_OF_STOCK;
  if (quantity <= LOW_STOCK_THRESHOLD) return StockItemStatus.LOW_STOCK;
  return StockItemStatus.IN_STOCK;
};

export const stockService = {
  // Initialize stock service
  async init(): Promise<void> {
    // Initializing Firebase stock service
  },

  // Get all stock items
  async getAllItems(): Promise<StockItem[]> {
    try {
      // Check cache first (no user context needed for public stock data)
      const cachedItems = cache.get<StockItem[]>(CACHE_KEYS.STOCK_ITEMS);
      if (cachedItems) {
        return cachedItems;
      }

      // If not in cache, fetch from Firebase
      const querySnapshot = await getDocs(collection(getFirebase().db, COLLECTIONS.STOCK_ITEMS));
      const items = querySnapshot.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          name: data.name,
          quantity: data.quantity,
          unit: data.unit,
          packingPerUnit: data.packingPerUnit,
          status: getStockStatus(data.quantity),
          lastUpdated: timestampToISO(data.lastUpdated),
          createdAt: timestampToISO(data.createdAt),
          salesCount: data.salesCount || 0,
          unitHierarchy: data.unitHierarchy || undefined
        };
      });

      // Cache the results for 3 minutes (shorter TTL for security)
      cache.set(CACHE_KEYS.STOCK_ITEMS, items, CACHE_TTL.MEDIUM, undefined, true);
      
      return items;
    } catch (error) {
      console.error('Error getting all items:', error);
      return [];
    }
  },

  // Create new stock item
  async createItem(itemData: Omit<StockItem, 'id' | 'status' | 'lastUpdated' | 'createdAt' | 'salesCount'>): Promise<StockItem> {
    try {
      const docRef = await addDoc(collection(getFirebase().db, COLLECTIONS.STOCK_ITEMS), {
        name: itemData.name,
        quantity: itemData.quantity,
        unit: itemData.unit,
        packingPerUnit: itemData.packingPerUnit,
        lastUpdated: serverTimestamp(),
        createdAt: serverTimestamp(),
        salesCount: 0,
        ...(itemData.unitHierarchy ? { unitHierarchy: itemData.unitHierarchy } : {})
      });

      const newItem = {
        id: docRef.id,
        name: itemData.name,
        quantity: itemData.quantity,
        unit: itemData.unit,
        packingPerUnit: itemData.packingPerUnit,
        status: getStockStatus(itemData.quantity),
        lastUpdated: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        salesCount: 0,
        unitHierarchy: itemData.unitHierarchy || undefined
      };

      // Invalidate cache since we added a new item
      invalidateStockCache();

      return newItem;
    } catch (error) {
      console.error('Error creating item:', error);
      throw error;
    }
  },

  // Update stock item
  async updateItem(id: string, updates: Partial<StockItem>, userId?: string): Promise<StockItem> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id);
      const itemDoc = await getDoc(itemRef);
      
      if (!itemDoc.exists()) {
        throw new Error('Item not found');
      }

      const currentData = itemDoc.data();
      const updateData: any = {
        lastUpdated: serverTimestamp()
      };

      // Update fields if provided
      if (updates.name !== undefined) updateData.name = updates.name;
      if (updates.quantity !== undefined) updateData.quantity = updates.quantity;
      if (updates.unit !== undefined) updateData.unit = updates.unit;
      if (updates.packingPerUnit !== undefined) updateData.packingPerUnit = updates.packingPerUnit;
      if (updates.unitHierarchy !== undefined) updateData.unitHierarchy = updates.unitHierarchy;

      await updateDoc(itemRef, updateData);

      // Record adjustment transaction if userId is provided and quantity changed
      if (userId && updates.quantity !== undefined && updates.quantity !== currentData.quantity) {
        const quantityChange = updates.quantity - currentData.quantity;
        if (quantityChange !== 0) {
          await this.recordTransaction({
            stockItemId: id,
            type: TransactionType.ADJUSTMENT,
            quantity: Math.abs(quantityChange),
            previousQuantity: currentData.quantity,
            newQuantity: updates.quantity,
            reason: `Item updated by ${userId}`,
            createdBy: userId
          });
        }
      }

      const updatedItem = {
        id,
        name: updateData.name || currentData.name,
        quantity: updateData.quantity || currentData.quantity,
        unit: updateData.unit || currentData.unit,
        packingPerUnit: updateData.packingPerUnit || currentData.packingPerUnit,
        status: getStockStatus(updateData.quantity || currentData.quantity),
        lastUpdated: new Date().toISOString(),
        createdAt: timestampToISO(currentData.createdAt),
        salesCount: currentData.salesCount || 0,
        unitHierarchy: updateData.unitHierarchy || currentData.unitHierarchy || undefined
      };

      // Invalidate cache since we updated an item
      invalidateStockCache(id);

      return updatedItem;
    } catch (error) {
      console.error('Error updating item:', error);
      throw error;
    }
  },

  // Stock in operation
  async stockIn(id: string, quantity: number, reason: string, userId: string, customDate?: Date): Promise<StockItem> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id);
      const itemDoc = await getDoc(itemRef);
      
      if (!itemDoc.exists()) {
        throw new Error('Item not found');
      }

      const currentData = itemDoc.data();
      const newQuantity = currentData.quantity + quantity;

      await updateDoc(itemRef, {
        quantity: newQuantity,
        lastUpdated: serverTimestamp()
      });

      // Record transaction
      await this.recordTransaction({
        stockItemId: id,
        type: TransactionType.STOCK_IN,
        quantity,
        previousQuantity: currentData.quantity,
        newQuantity,
        reason,
        createdBy: userId,
        customDate
      });

      const updatedItem = {
        id,
        name: currentData.name,
        quantity: newQuantity,
        unit: currentData.unit,
        packingPerUnit: currentData.packingPerUnit,
        status: getStockStatus(newQuantity),
        lastUpdated: new Date().toISOString(),
        createdAt: timestampToISO(currentData.createdAt),
        salesCount: currentData.salesCount || 0
      };

      // Invalidate cache since stock quantity changed
      invalidateAllStockCache(id);

      return updatedItem;
    } catch (error) {
      console.error('Error performing stock in:', error);
      throw error;
    }
  },

  // Stock out operation
  async stockOut(id: string, quantity: number, reason: string, userId: string, customDate?: Date): Promise<StockItem> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id);
      const itemDoc = await getDoc(itemRef);
      
      if (!itemDoc.exists()) {
        throw new Error('Item not found');
      }

      const currentData = itemDoc.data();
      const newQuantity = Math.max(0, currentData.quantity - quantity);
      const salesCountIncrement = quantity;

      await updateDoc(itemRef, {
        quantity: newQuantity,
        salesCount: (currentData.salesCount || 0) + salesCountIncrement,
        lastUpdated: serverTimestamp()
      });

      // Record transaction
      await this.recordTransaction({
        stockItemId: id,
        type: TransactionType.STOCK_OUT,
        quantity,
        previousQuantity: currentData.quantity,
        newQuantity,
        reason,
        createdBy: userId,
        customDate
      });

      const updatedItem = {
        id,
        name: currentData.name,
        quantity: newQuantity,
        unit: currentData.unit,
        packingPerUnit: currentData.packingPerUnit,
        status: getStockStatus(newQuantity),
        lastUpdated: new Date().toISOString(),
        createdAt: timestampToISO(currentData.createdAt),
        salesCount: (currentData.salesCount || 0) + salesCountIncrement
      };

      // Invalidate cache since stock quantity and sales count changed
      invalidateAllStockCache(id);

      return updatedItem;
    } catch (error) {
      console.error('Error performing stock out:', error);
      throw error;
    }
  },

  // Reverse transaction effect on stock quantity
  async reverseTransactionEffect(stockItemId: string, transactionType: TransactionType, quantity: number, userId: string): Promise<StockItem> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, stockItemId);
      const itemDoc = await getDoc(itemRef);
      
      if (!itemDoc.exists()) {
        throw new Error('Item not found');
      }

      const currentData = itemDoc.data();
      let newQuantity = currentData.quantity;
      let salesCountChange = 0;

      // Reverse the effect of the deleted transaction
      if (transactionType === TransactionType.STOCK_IN) {
        // If we're deleting a stock-in, we need to subtract that quantity
        newQuantity = Math.max(0, currentData.quantity - quantity);
      } else if (transactionType === TransactionType.STOCK_OUT) {
        // If we're deleting a stock-out, we need to add that quantity back
        newQuantity = currentData.quantity + quantity;
        salesCountChange = -quantity; // Reverse the sales count increment
      }

      await updateDoc(itemRef, {
        quantity: newQuantity,
        salesCount: Math.max(0, (currentData.salesCount || 0) + salesCountChange),
        lastUpdated: serverTimestamp()
      });

      const updatedItem = {
        id: stockItemId,
        name: currentData.name,
        quantity: newQuantity,
        unit: currentData.unit,
        packingPerUnit: currentData.packingPerUnit,
        status: getStockStatus(newQuantity),
        lastUpdated: new Date().toISOString(),
        createdAt: timestampToISO(currentData.createdAt),
        salesCount: Math.max(0, (currentData.salesCount || 0) + salesCountChange)
      };

      // Invalidate cache since stock quantity changed
      invalidateAllStockCache(stockItemId);

      return updatedItem;
    } catch (error) {
      console.error('Error reversing transaction effect:', error);
      throw error;
    }
  },

  // Record transaction
  async recordTransaction(transactionData: Omit<StockTransaction, 'id' | 'createdAt'> & { customDate?: Date }): Promise<StockTransaction> {
    try {
      const docRef = await addDoc(collection(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS), {
        stockItemId: transactionData.stockItemId,
        type: transactionData.type,
        quantity: transactionData.quantity,
        previousQuantity: transactionData.previousQuantity,
        newQuantity: transactionData.newQuantity,
        reason: transactionData.reason,
        createdBy: transactionData.createdBy,
        createdAt: transactionData.customDate ? new Date(transactionData.customDate) : serverTimestamp()
      });

      const transaction = {
        id: docRef.id,
        stockItemId: transactionData.stockItemId,
        type: transactionData.type,
        quantity: transactionData.quantity,
        previousQuantity: transactionData.previousQuantity,
        newQuantity: transactionData.newQuantity,
        reason: transactionData.reason,
        createdBy: transactionData.createdBy,
        createdAt: transactionData.customDate ? transactionData.customDate.toISOString() : new Date().toISOString()
      };

      // Invalidate transaction-related caches
      cache.delete(CACHE_KEYS.TRANSACTIONS);
      cache.delete(CACHE_KEYS.TRANSACTIONS_BY_ITEM(transactionData.stockItemId));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(7));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(30));

      return transaction;
    } catch (error) {
      console.error('Error recording transaction:', error);
      throw error;
    }
  },

  // Get low stock items
  async getLowStockItems(): Promise<StockItem[]> {
    try {
      // Check cache first
      const cachedItems = cache.get<StockItem[]>(CACHE_KEYS.LOW_STOCK_ITEMS);
      if (cachedItems) {
        return cachedItems;
      }

      // If not in cache, fetch from getAllItems (which has its own caching)
      const items = await this.getAllItems();
      const lowStockItems = items.filter(item => 
        item.status === StockItemStatus.LOW_STOCK || 
        item.status === StockItemStatus.OUT_OF_STOCK
      );

      // Cache the results for 2 minutes (shorter TTL since this is computed data)
      cache.set(CACHE_KEYS.LOW_STOCK_ITEMS, lowStockItems, CACHE_TTL.SHORT);
      
      return lowStockItems;
    } catch (error) {
      console.error('Error getting low stock items:', error);
      return [];
    }
  },

  // Get recent low stock items (limited to 30 most recent)
  async getRecentLowStockItems(limit: number = 30): Promise<StockItem[]> {
    try {
      // Check cache first
      const cacheKey = `low_stock_items_recent_${limit}`;
      const cachedItems = cache.get<StockItem[]>(cacheKey);
      if (cachedItems) {
        return cachedItems;
      }

      // Fetch all items and filter for low stock, then sort by lastUpdated and limit
      const items = await this.getAllItems();
      const lowStockItems = items
        .filter(item => 
          item.status === StockItemStatus.LOW_STOCK || 
          item.status === StockItemStatus.OUT_OF_STOCK
        )
        .sort((a, b) => new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime())
        .slice(0, limit);

      // Cache the results for 2 minutes (shorter TTL since this is computed data)
      cache.set(cacheKey, lowStockItems, CACHE_TTL.SHORT);
      
      return lowStockItems;
    } catch (error) {
      console.error('Error getting recent low stock items:', error);
      return [];
    }
  },

  // Get fastest selling items
  async getFastestSellingItems(limit: number = 5, startDate?: Date, endDate?: Date): Promise<StockItem[]> {
    try {
      // If no date range, use existing cache logic
      if (!startDate || !endDate) {
        const cachedItems = cache.get<StockItem[]>(CACHE_KEYS.FASTEST_SELLING_ITEMS);
        if (cachedItems) {
          return cachedItems.slice(0, limit);
        }

        // If not in cache, compute from getAllItems (which has its own caching)
        const items = await this.getAllItems();
        const fastestSellingItems = items
          .sort((a, b) => b.salesCount - a.salesCount)
          .slice(0, 10); // Cache top 10, return requested limit

        // Cache the results for 5 minutes
        cache.set(CACHE_KEYS.FASTEST_SELLING_ITEMS, fastestSellingItems, CACHE_TTL.MEDIUM);
        
        return fastestSellingItems.slice(0, limit);
      }

      // If date range is provided, calculate sales counts for that period
      const items = await this.getAllItems();
      const allTransactions = await transactionService.getTransactions();
      const start = startDate;
      const end = endDate;

      // Filter transactions by date range and type STOCK_OUT
      const filteredTransactions = allTransactions.filter(txn => {
        if (txn.type !== TransactionType.STOCK_OUT) return false;
        const txnDate = new Date(txn.createdAt);
        return txnDate >= start && txnDate <= end;
      });

      // Count sales for each item
      const salesMap: Record<string, number> = {};
      filteredTransactions.forEach(txn => {
        salesMap[txn.stockItemId] = (salesMap[txn.stockItemId] || 0) + txn.quantity;
      });

      // Attach salesCount for the period to each item
      const itemsWithSales = items.map(item => ({
        ...item,
        salesCount: salesMap[item.id] || 0
      }));

      // Sort and return top items
      const fastestSellingItems = itemsWithSales
        .sort((a, b) => b.salesCount - a.salesCount)
        .slice(0, limit);

      return fastestSellingItems;
    } catch (error) {
      console.error('Error getting fastest selling items:', error);
      return [];
    }
  },

  // Get inventory overview
  async getInventoryOverview() {
    try {
      // Check cache first
      const cachedOverview = cache.get(CACHE_KEYS.INVENTORY_OVERVIEW);
      if (cachedOverview) {
        return cachedOverview;
      }

      // If not in cache, compute from getAllItems (which has its own caching)
      const items = await this.getAllItems();
      
      const overview = {
        totalItems: items.length,
        totalQuantity: items.reduce((sum, item) => sum + item.quantity, 0),
        inStockCount: items.filter(item => item.status === StockItemStatus.IN_STOCK).length,
        lowStockCount: items.filter(item => item.status === StockItemStatus.LOW_STOCK).length,
        outOfStockCount: items.filter(item => item.status === StockItemStatus.OUT_OF_STOCK).length
      };

      // Cache the results for 3 minutes
      cache.set(CACHE_KEYS.INVENTORY_OVERVIEW, overview, CACHE_TTL.SHORT);
      
      return overview;
    } catch (error) {
      console.error('Error getting inventory overview:', error);
      return {
        totalItems: 0,
        totalQuantity: 0,
        inStockCount: 0,
        lowStockCount: 0,
        outOfStockCount: 0
      };
    }
  },

  // Get stock trend data
  async getStockTrendData(limit: number = 10): Promise<StockTrendData[]> {
    try {
      // Check cache first
      const cacheKey = CACHE_KEYS.STOCK_TREND_DATA(limit);
      const cachedData = cache.get<StockTrendData[]>(cacheKey);
      if (cachedData) {
        return cachedData;
      }

      // If not in cache, compute from getAllItems (which has its own caching)
      const items = await this.getAllItems();
      const trendData = items
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, limit)
        .map(item => ({
          name: item.name,
          quantity: item.quantity,
          status: item.status
        }));

      // Cache the results for 5 minutes
      cache.set(cacheKey, trendData, CACHE_TTL.MEDIUM);
      
      return trendData;
    } catch (error) {
      console.error('Error getting stock trend data:', error);
      return [];
    }
  },

  // Delete stock item
  async deleteItem(id: string): Promise<void> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id);
      await deleteDoc(itemRef);
      invalidateStockCache(id);
    } catch (error) {
      console.error('Error deleting item:', error);
      throw error;
    }
  },

  // Get consumption history for an item (optimized to use cached data)
  async getConsumptionHistory(itemId: string): Promise<{
    originalTotalQuantity: number;
    totalConsumed: number;
    remaining: number;
    consumptionPercentage: number;
    stockInHistory: Array<{ date: string; quantity: number; reason?: string }>;
    consumptionHistory: Array<{ date: string; quantity: number; reason?: string }>;
  }> {
    try {
      // Get the item from cache first, then database if not cached
      const item = await this.getItemById(itemId);
      if (!item) {
        throw new Error('Item not found');
      }

      // Get transactions from cache first, then database if not cached
      const transactions = await transactionService.getTransactions(itemId);
      
      // Calculate consumption from cached data
      return this.calculateConsumptionFromData(item, transactions);
    } catch (error) {
      console.error('Error getting consumption history:', error);
      return {
        originalTotalQuantity: 0,
        totalConsumed: 0,
        remaining: 0,
        consumptionPercentage: 0,
        stockInHistory: [],
        consumptionHistory: []
      };
    }
  },

  // Calculate consumption from cached data (no database calls)
  calculateConsumptionFromData(item: StockItem, transactions: StockTransaction[]): {
    originalTotalQuantity: number;
    totalConsumed: number;
    remaining: number;
    consumptionPercentage: number;
    stockInHistory: Array<{ date: string; quantity: number; reason?: string }>;
    consumptionHistory: Array<{ date: string; quantity: number; reason?: string }>;
  } {
    // Start with the initial quantity when the item was created
    let originalTotalQuantity = 0;
    let totalConsumed = 0;
    const stockInHistory: Array<{ date: string; quantity: number; reason?: string }> = [];
    const consumptionHistory: Array<{ date: string; quantity: number; reason?: string }> = [];

    // Process transactions in chronological order
    const sortedTransactions = transactions.sort((a, b) => 
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

    // Calculate original total by starting with initial quantity and adding all stock-ins
    // The initial quantity is what was set when the item was first created
    // We need to reconstruct this by working backwards from current state
    
    // First, let's find the initial quantity by looking at the first transaction
    // If there are no transactions, the current quantity is the initial quantity
    if (sortedTransactions.length === 0) {
      originalTotalQuantity = item.quantity;
    } else {
      // Start with current quantity and work backwards through transactions
      let runningQuantity = item.quantity;
      
      // Process transactions in reverse chronological order to find initial quantity
      for (let i = sortedTransactions.length - 1; i >= 0; i--) {
        const transaction = sortedTransactions[i];
        if (transaction.type === TransactionType.STOCK_IN) {
          // If this was a stock-in, subtract it to get the quantity before this transaction
          runningQuantity -= transaction.quantity;
        } else if (transaction.type === TransactionType.STOCK_OUT) {
          // If this was a stock-out, add it back to get the quantity before this transaction
          runningQuantity += transaction.quantity;
        }
      }
      
      // The running quantity after processing all transactions backwards is the initial quantity
      originalTotalQuantity = runningQuantity;
    }

    // Now process transactions forward to build history and calculate total consumed
    sortedTransactions.forEach(transaction => {
      if (transaction.type === TransactionType.STOCK_IN) {
        stockInHistory.push({
          date: transaction.createdAt,
          quantity: transaction.quantity,
          reason: transaction.reason
        });
      } else if (transaction.type === TransactionType.STOCK_OUT) {
        totalConsumed += transaction.quantity;
        consumptionHistory.push({
          date: transaction.createdAt,
          quantity: transaction.quantity,
          reason: transaction.reason
        });
      }
    });

    // Add all stock-in quantities to the original total
    originalTotalQuantity += stockInHistory.reduce((sum, record) => sum + record.quantity, 0);

    const remaining = item.quantity;
    
    // Calculate consumption percentage based on original total quantity
    const consumptionPercentage = originalTotalQuantity > 0 ? ((totalConsumed / originalTotalQuantity) * 100) : 0;

    return {
      originalTotalQuantity,
      totalConsumed,
      remaining,
      consumptionPercentage,
      stockInHistory: stockInHistory.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      consumptionHistory: consumptionHistory.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    };
  },

  // Get item by ID
  async getItemById(id: string): Promise<StockItem | null> {
    try {
      const itemRef = doc(getFirebase().db, COLLECTIONS.STOCK_ITEMS, id);
      const itemDoc = await getDoc(itemRef);
      
      if (!itemDoc.exists()) {
        return null;
      }

      const data = itemDoc.data();
      return {
        id: itemDoc.id,
        name: data.name,
        quantity: data.quantity,
        unit: data.unit,
        packingPerUnit: data.packingPerUnit,
        status: getStockStatus(data.quantity),
        lastUpdated: timestampToISO(data.lastUpdated),
        createdAt: timestampToISO(data.createdAt),
        salesCount: data.salesCount || 0,
        unitHierarchy: data.unitHierarchy || undefined
      };
    } catch (error) {
      console.error('Error getting item by ID:', error);
      return null;
    }
  }
}; 