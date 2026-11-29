import axios from "axios";
import { API_BASE_URL } from "../config/env";

let authTokenGetter = null;
// Each open page has its own ID, including two tabs sharing the same Clerk session.
export const accountClientId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");

export function setAuthTokenGetter(getToken) {
    authTokenGetter = getToken;
}

const api = axios.create({
    baseURL: API_BASE_URL,
});

api.interceptors.request.use(
    async (config) => {
        if (!["get", "head", "options"].includes(config.method)) {
            config.headers["X-BarnBuddy-Client"] = accountClientId;
        }
        let token = authTokenGetter ? await authTokenGetter() : null;
        if (!token && authTokenGetter) {
            token = await authTokenGetter({ skipCache: true });
        }
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
)

export default api;
