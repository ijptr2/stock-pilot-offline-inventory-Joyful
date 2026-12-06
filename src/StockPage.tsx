import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { StockItem, StockItemUnit, StockTransaction, TransactionType } from './types';
import { firebaseStockService, firebaseTransactionService, firebaseAuthService } from './services/firebaseService';
import { itemsStore } from './services/itemsStore';
import type { Consumption } from './services/stockService';
import { LOW_STOCK_THRESHOLD } from './constants';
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
import { toLocalDateTimeInput } from './utils/date';
import { UserRole } from './types';
import { logger } from './utils/logger';

type SortField = 'name' | 'quantity' | 'unit' | 'lastUpdated' | 'daysLeft' | 'status';

type ConsumptionSummary = Consumption;

type UnitHierarchy = Array<{ name: string; size: number }>;

const unitSize = (h: UnitHierarchy | undefined, name: 'carton' | 'box'): number =>
  h?.find(u => u.name === name)?.size || 0;

// Whether an item can be counted in cartons/boxes
const hasPackSizes = (item: StockItem | null | undefined): boolean =>
  !!item && (unitSize(item.unitHierarchy, 'carton') > 0 || unitSize(item.unitHierarchy, 'box') > 0);

// cartons/boxes/pieces -> total pieces
const toPieces = (cartons: number, boxes: number, pieces: number, h: UnitHierarchy | undefined): number =>
  (cartons || 0) * unitSize(h, 'carton') + (boxes || 0) * unitSize(h, 'box') + (pieces || 0);

// total pieces -> "2 cartons, 1 box, 3 pcs" (zero parts omitted)
const formatQuantity = (item: StockItem): string => {
  const total = item.quantity || 0;
  if (!hasPackSizes(item)) return String(total);
  const cartonSize = unitSize(item.unitHierarchy, 'carton');
  const boxSize = unitSize(item.unitHierarchy, 'box');
  let rest = total;
  const cartons = cartonSize ? Math.floor(rest / cartonSize) : 0;
  rest = cartonSize ? rest % cartonSize : rest;
  const boxes = boxSize ? Math.floor(rest / boxSize) : 0;
  rest = boxSize ? rest % boxSize : rest;
  const parts = [
    cartons ? `${cartons} carton${cartons === 1 ? '' : 's'}` : '',
    boxes ? `${boxes} box${boxes === 1 ? '' : 'es'}` : '',
    rest || (!cartons && !boxes) ? `${rest} pcs` : ''
  ].filter(Boolean);
  return `${parts.join(', ')} (${total})`;
};

const formatDaysLeft = (daysLeft: number | null | undefined): { text: string; className: string } => {
  if (daysLeft === null || daysLeft === undefined) return { text: 'No recent use', className: 'text-secondary-400' };
  const days = Math.floor(daysLeft);
  const text = days < 1 ? '< 1 day' : days > 365 ? '1 year+' : `${days} day${days === 1 ? '' : 's'}`;
  const className = days <= 7 ? 'text-red-600 font-medium' : days <= 14 ? 'text-yellow-600 font-medium' : 'text-green-600';
  return { text, className };
};
type SortDirection = 'asc' | 'desc';

// Memoized sorting function to avoid recreating on every render
const sortItems = (items: StockItem[], sortField: SortField, sortDirection: SortDirection, daysLeftById: Record<string, number | null | undefined> = {}): StockItem[] => {
  return [...items].sort((a, b) => {
    let aValue: any = a[sortField];
    let bValue: any = b[sortField];

    // Handle date sorting
    if (sortField === 'lastUpdated') {
      aValue = new Date(aValue).getTime();
      bValue = new Date(bValue).getTime();
    }

    // Days of stock left (items with no recent usage sort last)
    if (sortField === 'daysLeft') {
      aValue = daysLeftById[a.id] ?? Number.POSITIVE_INFINITY;
      bValue = daysLeftById[b.id] ?? Number.POSITIVE_INFINITY;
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
  const [showArchived, setShowArchived] = useState(false);
  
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
    packingPerUnit: '',
    minStock: ''
  });
  
  const [stockFormData, setStockFormData] = useState({
    quantity: '',
    reason: '',
    date: ''
  });
  
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [stockFormErrors, setStockFormErrors] = useState<Record<string, string>>({});
  // Carton/box/piece entry for stock in/out on items that have pack sizes
  const [stockUnitEntry, setStockUnitEntry] = useState({ cartons: '', boxes: '', pieces: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const debouncedSearchTerm = useDebounce(searchTerm, 300);

  // Add state for unit hierarchy fields in the add/edit modal
  const [unitHierarchyForm, setUnitHierarchyForm] = useState({
    carton: '',
    box: '',
    piece: '1'
  });

  const [isArchiving, setIsArchiving] = useState(false);
  const [itemToArchive, setItemToArchive] = useState<StockItem | null>(null);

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
  // Consumption, usage rate and days left come from each item's running stats (no transaction reads)
  const itemsConsumptionData = useMemo<Record<string, ConsumptionSummary>>(() => {
    const now = new Date();
    return Object.fromEntries(items.map(item => [item.id, firebaseStockService.consumptionOf(item, now)]));
  }, [items]);

  // Memoized filtered and sorted items - this is the key optimization!
  const filteredItems = useMemo(() => {
    const visible = items.filter(item => !!item.archived === showArchived);
    const filtered = filterItems(visible, debouncedSearchTerm, statusFilter);
    const daysLeftById: Record<string, number | null | undefined> = {};
    Object.keys(itemsConsumptionData).forEach(id => { daysLeftById[id] = itemsConsumptionData[id].daysLeft; });
    return sortItems(filtered, sortField, sortDirection, daysLeftById);
  }, [items, debouncedSearchTerm, sortField, sortDirection, statusFilter, showArchived, itemsConsumptionData]);

  // Live stock items: one shared Firestore listener, updated whenever anyone changes stock
  useEffect(() => {
    setIsLoading(true);
    const unsubscribe = itemsStore.subscribe(stockItems => {
      React.startTransition(() => setItems(stockItems));
      setIsLoading(false);
    });
    // Stop the spinner even if the first snapshot fails (e.g. quota reached)
    itemsStore.getAll().catch(() => setIsLoading(false));
    return unsubscribe;
  }, []);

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
    setStockUnitEntry({ cartons: '', boxes: '', pieces: '' });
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


      resetStockForm();
      setShowStockInModal(false);
      setSelectedItem(null);
    } catch (error) {
      logger.error('Failed to stock in:', error);
      setStockFormErrors({ quantity: error instanceof Error ? error.message : 'Failed to stock in' });
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedItem, currentUser, stockFormData, validateStockForm, resetStockForm]);

  // Stock Out handler - optimized
  const handleStockOut = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStockForm() || !selectedItem || !currentUser) return;

    const requested = parseFloat(stockFormData.quantity);
    if (requested > selectedItem.quantity) {
      setStockFormErrors({ quantity: `Only ${selectedItem.quantity} available in stock` });
      return;
    }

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


      resetStockForm();
      setShowStockOutModal(false);
      setSelectedItem(null);
    } catch (error) {
      logger.error('Failed to stock out:', error);
      setStockFormErrors({ quantity: error instanceof Error ? error.message : 'Failed to stock out' });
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
      logger.error('Failed to fetch user map:', error);
    }
  }, []);

  // View transactions handler - memoized
  const handleViewTransactions = useCallback(async (item: StockItem) => {
    try {
      const itemTransactions = await firebaseTransactionService.getItemTransactions(item.id);
      setTransactions(itemTransactions);
      setSelectedItem(item);
      setShowTransactionModal(true);
      
      // Fetch user map if not already loaded
      if (Object.keys(userMap).length === 0) {
        await fetchUserMap();
      }
    } catch (error) {
      logger.error('Failed to load transactions:', error);
    }
  }, [userMap, fetchUserMap]);

  // Reset form - memoized
  const resetForm = useCallback(() => {
    setFormData({
      name: '',
      quantity: '',
      unit: '',
      packingPerUnit: '',
      minStock: ''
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

    if (formData.minStock !== '' && (isNaN(Number(formData.minStock)) || Number(formData.minStock) < 0)) {
      errors.minStock = 'Minimum stock must be 0 or more';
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
          unitHierarchy,
          minStock: formData.minStock === '' ? null : Number(formData.minStock)
        }, currentUser?.id);
        
        // Update local state
        setItems(prev => prev.map(item => 
          item.id === editingItem.id ? updatedItem : item
        ));
        


        
        setShowEditModal(false);
      } else {
        // Create new item
        const newItem = await firebaseStockService.createItem({
          name: formData.name.trim(),
          quantity: Number(formData.quantity),
          unit: formData.unit as StockItemUnit,
          packingPerUnit: Number(formData.packingPerUnit),
          unitHierarchy,
          ...(formData.minStock === '' ? {} : { minStock: Number(formData.minStock) })
        });
        
        // Update local state
        setItems(prev => [...prev, newItem]);
        


        
        setShowAddModal(false);
      }
      resetForm();
      setUnitHierarchyForm({ carton: '', box: '', piece: '1' });
    } catch (error) {
      logger.error('Failed to save item:', error);
      setFormErrors({ name: error instanceof Error ? error.message : 'Failed to save item' });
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

      // Update item details and persist the initial quantity. The current quantity is not touched.
      const updatedItem = await firebaseStockService.updateItem(selectedItem.id, {
        name: formData.name.trim(),
        unit: formData.unit as StockItemUnit,
        packingPerUnit: Number(formData.packingPerUnit),
        unitHierarchy,
        initialQuantity: Number(formData.quantity),
        minStock: formData.minStock === '' ? null : Number(formData.minStock)
      });
      
      // Update local state
      setItems(prev => prev.map(item => 
        item.id === selectedItem.id ? updatedItem : item
      ));
      
      
      setShowCombinedEditModal(false);
      resetForm();
      setUnitHierarchyForm({ carton: '', box: '', piece: '1' });
    } catch (error) {
      logger.error('Failed to update item:', error);
      setFormErrors({ name: error instanceof Error ? error.message : 'Failed to update item' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEdit = (item: StockItem) => {
    setEditingItem(item);
    setSelectedItem(item);
    
    // Get the initial quantity from consumption data, fallback to current quantity if not available
    const consumption = itemsConsumptionData[item.id];
    // Use the initial quantity (before stock-ins), not originalTotalQuantity (initial + stock-ins):
    // the save handler adds stock-ins on top, so prefilling the total inflated it on every save.
    const initialQuantity = consumption?.initialQuantity ?? item.initialQuantity ?? item.quantity;
    
    setFormData({
      name: item.name,
      quantity: initialQuantity.toString(),
      unit: item.unit,
      packingPerUnit: item.packingPerUnit.toString(),
      minStock: item.minStock !== undefined ? item.minStock.toString() : ''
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
  const getStatusCounts = () => {
    try {
      if (!items || !Array.isArray(items)) {
        return { ALL: 0, IN_STOCK: 0, LOW_STOCK: 0, OUT_OF_STOCK: 0 };
      }
      const items_ = items.filter(item => !!item.archived === showArchived);
      
      const counts = {
        ALL: items_.length,
        IN_STOCK: items_.filter(item => item.status === 'IN_STOCK').length,
        LOW_STOCK: items_.filter(item => item.status === 'LOW_STOCK').length,
        OUT_OF_STOCK: items_.filter(item => item.status === 'OUT_OF_STOCK').length
      };
      return counts;
    } catch (error) {
      logger.error('Error in getStatusCounts:', error);
      return { ALL: 0, IN_STOCK: 0, LOW_STOCK: 0, OUT_OF_STOCK: 0 };
    }
  };

  const unitOptions = Object.values(StockItemUnit).map(unit => ({
    value: unit,
    label: unit
  }));

  // Archive hides an item but keeps its transaction history, so reports stay correct.
  const confirmArchiveToggle = async () => {
    if (!itemToArchive) return;
    setIsArchiving(true);
    try {
      const updated = await firebaseStockService.setArchived(itemToArchive.id, !itemToArchive.archived);
      setItems(prev => prev.map(i => (i.id === updated.id ? updated : i)));
      setItemToArchive(null);
    } catch (error) {
      logger.error('Failed to archive/restore item:', error);
      alert(error instanceof Error ? error.message : 'Failed to update item');
    } finally {
      setIsArchiving(false);
    }
  };

  // Transaction editing functions
  const handleEditTransaction = (transaction: StockTransaction) => {
    setEditingTransaction(transaction);
    setTransactionFormData({
      quantity: transaction.quantity.toString(),
      reason: transaction.reason || '',
      date: toLocalDateTimeInput(transaction.createdAt) // Local time for datetime-local input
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
    if (!validateTransactionForm() || !editingTransaction || !currentUser || !selectedItem) return;

    setIsSubmitting(true);
    try {
      // Only change the date if one was entered; never silently reset it to "now"
      const updatedItem = await firebaseTransactionService.updateTransaction(
        editingTransaction.id,
        {
          quantity: Number(transactionFormData.quantity),
          reason: transactionFormData.reason.trim(),
          ...(transactionFormData.date ? { createdAt: new Date(transactionFormData.date) } : {})
        },
        currentUser.id
      );

      const item = updatedItem ?? selectedItem;
      if (updatedItem) {
        setItems(prevItems => prevItems.map(i => (i.id === updatedItem.id ? updatedItem : i)));
        setSelectedItem(updatedItem);
      }

      // Refresh the open transaction list
      setTransactions(await firebaseTransactionService.getItemTransactions(item.id));

      setShowEditTransactionModal(false);
      resetTransactionForm();
    } catch (error) {
      logger.error('Failed to update transaction:', error);
      setTransactionFormErrors({ quantity: error instanceof Error ? error.message : 'Failed to update transaction' });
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
      // Delete the transaction and reverse its stock effect in one atomic operation
      const { updatedItem: reversedItem } = await firebaseStockService.deleteTransactionAndReverse(transactionToDelete.id);
      const updatedItem = reversedItem ?? selectedItem;

      // Update local state
      if (reversedItem) {
        setItems(prevItems => 
          prevItems.map(item => 
            item.id === reversedItem.id ? reversedItem : item
          )
        );
      }

      // Refresh transactions
      const itemTransactions = await firebaseTransactionService.getItemTransactions(selectedItem.id);
      setTransactions(itemTransactions);

      // Close both modals
      setShowDeleteTransactionModal(false);
      setShowEditTransactionModal(false);
      resetTransactionForm();
      setTransactionToDelete(null);
    } catch (error) {
      logger.error('Failed to delete transaction:', error);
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

      // Update the quantity; updateItem records exactly one ADJUSTMENT transaction (with the
      // user's reason) atomically. Previously a second adjustment was recorded here too.
      const updatedItem = await firebaseStockService.updateItem(selectedItem.id, {
        quantity: newQuantity
      }, currentUser.id, quantityEditData.reason.trim());

      // Update local state
      setItems(prevItems => 
        prevItems.map(item => 
          item.id === updatedItem.id ? updatedItem : item
        )
      );




      setShowCombinedEditModal(false);
      resetQuantityEditForm();
    } catch (error) {
      logger.error('Failed to update quantity:', error);
    } finally {
      setIsUpdatingQuantity(false);
    }
  };



  // Quantity input for stock in/out. Items with carton/box sizes get three fields that are
  // converted to pieces; everything else gets a single number.
  const updateUnitEntry = (field: 'cartons' | 'boxes' | 'pieces', value: string) => {
    const next = { ...stockUnitEntry, [field]: value };
    setStockUnitEntry(next);
    const total = toPieces(Number(next.cartons) || 0, Number(next.boxes) || 0, Number(next.pieces) || 0, selectedItem?.unitHierarchy);
    setStockFormData(prev => ({ ...prev, quantity: total > 0 ? String(total) : '' }));
  };

  const renderQuantityEntry = (label: string) => {
    if (!hasPackSizes(selectedItem)) {
      return (
        <Input
          label={label}
          type="number"
          value={stockFormData.quantity}
          onChange={(value) => setStockFormData(prev => ({ ...prev, quantity: value }))}
          placeholder="Enter quantity"
          error={stockFormErrors.quantity}
          required
        />
      );
    }
    const cartonSize = unitSize(selectedItem?.unitHierarchy, 'carton');
    const boxSize = unitSize(selectedItem?.unitHierarchy, 'box');
    return (
      <div>
        <div className="block text-sm font-medium text-secondary-700 mb-1">
          {label} <span className="text-red-500">*</span>
        </div>
        <div className="flex gap-2">
          {cartonSize > 0 && (
            <Input label={`Cartons (×${cartonSize})`} type="number" value={stockUnitEntry.cartons}
              onChange={(v) => updateUnitEntry('cartons', v)} placeholder="0" />
          )}
          {boxSize > 0 && (
            <Input label={`Boxes (×${boxSize})`} type="number" value={stockUnitEntry.boxes}
              onChange={(v) => updateUnitEntry('boxes', v)} placeholder="0" />
          )}
          <Input label="Pieces" type="number" value={stockUnitEntry.pieces}
            onChange={(v) => updateUnitEntry('pieces', v)} placeholder="0" />
        </div>
        <p className="mt-1 text-sm text-secondary-600">
          Total: <span className="font-medium">{stockFormData.quantity || 0} pieces</span>
        </p>
        {stockFormErrors.quantity && <p className="mt-1 text-sm text-red-600">{stockFormErrors.quantity}</p>}
      </div>
    );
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
            <label className="ml-auto flex items-center gap-2 text-sm text-secondary-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              Show archived items
            </label>
          </div>
        </div>
      </Card>

      {/* Stock items table */}
      <Card>
        <div className="overflow-x-auto">
          {filteredItems.length === 0 && !isLoading ? (
            <div className="text-center py-8 text-secondary-500">
              {showArchived ? 'No archived items.' : 'No stock items found.'}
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
                    onClick={() => handleSort('daysLeft')}
                    title="How long current stock lasts at the average daily usage of the last 30 days"
                  >
                    <div className="flex items-center space-x-1">
                      <span>Days Left</span>
                      {sortField === 'daysLeft' && (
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
                      {formatQuantity(item)}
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
                      {(() => {
                        const consumption = itemsConsumptionData[item.id];
                        const { text, className } = formatDaysLeft(consumption?.daysLeft);
                        return (
                          <div className="flex flex-col">
                            <span className={className}>{text}</span>
                            {consumption && consumption.avgDailyUse > 0 && (
                              <span className="text-xs text-secondary-500">
                                ~{consumption.avgDailyUse.toFixed(1)}/day · min {item.minStock ?? LOW_STOCK_THRESHOLD}
                              </span>
                            )}
                          </div>
                        );
                      })()}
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
                          {canEditItems && !item.archived && (
                            <button
                              onClick={() => handleEdit(item)}
                              className="p-2 sm:p-1.5 text-primary-600 hover:text-primary-900 hover:bg-primary-50 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center"
                              title="Edit Item"
                            >
                              <EditIcon />
                            </button>
                          )}
                          {canStockIn && !item.archived && (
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
                          {canStockOut && !item.archived && (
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
                              onClick={() => setItemToArchive(item)}
                              className={`p-2 sm:p-1.5 rounded-md transition-colors duration-200 min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] flex items-center justify-center ${
                                item.archived
                                  ? 'text-green-600 hover:text-green-900 hover:bg-green-50'
                                  : 'text-red-600 hover:text-red-900 hover:bg-red-50'
                              }`}
                              title={item.archived ? 'Restore Item' : 'Archive Item'}
                            >
                              {item.archived ? <ArrowUpIcon /> : <TrashIcon />}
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

            <Input
              label="Minimum Stock (reorder level)"
              type="number"
              value={formData.minStock}
              onChange={(value) => setFormData(prev => ({ ...prev, minStock: value }))}
              placeholder={`Default: ${LOW_STOCK_THRESHOLD}`}
              error={formErrors.minStock}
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

                <Input
                  label="Minimum Stock (reorder level)"
                  type="number"
                  value={formData.minStock}
                  onChange={(value) => setFormData(prev => ({ ...prev, minStock: value }))}
                  placeholder={`Default: ${LOW_STOCK_THRESHOLD}`}
                  error={formErrors.minStock}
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

      {/* Archive / Restore Confirmation Modal */}
      <Modal
        isOpen={!!itemToArchive}
        onClose={() => setItemToArchive(null)}
        title={itemToArchive?.archived ? 'Restore Item' : 'Archive Item'}
      >
        <div className="space-y-4">
          <div className="text-sm text-secondary-700">
            {itemToArchive?.archived ? (
              <>Restore <span className="font-bold">{itemToArchive?.name}</span> to the active stock list?</>
            ) : (
              <>
                Archive <span className="font-bold">{itemToArchive?.name}</span>? It will be hidden from the stock list,
                dashboard and reorder list. Its transaction history is kept, and you can restore it any time
                from <span className="font-medium">Show archived items</span>.
              </>
            )}
          </div>
          <div className="flex justify-end space-x-3">
            <Button variant="secondary" onClick={() => setItemToArchive(null)} disabled={isArchiving}>
              Cancel
            </Button>
            <Button variant={itemToArchive?.archived ? 'primary' : 'danger'} onClick={confirmArchiveToggle} isLoading={isArchiving}>
              {itemToArchive?.archived ? 'Restore' : 'Archive'}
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
                      <th className="px-3 sm:px-6 py-3 text-left text-xs font-medium text-secondary-500 uppercase tracking-wider whitespace-nowrap">Stock before → after</th>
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
                          {(() => {
                            // Adjustments can go either way: take the sign from before/after
                            const decrease = transaction.type === TransactionType.STOCK_OUT ||
                              (transaction.type === TransactionType.ADJUSTMENT && transaction.newQuantity < transaction.previousQuantity);
                            return (
                              <span className={`font-medium tabular-nums ${decrease ? 'text-red-600' : 'text-green-600'}`}>
                                {decrease ? '−' : '+'}{transaction.quantity}
                              </span>
                            );
                          })()}
                        </td>
                        <td className="px-3 sm:px-6 py-4 text-sm whitespace-nowrap tabular-nums">
                          {typeof transaction.previousQuantity === 'number' && typeof transaction.newQuantity === 'number' ? (
                            <span className="text-secondary-700">
                              {transaction.previousQuantity} <span className="text-secondary-400">→</span>{' '}
                              <span className="font-medium text-secondary-900">{transaction.newQuantity}</span>
                            </span>
                          ) : (
                            <span className="text-secondary-400">—</span>
                          )}
                        </td>
                        <td className="px-3 sm:px-6 py-4 text-secondary-900 text-sm">
                          <div className="max-w-xs">
                            {transaction.reason || '-'}
                            {transaction.containerId && (
                              <a
                                href={`#/containers/${transaction.containerId}`}
                                className="ml-2 inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary-50 text-primary-700 hover:bg-primary-100"
                                title="Open the import container this stock came from"
                              >
                                {transaction.containerRef || 'Container'}
                              </a>
                            )}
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
            {renderQuantityEntry('Quantity to Add')}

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
              Current Stock: {selectedItem ? formatQuantity(selectedItem) : ''} {selectedItem?.unit}
            </div>
            
            {renderQuantityEntry('Quantity to Remove')}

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