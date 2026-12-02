import mongoose from 'mongoose';
import { logger } from '../logger/logger';
import { COLLECTION_VALIDATORS } from './collection-validators';

/**
 * Deterministic schema setup at boot (instead of Mongoose's lazy autoCreate/autoIndex):
 *  1. create every registered collection (transactions cannot implicitly create some)
 *  2. build all declared indexes — unique indexes are correctness guarantees here
 *  3. apply $jsonSchema validators as a database-level backstop for financial invariants
 */
export async function initDatabase(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('initDatabase() called before connectDatabase()');

  for (const model of Object.values(mongoose.connection.models)) {
    try {
      await model.createCollection();
    } catch (err) {
      if ((err as { codeName?: string }).codeName !== 'NamespaceExists') throw err;
    }
    await model.createIndexes();
  }

  const registered = new Set(Object.values(mongoose.connection.models).map((m) => m.collection.collectionName));
  for (const [collection, validator] of Object.entries(COLLECTION_VALIDATORS)) {
    if (!registered.has(collection)) continue;
    await db.command({ collMod: collection, validator, validationLevel: 'strict', validationAction: 'error' });
  }
  logger.info({ models: Object.keys(mongoose.connection.models).length }, 'Database collections, indexes and validators ready');
}
