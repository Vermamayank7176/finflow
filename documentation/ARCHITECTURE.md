# FinFlow — System Architecture

> **Simulation notice.** FinFlow is an engineering demonstration. It does not connect to banks,
> card networks or payment gateways and never moves real money. Every deposit, withdrawal and
> refund is a *simulated* operation and is labelled as such in the API, UI, events and ledger.
> Nothing here claims regulatory compliance or readiness to operate a real financial service.

---

## 1. Complete system architecture

FinFlow is a **modular monolith**: one deployable Node.js backend whose code is split into
modules with explicit boundaries, plus a React single-page application. Infrastructure
services are real: a MongoDB replica set, Redis and Apache Kafka.

```mermaid
flowchart LR
  subgraph Client
    SPA[React SPA<br/>Vite + TS + TanStack Query]
  end
  subgraph Edge
    NGINX[Nginx<br/>static files + reverse proxy]
  end
  subgraph API["FinFlow API (Node.js / Express 5) — N stateless instances"]
    HTTP[REST /api/v1]
    WS[Socket.IO gateway]
    MODS[Domain modules<br/>auth · users · wallets · transfers · ledger ...]
    OUTW[Outbox worker]
    CONS[Kafka consumers<br/>notifications · risk · analytics]
    JOBS[Scheduled jobs<br/>lease-locked]
  end
  subgraph Data
    MONGO[(MongoDB replica set<br/>source of truth)]
    REDIS[(Redis<br/>cache · rate limits · socket adapter)]
    KAFKA[[Apache Kafka<br/>domain events]]
  end
  SPA -- HTTPS / WSS --> NGINX
  NGINX -- /api --> HTTP
  NGINX -- /socket.io --> WS
  HTTP --> MODS
  MODS -- ACID transactions --> MONGO
  MODS -- non-authoritative cache --> REDIS
  OUTW -- claim pending events --> MONGO
  OUTW -- publish --> KAFKA
  KAFKA -- consume --> CONS
  CONS -- idempotent writes --> MONGO
  CONS -- push --> WS
  WS <-- pub/sub --> REDIS
  JOBS --> MONGO
```

### Guiding principles

| Principle | How it is applied |
|---|---|
| MongoDB is the **only** source of financial truth | Balances, ledger, transactions and idempotency records live in MongoDB and are written inside multi-document ACID transactions. |
| Redis is **never** authoritative | Redis holds caches, rate-limit counters and the Socket.IO adapter. If Redis is down, transfers still work correctly (caches fail open; rate limiting degrades). |
| Kafka is **post-commit only** | Kafka carries events *after* the financial transaction commits (via the transactional outbox). Notifications, risk scoring and analytics depend on it. Balances do not. |
| The ledger is authoritative; wallet balances are snapshots | Every balance change has matching immutable ledger entries in the same transaction. Reconciliation proves `snapshot == Σ ledger`. |
| Defence in depth | Each invariant is enforced in more than one layer: Zod validation → service rules → conditional atomic updates → unique indexes → MongoDB `$jsonSchema` collection validators → reconciliation. |
| Stateless API instances | Sessions in MongoDB, rate limits and the socket adapter in Redis, jobs coordinated by MongoDB lease locks. Any number of instances can run. |

### Request lifecycle

```
Request → requestContext (requestId, correlationId, AsyncLocalStorage)
        → pino-http access log + Prometheus timer
        → helmet / CORS / body-size limit / cookie-parser / NoSQL-operator sanitiser
        → rate limiter (Redis store)
        → router → authenticate (JWT + live session check) → authorize (RBAC)
        → validate (Zod: body/query/params) → controller → service → repository → MongoDB
        → consistent JSON envelope ← centralised error handler (AppError → code + HTTP status)
```

---

## 2. Module responsibilities

Each module lives in `backend/src/modules/<name>/` and exposes its public surface through
`index.ts`. Other modules import only from that index, never from internal files. This keeps
the seams needed to extract a module into its own service later.

| # | Module | Responsibility | Owns collections |
|---|---|---|---|
| 1 | **auth** | Register, login, JWT access tokens, refresh-token rotation with reuse detection, logout, logout-all, session listing and revocation, login throttling and lockout, CSRF double-submit | `sessions` |
| 2 | **users** | Profile read/update, password change, recipient lookup, account status, per-user limit overrides | `users` |
| 3 | **wallets** | Wallet creation (user + system settlement wallets), balance reads, freeze/unfreeze with optimistic concurrency, wallet summaries | `wallets` |
| 4 | **transfers** | The money-movement engine: transfer, simulated deposit, withdrawal and refund orchestration, transaction-boundary management, retries | — (orchestrates) |
| 5 | **transactions** | Transaction records, reference numbers, state machine, history and search with pagination, filters and sorting | `transactions` |
| 6 | **ledger** | Append-only double-entry postings, ledger queries, ledger balance derivation, per-transaction balance verification | `ledger_entries` |
| 7 | **idempotency** | `Idempotency-Key` claim/replay/conflict detection, request fingerprinting, lease takeover after crashes | `idempotency_records` |
| 8 | **notifications** | Persistent notifications, read/unread, unread count, Socket.IO delivery | `notifications` |
| 9 | **risk** | Transfer limits (global + per-user), daily usage counters, asynchronous risk rules, risk flags and review workflow | `risk_flags`, `daily_usage`, `system_settings` |
| 10 | **audit** | Immutable audit trail of security and financial events | `audit_logs` |
| 11 | **admin** | Admin-only use cases composed from other modules: user/wallet management, investigations, settings | — (composes) |
| 12 | **reconciliation** | Snapshot-vs-ledger checks, ledger balance checks, transaction-state checks, reports, audited snapshot correction | `reconciliation_reports` |
| 13 | **analytics** | User dashboard statistics, admin dashboard, daily summaries, cache invalidation consumer | `daily_summaries` |
| 14 | **events** | Event envelope and schemas, topic map, Kafka and in-memory transports, consumer runner with retry, DLQ and idempotency | `processed_events` |
| 15 | **outbox** | Transactional outbox writes and the outbox worker (claim, publish, mark, retry, dead) | `outbox_events` |
| 16 | **health** | Liveness, readiness, dependency health and Prometheus metrics | — |
| — | **jobs** (infrastructure) | Lease-locked scheduler for reconciliation, cleanup, summaries and maintenance | `job_locks` |

### Layering inside a module

```
routes      → declare HTTP path, middleware chain, OpenAPI metadata (no logic)
controller  → map HTTP ⇄ service call (read req, call service, send envelope)
validators  → Zod schemas for body/query/params (DTO shape + coercion)
dto         → mappers from persistence documents to API representations (no leaking internals)
service     → business rules, orchestration, transaction boundaries
repository  → all MongoDB access for the module's collections (session-aware)
model       → Mongoose schema, indexes, immutability hooks
events/consumers → handlers for Kafka events relevant to the module
```

Controllers never contain business rules, and routes never touch models.

---

## 3. Folder structure

```
finflow/
├── backend/
│   ├── src/
│   │   ├── app.ts                    # Express app factory (no I/O at import time)
│   │   ├── server.ts                 # Bootstrap: connect infra, HTTP, sockets, workers, jobs, shutdown
│   │   ├── config/                   # env.ts (Zod-validated), constants
│   │   ├── infrastructure/
│   │   │   ├── database/             # mongoose connection, runInTransaction, collection validators
│   │   │   ├── redis/                # ioredis client, cache service
│   │   │   ├── kafka/                # kafkajs client, producer, consumer runner, admin/lag
│   │   │   ├── socket/               # Socket.IO server + Redis adapter
│   │   │   ├── logger/               # pino logger with redaction + request context mixin
│   │   │   ├── metrics/              # prom-client registry and metric definitions
│   │   │   └── jobs/                 # lease-locked scheduler + JobLock model
│   │   ├── shared/
│   │   │   ├── errors/               # AppError, error codes, HTTP mapping
│   │   │   ├── http/                 # response envelope, pagination helpers, async utils
│   │   │   ├── middleware/           # auth, rbac, validate, rate limits, csrf, sanitise, context
│   │   │   ├── context/              # AsyncLocalStorage request context
│   │   │   └── utils/                # money (integer minor units), ids, hashing, time
│   │   ├── modules/                  # 16 domain modules (see §2)
│   │   ├── docs/                     # OpenAPI document builder
│   │   └── scripts/                  # seed, create-admin, run-reconciliation
│   ├── tests/
│   │   ├── unit/  integration/  security/  concurrency/  helpers/
│   ├── Dockerfile  .dockerignore  package.json  tsconfig*.json  jest.config.ts  eslint.config.mjs
├── frontend/
│   ├── src/
│   │   ├── api/                      # axios instance, refresh single-flight, typed endpoint clients
│   │   ├── components/               # ui/ primitives, layout/, shared domain components
│   │   ├── features/                 # auth, dashboard, wallet, transfers, transactions, ledger,
│   │   │                             # notifications, profile, security, admin/*
│   │   ├── pages/public/             # landing, about, contact, privacy, terms
│   │   ├── hooks/  lib/  providers/  routes/  types/
│   ├── Dockerfile  nginx.conf  package.json  vite.config.ts
├── infrastructure/
│   ├── mongo/                        # replica-set init script
│   ├── kafka/                        # topic bootstrap script
│   ├── nginx/                        # production reverse proxy config
│   └── prometheus/                   # scrape config (optional monitoring profile)
├── documentation/                    # all design, operations and interview documents
├── scripts/                          # dev helpers: env generation, smoke test, test infra
├── .github/workflows/ci.yml
├── docker-compose.yml                # development / demo stack
├── docker-compose.prod.yml           # production overrides
├── PROJECT_PROGRESS.md
└── README.md
```

---

## 4. Database collections

Full field lists, validators and index rationale are in [DATABASE_DESIGN.md](DATABASE_DESIGN.md).

| Collection | Purpose | Key invariants / indexes |
|---|---|---|
| `users` | Identity, role, status, lockout counters, limit overrides | unique `email` |
| `sessions` | One document per refresh-token family (device) | TTL on `expiresAt`; `{userId, revokedAt}` |
| `wallets` | Balance **snapshot**, status, `version`, `entrySequence` | unique `userId` (user wallets); unique `{systemCode, currency}`; `$jsonSchema`: integer balance, user balance ≥ 0 |
| `transactions` | Business record of each money movement | unique `reference`; unique `{initiatedByUserId, idempotencyKey}`; unique refund per original transfer |
| `ledger_entries` | Append-only double-entry postings | unique `{walletId, sequence}`; unique `{transactionId, walletId, direction}`; `$jsonSchema`: amount positive integer |
| `idempotency_records` | Claimed keys, fingerprints and stored responses | unique `{userId, key}`; TTL `expiresAt` |
| `outbox_events` | Events written in the same transaction as the state change | unique `eventId`; `{status, availableAt}`; TTL after publish |
| `processed_events` | Consumer de-duplication markers | unique `{consumerGroup, eventId}`; TTL |
| `notifications` | Persistent user notifications | `{userId, isRead, createdAt}`; unique `{userId, sourceEventId, type}` |
| `audit_logs` | Immutable audit trail | `{createdAt}`, `{actorId, createdAt}`, `{targetType, targetId}` |
| `risk_flags` | Suspicious-activity flags and their review state | `{status, severity, createdAt}`; unique `{sourceEventId, rule}` |
| `daily_usage` | Per-wallet per-day outgoing totals (limit enforcement) | unique `{walletId, day}`; TTL |
| `system_settings` | Admin-configurable transfer limits (versioned) | `_id` = setting name |
| `reconciliation_reports` | Results of each reconciliation run | `{createdAt}`; bounded discrepancy list |
| `daily_summaries` | Pre-aggregated daily platform statistics | unique `day` |
| `job_locks` | Lease locks for scheduled jobs | `_id` = job name |

## 5. Database relationships

```mermaid
erDiagram
  USER ||--|| WALLET : owns
  USER ||--o{ SESSION : "has (one per device)"
  WALLET ||--o{ LEDGER_ENTRY : "posted to"
  TRANSACTION ||--|{ LEDGER_ENTRY : "produces (≥2, balanced)"
  WALLET ||--o{ TRANSACTION : "from / to"
  TRANSACTION ||--o| TRANSACTION : "refunded by"
  USER ||--o{ IDEMPOTENCY_RECORD : "claims keys"
  IDEMPOTENCY_RECORD |o--o| TRANSACTION : references
  TRANSACTION ||--o{ OUTBOX_EVENT : emits
  USER ||--o{ NOTIFICATION : receives
  USER ||--o{ RISK_FLAG : "flagged by"
  USER ||--o{ AUDIT_LOG : "acts in"
  WALLET ||--o{ DAILY_USAGE : "tracked per day"
```

References are stored as `ObjectId`s. Nothing embeds an unbounded child list: ledger entries,
transactions, notifications and sessions are separate collections queried through compound
indexes. The only arrays are bounded: `participantWalletIds` holds at most two IDs, and a
reconciliation report stores at most 500 discrepancies plus a truncation flag.

---

## 6. API design

* Base path `/api/v1`; JSON only; resources in plural nouns; actions as sub-resources
  (`/transfers/:id/refund-simulation`).
* **Envelope:** `{ "success": true, "data": …, "meta": { "pagination": … }, "requestId": "…" }`, and
  `{ "success": false, "error": { "code": "INSUFFICIENT_BALANCE", "message": "…", "details": … }, "requestId": "…" }`.
* **Money:** always `{ "amount": 10000, "currency": "INR" }`. `amount` is an integer in minor
  units (paise). It is never a decimal or float.
* **Pagination:** `?page=1&limit=20` (max 100) → `meta.pagination = { page, limit, total, totalPages }`.
* **Sorting:** `?sortBy=createdAt&sortOrder=desc` (whitelisted fields only).
* **Filtering:** typed query params validated by Zod (e.g. `status`, `type`, `direction`, `from`, `to`, `search`).
* **Idempotency:** `Idempotency-Key` header required on every money-moving POST.
* **Docs:** OpenAPI 3.1 at `/api/docs` (Swagger UI) and `/api/docs/openapi.json`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `POST /auth/logout-all` · `GET /auth/me` · `GET /auth/sessions` · `DELETE /auth/sessions/:sessionId` |
| Users | `GET /users/profile` · `PATCH /users/profile` · `PATCH /users/change-password` · `GET /users/recipients/lookup?email=` |
| Wallet | `GET /wallet` · `GET /wallet/balance` · `GET /wallet/ledger` · `GET /wallet/transactions` · `GET /wallet/summary` · `POST /wallet/deposit-simulation` · `POST /wallet/withdrawal-simulation` |
| Transfers | `POST /transfers` · `GET /transfers` · `GET /transfers/recipients/recent` · `GET /transfers/:transactionId` · `GET /transfers/:transactionId/status` · `POST /transfers/:transactionId/refund-simulation` |
| Notifications | `GET /notifications` · `GET /notifications/unread-count` · `PATCH /notifications/:notificationId/read` · `PATCH /notifications/read-all` |
| Analytics | `GET /analytics/dashboard` |
| Admin | `GET /admin/dashboard` · `GET /admin/analytics` · `GET /admin/users` · `GET /admin/users/:userId` · `PATCH /admin/users/:userId/status` · `PATCH /admin/users/:userId/limits` · `GET /admin/wallets` · `PATCH /admin/wallets/:walletId/freeze` · `PATCH /admin/wallets/:walletId/unfreeze` · `POST /admin/wallets/:walletId/deposit-simulation` · `GET /admin/transactions` · `GET /admin/transactions/:transactionId` · `POST /admin/transactions/:transactionId/refund-simulation` · `GET /admin/ledger` · `GET /admin/audit-logs` · `GET /admin/suspicious-activity` · `PATCH /admin/suspicious-activity/:flagId` · `GET /admin/settings/transfer-limits` · `PUT /admin/settings/transfer-limits` · `GET /admin/reconciliation` · `POST /admin/reconciliation/run` · `GET /admin/reconciliation/reports/:reportId` · `GET /admin/reconciliation/:walletId` · `POST /admin/reconciliation/:walletId/resync-snapshot` · `GET /admin/outbox` · `POST /admin/outbox/:eventId/requeue` · `GET /admin/system/health` |
| Health | `GET /health` · `GET /health/live` · `GET /health/ready` · `GET /metrics` |

---

## 7. Transfer workflow

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant API as Transfer service
  participant IDEM as Idempotency
  participant DB as MongoDB (replica set)
  participant OW as Outbox worker
  participant K as Kafka
  participant N as Notification consumer
  C->>API: POST /transfers (Idempotency-Key, JWT)
  API->>API: authenticate, Zod-validate (integer amount, currency, recipient)
  API->>IDEM: claim(userId, key, fingerprint)
  alt key already COMPLETED / FAILED
    IDEM-->>C: stored response (Idempotent-Replayed: true)
  else same key, different payload
    IDEM-->>C: 422 IDEMPOTENCY_KEY_CONFLICT
  else same key still in flight
    IDEM-->>C: 409 DUPLICATE_REQUEST
  end
  API->>DB: resolve sender + recipient wallets, user status, limits, balance pre-check
  API->>DB: insert Transaction {status: PROCESSING}
  rect rgb(235, 245, 255)
  note over API,DB: ONE MongoDB transaction (snapshot read, majority write)
  API->>DB: debit sender — findOneAndUpdate({_id, status: ACTIVE, currency, balance ≥ amount}, $inc)
  API->>DB: credit recipient — findOneAndUpdate({_id, status: ACTIVE, currency}, $inc)
  API->>DB: daily usage — conditional upsert (amount/count within limit)
  API->>DB: transaction PROCESSING → COMPLETED (conditional on status)
  API->>DB: insert 2 ledger entries (DEBIT, CREDIT) with sequence + balanceAfter
  API->>DB: insert outbox event TRANSFER_COMPLETED + audit log
  API->>DB: idempotency record → COMPLETED with stored response (fenced by lock token)
  end
  API-->>C: 201 Created (transaction)
  OW->>DB: claim pending outbox events (lease)
  OW->>K: publish (idempotent producer, acks=all)
  OW->>DB: mark PUBLISHED
  K->>N: TRANSFER_COMPLETED
  N->>DB: insert processed marker + notifications (one transaction)
  N-->>C: Socket.IO "notification:new"
```

For refunds, the original transfer is claimed (`refundTransactionId: null` → refund id) inside the
same transaction, **before** the refund is marked COMPLETED, so a losing concurrent refund fails
with `ALREADY_REFUNDED`. A unique partial index on completed refunds is a further backstop.

**Failure handling.** Some business rules fail before the money moves: insufficient balance,
frozen wallet, limit exceeded or currency mismatch. When that happens, the transaction document
is marked `FAILED` with a `failureCode`. In the same small database transaction, the service
records a `TRANSFER_FAILED` outbox event and stores the failure as the idempotency response.
The same thing happens when a rule fails inside the money-moving transaction, for example when
a concurrent request spent the balance first. Infrastructure errors such as transient write
conflicts are retried with bounded exponential backoff. If retries are exhausted, the request
fails with `TRANSACTION_FAILED` and no partial writes exist, because the whole unit was one
atomic transaction.

**Transaction state machine.**

```
PENDING ──► PROCESSING ──► COMPLETED
   │             ├───────► FAILED      (business rule rejected; no ledger postings)
   └────────────►└───────► CANCELLED   (stale PROCESSING recovered by maintenance job; no postings)
```

Transfers are created directly in `PROCESSING`. `PENDING` is defined for asynchronous rails
such as scheduled transfers and is not produced by the current synchronous flows. Every
transition is a conditional update on the current status, so two actors cannot race a
transaction into two terminal states.

---

## 8. Ledger architecture (double-entry)

* Every money movement creates **at least two ledger entries** whose debits equal their credits.
* Sign convention, viewed from the wallet holder: **CREDIT increases** a balance and **DEBIT decreases** it.
  `balance(wallet) = Σ credits − Σ debits`.
* Money entering or leaving the platform (simulated deposits and withdrawals) posts against a
  **system settlement wallet** per currency (`EXTERNAL_SETTLEMENT/INR`). That wallet represents
  the simulated outside world. It is the only wallet allowed to go negative, so the **sum of
  all wallet balances is always zero**. This is a global invariant that reconciliation checks.

| Operation | Debit | Credit |
|---|---|---|
| Transfer ₹1,000 A → B | A 100000 | B 100000 |
| Deposit simulation ₹500 to A | EXTERNAL_SETTLEMENT 50000 | A 50000 |
| Withdrawal simulation ₹200 from A | A 20000 | EXTERNAL_SETTLEMENT 20000 |
| Refund simulation of A → B transfer | B 100000 | A 100000 (new transaction; original untouched) |

* Each wallet has a monotonically increasing `entrySequence`. Every posting gets the next
  `sequence` (unique `{walletId, sequence}`) and records `balanceAfter`. Gaps, duplicates or a
  mismatch between `balanceAfter` and the snapshot are detectable.
* **Immutability:** the Mongoose models throw on every update and delete operation. The
  repository exposes only `append` and read methods, and no API route mutates ledger or audit
  data. In production, the database user would additionally get insert/find-only privileges on
  those collections (documented in SECURITY.md).

## 9. Concurrency strategy

Atomicity and concurrency control are separate guarantees, and FinFlow implements both:

* **Atomicity:** all writes of a transfer happen in one MongoDB multi-document transaction
  (`readConcern: snapshot`, `writeConcern: majority`). Either everything commits or nothing does.
* **Concurrency control:** the debit is a **conditional atomic update**,
  `findOneAndUpdate({_id, status: 'ACTIVE', currency, balance: {$gte: amount}}, {$inc: {balance: -amount, version: 1, entrySequence: 1}})`.
  The condition and the decrement execute atomically on the document. If two transactions
  touch the same wallet concurrently, MongoDB's first-writer-wins rule aborts one with a
  `WriteConflict` (a `TransientTransactionError`). FinFlow retries it with jittered backoff.
  On retry the balance condition is evaluated again against the committed state, so a
  ₹800 + ₹800 race on a ₹1,000 balance produces exactly one success and one
  `INSUFFICIENT_BALANCE`.
* **Optimistic concurrency (`version`):** every wallet write increments `version`.
  Read-validate-write flows such as admin freeze/unfreeze and snapshot resync use
  `{_id, version: expected}` compare-and-set and fail with `CONCURRENT_MODIFICATION` instead
  of overwriting.
* **Consistent lock ordering:** the two wallet updates are applied in ascending `walletId`
  order. MongoDB has no deadlocks, but consistent ordering reduces conflict-abort churn when
  A→B and B→A run together.
* **Daily limits under concurrency:** limits are enforced by a conditional upsert on
  `daily_usage` inside the same transaction, not by a read-then-check, so two parallel
  transfers cannot both slip under the limit.
* **Database backstop:** a `$jsonSchema` validator rejects any user-wallet balance below zero,
  so even an application bug cannot commit a negative balance.

Details, proofs and test evidence: [CONCURRENCY.md](CONCURRENCY.md).

## 10. Idempotency strategy

1. A client sends `Idempotency-Key` (8–128 chars, `[A-Za-z0-9_-]`) on money-moving POSTs. Keys are scoped per user.
2. The server computes `fingerprint = sha256(operation + canonical JSON of the validated body)`.
3. **Claim:** insert `{userId, key, fingerprint, status: IN_PROGRESS, lockToken, lockedUntil}`. The unique index `{userId, key}` makes this race-free.
4. On a duplicate key:
   * a different fingerprint returns **422 `IDEMPOTENCY_KEY_CONFLICT`**;
   * `COMPLETED` or `FAILED` returns the **stored status code and body** with `Idempotent-Replayed: true`;
   * `IN_PROGRESS` with a live lease returns **409 `DUPLICATE_REQUEST`**;
   * `IN_PROGRESS` with an expired lease means a crashed request. The caller atomically takes
     over the lease with a new `lockToken` and resumes the same transaction document.
5. The record is marked `COMPLETED` **inside the same MongoDB transaction** that moves the
   money. That update is fenced on `lockToken`, so a request that lost its lease cannot also commit.
6. A second backstop: unique index `{initiatedByUserId, idempotencyKey}` on `transactions`.
7. Records expire after 24 h (configurable) through a TTL index plus a maintenance job.
   Idempotency is persisted in MongoDB, not Redis.

## 11. Redis strategy

| Key pattern | Content | TTL | Invalidated by |
|---|---|---|---|
| `ff:user:{id}:profile` | public profile | 300 s | profile update, status change |
| `ff:auth:session:{sid}` | session-active marker | 60 s | logout, logout-all, suspension |
| `ff:recipient:{sha256(email)}` | recipient lookup result | 300 s | profile update / status change |
| `ff:dash:{userId}` | dashboard aggregates (**not** balance) | 60 s | analytics consumer on any event touching the user |
| `ff:admin:dashboard` | admin aggregates | 30 s | TTL (short) |
| `ff:settings:transfer-limits` | limit configuration | 60 s | admin update |
| `ff:rl:*` | rate-limit counters | window | expiry |

* Cache-aside with JSON values and jittered TTLs. All cache calls fail open: Redis errors are
  logged and counted, and the request falls through to MongoDB.
* **Balances are never cached.** Every financial decision reads the primary inside the transaction.
* ioredis reconnects automatically with backoff. Health reports `degraded`, not `down`, when Redis fails.
* The Socket.IO Redis adapter fans out real-time events across API instances.

## 12. Kafka architecture

* **Topics** (prefix `finflow.`): `user.registered`, `wallet.created`, `transfer.completed`,
  `transfer.failed`, `refund.completed`, `wallet.frozen`, `wallet.unfrozen`,
  `deposit.completed`, `withdrawal.completed`, `user.status-changed`, `security.alert`,
  `risk.suspicious-activity`, plus per-group dead-letter topics `finflow.dlq.<group>`.
* **Partition key** = the affected wallet or user ID, which preserves per-entity ordering.
* **Envelope:** `{ eventId, eventType, eventVersion, occurredAt, aggregateType, aggregateId, correlationId, producer, payload }`.
* **Producer:** idempotent producer (`acks=all`). Only the outbox worker publishes.
* **Consumer groups:**
  * `finflow-notifications`: creates notifications and pushes via Socket.IO.
  * `finflow-risk`: evaluates risk rules and creates flags, which emit `SUSPICIOUS_ACTIVITY_DETECTED`.
  * `finflow-analytics`: invalidates dashboard caches and pushes `wallet:updated` hints.
* **Delivery semantics:** at-least-once. Consumers are **idempotent**: a handler's side effects
  and the `processed_events {consumerGroup, eventId}` marker are written in one MongoDB
  transaction, and a duplicate marker means skip.
* **Retries and DLQ:** up to 3 in-process attempts with exponential backoff. After that, the
  message goes to `finflow.dlq.<group>` with error headers and the offset is committed, so one
  poison message cannot block the partition.
* **Transport abstraction:** the `EventBus` port has a Kafka adapter (production, Docker) and an
  in-memory adapter (unit/integration tests and Kafka-less local runs). Both run the same
  handlers, idempotency and retry logic.

## 13. Transactional outbox design

**The dual-write problem.** Committing to MongoDB and then publishing to Kafka are two separate
writes. A crash between them loses the event. Publishing first can announce a transfer that
later rolls back. The outbox fixes this by writing the event as a row in the **same MongoDB
transaction** as the state change. A separate worker then relays it to Kafka.

```
outbox_events.status:  PENDING ──claim──► PROCESSING ──publish ok──► PUBLISHED (TTL 7d)
                           ▲                   │
                           └──── retry with ───┘ publish failed (attempts++, lastError, availableAt = now + backoff)
                                 backoff       └──► FAILED (attempts ≥ max) → alert + admin requeue
```

* **Claim:** select up to N claimable IDs (`PENDING` and due, or `PROCESSING` with an expired
  lease). Then run `updateMany({_id ∈ ids, <claimable>}, {status: PROCESSING, lockToken, lockedUntil})`,
  then read back `{lockToken}`. Each document is claimed by at most one worker. This is safe
  with many API instances and recovers events from crashed workers.
* **Publish:** batch per topic through the idempotent producer.
* **Mark:** `updateMany({_id ∈ published, lockToken}, {status: PUBLISHED, publishedAt, expireAt})`.
  A crash after publishing but before marking causes a re-publish. That is acceptable because
  consumers deduplicate by `eventId`.
* **Latency:** the worker polls every second. The API also nudges it after each commit, so the
  typical latency to Kafka is milliseconds.
* **Broker outages:** while the producer is disconnected the worker does not claim. Connectivity
  errors retry every 5 s without consuming attempts, so an outage can never turn events into
  `FAILED`. Only message-specific errors count toward `OUTBOX_MAX_ATTEMPTS`.
* **Observability:** backlog gauge, publish and failure counters, oldest-pending-age gauge, and an admin outbox view with requeue.

## 14. Security architecture

* **Passwords:** bcrypt (cost 12). Password hashes are `select: false`, stripped by DTO
  mappers, and never logged.
* **Access token:** JWT HS256, 15-minute lifetime, claims `{sub, role, sid, tv}`. It is held
  only in frontend memory and sent as `Authorization: Bearer`, so it is not exposed to CSRF.
  Every request also checks that session `sid` is live (Redis-cached, MongoDB fallback) and
  that `tv` matches the user's `tokenVersion`. Logout-all and suspension therefore take effect
  immediately.
* **Refresh token:** an opaque `sessionId.secret` in an `HttpOnly; SameSite=Strict; Path=/api/v1/auth; Secure(prod)`
  cookie. Only the SHA-256 of the secret is stored. Every refresh **rotates** the token.
  Presenting an already-rotated token outside a 15-second grace window is treated as theft:
  the session is revoked, the event is audited, and a security alert is raised.
* **CSRF:** cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) require a
  double-submit `X-CSRF-Token` header matching the `ff_csrf` cookie, in addition to `SameSite=Strict`.
* **RBAC:** `USER` and `ADMIN`. Ownership is always derived from the authenticated identity, and
  client-supplied user IDs are never trusted for authorization.
* **Abuse controls:** Redis-backed rate limits apply globally, per IP and per user on login,
  registration, refresh and transfers. After 5 failed logins, the account is locked for 15 minutes.
* **Input hardening:** Zod on every input. Mongo operator keys (`$`, `.`) are stripped,
  `sanitizeFilter` and `strictQuery` are on, body size is limited to 100 KB, and search regexes
  are escaped.
* **Transport and headers:** Helmet (CSP, HSTS in production), allow-listed CORS with credentials, and secure cookies.
* **Error hygiene:** stable error codes. Internal errors and stack traces are never returned in production.
* **Secrets:** environment variables validated at boot. Production refuses to start with
  missing, weak or development-default secrets.
* **Logging:** pino redaction covers `password`, `token`, `authorization`, `cookie` and
  `refreshToken`. Security events are written to the audit log.

## 15. Testing strategy

| Layer | Tooling | Scope |
|---|---|---|
| Unit | Jest + @swc/jest | money math, fingerprints, risk rules, state machine, token service, error mapping, reconciliation diffing |
| Integration | Jest + Supertest + **MongoMemoryReplSet** (real replica set, real transactions) + real Redis | auth, wallets, transfers, history, ledger, notifications (through the event bus), admin, refunds, reconciliation |
| Security | Jest + Supertest | invalid/expired/forged JWT, cross-user access, admin restriction, rate limiting, CSRF, NoSQL injection payloads |
| Financial | Jest + Supertest | zero/negative/float amounts, insufficient balance, duplicates, currency mismatch, rollback on injected failure, balanced ledger |
| Concurrency | Jest + parallel Supertest | 20–50 simultaneous transfers on one wallet, parallel duplicate idempotency keys, A↔B crossing transfers, followed by full reconciliation |
| Frontend | Vitest + React Testing Library | money formatting/parsing, forms, auth guard, transfer flow states, same-key retry |
| End-to-end smoke | `scripts/smoke-test.sh` against `docker compose` | real Kafka, outbox, notification delivery |

Tests never mock MongoDB transactions. A standalone `mongod` cannot run multi-document
transactions, so the test harness always starts a replica set.

## 16. Deployment strategy

* `docker compose up --build` starts the dev/demo stack: a one-node `mongo` replica set
  (initialised by its own health check), `redis`, `kafka` (Apache Kafka 3.9, KRaft mode, no
  ZooKeeper; the API creates the topics at startup when `KAFKA_ENSURE_TOPICS=true`), `backend`
  (also runs the idempotent seed), and `frontend` (Nginx serving the SPA and proxying `/api`
  and `/socket.io`).
* `docker-compose.prod.yml` hardens that stack: no published DB/Redis/Kafka ports, required
  strong secrets, `NODE_ENV=production`, secure cookies, restart policies, resource limits
  and read-only filesystems where practical.
* Images: multi-stage builds, `npm ci` from lockfiles, non-root users (`node` and
  `nginx-unprivileged`), and `HEALTHCHECK`s.
* CI (GitHub Actions): install → lint → typecheck → unit → integration/security/concurrency
  (Redis service plus an in-process replica set) → frontend tests → builds → `docker compose
  config` validation → Docker image builds.
* Scaling path: run N API replicas behind the load balancer (stateless), split the outbox
  worker and consumers into separate processes through the `PROCESS_ROLE` env flag, use a
  three-node MongoDB replica set, and use a multi-broker Kafka cluster with replication
  factor 3. See [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Verification status

The project has been verified as follows:

* 174 backend tests (unit, integration, security and concurrency, against a real replica set and Redis)
* 37 frontend tests, including every page rendered against real captured API payloads
* `docker compose up --build` brings the whole stack up healthy
* `scripts/smoke-test.sh` passes through Nginx and real Kafka
* WebSocket push works through Nginx
* graceful shutdown works in the container

See [TESTING.md](TESTING.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

## Key decisions and trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| Modular monolith | One deployable keeps local transactions across modules, which is the safest way to get ACID money movement | Must enforce module boundaries by convention (index-only imports) |
| JS `number` holding integer minor units (validated `Number.isSafeInteger`) | Exact up to 2⁵³ − 1 paise (~₹90 trillion), far above any limit; native JSON and indexes | Not arbitrary precision; Decimal128/Int64 would be needed for exotic ranges. Floats and decimals are rejected at the edge |
| Conditional atomic updates (not read-modify-write) for balances | Condition and mutation are atomic; no lost updates | Needs a follow-up read to explain *why* an update matched nothing |
| Snapshot balance + ledger | O(1) balance reads and authoritative history | Two representations to keep in sync, solved by the shared transaction plus reconciliation |
| Synchronous transfer, asynchronous side effects | The user gets a definitive answer; notifications and risk scoring are decoupled | Risk rules are detective (flags), not preventive, except hard limits |
| KafkaJS | Pure JavaScript, mature API, easy Docker builds | Maintenance mode upstream. Isolated behind the `EventBus` port, so it can be replaced by `@confluentinc/kafka-javascript` |
| Vitest for the frontend (Jest for the backend) | Vite-native, Jest-compatible API, no `import.meta` shims | Two runners in the repo |
| TypeScript 6.0 (not 7.0) | `typescript-eslint` supports < 6.1 | Upgrade once the lint tooling supports TS 7 |
