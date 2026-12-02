import jwt from 'jsonwebtoken';
import { tokenService } from '../../src/modules/auth/token.service';
import { env } from '../../src/config/env';

const claims = { sub: '64b7f0c2a1b2c3d4e5f60718', role: 'USER' as const, sid: '64b7f0c2a1b2c3d4e5f60719', tv: 0 };

describe('tokenService', () => {
  it('round-trips a valid access token', () => {
    expect(tokenService.verifyAccessToken(tokenService.signAccessToken(claims))).toEqual(claims);
  });

  it('rejects tokens signed with another secret', () => {
    const forged = jwt.sign({ role: 'ADMIN', sid: claims.sid, tv: 0 }, 'attacker-secret-attacker-secret-1234', {
      subject: claims.sub, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
    });
    expect(() => tokenService.verifyAccessToken(forged)).toThrow(expect.objectContaining({ code: 'TOKEN_INVALID' }));
  });

  it('rejects alg=none tokens', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: claims.sub, role: 'ADMIN', sid: claims.sid, tv: 0, iss: env.JWT_ISSUER, aud: env.JWT_AUDIENCE })).toString('base64url');
    expect(() => tokenService.verifyAccessToken(`${header}.${payload}.`)).toThrow(expect.objectContaining({ code: 'TOKEN_INVALID' }));
  });

  it('distinguishes expired tokens', () => {
    const expired = jwt.sign({ role: 'USER', sid: claims.sid, tv: 0 }, env.JWT_ACCESS_SECRET, {
      subject: claims.sub, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: -10,
    });
    expect(() => tokenService.verifyAccessToken(expired)).toThrow(expect.objectContaining({ code: 'TOKEN_EXPIRED' }));
  });

  it('rejects a wrong audience or missing claims', () => {
    const wrongAud = jwt.sign({ role: 'USER', sid: claims.sid, tv: 0 }, env.JWT_ACCESS_SECRET, { subject: claims.sub, issuer: env.JWT_ISSUER, audience: 'other' });
    expect(() => tokenService.verifyAccessToken(wrongAud)).toThrow(expect.objectContaining({ code: 'TOKEN_INVALID' }));
    const noSid = jwt.sign({ role: 'USER', tv: 0 }, env.JWT_ACCESS_SECRET, { subject: claims.sub, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    expect(() => tokenService.verifyAccessToken(noSid)).toThrow(expect.objectContaining({ code: 'TOKEN_INVALID' }));
  });

  it('parses refresh tokens strictly and hashes the secret', () => {
    const { secret, hash } = tokenService.createRefreshSecret();
    const parsed = tokenService.parseRefreshToken(tokenService.composeRefreshToken(claims.sid, secret));
    expect(parsed).toEqual({ sessionId: claims.sid, secret, hash });
    expect(hash).not.toContain(secret);
    for (const bad of [undefined, '', 'abc', `${claims.sid}`, `nothex.${secret}`, `${claims.sid}.short`]) {
      expect(() => tokenService.parseRefreshToken(bad)).toThrow(expect.objectContaining({ code: 'REFRESH_TOKEN_INVALID' }));
    }
  });
});
