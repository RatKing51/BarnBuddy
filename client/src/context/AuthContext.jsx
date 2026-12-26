import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth as useClerkAuth, useUser } from "@clerk/react";
import { accountClientId, bindAccountSession, getSessionToken, notifyAccountWrite } from "../api/axios";
import { API_URL, CLERK_PREMIUM_FEATURE_SLUG, CLERK_PREMIUM_PLAN_ID, CLERK_PREMIUM_PLAN_SLUG } from "../config/env";
import { getSubscriptionFromClerk } from "../config/subscription";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    const auth = useClerkAuth();
    // A switch can go straight from signed in to signed in. Reset all
    // account state (including drafts and preferences) at that boundary.
    return (
        <AccountSession key={`${auth.userId ?? ""}:${auth.sessionId ?? ""}`} auth={auth}>
            {children}
        </AccountSession>
    );
}

function AccountSession({ auth, children }) {
    const { isLoaded, isSignedIn, userId, getToken, signOut, sessionClaims, has } = auth;
    const { user: clerkUser } = useUser();
    const [backendUser, setBackendUser] = useState(null);
    const [backendPreferences, setBackendPreferences] = useState(null);
    const [backendAuthLoading, setBackendAuthLoading] = useState(true);
    const [backendAuthError, setBackendAuthError] = useState(null);
    const requestId = useRef(0);
    const preferenceSave = useRef(0);
    const [session] = useState(() => ({ userId, getToken }));

    useLayoutEffect(() => bindAccountSession(session), [session]);
    useLayoutEffect(() => { session.getToken = getToken; }, [getToken, session]);
    const isCurrentSession = useCallback(() => !session.signal.aborted, [session]);

    const logout = useCallback(async function logout() {
        await signOut();
    }, [signOut]);

    const authFetch = useCallback(async function authFetch(url, options = {}) {
        const token = await getSessionToken(session);
        const headers = new Headers(options.headers || {});
        headers.set("X-BarnBuddy-Client", accountClientId);
        headers.set("X-BarnBuddy-Account", session.userId);
        headers.set("Authorization", `Bearer ${token}`);
        if (!headers.has("Content-Type") && !(options.body instanceof FormData)) {
            headers.set("Content-Type", "application/json");
        }
        const response = await fetch(url, {
            ...options,
            headers,
            signal: options.signal ? AbortSignal.any([session.signal, options.signal]) : session.signal,
        });
        if (response.ok) notifyAccountWrite(session, options.method);
        return response;
    }, [session]);

    const refreshBackendUser = useCallback(async function refreshBackendUser({ refreshFfaAccess = false, mayApply, signal } = {}) {
        if (!isSignedIn) return null;
        const id = ++requestId.current;
        const savedAtStart = preferenceSave.current;
        if (refreshFfaAccess) {
            // Invitation acceptance can change membership within the same session.
            await authFetch(`${API_URL}/api/ffa-chapters/me`, { signal }).catch(() => null);
        }

        const res = await authFetch(`${API_URL}/auth/me`, { cache: "no-store", signal });
        const data = await res.json();
        if (!res.ok || !data.user || data.user.clerkUserId !== userId) {
            throw new Error(data.error || data.message || "Failed to sync account");
        }

        if (session.signal.aborted || id !== requestId.current || (mayApply && !mayApply())) return null;
        setBackendUser(data.user);
        if (savedAtStart === preferenceSave.current) setBackendPreferences(data.preferences || null);
        setBackendAuthError(null);
        return data;
    }, [authFetch, isSignedIn, session, userId]);

    useEffect(() => {
        if (!isLoaded) return;
        if (!isSignedIn) {
            setBackendAuthLoading(false);
            return;
        }

        let cancelled = false;
        setBackendAuthLoading(true);
        refreshBackendUser().catch(error => {
            if (!cancelled) setBackendAuthError(error);
        }).finally(() => {
            if (!cancelled) setBackendAuthLoading(false);
        });
        return () => { cancelled = true; };
    }, [isLoaded, isSignedIn, refreshBackendUser]);

    const savePreferences = useCallback(async patch => {
        const response = await authFetch(`${API_URL}/auth/preferences`, {
            method: "PATCH",
            body: JSON.stringify(patch),
        });
        if (!response.ok) throw new Error("Failed to save preferences");
        const saved = await response.json();
        preferenceSave.current++;
        setBackendPreferences(saved);
    }, [authFetch]);

    const deleteAccount = useCallback(async function deleteAccount() {
        const res = await authFetch(`${API_URL}/auth/me`, {
            method: "DELETE",
        });

        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || "Failed to delete account");
        }

        await signOut();
    }, [authFetch, signOut]);

    const user = isSignedIn && clerkUser?.id === userId ? clerkUser : null;
    const loading = !isLoaded;
    const hasPremiumAccess = useMemo(() => {
        if (!isLoaded || !isSignedIn || typeof has !== "function") return false;

        const planCandidates = [CLERK_PREMIUM_PLAN_SLUG, CLERK_PREMIUM_PLAN_ID, "premium", "pro"].filter(Boolean);
        const featureCandidates = [CLERK_PREMIUM_FEATURE_SLUG, "premium_access"].filter(Boolean);
        const hasAccess = (kind, value) => {
            try {
                return has({ [kind]: value });
            } catch (err) {
                console.warn("Clerk access check failed:", { kind, value, error: err.message });
                return false;
            }
        };

        return Boolean(
            planCandidates.some((plan) => hasAccess("plan", plan)) ||
            featureCandidates.some((feature) => hasAccess("feature", feature))
        );
    }, [has, isLoaded, isSignedIn]);

    const subscription = useMemo(
        () => getSubscriptionFromClerk({
            user,
            sessionClaims,
            backendUser,
            hasPremiumAccess,
        }),
        [backendUser, user, hasPremiumAccess, sessionClaims]
    );

    const value = useMemo(
        () => ({
            user,
            backendUser,
            isCurrentSession,
            backendPreferences,
            savePreferences,
            backendAuthLoading,
            backendAuthError,
            subscription,
            logout,
            deleteAccount,
            loading,
            authFetch,
            refreshBackendUser,
        }),
        [
            user,
            backendUser,
            isCurrentSession,
            backendPreferences,
            savePreferences,
            backendAuthLoading,
            backendAuthError,
            subscription,
            logout,
            deleteAccount,
            loading,
            authFetch,
            refreshBackendUser,
        ]
    );

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
    return useContext(AuthContext);
}
