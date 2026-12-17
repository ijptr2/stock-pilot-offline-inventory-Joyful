// Export functionality only - Firebase services are imported directly where needed
import { User, UserRole, StockItem, StockItemUnit, StockItemStatus, StockTransaction, TransactionType, DailyTransaction } from './types';
import { LOW_STOCK_THRESHOLD } from './constants';
import { toLocalDateKey } from './utils/date';
import { logger } from './utils/logger';

// Excel Export functionality
export const exportService = {
  // Convert data to CSV format with proper escaping
  convertToCSV(data: any[], headers: string[]): string {
    if (!data || data.length === 0) {
      return headers.join(',');
    }

    const csvRows = [headers.join(',')];
    
    data.forEach(row => {
      const values = headers.map(header => {
        let value = row[header];
        
        // Handle undefined/null values
        if (value === undefined || value === null) {
          value = '';
        }
        
        // Convert to string
        value = String(value);
        
        // Escape quotes and wrap in quotes if contains comma, quote, or newline
        if (value.includes(',') || value.includes('"') || value.includes('\n')) {
          value = `"${value.replace(/"/g, '""')}"`;
        }
        
        return value;
      });
      
      csvRows.push(values.join(','));
    });
    
    return csvRows.join('\n');
  },

  // Download file with proper MIME type
  downloadFile(filename: string, content: string, mimeType: string = 'text/csv;charset=utf-8;'): void {
    try {
      const blob = new Blob([content], { type: mimeType });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      
      link.setAttribute('href', url);
      link.setAttribute('download', filename);
      link.style.visibility = 'hidden';
      
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      // Clean up the URL object
      URL.revokeObjectURL(url);
    } catch (error) {
      logger.error('Failed to download file:', error);
      throw new Error('Failed to download file');
    }
  },

  // Export all stock items
  async exportStockItems(): Promise<void> {
    try {
      // Import Firebase service directly when needed
      const { firebaseStockService } = await import('./services/firebaseService');
      const items = await firebaseStockService.getAllItems();
      
      // Updated headers to include all StockItem fields
      const headers = ['id', 'name', 'quantity', 'unit', 'packingPerUnit', 'minStock', 'status', 'archived', 'lastUpdated', 'createdAt', 'salesCount'];
      
      // Format data for export
      const exportData = items.map(item => ({
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        unit: item.unit,
        packingPerUnit: item.packingPerUnit,
        minStock: item.minStock ?? '',
        status: item.status,
        archived: item.archived ? 'yes' : 'no',
        lastUpdated: new Date(item.lastUpdated).toLocaleString(),
        createdAt: new Date(item.createdAt).toLocaleString(),
        salesCount: item.salesCount
      }));
      
      const csvContent = this.convertToCSV(exportData, headers);
      const filename = `stock_items_${toLocalDateKey()}.csv`;
      this.downloadFile(filename, csvContent);
    } catch (error) {
      logger.error('Failed to export stock items:', error);
      throw error;
    }
  },

  // Export transactions with optional date filtering
  async exportTransactions(startDate?: string, endDate?: string): Promise<void> {
    try {
      // Import Firebase service directly when needed
      const { firebaseStockService, firebaseTransactionService } = await import('./services/firebaseService');
      let transactions = await firebaseTransactionService.getAllTransactions();
      const items = await firebaseStockService.getAllItems();
      
      // Filter by date range if provided
      if (startDate || endDate) {
        transactions = transactions.filter(transaction => {
          const transactionDate = toLocalDateKey(transaction.createdAt);
          if (startDate && transactionDate < startDate) return false;
          if (endDate && transactionDate > endDate) return false;
          return true;
        });
      }

      const headers = ['id', 'itemName', 'type', 'quantity', 'previousQuantity', 'newQuantity', 'reason', 'createdBy', 'createdAt'];
      
      // Format data for export with item names
      const exportData = transactions.map(transaction => {
        const item = items.find(i => i.id === transaction.stockItemId);
        return {
          id: transaction.id,
          itemName: item?.name || 'Unknown Item',
          type: transaction.type.replace('_', ' '),
          quantity: transaction.quantity,
          previousQuantity: transaction.previousQuantity,
          newQuantity: transaction.newQuantity,
          reason: transaction.reason || '',
          createdBy: transaction.createdBy,
          createdAt: new Date(transaction.createdAt).toLocaleString()
        };
      });

      const csvContent = this.convertToCSV(exportData, headers);
      const dateRange = startDate && endDate ? `_${startDate}_to_${endDate}` : startDate ? `_from_${startDate}` : endDate ? `_to_${endDate}` : '';
      const filename = `transactions${dateRange}_${toLocalDateKey()}.csv`;
      this.downloadFile(filename, csvContent);
    } catch (error) {
      logger.error('Failed to export transactions:', error);
      throw error;
    }
  },

  // Export all users (excluding passwords)
  async exportUsers(): Promise<void> {
    try {
      // Import Firebase service directly when needed
      const { firebaseAuthService } = await import('./services/firebaseService');
      const users = await firebaseAuthService.getAllUsers();
      const headers = ['id', 'username', 'role', 'createdAt'];
      
      // Format data for export (exclude passwords)
      const exportData = users.map(user => ({
        id: user.id,
        username: user.username,
        role: user.role,
        createdAt: new Date(user.createdAt).toLocaleString()
      }));
      
      const csvContent = this.convertToCSV(exportData, headers);
      const filename = `users_${toLocalDateKey()}.csv`;
      this.downloadFile(filename, csvContent);
    } catch (error) {
      logger.error('Failed to export users:', error);
      throw error;
    }
  },

  // Export complete backup as JSON
  async exportCompleteBackup(): Promise<void> {
    try {
      // Import Firebase services directly when needed
      const { firebaseAuthService, firebaseStockService, firebaseTransactionService } = await import('./services/firebaseService');
      const [items, transactions, users] = await Promise.all([
        firebaseStockService.getAllItems(),
        firebaseTransactionService.getAllTransactions(),
        firebaseAuthService.getAllUsers()
      ]);

      const backup = {
        exportDate: new Date().toISOString(),
        version: '1.0',
        stockItems: items,
        transactions: transactions,
        users: users.map(u => ({ ...u, password: '[PROTECTED]' })) // Don't export actual passwords
      };

      const jsonContent = JSON.stringify(backup, null, 2);
      const filename = `complete_backup_${toLocalDateKey()}.json`;
      this.downloadFile(filename, jsonContent, 'application/json;charset=utf-8;');
    } catch (error) {
      logger.error('Failed to export complete backup:', error);
      throw error;
    }
  },

  // Export Z-Report for specific date
  async exportZReport(date: string): Promise<void> {
    try {
      // Import Firebase service directly when needed
      const { firebaseTransactionService } = await import('./services/firebaseService');
      const reportData = await firebaseTransactionService.getDailyZReport(date);
      
      // Type assertion for the report data structure
      const typedReportData = reportData as {
        date: string;
        totalStockIn: number;
        totalStockOut: number;
        stockInTransactions: number;
        stockOutTransactions: number;
        transactions: Array<{
          id: string;
          itemName: string;
          type: string;
          quantity: number;
          reason?: string;
          createdBy: string;
          createdAt: string;
        }>;
      };
      
      if (!typedReportData.transactions || typedReportData.transactions.length === 0) {
        // No transactions found for date
      }

      const headers = ['time', 'itemName', 'type', 'quantity', 'reason', 'createdBy'];
      
      const exportData = typedReportData.transactions.map((transaction) => ({
        time: new Date(transaction.createdAt).toLocaleTimeString(),
        itemName: transaction.itemName,
        type: transaction.type.replace('_', ' '),
        quantity: transaction.type === TransactionType.STOCK_OUT ? `-${transaction.quantity}` : `+${transaction.quantity}`,
        reason: transaction.reason || '',
        createdBy: transaction.createdBy
      }));

      const csvContent = this.convertToCSV(exportData, headers);
      const filename = `z_report_${date}.csv`;
      this.downloadFile(filename, csvContent);
    } catch (error) {
      logger.error('Failed to export Z-report:', error);
      throw error;
    }
  }
};
