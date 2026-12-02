import type { ClientSession } from 'mongoose';
import type { CheckResult } from '../health/health.service';
import type { EventEnvelope, EventType } from './event-types';

export interface OutboundMessage {
  topic: string;
  key: string;
  event: EventEnvelope;
}

/** Side effect to run only AFTER the consumer's database transaction commits (e.g. socket push). */
export type AfterCommit = () => Promise<void> | void;

export interface ConsumerDefinition {
  /** Logical group name, e.g. "notifications" → Kafka group "finflow-notifications". */
  group: string;
  eventTypes: EventType[];
  /** Runs inside a MongoDB transaction together with the processed-event marker. */
  handle: (event: EventEnvelope, session: ClientSession) => Promise<AfterCommit | void>;
}

export interface DeadLetter {
  group: string;
  event: EventEnvelope | null;
  raw?: string;
  error: string;
  attempts: number;
  failedAt: string;
}

/**
 * Port for the event transport. Kafka in production/docker; in-memory for tests and
 * Kafka-less local runs. Both share the same consumer runner (idempotency, retry, DLQ).
 */
export interface EventBus {
  readonly name: 'kafka' | 'memory';
  start(consumers: ConsumerDefinition[], opts: { consume: boolean }): Promise<void>;
  publish(messages: OutboundMessage[]): Promise<void>;
  /** False while the transport is known to be unable to publish (e.g. producer disconnected). */
  isReady(): boolean;
  stop(): Promise<void>;
  health(): Promise<CheckResult>;
  consumerLag(): Promise<Record<string, Record<string, number>>>;
}
