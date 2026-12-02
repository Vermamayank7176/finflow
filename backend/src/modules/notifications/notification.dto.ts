import type { NotificationDoc } from './notification.model';

export const toNotificationDto = (n: NotificationDoc) => ({
  id: n._id.toString(),
  type: n.type,
  title: n.title,
  message: n.message,
  data: n.data,
  isRead: n.isRead,
  readAt: n.readAt ? new Date(n.readAt).toISOString() : null,
  createdAt: new Date(n.createdAt).toISOString(),
});
export type NotificationDto = ReturnType<typeof toNotificationDto>;
