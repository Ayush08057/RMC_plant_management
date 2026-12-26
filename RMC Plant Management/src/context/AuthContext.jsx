import React, { createContext, useContext, useState, useEffect } from 'react';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signOut,
  onAuthStateChanged,
  onIdTokenChanged,
  sendPasswordResetEmail,
  updatePassword,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence
} from 'firebase/auth';
import { auth } from '../config/firebase.js';
import { 
  COLLECTIONS, 
  saveDocumentWithId, 
  fetchCollection, 
  fetchDocument,
  subscribeToCollection,
  removeDocument,
  updateDocument,
  syncRoleAccountsToFirestore
} from '../services/firestoreService.js';
import { INITIAL_MOCK_USERS, ROLES, ROLE_ROUTES, SYSTEM_ADMIN, SYSTEM_ROLE_PROFILES, OFFICIAL_ROLE_ACCOUNTS, isDummyEmployee, isAdminPerson } from '../data/mockUsers.js';
import { 
  EMPLOYEE_STATUS, 
  validateEmployeeForRegistration, 
  validateLoginAttempt,
  resolveLoginIdentity,
  resolveRemoteLoginDirectory,
  createEmployeeFirebaseAuth,
  saveEmployeeCredentials,
  getEmployeeStoredCredentials
} from '../services/employeeAuthService.js';
import { nativeTracking } from '../services/nativeTrackingBridge.js';
import LogoutConfirmModal from '../components/common/LogoutConfirmModal.jsx';

const AuthContext = createContext(null);

const STORAGE_USERS_KEY = 'rmc_users_db_v2';
const STORAGE_SESSION_KEY = 'rmc_current_user_v3';
const STORAGE_REMEMBER_KEY = 'rmc_remember_choice_v3';

const normalizeCompanyId = (id) => (id === 'CMP-SM-001' ? 'sm-concretech' : (id || 'sm-concretech'));

export const AuthProvider = ({ children }) => {
  // Set Firebase Auth persistence to local so login state survives closing the app
  useEffect(() => {
    try {
      localStorage.removeItem('rmc_users_db_v1');
      sessionStorage.removeItem('rmc_current_user_v1');
      localStorage.removeItem('rmc_current_user_v2');
      sessionStorage.removeItem('rmc_current_user_v2');
      localStorage.removeItem('rmc_remember_choice_v2');
      setPersistence(auth, browserLocalPersistence).catch(() => {});
    } catch {
      // ignore
    }
  }, []);

  const sanitizeUsersList = (list) => {
    if (!Array.isArray(list)) return [];
    return list
      .filter((u) => !isDummyEmployee(u))
      .map((u) => {
        const { password: _p, ...safe } = u;
        return safe;
      });
  };

  const [users, setUsers] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_USERS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return sanitizeUsersList(parsed);
        }
      }
      return sanitizeUsersList(OFFICIAL_ROLE_ACCOUNTS);
    } catch {
      return sanitizeUsersList(OFFICIAL_ROLE_ACCOUNTS);
    }
  });

  const [user, setUser] = useState(() => {
    try {
      // Check localStorage first (persists across app closes/restarts), then sessionStorage
      const stored = localStorage.getItem(STORAGE_SESSION_KEY) || sessionStorage.getItem(STORAGE_SESSION_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && (parsed.id || parsed.uid) && parsed.role) {
          if (parsed.sessionExpiresAt && Date.now() > parsed.sessionExpiresAt) {
            localStorage.removeItem(STORAGE_SESSION_KEY);
            sessionStorage.removeItem(STORAGE_SESSION_KEY);
            return null;
          }
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    return null;
  });

  const [pendingFirstLoginUser, setPendingFirstLoginUser] = useState(null);
  const [firebaseAuthUid, setFirebaseAuthUid] = useState(() => auth.currentUser?.uid || null);
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Sync official role accounts ONLY when an Admin is authenticated (prevents denied /users/* writes by regular staff)
  useEffect(() => {
    if (!firebaseAuthUid) return;
    const isAdminSession = Boolean(user?.isMasterAdmin || user?.role === ROLES.ADMIN);
    if (!isAdminSession) return;

    syncRoleAccountsToFirestore(OFFICIAL_ROLE_ACCOUNTS)
      .then((res) => {
        if (res.success) {
          console.info(`✓ Successfully synced ${res.count} role accounts to Firebase Cloud Firestore.`);
        }
      })
      .catch((err) => {
        console.warn('Firebase role accounts sync notice:', err.message);
      });
  }, [firebaseAuthUid, user?.role, user?.isMasterAdmin]);

  // Subscribe to users directory once Firebase Auth is established
  useEffect(() => {
    if (!firebaseAuthUid) return;

    fetchCollection(COLLECTIONS.USERS)
      .then((cloudUsers) => {
        if (cloudUsers && cloudUsers.length > 0) {
          setUsers((prev) => {
            const mergedMap = new Map();
            sanitizeUsersList(OFFICIAL_ROLE_ACCOUNTS).forEach((u) => mergedMap.set(u.id, u));
            prev.forEach((u) => mergedMap.set(u.id, u));
            sanitizeUsersList(cloudUsers).forEach((cu) => mergedMap.set(cu.id, cu));
            return Array.from(mergedMap.values());
          });
        }
      })
      .catch((err) => {
        console.warn('Firestore initial users fetch skipped:', err.message);
      });

    // Real-time synchronization of users from Firebase Cloud Firestore across all devices
    const unsubUsers = subscribeToCollection(COLLECTIONS.USERS, (cloudUsers) => {
      if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
        setUsers((prev) => {
          const mergedMap = new Map();
          OFFICIAL_ROLE_ACCOUNTS.forEach((acc) => mergedMap.set(acc.id, acc));
          prev.forEach((u) => mergedMap.set(u.id || u.employeeId || u.email, u));
          cloudUsers.forEach((u) => mergedMap.set(u.id || u.employeeId || u.email, { ...mergedMap.get(u.id || u.employeeId || u.email), ...u }));
          const sanitized = sanitizeUsersList(Array.from(mergedMap.values()));
          try {
            localStorage.setItem(STORAGE_USERS_KEY, JSON.stringify(sanitized));
          } catch {}
          return sanitized;
        });
      }
    });

    return () => typeof unsubUsers === 'function' && unsubUsers();
  }, [firebaseAuthUid]);

  // Real-time Firebase Authentication listener for session restoration & verification
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setFirebaseAuthUid(firebaseUser ? firebaseUser.uid : null);
      if (firebaseUser) {
        try {
          let profile = await fetchDocument(COLLECTIONS.USERS, firebaseUser.uid);

          if (!profile && firebaseUser.email) {
            const targetEmail = firebaseUser.email.toLowerCase();
            const matchedOfficial = OFFICIAL_ROLE_ACCOUNTS.find(
              (acc) =>
                (acc.email || '').toLowerCase() === targetEmail ||
                (acc.secondaryEmail || '').toLowerCase() === targetEmail
            );
            let fallbackMatch = matchedOfficial;
            if (!fallbackMatch) {
              const dirResolved = await resolveRemoteLoginDirectory(targetEmail).catch(() => null);
              if (dirResolved?.found && dirResolved.user) {
                fallbackMatch = dirResolved.user;
              }
            }
            if (!fallbackMatch) {
              try {
                const cloudUsers = await fetchCollection(COLLECTIONS.USERS).catch(() => []);
                if (Array.isArray(cloudUsers)) {
                  fallbackMatch = cloudUsers.find(
                    (u) =>
                      (u?.email || '').toLowerCase() === targetEmail ||
                      (u?.authEmail || '').toLowerCase() === targetEmail ||
                      (u?.secondaryEmail || '').toLowerCase() === targetEmail
                  );
                }
              } catch { /* ignore */ }
            }
            if (!fallbackMatch) {
              try {
                const cachedUsers = JSON.parse(localStorage.getItem(STORAGE_USERS_KEY) || '[]');
                if (Array.isArray(cachedUsers)) {
                  fallbackMatch = cachedUsers.find(
                    (u) =>
                      (u?.email || '').toLowerCase() === targetEmail ||
                      (u?.secondaryEmail || '').toLowerCase() === targetEmail
                  );
                }
              } catch { /* ignore */ }
            }
            if (!fallbackMatch) {
              try {
                const wfRaw = JSON.parse(localStorage.getItem('rmc_workforce_data_v2') || '{}');
                const wfEmps = Array.isArray(wfRaw?.employees) ? wfRaw.employees : [];
                fallbackMatch = wfEmps.find((e) => (e?.email || '').toLowerCase() === targetEmail);
              } catch { /* ignore */ }
            }
            if (!fallbackMatch) {
              try {
                const cachedSession = JSON.parse(localStorage.getItem(STORAGE_SESSION_KEY) || 'null');
                if (cachedSession && (cachedSession.email || '').toLowerCase() === targetEmail) {
                  fallbackMatch = cachedSession;
                }
              } catch { /* ignore */ }
            }
            if (fallbackMatch) {
              const { password: _p, ...safeAcc } = fallbackMatch;
              profile = {
                ...safeAcc,
                uid: firebaseUser.uid,
                companyId: normalizeCompanyId(safeAcc.companyId || localStorage.getItem('rmc_active_company_v1')),
                status: safeAcc.status || EMPLOYEE_STATUS.ACTIVE,
              };
              const restoreEmail = (firebaseUser.email || safeAcc.email || '').toLowerCase();
              const isAdminRestore = restoreEmail === (SYSTEM_ADMIN.email || '').toLowerCase() || safeAcc.role === ROLES.ADMIN;
              if (isAdminRestore) {
                saveDocumentWithId(COLLECTIONS.USERS, firebaseUser.uid, profile).catch(() => {});
              }
            }
          }

          if (profile) {
            if (profile.status && profile.status !== EMPLOYEE_STATUS.ACTIVE) {
              console.warn(`User ${firebaseUser.email} has inactive status "${profile.status}". Revoking session.`);
              await signOut(auth);
              setUser(null);
              localStorage.removeItem(STORAGE_SESSION_KEY);
              sessionStorage.removeItem(STORAGE_SESSION_KEY);
              return;
            }

            const targetEmail = (firebaseUser.email || profile.email || '').toLowerCase();
            const isMaster = Boolean(
              targetEmail === (SYSTEM_ADMIN.email || '').toLowerCase() ||
              targetEmail === (SYSTEM_ADMIN.secondaryEmail || '').toLowerCase() ||
              profile.role === ROLES.ADMIN ||
              profile.employeeId === SYSTEM_ADMIN.employeeId ||
              profile.id === SYSTEM_ADMIN.id ||
              profile.isMasterAdmin ||
              profile.originalAdminUser?.role === ROLES.ADMIN ||
              isAdminPerson(profile)
            );
            const normalizedProfile = isMaster
              ? {
                  ...SYSTEM_ADMIN,
                  ...profile,
                  ...(profile.originalAdminUser || {}),
                  role: ROLES.ADMIN,
                  portalRoute: '/admin',
                }
              : profile;
            const restoredUser = {
              ...normalizedProfile,
              uid: firebaseUser.uid,
              companyId: normalizeCompanyId(normalizedProfile.companyId || localStorage.getItem('rmc_active_company_v1')),
              isMasterAdmin: isMaster,
              originalAdminUser: isMaster ? { ...normalizedProfile, uid: firebaseUser.uid, role: ROLES.ADMIN } : null,
              lastRestoredAt: new Date().toISOString(),
            };
            delete restoredUser.password;

            if (isMaster && profile.role !== ROLES.ADMIN) {
              saveDocumentWithId(COLLECTIONS.USERS, firebaseUser.uid, restoredUser).catch(() => {});
            }

            setUser(restoredUser);
            localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(restoredUser));
            sessionStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(restoredUser));

            // Sync fresh auth token, refresh token, company context, and UID to native Android bridge
            try {
              const token = await firebaseUser.getIdToken();
              const company = normalizeCompanyId(restoredUser.companyId || localStorage.getItem('rmc_active_company_v1'));
              nativeTracking.syncAuth(token, company, firebaseUser.refreshToken || '', firebaseUser.uid || '');
            } catch {
              // Ignore background sync errors
            }
          }
        } catch (err) {
          console.warn('Firebase session restoration notice:', err.message);
        }
      } else {
        // Wait for Firebase persistence hydration before concluding user is signed out (prevents reload redirect to /login)
        try {
          if (typeof auth.authStateReady === 'function') {
            await auth.authStateReady();
          }
        } catch {
          // ignore
        }
        if (auth.currentUser) return;

        // Clear native bridge auth only when genuinely signed out
        nativeTracking.syncAuth('', '', '', '');
        if (typeof window !== 'undefined') {
          const stored = localStorage.getItem(STORAGE_SESSION_KEY) || sessionStorage.getItem(STORAGE_SESSION_KEY);
          if (stored) {
            try {
              const parsed = JSON.parse(stored);
              const isOfflineSession = String(parsed?.uid || '').startsWith('EMP-');
              const isExpired = Boolean(parsed?.sessionExpiresAt && Date.now() > parsed.sessionExpiresAt);
              // Keep valid non-expired offline fallback sessions or unexpired active sessions on transient null snapshots;
              // explicit Logout (executeLogout) handles full sign-out cleanup.
              if (parsed && isExpired) {
                setUser(null);
                localStorage.removeItem(STORAGE_SESSION_KEY);
                sessionStorage.removeItem(STORAGE_SESSION_KEY);
              } else if (parsed && parsed.uid && !isOfflineSession) {
                // Only clear if there was no remember flag AND session storage wasn't preserved across restart
                const hadRememberFlag = Boolean(localStorage.getItem(STORAGE_REMEMBER_KEY));
                if (!hadRememberFlag && !sessionStorage.getItem(STORAGE_SESSION_KEY)) {
                  setUser(null);
                  localStorage.removeItem(STORAGE_SESSION_KEY);
                }
              }
            } catch {
              // ignore
            }
          }
        }
      }
    });

    // Keep native background tracking authenticated across hourly Firebase ID token refreshes
    const unsubscribeIdToken = typeof onIdTokenChanged === 'function'
      ? onIdTokenChanged(auth, async (firebaseUser) => {
          if (!firebaseUser) return;
          try {
            const token = await firebaseUser.getIdToken();
            const storedRaw = localStorage.getItem(STORAGE_SESSION_KEY);
            const stored = storedRaw ? JSON.parse(storedRaw) : null;
            const company = normalizeCompanyId(stored?.companyId || localStorage.getItem('rmc_active_company_v1'));
            nativeTracking.syncAuth(token, company, firebaseUser.refreshToken || '', firebaseUser.uid || '');
          } catch {
            // Ignore background token refresh sync errors
          }
        })
      : null;

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
      if (typeof unsubscribeIdToken === 'function') unsubscribeIdToken();
    };
  }, []);

  // Sync users list to localStorage for offline cache without plaintext passwords
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_USERS_KEY, JSON.stringify(sanitizeUsersList(users)));
    } catch (err) {
      console.error('Failed to save users database cache:', err);
    }
  }, [users]);

  // Sync active session across both sessionStorage and localStorage (enables F5 reload & multi-tab continuity)
  useEffect(() => {
    try {
      if (user) {
        const serialized = JSON.stringify(user);
        sessionStorage.setItem(STORAGE_SESSION_KEY, serialized);
        localStorage.setItem(STORAGE_SESSION_KEY, serialized);
      } else {
        sessionStorage.removeItem(STORAGE_SESSION_KEY);
        localStorage.removeItem(STORAGE_SESSION_KEY);
        localStorage.removeItem(STORAGE_REMEMBER_KEY);
      }
    } catch (err) {
      console.error('Failed to save user session:', err);
    }
  }, [user]);

  const getWorkforceEmployees = () => {
    try {
      const activeCompanyId = normalizeCompanyId(localStorage.getItem('rmc_active_company_v1'));
      const companySaved = localStorage.getItem(`rmc_workforce_state_v9_${activeCompanyId}`);
      if (companySaved) {
        const parsed = JSON.parse(companySaved);
        if (parsed.employees && parsed.employees.length > 0) return parsed.employees;
      }

      // Fallback: check any saved workforce states
      const allFound = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('rmc_workforce_state_')) {
          try {
            const parsed = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(parsed.employees)) {
              allFound.push(...parsed.employees);
            }
          } catch {
            // ignore
          }
        }
      }
      if (allFound.length > 0) return allFound;

      // Fallback 2: check cloud-synced users with employeeId
      if (Array.isArray(users) && users.length > 0) {
        const empUsers = users.filter(u => u.employeeId);
        if (empUsers.length > 0) return empUsers;
      }
    } catch {
      // ignore
    }
    return [];
  };

  /**
   * Login action supporting Username, Email, Employee ID, or Mobile via verified employee record
   * Authenticates directly against Firebase Authentication to establish legitimate request.auth tokens.
   */
  const login = async (identifier, password, rememberMe = false) => {
    setAuthError(null);
    setLoading(true);

    let activeUsersList = users;
    try {
      const storedUsersRaw = localStorage.getItem(STORAGE_USERS_KEY);
      if (storedUsersRaw) {
        activeUsersList = JSON.parse(storedUsersRaw);
        setUsers(activeUsersList);
      }
    } catch {
      // ignore
    }

    const workforceEmployees = getWorkforceEmployees();

    // 1. Resolve identity locally, then verify authoritative cloud loginDirectory for non-official accounts
    let resolved = resolveLoginIdentity(identifier, workforceEmployees, activeUsersList);
    if (!resolved.isOfficialAccount) {
      const remoteResolved = await resolveRemoteLoginDirectory(identifier).catch(() => ({ found: false }));
      if (remoteResolved?.found) {
        resolved = {
          ...resolved,
          ...remoteResolved,
          user: {
            ...(resolved.user || {}),
            ...(remoteResolved.user || {}),
          },
        };
      }
    }

    if (!resolved.found) {
      if (resolved.isEmailFormat && resolved.email) {
        try {
          const directCred = await signInWithEmailAndPassword(auth, resolved.email, password);
          const directUid = directCred.user.uid;
          let profile = await fetchDocument(COLLECTIONS.USERS, directUid).catch(() => null);
          if (!profile) {
            const allCloudUsers = await fetchCollection(COLLECTIONS.USERS).catch(() => []);
            profile = Array.isArray(allCloudUsers)
              ? allCloudUsers.find(
                  (u) =>
                    (u?.email || '').toLowerCase() === resolved.email ||
                    (u?.authEmail || '').toLowerCase() === resolved.email
                )
              : null;
          }
          if (profile && profile.role) {
            if (profile.status && profile.status !== EMPLOYEE_STATUS.ACTIVE) {
              await signOut(auth).catch(() => {});
              setLoading(false);
              const errMsg = `Your account status is "${profile.status}". Please contact Admin.`;
              setAuthError(errMsg);
              return { success: false, error: errMsg };
            }
            const assignedRole = profile.role;
            resolved = {
              found: true,
              email: resolved.email,
              authEmail: resolved.email,
              user: { ...profile, uid: directUid },
              role: assignedRole,
              status: profile.status || EMPLOYEE_STATUS.ACTIVE,
              employeeId: profile.employeeId || profile.id,
              name: profile.name,
              isOfficialAccount: false,
              redirectPath: ROLE_ROUTES[assignedRole] || '/login',
              _alreadySignedInCred: directCred,
            };
          } else {
            await signOut(auth).catch(() => {});
          }
        } catch {
          // Fall through to standard error below
        }
      }

      if (!resolved.found) {
        setLoading(false);
        const errorMsg = resolved.isEmailFormat
          ? 'Incorrect username/email or password. Please verify credentials with Admin.'
          : 'Employee record not found. Please contact Admin.';
        setAuthError(errorMsg);
        return { success: false, error: errorMsg };
      }
    }

    if (resolved.status === EMPLOYEE_STATUS.PENDING_REGISTRATION) {
      setLoading(false);
      const errorMsg = 'Please complete employee registration first.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    if (resolved.status === EMPLOYEE_STATUS.PENDING_APPROVAL) {
      setLoading(false);
      const errorMsg = 'Your account is pending Admin approval. Please wait for verification.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    if (resolved.status === EMPLOYEE_STATUS.REJECTED) {
      setLoading(false);
      const errorMsg = 'Your account has been rejected. Please contact Admin.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    if (resolved.status === EMPLOYEE_STATUS.INACTIVE || resolved.status === EMPLOYEE_STATUS.SUSPENDED) {
      setLoading(false);
      const errorMsg = 'Your account is inactive. Please contact Admin.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    if (resolved.status !== EMPLOYEE_STATUS.ACTIVE) {
      setLoading(false);
      const errorMsg = 'Your account is not active. Please contact Admin.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    // 2. Authenticate directly with Firebase Authentication
    let firebaseUser = resolved._alreadySignedInCred?.user || null;
    if (!firebaseUser) {
      try {
        if (typeof window !== 'undefined') {
          try {
            await setPersistence(auth, browserLocalPersistence);
          } catch {
            // ignore
          }
        }
        const targetAuthEmail = resolved.authEmail || resolved.email;
        const userCredential = await signInWithEmailAndPassword(auth, targetAuthEmail, password);
        firebaseUser = userCredential.user;
      } catch (firebaseErr) {
        console.warn('Firebase Auth sign-in notice:', firebaseErr.code, firebaseErr.message);

        // Preserve offline/auto-provision resilience strictly for built-in official role accounts only
        if (resolved.isOfficialAccount) {
          const cleanInput = identifier.trim();
          const strippedInput = cleanInput.replace(/^@+/, '').toLowerCase();
          const officialMatch = OFFICIAL_ROLE_ACCOUNTS.find(
            (acc) =>
              (acc.email && acc.email.toLowerCase() === (resolved.email || '').toLowerCase()) ||
              (acc.employeeId && acc.employeeId.toUpperCase() === cleanInput.toUpperCase()) ||
              (acc.name && acc.name.toLowerCase() === strippedInput)
          );
          const expectedPassword = officialMatch?.password || resolved.assignedPassword;
          if (expectedPassword && password === expectedPassword) {
            try {
              await createEmployeeFirebaseAuth(resolved.email, password);
              const retryCred = await signInWithEmailAndPassword(auth, resolved.email, password);
              firebaseUser = retryCred.user;
            } catch {
              firebaseUser = {
                uid: `EMP-${resolved.employeeId || strippedInput}-${Date.now()}`,
                email: resolved.email,
                displayName: resolved.name,
              };
            }
          }
        }

        if (!firebaseUser) {
          setLoading(false);
          let errorMsg = 'Incorrect username or password. Please verify and try again.';
          if (firebaseErr.code === 'auth/too-many-requests') {
            errorMsg = 'Access temporarily locked due to multiple failed attempts. Please try again later or reset password.';
          } else if (firebaseErr.code === 'auth/user-disabled') {
            errorMsg = 'This account has been disabled. Please contact administrator.';
          }
          setAuthError(errorMsg);
          return { success: false, error: errorMsg };
        }
      }
    }

    // 3. Verify authoritative Firestore user profile & role if present
    const isOfflineMockSession = String(firebaseUser.uid || '').startsWith('EMP-');
    let authoritativeUser = resolved.user || {};
    let authoritativeRole = resolved.role;
    let uidDocExists = false;
    if (!isOfflineMockSession) {
      const uidDoc = await fetchDocument(COLLECTIONS.USERS, firebaseUser.uid).catch(() => null);
      if (uidDoc) {
        uidDocExists = true;
        if (uidDoc.status && uidDoc.status !== EMPLOYEE_STATUS.ACTIVE) {
          await signOut(auth).catch(() => {});
          setLoading(false);
          const errMsg = 'Your account is not active. Please contact Admin.';
          setAuthError(errMsg);
          return { success: false, error: errMsg };
        }
        authoritativeUser = { ...authoritativeUser, ...uidDoc };
        if (!resolved.isOfficialAccount && uidDoc.role) {
          authoritativeRole = uidDoc.role;
        }
      }
    }

    // 4. Build verified session without plaintext password
    const isMaster = authoritativeRole === ROLES.ADMIN || resolved.email === SYSTEM_ADMIN.email || authoritativeUser?.id === SYSTEM_ADMIN.id;
    const SESSION_DURATION_MS = rememberMe ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const finalRedirectPath = isMaster ? '/admin' : (ROLE_ROUTES[authoritativeRole] || resolved.redirectPath || '/login');
    const sessionData = {
      ...authoritativeUser,
      uid: firebaseUser.uid,
      role: authoritativeRole,
      portalRoute: finalRedirectPath,
      companyId: normalizeCompanyId(authoritativeUser?.companyId || localStorage.getItem('rmc_active_company_v1')),
      isMasterAdmin: isMaster,
      originalAdminUser: isMaster ? { ...authoritativeUser, uid: firebaseUser.uid, role: ROLES.ADMIN } : null,
      lastLoginAt: new Date().toISOString(),
      sessionExpiresAt: Date.now() + SESSION_DURATION_MS,
    };
    delete sessionData.password;
    resolved.redirectPath = finalRedirectPath;

    try {
      localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(sessionData));
      sessionStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(sessionData));
      if (rememberMe) {
        localStorage.setItem(STORAGE_REMEMBER_KEY, 'true');
      }
    } catch (err) {
      console.error('Failed to save session:', err);
    }

    try {
      localStorage.setItem('rmc_last_logged_in_user_v1', JSON.stringify({
        id: sessionData.id,
        name: sessionData.name,
        role: sessionData.role,
        employeeId: sessionData.employeeId,
        identifier: identifier,
        email: sessionData.email || '',
        avatar: sessionData.avatar || 'US',
        plant: sessionData.plant || sessionData.plantLocation || 'Main Plant HQ',
        department: sessionData.department || '',
        lastLoginAt: sessionData.lastLoginAt,
      }));
    } catch {
      // ignore
    }

    // Save/update verified user profile in Cloud Firestore under UID (non-blocking, respecting Firestore rules)
    if (!isOfflineMockSession) {
      if (uidDocExists) {
        updateDocument(COLLECTIONS.USERS, firebaseUser.uid, {
          lastLoginAt: sessionData.lastLoginAt,
          syncedAt: new Date().toISOString(),
        }).catch(() => {});
      } else if (isMaster) {
        saveDocumentWithId(COLLECTIONS.USERS, firebaseUser.uid, {
          ...sessionData,
          syncedAt: new Date().toISOString(),
        }).catch(() => {});
      }

      try {
        if (typeof firebaseUser.getIdToken === 'function') {
          const token = await firebaseUser.getIdToken();
          nativeTracking.syncAuth(token, sessionData.companyId, firebaseUser.refreshToken || '', firebaseUser.uid || '');
        }
      } catch {
        // Ignore bridge token sync errors
      }
    } else {
      console.warn('[AUTH_WARNING] Running offline session without Firebase Auth token; cloud sync paused until re-authenticated.');
    }

    setUser(sessionData);
    setLoading(false);
    return {
      success: true,
      requiresFirstLoginSetup: Boolean(sessionData.mustChangePassword),
      user: sessionData,
      role: sessionData.role,
      redirectPath: resolved.redirectPath || ROLE_ROUTES[sessionData.role] || '/login',
    };
  };

  /**
   * Manual Employee Registration without role selection
   * Validates against Admin-created employee record and sets status to 'Pending Approval'
   * Creates identity in Firebase Authentication and strips plaintext passwords from database records.
   */
  const register = async (registrationData) => {
    setAuthError(null);
    setLoading(true);

    const workforceEmployees = getWorkforceEmployees();
    const validation = validateEmployeeForRegistration(registrationData, workforceEmployees);

    if (!validation.valid) {
      setLoading(false);
      setAuthError(validation.error);
      return { success: false, error: validation.error };
    }

    const { employee } = validation;

    // 1. Create account in Firebase Authentication
    try {
      await createUserWithEmailAndPassword(auth, registrationData.email, registrationData.password);
      // Immediately sign out since status is Pending Approval (not allowed into dashboards)
      await signOut(auth);
    } catch (firebaseErr) {
      if (firebaseErr.code === 'auth/email-already-in-use') {
        // Email already registered in Firebase Auth, proceed to update status
      } else if (firebaseErr.code === 'auth/weak-password') {
        setLoading(false);
        const msg = 'Password must be at least 6 characters long.';
        setAuthError(msg);
        return { success: false, error: msg };
      } else {
        setLoading(false);
        const msg = firebaseErr.message || 'Registration failed with identity service.';
        setAuthError(msg);
        return { success: false, error: msg };
      }
    }

    // 2. Transition employee status: Pending Registration -> Pending Approval (NO PLAINTEXT PASSWORDS)
    try {
      const activeCompanyId = normalizeCompanyId(localStorage.getItem('rmc_active_company_v1'));
      const storageKey = `rmc_workforce_state_v9_${activeCompanyId}`;
      const storedRaw = localStorage.getItem(storageKey);
      if (storedRaw) {
        const workforceState = JSON.parse(storedRaw);
        workforceState.employees = (workforceState.employees || []).map((e) => {
          if ((e.id || '').toUpperCase() === employee.id.toUpperCase()) {
            const updated = {
              ...e,
              status: EMPLOYEE_STATUS.PENDING_APPROVAL,
              registeredAt: new Date().toISOString(),
              registeredMobile: registrationData.mobile,
              registeredEmail: registrationData.email,
            };
            delete updated.password;
            return updated;
          }
          return e;
        });
        localStorage.setItem(storageKey, JSON.stringify(workforceState));
      }

      // Update in Cloud Firestore (NO PLAINTEXT PASSWORDS)
      updateDocument(COLLECTIONS.EMPLOYEES, employee.id, {
        status: EMPLOYEE_STATUS.PENDING_APPROVAL,
        registeredAt: new Date().toISOString(),
        registeredMobile: registrationData.mobile,
        registeredEmail: registrationData.email,
      }).catch(() => {});
    } catch (err) {
      console.warn('Failed to update workforce employee during registration:', err);
    }

    setLoading(false);
    return {
      success: true,
      pendingApproval: true,
      role: employee.role,
      message: 'Registration successful. Your account is waiting for Admin verification.',
    };
  };

  /**
   * Switch Role using verified official role accounts
   * Preserves Master Admin Authority and original Admin session so the admin can switch anytime.
   * Non-admin users are strictly blocked from switching roles.
   */
  const switchRole = (targetRole) => {
    const hasAdminAuthority = Boolean(
      user?.isMasterAdmin ||
      user?.role === ROLES.ADMIN ||
      user?.originalAdminUser ||
      user?.email === SYSTEM_ADMIN.email
    );

    if (!hasAdminAuthority && targetRole !== user?.role) {
      console.warn('Unauthorized role switch attempt blocked for non-admin session.');
      return null;
    }

    const adminRef = user?.originalAdminUser || (user?.role === ROLES.ADMIN ? user : SYSTEM_ADMIN);

    const preservedExpiresAt = user?.sessionExpiresAt || adminRef?.sessionExpiresAt || (Date.now() + 24 * 60 * 60 * 1000);
    const preservedUid = user?.uid || adminRef?.uid || null;

    if (targetRole === ROLES.ADMIN) {
      const restoredAdmin = {
        ...adminRef,
        ...(preservedUid ? { uid: preservedUid } : {}),
        sessionExpiresAt: preservedExpiresAt,
        role: ROLES.ADMIN,
        isMasterAdmin: true,
        originalAdminUser: adminRef,
      };
      setUser(restoredAdmin);
      return '/admin';
    }

    const roleAccount = OFFICIAL_ROLE_ACCOUNTS.find((acc) => acc.role === targetRole);
    if (roleAccount) {
      const updatedSession = {
        ...roleAccount,
        ...(preservedUid ? { uid: preservedUid } : {}),
        sessionExpiresAt: preservedExpiresAt,
        isMasterAdmin: true,
        originalAdminUser: adminRef,
      };
      setUser(updatedSession);
      return roleAccount.portalRoute || ROLE_ROUTES[targetRole] || '/';
    }

    const roleProfile = SYSTEM_ROLE_PROFILES.find((p) => p.role === targetRole) || {
      role: targetRole,
      title: targetRole,
      route: ROLE_ROUTES[targetRole] || '/',
      avatar: targetRole.substring(0, 2).toUpperCase(),
    };

    const newSession = {
      id: `USR-${targetRole.replace(/[^a-zA-Z]/g, '').toUpperCase()}`,
      ...(preservedUid ? { uid: preservedUid } : {}),
      sessionExpiresAt: preservedExpiresAt,
      name: roleProfile.title,
      email: `${targetRole.toLowerCase().replace(/[^a-z]/g, '')}@smconcretech.com`,
      employeeId: `EMP-${targetRole.substring(0, 3).toUpperCase()}-001`,
      role: targetRole,
      department: targetRole,
      plantLocation: 'Plant Unit #01',
      avatar: roleProfile.avatar,
      mustChangePassword: false,
      isMasterAdmin: true,
      originalAdminUser: adminRef,
    };

    setUser(newSession);
    return ROLE_ROUTES[targetRole] || '/';
  };

  const returnToAdmin = () => {
    return switchRole(ROLES.ADMIN);
  };

  /**
   * Add a new employee into directory (Admin action)
   */
  const addUser = async (newUser) => {
    const userRecord = {
      id: `USR-${Date.now().toString().slice(-6)}`,
      name: newUser.name,
      employeeId: newUser.employeeId,
      email: newUser.email,
      role: newUser.role,
      department: newUser.department || 'Operations',
      plantLocation: newUser.plantLocation || 'Main Plant',
      mustChangePassword: false,
      avatar: (newUser.name || 'EM').split(' ').map((n) => n[0]).join('').substring(0, 2).toUpperCase(),
      createdAt: new Date().toISOString(),
    };

    // If password provided and email exists, provision in Firebase Auth safely
    if (newUser.email && newUser.password) {
      createEmployeeFirebaseAuth(newUser.email, newUser.password).catch((authErr) => {
        console.warn('Firebase Auth user creation notice:', authErr.message);
      });
    }

    // Sync to Firestore without plaintext password
    try {
      await saveDocumentWithId(COLLECTIONS.USERS, userRecord.id, userRecord);
    } catch (err) {
      console.warn('Could not sync user to Firestore:', err);
    }

    setUsers((prev) => [userRecord, ...prev]);
    return userRecord;
  };

  /**
   * Delete an employee from directory
   */
  const deleteUser = async (userId) => {
    try {
      await removeDocument(COLLECTIONS.USERS, userId);
    } catch (err) {
      console.warn('Could not delete user from Firestore:', err);
    }
    setUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  /**
   * Complete First-Time Setup
   * Updates credentials in Firebase Authentication and updates profile flag in Firestore
   */
  const completeFirstTimeSetup = async (userId, currentPassword, newPassword) => {
    setAuthError(null);
    setLoading(true);

    // 1. Update password in Firebase Auth if active session exists
    try {
      if (auth.currentUser) {
        await updatePassword(auth.currentUser, newPassword);
      }
    } catch (authErr) {
      console.warn('Firebase Auth updatePassword notice:', authErr.message);
    }

    const targetUser = users.find((u) => u.id === userId || u.employeeId === userId);
    const updatedUser = {
      ...(targetUser || user || {}),
      mustChangePassword: false,
      passwordChangedAt: new Date().toISOString(),
    };
    // Strictly strip plaintext password
    delete updatedUser.password;

    // Update in Firestore
    if (auth.currentUser?.uid) {
      saveDocumentWithId(COLLECTIONS.USERS, auth.currentUser.uid, updatedUser).catch(() => {});
    }
    if (userId) {
      saveDocumentWithId(COLLECTIONS.USERS, userId, updatedUser).catch(() => {});
    }

    setUsers((prev) => prev.map((u) => (u.id === userId ? updatedUser : u)));
    setPendingFirstLoginUser(null);
    setUser(updatedUser);
    sessionStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(updatedUser));
    setLoading(false);

    return {
      success: true,
      user: updatedUser,
      role: updatedUser.role,
      redirectPath: ROLE_ROUTES[updatedUser.role] || '/unauthorized',
    };
  };

  /**
   * Request password reset via Firebase Authentication
   */
  const requestPasswordReset = async (identifier) => {
    setAuthError(null);
    setLoading(true);

    const workforceEmployees = getWorkforceEmployees();
    const resolved = resolveLoginIdentity(identifier, workforceEmployees, users);
    const targetEmail = resolved?.email || (identifier.includes('@') ? identifier.trim() : null);

    if (!targetEmail) {
      setLoading(false);
      const errorMsg = 'Could not find a registered email for this account. Please contact Admin.';
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }

    try {
      await sendPasswordResetEmail(auth, targetEmail);
      setLoading(false);
      return {
        success: true,
        message: `Password reset link has been dispatched to ${targetEmail}. Please check your inbox.`,
        user: { employeeId: resolved?.user?.employeeId || identifier, email: targetEmail },
      };
    } catch (err) {
      console.warn('Firebase sendPasswordResetEmail notice:', err.code, err.message);
      setLoading(false);
      let errorMsg = 'Failed to dispatch password reset email. Please verify identifier.';
      if (err.code === 'auth/user-not-found') {
        errorMsg = 'No account found with this email in the plant identity system.';
      }
      setAuthError(errorMsg);
      return { success: false, error: errorMsg };
    }
  };

  /**
   * Reset password for authenticated user session
   */
  const resetPassword = async (identifier, newPassword) => {
    setAuthError(null);
    setLoading(true);

    try {
      if (auth.currentUser) {
        await updatePassword(auth.currentUser, newPassword);
      }
      setLoading(false);
      return {
        success: true,
        message: 'Password updated successfully in Firebase Authentication.',
      };
    } catch (err) {
      setLoading(false);
      return {
        success: false,
        error: err.message || 'Failed to update password with identity server.',
      };
    }
  };

  /**
   * Request Logout: prompts confirmation dialog first
   */
  const requestLogout = () => {
    setShowLogoutConfirm(true);
  };

  /**
   * Cancel Logout: closes confirmation dialog
   */
  const cancelLogout = () => {
    setShowLogoutConfirm(false);
  };

  /**
   * Complete forced logout action (session wipe)
   */
  const executeLogout = async () => {
    setIsLoggingOut(true);
    try {
      nativeTracking.stopForegroundTracking();
    } catch (_) {}
    try {
      await signOut(auth);
    } catch (err) {
      console.warn('Firebase signOut notice:', err);
    }
    setUser(null);
    setPendingFirstLoginUser(null);
    setAuthError(null);
    try {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      localStorage.removeItem(STORAGE_REMEMBER_KEY);
      sessionStorage.removeItem(STORAGE_SESSION_KEY);
      localStorage.removeItem('rmc_current_user_v2');
      sessionStorage.removeItem('rmc_current_user_v2');
      localStorage.removeItem('rmc_remember_choice_v2');
      sessionStorage.removeItem('rmc_login_toast');
    } catch (err) {
      console.error('Logout storage error:', err);
    } finally {
      setIsLoggingOut(false);
      setShowLogoutConfirm(false);
    }
  };

  /**
   * Logout wrapper:
   * Prompts confirmation dialog by default.
   * If invoked with { force: true } or true, executes immediately.
   */
  const logout = async (forceOrEvent) => {
    if (forceOrEvent === true || (forceOrEvent && forceOrEvent.force === true)) {
      return await executeLogout();
    }
    setShowLogoutConfirm(true);
  };

  const clearAuthError = () => setAuthError(null);

  const syncRolesToFirebase = async () => {
    return await syncRoleAccountsToFirestore(OFFICIAL_ROLE_ACCOUNTS);
  };

  const value = {
    user,
    isAuthenticated: !!user,
    loading,
    authError,
    pendingFirstLoginUser,
    register,
    login,
    logout,
    requestLogout,
    confirmLogout: executeLogout,
    cancelLogout,
    isLogoutModalOpen: showLogoutConfirm,
    switchRole,
    returnToAdmin,
    isMasterAdmin: Boolean(user?.isMasterAdmin || user?.role === ROLES.ADMIN || user?.originalAdminUser),
    addUser,
    deleteUser,
    completeFirstTimeSetup,
    requestPasswordReset,
    resetPassword,
    clearAuthError,
    allUsers: users,
    roles: ROLES,
    roleRoutes: ROLE_ROUTES,
    officialRoleAccounts: OFFICIAL_ROLE_ACCOUNTS,
    syncRolesToFirebase,
    getIdToken: async (forceRefresh = false) => (auth.currentUser ? auth.currentUser.getIdToken(forceRefresh) : null),
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      <LogoutConfirmModal
        isOpen={showLogoutConfirm}
        onClose={cancelLogout}
        onConfirm={executeLogout}
        user={user}
        isLoggingOut={isLoggingOut}
      />
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
