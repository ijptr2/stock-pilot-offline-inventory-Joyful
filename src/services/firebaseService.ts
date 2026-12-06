// Main Firebase service that exports all separated services
// This maintains backward compatibility while using the new modular structure

export { authService as firebaseAuthService } from './authService';
export { stockService as firebaseStockService } from './stockService';
export { transactionService as firebaseTransactionService } from './transactionService';

// Re-export the standalone getUsernameMapping function for backward compatibility
// Note: This is deprecated and should use authService.getUsernameMapping() instead
export async function getUsernameMapping(username: string) {
  const { authService } = await import('./authService');
  return authService.getUsernameMapping(username);
} 