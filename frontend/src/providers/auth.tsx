import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { onSessionChange, refreshSession, tokenStore } from '../api/client';
import { authApi } from '../api/endpoints';
import type { User } from '../api/types';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: User | null;
  login: (email: string, password: string) => Promise<User>;
  register: (body: { fullName: string; email: string; password: string; confirmPassword: string; currency?: string }) => Promise<User>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  setUser: (u: User) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Session lifecycle. On load we try a silent refresh with the HttpOnly cookie; the access token
 * lives only in memory. The server is the only authority on who is signed in.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUserState] = useState<User | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    const off = onSessionChange((u) => {
      setUserState(u);
      setStatus(u ? 'authenticated' : 'anonymous');
      if (!u) queryClient.clear();
    });
    void refreshSession().then((token) => {
      if (!token) setStatus((s) => (s === 'loading' ? 'anonymous' : s));
    });
    return () => {
      off();
    };
  }, [queryClient]);

  const login = useCallback(async (email: string, password: string) => {
    const data = await authApi.login(email, password);
    setUserState(data.user);
    setStatus('authenticated');
    return data.user;
  }, []);

  const register = useCallback(async (body: Parameters<AuthContextValue['register']>[0]) => {
    const data = await authApi.register(body);
    setUserState(data.user);
    setStatus('authenticated');
    return data.user;
  }, []);

  const finish = useCallback(() => {
    tokenStore.set(null);
    setUserState(null);
    setStatus('anonymous');
    queryClient.clear();
  }, [queryClient]);

  const logout = useCallback(async () => {
    await authApi.logout();
    finish();
  }, [finish]);

  const logoutAll = useCallback(async () => {
    await authApi.logoutAll();
    finish();
  }, [finish]);

  const value = useMemo(() => ({ status, user, login, register, logout, logoutAll, setUser: setUserState }), [status, user, login, register, logout, logoutAll]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};
