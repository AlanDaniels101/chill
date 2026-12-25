import { router } from 'expo-router';
import { useContext, createContext, type PropsWithChildren, useEffect, useState } from 'react';
import { AppState, Platform, PermissionsAndroid } from 'react-native';
import { showMessage } from 'react-native-flash-message';
import { MaterialIcons } from '@expo/vector-icons';

import { getApp } from '@react-native-firebase/app';
import { getAuth } from '@react-native-firebase/auth'
import { getDatabase } from '@react-native-firebase/database';
import { getMessaging, AuthorizationStatus } from '@react-native-firebase/messaging';
import { FirebaseAuthTypes } from '@react-native-firebase/auth';
import {
  ReactNativeFirebaseAppCheckProvider,
  initializeAppCheck,
  getToken,
} from '@react-native-firebase/app-check';
import * as Application from 'expo-application';
import { deleteUserProfileImage } from './utils/profileImage';
import { isDriftNotificationType, isHangoutNotificationType } from './constants';

type AppCheckStatus = 'pending' | 'success' | 'empty' | 'error';

const requestNotificationPermission = async () => {
  try {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    } else {
      // For iOS, use Firebase Messaging's permission request
      const authStatus = await getMessaging().requestPermission();
      return (
        authStatus === AuthorizationStatus.AUTHORIZED ||
        authStatus === AuthorizationStatus.PROVISIONAL
      );
    }
  } catch (error) {
    console.error('Error requesting notification permission:', error);
    return false;
  }
};

const checkNotificationPermission = async () => {
  try {
    if (Platform.OS === 'android') {
      return await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
    } else {
      // For iOS, use Firebase Messaging's permission check
      const authStatus = await getMessaging().hasPermission();
      return (
        authStatus === AuthorizationStatus.AUTHORIZED ||
        authStatus === AuthorizationStatus.PROVISIONAL
      );
    }
  } catch (error) {
    console.error('Error checking notification permission:', error);
    return false;
  }
};

/** Gather device/environment info for logging (e.g. phone auth attempts). */
const getDeviceInfo = async (): Promise<Record<string, unknown>> => {
  try {
    const info: Record<string, unknown> = {
      platform: Platform.OS,
      platformVersion: Platform.Version,
      applicationId: Application.applicationId ?? null,
      nativeBuildVersion: Application.nativeBuildVersion ?? null,
      nativeApplicationVersion: Application.nativeApplicationVersion ?? null,
      isDev: __DEV__,
    };
    if (Platform.OS === 'android') {
      try {
        info.androidId = Application.getAndroidId();
      } catch {
        info.androidId = null;
      }
    }
    return info;
  } catch (e) {
    return { error: (e as Error)?.message ?? 'unknown' };
  }
};

// Initialize App Check early, before any Firebase services are used
// Following the official React Native Firebase documentation pattern:
// https://rnfirebase.io/app-check/usage
const setupAppCheck = async (
  onStatusChange?: (status: AppCheckStatus) => void,
  onErrorChange?: (error: string | null) => void,
) => {
  try {
    onStatusChange?.('pending');
    onErrorChange?.(null);

    // Modular API (RNFB v25+): construct provider, then initializeAppCheck
    // https://rnfirebase.io/app-check/usage
    const rnfbProvider = new ReactNativeFirebaseAppCheckProvider();

    // Local-only debug tokens from .env.local (EXPO_PUBLIC_*). Omitted in release
    // because __DEV__ is false; keep tokens out of git / EAS production env.
    const androidDebugToken = process.env.EXPO_PUBLIC_APP_CHECK_DEBUG_TOKEN_ANDROID;
    const appleDebugToken = process.env.EXPO_PUBLIC_APP_CHECK_DEBUG_TOKEN_APPLE;

    rnfbProvider.configure({
      android: {
        provider: __DEV__ ? 'debug' : 'playIntegrity',
        ...(__DEV__ && androidDebugToken ? { debugToken: androidDebugToken } : {}),
      },
      apple: {
        provider: __DEV__ ? 'debug' : 'appAttestWithDeviceCheckFallback',
        ...(__DEV__ && appleDebugToken ? { debugToken: appleDebugToken } : {}),
      },
    });

    // Returns synchronously; native provider configure continues in the background
    const appCheckInstance = initializeAppCheck(getApp(), {
      provider: rnfbProvider,
      isTokenAutoRefreshEnabled: true,
    });

    // Verify App Check was initialized correctly
    try {
      const { token } = await getToken(appCheckInstance, true);
      if (token.length > 0) {
        onStatusChange?.('success');
        onErrorChange?.(null);
      } else {
        onStatusChange?.('empty');
        onErrorChange?.('App Check returned an empty token.');
      }
    } catch (tokenError) {
      console.warn('App Check token verification failed:', tokenError);
      onStatusChange?.('error');
      const message =
        (tokenError as any)?.message ??
        (typeof tokenError === 'string' ? tokenError : 'Unknown App Check token error');
      onErrorChange?.(message);
    }

    return null;
  } catch (error) {
    console.error('App Check initialization failed:', error);
    onStatusChange?.('error');
    const message =
      (error as any)?.message ??
      (typeof error === 'string' ? error : 'Unknown App Check initialization error');
    onErrorChange?.(message);
    // Don't throw - allow app to continue even if App Check fails
    // This prevents blocking the app during development/testing
    return null;
  }
};

type AuthContextType = {
  verifyPhoneNumber: (phoneNumber: string) => Promise<FirebaseAuthTypes.ConfirmationResult | null>;
  confirmVerificationCode: (confirmationResult: any, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  userId: string;
  isLoading: boolean;
  notificationsEnabled: boolean;
  toggleNotifications: (groupId: string, enabled: boolean) => Promise<boolean>;
  checkNotificationStatus: (groupId: string) => Promise<boolean>;
  appCheckStatus: AppCheckStatus;
  appCheckError: string | null;
};

export const generateRandomDefaultName = (userId: string) => {
  const funNames = [
    'Mysterious Person', 'Secret Friend', 'Cool Cat', 'Mystery Guest',
    'Anonymous Buddy', 'The Enigma', 'Ghost User', 'Incognito Friend',
    'Mystery Member', 'Secret Agent', 'Anonymous Andy', 'Cool Stranger',
    'Hidden Hero', 'Silent Ninja', 'Stealth Buddy'
  ];
  
  // Use user ID to consistently pick the same name and numbers
  const hash = userId.split('').reduce((a, b) => {
    a = ((a << 5) - a) + b.charCodeAt(0);
    return a & a;
  }, 0);
  
  const nameIndex = Math.abs(hash) % funNames.length;
  const selectedName = funNames[nameIndex];
  
  // Generate consistent 4-digit number
  const numberHash = Math.abs(hash * 7) % 10000;
  const fourDigitNumber = numberHash.toString().padStart(4, '0');
  
  return `${selectedName} (${fourDigitNumber})`;
};

const AuthContext = createContext<AuthContextType>({
  verifyPhoneNumber: async () => Promise.resolve<FirebaseAuthTypes.ConfirmationResult | null>(null),
  confirmVerificationCode: async () => {},
  signOut: async () => {},
  deleteAccount: async () => {},
  userId: '',
  isLoading: true,
  notificationsEnabled: false,
  toggleNotifications: async () => false,
  checkNotificationStatus: async () => false,
  appCheckStatus: 'pending',
  appCheckError: null,
});

export const AuthProvider = ({ children }: PropsWithChildren) => {
    const [userId, setUserId] = useState('')
    const [isLoading, setIsLoading] = useState(true)
    const [notificationsEnabled, setNotificationsEnabled] = useState(false)
    const [appCheckStatus, setAppCheckStatus] = useState<AppCheckStatus>('pending');
    const [appCheckError, setAppCheckError] = useState<string | null>(null);

    // Initialize App Check when the auth provider mounts
    useEffect(() => {
      setupAppCheck(setAppCheckStatus, setAppCheckError);
    }, []);

    const verifyPhoneNumber = async (phoneNumber: string) => {
      try {
        setIsLoading(true);
        // Log phone auth attempt via callable URL (fire-and-forget; don't block or fail login)
        try {
          const deviceInfo = await getDeviceInfo();
          const projectId = getAuth().app.options.projectId;
          const region = 'us-central1';
          const url = `https://${region}-${projectId}.cloudfunctions.net/logPhoneAuthAttempt`;
          await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: { phoneNumber, deviceInfo } }),
          });
        } catch (logError) {
          console.warn('[Auth] Failed to log phone auth attempt:', logError);
        }
        const result = await getAuth().signInWithPhoneNumber(phoneNumber, true);
        return result;
      } catch (e) {
        return null;
      } finally {
        setIsLoading(false);
      }
    }

    const confirmVerificationCode = async (confirmationResult: any, code: string) => {
      try {
        setIsLoading(true)
        await confirmationResult.confirm(code)

        const user = getAuth().currentUser
        if (user) {
          console.log('[Auth] User authenticated:', user.uid)
          const db = getDatabase();
          const userRef = db.ref('users').child(user.uid);
          
          // Check if user already exists
          const snapshot = await userRef.once('value');
          if (!snapshot.exists()) {
            console.log('[Auth] Creating new user profile:', user.uid)
            // Generate random name for new users
            const randomName = generateRandomDefaultName(user.uid);
            
            // Only create new profile if user doesn't exist
            await userRef.set({
              phoneNumber: user.phoneNumber,
              name: randomName,  // Store the random name
              createdAt: new Date().toISOString(),
              lastActive: new Date().toISOString(),
            });
            console.log('[Auth] New user profile created, redirecting to profile page')
            // Redirect new users to profile page
            router.replace('/(tabs)/profile');
          } else {
            console.log('[Auth] Existing user found, updating profile')
            // Check if existing user needs a random name (migration)
            const userData = snapshot.val();
            if (!userData.name) {
              const randomName = generateRandomDefaultName(user.uid);
              await userRef.update({
                name: randomName,
                lastActive: new Date().toISOString()
              });
            } else {
              // Update lastActive for existing user
              await userRef.update({
                lastActive: new Date().toISOString()
              });
            }
          }
        }
      } catch (e) {
        console.error(e);
      } finally {
        setIsLoading(false)
      }
    }

    const signOut = async () => {
      try {
        await getAuth().signOut()
      } catch (e) {
        console.log(e)
      }
    }

    const deleteAccount = async () => {
      try {
        const user = getAuth().currentUser;
        if (!user) return;

        // Delete the Storage object first
        await deleteUserProfileImage(user.uid);
        await getDatabase().ref(`/users/${user.uid}`).remove();
        await user.delete();
      } catch (e) {
        console.error('Error deleting account:', e);
        throw e;
      }
    }

    const toggleNotifications = async (groupId: string, enabled: boolean): Promise<boolean> => {
      try {
        if (!userId) return false;

        if (enabled) {
          // Check/request permissions if enabling
          const hasPermission = await checkNotificationPermission();
          if (!hasPermission) {
            const granted = await requestNotificationPermission();
            if (!granted) {
              console.log('Notification permission denied');
              return false;
            }
          }
        }

        // Subscribe/unsubscribe from the group topic
        const topic = `group_${groupId}`;
        if (enabled) {
          await getMessaging().subscribeToTopic(topic);
        } else {
          await getMessaging().unsubscribeFromTopic(topic);
        }

        // Update user's notification preferences in the database
        await getDatabase()
            .ref(`/users/${userId}/notificationPreferences/${groupId}`)
            .set(enabled);

        return true;
      } catch (error) {
        console.error('Error toggling notifications:', error);
        return false;
      }
    };

    const checkNotificationStatus = async (groupId: string): Promise<boolean> => {
      try {
        if (!userId) return false;

        const snapshot = await getDatabase()
            .ref(`/users/${userId}/notificationPreferences/${groupId}`)
            .once('value');

        return snapshot.val() ?? true; // Default to true for new groups
      } catch (error) {
        console.error('Error checking notification status:', error);
        return false;
      }
    };

    // Handle FCM setup and token refresh
    useEffect(() => {
      const setupNotifications = async () => {
        try {
          // Check if we already have permission
          const hasPermission = await checkNotificationPermission();
          
          // If we don't have permission, request it
          if (!hasPermission) {
            const permissionGranted = await requestNotificationPermission();
            if (!permissionGranted) {
              console.log('Notification permission denied');
              setNotificationsEnabled(false);
              return;
            }
          }

          setNotificationsEnabled(true);

          if (userId) {
            // Get the token and update it in the database
            const fcmToken = await getMessaging().getToken();
            await getDatabase()
                .ref(`/users/${userId}`)
                .update({ fcmToken });

            // Set up token refresh listener
            return getMessaging().onTokenRefresh(async (newToken) => {
              if (userId) {
                await getDatabase()
                    .ref(`/users/${userId}`)
                    .update({ fcmToken: newToken });
              }
            });
          }
        } catch (error) {
          console.error('Error setting up notifications:', error);
          setNotificationsEnabled(false);
        }
      };

      // Set up foreground notification handler
      const unsubscribeMessage = getMessaging().onMessage(async (remoteMessage) => {
        console.log('Foreground FCM message received:', remoteMessage);
              
        // Handle the notification based on its type
        const notificationType = remoteMessage.data?.type;
        if (isHangoutNotificationType(notificationType)) {
          const groupId = remoteMessage.data?.groupId;
          const hangoutId = remoteMessage.data?.hangoutId;
          const { title, body } = remoteMessage.notification || {};

          if (
            typeof groupId !== 'string' ||
            typeof hangoutId !== 'string' ||
            !title ||
            !body
          ) {
            console.error('Missing required notification data:', { groupId, hangoutId, title, body });
            return;
          }
          
          showMessage({
            message: title,
            description: body + '\n\nTap to view',
            type: 'default',
            backgroundColor: '#2c3e50',
            color: '#ffffff',
            duration: 4000,
            icon: 'none',
            style: {
              borderRadius: 12,
              marginTop: 8,
              marginHorizontal: 8,
              borderLeftColor: '#7dacf9',
              borderLeftWidth: 4,
              shadowColor: '#000',
              shadowOffset: {
                width: 0,
                height: 2,
              },
              shadowOpacity: 0.25,
              shadowRadius: 3.84,
              elevation: 5,
            },
            titleStyle: {
              fontSize: 16,
              fontWeight: '600',
            },
            textStyle: {
              fontSize: 14,
            },
            renderCustomContent: () => (
              <MaterialIcons 
                name="chevron-right" 
                size={24} 
                color="#ffffff" 
                style={{ position: 'absolute', right: 12, top: '50%', transform: [{ translateY: -12 }] }}
              />
            ),
            onPress: () => {
              router.replace(`/(tabs)/(groups)/group/${groupId}?openHangout=${encodeURIComponent(hangoutId)}`, { withAnchor: true });
            },
          });
        } else if (isDriftNotificationType(notificationType)) {
          const groupId = remoteMessage.data?.groupId;
          const { title, body } = remoteMessage.notification || {};
          if (typeof groupId !== 'string' || !title || !body) {
            console.error('Missing drift notification data:', { groupId, title, body });
            return;
          }
          showMessage({
            message: title,
            description: body + '\n\nTap to suggest something',
            type: 'default',
            backgroundColor: '#604c2f',
            color: '#ffffff',
            duration: 5000,
            icon: 'none',
            style: {
              borderRadius: 12,
              marginTop: 8,
              marginHorizontal: 8,
              borderLeftColor: '#f0d99a',
              borderLeftWidth: 4,
            },
            onPress: () => {
              router.replace(
                `/(tabs)/(groups)/group/${groupId}?suggest=1`,
                { withAnchor: true }
              );
            },
          });
        }
      });

      let setupPromise: Promise<(() => void) | undefined> | undefined;
      
      if (userId) {
        setupPromise = setupNotifications();
      }

      return () => {
        // When unmounting, wait for setup to complete then cleanup
        setupPromise?.then(unsubscribe => unsubscribe?.());
        unsubscribeMessage(); // Clean up the message listener
      };
    }, [userId]);

    useEffect(() => {
      const unsubscribe = getAuth().onAuthStateChanged((user) => {
        setUserId(user?.uid ?? '')
        setIsLoading(false)
        if (user) {
          router.push('/')
        }
      })
      return unsubscribe
    }, [])

    useEffect(() => {
      if (!userId) return;

      let active = true;
      const recordDailyActivity = async () => {
        try {
          const lastActiveRef = getDatabase().ref(`users/${userId}/lastActive`);
          const snapshot = await lastActiveRef.once('value');
          if (!active) return;

          const previous = snapshot.val();
          const previousTime = typeof previous === 'string' ? Date.parse(previous) : NaN;
          const now = new Date();
          const isSameUtcDay =
            Number.isFinite(previousTime) &&
            new Date(previousTime).toISOString().slice(0, 10) === now.toISOString().slice(0, 10);

          if (!isSameUtcDay) {
            await lastActiveRef.set(now.toISOString());
          }
        } catch (error) {
          console.warn('[Analytics] Failed to record daily activity:', error);
        }
      };

      void recordDailyActivity();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          void recordDailyActivity();
        }
      });

      return () => {
        active = false;
        subscription.remove();
      };
    }, [userId]);
  
    return (
      <AuthContext.Provider
        value={{
          verifyPhoneNumber,
          confirmVerificationCode,
          signOut,
          deleteAccount,
          userId,
          isLoading,
          notificationsEnabled,
          toggleNotifications,
          checkNotificationStatus,
          appCheckStatus,
          appCheckError,
        }}>
        {children}
      </AuthContext.Provider>
    );
}

export const useAuth = () => useContext(AuthContext)