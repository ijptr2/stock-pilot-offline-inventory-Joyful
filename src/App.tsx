import React, { createContext, useContext, useState, useEffect, useRef, ReactNode, Suspense } from 'react';
import { HashRouter, Routes, Route, Link, useLocation, Navigate } from 'react-router-dom';
import { User, AuthContextType, UserRole } from './types';
import { firebaseAuthService, firebaseStockService } from './services/firebaseService';
import { APP_NAME } from './constants';
import { onQuotaExceeded, nextQuotaReset } from './utils/firebaseUtils';
import { firebaseConfigError } from './firebase';
import { Spinner, ListBulletIcon, ChartBarIcon, UserGroupIcon, Bars3Icon, XMarkIcon, TruckIcon } from './components';

// Lazy load page components for better code splitting
const AuthPage = React.lazy(() => import('./AuthPage'));
const StockPage = React.lazy(() => import('./StockPage'));
const DashboardPage = React.lazy(() => import('./DashboardPage'));
const UserManagementPage = React.lazy(() => import('./UserManagementPage'));
const ContainersPage = React.lazy(() => import('./ContainersPage'));

// Loading component for lazy-loaded pages
const PageLoader: React.FC = () => (
  <div className="min-h-screen flex items-center justify-center bg-secondary-50">
    <div className="text-center">
      <Spinner size="lg" />
      <p className="mt-4 text-secondary-600">Loading page...</p>
    </div>
  </div>
);

// Auth Context
const AuthContext = createContext<AuthContextType | null>(null);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// Auth Provider Component
const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isAuthOperationLoading, setIsAuthOperationLoading] = useState(false);
  const [isInitialAuthLoading, setIsInitialAuthLoading] = useState(true);
  const [showTimeoutWarning, setShowTimeoutWarning] = useState(false);
  // A ref, not state: activity events fire constantly (mousemove) and must not re-render the app
  const lastActivityRef = useRef(Date.now());
  const showTimeoutWarningRef = useRef(false);

  // Session timeout configuration (45 minutes)
  const SESSION_TIMEOUT = 45 * 60 * 1000; // 45 minutes in milliseconds
  const WARNING_TIME = 5 * 60 * 1000; // 5 minutes warning

  useEffect(() => {
    // Check for existing user session on app load
    const checkUser = async () => {
      try {
        const user = await firebaseAuthService.getCurrentUser();
        setCurrentUser(user);
        if (user) {
          lastActivityRef.current = Date.now();
        }
      } catch (error) {
        setCurrentUser(null);
      } finally {
        setIsInitialAuthLoading(false);
      }
    };
    
    checkUser();
  }, []);

  // Activity tracking
  useEffect(() => {
    if (!currentUser) return;

    const updateActivity = () => {
      lastActivityRef.current = Date.now();
      // Activity alone does not dismiss an open warning; the user must click "Extend Session"
    };

    const events = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click'];
    events.forEach(event => {
      document.addEventListener(event, updateActivity, true);
    });

    return () => {
      events.forEach(event => {
        document.removeEventListener(event, updateActivity, true);
      });
    };
  }, [currentUser]);

  // Session timeout monitoring
  useEffect(() => {
    if (!currentUser) return;

    const checkSessionTimeout = () => {
      const timeSinceActivity = Date.now() - lastActivityRef.current;
      const timeUntilTimeout = SESSION_TIMEOUT - timeSinceActivity;

      if (timeUntilTimeout <= 0) {
        // Session expired
        logout();
      } else if (timeUntilTimeout <= WARNING_TIME && !showTimeoutWarningRef.current) {
        showTimeoutWarningRef.current = true;
        setShowTimeoutWarning(true);
      }
    };

    const interval = setInterval(checkSessionTimeout, 1000); // Check every second

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser]);

  const login = async (username: string, password: string): Promise<boolean> => {
    setIsAuthOperationLoading(true);
    try {
      const user = await firebaseAuthService.login(username, password);
      if (user) {
        lastActivityRef.current = Date.now();
        setCurrentUser(user);
        return true;
      }
      return false;
    } finally {
      setIsAuthOperationLoading(false);
    }
  };

  const logout = () => {
    firebaseAuthService.logout();
    setCurrentUser(null);
    showTimeoutWarningRef.current = false;
    setShowTimeoutWarning(false);
    // Force redirect to login page
    window.location.hash = '#/auth';
  };

  const extendSession = () => {
    lastActivityRef.current = Date.now();
    showTimeoutWarningRef.current = false;
    setShowTimeoutWarning(false);
  };

  const value: AuthContextType = {
    currentUser,
    login,
    logout,
    isAuthOperationLoading,
    isInitialAuthLoading,
    firebaseAuthService
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      
      {/* Session Timeout Warning Modal */}
      {showTimeoutWarning && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
            <div className="flex items-center mb-4">
              <div className="flex-shrink-0 w-10 h-10 bg-yellow-100 rounded-full flex items-center justify-center">
                <svg className="h-6 w-6 text-yellow-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
              </div>
              <div className="ml-3">
                <h3 className="text-lg font-medium text-secondary-900">Session Timeout Warning</h3>
              </div>
            </div>
            
            <div className="mb-6">
              <p className="text-sm text-secondary-600">
                Your session will expire in 5 minutes due to inactivity. 
                Would you like to extend your session?
              </p>
            </div>
            
            <div className="flex justify-end space-x-3">
              <button
                onClick={logout}
                className="px-4 py-2 text-sm font-medium text-secondary-700 bg-secondary-100 rounded-md hover:bg-secondary-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-secondary-500"
              >
                Logout Now
              </button>
              <button
                onClick={extendSession}
                className="px-4 py-2 text-sm font-medium text-white bg-primary-600 rounded-md hover:bg-primary-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500"
              >
                Extend Session
              </button>
            </div>
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
};

// Protected Route Component
const ProtectedRoute: React.FC<{
  children: ReactNode;
  currentUser: User | null;
  requiredRole?: UserRole;
  allowedRoles?: UserRole[];
}> = ({ children, currentUser, requiredRole, allowedRoles }) => {
  if (!currentUser) {
    return <Navigate to="/auth" replace />;
  }

  if ((requiredRole && currentUser.role !== requiredRole) || (allowedRoles && !allowedRoles.includes(currentUser.role))) {
    return <Navigate to="/stock" replace />;
  }

  return <>{children}</>;
};

// Header Component
const Header: React.FC = () => {
  const { currentUser, logout } = useAuth();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  if (!currentUser) return null;

  const isActive = (path: string) => location.pathname === path || location.pathname.startsWith(`${path}/`);
  const linkClasses = (path: string) => 
    `flex items-center px-3 py-2 rounded-md text-sm font-medium transition-colors duration-200 ${
      isActive(path) 
        ? 'bg-primary-100 text-primary-700' 
        : 'text-secondary-600 hover:text-secondary-900 hover:bg-secondary-50'
    }`;

  // Role-based navigation logic
  const canAccessDashboard = currentUser.role === UserRole.ADMIN;
  const canAccessUsers = currentUser.role === UserRole.ADMIN;
  const canAccessContainers = [UserRole.ADMIN, UserRole.USER].includes(currentUser.role);
  const canAccessStock = [UserRole.ADMIN, UserRole.USER, UserRole.VIEWER, UserRole.STOCKIN, UserRole.STOCKOUT].includes(currentUser.role);

  const closeMobileMenu = () => setIsMobileMenuOpen(false);

  return (
    <header className="bg-white shadow-sm border-b border-secondary-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          <div className="flex items-center space-x-8">
            <h1 className="text-xl font-bold text-primary-600">{APP_NAME}</h1>
            
            {/* Desktop Navigation */}
            <nav className="hidden md:flex space-x-4">
              {canAccessStock && (
                <Link to="/stock" className={linkClasses('/stock')}>
                  <ListBulletIcon />
                  <span className="ml-2">Stock</span>
                </Link>
              )}

              {canAccessContainers && (
                <Link to="/containers" className={linkClasses('/containers')}>
                  <TruckIcon />
                  <span className="ml-2">Containers</span>
                </Link>
              )}
              
              {canAccessDashboard && (
                <Link to="/dashboard" className={linkClasses('/dashboard')}>
                  <ChartBarIcon />
                  <span className="ml-2">Dashboard</span>
                </Link>
              )}
              
              {canAccessUsers && (
                <Link to="/users" className={linkClasses('/users')}>
                  <UserGroupIcon />
                  <span className="ml-2">Users</span>
                </Link>
              )}
            </nav>
          </div>

          <div className="flex items-center space-x-4">
            {/* Desktop User Info */}
            <div className="hidden md:flex items-center space-x-4">
              <div className="text-sm text-secondary-600">
                <span className="font-medium">{currentUser.username}</span>
                <span className="ml-2 px-2 py-1 bg-primary-100 text-primary-800 rounded-full text-xs">
                  {currentUser.role}
                </span>
              </div>
              
              <button
                onClick={logout}
                className="text-secondary-600 hover:text-secondary-900 px-3 py-2 rounded-md text-sm font-medium transition-colors duration-200"
              >
                Logout
              </button>
            </div>

            {/* Mobile menu button */}
            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="md:hidden inline-flex items-center justify-center p-2 rounded-md text-secondary-600 hover:text-secondary-900 hover:bg-secondary-100 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-500"
            >
              {isMobileMenuOpen ? <XMarkIcon /> : <Bars3Icon />}
            </button>
          </div>
        </div>

        {/* Mobile Navigation */}
        {isMobileMenuOpen && (
          <div className="md:hidden">
            <div className="px-2 pt-2 pb-3 space-y-1 sm:px-3 border-t border-secondary-200">
              {canAccessStock && (
                <Link 
                  to="/stock" 
                  className={`block px-3 py-2 rounded-md text-base font-medium transition-colors duration-200 ${linkClasses('/stock')}`}
                  onClick={closeMobileMenu}
                >
                  <div className="flex items-center">
                    <ListBulletIcon />
                    <span className="ml-2">Stock</span>
                  </div>
                </Link>
              )}

              {canAccessContainers && (
                <Link
                  to="/containers"
                  className={`block px-3 py-2 rounded-md text-base font-medium transition-colors duration-200 ${linkClasses('/containers')}`}
                  onClick={closeMobileMenu}
                >
                  <div className="flex items-center">
                    <TruckIcon />
                    <span className="ml-2">Containers</span>
                  </div>
                </Link>
              )}
              
              {canAccessDashboard && (
                <Link 
                  to="/dashboard" 
                  className={`block px-3 py-2 rounded-md text-base font-medium transition-colors duration-200 ${linkClasses('/dashboard')}`}
                  onClick={closeMobileMenu}
                >
                  <div className="flex items-center">
                    <ChartBarIcon />
                    <span className="ml-2">Dashboard</span>
                  </div>
                </Link>
              )}
              
              {canAccessUsers && (
                <Link 
                  to="/users" 
                  className={`block px-3 py-2 rounded-md text-base font-medium transition-colors duration-200 ${linkClasses('/users')}`}
                  onClick={closeMobileMenu}
                >
                  <div className="flex items-center">
                    <UserGroupIcon />
                    <span className="ml-2">Users</span>
                  </div>
                </Link>
              )}
            </div>
            
            {/* Mobile User Info */}
            <div className="px-4 py-3 border-t border-secondary-200">
              <div className="flex items-center justify-between">
                <div className="text-sm text-secondary-600">
                  <span className="font-medium">{currentUser.username}</span>
                  <span className="ml-2 px-2 py-1 bg-primary-100 text-primary-800 rounded-full text-xs">
                    {currentUser.role}
                  </span>
                </div>
                
                <button
                  onClick={logout}
                  className="text-secondary-600 hover:text-secondary-900 px-3 py-2 rounded-md text-sm font-medium transition-colors duration-200"
                >
                  Logout
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  );
};

// Footer Component
const Footer: React.FC = () => {
  return (
    <footer className="bg-white border-t border-secondary-200 mt-auto">
      <div className="max-w-7xl mx-auto py-4 px-4 sm:px-6 lg:px-8">
        <div className="text-center text-sm text-secondary-500">
          &copy; 2025 {APP_NAME}. All rights reserved by Jules.
        </div>
      </div>
    </footer>
  );
};

// Shown when Firestore reports the free plan's daily quota is used up (HTTP 429)
const QuotaBanner: React.FC = () => {
  const [exceeded, setExceeded] = useState(false);
  useEffect(() => onQuotaExceeded(() => setExceeded(true)), []);
  if (!exceeded) return null;
  const reset = nextQuotaReset().toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="bg-red-600 text-white text-sm px-4 py-3 text-center" role="alert">
      <span className="font-semibold">Daily database limit reached.</span>{' '}
      The free Firebase plan allows a fixed number of reads and writes per day, and today's are used up.
      Saving and loading data will fail until the limit resets around <span className="font-semibold">{reset}</span>.
    </div>
  );
};

// Main App Component
const App: React.FC = () => {
  return (
    <AuthProvider>
      <HashRouter>
        <AppContent />
      </HashRouter>
    </AuthProvider>
  );
};

// App Content Component (separated to ensure it's within the AuthProvider)
const AppContent: React.FC = () => {
  const { currentUser, isInitialAuthLoading } = useAuth();

  if (firebaseConfigError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-secondary-50 p-4">
        <div className="max-w-lg bg-white border border-red-200 rounded-lg shadow p-6" role="alert">
          <h1 className="text-lg font-semibold text-red-700">App is not configured</h1>
          <p className="mt-2 text-sm text-secondary-700">{firebaseConfigError}</p>
        </div>
      </div>
    );
  }

  if (isInitialAuthLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-secondary-50">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-secondary-600">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-secondary-50">
      <QuotaBanner />
      <Header />
      <main className="flex-1 max-w-7xl w-full mx-auto py-6 px-4 sm:px-6 lg:px-8">
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route 
              path="/auth" 
              element={currentUser ? <Navigate to="/stock" replace /> : <AuthPage />} 
            />
            
            <Route 
              path="/stock" 
              element={
                <ProtectedRoute currentUser={currentUser}>
                  <StockPage />
                </ProtectedRoute>
              } 
            />
            
            {['/containers', '/containers/:containerId'].map(path => (
              <Route
                key={path}
                path={path}
                element={
                  <ProtectedRoute currentUser={currentUser} allowedRoles={[UserRole.ADMIN, UserRole.USER]}>
                    <ContainersPage />
                  </ProtectedRoute>
                }
              />
            ))}

            <Route 
              path="/dashboard" 
              element={
                <ProtectedRoute currentUser={currentUser} requiredRole={UserRole.ADMIN}>
                  <DashboardPage />
                </ProtectedRoute>
              } 
            />
            
            <Route 
              path="/users" 
              element={
                <ProtectedRoute currentUser={currentUser} requiredRole={UserRole.ADMIN}>
                  <UserManagementPage />
                </ProtectedRoute>
              } 
            />
            
            <Route 
              path="/" 
              element={<Navigate to="/auth" replace />} 
            />
            
            <Route 
              path="*" 
              element={<Navigate to="/auth" replace />} 
            />
          </Routes>
        </Suspense>
      </main>
      <Footer />
    </div>
  );
};

export default App;
