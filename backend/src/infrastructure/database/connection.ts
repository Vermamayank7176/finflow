import os from 'node:os';
import mongoose from 'mongoose';
import { env } from '../../config/env';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';

mongoose.set('strictQuery', true);
// Indexes and collections are created explicitly by initDatabase() so startup is deterministic.
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

let listenersAttached = false;
let closing = false;

const attachListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;
  const c = mongoose.connection;
  c.on('connected', () => {
    metrics.dependencyUp.set({ dependency: 'mongodb' }, 1);
    logger.info('MongoDB connected');
  });
  c.on('reconnected', () => {
    metrics.dependencyUp.set({ dependency: 'mongodb' }, 1);
    logger.warn('MongoDB reconnected');
  });
  c.on('disconnected', () => {
    metrics.dependencyUp.set({ dependency: 'mongodb' }, 0);
    if (closing) logger.info('MongoDB connection closed');
    else logger.warn('MongoDB disconnected — driver will keep retrying');
  });
  c.on('error', (err) => logger.error({ err }, 'MongoDB connection error'));
};

/**
 * Connects to MongoDB and verifies it is a replica set. Multi-document transactions
 * are NOT available on a standalone mongod, and FinFlow's financial writes depend on them.
 */
export async function connectDatabase(uri = env.MONGO_URI, dbName = env.MONGO_DB_NAME): Promise<typeof mongoose> {
  attachListeners();
  closing = false;
  await mongoose.connect(uri, {
    dbName,
    maxPoolSize: env.MONGO_MAX_POOL_SIZE,
    minPoolSize: 2,
    serverSelectionTimeoutMS: env.MONGO_SERVER_SELECTION_TIMEOUT_MS,
    retryWrites: true,
    retryReads: true,
    writeConcern: { w: 'majority' },
    readPreference: 'primary',
    // Hand the driver Node's `os` module directly; driver 7.9 otherwise loads it with a dynamic
    // import(), which fails inside CommonJS sandboxes such as Jest's VM.
    runtimeAdapters: { os },
  });

  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello.setName) {
    await mongoose.disconnect();
    throw new Error(
      'MongoDB is running as a standalone server. FinFlow requires a replica set because ' +
        'multi-document ACID transactions are not supported on standalone deployments.',
    );
  }
  logger.info({ replicaSet: hello.setName, db: mongoose.connection.name }, 'MongoDB replica set verified');
  return mongoose;
}

export async function disconnectDatabase(): Promise<void> {
  closing = true;
  await mongoose.disconnect();
}

export async function pingDatabase(): Promise<boolean> {
  try {
    if (mongoose.connection.readyState !== 1) return false;
    await mongoose.connection.db!.admin().command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
}
