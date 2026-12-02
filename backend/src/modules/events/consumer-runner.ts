import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { isDuplicateKeyError, runInTransaction } from '../../infrastructure/database/transaction';
import { runWithContext } from '../../shared/context/request-context';
import { uuid } from '../../shared/utils/crypto';
import { sleep } from '../../shared/utils/time';
import { ALL_EVENT_TYPES, type EventEnvelope } from './event-types';
import type { AfterCommit, ConsumerDefinition, DeadLetter } from './event-bus';
import { ProcessedEventModel } from './processed-event.model';

export const MAX_CONSUMER_ATTEMPTS = 3;

/** Structural validation of an incoming envelope (never trust the wire). */
export function parseEnvelope(raw: string | Buffer | null | undefined): EventEnvelope {
  const value = JSON.parse(raw ? raw.toString() : 'null') as Partial<EventEnvelope> | null;
  if (
    !value ||
    typeof value.eventId !== 'string' ||
    typeof value.eventType !== 'string' ||
    !ALL_EVENT_TYPES.includes(value.eventType) ||
    typeof value.payload !== 'object' ||
    value.payload === null
  ) {
    throw new Error('Malformed event envelope');
  }
  return value as EventEnvelope;
}

/**
 * Idempotent consumption: the processed-event marker and the handler's writes commit in ONE
 * transaction. A redelivered event finds the marker and is skipped — at-least-once delivery
 * becomes effectively-once processing.
 */
export async function processOnce(def: ConsumerDefinition, event: EventEnvelope): Promise<'processed' | 'duplicate'> {
  let after: AfterCommit | void = undefined;
  let outcome: 'processed' | 'duplicate';
  try {
    outcome = await runInTransaction(
      async (session) => {
        const seen = await ProcessedEventModel.exists({ consumerGroup: def.group, eventId: event.eventId }).session(session);
        if (seen) return 'duplicate' as const;
        await ProcessedEventModel.create([{ consumerGroup: def.group, eventId: event.eventId, eventType: event.eventType }], { session });
        after = await def.handle(event, session);
        return 'processed' as const;
      },
      { label: `consumer.${def.group}` },
    );
  } catch (err) {
    // Another consumer instance committed the same event first.
    if (isDuplicateKeyError(err)) return 'duplicate';
    throw err;
  }
  if (outcome === 'processed' && after) {
    try {
      await (after as AfterCommit)();
    } catch (err) {
      logger.warn({ err, group: def.group, eventId: event.eventId }, 'after-commit side effect failed (non-critical)');
    }
  }
  return outcome;
}

/** Bounded retries with backoff; on exhaustion the event goes to the group's dead-letter sink. */
export async function consumeWithRetry(
  def: ConsumerDefinition,
  event: EventEnvelope,
  deadLetter: (dl: DeadLetter) => Promise<void>,
): Promise<void> {
  await runWithContext({ requestId: uuid(), correlationId: event.correlationId ?? event.eventId }, async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_CONSUMER_ATTEMPTS; attempt++) {
      try {
        const outcome = await processOnce(def, event);
        metrics.eventsConsumedTotal.inc({ group: def.group, event_type: event.eventType, outcome });
        logger.debug({ group: def.group, eventType: event.eventType, eventId: event.eventId, outcome }, 'event consumed');
        return;
      } catch (err) {
        lastError = err;
        metrics.eventsConsumedTotal.inc({ group: def.group, event_type: event.eventType, outcome: 'error' });
        logger.warn({ err, group: def.group, eventId: event.eventId, attempt }, 'event handler failed');
        if (attempt < MAX_CONSUMER_ATTEMPTS) await sleep(100 * 2 ** attempt);
      }
    }
    metrics.eventsConsumedTotal.inc({ group: def.group, event_type: event.eventType, outcome: 'dead_lettered' });
    logger.error({ group: def.group, eventId: event.eventId, eventType: event.eventType }, 'event dead-lettered');
    await deadLetter({
      group: def.group,
      event,
      error: (lastError as Error)?.message ?? String(lastError),
      attempts: MAX_CONSUMER_ATTEMPTS,
      failedAt: new Date().toISOString(),
    });
  });
}
