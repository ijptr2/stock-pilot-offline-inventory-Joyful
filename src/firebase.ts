// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";
import { logger } from './utils/logger';

// Your web app's Firebase configuration
const firebaseConfig = {
    
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
};

// Lazy initialization variables
let app: any = null;
let auth: any = null;
let db: any = null;

// Fail loudly when the config is missing (e.g. no .env locally): otherwise every
// Firestore call fails and the app just reports "user not found".
const missingConfig = Object.entries(firebaseConfig)
  .filter(([, value]) => !value)
  .map(([key]) => key);

// Message shown by the app instead of the login page when the build has no Firebase config
export const firebaseConfigError: string | null = missingConfig.length > 0
  ? `Firebase config missing: ${missingConfig.map(k => k.replace(/([A-Z])/g, '_$1').toUpperCase()).map(k => `VITE_FIREBASE_${k}`).join(', ')}. ` +
    'Create a .env file from .env.example (VITE_FIREBASE_* values) and restart the dev server, ' +
    'or set the matching GitHub secrets for CI builds.'
  : null;

// Lazy initialization function
export const initializeFirebase = () => {
  if (!app) {
    if (missingConfig.length > 0) {
      throw new Error(firebaseConfigError ?? 'Firebase config missing');
    }
    // Initialize Firebase
    app = initializeApp(firebaseConfig);
    
    // Initialize Firebase services
    auth = getAuth(app);
    // Keep a local copy of Firestore data in IndexedDB (shared across tabs). Live listeners that
    // reconnect within ~30 minutes are then only billed for documents that changed, which matters
    // on the free plan's 50k reads/day.
    try {
      db = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
      });
    } catch (error) {
      logger.warn('Persistent Firestore cache unavailable, using memory cache:', error);
      db = getFirestore(app);
    }
  }
  
  return { app, auth, db };
};

// Get Firebase services (initializes if needed)
export const getFirebaseServices = () => {
  if (!app) {
    return initializeFirebase();
  }
  return { app, auth, db };
};
