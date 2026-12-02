import { analyticsConsumer } from '../modules/analytics';
import type { ConsumerDefinition, EventBus } from '../modules/events';
import { registerHealthCheck } from '../modules/health';
import { notificationConsumer } from '../modules/notifications';
import { outboxService } from '../modules/outbox';
import { riskConsumer } from '../modules/risk';

/** Every Kafka consumer group in the system. */
export const CONSUMERS: ConsumerDefinition[] = [notificationConsumer, riskConsumer, analyticsConsumer];

/** Health checks for the asynchronous pipeline (non-critical: reported as degraded, not down). */
export function registerPipelineHealthChecks(bus: EventBus): void {
  registerHealthCheck('eventBus', () => bus.health());
  registerHealthCheck('outbox', async () => {
    const stats = await outboxService.stats();
    const unhealthy = stats.counts.FAILED > 0 || stats.oldestPendingSeconds > 300;
    return { status: unhealthy ? 'degraded' : 'up', details: stats };
  });
}
