import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import { readCookie } from '../lib/utils';
import type { Pagination, User } from './types';

/** Normalised API error — the UI branches on `code`, never on message text. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export const toApiError = (err: unknown): ApiError => {
  if (err instanceof ApiError) return err;
  const e = err as AxiosError<{ error?: { code: string; message: string; details?: unknown }; requestId?: string }>;
  if (e?.response?.data?.error) {
    const { code, message, details } = e.response.data.error;
    return new ApiError(e.response.status, code, message, details, e.response.data.requestId);
  }
  if (e?.code === 'ECONNABORTED') return new ApiError(0, 'NETWORK_TIMEOUT', 'The request timed out. Check your connection and retry.');
  return new ApiError(e?.response?.status ?? 0, 'NETWORK_ERROR', 'Cannot reach FinFlow right now. Please retry.');
};

// ---- access token: memory only (never localStorage), so XSS cannot read a long-lived credential ----
let accessToken: string | null = null;
type SessionListener = (user: User | null) => void;
const sessionListeners = new Set<SessionListener>();
export const tokenStore = {
  get: () => accessToken,
  set: (token: string | null) => {
    accessToken = token;
  },
};
export const onSessionChange = (l: SessionListener) => {
  sessionListeners.add(l);
  return () => sessionListeners.delete(l);
};
const emitSession = (user: User | null) => sessionListeners.forEach((l) => l(user));

export const api = axios.create({ baseURL: '/api/v1', withCredentials: true, timeout: 30_000 });

api.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

const csrfHeaders = () => ({ 'X-CSRF-Token': decodeURIComponent(readCookie('ff_csrf') ?? '') });

let refreshing: Promise<string | null> | null = null;

/**
 * Silent re-authentication with the HttpOnly refresh cookie (+ CSRF double-submit header).
 * Single-flight: concurrent 401s share ONE refresh. A 409 REFRESH_TOKEN_RACE (another tab just
 * rotated the cookie) is retried once — the browser already holds the new cookie.
 */
export function refreshSession(): Promise<string | null> {
  refreshing ??= (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await axios.post('/api/v1/auth/refresh', null, { withCredentials: true, headers: csrfHeaders(), timeout: 15_000 });
        accessToken = res.data.data.accessToken;
        emitSession(res.data.data.user);
        return accessToken;
      } catch (err) {
        const apiErr = toApiError(err);
        if (apiErr.code === 'REFRESH_TOKEN_RACE' && attempt === 0) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        accessToken = null;
        if (apiErr.status === 401 || apiErr.status === 403) emitSession(null);
        return null;
      }
    }
    return null;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

const RETRYABLE_AUTH_CODES = new Set(['TOKEN_EXPIRED', 'TOKEN_INVALID', 'UNAUTHORIZED']);

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError<{ error?: { code: string } }>) => {
    const original = error.config as (AxiosRequestConfig & { _retried?: boolean }) | undefined;
    const code = error.response?.data?.error?.code;
    if (error.response?.status === 401 && original && !original._retried && !original.url?.startsWith('/auth/') && code && RETRYABLE_AUTH_CODES.has(code)) {
      original._retried = true;
      const token = await refreshSession();
      if (token) return api(original);
    }
    if (error.response?.status === 401 && code && ['SESSION_REVOKED', 'REFRESH_TOKEN_REUSED'].includes(code)) {
      accessToken = null;
      emitSession(null);
    }
    return Promise.reject(toApiError(error));
  },
);

export const authCookieRequest = (url: string) => axios.post(`/api/v1${url}`, null, { withCredentials: true, headers: csrfHeaders() });

/** Unwraps the { success, data, meta } envelope. */
export async function get<T>(url: string, params?: object): Promise<T> {
  const res = await api.get(url, { params });
  return res.data.data as T;
}
export async function getPage<T>(url: string, params?: object): Promise<{ items: T[]; pagination: Pagination }> {
  const res = await api.get(url, { params });
  return { items: res.data.data as T[], pagination: res.data.meta.pagination };
}
export async function send<T>(method: 'post' | 'patch' | 'put' | 'delete', url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await api.request({ method, url, data: body, headers });
  return res.data.data as T;
}
