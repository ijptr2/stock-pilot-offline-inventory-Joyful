import { 
  collection, 
  getDocs, 
  query, 
  where, 
  orderBy,
  doc,
  getDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp
} from 'firebase/firestore';
import { StockTransaction, TransactionType, DailyTransaction } from '../types';
import { getFirebase, COLLECTIONS, timestampToISO } from '../utils/firebaseUtils';
import { cache, CACHE_KEYS, CACHE_TTL } from '../utils/cache';

export const transactionService = {
  // Get transactions
  async getTransactions(stockItemId?: string): Promise<StockTransaction[]> {
    try {
      // Determine cache key based on whether we're filtering by item
      const cacheKey = stockItemId 
        ? CACHE_KEYS.TRANSACTIONS_BY_ITEM(stockItemId)
        : CACHE_KEYS.TRANSACTIONS;

      // Check cache first
      const cachedTransactions = cache.get<StockTransaction[]>(cacheKey);
      if (cachedTransactions) {
        return cachedTransactions;
      }

      // If not in cache, fetch from Firebase
      let q;
      if (stockItemId) {
        q = query(
          collection(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS),
          where('stockItemId', '==', stockItemId),
          orderBy('createdAt', 'desc')
        );
      } else {
        q = query(
          collection(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS),
          orderBy('createdAt', 'desc')
        );
      }

      const querySnapshot = await getDocs(q);
      const transactions = querySnapshot.docs.map(doc => {
        const data = doc.data() as any;
        return {
          id: doc.id,
          stockItemId: data.stockItemId,
          type: data.type,
          quantity: data.quantity,
          previousQuantity: data.previousQuantity,
          newQuantity: data.newQuantity,
          reason: data.reason,
          createdBy: data.createdBy,
          createdAt: timestampToISO(data.createdAt)
        };
      });

      // Cache the results for 3 minutes (shorter TTL since transactions change frequently)
      cache.set(cacheKey, transactions, CACHE_TTL.SHORT, undefined, true);
      
      return transactions;
    } catch (error) {
      console.error('Error getting transactions:', error);
      return [];
    }
  },

  // Get daily transactions
  async getDailyTransactions(days: number = 7): Promise<DailyTransaction[]> {
    try {
      // Check cache first
      const cacheKey = CACHE_KEYS.DAILY_TRANSACTIONS(days);
      const cachedData = cache.get<DailyTransaction[]>(cacheKey);
      if (cachedData) {
        return cachedData;
      }

      // If not in cache, compute from getTransactions (which has its own caching)
      const transactions = await this.getTransactions();
      
      const dailyData: Record<string, DailyTransaction> = {};
      const today = new Date();
      
      for (let i = 0; i < days; i++) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        const dateKey = date.toISOString().split('T')[0];
        
        dailyData[dateKey] = {
          date: dateKey,
          stockInCount: 0,
          stockOutCount: 0,
          totalStockIn: 0,
          totalStockOut: 0
        };
      }
      
      transactions.forEach(transaction => {
        const dateKey = transaction.createdAt.split('T')[0];
        if (dailyData[dateKey]) {
          if (transaction.type === TransactionType.STOCK_IN) {
            dailyData[dateKey].stockInCount++;
            dailyData[dateKey].totalStockIn += transaction.quantity;
          } else if (transaction.type === TransactionType.STOCK_OUT) {
            dailyData[dateKey].stockOutCount++;
            dailyData[dateKey].totalStockOut += transaction.quantity;
          }
        }
      });
      
      const result = Object.values(dailyData).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      // Cache the results for 5 minutes
      cache.set(cacheKey, result, CACHE_TTL.MEDIUM, undefined, true);
      
      return result;
    } catch (error) {
      console.error('Error getting daily transactions:', error);
      return [];
    }
  },

  // Get transactions by date
  async getTransactionsByDate(date: string): Promise<StockTransaction[]> {
    try {
      // Check cache first
      const cacheKey = `transactions_by_date_${date}`;
      const cachedTransactions = cache.get<StockTransaction[]>(cacheKey);
      if (cachedTransactions) {
        return cachedTransactions;
      }

      // If not in cache, filter from getTransactions (which has its own caching)
      const transactions = await this.getTransactions();
      
      const filteredTransactions = transactions.filter(transaction => {
        const transactionDate = transaction.createdAt.split('T')[0];
        return transactionDate === date;
      });

      // Cache the results for 5 minutes
      cache.set(cacheKey, filteredTransactions, CACHE_TTL.MEDIUM, undefined, true);
      
      return filteredTransactions;
    } catch (error) {
      console.error('Error getting transactions by date:', error);
      return [];
    }
  },

  // Get daily Z-report
  async getDailyZReport(date: string) {
    try {
      // Check cache first
      const cacheKey = CACHE_KEYS.Z_REPORT(date);
      const cachedReport = cache.get(cacheKey);
      if (cachedReport) {
        return cachedReport;
      }

      // If not in cache, compute from other methods (which have their own caching)
      const transactions = await this.getTransactionsByDate(date);
      
      // Import stock service to get item names
      const { stockService } = await import('./stockService');
      const items = await stockService.getAllItems();

      const report = {
        date,
        totalStockIn: 0,
        totalStockOut: 0,
        stockInTransactions: 0,
        stockOutTransactions: 0,
        transactions: transactions.map(transaction => {
          const item = items.find(i => i.id === transaction.stockItemId);
          return {
            ...transaction,
            itemName: item?.name || 'Unknown Item'
          };
        })
      };

      transactions.forEach(transaction => {
        if (transaction.type === TransactionType.STOCK_IN) {
          report.totalStockIn += transaction.quantity;
          report.stockInTransactions++;
        } else if (transaction.type === TransactionType.STOCK_OUT) {
          report.totalStockOut += transaction.quantity;
          report.stockOutTransactions++;
        }
      });

      // Cache the results for 10 minutes (Z-reports don't change once generated)
      cache.set(cacheKey, report, CACHE_TTL.LONG, undefined, true);
      
      return report;
    } catch (error) {
      console.error('Error getting daily Z-report:', error);
      return {
        date,
        totalStockIn: 0,
        totalStockOut: 0,
        stockInTransactions: 0,
        stockOutTransactions: 0,
        transactions: []
      };
    }
  },

  // Update transaction
  async updateTransaction(transactionId: string, updates: { quantity?: number; reason?: string; createdAt?: Date }, userId: string): Promise<void> {
    try {
      const transactionRef = doc(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS, transactionId);
      const transactionDoc = await getDoc(transactionRef);
      
      if (!transactionDoc.exists()) {
        throw new Error('Transaction not found');
      }

      const currentData = transactionDoc.data();
      const updateData: any = {};

      // Only update fields that are provided
      if (updates.quantity !== undefined) updateData.quantity = updates.quantity;
      if (updates.reason !== undefined) updateData.reason = updates.reason;
      if (updates.createdAt !== undefined) updateData.createdAt = new Date(updates.createdAt);

      // Add audit trail
      updateData.lastModifiedBy = userId;
      updateData.lastModifiedAt = serverTimestamp();

      // Get old date (before update)
      let oldDateKey: string | null = null;
      if (currentData.createdAt && typeof currentData.createdAt.toDate === 'function') {
        oldDateKey = currentData.createdAt.toDate().toISOString().split('T')[0];
      } else if (typeof currentData.createdAt === 'string') {
        oldDateKey = new Date(currentData.createdAt).toISOString().split('T')[0];
      }

      await updateDoc(transactionRef, updateData);

      // Invalidate transaction-related caches
      cache.delete(CACHE_KEYS.TRANSACTIONS);
      cache.delete(CACHE_KEYS.TRANSACTIONS_BY_ITEM(currentData.stockItemId));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(7));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(30));
      
      // Invalidate Z-report cache for both old and new transaction dates
      if (updates.createdAt) {
        const newDateKey = updates.createdAt.toISOString().split('T')[0];
        if (oldDateKey && oldDateKey !== newDateKey) {
          cache.delete(CACHE_KEYS.Z_REPORT(oldDateKey));
        }
        cache.delete(CACHE_KEYS.Z_REPORT(newDateKey));
      } else if (oldDateKey) {
        cache.delete(CACHE_KEYS.Z_REPORT(oldDateKey));
      }

    } catch (error) {
      console.error('Error updating transaction:', error);
      throw error;
    }
  },

  // Delete transaction
  async deleteTransaction(transactionId: string, userId: string): Promise<{ transaction: StockTransaction; stockItemId: string; type: TransactionType; quantity: number }> {
    try {
      const transactionRef = doc(getFirebase().db, COLLECTIONS.STOCK_TRANSACTIONS, transactionId);
      const transactionDoc = await getDoc(transactionRef);
      
      if (!transactionDoc.exists()) {
        throw new Error('Transaction not found');
      }

      const transactionData = transactionDoc.data();
      const transaction: StockTransaction = {
        id: transactionDoc.id,
        stockItemId: transactionData.stockItemId,
        type: transactionData.type,
        quantity: transactionData.quantity,
        previousQuantity: transactionData.previousQuantity,
        newQuantity: transactionData.newQuantity,
        reason: transactionData.reason,
        createdBy: transactionData.createdBy,
        createdAt: timestampToISO(transactionData.createdAt)
      };

      // Delete the transaction
      await deleteDoc(transactionRef);

      // Invalidate transaction-related caches
      cache.delete(CACHE_KEYS.TRANSACTIONS);
      cache.delete(CACHE_KEYS.TRANSACTIONS_BY_ITEM(transaction.stockItemId));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(7));
      cache.delete(CACHE_KEYS.DAILY_TRANSACTIONS(30));
      
      // Invalidate Z-report cache for the transaction date
      const transactionDate = new Date(transaction.createdAt).toISOString().split('T')[0];
      cache.delete(CACHE_KEYS.Z_REPORT(transactionDate));

      return {
        transaction,
        stockItemId: transaction.stockItemId,
        type: transaction.type,
        quantity: transaction.quantity
      };
    } catch (error) {
      console.error('Error deleting transaction:', error);
      throw error;
    }
  }
}; 