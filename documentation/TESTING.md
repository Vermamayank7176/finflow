# Testing

| Suite | Tool | Count | Infrastructure |
|---|---|---|---|
| Backend unit | Jest + @swc/jest | 27 | none |
| Backend integration / security / concurrency | Jest + Supertest | 147 | **real MongoDB replica set** (mongodb-memory-server) + **real Redis** |
| Frontend | Vitest + React Testing Library + jsdom | 37 | none: transport replaced by fixtures **captured from the real API** |
| End-to-end smoke | bash + curl + node | 7 checks | full `docker compose` stack incl. Kafka and Nginx |

Latest local run: **174 backend tests passing** (84.3% statements / 89.5% lines, excluding the
bootstrap file and CLI scripts) and **37 frontend tests passing**. The smoke test passes
against the Docker stack.

## Running

```bash
# backend (needs Redis; MongoDB is started automatically as an in-process replica set)
docker compose up -d redis
cd backend
npm test                      # everything, sequential
npm run test:unit             # fast, no infrastructure
npm run test:integration      # integration + security + concurrency
npm run test:coverage

# frontend
cd frontend && npm test

# end-to-end
docker compose up --build -d && ./scripts/smoke-test.sh
```

Environment knobs: `REDIS_URL` (default `redis://127.0.0.1:6379/15`), `MONGO_TEST_URI`
(use an existing replica set instead of starting one) and `MONGOMS_VERSION`.

## Principles

* **No mocked transactions.** A standalone `mongod` cannot run multi-document transactions,
  so the harness always starts a replica set. Write conflicts, retries, unique indexes,
  validators and snapshot reads all execute for real.
* **Isolation:** each test file gets its own database and Redis key prefix, an in-memory event
  bus running the **real** consumers, and its own outbox worker. `ctx.drainEvents()` pushes the
  outbox through the consumers deterministically.
* **Invariants, not just responses:** financial and concurrency files finish with
  `assertLedgerInvariants()`. It is an independent checker built on raw aggregations, separate
  from the reconciliation code under test. It verifies:
  * Σ debits = Σ credits, and all balances net to 0
  * every snapshot equals its ledger
  * sequences are contiguous
  * COMPLETED ⇔ exactly one balanced pair
  * no negative user balance
* **No empty tests.** Every test asserts behaviour, state or both.

## Coverage map (requirements → tests)

| Requirement | Test file(s) |
|---|---|
| Registration (atomic user + wallet + events + audit), duplicates incl. concurrent | `integration/auth.test.ts` |
| Login, generic errors, lockout, suspended users | `integration/auth.test.ts` |
| Refresh rotation, CSRF, race grace window, reuse → session revoked | `integration/auth.test.ts` |
| Logout, logout-all (immediate token death), sessions, password change | `integration/auth.test.ts` |
| Profile, recipient lookup (masking, self, inactive) | `integration/auth.test.ts` |
| Transfer happy path + double-entry postings + outbox + audit | `integration/transfers.test.ts` |
| Zero, negative, decimal, string and huge amounts; currency; mismatch; insufficient balance; self; unknown recipient; frozen; suspended | `integration/transfers.test.ts` |
| Idempotency: required key, replay, conflict, failure replay, per-user scope | `integration/transfers.test.ts` |
| **Rollback on injected failure + same-key crash recovery** | `integration/transfers.test.ts` |
| Limits: min, max (new account), daily count, daily amount | `integration/transfers.test.ts` |
| History filters, search, pagination, detail, cross-user 404, ledger, summary | `integration/transfers.test.ts` |
| Simulated deposit, withdrawal, refund (once, permissions, insufficient funds) | `integration/transfers.test.ts` |
| Ledger immutability; DB validator rejects negative/fractional balances | `integration/transfers.test.ts` |
| **Concurrency** (overspend, 30-way, crossing, fan-in, duplicate keys, refunds, limits) | `concurrency/transfers.concurrency.test.ts` |
| Outbox → consumers → notifications; redelivery idempotency; broker outage; FAILED + requeue; competing workers; crashed-worker lease; DLQ; risk flags | `integration/events-outbox.test.ts` |
| Notifications REST, offline persistence, Socket.IO auth, targeted delivery, disconnect on logout-all, dashboard cache invalidation | `integration/notifications-realtime.test.ts` |
| Role hierarchy USER < ADMIN < SUPER_ADMIN: promote/demote with immediate effect, admins cannot change roles/limits/corrections or act on admins, nobody can grant or alter SUPER_ADMIN | `integration/super-admin.test.ts` |
| Admin RBAC, overview, users (suspend/reactivate/limits), wallets (freeze/OCC/deposit), investigation, refund, risk review, settings (OCC), outbox, system | `integration/admin.test.ts` |
| Reconciliation (clean, concurrent, tampering, resync, refusal), stale recovery, lease-locked scheduler, daily summaries | `integration/reconciliation-jobs.test.ts` |
| **Security**: JWT variants, role escalation, revoked session, cross-user access, injection, payload limits, headers, CORS, error hygiene, rate limits | `security/security.test.ts` |
| Health, metrics, error envelope, invalid JSON, transaction rollback, cache | `integration/infrastructure.test.ts` |
| Money math, token service, events, risk rules, state machine, backoff | `unit/*.test.ts` |
| Frontend: money library, route guards, login error mapping, password checklist, **send-money flow incl. same-key retry** | `frontend/src/**/*.test.ts(x)` |
| Frontend ↔ backend contract: all 22 user and admin routes render **real API responses** with no crash, error state or missing endpoint | `frontend/src/test/pages.smoke.test.tsx` |

## Page-render smoke test (frontend ↔ backend contract)

`frontend/src/test/pages.smoke.test.tsx` boots the real app, with all providers and the router,
at each of the 22 user and admin routes. Every GET is served from
`src/test/fixtures/live-api.json`, which contains **actual responses captured from a running
stack**:

```bash
docker compose up -d   # stack with seed data
node scripts/capture-ui-fixtures.mjs http://localhost:4000
```

A page fails if it throws, renders its error state, or requests an endpoint with no captured
payload. A negative control (deleting one fixture) makes the wallet page fail as expected.
Re-capture the fixtures whenever an API response shape changes.

## CI

`.github/workflows/ci.yml` runs three jobs:

* **backend:** lint, typecheck, unit tests, then integration, security and concurrency tests
  with a Redis service and cached MongoDB binaries, then build.
* **frontend:** lint, typecheck, Vitest, build.
* **docker:** validates both compose configurations (and asserts that production refuses to
  render without secrets), then builds both images with BuildKit caching.

The workflow YAML and every command in it have been validated locally. It has not run on
GitHub, because this repository has no remote yet.
