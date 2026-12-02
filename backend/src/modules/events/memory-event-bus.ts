import type { CheckResult } from '../health/health.service';
import type { ConsumerDefinition, DeadLetter, EventBus, OutboundMessage } from './event-bus';
import { consumeWithRetry } from './consumer-runner';

/**
 * In-process transport used by tests and Kafka-less local runs. Delivery runs the SAME
 * consumer runner as Kafka (idempotency, retries, dead-lettering). publish() resolves after
 * consumers finish, which makes tests deterministic.
 */
export class MemoryEventBus implements EventBus {
  readonly name = 'memory' as const;
  private consumers: ConsumerDefinition[] = [];
  private consuming = false;
  readonly published: OutboundMessage[] = [];
  readonly deadLetters: DeadLetter[] = [];

  async start(consumers: ConsumerDefinition[], opts: { consume: boolean }): Promise<void> {
    this.consumers = consumers;
    this.consuming = opts.consume;
  }

  async publish(messages: OutboundMessage[]): Promise<void> {
    this.published.push(...messages);
    if (!this.consuming) return;
    for (const m of messages) {
      for (const def of this.consumers.filter((c) => c.eventTypes.includes(m.event.eventType))) {
        await consumeWithRetry(def, m.event, async (dl) => {
          this.deadLetters.push(dl);
        });
      }
    }
  }

  isReady(): boolean {
    return true;
  }

  async stop(): Promise<void> {
    this.consuming = false;
  }

  async health(): Promise<CheckResult> {
    return { status: 'up', details: { transport: 'memory' } };
  }

  async consumerLag() {
    return {};
  }
}
