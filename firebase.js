import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: 'AIzaSyB8Q6Ekb2njyr2ISa6n1w9ElAFBbltAYko',
  authDomain: 'watch2gether-29e5b.firebaseapp.com',
  projectId: 'watch2gether-29e5b',
  storageBucket: 'watch2gether-29e5b.firebasestorage.app',
  messagingSenderId: '469455097520',
  appId: '1:469455097520:web:648a8a874cd85381bc7575',
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

let authSessionPromise = null;
const AUTH_STATE_WAIT_TIMEOUT_MS = 3000;
const AUTH_SIGN_IN_TIMEOUT_MS = 10000;

function timeoutAfter(ms, code) {
  return new Promise((_, reject) => {
    setTimeout(() => {
      const error = new Error(code);
      error.code = code;
      reject(error);
    }, ms);
  });
}

function waitForInitialAuthState() {
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      unsubscribe();
      resolve(user ?? null);
    }, () => {
      unsubscribe();
      resolve(null);
    });
  });
}

export async function ensureFirebaseSession() {
  if (auth.currentUser) {
    return auth.currentUser;
  }

  if (!authSessionPromise) {
    authSessionPromise = (async () => {
      const initialUser = await Promise.race([
        waitForInitialAuthState(),
        new Promise((resolve) => {
          setTimeout(() => resolve(null), AUTH_STATE_WAIT_TIMEOUT_MS);
        }),
      ]);

      if (initialUser) {
        return initialUser;
      }
      if (auth.currentUser) {
        return auth.currentUser;
      }

      const credentials = await Promise.race([
        signInAnonymously(auth),
        timeoutAfter(AUTH_SIGN_IN_TIMEOUT_MS, 'AUTH_BOOTSTRAP_TIMEOUT'),
      ]);
      return credentials.user;
    })().catch((error) => {
      authSessionPromise = null;
      throw error;
    });
  }

  return authSessionPromise;
}
