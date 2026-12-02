import { emitToUser } from '../../infrastructure/socket/socket-server';
import type { ConsumerDefinition } from '../events/event-bus';
import { balanceChangingUsers, buildNotifications } from './notification.builder';
import { toNotificationDto } from './notification.dto';
import { notificationService } from './notification.service';

/**
 * Kafka consumer group "notifications": persists notifications (idempotently, in the same
 * transaction as the processed-event marker) and pushes them over Socket.IO after commit.
 * Offline users simply find them in their history when they return.
 */
export const notificationConsumer: ConsumerDefinition = {
  group: 'notifications',
  eventTypes: [
    'USER_REGISTERED',
    'TRANSFER_COMPLETED',
    'TRANSFER_FAILED',
    'REFUND_COMPLETED',
    'DEPOSIT_COMPLETED',
    'WITHDRAWAL_COMPLETED',
    'WALLET_FROZEN',
    'WALLET_UNFROZEN',
    'USER_STATUS_CHANGED',
    'SECURITY_ALERT',
  ],
  async handle(event, session) {
    const created = await notificationService.createMany(buildNotifications(event), event.eventId, session);
    const walletUsers = balanceChangingUsers(event);
    return () => {
      for (const n of created) emitToUser(n.userId.toString(), 'notification:new', toNotificationDto(n));
      const txId = (event.payload as unknown as { transactionId?: string }).transactionId;
      for (const userId of walletUsers) emitToUser(userId, 'wallet:updated', { transactionId: txId, eventType: event.eventType });
    };
  },
};
