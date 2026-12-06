import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { StockItem, StockItemUnit, StockTransaction, TransactionType } from './types';
import { firebaseStockService, firebaseTransactionService, firebaseAuthService } from './services/firebaseService';
import { 
  Button, 
  Input, 
  Select, 
  Modal, 
  Card, 
  Spinner, 
  useDebounce,
  EditIcon, 
  SearchIcon, 
  SortAscIcon, 
  SortDescIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ClockIcon,
  TrashIcon
} from './components';
import { useAuth } from './App';
import { UserRole } from './types';

type SortField = 'name' | 'quantity' | 'unit' | 'lastUpdated' | 'timeInStock' | 'status';
type SortDirection = 'asc' | 'desc';

// Memoized sorting function to avoid recreating on every render
const sortItems = (items: StockItem[], sortField: SortField, sortDirection: SortDirection): StockItem[] => {
  return [...items].sort((a, b) => {
    let aValue: any = a[sortField];
    let bValue: any = b[sortField];

    // Handle date sorting
    if (sortField === 'lastUpdated') {
      aValue = new Date(aValue).getTime();
      bValue = new Date(bValue).getTime();
    }

    // Handle time in stock sorting
    if (sortField === 'timeInStock') {
      const aCreated = new Date(a.createdAt || a.lastUpdated);
      const bCreated = new Date(b.createdAt || b.lastUpdated);
      const now = new Date();
      
      // Handle invalid dates
      if (isNaN(aCreated.getTime())) {
        aValue = 0;
      } else {
        aValue = Math.ceil(Math.abs(now.getTime() - aCreated.getTime()) / (1000 * 60 * 60 * 24));
      }
      
      if (isNaN(bCreated.getTime())) {
        bValue = 0;
      } else {
        bValue = Math.ceil(Math.abs(now.getTime() - bCreated.getTime()) / (1000 * 60 * 60 * 24));
      }
    }

    // Handle status sorting
    if (sortField === 'status') {
      // Define status priority for sorting (IN_STOCK = 1, LOW_STOCK = 2, OUT_OF_STOCK = 3)
      const statusPriority = { 'IN_STOCK': 1, 'LOW_STOCK': 2, 'OUT_OF_STOCK': 3 };
      aValue = statusPriority[aValue as keyof typeof statusPriority] || 4;
      bValue = statusPriority[bValue as keyof typeof statusPriority] || 4;
    }

    // Handle string sorting
    if (typeof aValue === 'string') {
      aValue = aValue.toLowerCase();
      bValue = bValue.toLowerCase();
    }

    if (aValue < bValue) return sortDirection === 'asc' ? -1 : 1;
    if (aValue > bValue) return sortDirection === 'asc' ? 1 : -1;
    return 0;
  });
};

// Memoized filtering function
const filterItems = (items: StockItem[], searchTerm: string, statusFilter: string): StockItem[] => {
  return items.filter(item => {
    // Search filter
    const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.unit.toLowerCase().includes(searchTerm.toLowerCase());
    
    // Status filter
    const matchesStatus = statusFilter === 'ALL' || item.status === statusFilter;
    
    return matchesSearch && matchesStatus;
  });
};

const StockPage: React.FC = () => {
  const { currentUser } = useAuth();
  const [items, setItems] = useState<StockItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  
  // Role-based access control
  const canAddItems = [UserRole.ADMIN, UserRole.USER].includes(currentUser?.role || UserRole.VIEWER);
  const canEditItems = [UserRole.ADMIN, UserRole.USER].includes(currentUser?.role || UserRole.VIEWER);
  const canStockIn = [UserRole.ADMIN, UserRole.USER, UserRole.STOCKIN].includes(currentUser?.role || UserRole.VIEWER);
  const canStockOut = [UserRole.ADMIN, UserRole.USER, UserRole.STOCKOUT].includes(currentUser?.role || UserRole.VIEWER);
  const canViewTransactions = [UserRole.ADMIN, UserRole.USER].includes(currentUser?.role || UserRole.VIEWER);
  
  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showStockInModal, setShowStockInModal] = useState(false);
  const [showStockOutModal, setShowStockOutModal] = useState(false);
  const [showTransactionModal, setShowTransactionModal] = useState(false);
  const [editingItem, setEditingItem] = useState<StockItem | null>(null);
  const [selectedItem, setSelectedItem] = useState<StockItem | null>(null);
  const [transactions, setTransactions] = useState<StockTransaction[]>([]);
  const [userMap, setUserMap] = useState<Record<string, string>>({});
  
  // Form states
  const [formData, setFormData] = useState({
    name: '',
    quantity: '',
    unit: '',
    packingPerUnit: ''
  });
  
  const [stockFormData, setStockFormData] = useState({
    quantity: '',
    reason: '',
    date: ''
  });
  
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [stockFormErrors, setStockFormErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const debouncedSearchTerm = useDebounce(searchTerm, 300);

  // Add state for unit hierarchy fields in the add/edit modal
  const [unitHierarchyForm, setUnitHierarchyForm] = useState({
    carton: '',
    box: '',
    piece: '1'
  });

  const [isDeleting, setIsDeleting] = useState(false);
  const [itemToDelete, setItemToDelete] = useState<StockItem | null>(null);

  // Transaction editing states
  const [showEditTransactionModal, setShowEditTransactionModal] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<StockTransaction | null>(null);
  const [transactionFormData, setTransactionFormData] = useState({
    quantity: '',
    reason: '',
    date: ''
  });
  const [transactionFormErrors, setTransactionFormErrors] = useState<Record<string, string>>({});

  // Transaction deletion states
  const [isDeletingTransaction, setIsDeletingTransaction] = useState(false);
  const [showDeleteTransactionModal, setShowDeleteTransactionModal] = useState(false);
  const [transactionToDelete, setTransactionToDelete] = useState<StockTransaction | null>(null);

  // Combined edit states
  const [showCombinedEditModal, setShowCombinedEditModal] = useState(false);
  const [editMode, setEditMode] = useState<'details' | 'quantity'>('details');
  const [quantityEditData, setQuantityEditData] = useState({
    quantity: '',
    reason: ''
  });
  const [quantityEditErrors, setQuantityEditErrors] = useState<Record<string, string>>({});
  const [isUpdatingQuantity, setIsUpdatingQuantity] = useState(false);

  // Consumption data for all items
  const [itemsConsumptionData, setItemsConsumptionData] = useState<Record<string, {
    originalTotalQuantity: number;
    totalConsumed: number;
    remaining: number;
    consumptionPercentage: number;
  }>>({});

  // Memoized filtered and sorted items - this is the key optimization!
  const filteredItems = useMemo(() => {
    const filtered = filterItems(items, debouncedSearchTerm, statusFilter);
    return sortItems(filtered, sortField, sortDirection);
  }, [items, debouncedSearchTerm, sortField, sortDirection, statusFilter]);

  // Load stock items
  const loadItems = useCallback(async () => {
    try {
      setIsLoading(true);
      const stockItems = await firebaseStockService.getAllItems();
      setItems(stockItems);
      
      // Load consumption data for all items
      await loadConsumptionData(stockItems);
    } catch (error) {
      console.error('Failed to load stock items:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load consumption data for all items (optimized to use cached data)
  const loadConsumptionData = useCallback(async (stockItems: StockItem[]) => {
    try {
      const consumptionData: Record<string, {
        originalTotalQuantity: number;
        totalConsumed: number;
        remaining: number;
        consumptionPercentage: number;
      }> = {};

      // Get all transactions from cache (single call)
      const allTransactions = await firebaseTransactionService.getTransactions();
      
      // Group transactions by item ID for faster lookup
      const transactionsByItem: Record<string, StockTransaction[]> = {};
      allTransactions.forEach(transaction => {
        if (!transactionsByItem[transaction.stockItemId]) {
          transactionsByItem[transaction.stockItemId] = [];
        }
        transactionsByItem[transaction.stockItemId].push(transaction);
      });

      // Calculate consumption data for each item using cached data
      stockItems.forEach(item => {
        try {
          const itemTransactions = transactionsByItem[item.id] || [];
          const consumption = firebaseStockService.calculateConsumptionFromData(item, itemTransactions);
          consumptionData[item.id] = {
            originalTotalQuantity: consumption.originalTotalQuantity,
            totalConsumed: consumption.totalConsumed,
            remaining: consumption.remaining,
            consumptionPercentage: consumption.consumptionPercentage
          };
        } catch (error) {
          console.error(`Failed to calculate consumption data for item ${item.id}:`, error);
          consumptionData[item.id] = {
            originalTotalQuantity: item.quantity,
            totalConsumed: 0,
            remaining: item.quantity,
            consumptionPercentage: 0
          };
        }
      });

      setItemsConsumptionData(consumptionData);
    } catch (error) {
      console.error('Failed to load consumption data:', error);
    }
  }, []);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  // Handle sorting - memoized to prevent unnecessary re-renders
  const handleSort = useCallback((field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  }, [sortField, sortDirection]);

  // Validate stock form - memoized
  const validateStockForm = useCallback(() => {
    const errors: Record<string, string> = {};
    
    if (!stockFormData.quantity || parseFloat(stockFormData.quantity) <= 0) {
      errors.quantity = 'Quantity must be greater than 0';
    }
    
    if (!stockFormData.reason.trim()) {
      errors.reason = 'Reason is required';
    }
    
    setStockFormErrors(errors);
    return Object.keys(errors).length === 0;
  }, [stockFormData]);

  // Reset stock form - memoized
  const resetStockForm = useCallback(() => {
    setStockFormData({
      quantity: '',
      reason: '',
      date: ''
    });
    setStockFormErrors({});
  }, []);

  // Stock In/Out handlers - optimized to batch state updates
  const handleStockIn = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStockForm() || !selectedItem || !currentUser) return;

    try {
      setIsSubmitting(true);
      const updatedItem = await firebaseStockService.stockIn(
        selectedItem.id,
        parseFloat(stockFormData.quantity),
        stockFormData.reason,
        currentUser.id,
        stockFormData.date ? new Date(stockFormData.date) : undefined
      );

      // Batch state updates to reduce re-renders
      setItems(prevItems => 
        prevItems.map(item => 
          item.id === updatedItem.id ? updatedItem : item
        )
      );

      // Refresh consumption data for the updated item
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      const consumption = firebaseStockService.calculateConsumptionFromData(updatedItem, itemTransactions);
      setItemsConsumptionData(prev => ({
        ...prev,
        [selectedItem.id]: {
          originalTotalQuantity: consumption.originalTotalQuantity,
          totalConsumed: consumption.totalConsumed,
          remaining: consumption.remaining,
          consumptionPercentage: consumption.consumptionPercentage
        }
      }));

      resetStockForm();
      setShowStockInModal(false);
      setSelectedItem(null);
    } catch (error) {
      console.error('Failed to stock in:', error);
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, currentUser, stockFormData, validateStockForm, resetStockForm]);

  // Stock Out handler - optimized
  const handleStockOut = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStockForm() || !selectedItem || !currentUser) return;

    try {
      setIsSubmitting(true);
      const updatedItem = await firebaseStockService.stockOut(
        selectedItem.id,
        parseFloat(stockFormData.quantity),
        stockFormData.reason,
        currentUser.id,
        stockFormData.date ? new Date(stockFormData.date) : undefined
      );

      // Batch state updates
      setItems(prevItems => 
        prevItems.map(item => 
          item.id === updatedItem.id ? updatedItem : item
        )
      );

      // Refresh consumption data
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      const consumption = firebaseStockService.calculateConsumptionFromData(updatedItem, itemTransactions);
      setItemsConsumptionData(prev => ({
        ...prev,
        [selectedItem.id]: {
          originalTotalQuantity: consumption.originalTotalQuantity,
          totalConsumed: consumption.totalConsumed,
          remaining: consumption.remaining,
          consumptionPercentage: consumption.consumptionPercentage
        }
      }));

      resetStockForm();
      setShowStockOutModal(false);
      setSelectedItem(null);
    } catch (error) {
      console.error('Failed to stock out:', error);
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, currentUser, stockFormData, validateStockForm, resetStockForm]);

  // Fetch user map - memoized
  const fetchUserMap = useCallback(async () => {
    try {
      const users = await firebaseAuthService.getAllUsers();
      const userMap: Record<string, string> = {};
      users.forEach(user => {
        userMap[user.id] = user.username;
      });
      setUserMap(userMap);
    } catch (error) {
      console.error('Failed to fetch user map:', error);
    }
  }, []);

  // View transactions handler - memoized
  const handleViewTransactions = useCallback(async (item: StockItem) => {
    try {
      const itemTransactions = await firebaseTransactionService.getTransactions(item.id);
      setTransactions(itemTransactions);
      setSelectedItem(item);
      setShowTransactionModal(true);
      
      // Fetch user map if not already loaded
      if (Object.keys(userMap).length === 0) {
        await fetchUserMap();
      }
    } catch (error) {
      console.error('Failed to load transactions:', error);
    }
  }, [userMap, fetchUserMap]);

  // Reset form - memoized
  const resetForm = useCallback(() => {
    setFormData({
      name: '',
      quantity: '',
      unit: '',
      packingPerUnit: ''
    });
    setFormErrors({});
    setUnitHierarchyForm({
      carton: '',
      box: '',
      piece: '1'
    });
  }, []);

  // Validate form - memoized
  const validateForm = useCallback(() => {
    const errors: Record<string, string> = {};
    
    if (!formData.name.trim()) {
      errors.name = 'Name is required';
    }
    
    if (!formData.quantity || parseFloat(formData.quantity) <= 0) {
      errors.quantity = 'Quantity must be greater than 0';
    }
    
    if (!formData.unit) {
      errors.unit = 'Unit is required';
    }
    
    if (!formData.packingPerUnit || parseFloat(formData.packingPerUnit) <= 0) {
      errors.packingPerUnit = 'Packing per unit must be greater than 0';
    }
    
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  }, [formData]);

  // Form handling
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;

    setIsSubmitting(true);
    try {
      const unitHierarchy = (unitHierarchyForm.carton || unitHierarchyForm.box)
        ? [
            unitHierarchyForm.carton ? { name: 'carton', size: Number(unitHierarchyForm.carton) } : undefined,
            unitHierarchyForm.box ? { name: 'box', size: Number(unitHierarchyForm.box) } : undefined,
            { name: 'piece', size: 1 }
          ].filter(Boolean)
        : undefined;
      if (editingItem) {
        // Update existing item
        const updatedItem = await firebaseStockService.updateItem(editingItem.id, {
          name: formData.name.trim(),
          quantity: Number(formData.quantity),
          unit: formData.unit as StockItemUnit,
          packingPerUnit: Number(formData.packingPerUnit),
          unitHierarchy
        }, currentUser?.id);
        
        // Update local state
        setItems(prev => prev.map(item => 
          item.id === editingItem.id ? updatedItem : item
        ));
        


        // Refresh consumption data for the updated item
        const itemTransactions = await firebaseTransactionService.getTransactions(editingItem.id);
        const consumption = firebaseStockService.calculateConsumptionFromData(updatedItem, itemTransactions);
        setItemsConsumptionData(prev => ({
          ...prev,
          [editingItem.id]: {
            originalTotalQuantity: consumption.originalTotalQuantity,
            totalConsumed: consumption.totalConsumed,
            remaining: consumption.remaining,
            consumptionPercentage: consumption.consumptionPercentage
          }
        }));
        
        setShowEditModal(false);
      } else {
        // Create new item
        const newItem = await firebaseStockService.createItem({
          name: formData.name.trim(),
          quantity: Number(formData.quantity),
          unit: formData.unit as StockItemUnit,
          packingPerUnit: Number(formData.packingPerUnit),
          unitHierarchy
        });
        
        // Update local state
        setItems(prev => [...prev, newItem]);
        


        // Initialize consumption data for the new item (no transactions yet)
        setItemsConsumptionData(prev => ({
          ...prev,
          [newItem.id]: {
            originalTotalQuantity: newItem.quantity,
            totalConsumed: 0,
            remaining: newItem.quantity,
            consumptionPercentage: 0
          }
        }));
        
        setShowAddModal(false);
      }
      resetForm();
      setUnitHierarchyForm({ carton: '', box: '', piece: '1' });
    } catch (error) {
      console.error('Failed to save item:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  // New handler specifically for editing initial quantity (doesn't affect current quantity)
  const handleUpdateInitialQuantity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm() || !selectedItem || !currentUser) return;

    setIsSubmitting(true);
    try {
      const unitHierarchy = (unitHierarchyForm.carton || unitHierarchyForm.box)
        ? [
            unitHierarchyForm.carton ? { name: 'carton', size: Number(unitHierarchyForm.carton) } : undefined,
            unitHierarchyForm.box ? { name: 'box', size: Number(unitHierarchyForm.box) } : undefined,
            { name: 'piece', size: 1 }
          ].filter(Boolean)
        : undefined;

      // Update item details but keep the current quantity unchanged
      const updatedItem = await firebaseStockService.updateItem(selectedItem.id, {
        name: formData.name.trim(),
        // Keep the current quantity, only update other fields
        quantity: selectedItem.quantity,
        unit: formData.unit as StockItemUnit,
        packingPerUnit: Number(formData.packingPerUnit),
        unitHierarchy
      }, currentUser?.id);
      
      // Update local state
      setItems(prev => prev.map(item => 
        item.id === selectedItem.id ? updatedItem : item
      ));
      
      // Get current transactions to calculate new consumption data
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      
      // Calculate new consumption data with the new initial quantity
      const newInitialQuantity = Number(formData.quantity);
      const stockInTransactions = itemTransactions.filter(t => t.type === TransactionType.STOCK_IN);
      const stockOutTransactions = itemTransactions.filter(t => t.type === TransactionType.STOCK_OUT);
      
      // Calculate total consumed from stock-out transactions
      const totalConsumed = stockOutTransactions.reduce((sum, t) => sum + t.quantity, 0);
      
      // Calculate new original total quantity (new initial + all stock-ins)
      const totalStockIn = stockInTransactions.reduce((sum, t) => sum + t.quantity, 0);
      const newOriginalTotalQuantity = newInitialQuantity + totalStockIn;
      
      // Calculate new consumption percentage
      const newConsumptionPercentage = newOriginalTotalQuantity > 0 ? ((totalConsumed / newOriginalTotalQuantity) * 100) : 0;
      
      // Update consumption data with the new initial quantity
      setItemsConsumptionData(prev => ({
        ...prev,
        [selectedItem.id]: {
          originalTotalQuantity: newOriginalTotalQuantity,
          totalConsumed: totalConsumed,
          remaining: selectedItem.quantity,
          consumptionPercentage: newConsumptionPercentage
        }
      }));
      
      setShowCombinedEditModal(false);
      resetForm();
      setUnitHierarchyForm({ carton: '', box: '', piece: '1' });
    } catch (error) {
      console.error('Failed to update initial quantity:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEdit = (item: StockItem) => {
    setEditingItem(item);
    setSelectedItem(item);
    
    // Get the initial quantity from consumption data, fallback to current quantity if not available
    const consumption = itemsConsumptionData[item.id];
    const initialQuantity = consumption?.originalTotalQuantity || item.quantity;
    
    setFormData({
      name: item.name,
      quantity: initialQuantity.toString(),
      unit: item.unit,
      packingPerUnit: item.packingPerUnit.toString()
    });
    setUnitHierarchyForm({
      carton: item.unitHierarchy?.find(u => u.name === 'carton')?.size?.toString() || '',
      box: item.unitHierarchy?.find(u => u.name === 'box')?.size?.toString() || '',
      piece: item.unitHierarchy?.find(u => u.name === 'piece')?.size?.toString() || '1'
    });
    setEditMode('details');
    setShowCombinedEditModal(true);
  };

  const handleCloseModal = () => {
    setShowAddModal(false);
    setShowEditModal(false);
    setShowStockInModal(false);
    setShowStockOutModal(false);
    setShowTransactionModal(false);
    setShowEditTransactionModal(false);
    setShowDeleteTransactionModal(false);
    setShowCombinedEditModal(false);
    // Clear potentially stale selection/edit states to avoid wrong modal titles/actions
    setEditingItem(null);
    setSelectedItem(null);
    resetForm();
    resetStockForm();
    resetTransactionForm();
    resetQuantityEditForm();
    setTransactionToDelete(null);
  };

  // Status badge styling
  const getStatusBadge = (status: string) => {
    const baseClasses = 'px-2 py-1 text-xs font-medium rounded-full';
    switch (status) {
      case 'IN_STOCK':
        return `${baseClasses} bg-green-100 text-green-800`;
      case 'LOW_STOCK':
        return `${baseClasses} bg-yellow-100 text-yellow-800`;
      case 'OUT_OF_STOCK':
        return `${baseClasses} bg-red-100 text-red-800`;
      default:
        return `${baseClasses} bg-secondary-100 text-secondary-800`;
    }
  };

  const formatStatus = (status: string) => {
    return status.replace('_', ' ').toLowerCase().replace(/\b\w/g, l => l.toUpperCase());
  };

  const formatTransactionType = (type: TransactionType) => {
    return type.replace('_', ' ').toLowerCase().replace(/\b\w/g, l => l.toUpperCase());
  };

  // Function to calculate time in stock
  const getTimeInStock = (createdAt: string, lastUpdated: string): { days: number; text: string } => {
    try {
      const created = new Date(createdAt);
      const updated = new Date(lastUpdated);
      const now = new Date();
      
      // Handle invalid dates
      if (isNaN(created.getTime()) || isNaN(updated.getTime())) {
        return { days: 0, text: 'Unknown' };
      }
      
      const days = Math.ceil(Math.abs(now.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));
      
      if (days === 0) {
        return { days: 0, text: 'Today' };
      } else if (days === 1) {
        return { days: 1, text: '1 day' };
      } else if (days < 7) {
        return { days, text: `${days} days` };
      } else if (days < 30) {
        const weeks = Math.floor(days / 7);
        return { days, text: `${weeks} week${weeks > 1 ? 's' : ''}` };
      } else if (days < 365) {
        const months = Math.floor(days / 30);
        return { days, text: `${months} month${months > 1 ? 's' : ''}` };
      } else {
        const years = Math.floor(days / 365);
        return { days, text: `${years} year${years > 1 ? 's' : ''}` };
      }
    } catch (error) {
      console.error('Error in getTimeInStock:', error);
      return { days: 0, text: 'Unknown' };
    }
  };

  // Function to get color for time in stock
  const getTimeInStockColor = (days: number, allItems: StockItem[]): string => {
    try {
      if (!allItems || !Array.isArray(allItems) || allItems.length === 0) {
        return 'text-secondary-500';
      }
      
      const sortedDays = allItems
        .map(item => {
          try {
            const created = new Date(item.createdAt || item.lastUpdated);
            const now = new Date();
            return isNaN(created.getTime()) ? 0 : Math.ceil(Math.abs(now.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));
          } catch {
            return 0;
          }
        })
        .sort((a, b) => a - b);
      
      const percentile25 = sortedDays[Math.floor(sortedDays.length * 0.25)];
      const percentile75 = sortedDays[Math.floor(sortedDays.length * 0.75)];
      
      if (days <= percentile25) return 'text-green-600';
      if (days >= percentile75) return 'text-red-600';
      return 'text-yellow-600';
    } catch (error) {
      console.error('Error in getTimeInStockColor:', error);
      return 'text-secondary-500';
    }
  };

  // Function to get status counts
  const getStatusCounts = () => {
    try {
      if (!items || !Array.isArray(items)) {
        return { ALL: 0, IN_STOCK: 0, LOW_STOCK: 0, OUT_OF_STOCK: 0 };
      }
      
      const counts = {
        ALL: items.length,
        IN_STOCK: items.filter(item => item.status === 'IN_STOCK').length,
        LOW_STOCK: items.filter(item => item.status === 'LOW_STOCK').length,
        OUT_OF_STOCK: items.filter(item => item.status === 'OUT_OF_STOCK').length
      };
      return counts;
    } catch (error) {
      console.error('Error in getStatusCounts:', error);
      return { ALL: 0, IN_STOCK: 0, LOW_STOCK: 0, OUT_OF_STOCK: 0 };
    }
  };

  const unitOptions = Object.values(StockItemUnit).map(unit => ({
    value: unit,
    label: unit
  }));

  // Conversion helpers
  function toPieces(cartons: number, boxes: number, pieces: number, unitHierarchy: Array<{ name: string; size: number }>) {
    try {
      if (!unitHierarchy || !Array.isArray(unitHierarchy)) {
        return (cartons || 0) + (boxes || 0) + (pieces || 0);
      }
      
      const cartonSize = unitHierarchy.find(u => u.name === 'carton')?.size || 0;
      const boxSize = unitHierarchy.find(u => u.name === 'box')?.size || 0;
      return ((cartons || 0) * cartonSize) + ((boxes || 0) * boxSize) + (pieces || 0);
    } catch (error) {
      console.error('Error in toPieces function:', error);
      return (cartons || 0) + (boxes || 0) + (pieces || 0);
    }
  }
  function fromPieces(total: number, unitHierarchy: Array<{ name: string; size: number }>) {
    try {
      if (!unitHierarchy || !Array.isArray(unitHierarchy)) {
        return { cartons: 0, boxes: 0, pieces: total || 0 };
      }
      
      const cartonSize = unitHierarchy.find(u => u.name === 'carton')?.size || 0;
      const boxSize = unitHierarchy.find(u => u.name === 'box')?.size || 0;
      let pieces = total || 0;
      const cartons = cartonSize ? Math.floor(pieces / cartonSize) : 0;
      pieces = cartonSize ? pieces % cartonSize : pieces;
      const boxes = boxSize ? Math.floor(pieces / boxSize) : 0;
      pieces = boxSize ? pieces % boxSize : pieces;
      return { cartons, boxes, pieces };
    } catch (error) {
      console.error('Error in fromPieces function:', error);
      return { cartons: 0, boxes: 0, pieces: total || 0 };
    }
  }

  const handleDeleteItem = async (item: StockItem) => {
    setItemToDelete(item);
  };

  const confirmDeleteItem = async () => {
    if (!itemToDelete) return;
    setIsDeleting(true);
    try {
      await firebaseStockService.deleteItem(itemToDelete.id);
      setItems(prev => prev.filter(i => i.id !== itemToDelete.id));
      setItemToDelete(null);
    } catch (error) {
      console.error('Failed to delete item:', error);
    } finally {
      setIsDeleting(false);
    }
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
    if (!validateTransactionForm() || !editingTransaction || !currentUser) return;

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
        currentUser.id
      );

      // Refresh consumption data for the item using cached data
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      const consumption = firebaseStockService.calculateConsumptionFromData(selectedItem, itemTransactions);
      setItemsConsumptionData(prev => ({
        ...prev,
        [selectedItem.id]: {
          originalTotalQuantity: consumption.originalTotalQuantity,
          totalConsumed: consumption.totalConsumed,
          remaining: consumption.remaining,
          consumptionPercentage: consumption.consumptionPercentage
        }
      }));

      setShowEditTransactionModal(false);
      resetTransactionForm();
    } catch (error) {
      console.error('Failed to update transaction:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Transaction deletion functions
  const handleDeleteTransaction = (transaction: StockTransaction) => {
    // Close the edit modal first
    setShowEditTransactionModal(false);
    // Reset the edit transaction form
    setEditingTransaction(null);
    setTransactionFormData({
      quantity: '',
      reason: '',
      date: ''
    });
    setTransactionFormErrors({});
    
    // Then show the delete confirmation modal
    setTransactionToDelete(transaction);
    setShowDeleteTransactionModal(true);
  };

  const confirmDeleteTransaction = async () => {
    if (!transactionToDelete || !currentUser || !selectedItem) return;
    
    setIsDeletingTransaction(true);
    try {
      // Delete the transaction
      const { stockItemId, type, quantity } = await firebaseTransactionService.deleteTransaction(
        transactionToDelete.id,
        currentUser.id
      );

      // Reverse the effect on stock quantity
      const updatedItem = await firebaseStockService.reverseTransactionEffect(
        stockItemId,
        type,
        quantity,
        currentUser.id
      );

      // Update local state
      setItems(prevItems => 
        prevItems.map(item => 
          item.id === updatedItem.id ? updatedItem : item
        )
      );



      // Refresh transactions
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      setTransactions(itemTransactions);

      // Refresh consumption data
      const consumption = firebaseStockService.calculateConsumptionFromData(updatedItem, itemTransactions);
      setItemsConsumptionData(prev => ({
        ...prev,
        [updatedItem.id]: {
          originalTotalQuantity: consumption.originalTotalQuantity,
          totalConsumed: consumption.totalConsumed,
          remaining: consumption.remaining,
          consumptionPercentage: consumption.consumptionPercentage
        }
      }));

      // Close both modals
      setShowDeleteTransactionModal(false);
      setShowEditTransactionModal(false);
      resetTransactionForm();
      setTransactionToDelete(null);
    } catch (error) {
      console.error('Failed to delete transaction:', error);
    } finally {
      setIsDeletingTransaction(false);
    }
  };

  // Combined edit functions
  const handleEditQuantity = (item: StockItem) => {
    setSelectedItem(item);
    setQuantityEditData({
      quantity: item.quantity.toString(),
      reason: ''
    });
    setQuantityEditErrors({});
    setEditMode('quantity');
    setShowCombinedEditModal(true);
  };

  const resetQuantityEditForm = () => {
    setQuantityEditData({ quantity: '', reason: '' });
    setQuantityEditErrors({});
    setSelectedItem(null);
  };

  const validateQuantityEditForm = () => {
    const errors: Record<string, string> = {};

    if (!quantityEditData.quantity || isNaN(Number(quantityEditData.quantity)) || Number(quantityEditData.quantity) < 0) {
      errors.quantity = 'Valid quantity is required';
    }
    if (!quantityEditData.reason.trim()) {
      errors.reason = 'Reason is required';
    }

    setQuantityEditErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleUpdateQuantity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateQuantityEditForm() || !selectedItem || !currentUser) return;

    setIsUpdatingQuantity(true);
    try {
      const newQuantity = Number(quantityEditData.quantity);
      const oldQuantity = selectedItem.quantity;
      const quantityDifference = newQuantity - oldQuantity;

      // Update the item quantity directly
      const updatedItem = await firebaseStockService.updateItem(selectedItem.id, {
        quantity: newQuantity
      }, currentUser.id);

      // Record an adjustment transaction if there's a difference
      if (quantityDifference !== 0) {
        await firebaseStockService.recordTransaction({
          stockItemId: selectedItem.id,
          type: TransactionType.ADJUSTMENT,
          quantity: Math.abs(quantityDifference),
          previousQuantity: oldQuantity,
          newQuantity: newQuantity,
          reason: quantityEditData.reason.trim(),
          createdBy: currentUser.id
        });
      }

      // Update local state
      setItems(prevItems => 
        prevItems.map(item => 
          item.id === updatedItem.id ? updatedItem : item
        )
      );



      // Refresh consumption data for the updated item
      const itemTransactions = await firebaseTransactionService.getTransactions(selectedItem.id);
      const consumption = firebaseStockService.calculateConsumptionFromData(updatedItem, itemTransactions);
      setItemsConsumptionData(prev => ({
        ...prev,
        [selectedItem.id]: {
          originalTotalQuantity: consumption.originalTotalQuantity,
          totalConsumed: consumption.totalConsumed,
          remaining: consumption.remaining,
          consumptionPercentage: consumption.consumptionPercentage
        }
      }));

      setShowCombinedEditModal(false);
      resetQuantityEditForm();
    } catch (error) {
      console.error('Failed to update quantity:', error);
    } finally {
      setIsUpdatingQuantity(false);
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
      <div className="flex justify-between items-center">
        {canAddItems && (
          <Button onClick={() => {
            // Ensure we are in pure "Add" mode
            setEditingItem(null);
            setSelectedItem(null);
            resetForm();
            setShowAddModal(true);
          }}>
            Add Item
          </Button>
        )}
      </div>

      {/* Search and filters */}
      <Card>
        <div className="space-y-4">
          <div className="flex items-center space-x-4">
            <div className="flex-1 relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <SearchIcon />
              </div>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by name or unit..."
                className="block w-full pl-10 px-3 py-2 border border-secondary-300 rounded-md shadow-sm placeholder-secondary-400 focus:outline-none focus:ring-1 focus:ring-primary-500 focus:border-primary-500"
              />
            </div>
          </div>
          
          {/* Status Filter Buttons */}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setStatusFilter('ALL')}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors duration-200 ${
                statusFilter === 'ALL'
                  ? 'bg-primary-100 text-primary-700'
                  : 'bg-secondary-100 text-secondary-700 hover:bg-secondary-200'
              }`}
            >
              All ({getStatusCounts().ALL})
            </button>
            <button
              onClick={() => setStatusFilter('IN_STOCK')}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors duration-200 ${
                statusFilter === 'IN_STOCK'
                  ? 'bg-green-100 text-green-700'
                  : 'bg-secondary-100 text-secondary-700 hover:bg-secondary-200'
              }`}
            >
              In Stock ({getStatusCounts().IN_STOCK})
            </button>
            <button
              onClick={() => setStatusFilter('LOW_STOCK')}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors duration-200 ${
                statusFilter === 'LOW_STOCK'
                  ? 'bg-yellow-100 text-yellow-700'
                  : 'bg-secondary-100 text-secondary-700 hover:bg-secondary-200'
              }`}
            >
              Low Stock ({getStatusCounts().LOW_STOCK})
            </button>
            <button
              onClick={() => setStatusFilter('OUT_OF_STOCK')}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors duration-200 ${
                statusFilter === 'OUT_OF_STOCK'
                  ? 'bg-red-100 text-red-700'
                  : 'bg-secondary-100 text-secondary-700 hover:bg-secondary-200'
              }`}
            >
              Out of Stock ({getStatusCounts().OUT_OF_STOCK})
            </button>
          </div>
        </div>
      </Card>

      {/* Stock items table */}
      <Card>
        <div className="overflow-x-auto">
          {filteredItems.length === 0 && !isLoading ? (
            <div className="text-center py-8 text-secondary-500">
              No stock items found.
            </div>
          ) : (
            <table className="min-w-full divide-y divide-secondary-200">
              <thead className="bg-secondary-50">
                <tr>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('name')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Name</span>
                      {sortField === 'name' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('quantity')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Quantity</span>
                      {sortField === 'quantity' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('unit')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Unit</span>
                      {sortField === 'unit' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">
                    Packing/Unit
                  </th>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('status')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Status</span>
                      {sortField === 'status' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('lastUpdated')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Last Updated</span>
                      {sortField === 'lastUpdated' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th 
                    className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider cursor-pointer hover:bg-secondary-100"
                    onClick={() => handleSort('timeInStock')}
                  >
                    <div className="flex items-center space-x-1">
                      <span>Time in Stock</span>
                      {sortField === 'timeInStock' && (
                        sortDirection === 'asc' ? <SortAscIcon /> : <SortDescIcon />
                      )}
                    </div>
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">
                    Consumption
                  </th>
                  {(canEditItems || canStockIn || canStockOut || canViewTransactions) && (
                    <th className="px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-secondary-200">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-secondary-50">
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-secondary-900">
                      {item.name}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary-900">
                      {item.unitHierarchy ? (() => { 
                        try {
                          const {cartons, boxes, pieces} = fromPieces(item.quantity || 0, item.unitHierarchy); 
                          return `${cartons} cartons, ${boxes} boxes, ${pieces} pieces`; 
                        } catch (error) {
                          console.error('Error converting quantity:', error);
                          return item.quantity || 0;
                        }
                      })() : (item.quantity || 0)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary-900">
                      {item.unit}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary-900">
                      {item.packingPerUnit}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={getStatusBadge(item.status)}>
                        {formatStatus(item.status)}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary-900">
                      {new Date(item.lastUpdated).toLocaleDateString()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      <span className={getTimeInStockColor(getTimeInStock(item.createdAt || item.lastUpdated, item.lastUpdated).days, items)}>
                        {getTimeInStock(item.createdAt || item.lastUpdated, item.lastUpdated).text}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      {(() => {
                        const consumption = itemsConsumptionData[item.id];
                        if (!consumption || consumption.originalTotalQuantity === 0) {
                          return <span className="text-secondary-500">No data</span>;
                        }
                        return (
                          <div className="flex flex-col">
                            <span className="font-medium">
                              {consumption.remaining} of {consumption.originalTotalQuantity} {item.unit}
                            </span>
                            <span className={`text-xs ${consumption.consumptionPercentage > 80 ? 'text-red-600' : consumption.consumptionPercentage > 50 ? 'text-yellow-600' : 'text-green-600'}`}>
                              {consumption.consumptionPercentage.toFixed(1)}% consumed
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    {(canEditItems || canStockIn || canStockOut || canViewTransactions) && (
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                        <div className="flex items-center space-x-1 sm:space-x-2">
                          {canEditItems && (
                            <button
                              onClick={() => handleEdit(item)}
                              className="p-2 sm:p-1.5 text-primary-600 hover:text-primary-900 hover:bg-primary-50 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center"
                              title="Edit Item"
                            >
                              <EditIcon />
                            </button>
                          )}
                          {canStockIn && (
                            <button
                              onClick={() => {
                                setSelectedItem(item);
                                setShowStockInModal(true);
                              }}
                              className="p-2 sm:p-1.5 text-green-600 hover:text-green-900 hover:bg-green-50 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center"
                              title="Stock In"
                            >
                              <ArrowUpIcon />
                            </button>
                          )}
                          {canStockOut && (
                            <button
                              onClick={() => {
                                setSelectedItem(item);
                                setShowStockOutModal(true);
                              }}
                              className={`p-2 sm:p-1.5 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center ${
                                item.quantity === 0
                                  ? 'text-gray-400 cursor-not-allowed'
                                  : 'text-red-600 hover:text-red-900 hover:bg-red-50'
                              }`}
                              title={item.quantity === 0 ? "Cannot stock out - item is empty" : "Stock Out"}
                              disabled={item.quantity === 0}
                            >
                              <ArrowDownIcon />
                            </button>
                          )}
                          {canViewTransactions && (
                            <button
                              onClick={() => handleViewTransactions(item)}
                              className="p-2 sm:p-1.5 text-secondary-600 hover:text-secondary-900 hover:bg-secondary-50 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center"
                              title="View Transactions"
                            >
                              <ClockIcon />
                            </button>
                          )}

                          {canEditItems && (
                            <button
                              onClick={() => handleDeleteItem(item)}
                              className="p-2 sm:p-1.5 text-red-600 hover:text-red-900 hover:bg-red-50 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center"
                              title="Delete Item"
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      {/* Add/Edit Modal */}
      {canAddItems && (
        <Modal
          isOpen={showAddModal || showEditModal}
          onClose={handleCloseModal}
          title={editingItem ? 'Edit Stock Item' : 'Add New Stock Item'}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Item Name"
              value={formData.name}
              onChange={(value) => setFormData(prev => ({ ...prev, name: value }))}
              placeholder="Enter item name"
              error={formErrors.name}
              required
            />

            <Input
              label="Quantity"
              type="number"
              value={formData.quantity}
              onChange={(value) => setFormData(prev => ({ ...prev, quantity: value }))}
              placeholder="Enter quantity"
              error={formErrors.quantity}
              required
            />

            <Select
              label="Unit"
              value={formData.unit}
              onChange={(value) => setFormData(prev => ({ ...prev, unit: value }))}
              options={unitOptions}
              error={formErrors.unit}
              required
            />

            <Input
              label="Packing Per Unit"
              type="number"
              value={formData.packingPerUnit}
              onChange={(value) => setFormData(prev => ({ ...prev, packingPerUnit: value }))}
              placeholder="Enter packing per unit"
              error={formErrors.packingPerUnit}
              required
            />

            <div className="flex space-x-2">
              <Input
                label="Carton Size (pieces)"
                type="number"
                value={unitHierarchyForm.carton}
                onChange={v => setUnitHierarchyForm(f => ({ ...f, carton: v }))}
                placeholder="e.g. 100"
              />
              <Input
                label="Box Size (pieces)"
                type="number"
                value={unitHierarchyForm.box}
                onChange={v => setUnitHierarchyForm(f => ({ ...f, box: v }))}
                placeholder="e.g. 10"
              />
            </div>
            <div className="text-xs text-secondary-500">If you want to track by cartons/boxes/pieces, fill in the sizes above. Otherwise, leave blank for single-unit tracking.</div>
            <div className="flex justify-end space-x-3 pt-4">
              <Button variant="secondary" onClick={handleCloseModal}>
                Cancel
              </Button>
              <Button type="submit" isLoading={isSubmitting}>
                {editingItem ? 'Update' : 'Add'} Item
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Combined Edit Modal */}
      {canEditItems && (
        <Modal
          isOpen={showCombinedEditModal}
          onClose={handleCloseModal}
          title={`Edit ${selectedItem?.name}`}
        >
          <div className="space-y-4">
            {/* Mode Selection Tabs */}
            <div className="flex space-x-1 bg-secondary-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setEditMode('details')}
                className={`flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors duration-200 ${
                  editMode === 'details'
                    ? 'bg-white text-primary-600 shadow-sm'
                    : 'text-secondary-600 hover:text-secondary-900'
                }`}
              >
                Edit Initial Quantity
              </button>
              <button
                type="button"
                onClick={() => setEditMode('quantity')}
                className={`flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors duration-200 ${
                  editMode === 'quantity'
                    ? 'bg-white text-primary-600 shadow-sm'
                    : 'text-secondary-600 hover:text-secondary-900'
                }`}
              >
                Edit Current Quantity
              </button>
            </div>

            {/* Edit Details Form */}
            {editMode === 'details' && (
              <form id="details-form" onSubmit={handleUpdateInitialQuantity} className="space-y-4">
                <Input
                  label="Item Name"
                  value={formData.name}
                  onChange={(value) => setFormData(prev => ({ ...prev, name: value }))}
                  placeholder="Enter item name"
                  error={formErrors.name}
                  required
                />

                <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                  <div className="flex">
                    <div className="flex-shrink-0">
                      <svg className="h-5 w-5 text-green-400" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                      </svg>
                    </div>
                    <div className="ml-3">
                      <h3 className="text-sm font-medium text-green-800">
                        Initial Quantity
                      </h3>
                      <div className="mt-2 text-sm text-green-700">
                        <p>
                          This is the quantity that was initially set when the item was created. 
                          Changing this will affect the consumption calculation.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <Input
                  label="Initial Quantity"
                  type="number"
                  value={formData.quantity}
                  onChange={(value) => setFormData(prev => ({ ...prev, quantity: value }))}
                  placeholder="Enter initial quantity"
                  error={formErrors.quantity}
                  required
                />

                <Select
                  label="Unit"
                  value={formData.unit}
                  onChange={(value) => setFormData(prev => ({ ...prev, unit: value }))}
                  options={unitOptions}
                  error={formErrors.unit}
                  required
                />

                <Input
                  label="Packing Per Unit"
                  type="number"
                  value={formData.packingPerUnit}
                  onChange={(value) => setFormData(prev => ({ ...prev, packingPerUnit: value }))}
                  placeholder="Enter packing per unit"
                  error={formErrors.packingPerUnit}
                  required
                />

                <div className="flex space-x-2">
                  <Input
                    label="Carton Size (pieces)"
                    type="number"
                    value={unitHierarchyForm.carton}
                    onChange={v => setUnitHierarchyForm(f => ({ ...f, carton: v }))}
                    placeholder="e.g. 100"
                  />
                  <Input
                    label="Box Size (pieces)"
                    type="number"
                    value={unitHierarchyForm.box}
                    onChange={v => setUnitHierarchyForm(f => ({ ...f, box: v }))}
                    placeholder="e.g. 10"
                  />
                </div>
                <div className="text-xs text-secondary-500">If you want to track by cartons/boxes/pieces, fill in the sizes above. Otherwise, leave blank for single-unit tracking.</div>
              </form>
            )}

            {/* Edit Quantity Form */}
            {editMode === 'quantity' && (
              <form id="quantity-form" onSubmit={handleUpdateQuantity} className="space-y-4">
                <div className="bg-green-50 border border-green-200 rounded-lg p-4">
                  <div className="flex">
                    <div className="flex-shrink-0">
                      <svg className="h-5 w-5 text-green-400" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                      </svg>
                    </div>
                    <div className="ml-3">
                      <h3 className="text-sm font-medium text-green-800">
                        Current Quantity Adjustment
                      </h3>
                      <div className="mt-2 text-sm text-green-700">
                        <p>
                          This adjusts the current stock quantity and creates an adjustment transaction. 
                          This does not affect the initial quantity used for consumption calculations.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="text-sm text-secondary-600 mb-2">
                  Current Quantity: <span className="font-semibold">{selectedItem?.quantity} {selectedItem?.unit}</span>
                </div>
                
                <Input
                  label="New Current Quantity"
                  type="number"
                  value={quantityEditData.quantity}
                  onChange={(value) => setQuantityEditData(prev => ({ ...prev, quantity: value }))}
                  placeholder="Enter new current quantity"
                  error={quantityEditErrors.quantity}
                  required
                />

                <Input
                  label="Reason for Change"
                  value={quantityEditData.reason}
                  onChange={(value) => setQuantityEditData(prev => ({ ...prev, reason: value }))}
                  placeholder="Enter reason for quantity change"
                  error={quantityEditErrors.reason}
                  required
                />

                <div className="text-sm text-secondary-500 bg-secondary-50 p-3 rounded-lg">
                  <strong>Note:</strong> This will directly update the current stock quantity and create an adjustment transaction to track the change.
                </div>
              </form>
            )}

            {/* Action Buttons */}
            <div className="flex justify-end space-x-3 pt-4">
              <Button variant="secondary" onClick={handleCloseModal}>
                Cancel
              </Button>
              {editMode === 'details' ? (
                <Button onClick={() => document.getElementById('details-form')?.dispatchEvent(new Event('submit', { bubbles: true }))} isLoading={isSubmitting}>
                  Update Initial Quantity
                </Button>
              ) : (
                <Button onClick={() => document.getElementById('quantity-form')?.dispatchEvent(new Event('submit', { bubbles: true }))} isLoading={isUpdatingQuantity}>
                  Update Current Quantity
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!itemToDelete}
        onClose={() => setItemToDelete(null)}
        title="Delete Item"
      >
        <div className="space-y-4">
          <div className="text-sm text-secondary-700">
            Are you sure you want to delete <span className="font-bold">{itemToDelete?.name}</span>?
            This action cannot be undone.
          </div>
          <div className="flex justify-end space-x-3">
            <Button variant="secondary" onClick={() => setItemToDelete(null)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirmDeleteItem} isLoading={isDeleting}>
              Delete
            </Button>
          </div>
        </div>
      </Modal>

      {/* Transaction History Modal */}
      {canViewTransactions && (
        <Modal
          isOpen={showTransactionModal}
          onClose={handleCloseModal}
          title={`Transaction History - ${selectedItem?.name}`}
          size="xl"
        >
          <div className="space-y-4 max-h-[85vh] overflow-y-auto p-2 sm:p-4">
            {transactions.length === 0 ? (
              <p className="text-secondary-500 text-center py-8">No transactions found for this item.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-secondary-200 text-sm">
                  <thead className="bg-secondary-50 sticky top-0 z-10">
                    <tr>
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Date & Time</th>
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Type</th>
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Quantity</th>
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Reason</th>
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">User</th>
                      {canEditItems && (
                        <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider">Actions</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-secondary-200">
                    {transactions.map((transaction) => (
                      <tr key={transaction.id} className="hover:bg-secondary-50">
                        <td className="px-3 sm:px-6 py-4 text-secondary-900 whitespace-nowrap text-sm">
                          <div className="flex flex-col">
                            <span className="font-medium">{new Date(transaction.createdAt).toLocaleDateString()}</span>
                            <span className="text-xs text-secondary-500">{new Date(transaction.createdAt).toLocaleTimeString()}</span>
                          </div>
                        </td>
                        <td className="px-3 sm:px-6 py-4">
                          <span
                            className={`inline-block min-w-[80px] text-center px-3 py-1 text-xs font-medium rounded-full whitespace-nowrap
                              ${transaction.type === TransactionType.STOCK_IN
                                ? 'bg-green-100 text-green-800'
                                : transaction.type === TransactionType.STOCK_OUT
                                ? 'bg-red-100 text-red-800'
                                : 'bg-green-100 text-green-800'}
                            `}
                          >
                            {formatTransactionType(transaction.type)}
                          </span>
                        </td>
                        <td className="px-3 sm:px-6 py-4 text-secondary-900 text-sm">
                          <div className="flex items-center">
                            <span className={`font-medium ${transaction.type === TransactionType.STOCK_OUT ? 'text-red-600' : 'text-green-600'}`}>
                              {transaction.type === TransactionType.STOCK_OUT ? '-' : '+'}{transaction.quantity}
                            </span>
                            {transaction.type === TransactionType.ADJUSTMENT && (
                              <span className="text-xs text-secondary-500 ml-2">
                                ({transaction.previousQuantity} → {transaction.newQuantity})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 sm:px-6 py-4 text-secondary-900 text-sm">
                          <div className="max-w-xs">
                            {transaction.reason || '-'}
                          </div>
                        </td>
                        <td className="px-3 sm:px-6 py-4 text-secondary-900 font-medium whitespace-nowrap text-sm">
                          {userMap[transaction.createdBy] || transaction.createdBy}
                        </td>
                        {canEditItems && (
                          <td className="px-3 sm:px-6 py-4 text-secondary-900 font-medium whitespace-nowrap">
                            <button
                              onClick={() => handleEditTransaction(transaction)}
                              className="text-primary-600 hover:text-primary-900 hover:bg-primary-50 px-2 py-1 rounded text-sm font-medium transition-colors duration-200"
                              title="Edit Transaction"
                            >
                              Edit
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Edit Transaction Modal */}
      {canEditItems && (
        <Modal
          isOpen={showEditTransactionModal}
          onClose={handleCloseModal}
          title={`Edit Transaction - ${selectedItem?.name}`}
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

            <div className="flex justify-between items-center pt-4">
              <Button 
                variant="danger" 
                onClick={() => handleDeleteTransaction(editingTransaction!)}
                disabled={isSubmitting}
              >
                Delete Transaction
              </Button>
              <div className="flex space-x-3">
                <Button variant="secondary" onClick={handleCloseModal}>
                  Cancel
                </Button>
                <Button type="submit" isLoading={isSubmitting}>
                  Update Transaction
                </Button>
              </div>
            </div>
          </form>
        </Modal>
      )}

      {/* Delete Transaction Confirmation Modal */}
      {canEditItems && (
        <Modal
          isOpen={showDeleteTransactionModal}
          onClose={handleCloseModal}
          title="Delete Transaction"
          size="md"
        >
          <div className="space-y-6">
            <div className="text-center">
              <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-red-100 mb-4">
                <svg className="h-6 w-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L3.732 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
              </div>
              <h3 className="text-lg font-medium text-secondary-900 mb-2">
                Delete Transaction
              </h3>
              <p className="text-sm text-secondary-600">
                Are you sure you want to delete this transaction? This action cannot be undone.
              </p>
            </div>

            {transactionToDelete && (
              <div className="bg-secondary-50 p-4 rounded-lg border border-secondary-200">
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="font-medium text-secondary-700">Transaction Type:</span>
                    <div className="mt-1">
                      <span className={`inline-block px-3 py-1 rounded-full text-xs font-medium ${
                        transactionToDelete.type === TransactionType.STOCK_IN
                          ? 'bg-green-100 text-green-800'
                          : transactionToDelete.type === TransactionType.STOCK_OUT
                          ? 'bg-red-100 text-red-800'
                          : 'bg-green-100 text-green-800'
                      }`}>
                        {formatTransactionType(transactionToDelete.type)}
                      </span>
                    </div>
                  </div>
                  <div>
                    <span className="font-medium text-secondary-700">Quantity:</span>
                    <div className="mt-1 font-semibold text-secondary-900">
                      {transactionToDelete.quantity} {selectedItem?.unit}
                    </div>
                  </div>
                  <div>
                    <span className="font-medium text-secondary-700">Date:</span>
                    <div className="mt-1 text-secondary-900">
                      {new Date(transactionToDelete.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div>
                    <span className="font-medium text-secondary-700">Time:</span>
                    <div className="mt-1 text-secondary-900">
                      {new Date(transactionToDelete.createdAt).toLocaleTimeString()}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <span className="font-medium text-secondary-700">Reason:</span>
                    <div className="mt-1 text-secondary-900">
                      {transactionToDelete.reason || 'No reason provided'}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.732 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-red-800">
                    Important Warning
                  </h3>
                  <div className="mt-2 text-sm text-red-700">
                    <p>
                      Deleting this transaction will reverse its effect on the stock quantity. 
                      The current stock level will be adjusted accordingly.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end space-x-3 pt-4">
              <Button 
                variant="secondary" 
                onClick={handleCloseModal}
                disabled={isDeletingTransaction}
              >
                Cancel
              </Button>
              <Button 
                variant="danger" 
                onClick={confirmDeleteTransaction}
                isLoading={isDeletingTransaction}
              >
                Delete Transaction
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Stock In Modal */}
      {canStockIn && (
        <Modal
          isOpen={showStockInModal}
          onClose={handleCloseModal}
          title={`Stock In - ${selectedItem?.name}`}
        >
          <form onSubmit={handleStockIn} className="space-y-4">
            <Input
              label="Quantity to Add"
              type="number"
              value={stockFormData.quantity}
              onChange={(value) => setStockFormData(prev => ({ ...prev, quantity: value }))}
              placeholder="Enter quantity to add"
              error={stockFormErrors.quantity}
              required
            />

            <Input
              label="Reason"
              value={stockFormData.reason}
              onChange={(value) => setStockFormData(prev => ({ ...prev, reason: value }))}
              placeholder="Enter reason for stock in"
              error={stockFormErrors.reason}
              required
            />

            <Input
              label="Date & Time (Optional)"
              type="datetime-local"
              value={stockFormData.date}
              onChange={(value) => setStockFormData(prev => ({ ...prev, date: value }))}
              placeholder="Leave empty for current date/time"
              error={stockFormErrors.date}
            />
            <div className="text-xs text-secondary-500">If no date is selected, the current date and time will be used.</div>
            <div className="flex justify-end space-x-3 pt-4">
              <Button variant="secondary" onClick={handleCloseModal}>
                Cancel
              </Button>
              <Button type="submit" isLoading={isSubmitting}>
                Stock In
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Stock Out Modal */}
      {canStockOut && (
        <Modal
          isOpen={showStockOutModal}
          onClose={handleCloseModal}
          title={`Stock Out - ${selectedItem?.name}`}
        >
          <form onSubmit={handleStockOut} className="space-y-4">
            <div className="text-sm text-secondary-600 mb-2">
              Current Stock: {selectedItem?.quantity} {selectedItem?.unit}
            </div>
            
            <Input
              label="Quantity to Remove"
              type="number"
              value={stockFormData.quantity}
              onChange={(value) => setStockFormData(prev => ({ ...prev, quantity: value }))}
              placeholder="Enter quantity to remove"
              error={stockFormErrors.quantity}
              required
            />

            <Input
              label="Reason"
              value={stockFormData.reason}
              onChange={(value) => setStockFormData(prev => ({ ...prev, reason: value }))}
              placeholder="Enter reason for stock out"
              error={stockFormErrors.reason}
              required
            />

            <Input
              label="Date & Time (Optional)"
              type="datetime-local"
              value={stockFormData.date}
              onChange={(value) => setStockFormData(prev => ({ ...prev, date: value }))}
              placeholder="Leave empty for current date/time"
              error={stockFormErrors.date}
            />
            <div className="text-xs text-secondary-500">If no date is selected, the current date and time will be used.</div>
            <div className="flex justify-end space-x-3 pt-4">
              <Button variant="secondary" onClick={handleCloseModal}>
                Cancel
              </Button>
              <Button type="submit" isLoading={isSubmitting} variant="danger">
                Stock Out
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
};

export default StockPage; 