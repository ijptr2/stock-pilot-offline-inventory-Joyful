// User and Authentication Types
export enum UserRole {
  ADMIN = 'ADMIN',
  USER = 'USER',
  VIEWER = 'VIEWER',
  STOCKIN = 'STOCKIN',
  STOCKOUT = 'STOCKOUT'
  
}

export interface User {
  id: string;
  username: string;
  password: string;
  salt: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthContextType {
  currentUser: User | null;
  login: (username: string, password: string) => Promise<boolean>;
  logout: () => void;
  isAuthOperationLoading: boolean;
  isInitialAuthLoading: boolean;
  firebaseAuthService: any; // Add this to match the context value
}

// Stock Management Types
export enum StockItemUnit {
  PCS = 'PCS',
  CTN = 'CTN',
  BAG = 'BAG',
  ROLL = 'ROLL'
}

export enum StockItemStatus {
  IN_STOCK = 'IN_STOCK',
  LOW_STOCK = 'LOW_STOCK',
  OUT_OF_STOCK = 'OUT_OF_STOCK'
}

export enum TransactionType {
  STOCK_IN = 'STOCK_IN',
  STOCK_OUT = 'STOCK_OUT',
  ADJUSTMENT = 'ADJUSTMENT'
}

export interface StockTransaction {
  id: string;
  stockItemId: string;
  type: TransactionType;
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  reason?: string;
  createdBy: string;
  createdAt: string;
  // Set when the stock-in came from receiving an import container
  containerId?: string;
  containerRef?: string;
}

// ---------- Import containers ----------
export enum ContainerStatus {
  DRAFT = 'DRAFT',
  RECEIVED = 'RECEIVED'
}

// Unit the line's quantities are counted in; converted to pieces when received
export type LineCountUnit = 'PIECE' | 'BOX' | 'CARTON';

export interface ContainerLine {
  id: string;                  // stable line id (for React keys and resuming a receive)
  itemId: string | null;       // existing item, or null for a new item created on receive
  name: string;
  // Only used when creating a new item
  unit?: StockItemUnit;
  packingPerUnit?: number;
  cartonSize?: number;
  boxSize?: number;
  countIn: LineCountUnit;
  expectedQty: number | null;  // what the supplier says was shipped (in countIn units)
  receivedQty: number | null;  // what was actually counted (in countIn units)
  // Filled in when the line is received
  received?: boolean;
  receivedPieces?: number;
  stockBefore?: number;        // item quantity just before this line was received
  transactionId?: string;
}

export interface Container {
  id: string;
  reference: string;           // container / BL / shipment number
  supplier: string;
  expectedArrival: string;     // YYYY-MM-DD (optional, '' when unknown)
  notes: string;
  status: ContainerStatus;
  lines: ContainerLine[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  receivedAt?: string;
  receivedBy?: string;
  // Summary kept on the document so the list page needs no extra reads
  lineCount: number;
  discrepancyCount: number;
}

export interface StockItem {
  id: string;
  name: string;
  quantity: number;
  unit: StockItemUnit;
  packingPerUnit: number;
  status: StockItemStatus;
  lastUpdated: string;
  createdAt: string;
  salesCount: number;
  unitHierarchy?: Array<{ name: string; size: number }>;
  // Manually set starting quantity for consumption tracking. When absent it is
  // derived by backtracking from the current quantity through the transactions.
  initialQuantity?: number;
  // Per-item reorder level. At or below this the item is LOW_STOCK. Falls back to LOW_STOCK_THRESHOLD.
  minStock?: number;
  // Archived items are hidden from stock lists and reports but keep their transaction history.
  archived?: boolean;
  // Running statistics maintained on every stock movement (see utils/stockStats.ts)
  totalIn?: number;
  totalOut?: number;
  totalAdjust?: number;
  daily?: Record<string, { in: number; out: number; inCount: number; outCount: number }>;
  statsVersion?: number;
}

// Component Props Types
export interface ButtonProps {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  isLoading?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  className?: string;
}

export interface InputProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  error?: string;
  addonBefore?: string;
  required?: boolean;
  className?: string;
  id?: string;
  disabled?: boolean;
}

export interface SelectProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  error?: string;
  required?: boolean;
  className?: string;
  id?: string;
  disabled?: boolean;
}

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}

export interface CardProps {
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  color?: 'primary' | 'secondary' | 'white';
  inline?: boolean;
  className?: string;
}

// Analytics Types
export interface InventoryOverview {
  totalItems: number;
  totalQuantity: number;
  inStockCount: number;
  lowStockCount: number;
  outOfStockCount: number;
}

export interface DailyTransaction {
  date: string;
  stockInCount: number;
  stockOutCount: number;
  totalStockIn: number;
  totalStockOut: number;
}
