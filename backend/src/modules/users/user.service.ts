import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { AppError, NotFoundError } from '../../shared/errors/app-error';
import { sha256Hex } from '../../shared/utils/crypto';
import { auditService } from '../audit';
import { walletRepository } from '../wallets/wallet.repository';
import { maskEmail, toUserDto, type UserDto } from './user.dto';
import { userRepository } from './user.repository';

const PROFILE_TTL = 300;
const RECIPIENT_TTL = 300;

export interface RecipientDto {
  walletId: string;
  fullName: string;
  emailMasked: string;
  currency: string;
}

export const recipientCacheKey = (email: string) => CacheKeys.recipient(sha256Hex(email.trim().toLowerCase()));

export const userService = {
  getProfile: (userId: string): Promise<UserDto> =>
    cache.getOrSet(CacheKeys.userProfile(userId), PROFILE_TTL, async () => {
      const user = await userRepository.findById(userId);
      if (!user) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
      return toUserDto(user);
    }),

  async updateProfile(userId: string, patch: { fullName?: string }): Promise<UserDto> {
    const before = await userRepository.findById(userId);
    if (!before) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
    const updated = await userRepository.updateProfile(userId, patch);
    await cache.del(CacheKeys.userProfile(userId), recipientCacheKey(before.email));
    await auditService.recordSafe({
      action: 'PROFILE_UPDATED',
      targetType: 'user',
      targetId: userId,
      metadata: { fields: Object.keys(patch), previousFullName: before.fullName },
    });
    return toUserDto(updated!);
  },

  /**
   * Resolves a recipient by email for the transfer screen. Only ACTIVE users are returned;
   * non-active accounts look exactly like unknown ones (no status enumeration). The email is
   * masked in the response. Cached (non-authoritative; the transfer re-validates everything).
   */
  async lookupRecipient(requesterId: string, email: string): Promise<RecipientDto> {
    const recipient = await cache.getOrSet<RecipientDto & { userId: string } | null>(recipientCacheKey(email), RECIPIENT_TTL, async () => {
      const user = await userRepository.findByEmail(email);
      if (!user || user.status !== 'ACTIVE') return null;
      const wallet = await walletRepository.findByUserId(user._id);
      if (!wallet) return null;
      return {
        userId: user._id.toString(),
        walletId: wallet._id.toString(),
        fullName: user.fullName,
        emailMasked: maskEmail(user.email),
        currency: wallet.currency,
      };
    });
    if (!recipient) throw new NotFoundError('RECIPIENT_NOT_FOUND', 'No active FinFlow user with that email');
    if (recipient.userId === requesterId) throw new AppError('SELF_TRANSFER_NOT_ALLOWED', 'You cannot send money to yourself');
    const { userId: _omit, ...dto } = recipient;
    return dto;
  },
};
