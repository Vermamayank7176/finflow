import { Types, type ClientSession } from 'mongoose';
import { SessionModel, type SessionDoc, type SessionRevokeReason } from './session.model';

type Id = string | Types.ObjectId;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

export const sessionRepository = {
  async create(data: {
    _id: Types.ObjectId;
    userId: Id;
    refreshTokenHash: string;
    expiresAt: Date;
    ip?: string;
    userAgent?: string;
  }): Promise<SessionDoc> {
    const doc = await SessionModel.create({ ...data, userId: oid(data.userId), lastUsedAt: new Date() });
    return doc.toObject();
  },

  findById: (id: Id) => SessionModel.findById(oid(id)).lean<SessionDoc>().exec(),

  findActive: (id: Id, userId: Id) =>
    SessionModel.findOne({ _id: oid(id), userId: oid(userId), revokedAt: null, expiresAt: { $gt: new Date() } })
      .lean<SessionDoc>()
      .exec(),

  /**
   * Atomic rotation: succeeds only if the presented hash is the CURRENT one. Two concurrent
   * refreshes with the same token → exactly one wins; the other is detected as a race/reuse.
   */
  rotate: (id: Id, presentedHash: string, newHash: string, meta: { ip?: string; userAgent?: string }) =>
    SessionModel.findOneAndUpdate(
      { _id: oid(id), refreshTokenHash: presentedHash, revokedAt: null, expiresAt: { $gt: new Date() } },
      {
        $set: {
          refreshTokenHash: newHash,
          previousRefreshTokenHash: presentedHash,
          rotatedAt: new Date(),
          lastUsedAt: new Date(),
          ...(meta.ip ? { ip: meta.ip } : {}),
          ...(meta.userAgent ? { userAgent: meta.userAgent } : {}),
        },
        $inc: { rotationCount: 1 },
      },
      { returnDocument: 'after', lean: true },
    ).exec() as Promise<SessionDoc | null>,

  revoke: (id: Id, reason: SessionRevokeReason, filter: { userId?: Id } = {}) =>
    SessionModel.findOneAndUpdate(
      { _id: oid(id), revokedAt: null, ...(filter.userId ? { userId: oid(filter.userId) } : {}) },
      { $set: { revokedAt: new Date(), revokedReason: reason } },
      { returnDocument: 'after', lean: true },
    ).exec() as Promise<SessionDoc | null>,

  /** Revoke every active session of a user, optionally keeping one (e.g. the current device). */
  async revokeAllForUser(userId: Id, reason: SessionRevokeReason, opts: { exceptSessionId?: Id; session?: ClientSession } = {}) {
    const res = await SessionModel.updateMany(
      { userId: oid(userId), revokedAt: null, ...(opts.exceptSessionId ? { _id: { $ne: oid(opts.exceptSessionId) } } : {}) },
      { $set: { revokedAt: new Date(), revokedReason: reason } },
      { session: opts.session },
    );
    return res.modifiedCount;
  },

  listActiveForUser: (userId: Id) =>
    SessionModel.find({ userId: oid(userId), revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ lastUsedAt: -1 })
      .limit(50)
      .lean<SessionDoc[]>()
      .exec(),

  /** Housekeeping: drop sessions revoked long ago (expired ones go via TTL). */
  async purgeRevokedBefore(before: Date): Promise<number> {
    const res = await SessionModel.deleteMany({ revokedAt: { $ne: null, $lt: before } });
    return res.deletedCount;
  },
};
