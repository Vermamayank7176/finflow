import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import { refreshSession, tokenStore } from '../api/client';
import { moneyKeys, qk } from '../api/query-keys';
import { isAdmin, type Notification, type RiskFlag } from '../api/types';
import { useToast } from '../components/ui/toast';
import { useAuth } from './auth';

const SocketContext = createContext<{ connected: boolean }>({ connected: false });

/**
 * Real-time channel. Server events never carry authority — they only tell the UI WHAT to
 * refetch from the API (the source of truth). Reconnects re-authenticate with a fresh token
 * and resync unread notifications, so nothing is lost while offline.
 */
export function SocketProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [connected, setConnected] = useState(false);
  const userId = user?.id;
  const adminUser = isAdmin(user?.role);

  useEffect(() => {
    if (status !== 'authenticated' || !userId) return;
    const socket: Socket = io({
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: (cb) => cb({ token: tokenStore.get() }),
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 10_000,
    });

    socket.on('connect', () => {
      setConnected(true);
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', async (err) => {
      setConnected(false);
      if (err.message === 'UNAUTHORIZED') {
        const token = await refreshSession();
        if (token) socket.connect();
      }
    });
    socket.on('notification:new', (n: Notification) => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      toast.info(n.title, n.message);
    });
    socket.on('wallet:updated', () => {
      for (const key of moneyKeys) void queryClient.invalidateQueries({ queryKey: key });
    });
    if (adminUser) {
      socket.on('risk:flag', (f: RiskFlag) => {
        void queryClient.invalidateQueries({ queryKey: qk.admin('risk') });
        toast.info(`Risk flag: ${f.rule.replace(/_/g, ' ').toLowerCase()}`, `${f.severity} — ${f.description}`);
      });
    }
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      setConnected(false);
    };
  }, [status, userId, adminUser, queryClient, toast]);

  return <SocketContext.Provider value={{ connected }}>{children}</SocketContext.Provider>;
}

export const useSocketStatus = () => useContext(SocketContext);
