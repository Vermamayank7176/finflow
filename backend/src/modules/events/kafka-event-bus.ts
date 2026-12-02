import { Kafka, Partitioners, logLevel, type Admin, type Consumer, type Producer } from 'kafkajs';
import { env } from '../../config/env';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { sleep } from '../../shared/utils/time';
import type { CheckResult } from '../health/health.service';
import { ALL_EVENT_TYPES, dlqTopicFor, topicFor } from './event-types';
import type { ConsumerDefinition, DeadLetter, EventBus, OutboundMessage } from './event-bus';
import { consumeWithRetry, parseEnvelope } from './consumer-runner';

const KAFKA_LOG_LEVEL: Record<number, 'error' | 'warn' | 'info' | 'debug'> = {
  [logLevel.ERROR]: 'error',
  [logLevel.WARN]: 'warn',
  [logLevel.INFO]: 'info',
  [logLevel.DEBUG]: 'debug',
};

/**
 * Kafka transport (KafkaJS).
 *  - idempotent producer, acks=all, keyed by wallet/user → per-entity ordering
 *  - one consumer group per ConsumerDefinition; offsets committed only after the handler
 *    (incl. its DB transaction) succeeds → at-least-once; consumers are idempotent
 *  - poison / exhausted messages → per-group dead-letter topic with error headers
 *  - connects in the background with retries: the API stays up while Kafka is down and
 *    events simply wait in the outbox
 */
export class KafkaEventBus implements EventBus {
  readonly name = 'kafka' as const;
  private readonly kafka: Kafka;
  private readonly producer: Producer;
  private readonly admin: Admin;
  private readonly consumers = new Map<string, Consumer>();
  private defs: ConsumerDefinition[] = [];
  private producerReady = false;
  private adminReady = false;
  private stopped = false;
  private bootstrap: Promise<void> | null = null;

  constructor() {
    this.kafka = new Kafka({
      clientId: env.KAFKA_CLIENT_ID,
      brokers: env.KAFKA_BROKERS,
      logLevel: logLevel.WARN,
      logCreator: () => ({ level, log }) => {
        const { message, ...extra } = log;
        logger[KAFKA_LOG_LEVEL[level] ?? 'info']({ kafka: extra }, `kafka: ${message}`);
      },
      retry: { initialRetryTime: 300, retries: 8 },
      connectionTimeout: 5_000,
    });
    this.producer = this.kafka.producer({
      idempotent: true,
      maxInFlightRequests: 1,
      allowAutoTopicCreation: false,
      createPartitioner: Partitioners.DefaultPartitioner,
    });
    this.admin = this.kafka.admin();
  }

  /** Retries `fn` with backoff until it succeeds or the bus is stopped. */
  private async retryForever(name: string, fn: () => Promise<void>): Promise<void> {
    for (let attempt = 1; !this.stopped; attempt++) {
      try {
        await fn();
        metrics.dependencyUp.set({ dependency: 'kafka' }, 1);
        logger.info({ component: name }, 'Kafka component ready');
        return;
      } catch (err) {
        metrics.dependencyUp.set({ dependency: 'kafka' }, 0);
        const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
        logger.warn({ component: name, err: (err as Error).message, retryInMs: delay }, 'Kafka unavailable, retrying');
        await sleep(delay);
      }
    }
  }

  private allTopics(): string[] {
    return [...ALL_EVENT_TYPES.map(topicFor), ...this.defs.map((d) => dlqTopicFor(d.group))];
  }

  private async ensureTopics(): Promise<void> {
    if (!env.KAFKA_ENSURE_TOPICS) return;
    const existing = new Set(await this.admin.listTopics());
    const missing = this.allTopics().filter((t) => !existing.has(t));
    if (missing.length === 0) return;
    await this.admin.createTopics({
      waitForLeaders: true,
      topics: missing.map((topic) => ({
        topic,
        numPartitions: env.KAFKA_TOPIC_PARTITIONS,
        replicationFactor: env.KAFKA_REPLICATION_FACTOR,
        configEntries: [{ name: 'retention.ms', value: String(7 * 86_400_000) }],
      })),
    });
    logger.info({ created: missing }, 'Kafka topics created');
  }

  async start(defs: ConsumerDefinition[], opts: { consume: boolean }): Promise<void> {
    this.defs = defs;
    this.bootstrap = this.retryForever('bootstrap', async () => {
      await this.admin.connect();
      this.adminReady = true;
      await this.ensureTopics();
      await this.producer.connect();
      this.producerReady = true;
    });
    if (opts.consume) {
      void this.bootstrap.then(() =>
        Promise.all(defs.map((def) => this.retryForever(`consumer:${def.group}`, () => this.startConsumer(def)))),
      );
    }
  }

  private groupId(def: ConsumerDefinition) {
    return `${env.KAFKA_CONSUMER_GROUP_PREFIX}${def.group}`;
  }

  private async startConsumer(def: ConsumerDefinition): Promise<void> {
    const consumer = this.kafka.consumer({ groupId: this.groupId(def), allowAutoTopicCreation: false, sessionTimeout: 30_000, heartbeatInterval: 3_000 });
    consumer.on(consumer.events.CRASH, ({ payload }) =>
      logger.error({ group: def.group, err: payload.error?.message, restart: payload.restart }, 'Kafka consumer crashed'),
    );
    await consumer.connect();
    await consumer.subscribe({ topics: def.eventTypes.map(topicFor), fromBeginning: true });
    await consumer.run({
      partitionsConsumedConcurrently: 3,
      eachMessage: async ({ topic, partition, message }) => {
        let event;
        try {
          event = parseEnvelope(message.value);
        } catch (err) {
          await this.deadLetter({ group: def.group, event: null, raw: message.value?.toString().slice(0, 10_000), error: (err as Error).message, attempts: 0, failedAt: new Date().toISOString() }, topic);
          return;
        }
        logger.debug({ topic, partition, offset: message.offset, eventId: event.eventId }, 'kafka message received');
        await consumeWithRetry(def, event, (dl) => this.deadLetter(dl, topic));
      },
    });
    this.consumers.set(def.group, consumer);
  }

  /** Throws if the DLQ write fails, so the offset is NOT committed and the message is retried. */
  private async deadLetter(dl: DeadLetter, originalTopic: string): Promise<void> {
    await this.producer.send({
      topic: dlqTopicFor(dl.group),
      acks: -1,
      messages: [
        {
          key: dl.event?.eventId ?? null,
          value: dl.event ? JSON.stringify(dl.event) : (dl.raw ?? ''),
          headers: {
            'x-original-topic': originalTopic,
            'x-consumer-group': dl.group,
            'x-error': dl.error.slice(0, 500),
            'x-attempts': String(dl.attempts),
            'x-failed-at': dl.failedAt,
          },
        },
      ],
    });
  }

  async publish(messages: OutboundMessage[]): Promise<void> {
    if (!this.producerReady) throw new Error('Kafka producer is not connected');
    const byTopic = new Map<string, OutboundMessage[]>();
    for (const m of messages) byTopic.set(m.topic, [...(byTopic.get(m.topic) ?? []), m]);
    await this.producer.sendBatch({
      acks: -1,
      topicMessages: [...byTopic.entries()].map(([topic, msgs]) => ({
        topic,
        messages: msgs.map((m) => ({
          key: m.key,
          value: JSON.stringify(m.event),
          headers: { 'event-id': m.event.eventId, 'event-type': m.event.eventType, 'correlation-id': m.event.correlationId },
        })),
      })),
    });
  }

  isReady(): boolean {
    return this.producerReady && !this.stopped;
  }

  async consumerLag(): Promise<Record<string, Record<string, number>>> {
    if (!this.adminReady) return {};
    const result: Record<string, Record<string, number>> = {};
    for (const def of this.defs) {
      const groupId = this.groupId(def);
      result[def.group] = {};
      for (const type of def.eventTypes) {
        const topic = topicFor(type);
        const [high, committed] = await Promise.all([this.admin.fetchTopicOffsets(topic), this.admin.fetchOffsets({ groupId, topics: [topic] })]);
        const committedByPartition = new Map(committed[0]?.partitions.map((p) => [p.partition, Number(p.offset)]) ?? []);
        const lag = high.reduce((sum, p) => {
          const c = committedByPartition.get(p.partition) ?? -1;
          return sum + Math.max(0, Number(p.high) - (c >= 0 ? c : Number(p.low)));
        }, 0);
        result[def.group][topic] = lag;
        metrics.kafkaConsumerLag.set({ group: def.group, topic }, lag);
      }
    }
    return result;
  }

  async health(): Promise<CheckResult> {
    return {
      status: this.producerReady && this.adminReady ? 'up' : 'down',
      details: { brokers: env.KAFKA_BROKERS, producerReady: this.producerReady, consumers: [...this.consumers.keys()] },
    };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.consumers.values()].map((c) => c.disconnect()));
    await Promise.allSettled([this.producer.disconnect(), this.admin.disconnect()]);
    this.producerReady = false;
    this.adminReady = false;
  }
}
