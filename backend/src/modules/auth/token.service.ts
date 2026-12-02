import jwt, { type JwtPayload } from 'jsonwebtoken';
import { env } from '../../config/env';
import { AppError } from '../../shared/errors/app-error';
import { randomToken, sha256Hex } from '../../shared/utils/crypto';
import type { Role } from './auth.types';

export interface AccessTokenClaims {
  sub: string;
  role: Role;
  /** Session ID — lets the server revoke this token's session immediately. */
  sid: string;
  /** User tokenVersion at issue time — bumping it invalidates all outstanding tokens. */
  tv: number;
}

const ALGORITHM = 'HS256' as const;

export const tokenService = {
  signAccessToken(claims: AccessTokenClaims): string {
    return jwt.sign({ role: claims.role, sid: claims.sid, tv: claims.tv }, env.JWT_ACCESS_SECRET, {
      algorithm: ALGORITHM,
      subject: claims.sub,
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  },

  /** Verifies signature, algorithm (no "none"/alg confusion), expiry, issuer and audience. */
  verifyAccessToken(token: string): AccessTokenClaims {
    let decoded: JwtPayload;
    try {
      decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
        algorithms: [ALGORITHM],
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      }) as JwtPayload;
    } catch (err) {
      if (err instanceof jwt.TokenExpiredError) throw new AppError('TOKEN_EXPIRED', 'Access token has expired');
      throw new AppError('TOKEN_INVALID', 'Access token is invalid');
    }
    const { sub, role, sid, tv } = decoded as Partial<AccessTokenClaims>;
    if (!sub || !sid || typeof tv !== 'number' || !['USER', 'ADMIN', 'SUPER_ADMIN'].includes(role as string)) {
      throw new AppError('TOKEN_INVALID', 'Access token is malformed');
    }
    return { sub, role: role as Role, sid, tv };
  },

  /** Opaque refresh token "<sessionId>.<secret>". Only sha256(secret) is stored server-side. */
  createRefreshSecret(): { secret: string; hash: string } {
    const secret = randomToken(32);
    return { secret, hash: sha256Hex(secret) };
  },

  composeRefreshToken: (sessionId: string, secret: string) => `${sessionId}.${secret}`,

  parseRefreshToken(token: string | undefined): { sessionId: string; secret: string; hash: string } {
    const match = token ? /^([a-f0-9]{24})\.([A-Za-z0-9_-]{20,128})$/.exec(token) : null;
    if (!match) throw new AppError('REFRESH_TOKEN_INVALID', 'Refresh token is missing or malformed');
    return { sessionId: match[1]!, secret: match[2]!, hash: sha256Hex(match[2]!) };
  },
};
