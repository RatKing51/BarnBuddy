import axios from "axios";
import { API_BASE_URL } from "../config/env";

export const ACCOUNT_CHANGE = "barnbuddy:account-change";
export const RECORD_CONFLICT = "barnbuddy:record-conflict";
// Different tabs can share a Clerk session. Never persist this ID in storage.
export const accountClientId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");

let activeSession;

export function bindAccountSession(session) {
    activeSession = session;
    const controller = new AbortController();
    session.signal = controller.signal;
    let timer;
    // This is a wake-up hint only. Each page fetches its own authenticated revision.
    if (session.userId && typeof BroadcastChannel !== "undefined") {
        try {
            session.channel = new BroadcastChannel(`barnbuddy:changes:${session.userId}`);
            session.channel.onmessage = () => {
                clearTimeout(timer);
                // Give the server's response-finish activity logger time to commit.
                timer = setTimeout(() => window.dispatchEvent(new Event(ACCOUNT_CHANGE)), 250);
            };
        } catch {
            // Storage-restricted browsers still have server polling.
        }
    }
    return () => {
        controller.abort();
        clearTimeout(timer);
        session.channel?.close();
        if (session === activeSession) activeSession = null;
    };
}

export function notifyAccountWrite(session, method) {
    if (session === activeSession && /^(post|put|patch|delete)$/i.test(method)) {
        session.channel?.postMessage("changed");
    }
}

export async function getSessionToken(session) {
    session.signal.throwIfAborted();
    let token = await session.getToken();
    if (!token && !session.signal.aborted) token = await session.getToken({ skipCache: true });
    session.signal.throwIfAborted();
    if (!token) throw new Error("Sign in again to continue.");
    return token;
}

const api = axios.create({ baseURL: API_BASE_URL });

api.interceptors.request.use(async config => {
    const session = activeSession;
    if (!session?.userId) throw new axios.Cancel("No active account");
    config.accountSession = session;
    config.signal = config.signal ? AbortSignal.any([session.signal, config.signal]) : session.signal;
    config.headers["X-BarnBuddy-Client"] = accountClientId;
    config.headers["X-BarnBuddy-Account"] = session.userId;
    config.headers.Authorization = `Bearer ${await getSessionToken(session)}`;
    return config;
});

api.interceptors.response.use(response => {
    notifyAccountWrite(response.config.accountSession, response.config.method);
    return response;
}, error => {
    if (error.config?.accountSession === activeSession && error.response?.data?.code === "STALE_RECORD") {
        window.dispatchEvent(new Event(RECORD_CONFLICT));
    }
    return Promise.reject(error);
});

export default api;
