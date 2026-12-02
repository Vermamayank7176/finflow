import { Schema, model, type Types } from 'mongoose';

export const NOTIFICATION_TYPES = [
  'MONEY_SENT',
  'MONEY_RECEIVED',
  'TRANSFER_FAILED',
  'REFUND_RECEIVED',
  'REFUND_ISSUED',
  'DEPOSIT_RECEIVED',
  'WITHDRAWAL_COMPLETED',
  'ACCOUNT_ALERT',
  'SECURITY_ALERT',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotificationDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  data: { transactionId?: string; reference?: string; amount?: number; currency?: string; [k: string]: unknown };
  isRead: boolean;
  readAt?: Date | null;
  sourceEventId: string;
  createdAt: Date;
}

const schema = new Schema<NotificationDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, maxlength: 120 },
    message: { type: String, required: true, maxlength: 500 },
    data: { type: Schema.Types.Mixed, default: {} },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    sourceEventId: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'notifications', versionKey: false, minimize: false },
);

schema.index({ userId: 1, createdAt: -1 });
schema.index({ userId: 1, isRead: 1 });
// Idempotency backstop: one notification of a given type per user per source event.
schema.index({ userId: 1, sourceEventId: 1, type: 1 }, { unique: true });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });

export const NotificationModel = model<NotificationDoc>('Notification', schema);
