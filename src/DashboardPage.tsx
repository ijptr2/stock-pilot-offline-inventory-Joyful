import React, { useState, useEffect } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { StockItem, InventoryOverview, StockTrendData, DailyTransaction, StockTransaction, TransactionType } from './types';
import { firebaseStockService, firebaseTransactionService } from './services/firebaseService';
import { exportService } from './services';
import { Card, Spinner, ExclamationTriangleIcon, ArrowTrendingUpIcon, DownloadIcon, CalendarIcon, Input, Button, Modal } from './components';
import { addDays, subDays, startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, startOfYear, endOfYear } from 'date-fns';

const DashboardPage: React.FC = () => {
  const [overview, setOverview] = useState<InventoryOverview | null>(null);
  const [lowStockItems, setLowStockItems] = useState<StockItem[]>([]);
  const [fastestSellingItems, setFastestSellingItems] = useState<StockItem[]>([]);
  const [stockTrendData, setStockTrendData] = useState<StockTrendData[]>([]);
  const [dailyTransactions, setDailyTransactions] = useState<DailyTransaction[]>([]);
  const [recentTransactions, setRecentTransactions] = useState<StockTransaction[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Z-Report states
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [zReportData, setZReportData] = useState<any>(null);
  const [isLoadingZReport, setIsLoadingZReport] = useState(false);

  const [showAllLowStock, setShowAllLowStock] = useState(false);
  const [showAllZReportTransactions, setShowAllZReportTransactions] = useState(false);
  const [showAllFastestSelling, setShowAllFastestSelling] = useState(false);
  const [showAllRecentTransactions, setShowAllRecentTransactions] = useState(false);

  // Transaction editing states
  const [showEditTransactionModal, setShowEditTransactionModal] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<StockTransaction | null>(null);
  const [transactionFormData, setTransactionFormData] = useState({
    quantity: '',
    reason: '',
    date: ''
  });
  const [transactionFormErrors, setTransactionFormErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Fastest selling filter states
  const [fastestSellingPeriod, setFastestSellingPeriod] = useState<'day' | 'week' | 'month' | 'year' | 'custom'>('week');
  const [customFastestSellingStart, setCustomFastestSellingStart] = useState('');
  const [customFastestSellingEnd, setCustomFastestSellingEnd] = useState('');

  const loadDashboardData = async () => {
    try {
      setIsLoading(true);
      const dateRange = getFastestSellingDateRange();
      const [
        overviewData,
        lowStockData,
        fastestSellingData,
        stockTrendData,
        dailyTransactionsData,
        recentTransactionsData
      ] = await Promise.all([
        firebaseStockService.getInventoryOverview(),
        firebaseStockService.getRecentLowStockItems(30),
        firebaseStockService.getFastestSellingItems(10, dateRange?.start, dateRange?.end),
        firebaseStockService.getStockTrendData(10),
        firebaseTransactionService.getDailyTransactions(30),
        firebaseTransactionService.getTransactions()
      ]);

      setOverview(overviewData as InventoryOverview);
      setLowStockItems(lowStockData as StockItem[]);
      setFastestSellingItems(fastestSellingData as StockItem[]);
      setStockTrendData(stockTrendData as StockTrendData[]);
      setDailyTransactions(dailyTransactionsData as DailyTransaction[]);
      setRecentTransactions(recentTransactionsData.slice(0, 10) as StockTransaction[]); // Get last 10 transactions
    } catch (error) {
      console.error('Failed to load dashboard data:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const loadZReport = async () => {
    try {
      setIsLoadingZReport(true);
      const reportData = await firebaseTransactionService.getDailyZReport(selectedDate);
      setZReportData(reportData);
    } catch (error) {
      console.error('Failed to load Z-report:', error);
    } finally {
      setIsLoadingZReport(false);
    }
  };

  const handleExportCompleteBackup = async () => {
    try {
      await exportService.exportCompleteBackup();
    } catch (error) {
      console.error('Failed to export complete backup:', error);
      alert('Failed to export complete backup. Please try again.');
    }
  };

  const handleExportStockItems = async () => {
    try {
      await exportService.exportStockItems();
    } catch (error) {
      console.error('Failed to export stock items:', error);
      alert('Failed to export stock items. Please try again.');
    }
  };

  const handleExportTransactions = async () => {
    try {
      await exportService.exportTransactions();
    } catch (error) {
      console.error('Failed to export transactions:', error);
      alert('Failed to export transactions. Please try again.');
    }
  };

  const handleExportZReport = async () => {
    try {
      if (zReportData) {
        await exportService.exportZReport(selectedDate);
      } else {
        alert('No Z-Report data available to export');
      }
    } catch (error) {
      console.error('Failed to export Z-report:', error);
      alert('Failed to export Z-report. Please try again.');
    }
  };

  // Helper to get date range for fastest selling filter
  const getFastestSellingDateRange = () => {
    const now = new Date();
    switch (fastestSellingPeriod) {
      case 'day':
        return { start: startOfDay(now), end: endOfDay(now) };
      case 'week':
        return { start: startOfWeek(now), end: endOfWeek(now) };
      case 'month':
        return { start: startOfMonth(now), end: endOfMonth(now) };
      case 'year':
        return { start: startOfYear(now), end: endOfYear(now) };
      case 'custom':
        if (customFastestSellingStart && customFastestSellingEnd) {
          return { start: new Date(customFastestSellingStart), end: new Date(customFastestSellingEnd) };
        }
        return null;
      default:
        return null;
    }
  };

  // Reload fastest selling items when filter changes
  useEffect(() => {
    loadDashboardData();
    // eslint-disable-next-line
  }, [fastestSellingPeriod, customFastestSellingStart, customFastestSellingEnd]);

  useEffect(() => {
    loadZReport();
  }, [selectedDate]);

  const getBarColor = (item: any) => {
    const status = item.status;
    switch (status) {
      case 'IN_STOCK':
        return '#10b981';
      case 'LOW_STOCK':
        return '#f59e0b';
      case 'OUT_OF_STOCK':
        return '#ef4444';
      default:
        return '#6b7280';
    }
  };

  const formatTransactionType = (type: TransactionType) => {
    return type.replace('_', ' ').toLowerCase().replace(/\b\w/g, l => l.toUpperCase());
  };

  // Transaction editing functions
  const handleEditTransaction = (transaction: StockTransaction) => {
    setEditingTransaction(transaction);
    setTransactionFormData({
      quantity: transaction.quantity.toString(),
      reason: transaction.reason || '',
      date: new Date(transaction.createdAt).toISOString().slice(0, 16) // Format for datetime-local input
    });
    setTransactionFormErrors({});
    setShowEditTransactionModal(true);
  };

  const resetTransactionForm = () => {
    setTransactionFormData({ quantity: '', reason: '', date: '' });
    setTransactionFormErrors({});
    setEditingTransaction(null);
  };

  const validateTransactionForm = () => {
    const errors: Record<string, string> = {};

    if (!transactionFormData.quantity || isNaN(Number(transactionFormData.quantity)) || Number(transactionFormData.quantity) <= 0) {
      errors.quantity = 'Valid quantity is required';
    }
    if (!transactionFormData.reason.trim()) {
      errors.reason = 'Reason is required';
    }
    
    // Validate date if provided
    if (transactionFormData.date) {
      const selectedDate = new Date(transactionFormData.date);
      if (isNaN(selectedDate.getTime())) {
        errors.date = 'Invalid date format';
      }
    }

    setTransactionFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleUpdateTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateTransactionForm() || !editingTransaction) return;

    setIsSubmitting(true);
    try {
      const operationDate = transactionFormData.date ? new Date(transactionFormData.date) : new Date();
      
      // Update the transaction
      await firebaseTransactionService.updateTransaction(
        editingTransaction.id,
        {
          quantity: Number(transactionFormData.quantity),
          reason: transactionFormData.reason.trim(),
          createdAt: operationDate
        },
        'dashboard-user' // Since we don't have currentUser in Dashboard, use a placeholder
      );

      // Refresh Z-report data
      await loadZReport();

      setShowEditTransactionModal(false);
      resetTransactionForm();
    } catch (error) {
      console.error('Failed to update transaction:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4">
        <h1 className="text-2xl font-bold text-secondary-900">Dashboard</h1>
        
        {/* Export Actions */}
        <div className="flex flex-col sm:flex-row gap-2">
          <Button variant="secondary" onClick={handleExportStockItems} className="w-full sm:w-auto">
            <DownloadIcon />
            <span className="ml-2">Export Stock</span>
          </Button>
          <Button variant="secondary" onClick={handleExportTransactions} className="w-full sm:w-auto">
            <DownloadIcon />
            <span className="ml-2">Export Transactions</span>
          </Button>
          <Button onClick={handleExportCompleteBackup} className="w-full sm:w-auto">
            <DownloadIcon />
            <span className="ml-2">Complete Backup</span>
          </Button>
        </div>
      </div>

      {/* Overview Cards */}
      {overview && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
          <Card>
            <div className="text-center">
              <div className="text-2xl font-bold text-primary-600">{overview.totalItems}</div>
              <div className="text-sm text-secondary-600">Total Items</div>
            </div>
          </Card>
          
          <Card>
            <div className="text-center">
              <div className="text-2xl font-bold text-primary-600 truncate max-w-full overflow-hidden break-words" style={{wordBreak: 'break-all'}}>{overview.totalQuantity}</div>
              <div className="text-sm text-secondary-600">Total Quantity</div>
            </div>
          </Card>
          
          <Card>
            <div className="text-center">
              <div className="text-2xl font-bold text-green-600">{overview.inStockCount}</div>
              <div className="text-sm text-secondary-600">In Stock</div>
            </div>
          </Card>
          
          <Card>
            <div className="text-center">
              <div className="text-2xl font-bold text-yellow-600">{overview.lowStockCount}</div>
              <div className="text-sm text-secondary-600">Low Stock</div>
            </div>
          </Card>
          
          <Card>
            <div className="text-center">
              <div className="text-2xl font-bold text-red-600">{overview.outOfStockCount}</div>
              <div className="text-sm text-secondary-600">Out of Stock</div>
            </div>
          </Card>
        </div>
      )}

      {/* Z-Report Section */}
      <Card title="Daily Z-Report">
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center gap-4">
            <div className="flex items-center space-x-2">
              <CalendarIcon />
              <span className="text-sm font-medium">Select Date:</span>
            </div>
            <Input
              type="date"
              value={selectedDate}
              onChange={setSelectedDate}
              className="w-full sm:w-auto"
            />
            <Button 
              variant="secondary" 
              onClick={handleExportZReport} 
              disabled={!zReportData || isLoadingZReport}
              className="w-full sm:w-auto"
            >
              <DownloadIcon />
              <span className="ml-2">Export Report</span>
            </Button>
          </div>

          {isLoadingZReport ? (
            <div className="flex justify-center py-8">
              <Spinner size="md" />
            </div>
          ) : zReportData ? (
            <div className="space-y-6">
              {/* Summary Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                  <div className="text-lg font-bold text-green-600">{zReportData.totalStockIn}</div>
                  <div className="text-sm text-green-600">Total Stock In</div>
                </div>
                <div className="bg-red-50 p-4 rounded-lg border border-red-200">
                  <div className="text-lg font-bold text-red-600">{zReportData.totalStockOut}</div>
                  <div className="text-sm text-red-600">Total Stock Out</div>
                </div>
                        <div className="bg-green-50 p-4 rounded-lg border border-green-200">
          <div className="text-lg font-bold text-green-600">{zReportData.stockInTransactions}</div>
          <div className="text-sm text-green-600">Stock In Count</div>
                </div>
                <div className="bg-purple-50 p-4 rounded-lg border border-purple-200">
                  <div className="text-lg font-bold text-purple-600">{zReportData.stockOutTransactions}</div>
                  <div className="text-sm text-purple-600">Stock Out Count</div>
                </div>
              </div>

              {/* Transactions Table */}
              <div>
                <h3 className="text-lg font-medium text-secondary-900 mb-4">
                  All Transactions for {new Date(selectedDate).toLocaleDateString()}
                </h3>
                {zReportData.transactions.length === 0 ? (
                  <div className="text-center py-8">
                    <p className="text-secondary-500">No transactions found for this date.</p>
                    <p className="text-sm text-secondary-400 mt-2">Try selecting a different date or check if any stock transactions occurred on this day.</p>
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-secondary-200">
                        <thead className="bg-secondary-50">
                          <tr>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Time</th>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Item</th>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Type</th>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Quantity</th>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Reason</th>
                            <th className="px-3 sm:px-4 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-secondary-200">
                          {(showAllZReportTransactions ? zReportData.transactions : zReportData.transactions.slice(0, 8)).map((transaction: any) => (
                            <tr key={transaction.id} className="hover:bg-secondary-50">
                              <td className="px-3 sm:px-4 py-4 text-sm text-secondary-900">
                                <div className="flex flex-col">
                                  <span className="font-medium">{new Date(transaction.createdAt).toLocaleDateString()}</span>
                                  <span className="text-xs text-secondary-500">{new Date(transaction.createdAt).toLocaleTimeString()}</span>
                                </div>
                              </td>
                              <td className="px-3 sm:px-4 py-4 text-sm font-medium text-secondary-900">
                                <div className="max-w-xs truncate" title={transaction.itemName}>
                                  {transaction.itemName}
                                </div>
                              </td>
                              <td className="px-3 sm:px-4 py-4 text-sm">
                                <span className={`px-3 py-1 text-xs font-medium rounded-full ${
                                  transaction.type === TransactionType.STOCK_IN 
                                    ? 'bg-green-100 text-green-800'
                                    : 'bg-red-100 text-red-800'
                                }`}>
                                  {formatTransactionType(transaction.type)}
                                </span>
                              </td>
                              <td className="px-3 sm:px-4 py-4 text-sm text-secondary-900">
                                <span className={`font-medium ${transaction.type === TransactionType.STOCK_OUT ? 'text-red-600' : 'text-green-600'}`}>
                                  {transaction.type === TransactionType.STOCK_OUT ? '-' : '+'}{transaction.quantity}
                                </span>
                              </td>
                              <td className="px-3 sm:px-4 py-4 text-sm text-secondary-900">
                                <div className="max-w-xs">
                                  {transaction.reason || '-'}
                                </div>
                              </td>
                              <td className="px-3 sm:px-4 py-4 text-sm">
                                <button
                                  className="text-primary-600 hover:text-primary-900 hover:bg-primary-50 px-2 py-1 rounded text-sm font-medium transition-colors duration-200"
                                  onClick={() => handleEditTransaction(transaction)}
                                >
                                  Edit
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {zReportData.transactions.length > 8 && (
                      <div className="text-center pt-4">
                        <button
                          className="text-primary-600 hover:underline text-sm font-medium"
                          onClick={() => setShowAllZReportTransactions(v => !v)}
                        >
                          {showAllZReportTransactions ? 'Show Less' : `Show ${zReportData.transactions.length - 8} More Transactions`}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-8">
              <p className="text-secondary-500">Failed to load report data.</p>
              <Button variant="secondary" onClick={loadZReport} className="mt-2">
                Retry
              </Button>
            </div>
          )}
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Low Stock Warning */}
        <Card title="Recent Low Stock Warnings">
          <div className="space-y-3">
            {lowStockItems.length === 0 ? (
              <p className="text-secondary-500 text-center py-4">No low stock items</p>
            ) : (
              <>
                {(showAllLowStock ? lowStockItems : lowStockItems.slice(0, 8)).map((item) => (
                  <div key={item.id} className="flex items-center justify-between p-3 bg-red-50 rounded-lg border-l-4 border-red-400">
                    <div className="flex items-center">
                      <ExclamationTriangleIcon />
                      <div className="ml-3">
                        <p className="text-sm font-medium text-red-800">{item.name}</p>
                        <p className="text-sm text-red-600">
                          {item.quantity} {item.unit} remaining
                        </p>
                      </div>
                    </div>
                    <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                      item.status === 'OUT_OF_STOCK' 
                        ? 'bg-red-100 text-red-800'
                        : 'bg-yellow-100 text-yellow-800'
                    }`}>
                      {item.status === 'OUT_OF_STOCK' ? 'Out of Stock' : 'Low Stock'}
                    </span>
                  </div>
                ))}
                {lowStockItems.length > 8 && (
                  <div className="text-center pt-2">
                    <button
                      className="text-primary-600 hover:underline text-sm font-medium"
                      onClick={() => setShowAllLowStock(v => !v)}
                    >
                      {showAllLowStock ? 'Show Less' : `Show ${lowStockItems.length - 8} More`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </Card>

        {/* Fastest Selling Items */}
        <Card title="Fastest Selling Items">
          <div className="mb-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-secondary-50 rounded-lg p-3 border border-secondary-200 shadow-sm">
              <div className="flex items-center gap-2">
                <ArrowTrendingUpIcon className="w-5 h-5 text-green-500" />
                <span className="text-sm font-semibold text-secondary-800">Period:</span>
              </div>
              <select
                className="border border-secondary-300 rounded-lg px-3 py-1.5 text-sm focus:ring-2 focus:ring-primary-200 focus:border-primary-400 transition w-full sm:w-auto"
                value={fastestSellingPeriod}
                onChange={e => setFastestSellingPeriod(e.target.value as any)}
              >
                <option value="day">Today</option>
                <option value="week">This Week</option>
                <option value="month">This Month</option>
                <option value="year">This Year</option>
                <option value="custom">Custom</option>
              </select>
              {fastestSellingPeriod === 'custom' && (
                <div className="flex items-center gap-2 bg-white rounded px-2 py-1 border border-secondary-200">
                  <input
                    type="date"
                    className="border border-secondary-300 rounded px-2 py-1 text-sm focus:ring-1 focus:ring-primary-200 focus:border-primary-400 transition"
                    value={customFastestSellingStart}
                    onChange={e => setCustomFastestSellingStart(e.target.value)}
                    placeholder="Start date"
                  />
                  <span className="mx-1 text-secondary-500">to</span>
                  <input
                    type="date"
                    className="border border-secondary-300 rounded px-2 py-1 text-sm focus:ring-1 focus:ring-primary-200 focus:border-primary-400 transition"
                    value={customFastestSellingEnd}
                    onChange={e => setCustomFastestSellingEnd(e.target.value)}
                    placeholder="End date"
                  />
                </div>
              )}
            </div>
            <div className="border-t border-secondary-100 my-3" />
          </div>
          <div className="space-y-3">
            {fastestSellingItems.length === 0 ? (
              <p className="text-secondary-500 text-center py-4">No sales data available</p>
            ) : (
              <>
                {(showAllFastestSelling ? fastestSellingItems : fastestSellingItems.slice(0, 8)).map((item, index) => (
                  <div key={item.id} className="flex items-center justify-between p-3 bg-gradient-to-r from-green-50 to-green-100 rounded-lg shadow-sm border border-green-100 hover:shadow-md transition">
                    <div className="flex items-center">
                      <div className="flex-shrink-0 w-8 h-8 bg-green-600 text-white rounded-full flex items-center justify-center text-base font-bold shadow">
                        {index + 1}
                      </div>
                      <div className="ml-3">
                        <p className="text-sm font-semibold text-green-900 truncate max-w-xs" title={item.name}>{item.name}</p>
                        <p className="text-xs text-green-700">
                          {item.quantity} {item.unit} in stock
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center text-green-700 gap-1">
                      <span className="w-4 h-4 flex items-center justify-center"><ArrowTrendingUpIcon /></span>
                      <span className="ml-1 text-sm font-semibold">{item.salesCount} sold</span>
                    </div>
                  </div>
                ))}
                {fastestSellingItems.length > 8 && (
                  <div className="text-center pt-2">
                    <button
                      className="text-primary-600 hover:underline text-sm font-medium"
                      onClick={() => setShowAllFastestSelling(v => !v)}
                    >
                      {showAllFastestSelling ? 'Show Less' : `Show ${fastestSellingItems.length - 8} More`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </Card>
      </div>

      {/* Recent Transactions */}
      <Card title="Recent Transactions">
        <div className="space-y-3">
          {recentTransactions.length === 0 ? (
            <p className="text-secondary-500 text-center py-4">No recent transactions</p>
          ) : (
            <>
              {(showAllRecentTransactions ? recentTransactions : recentTransactions.slice(0, 5)).map((transaction) => (
                <div key={transaction.id} className="flex items-center justify-between p-3 bg-secondary-50 rounded-lg border-l-4 border-secondary-300">
                  <div className="flex items-center">
                    <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium text-white ${
                      transaction.type === TransactionType.STOCK_IN 
                        ? 'bg-green-600' 
                        : transaction.type === TransactionType.STOCK_OUT
                        ? 'bg-red-600'
                        : 'bg-green-600'
                    }`}>
                      {transaction.type === TransactionType.STOCK_IN ? '+' : 
                       transaction.type === TransactionType.STOCK_OUT ? '-' : '~'}
                    </div>
                    <div className="ml-3">
                      <p className="text-sm font-medium text-secondary-900">
                        {transaction.type === TransactionType.STOCK_IN ? 'Stock In' : 
                         transaction.type === TransactionType.STOCK_OUT ? 'Stock Out' : 
                         'Adjustment'}
                      </p>
                      <p className="text-sm text-secondary-600">
                        {transaction.quantity} units • {new Date(transaction.createdAt).toLocaleString()}
                      </p>
                      {transaction.reason && (
                        <p className="text-xs text-secondary-500 mt-1">
                          Reason: {transaction.reason}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                      transaction.type === TransactionType.STOCK_IN 
                        ? 'bg-green-100 text-green-800'
                        : transaction.type === TransactionType.STOCK_OUT
                        ? 'bg-red-100 text-red-800'
                        : 'bg-green-100 text-green-800'
                    }`}>
                      {transaction.type.replace('_', ' ')}
                    </span>
                  </div>
                </div>
              ))}
              {recentTransactions.length > 5 && (
                <div className="text-center pt-2">
                  <button
                    className="text-primary-600 hover:underline text-sm font-medium"
                    onClick={() => setShowAllRecentTransactions(v => !v)}
                  >
                    {showAllRecentTransactions ? 'Show Less' : `Show ${recentTransactions.length - 5} More`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {/* Daily Transactions Chart */}
      <Card title="Monthly Stock Demand & Transactions (Last 30 Days)">
        <div className="h-80">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dailyTransactions} margin={{ top: 20, right: 30, left: 20, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis 
                dataKey="date" 
                tick={{ fontSize: 12 }}
                tickFormatter={(value) => new Date(value).toLocaleDateString()}
              />
              <YAxis />
              <Tooltip 
                labelFormatter={(value) => new Date(value).toLocaleDateString()}
              />
              <Bar dataKey="totalStockIn" fill="#10b981" name="Stock In" />
              <Bar dataKey="totalStockOut" fill="#ef4444" name="Demand/Orders" />
            </BarChart>
          </ResponsiveContainer>
        </div>
        
        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="text-center">
            <div className="text-lg font-bold text-green-600">
              {dailyTransactions.reduce((sum, day) => sum + day.totalStockIn, 0)}
            </div>
            <div className="text-sm text-secondary-600">Total Stock In</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-red-600">
              {dailyTransactions.reduce((sum, day) => sum + day.totalStockOut, 0)}
            </div>
            <div className="text-sm text-secondary-600">Total Demand/Orders</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-green-600">
              {dailyTransactions.reduce((sum, day) => sum + day.stockInCount, 0)}
            </div>
            <div className="text-sm text-secondary-600">Restock Events</div>
          </div>
          <div className="text-center">
            <div className="text-lg font-bold text-purple-600">
              {dailyTransactions.reduce((sum, day) => sum + day.stockOutCount, 0)}
            </div>
            <div className="text-sm text-secondary-600">Order Events</div>
          </div>
        </div>
      </Card>

      {/* Edit Transaction Modal */}
      <Modal
        isOpen={showEditTransactionModal}
        onClose={() => {
          setShowEditTransactionModal(false);
          resetTransactionForm();
        }}
        title={`Edit Transaction - ${editingTransaction?.type ? formatTransactionType(editingTransaction.type) : 'Transaction'}`}
      >
        <form onSubmit={handleUpdateTransaction} className="space-y-4">
          <div className="text-sm text-secondary-600 mb-2">
            Transaction Type: {editingTransaction && formatTransactionType(editingTransaction.type)}
          </div>
          
          <Input
            label="Quantity"
            type="number"
            value={transactionFormData.quantity}
            onChange={(value) => setTransactionFormData(prev => ({ ...prev, quantity: value }))}
            placeholder="Enter quantity"
            error={transactionFormErrors.quantity}
            required
          />

          <Input
            label="Reason"
            value={transactionFormData.reason}
            onChange={(value) => setTransactionFormData(prev => ({ ...prev, reason: value }))}
            placeholder="Enter reason"
            error={transactionFormErrors.reason}
            required
          />

          <Input
            label="Date & Time"
            type="datetime-local"
            value={transactionFormData.date}
            onChange={(value) => setTransactionFormData(prev => ({ ...prev, date: value }))}
            placeholder="Select date and time"
            error={transactionFormErrors.date}
            required
          />

          <div className="flex justify-end space-x-3 pt-4">
            <Button variant="secondary" onClick={() => {
              setShowEditTransactionModal(false);
              resetTransactionForm();
            }}>
              Cancel
            </Button>
            <Button type="submit" isLoading={isSubmitting}>
              Update Transaction
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default DashboardPage;
