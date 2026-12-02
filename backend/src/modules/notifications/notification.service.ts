import { Types, type ClientSession } from 'mongoose';
import { NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, toSkip, type Paginated } from '../../shared/http/pagination';
import type { NotificationDraft } from './notification.builder';
import { NotificationModel, type NotificationDoc } from './notification.model';
import { toNotificationDto, type NotificationDto } from './notification.dto';

const oid = (id: string) => new Types.ObjectId(id);

export const notificationService = {
  /** Persists notifications inside the consumer's transaction (offline users see them later). */
  async createMany(drafts: NotificationDraft[], sourceEventId: string, session: ClientSession): Promise<NotificationDoc[]> {
    if (drafts.length === 0) return [];
    const docs = await NotificationModel.insertMany(
      drafts.map((d) => ({ ...d, userId: oid(d.userId), sourceEventId, isRead: false })),
      { session },
    );
    return docs.map((d) => d.toObject() as NotificationDoc);
  },

  /** Ownership is part of every query: users only ever see their own notifications. */
  async list(userId: string, q: { page: number; limit: number; status: 'all' | 'unread' | 'read' }): Promise<Paginated<NotificationDto>> {
    const filter = { userId: oid(userId), ...(q.status === 'unread' ? { isRead: false } : q.status === 'read' ? { isRead: true } : {}) };
    const [items, total] = await Promise.all([
      NotificationModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(toSkip(q)).limit(q.limit).lean<NotificationDoc[]>(),
      NotificationModel.countDocuments(filter),
    ]);
    return { items: items.map(toNotificationDto), pagination: buildPagination(q, total) };
  },

  unreadCount: async (userId: string) => ({ unread: await NotificationModel.countDocuments({ userId: oid(userId), isRead: false }) }),

  async markRead(userId: string, notificationId: string): Promise<NotificationDto> {
    const doc = await NotificationModel.findOneAndUpdate(
      { _id: oid(notificationId), userId: oid(userId) },
      [{ $set: { isRead: true, readAt: { $ifNull: ['$readAt', '$$NOW'] } } }],
      { returnDocument: 'after', lean: true, updatePipeline: true },
    );
    if (!doc) throw new NotFoundError('NOTIFICATION_NOT_FOUND', 'Notification not found');
    return toNotificationDto(doc as NotificationDoc);
  },

  async markAllRead(userId: string) {
    const res = await NotificationModel.updateMany({ userId: oid(userId), isRead: false }, { $set: { isRead: true, readAt: new Date() } });
    return { updated: res.modifiedCount };
  },
};
