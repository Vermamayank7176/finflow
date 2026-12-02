# Security

FinFlow demonstrates security engineering for a financial-style API. It is **not** a
certified or compliant system (no PCI DSS, SOC 2, or banking regulation claims).

## Threat model (summary)

| Asset | Threats | Primary controls |
|---|---|---|
| Wallet balances and ledger | overspending races, replayed requests, tampering, privilege escalation | ACID transactions, conditional updates, idempotency, append-only ledger, DB validators, RBAC from the DB, reconciliation |
| Accounts | credential stuffing, brute force, session theft, CSRF | bcrypt, lockout, rate limits, short-lived JWTs, refresh rotation with reuse detection, HttpOnly SameSite cookies, CSRF double-submit |
| Personal data | enumeration, over-exposure, logs | allow-listed DTOs, masked recipient emails, generic auth errors, log redaction |
| Availability | request floods, oversized payloads, slow dependencies | rate limits, body limits, request timeouts, fail-open caches, degraded health |

## Authentication

| Control | Detail |
|---|---|
| Password storage | bcrypt, cost 12 (4 in tests). Hash field is `select: false`, removed by DTO mappers, redacted from logs. |
| Password policy | 10–128 characters with upper, lower, digit and symbol. Enforced on the server (Zod); the UI mirrors it. |
| Login errors | One generic `INVALID_CREDENTIALS` for unknown emails and wrong passwords. Unknown emails still run a dummy bcrypt comparison, so **timing does not reveal registrations**. Account status is revealed only after a correct password. |
| Lockout | 5 failed attempts lock the account for 15 minutes (`ACCOUNT_LOCKED`), audited, with a `SECURITY_ALERT` notification |
| Access token | JWT HS256, 15 minutes, claims `{sub, role, sid, tv}`. Verification pins the algorithm (no `alg: none` or alg confusion), issuer and audience. Kept in **frontend memory only**. |
| Live revocation | Each request also checks that the session `sid` is live and that `tv` equals the user's `tokenVersion` (Redis-cached for 60 s, MongoDB fallback). Logout-all, password change and suspension take effect immediately. |
| Role source | Authorization uses the role **from the database**, not the token, so a validly signed token claiming ADMIN is still rejected (tested). |
| Refresh token | Opaque `sessionId.secret`. Only SHA-256(secret) is stored. Cookie `ff_rt`: `HttpOnly; SameSite=Strict; Path=/api/v1/auth; Secure` (production). |
| Rotation | Every refresh issues a new secret through an atomic compare-and-set on the current hash |
| Reuse detection | Presenting an already-rotated token (outside a 15 s grace window for concurrent tabs) is treated as **theft**: the whole session is revoked, audited (`TOKEN_REFRESHED_REUSE_DETECTED`) and the user is alerted |
| Sessions | Users can list their devices and revoke them individually (ownership is in the query). Expired sessions are removed by a TTL index. |

## CSRF

* API calls authenticate with an `Authorization` header, which browsers never attach
  automatically, so they are not CSRF-able.
* The two cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) require a
  **double-submit** token. The `ff_csrf` cookie must match the `X-CSRF-Token` header (compared
  in constant time). `SameSite=Strict` is an extra layer.
* Login CSRF is mitigated because login accepts **JSON only**. Cross-site forms cannot send
  `application/json` without a CORS preflight, which the allow-list rejects.

## Authorization

* Three roles in a hierarchy: `USER` < `ADMIN` < `SUPER_ADMIN`. Every `/admin/*` route has
  `authenticate` and `requireRole('ADMIN', 'SUPER_ADMIN')` at router level. The frontend
  guards are a convenience only.
* **Separation of duties.** Admins run day-to-day operations. Only a **SUPER_ADMIN** can:
  promote or demote administrators (`PATCH /admin/users/:userId/role`), change global transfer
  limits, approve financial corrections (snapshot resync), and suspend or close an administrator.
* `SUPER_ADMIN` can never be granted through the API; it is bootstrapped only by the seed
  (`SEED_SUPER_ADMIN_*`). Nobody can change their own role, and a super admin account cannot be
  suspended or demoted through the API.
* Role changes take effect on the user's very next request, because authorization reads the role
  from the database (auth cache invalidated). Live sockets are reconnected to refresh their rooms.
  Every change is audited (`USER_ROLE_CHANGED`), and audit records store the acting
  administrator's real role.
* **Ownership is always derived from the authenticated identity.** Wallet, ledger, transaction
  and notification queries include the caller's wallet or user ID in the filter itself.
  Client-supplied `userId` and `walletId` parameters are ignored on user endpoints (tested).
* Resources of other users return **404, not 403**, so their existence is not revealed.
* Admins cannot change their own status.

## Input handling

| Layer | Protection |
|---|---|
| Zod schemas on body, query and params | types, ranges and formats; unknown keys stripped; money must be a positive safe integer |
| Body sanitiser | removes keys starting with `$` or containing `.`, plus `__proto__`, `constructor` and `prototype` (NoSQL operator injection, prototype pollution) |
| Express 5 "simple" query parser | `?a[$ne]=` never becomes an object |
| `strictQuery` in Mongoose | unknown filter paths are dropped |
| Regex search | user input is escaped (`escapeRegex`), preventing ReDoS and regex injection |
| Body size | 100 KB (`413 PAYLOAD_TOO_LARGE`); Nginx `client_max_body_size 256k` |
| IDs | validated as ObjectIds before any query |

## Rate limiting

Implemented with Redis-backed `express-rate-limit`, shared across all API instances, falling
back to per-instance memory if Redis is down. Limits stay enforced; they are just less globally
precise.

| Limiter | Key | Default |
|---|---|---|
| Global | IP | 300 / min |
| Auth (login, register, refresh) | IP + submitted email | 20 / 15 min |
| Money movement (transfers, deposits, withdrawals, refunds) | authenticated user | 30 / min |
| Recipient lookup | authenticated user | 60 / min (anti-enumeration) |

## Transport and headers

* API: Helmet (CSP `default-src 'self'`, `frame-ancestors 'none'`, `nosniff`, HSTS in
  production), `x-powered-by` disabled, CORS allow-list with credentials.
* Nginx: strict CSP for the SPA (`script-src 'self'`, no inline scripts; the theme bootstrap
  is an external file), `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`,
  COOP, `server_tokens off`. `/metrics` is **not** exposed publicly.
* Production requires TLS in front of the stack (secure cookies are enforced).

## Secrets

* Configuration is validated at boot with Zod.
* **Production refuses to start** when `JWT_ACCESS_SECRET` is shorter than 48 characters or
  contains development markers (`dev-only`, `change-me`, …), or when `COOKIE_SECURE` is false.
* `docker-compose.prod.yml` uses `${VAR:?}`, so it fails to render without real secrets.
  `scripts/generate-secrets.sh` prints strong random values.
* `.env` files are git-ignored; only `.env.example` templates are committed.

## Data protection and error hygiene

* DTOs are explicit allow-lists, so new model fields never leak by default.
* Recipient lookup returns the name and a **masked** email only; inactive accounts look exactly like unknown ones.
* The centralised error handler returns stable codes; unexpected errors return a generic
  message plus `requestId`. No stack traces leave the server (production also hides error
  names).
* Logs: pino redacts `password`, `token`, `authorization`, `cookie`, `refreshToken` and
  related paths. Audit metadata is scrubbed of credential-like keys.

## Financial integrity controls

* Multi-document transactions; conditional atomic debits; DB `$jsonSchema` validators reject
  negative user balances and fractional amounts **even if application code had a bug**.
* The ledger and audit log are append-only. Mongoose hooks reject every update and delete path,
  and no route mutates them.
* **Production hardening (recommended, not enabled in the demo compose):** give the
  application's MongoDB user `insert` + `find` only on `ledger_entries` and `audit_logs` (a
  custom role), so immutability holds at the database-privilege level too. Enable MongoDB
  authentication with keyfile or x.509 and TLS, or use a managed service.

## Security event logging (audit)

Audited actions include login success and failure, lockout, logout, logout-all, session
revocation, token reuse, password change, profile update, every money movement (success and
failure), freeze and unfreeze, user status and limit changes, risk reviews, limit settings,
reconciliation runs, snapshot resyncs, outbox requeues and stale-transaction cancellations.
Records include actor, role, target, outcome, IP, user agent, request ID and correlation ID.

## Security tests

`backend/tests/security/security.test.ts` plus parts of the auth and admin suites cover:
missing, garbage, expired, forged and wrong-audience JWTs; `alg: none`; role escalation via a
valid token; revoked sessions; cross-user transaction, wallet, notification and refund access;
admin route restriction; NoSQL operator injection; regex injection; oversized payloads;
malformed IDs; CORS rejection; security headers; no stack traces or hashes in responses; login
and money-movement rate limits; and CSRF double-submit enforcement.

## Known limitations

* HS256 with a single secret. Production would use asymmetric keys (RS256/EdDSA) with key
  rotation (`kid`) or a dedicated identity provider.
* No MFA, no email verification, no device fingerprinting.
* Access tokens remain valid for up to 60 s after revocation **only if** a Redis cache
  invalidation fails while Redis is otherwise healthy (bounded by the cache TTL).
* Risk rules are simple, simulated heuristics. They are detective, not preventive.
