import type { ClientSession } from 'mongoose';
import { OutboxEventModel } from './outbox.model';
import { partitionKeyFor, topicFor, type EventEnvelope } from '../events/event-types';

type Listener = () => void;
const listeners = new Set<Listener>();

/**
 * Writes events to the outbox INSIDE the caller's MongoDB transaction. The event becomes
 * visible to the outbox worker only if the business change commits — the dual-write
 * problem disappears because there is only one write: to MongoDB.
 */
export async function enqueueEvents(events: EventEnvelope[], session: ClientSession): Promise<void> {
  if (events.length === 0) return;
  await OutboxEventModel.insertMany(
    events.map((e) => ({
      eventId: e.eventId,
      eventType: e.eventType,
      topic: topicFor(e.eventType),
      partitionKey: partitionKeyFor(e),
      payload: e,
      status: 'PENDING',
      availableAt: new Date(),
    })),
    { session },
  );
}

/** Wakes the outbox worker after a commit so events go out in milliseconds, not on the next poll. */
export const notifyOutbox = () => listeners.forEach((l) => l());
export const onOutboxNotify = (l: Listener) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
