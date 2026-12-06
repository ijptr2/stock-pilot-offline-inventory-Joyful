import { 
  collection, 
  doc, 
  getDocs, 
  getDoc, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  limit,
  serverTimestamp,
  setDoc
} from 'firebase/firestore';
import { 
  createUserWithEmailAndPassword, 
  signInWithEmailAndPassword, 
  signOut,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  
} from 'firebase/auth';

import { User, UserRole } from '../types';
import { getFirebase, COLLECTIONS, hashPassword, generateSalt, timestampToISO } from '../utils/firebaseUtils';
import { cache } from '../utils/cache';

export const authService = {
  // Initialize auth service (no auto-creation of admin user)
  async init(): Promise<void> {
    // Firebase auth service initialized (manual admin setup, no auto-creation)
  },

  // Check if system needs bootstrap (admin user already exists)
  async needsBootstrap(): Promise<boolean> {
    // Admin user already exists, no bootstrap needed
    return false;
  },

  // Check if any admin users exist (admin user already exists)
  async hasAdminUsers(): Promise<boolean> {
    // Admin user already exists
    return true;
  },

  // Get username mapping from Firestore
  async getUsernameMapping(username: string): Promise<any> {
    try {
      const q = query(
        collection(getFirebase().db, COLLECTIONS.USERNAME_MAPPING),
        where('username', '==', username),
        limit(1)
      );
      const querySnapshot = await getDocs(q);
      
      if (!querySnapshot.empty) {
        const doc = querySnapshot.docs[0];
        return { id: doc.id, ...doc.data() };
      }
      return null;
    } catch (error) {
      return null;
    }
  },

  // Create username mapping
  async createUsernameMapping(username: string, email: string, userId: string): Promise<void> {
    try {
      // Use addDoc to let Firestore auto-generate the document ID
      await addDoc(collection(getFirebase().db, COLLECTIONS.USERNAME_MAPPING), {
        username,
        email,
        userId,
        createdAt: serverTimestamp()
      });
    } catch (error) {
      console.error('Error creating username mapping:', error);
      throw error;
    }
  },

  // Create user role mapping
  async createUserRoleMapping(firebaseUid: string, role: UserRole): Promise<void> {
    try {
      await setDoc(doc(getFirebase().db, 'user_roles', firebaseUid), {
        role,
        createdAt: serverTimestamp()
      });
      console.log(`Created user role mapping for ${firebaseUid} with role ${role}`);
    } catch (error) {
      console.error('Error creating user role mapping:', error);
      throw error;
    }
  },

  // Ensure user role mapping exists (for existing users)
  async ensureUserRoleMapping(firebaseUid: string, role: UserRole): Promise<void> {
    try {
      const userRoleDoc = await getDoc(doc(getFirebase().db, 'user_roles', firebaseUid));
      if (!userRoleDoc.exists()) {
        console.log(`User role mapping not found for ${firebaseUid}, creating with role ${role}`);
        await this.createUserRoleMapping(firebaseUid, role);
      } else {
        console.log(`User role mapping already exists for ${firebaseUid}`);
      }
    } catch (error) {
      console.error('Error ensuring user role mapping:', error);
      // If there's an error, try to create the mapping anyway
      try {
        await this.createUserRoleMapping(firebaseUid, role);
      } catch (createError) {
        console.error('Failed to create user role mapping as fallback:', createError);
        throw createError;
      }
    }
  },

  // Login with username and password
  async login(username: string, password: string): Promise<User | null> {
    try {
      console.log('Login attempt for username:', username);
      
      // Get username mapping
      const mapping = await this.getUsernameMapping(username);
      console.log('Username mapping found:', mapping);
      
      if (!mapping) {
        console.log('No username mapping found');
        return null;
      }

      // Sign in with Firebase using email
      const userCredential = await signInWithEmailAndPassword(getFirebase().auth, mapping.email, password);
      const firebaseUser = userCredential.user;

      // Get user data from Firestore
      const userDoc = await getDoc(doc(getFirebase().db, COLLECTIONS.USERS, mapping.userId));
      if (!userDoc.exists()) {
        console.log('User document not found in Firestore');
        return null;
      }

      const userData = userDoc.data();
      console.log('User data from Firestore:', userData);
      
      // Ensure user role mapping exists for Firestore rules
      await this.ensureUserRoleMapping(firebaseUser.uid, userData.role);
      console.log('User role mapping ensured');

      const user: User = {
        id: userDoc.id,
        username: userData.username,
        password: userData.password, // This is the hashed password
        salt: userData.salt,
        role: userData.role,
        createdAt: timestampToISO(userData.createdAt)
      };

      console.log('Login successful, returning user:', user);
      return user;
    } catch (error) {
      console.error('Login error:', error);
      return null;
    }
  },

  // Logout
  logout(): void {
    // Clear user-specific cache before logout
    const currentUser = getFirebase().auth.currentUser;
    if (currentUser) {
      // Get the email before signing out
      const email = currentUser.email;
      
      // Clear cache first (this won't make Firestore calls)
      cache.clear();
      
      // Sign out after clearing cache
      signOut(getFirebase().auth);
    } else {
      // No user to sign out, just clear cache
      cache.clear();
    }
  },

  // Get current user
  async getCurrentUser(): Promise<User | null> {
    return new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(getFirebase().auth, async (firebaseUser) => {
        unsubscribe();
        
        if (!firebaseUser) {
          resolve(null);
          return;
        }

        try {
          // Double-check if user is still authenticated before making Firestore calls
          const currentUser = getFirebase().auth.currentUser;
          if (!currentUser || currentUser.uid !== firebaseUser.uid) {
            console.log('User authentication state changed during getCurrentUser');
            resolve(null);
            return;
          }

          // Additional check: ensure user is still signed in
          if (!currentUser.email) {
            console.log('User has no email, cannot proceed with getCurrentUser');
            resolve(null);
            return;
          }

          // Find user mapping by email
          const q = query(
            collection(getFirebase().db, COLLECTIONS.USERNAME_MAPPING),
            where('email', '==', firebaseUser.email),
            limit(1)
          );
          const querySnapshot = await getDocs(q);
          
          if (querySnapshot.empty) {
            console.log('No username mapping found for current user');
            resolve(null);
            return;
          }

          const mapping = querySnapshot.docs[0].data();
          
          // Get user data
          const userDoc = await getDoc(doc(getFirebase().db, COLLECTIONS.USERS, mapping.userId));
          if (!userDoc.exists()) {
            console.log('User document not found in Firestore');
            resolve(null);
            return;
          }

          const userData = userDoc.data();
          
          // Ensure user role mapping exists (critical for Firestore access)
          await this.ensureUserRoleMapping(firebaseUser.uid, userData.role);
          
          const user: User = {
            id: userDoc.id,
            username: userData.username,
            password: userData.password,
            salt: userData.salt,
            role: userData.role,
            createdAt: timestampToISO(userData.createdAt)
          };

          resolve(user);
        } catch (error) {
          console.error('Error getting current user:', error);
          resolve(null);
        }
      });
    });
  },

  // Create new user
  async createUser(userData: { username: string; password: string; role: UserRole }, adminEmail: string, adminPassword: string): Promise<User> {
    try {
      // Check if username already exists
      const existingMapping = await this.getUsernameMapping(userData.username);
      if (existingMapping) {
        throw new Error('Username already exists');
      }

      // Generate email for Firebase Auth (username + random suffix)
      const email = `${userData.username}_${Date.now()}@stockapp.local`;
      
      // Store current admin user info
      const currentAdminUser = getFirebase().auth.currentUser;
      if (!currentAdminUser) {
        throw new Error('Admin must be logged in to create users');
      }
      
      // Create Firebase Auth user (this signs in as the new user)
      const userCredential = await createUserWithEmailAndPassword(getFirebase().auth, email, userData.password);
      const firebaseUser = userCredential.user;
      
      // CRITICAL: Create user role mapping immediately for the new user
      await this.createUserRoleMapping(firebaseUser.uid, userData.role);

      // Hash password for storage
      const salt = generateSalt();
      const hashedPassword = await hashPassword(userData.password, salt);

      // Create user document in Firestore
      const userDocRef = await addDoc(collection(getFirebase().db, COLLECTIONS.USERS), {
        username: userData.username,
        password: hashedPassword,
        salt,
        role: userData.role,
        firebaseUid: firebaseUser.uid, // Store the Firebase Auth UID for reference
        createdAt: serverTimestamp()
      });

      // Create username mapping
      await this.createUsernameMapping(userData.username, email, userDocRef.id);

      const user: User = {
        id: userDocRef.id,
        username: userData.username,
        password: hashedPassword,
        salt,
        role: userData.role,
        createdAt: new Date().toISOString()
      };

      console.log(`Successfully created user ${userData.username} with role ${userData.role}`);
      return user;
    } catch (error) {
      console.error('Error creating user:', error);
      throw error;
    }
  },

  // Get all users (NO CACHING for security - contains sensitive data)
  async getAllUsers(): Promise<User[]> {
    try {
      // Security: Never cache user data as it contains sensitive information
      const querySnapshot = await getDocs(collection(getFirebase().db, COLLECTIONS.USERS));
      return querySnapshot.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          username: data.username,
          password: data.password, // This is hashed, but still sensitive
          salt: data.salt, // This is sensitive
          role: data.role,
          createdAt: timestampToISO(data.createdAt)
        };
      });
    } catch (error) {
      console.error('Error getting all users:', error);
      return [];
    }
  },

  // Update user
  async updateUser(userId: string, updates: { username?: string; password?: string; role?: UserRole }): Promise<User> {
    try {
      const userRef = doc(getFirebase().db, COLLECTIONS.USERS, userId);
      const userDoc = await getDoc(userRef);
      
      if (!userDoc.exists()) {
        throw new Error('User not found');
      }

      const userData = userDoc.data();
      const updateData: any = {};

      // Check if username already exists (excluding current user)
      if (updates.username && updates.username !== userData.username) {
        const existingMapping = await this.getUsernameMapping(updates.username);
        if (existingMapping) {
          throw new Error('Username already exists');
        }
        updateData.username = updates.username;
      }

      // Update password if provided
      if (updates.password) {
        const salt = generateSalt();
        const hashedPassword = await hashPassword(updates.password, salt);
        updateData.password = hashedPassword;
        updateData.salt = salt;
      }

      // Update role if provided
      if (updates.role) {
        updateData.role = updates.role;
        
        // Update the user role mapping if role changed and we have firebaseUid
        if (userData.firebaseUid && updates.role !== userData.role) {
          await this.createUserRoleMapping(userData.firebaseUid, updates.role);
        }
      }

      await updateDoc(userRef, updateData);

      return {
        id: userId,
        username: updateData.username || userData.username,
        password: updateData.password || userData.password,
        salt: updateData.salt || userData.salt,
        role: updateData.role || userData.role,
        createdAt: timestampToISO(userData.createdAt)
      };
    } catch (error) {
      console.error('Error updating user:', error);  
      throw error;
    }
  },

  // Delete user
  async deleteUser(userId: string): Promise<void> {
    try {
      // Get user data first
      const userDoc = await getDoc(doc(getFirebase().db, COLLECTIONS.USERS, userId));
      if (!userDoc.exists()) {
        throw new Error('User not found');
      }

      const userData = userDoc.data();

      // Delete user role mapping if firebaseUid exists
      if (userData.firebaseUid) {
        try {
          await deleteDoc(doc(getFirebase().db, 'user_roles', userData.firebaseUid));
        } catch (error) {
          console.warn('Could not delete user role mapping:', error);
        }
      }

      // Delete username mapping
      const q = query(
        collection(getFirebase().db, COLLECTIONS.USERNAME_MAPPING),
        where('username', '==', userData.username),
        limit(1)
      );
      const mappingSnapshot = await getDocs(q);
      
      if (!mappingSnapshot.empty) {
        await deleteDoc(doc(getFirebase().db, COLLECTIONS.USERNAME_MAPPING, mappingSnapshot.docs[0].id));
      }

      // Delete user document
      await deleteDoc(doc(getFirebase().db, COLLECTIONS.USERS, userId));
    } catch (error) {
      console.error('Error deleting user:', error);
      throw error;
    }
  },

  // Verify admin password
  async verifyAdminPassword(password: string): Promise<boolean> {
    try {
      // Check against the admin secret from environment variables
      const adminSecret = import.meta.env.VITE_ADMIN_SECRET;
      if (!adminSecret) {
        console.error('VITE_ADMIN_SECRET not found in environment variables');
        return false;
      }

      // Compare the provided password with the admin secret
      return password === adminSecret;
    } catch (error) {
      console.error('Error verifying admin password:', error);
      return false;
    }
  },

  // Get current user's email from Firebase Auth
  async getCurrentUserEmail(): Promise<string | null> {
    try {
      const { auth } = getFirebase();
      const user = auth.currentUser;
      return user?.email || null;
    } catch (error) {
      console.error('Error getting current user email:', error);
      return null;
    }
  }
};