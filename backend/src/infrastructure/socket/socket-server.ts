import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { env } from '../../config/env';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';
import { createRedisConnection, isRedisReady } from '../redis/client';

export interface SocketIdentity {
  userId: string;
  role: 'USER' | 'ADMIN' | 'SUPER_ADMIN';
  sessionId: string;
}

let io: Server | null = null;
let adapterClients: { quit: () => Promise<unknown> }[] = [];

export const userRoom = (userId: string) => `user:${userId}`;
export const ADMIN_ROOM = 'admins';

/**
 * Socket.IO gateway. Every connection must present a valid access token in the handshake
 * (`auth.token`); the socket joins only its own user room, so users can never receive
 * another user's events. With Redis available, the Redis adapter fans emits out across
 * all API instances.
 */
export async function createSocketServer(
  httpServer: HttpServer,
  verify: (token: string) => Promise<SocketIdentity>,
): Promise<Server> {
  io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: false,
    cors: { origin: env.CORS_ORIGINS, credentials: true },
    pingInterval: 25_000,
    pingTimeout: 20_000,
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000, skipMiddlewares: false },
  });

  if (env.REDIS_ENABLED && isRedisReady()) {
    const pub = createRedisConnection('socket-pub');
    const sub = createRedisConnection('socket-sub');
    try {
      await Promise.all([pub.connect(), sub.connect()]);
      io.adapter(createAdapter(pub, sub));
      adapterClients = [pub, sub];
      logger.info('Socket.IO Redis adapter enabled (multi-instance fan-out)');
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'Socket.IO Redis adapter unavailable — single-instance delivery only');
      pub.disconnect();
      sub.disconnect();
    }
  }

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) return next(new Error('UNAUTHORIZED'));
    try {
      socket.data.identity = await verify(token);
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const identity = socket.data.identity as SocketIdentity;
    void socket.join(userRoom(identity.userId));
    if (identity.role === 'ADMIN' || identity.role === 'SUPER_ADMIN') void socket.join(ADMIN_ROOM);
    metrics.socketConnections.inc();
    socket.emit('connected', { userId: identity.userId, recovered: socket.recovered });
    socket.on('disconnect', () => metrics.socketConnections.dec());
  });
  return io;
}

export const emitToUser = (userId: string, event: string, payload: unknown) => {
  io?.to(userRoom(userId)).emit(event, payload);
};

export const emitToAdmins = (event: string, payload: unknown) => {
  io?.to(ADMIN_ROOM).emit(event, payload);
};

/** Forcibly disconnects every socket of a user (logout-all, suspension). */
export const disconnectUser = (userId: string) => {
  io?.in(userRoom(userId)).disconnectSockets(true);
};

export async function closeSocketServer(): Promise<void> {
  if (io) {
    await new Promise<void>((resolve) => io!.close(() => resolve()));
    io = null;
  }
  await Promise.allSettled(adapterClients.map((c) => c.quit()));
  adapterClients = [];
}
