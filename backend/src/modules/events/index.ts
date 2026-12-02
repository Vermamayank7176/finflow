import { env } from '../../config/env';
import type { EventBus } from './event-bus';
import { KafkaEventBus } from './kafka-event-bus';
import { MemoryEventBus } from './memory-event-bus';

export * from './event-types';
export type { EventBus, ConsumerDefinition, AfterCommit, OutboundMessage, DeadLetter } from './event-bus';
export { MemoryEventBus } from './memory-event-bus';
export { processOnce, consumeWithRetry, parseEnvelope } from './consumer-runner';
export { ProcessedEventModel } from './processed-event.model';

let bus: EventBus | null = null;

/** Process-wide event bus selected by EVENT_BUS_TRANSPORT. */
export const getEventBus = (): EventBus => {
  bus ??= env.EVENT_BUS_TRANSPORT === 'kafka' ? new KafkaEventBus() : new MemoryEventBus();
  return bus;
};

/** Test hook: swap the bus (e.g. a fresh MemoryEventBus per test file). */
export const setEventBus = (next: EventBus | null) => {
  bus = next;
};
