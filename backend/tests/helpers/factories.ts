import type { Response } from 'supertest';
import type { TestContext } from './test-app';
import { UserModel } from '../../src/modules/users/user.model';
import { cache, CacheKeys } from '../../src/infrastructure/redis/cache.service';

export const DEFAULT_PASSWORD = 'Str0ng#Passw0rd';
let counter = 0;
export const uniqueEmail = (prefix = 'user') => `${prefix}.${Date.now()}.${++counter}.${Math.random().toString(36).slice(2, 6)}@example.com`;

export type CookieJar = Record<string, string>;

/** Parses Set-Cookie headers like a browser would (cleared cookies are removed). */
export const cookiesFrom = (res: Response, jar: CookieJar = {}): CookieJar => {
  const raw = res.headers['set-cookie'] as unknown as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of list) {
    const [pair] = c.split(';');
    const idx = pair!.indexOf('=');
    const name = pair!.slice(0, idx);
    const value = decodeURIComponent(pair!.slice(idx + 1));
    if (!value || /Expires=Thu, 01 Jan 1970/i.test(c)) delete jar[name];
    else jar[name] = value;
  }
  return jar;
};

export const cookieHeader = (jar: CookieJar) => Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');

export interface TestUser {
  id: string;
  email: string;
  password: string;
  fullName: string;
  walletId: string;
  accessToken: string;
  jar: CookieJar;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function registerUser(
  ctx: TestContext,
  overrides: Partial<{ fullName: string; email: string; password: string; currency: string }> = {},
): Promise<TestUser> {
  const body = {
    fullName: overrides.fullName ?? 'Test User',
    email: overrides.email ?? uniqueEmail(),
    password: overrides.password ?? DEFAULT_PASSWORD,
    confirmPassword: overrides.password ?? DEFAULT_PASSWORD,
    ...(overrides.currency ? { currency: overrides.currency } : {}),
  };
  const res = await ctx.http.post('/api/v1/auth/register').send(body);
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    id: res.body.data.user.id,
    email: body.email,
    password: body.password,
    fullName: body.fullName,
    walletId: res.body.data.wallet.id,
    accessToken: res.body.data.accessToken,
    jar: cookiesFrom(res),
  };
}

export async function login(ctx: TestContext, email: string, password = DEFAULT_PASSWORD) {
  const res = await ctx.http.post('/api/v1/auth/login').send({ email, password });
  return { res, jar: cookiesFrom(res), accessToken: res.body?.data?.accessToken as string | undefined };
}

/** POST /auth/refresh the way the SPA does: cookie + matching X-CSRF-Token header. */
export const refresh = (ctx: TestContext, jar: CookieJar) =>
  ctx.http.post('/api/v1/auth/refresh').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.ff_csrf ?? '');

/** Gives a registered user a privileged role (as the seed script would). */
export async function promoteTo(user: TestUser, role: 'ADMIN' | 'SUPER_ADMIN'): Promise<TestUser> {
  await UserModel.updateOne({ _id: user.id }, { role });
  await cache.del(CacheKeys.authState(user.id));
  return user;
}

/** Promotes a registered user to ADMIN (as the seed script / an operator would). */
export async function promoteToAdmin(user: TestUser): Promise<TestUser> {
  await UserModel.updateOne({ _id: user.id }, { role: 'ADMIN' });
  await cache.del(CacheKeys.authState(user.id));
  return user;
}
