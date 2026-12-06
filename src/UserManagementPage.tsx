import React, { useState, useEffect } from 'react';
import { User, UserRole } from './types';
import { firebaseAuthService } from './services/firebaseService';
import { Button, Input, Select, Card, Spinner, Modal } from './components';
import { MIN_PASSWORD_LENGTH } from './constants';
import { useAuth } from './App';
import { logger } from './utils/logger';

const UserManagementPage: React.FC = () => {
  const { currentUser, logout } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modal states
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showAdminPasswordModal, setShowAdminPasswordModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [pendingAction, setPendingAction] = useState<'create' | 'edit' | 'delete' | null>(null);

  // Form state
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    role: ''
  });
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  // Edit form state
  const [editFormData, setEditFormData] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    role: ''
  });
  const [editFormErrors, setEditFormErrors] = useState<Record<string, string>>({});

  // Admin password state
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPasswordError, setAdminPasswordError] = useState('');

  const loadUsers = async () => {
    try {
      setIsLoading(true);
      const userList = await firebaseAuthService.getAllUsers();
      setUsers(userList);
    } catch (error) {
      logger.error('Failed to load users:', error);
      setMessage({ type: 'error', text: 'Failed to load users' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const resetForm = () => {
    setFormData({
      username: '',
      password: '',
      confirmPassword: '',
      role: ''
    });
    setFormErrors({});
  };

  const resetEditForm = () => {
    setEditFormData({
      username: '',
      password: '',
      confirmPassword: '',
      role: ''
    });
    setEditFormErrors({});
  };

  const resetAdminPassword = () => {
    setAdminPassword('');
    setAdminPasswordError('');
  };

  const validateAdminPassword = async (): Promise<boolean> => {
    if (!adminPassword) {
      setAdminPasswordError('Admin password is required');
      return false;
    }

    try {
      // Verify admin password using Firebase Auth re-authentication
      const isValid = await firebaseAuthService.verifyAdminPassword(adminPassword);
      if (!isValid) {
        setAdminPasswordError('Invalid admin password');
        return false;
      }
      return true;
    } catch (error) {
      setAdminPasswordError('Failed to verify admin password');
      return false;
    }
  };

  const validateForm = () => {
    const errors: Record<string, string> = {};

    if (!formData.username.trim()) {
      errors.username = 'Username is required';
    } else if (formData.username.trim().length < 3) {
      errors.username = 'Username must be at least 3 characters';
    } else if (users.some(user => user.username === formData.username.trim())) {
      errors.username = 'Username already exists';
    }

    if (!formData.password) {
      errors.password = 'Password is required';
    } else if (formData.password.length < MIN_PASSWORD_LENGTH) {
      errors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
    }

    if (!formData.confirmPassword) {
      errors.confirmPassword = 'Please confirm your password';
    } else if (formData.password !== formData.confirmPassword) {
      errors.confirmPassword = 'Passwords do not match';
    }

    if (!formData.role) {
      errors.role = 'Role is required';
    }

    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const validateEditForm = () => {
    const errors: Record<string, string> = {};

    if (!editFormData.username.trim()) {
      errors.username = 'Username is required';
    } else if (editFormData.username.trim().length < 3) {
      errors.username = 'Username must be at least 3 characters';
    } else if (users.some(user => user.username === editFormData.username.trim() && user.id !== editingUser?.id)) {
      errors.username = 'Username already exists';
    }

    if (editFormData.password && editFormData.password.length < MIN_PASSWORD_LENGTH) {
      errors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
    }

    if (editFormData.password && !editFormData.confirmPassword) {
      errors.confirmPassword = 'Please confirm your password';
    } else if (editFormData.password && editFormData.password !== editFormData.confirmPassword) {
      errors.confirmPassword = 'Passwords do not match';
    }

    if (!editFormData.role) {
      errors.role = 'Role is required';
    }

    setEditFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const checkLastAdmin = (userId?: string): boolean => {
    const adminUsers = users.filter(user => user.role === UserRole.ADMIN);
    if (userId) {
      // Check if this would be the last admin being deleted
      const remainingAdmins = adminUsers.filter(user => user.id !== userId);
      return remainingAdmins.length === 0;
    }
    return adminUsers.length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;

    // Check if admin password is required
    if (!adminPassword) {
      setPendingAction('create');
      setShowAdminPasswordModal(true);
      return;
    }

    setIsSubmitting(true);
    setMessage(null);

    try {
      // Get current user's email
      const currentUserEmail = await firebaseAuthService.getCurrentUserEmail();
      if (!currentUserEmail) {
        throw new Error('Unable to get current user email');
      }

      const newUser = await firebaseAuthService.createUser({
        username: formData.username.trim(),
        password: formData.password,
        role: formData.role as UserRole
      }, currentUserEmail, adminPassword);
      setUsers(prev => [...prev, newUser]);
      resetForm();
      resetAdminPassword();
      setMessage({ type: 'success', text: 'User created successfully!' });
    } catch (error) {
      logger.error('Failed to create user:', error);
      setMessage({ 
        type: 'error', 
        text: error instanceof Error ? error.message : 'Failed to create user' 
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditUser = (user: User) => {
    setEditingUser(user);
    setEditFormData({
      username: user.username,
      password: '',
      confirmPassword: '',
      role: user.role
    });
    setEditFormErrors({});
    setShowEditModal(true);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEditForm() || !editingUser) return;

    // Check if admin password is required
    if (!adminPassword) {
      setPendingAction('edit');
      setShowAdminPasswordModal(true);
      return;
    }

    // Verify admin password
    const isValidPassword = await validateAdminPassword();
    if (!isValidPassword) {
      return;
    }

    setIsSubmitting(true);
    setMessage(null);

    try {
      const updatedUser = await firebaseAuthService.updateUser(editingUser.id, {
        username: editFormData.username.trim(),
        password: editFormData.password || undefined, // Only update if password is provided
        role: editFormData.role as UserRole
      });

      setUsers(prev => prev.map(user => 
        user.id === editingUser.id ? updatedUser : user
      ));
      setShowEditModal(false);
      setEditingUser(null);
      resetEditForm();
      resetAdminPassword();
      setMessage({ type: 'success', text: 'User updated successfully!' });
    } catch (error) {
      logger.error('Failed to update user:', error);
      setMessage({ 
        type: 'error', 
        text: error instanceof Error ? error.message : 'Failed to update user' 
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteUser = (user: User) => {
    // Check if this would delete the last admin
    if (checkLastAdmin(user.id)) {
      setMessage({ 
        type: 'error', 
        text: 'Cannot delete the last admin user. At least one admin must remain in the system.' 
      });
      return;
    }

    setDeletingUser(user);
    setShowDeleteModal(true);
  };

  const confirmDeleteUser = async () => {
    if (!deletingUser) return;

    // Check if admin password is required
    if (!adminPassword) {
      setPendingAction('delete');
      setShowAdminPasswordModal(true);
      return;
    }

    // Verify admin password
    const isValidPassword = await validateAdminPassword();
    if (!isValidPassword) {
      return;
    }

    setIsSubmitting(true);
    setMessage(null);

    try {
      await firebaseAuthService.deleteUser(deletingUser.id);
      setUsers(prev => prev.filter(user => user.id !== deletingUser.id));
      setShowDeleteModal(false);
      setDeletingUser(null);
      resetAdminPassword();
      setMessage({ type: 'success', text: 'User deleted successfully!' });
      
      // If the user deleted their own account, log them out
      if (currentUser?.id === deletingUser.id) {
        setTimeout(() => {
          logout();
        }, 2000); // Give them 2 seconds to see the success message
      }
    } catch (error) {
      logger.error('Failed to delete user:', error);
      setMessage({ 
        type: 'error', 
        text: error instanceof Error ? error.message : 'Failed to delete user' 
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAdminPasswordSubmit = async () => {
    const isValidPassword = await validateAdminPassword();
    if (!isValidPassword) {
      return;
    }

    setShowAdminPasswordModal(false);
    setPendingAction(null);

    // Execute the pending action
    if (pendingAction === 'create') {
      handleSubmit(new Event('submit') as any);
    } else if (pendingAction === 'edit') {
      handleEditSubmit(new Event('submit') as any);
    } else if (pendingAction === 'delete') {
      confirmDeleteUser();
    }
  };

  const roleOptions = [
    { value: UserRole.USER, label: 'User' },
    { value: UserRole.ADMIN, label: 'Admin' },
    { value: UserRole.VIEWER, label: 'Viewer'},
    { value: UserRole.STOCKIN, label: 'Stock In'},
    { value: UserRole.STOCKOUT, label: 'Stock Out'}
  ];

  const formatRole = (role: string) => {
    return role.charAt(0).toUpperCase() + role.slice(1).toLowerCase();
  };

  const getRoleBadgeColor = (role: UserRole) => {
    switch (role) {
      case UserRole.ADMIN:
        return 'bg-red-100 text-red-800 border-red-200';
      case UserRole.USER:
        return 'bg-green-100 text-green-800 border-green-200';
      case UserRole.VIEWER:
        return 'bg-gray-100 text-gray-800 border-gray-200';
      case UserRole.STOCKIN:
        return 'bg-green-100 text-green-800 border-green-200';
      case UserRole.STOCKOUT:
        return 'bg-orange-100 text-orange-800 border-orange-200';
      default:
        return 'bg-secondary-100 text-secondary-800 border-secondary-200';
    }
  };

  const getRoleIcon = (role: UserRole) => {
    switch (role) {
      case UserRole.ADMIN:
        return 'A';
      case UserRole.USER:
        return 'U';
      case UserRole.VIEWER:
        return 'V';
      case UserRole.STOCKIN:
        return 'I';
      case UserRole.STOCKOUT:
        return 'O';
      default:
        return 'U';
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
        <h1 className="text-2xl font-bold text-secondary-900">User Management</h1>
        <div className="text-sm text-secondary-600">
          Total users: <span className="font-medium text-primary-600">{users.length}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Create User Form */}
        <Card title="Create New User">
          {message && (
            <div className={`mb-4 p-4 rounded-md ${
              message.type === 'success' 
                ? 'bg-green-50 border border-green-300 text-green-700' 
                : 'bg-red-50 border border-red-300 text-red-700'
            }`}>
              {message.text}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Username"
              value={formData.username}
              onChange={(value) => setFormData(prev => ({ ...prev, username: value }))}
              placeholder="Enter username"
              error={formErrors.username}
              required
            />

            <Input
              label="Password"
              type="password"
              value={formData.password}
              onChange={(value) => setFormData(prev => ({ ...prev, password: value }))}
              placeholder="Enter password"
              error={formErrors.password}
              required
            />

            <Input
              label="Confirm Password"
              type="password"
              value={formData.confirmPassword}
              onChange={(value) => setFormData(prev => ({ ...prev, confirmPassword: value }))}
              placeholder="Confirm password"
              error={formErrors.confirmPassword}
              required
            />

            <Select
              label="Role"
              value={formData.role}
              onChange={(value) => setFormData(prev => ({ ...prev, role: value }))}
              options={roleOptions}
              error={formErrors.role}
              required
            />

            <div className="flex justify-end space-x-3 pt-4">
              <Button variant="secondary" onClick={resetForm}>
                Reset
              </Button>
              <Button type="submit" isLoading={isSubmitting}>
                Create User
              </Button>
            </div>
          </form>
        </Card>

        {/* Users List */}
        <Card title="Existing Users">
          <div className="space-y-3">
            {users.length === 0 ? (
              <div className="text-center py-8 text-secondary-500">
                <div className="w-16 h-16 bg-secondary-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-secondary-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                  </svg>
                </div>
                <p className="font-medium">No users found</p>
                <p className="text-sm text-secondary-400 mt-1">Create your first user to get started</p>
              </div>
            ) : (
              users.map((user) => (
                <div key={user.id} className="p-4 bg-white rounded-lg border border-secondary-200 hover:shadow-sm transition-shadow duration-200">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between space-y-3 sm:space-y-0">
                    <div className="flex items-center space-x-3">
                      <div className="flex-shrink-0 w-10 h-10 bg-primary-100 rounded-full flex items-center justify-center">
                        <span className="text-sm font-bold text-primary-700">{getRoleIcon(user.role)}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-secondary-900 truncate">
                          {user.username}
                          {currentUser?.id === user.id && (
                            <span className="ml-2 px-2 py-1 bg-primary-100 text-primary-800 rounded-full text-xs">
                              You
                            </span>
                          )}
                        </p>
                        <p className="text-sm text-secondary-600 truncate">ID: {user.id}</p>
                        <p className="text-xs text-secondary-500">
                          Created: {new Date(user.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row items-start sm:items-center space-y-2 sm:space-y-0 sm:space-x-2">
                      <span className={`px-3 py-1 text-sm font-medium rounded-full border ${getRoleBadgeColor(user.role)}`}>
                        {formatRole(user.role)}
                      </span>
                      <div className="flex space-x-1">
                        <button
                          onClick={() => handleEditUser(user)}
                          className="p-2 text-primary-600 hover:text-primary-900 hover:bg-primary-50 rounded-md transition-colors duration-200"
                          title="Edit User"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleDeleteUser(user)}
                          className={`p-2 rounded-md transition-colors duration-200 ${
                            checkLastAdmin(user.id)
                              ? 'text-gray-400 cursor-not-allowed'
                              : 'text-red-600 hover:text-red-900 hover:bg-red-50'
                          }`}
                          title={checkLastAdmin(user.id) ? "Cannot delete the last admin user" : "Delete User"}
                          disabled={checkLastAdmin(user.id)}
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {users.length > 0 && (
            <div className="mt-4 pt-4 border-t border-secondary-200">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                <div>
                  <div className="text-lg font-bold text-red-600">
                    {users.filter(u => u.role === UserRole.ADMIN).length}
                  </div>
                  <div className="text-xs text-secondary-600">Admins</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-green-600">
                    {users.filter(u => u.role === UserRole.USER).length}
                  </div>
                  <div className="text-xs text-secondary-600">Users</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-green-600">
                    {users.filter(u => u.role === UserRole.STOCKIN).length}
                  </div>
                  <div className="text-xs text-secondary-600">Stock In</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-orange-600">
                    {users.filter(u => u.role === UserRole.STOCKOUT).length}
                  </div>
                  <div className="text-xs text-secondary-600">Stock Out</div>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Edit User Modal */}
      <Modal
        isOpen={showEditModal}
        onClose={() => {
          setShowEditModal(false);
          setEditingUser(null);
          resetEditForm();
        }}
        title="Edit User"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4">
          <Input
            label="Username"
            value={editFormData.username}
            onChange={(value) => setEditFormData(prev => ({ ...prev, username: value }))}
            placeholder="Enter username"
            error={editFormErrors.username}
            required
          />

          <Input
            label="Password (leave blank to keep current)"
            type="password"
            value={editFormData.password}
            onChange={(value) => setEditFormData(prev => ({ ...prev, password: value }))}
            placeholder="Enter new password (optional)"
            error={editFormErrors.password}
          />

          <Input
            label="Confirm Password"
            type="password"
            value={editFormData.confirmPassword}
            onChange={(value) => setEditFormData(prev => ({ ...prev, confirmPassword: value }))}
            placeholder="Confirm new password"
            error={editFormErrors.confirmPassword}
          />

          <Select
            label="Role"
            value={editFormData.role}
            onChange={(value) => setEditFormData(prev => ({ ...prev, role: value }))}
            options={roleOptions}
            error={editFormErrors.role}
            required
          />

          <div className="flex justify-end space-x-3 pt-4">
            <Button 
              variant="secondary" 
              onClick={() => {
                setShowEditModal(false);
                setEditingUser(null);
                resetEditForm();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" isLoading={isSubmitting}>
              Update User
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete User Confirmation Modal */}
      <Modal
        isOpen={showDeleteModal}
        onClose={() => {
          setShowDeleteModal(false);
          setDeletingUser(null);
        }}
        title="Delete User"
      >
        <div className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-md p-4">
            <div className="flex">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-red-400" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3">
                <h3 className="text-sm font-medium text-red-800">
                  Are you sure you want to delete this user?
                </h3>
                <div className="mt-2 text-sm text-red-700">
                  <p>
                    This action cannot be undone. The user <strong>{deletingUser?.username}</strong> will be permanently removed from the system.
                  </p>
                  {currentUser?.id === deletingUser?.id && (
                    <p className="mt-2 font-medium">
                      ⚠️ Warning: You are about to delete your own account. You will be logged out immediately.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end space-x-3">
            <Button 
              variant="secondary" 
              onClick={() => {
                setShowDeleteModal(false);
                setDeletingUser(null);
              }}
            >
              Cancel
            </Button>
            <Button 
              variant="danger" 
              onClick={confirmDeleteUser}
              isLoading={isSubmitting}
            >
              Delete User
            </Button>
          </div>
        </div>
      </Modal>

      {/* Admin Password Modal */}
      <Modal
        isOpen={showAdminPasswordModal}
        onClose={() => {
          setShowAdminPasswordModal(false);
          setPendingAction(null);
          resetAdminPassword();
        }}
        title="System Admin Password Required"
      >
        <div className="space-y-4">
          <div className="bg-green-50 border border-green-200 rounded-md p-4">
            <div className="flex">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-green-400" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3">
                <h3 className="text-sm font-medium text-green-800">
                  System Admin Password Required
                </h3>
                <div className="mt-2 text-sm text-green-700">
                  <p>
                    This action requires system admin authentication. Please enter the system admin password to continue.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <Input
            label="System Admin Account Password (the one you use to log in)"
            type="password"
            value={adminPassword}
            onChange={setAdminPassword}
            placeholder="Enter the system admin password"
            error={adminPasswordError}
            required
          />

          <div className="flex justify-end space-x-3">
            <Button 
              variant="secondary" 
              onClick={() => {
                setShowAdminPasswordModal(false);
                setPendingAction(null);
                resetAdminPassword();
              }}
            >
              Cancel
            </Button>
            <Button 
              onClick={handleAdminPasswordSubmit}
              isLoading={isSubmitting}
            >
              Verify & Continue
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default UserManagementPage;
