import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { escapeRegex, toSkip } from '../../shared/http/pagination';
import { UserModel, type UserDoc, type UserLimitsOverride, type UserRole, type UserStatus } from './user.model';

type Id = string | Types.ObjectId;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

export const userRepository = {
  findById: (id: Id, opts: { withPassword?: boolean; session?: ClientSession } = {}) =>
    UserModel.findById(oid(id))
      .select(opts.withPassword ? '+passwordHash' : '')
      .session(opts.session ?? null)
      .lean<UserDoc>()
      .exec(),

  findByEmail: (email: string, opts: { withPassword?: boolean } = {}) =>
    UserModel.findOne({ email: email.trim().toLowerCase() })
      .select(opts.withPassword ? '+passwordHash' : '')
      .lean<UserDoc>()
      .exec(),

  existsByEmail: async (email: string) => (await UserModel.exists({ email: email.trim().toLowerCase() })) !== null,

  async create(data: { fullName: string; email: string; passwordHash: string; role?: UserRole }, session: ClientSession) {
    const [doc] = await UserModel.create([{ ...data, email: data.email.trim().toLowerCase() }], { session });
    return doc!.toObject() as UserDoc;
  },

  /** Atomic increment so concurrent failed logins are all counted. */
  incrementFailedLogins: (id: Id) =>
    UserModel.findByIdAndUpdate(oid(id), { $inc: { failedLoginAttempts: 1 } }, { returnDocument: 'after', lean: true }).exec() as Promise<UserDoc | null>,

  lockAccount: (id: Id, until: Date) =>
    UserModel.updateOne({ _id: oid(id) }, { $set: { lockUntil: until, failedLoginAttempts: 0 } }).exec(),

  recordSuccessfulLogin: (id: Id) =>
    UserModel.updateOne({ _id: oid(id) }, { $set: { failedLoginAttempts: 0, lockUntil: null, lastLoginAt: new Date() } }).exec(),

  updateProfile: (id: Id, patch: { fullName?: string }) =>
    UserModel.findByIdAndUpdate(oid(id), { $set: patch }, { returnDocument: 'after', runValidators: true, lean: true }).exec() as Promise<UserDoc | null>,

  /** Password change also bumps tokenVersion → every outstanding access token dies. */
  updatePassword: (id: Id, passwordHash: string, session: ClientSession) =>
    UserModel.findByIdAndUpdate(
      oid(id),
      { $set: { passwordHash, passwordChangedAt: new Date() }, $inc: { tokenVersion: 1 } },
      { returnDocument: 'after', lean: true, session },
    ).exec() as Promise<UserDoc | null>,

  bumpTokenVersion: (id: Id, session?: ClientSession) =>
    UserModel.findByIdAndUpdate(oid(id), { $inc: { tokenVersion: 1 } }, { returnDocument: 'after', lean: true, session }).exec() as Promise<UserDoc | null>,

  /** Compare-and-set on the current status, so two admins cannot race conflicting changes. */
  setStatus: (id: Id, from: UserStatus, to: UserStatus, reason: string | null, session: ClientSession) =>
    UserModel.findOneAndUpdate(
      { _id: oid(id), status: from },
      { $set: { status: to, statusReason: reason }, $inc: { tokenVersion: to === 'ACTIVE' ? 0 : 1 } },
      { returnDocument: 'after', lean: true, session },
    ).exec() as Promise<UserDoc | null>,

  /** Compare-and-set on the current role (two super admins cannot race conflicting changes). */
  setRole: (id: Id, from: UserRole, to: UserRole, session: ClientSession) =>
    UserModel.findOneAndUpdate({ _id: oid(id), role: from }, { $set: { role: to } }, { returnDocument: 'after', lean: true, session }).exec() as Promise<UserDoc | null>,

  setLimitsOverride: (id: Id, limits: UserLimitsOverride | null, session?: ClientSession) =>
    UserModel.findByIdAndUpdate(oid(id), { $set: { limitsOverride: limits } }, { returnDocument: 'after', lean: true, session }).exec() as Promise<UserDoc | null>,

  async list(
    filters: { search?: string; status?: UserStatus; role?: UserRole },
    page: { page: number; limit: number },
    sort: { sortBy: 'createdAt' | 'fullName' | 'email' | 'lastLoginAt'; sortOrder: 'asc' | 'desc' },
  ) {
    const q: QueryFilter<UserDoc> = {};
    if (filters.status) q.status = filters.status;
    if (filters.role) q.role = filters.role;
    if (filters.search) {
      const rx = new RegExp(escapeRegex(filters.search.trim()), 'i');
      q.$or = [{ email: rx }, { fullName: rx }];
    }
    const [items, total] = await Promise.all([
      UserModel.find(q)
        .sort({ [sort.sortBy]: sort.sortOrder === 'asc' ? 1 : -1, _id: -1 })
        .skip(toSkip(page))
        .limit(page.limit)
        .lean<UserDoc[]>(),
      UserModel.countDocuments(q),
    ]);
    return { items, total };
  },

  countByStatus: () =>
    UserModel.aggregate<{ _id: UserStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
};
