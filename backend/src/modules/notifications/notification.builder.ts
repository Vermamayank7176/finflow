import { formatMinor } from '../../shared/utils/money';
import type { EventEnvelope, EventPayloads } from '../events/event-types';
import type { NotificationType } from './notification.model';

export interface NotificationDraft {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  data: Record<string, unknown>;
}

const money = (p: { amount: number; currency: string }) => formatMinor(p.amount, p.currency);
const txData = (p: { transactionId: string; reference: string; amount: number; currency: string }) => ({
  transactionId: p.transactionId,
  reference: p.reference,
  amount: p.amount,
  currency: p.currency,
});

const SECURITY_MESSAGES: Record<EventPayloads['SECURITY_ALERT']['alert'], [string, string]> = {
  PASSWORD_CHANGED: ['Password changed', 'Your password was changed and your other devices were signed out. If this was not you, contact support immediately.'],
  REFRESH_TOKEN_REUSE: ['Suspicious session activity', 'A signed-in session showed signs of token theft and was revoked. Please sign in again and change your password.'],
  ACCOUNT_LOCKED: ['Account temporarily locked', 'Your account was locked after several failed sign-in attempts. It will unlock automatically.'],
  LOGOUT_ALL: ['Signed out everywhere', 'You were signed out from all devices.'],
  SESSION_REVOKED: ['Session revoked', 'One of your sessions was revoked.'],
  ROLE_CHANGED: ['Your access level changed', 'An administrator changed your role. Sign in again if pages look out of date.'],
};

/** Pure mapping from domain events to the notifications they produce (unit-testable). */
export function buildNotifications(event: EventEnvelope): NotificationDraft[] {
  switch (event.eventType) {
    case 'TRANSFER_COMPLETED': {
      const p = event.payload as EventPayloads['TRANSFER_COMPLETED'];
      return [
        { userId: p.fromUserId, type: 'MONEY_SENT', title: 'Money sent', message: `You sent ${money(p)} to ${p.recipientName}.`, data: txData(p) },
        { userId: p.toUserId, type: 'MONEY_RECEIVED', title: 'Money received', message: `You received ${money(p)} from ${p.senderName}.`, data: txData(p) },
      ];
    }
    case 'TRANSFER_FAILED': {
      const p = event.payload as EventPayloads['TRANSFER_FAILED'];
      return [
        {
          userId: p.fromUserId,
          type: 'TRANSFER_FAILED',
          title: 'Transfer failed',
          message: `Your transfer of ${money(p)} (${p.reference}) failed: ${p.failureReason}`,
          data: { ...txData(p), failureCode: p.failureCode },
        },
      ];
    }
    case 'REFUND_COMPLETED': {
      const p = event.payload as EventPayloads['REFUND_COMPLETED'];
      const data = { ...txData(p), originalTransactionId: p.originalTransactionId, originalReference: p.originalReference };
      return [
        { userId: p.refundedToUserId, type: 'REFUND_RECEIVED', title: 'Refund received', message: `You received a simulated refund of ${money(p)} for ${p.originalReference}.`, data },
        { userId: p.refundedByUserId, type: 'REFUND_ISSUED', title: 'Refund issued', message: `A simulated refund of ${money(p)} for ${p.originalReference} was issued from your wallet.`, data },
      ];
    }
    case 'DEPOSIT_COMPLETED': {
      const p = event.payload as EventPayloads['DEPOSIT_COMPLETED'];
      return [{ userId: p.userId, type: 'DEPOSIT_RECEIVED', title: 'Simulated deposit received', message: `${money(p)} (simulated) was added to your wallet.`, data: txData(p) }];
    }
    case 'WITHDRAWAL_COMPLETED': {
      const p = event.payload as EventPayloads['WITHDRAWAL_COMPLETED'];
      return [{ userId: p.userId, type: 'WITHDRAWAL_COMPLETED', title: 'Simulated withdrawal completed', message: `${money(p)} (simulated) was withdrawn from your wallet.`, data: txData(p) }];
    }
    case 'WALLET_FROZEN': {
      const p = event.payload as EventPayloads['WALLET_FROZEN'];
      return [{ userId: p.userId, type: 'ACCOUNT_ALERT', title: 'Wallet frozen', message: `Your wallet has been frozen. Reason: ${p.reason}. Contact support for help.`, data: { walletId: p.walletId } }];
    }
    case 'WALLET_UNFROZEN': {
      const p = event.payload as EventPayloads['WALLET_UNFROZEN'];
      return [{ userId: p.userId, type: 'ACCOUNT_ALERT', title: 'Wallet reactivated', message: 'Your wallet is active again.', data: { walletId: p.walletId } }];
    }
    case 'USER_STATUS_CHANGED': {
      const p = event.payload as EventPayloads['USER_STATUS_CHANGED'];
      return [{ userId: p.userId, type: 'ACCOUNT_ALERT', title: 'Account status changed', message: `Your account status is now ${p.status}.`, data: { status: p.status } }];
    }
    case 'SECURITY_ALERT': {
      const p = event.payload as EventPayloads['SECURITY_ALERT'];
      const [title, message] = SECURITY_MESSAGES[p.alert];
      return [{ userId: p.userId, type: 'SECURITY_ALERT', title, message, data: { alert: p.alert, ip: p.ip ?? null } }];
    }
    case 'USER_REGISTERED': {
      const p = event.payload as EventPayloads['USER_REGISTERED'];
      return [{ userId: p.userId, type: 'ACCOUNT_ALERT', title: 'Welcome to FinFlow', message: 'Your wallet is ready. Remember: all money in FinFlow is simulated.', data: {} }];
    }
    default:
      return [];
  }
}

/** Events that change a balance → push a `wallet:updated` hint so clients refetch. */
export const balanceChangingUsers = (event: EventEnvelope): string[] => {
  const p = event.payload as unknown as Record<string, string>;
  switch (event.eventType) {
    case 'TRANSFER_COMPLETED':
      return [p.fromUserId!, p.toUserId!];
    case 'REFUND_COMPLETED':
      return [p.refundedToUserId!, p.refundedByUserId!];
    case 'DEPOSIT_COMPLETED':
    case 'WITHDRAWAL_COMPLETED':
      return [p.userId!];
    default:
      return [];
  }
};
