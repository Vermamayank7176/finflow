import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import type { ConsumerDefinition } from '../events/event-bus';

const USER_FIELDS = ['fromUserId', 'toUserId', 'userId', 'refundedToUserId', 'refundedByUserId'] as const;

/**
 * Kafka consumer group "analytics": keeps cached, non-authoritative aggregates fresh by
 * invalidating the dashboards of everyone an event touches (event-driven cache invalidation).
 */
export const analyticsConsumer: ConsumerDefinition = {
  group: 'analytics',
  eventTypes: [
    'USER_REGISTERED',
    'TRANSFER_COMPLETED',
    'TRANSFER_FAILED',
    'REFUND_COMPLETED',
    'DEPOSIT_COMPLETED',
    'WITHDRAWAL_COMPLETED',
    'WALLET_FROZEN',
    'WALLET_UNFROZEN',
    'SUSPICIOUS_ACTIVITY_DETECTED',
  ],
  async handle(event) {
    const payload = event.payload as unknown as Record<string, unknown>;
    const users = new Set(USER_FIELDS.map((f) => payload[f]).filter((v): v is string => typeof v === 'string'));
    return () => cache.del(CacheKeys.adminDashboard(), ...[...users].map(CacheKeys.userDashboard));
  },
};
