import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
// getReactNativePersistence only exists in Firebase's React Native build. Metro picks that
// build automatically; tsconfig.json "paths" points TypeScript at the matching typings.
import { getAuth, getReactNativePersistence, initializeAuth, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

// Values come from .env (see .env.example). Expo inlines EXPO_PUBLIC_* at build
// time. These identify the Firebase project; access is controlled by the
// Firestore security rules (firestore.rules), not by hiding these values.
const config = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

/** False until .env is filled in. The app is fully usable without it (no backup). */
export const isFirebaseConfigured = Boolean(config.apiKey && config.projectId && config.appId);

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  firestore: Firestore;
}

let services: FirebaseServices | null = null;

/** Lazily initialised; returns null when Firebase isn't configured. */
export function getFirebase(): FirebaseServices | null {
  if (!isFirebaseConfigured) return null;
  if (services) return services;

  const app = getApps()[0] ?? initializeApp(config);
  let auth: Auth;
  try {
    // AsyncStorage persistence keeps the user signed in across app restarts.
    auth = initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
  } catch {
    // Already initialised (happens on fast refresh during development).
    auth = getAuth(app);
  }
  services = { app, auth, firestore: getFirestore(app) };
  return services;
}
