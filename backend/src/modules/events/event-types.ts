import { env } from '../../config/env';
import { getContext } from '../../shared/context/request-context';
import { uuid } from '../../shared/utils/crypto';

/**
 * Domain event catalogue. Every event is published to its own Kafka topic (prefix
 * `finflow.`). Payloads carry IDs and amounts in integer minor units — never PII beyond
 * what a consumer strictly needs.
 */
export const EVENT_TOPICS = {
  USER_REGISTERED: 'user.registered',
  WALLET_CREATED: 'wallet.created',
  TRANSFER_COMPLETED: 'transfer.completed',
  TRANSFER_FAILED: 'transfer.failed',
  REFUND_COMPLETED: 'refund.completed',
  DEPOSIT_COMPLETED: 'deposit.completed',
  WITHDRAWAL_COMPLETED: 'withdrawal.completed',
  WALLET_FROZEN: 'wallet.frozen',
  WALLET_UNFROZEN: 'wallet.unfrozen',
  USER_STATUS_CHANGED: 'user.status-changed',
  SECURITY_ALERT: 'security.alert',
  SUSPICIOUS_ACTIVITY_DETECTED: 'risk.suspicious-activity',
} as const;

export type EventType = keyof typeof EVENT_TOPICS;
export const ALL_EVENT_TYPES = Object.keys(EVENT_TOPICS) as EventType[];

export const topicFor = (type: EventType) => `${env.KAFKA_TOPIC_PREFIX}${EVENT_TOPICS[type]}`;
export const dlqTopicFor = (group: string) => `${env.KAFKA_TOPIC_PREFIX}dlq.${group}`;

interface MoneyMovementPayload {
  transactionId: string;
  reference: string;
  amount: number;
  currency: string;
  description?: string;
}

export interface EventPayloads {
  USER_REGISTERED: { userId: string; fullName: string; email: string };
  WALLET_CREATED: { walletId: string; userId: string; currency: string };
  TRANSFER_COMPLETED: MoneyMovementPayload & {
    fromWalletId: string;
    toWalletId: string;
    fromUserId: string;
    toUserId: string;
    senderName: string;
    recipientName: string;
    completedAt: string;
  };
  TRANSFER_FAILED: MoneyMovementPayload & {
    fromWalletId: string;
    toWalletId?: string;
    fromUserId: string;
    toUserId?: string;
    failureCode: string;
    failureReason: string;
  };
  REFUND_COMPLETED: MoneyMovementPayload & {
    originalTransactionId: string;
    originalReference: string;
    refundedToUserId: string;
    refundedByUserId: string;
    refundedFromWalletId: string;
    refundedToWalletId: string;
    initiatedByRole: string;
  };
  DEPOSIT_COMPLETED: MoneyMovementPayload & { walletId: string; userId: string; initiatedByRole: string };
  WITHDRAWAL_COMPLETED: MoneyMovementPayload & { walletId: string; userId: string };
  WALLET_FROZEN: { walletId: string; userId: string; reason: string; actorId: string };
  WALLET_UNFROZEN: { walletId: string; userId: string; reason: string; actorId: string };
  USER_STATUS_CHANGED: { userId: string; previousStatus: string; status: string; reason: string; actorId: string };
  SECURITY_ALERT: {
    userId: string;
    alert: 'PASSWORD_CHANGED' | 'REFRESH_TOKEN_REUSE' | 'ACCOUNT_LOCKED' | 'LOGOUT_ALL' | 'SESSION_REVOKED' | 'ROLE_CHANGED';
    ip?: string;
    userAgent?: string;
  };
  SUSPICIOUS_ACTIVITY_DETECTED: {
    flagId: string;
    userId: string;
    walletId?: string;
    transactionId?: string;
    rule: string;
    severity: string;
    description: string;
  };
}

export interface EventEnvelope<T extends EventType = EventType> {
  eventId: string;
  eventType: T;
  eventVersion: number;
  occurredAt: string;
  aggregateType: 'user' | 'wallet' | 'transaction' | 'risk_flag';
  aggregateId: string;
  correlationId: string;
  causationId?: string;
  producer: string;
  payload: EventPayloads[T];
}

export const buildEvent = <T extends EventType>(
  eventType: T,
  aggregate: { type: EventEnvelope['aggregateType']; id: string },
  payload: EventPayloads[T],
  opts: { causationId?: string; correlationId?: string } = {},
): EventEnvelope<T> => ({
  eventId: uuid(),
  eventType,
  eventVersion: 1,
  occurredAt: new Date().toISOString(),
  aggregateType: aggregate.type,
  aggregateId: aggregate.id,
  correlationId: opts.correlationId ?? getContext()?.correlationId ?? uuid(),
  causationId: opts.causationId,
  producer: env.APP_NAME,
  payload,
});

/** Partition key: keeps all events of one wallet/user ordered within a partition. */
export const partitionKeyFor = (event: EventEnvelope): string => {
  const p = event.payload as unknown as Record<string, unknown>;
  return String(p.fromWalletId ?? p.walletId ?? p.userId ?? event.aggregateId);
};
