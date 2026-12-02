# FinFlow — Database Design

MongoDB 8 running as a **replica set**, which multi-document ACID transactions require. A
standalone `mongod` does **not** support transactions, so FinFlow refuses to start financial
operations without one. Every environment, including tests and Docker, runs a replica set,
even if it has only one node.

## Conventions

* Monetary values are **integers in minor units** (paise for INR, cents for USD). They are
  validated by `Number.isSafeInteger` in the application and by `$jsonSchema` (`multipleOf: 1`) in the database.
* `currency` is an ISO-4217 code from the supported set (`INR`, `USD`).
* All documents have `createdAt`. Mutable documents also have `updatedAt`.
* IDs are `ObjectId`s. Human-facing references (e.g. `FF-20261201-8KQ3ZP7M`) are separate unique fields.
* No unbounded arrays. One-to-many relations use separate collections plus compound indexes.
* Financial collections (`ledger_entries`, `audit_logs`) are append-only: the Mongoose models
  reject updates and deletes, and no API path mutates them.

---

## users

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | |
| `fullName` | string | 2–100 chars |
| `email` | string | lowercase, trimmed, **unique** |
| `passwordHash` | string | bcrypt, `select: false` |
| `role` | `USER` \| `ADMIN` | |
| `status` | `ACTIVE` \| `SUSPENDED` \| `CLOSED` | |
| `statusReason` | string? | set by admin |
| `tokenVersion` | int | incremented on logout-all, password change and suspension; embedded in JWT `tv` |
| `failedLoginAttempts` | int | reset on success |
| `lockUntil` | Date? | temporary lockout after repeated failures |
| `limitsOverride` | `{maxTransferAmount?, dailyAmountLimit?, dailyCountLimit?}` | per-user limits set by admin |
| `lastLoginAt`, `passwordChangedAt` | Date | |

Indexes: `{email: 1}` unique · `{status: 1, createdAt: -1}` · `{role: 1}` · `{createdAt: -1}`.

## sessions

One document per logged-in device (a refresh-token family).

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | the session id (`sid` claim) |
| `userId` | ObjectId | |
| `refreshTokenHash` | string | SHA-256 of current secret |
| `previousRefreshTokenHash` | string? | previous secret, used for reuse detection |
| `rotatedAt` | Date? | start of the grace window for concurrent refreshes |
| `rotationCount` | int | |
| `userAgent`, `ip` | string | for the "active sessions" screen |
| `lastUsedAt` | Date | |
| `expiresAt` | Date | **TTL index** (expired sessions removed automatically) |
| `revokedAt`, `revokedReason` | Date?, string? | `LOGOUT`, `LOGOUT_ALL`, `TOKEN_REUSE`, `PASSWORD_CHANGED`, `USER_SUSPENDED`, `REVOKED_BY_USER` |

Indexes: `{userId: 1, revokedAt: 1}` · `{expiresAt: 1}` TTL.

## wallets

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | wallet id |
| `userId` | ObjectId? | null for system wallets |
| `type` | `USER` \| `SYSTEM` | |
| `systemCode` | string? | `EXTERNAL_SETTLEMENT` for the simulated outside world |
| `currency` | string | |
| `balance` | int (minor units) | **snapshot**; user wallets ≥ 0 |
| `status` | `ACTIVE` \| `FROZEN` \| `CLOSED` | |
| `version` | int | optimistic concurrency; incremented on **every** write |
| `entrySequence` | int | number of ledger postings; next posting gets `entrySequence + 1` |
| `frozenReason`, `frozenAt`, `frozenBy` | | |

Indexes: `{userId: 1}` unique, partial on `type: USER` · `{systemCode: 1, currency: 1}` unique, partial on `type: SYSTEM` · `{status: 1}`.

**Collection validator** (applied with `collMod` at startup):

```js
{ $and: [
  { $jsonSchema: { bsonType: 'object', required: ['type','currency','balance','status','version','entrySequence'],
      properties: {
        balance: { bsonType: ['int','long','double'], multipleOf: 1 },
        version: { bsonType: ['int','long','double'], minimum: 0 },
        status:  { enum: ['ACTIVE','FROZEN','CLOSED'] },
        type:    { enum: ['USER','SYSTEM'] } } } },
  { $or: [ { type: 'SYSTEM' }, { balance: { $gte: 0 } } ] }
] }
```

## transactions

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | transaction id |
| `reference` | string | human-readable, **unique** |
| `type` | `TRANSFER` \| `DEPOSIT_SIMULATION` \| `WITHDRAWAL_SIMULATION` \| `REFUND_SIMULATION` | |
| `status` | `PENDING` \| `PROCESSING` \| `COMPLETED` \| `FAILED` \| `CANCELLED` | |
| `amount`, `currency` | int, string | |
| `fromWalletId`, `toWalletId` | ObjectId | system wallet for simulated deposit/withdrawal |
| `fromUserId`, `toUserId` | ObjectId? | null for system side |
| `participantWalletIds` | ObjectId[2] | bounded; drives "my transactions" queries |
| `initiatedByUserId`, `initiatedByRole` | | |
| `description` | string ≤ 140 | |
| `idempotencyKey` | string? | |
| `failureCode`, `failureReason` | string? | e.g. `INSUFFICIENT_BALANCE` |
| `relatedTransactionId` | ObjectId? | refund → original transfer |
| `refundTransactionId`, `refundedAt` | | set on the original when refunded |
| `completedAt`, `failedAt` | Date? | |
| `metadata` | object | simulation labels, risk context |

Indexes:
* `{reference: 1}` unique
* `{participantWalletIds: 1, createdAt: -1}`: user history (multikey, at most 2 elements)
* `{initiatedByUserId: 1, idempotencyKey: 1}` unique, partial on `idempotencyKey` existing: duplicate backstop
* `{relatedTransactionId: 1}` unique, partial on `type: REFUND_SIMULATION`: **at most one refund per transfer at DB level**
* `{status: 1, createdAt: -1}`, `{type: 1, status: 1, createdAt: -1}`: admin filtering, stale-transaction scans
* `{fromUserId: 1, toUserId: 1, createdAt: -1}`: repeated-recipient risk rule
* `{createdAt: -1}`

## ledger_entries (append-only)

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | entry id |
| `transactionId` | ObjectId | |
| `transactionReference` | string | denormalised for statements |
| `transactionType` | string | |
| `walletId` | ObjectId | |
| `direction` | `DEBIT` \| `CREDIT` | |
| `amount` | int > 0 | |
| `currency` | string | |
| `balanceAfter` | int | wallet balance immediately after this posting |
| `sequence` | int ≥ 1 | per-wallet posting number |
| `description` | string | |
| `createdAt` | Date | |

Indexes: `{walletId: 1, sequence: -1}` **unique** (ordering, no duplicates, gap detection) ·
`{transactionId: 1, walletId: 1, direction: 1}` **unique** (no duplicate posting) · `{createdAt: -1}`.

Validator: `amount` positive integer, `direction` enum, `sequence ≥ 1`, `balanceAfter` integer.

## idempotency_records

| Field | Type | Notes |
|---|---|---|
| `userId`, `key` | | **unique together** |
| `operation` | string | e.g. `transfer.create` |
| `requestFingerprint` | string | SHA-256 of operation and canonical validated body |
| `status` | `IN_PROGRESS` \| `COMPLETED` \| `FAILED` | |
| `lockToken`, `lockedUntil` | | lease; fences the final write |
| `transactionId` | ObjectId? | |
| `responseStatusCode`, `responseBody` | | replayed on duplicates |
| `attempts` | int | takeovers after crash |
| `expiresAt` | Date | **TTL** (default 24 h) |

## outbox_events

| Field | Type | Notes |
|---|---|---|
| `eventId` | string (UUID) | **unique**; consumers deduplicate on it |
| `eventType`, `topic`, `partitionKey` | | |
| `payload` | object | full event envelope |
| `status` | `PENDING` \| `PROCESSING` \| `PUBLISHED` \| `FAILED` | |
| `attempts`, `lastError` | | |
| `availableAt` | Date | next eligible publish time (backoff) |
| `lockToken`, `lockedUntil` | | worker lease |
| `publishedAt`, `expireAt` | | `expireAt` **TTL** (7 days after publish) |

Indexes: `{eventId: 1}` unique · `{status: 1, availableAt: 1}` · `{status: 1, lockedUntil: 1}` · `{lockToken: 1}` · `{expireAt: 1}` TTL.

## processed_events

`{consumerGroup, eventId}` **unique**, `processedAt` with a 30-day TTL. This is the
idempotent-consumer ledger.

## notifications

| Field | Type |
|---|---|
| `userId` | ObjectId |
| `type` | `MONEY_SENT` \| `MONEY_RECEIVED` \| `TRANSFER_FAILED` \| `REFUND_RECEIVED` \| `REFUND_ISSUED` \| `DEPOSIT_RECEIVED` \| `WITHDRAWAL_COMPLETED` \| `ACCOUNT_ALERT` \| `SECURITY_ALERT` |
| `title`, `message` | string |
| `data` | `{transactionId?, reference?, amount?, currency?}` |
| `isRead`, `readAt` | |
| `sourceEventId` | string |

Indexes: `{userId: 1, createdAt: -1}` · `{userId: 1, isRead: 1}` · `{userId: 1, sourceEventId: 1, type: 1}` unique (partial).

## audit_logs (append-only)

`actorId?`, `actorRole` (`USER`/`ADMIN`/`SYSTEM`/`ANONYMOUS`), `action`, `targetType`,
`targetId`, `outcome` (`SUCCESS`/`FAILURE`), `ip`, `userAgent`, `requestId`,
`correlationId`, `metadata` (sanitised: never passwords, tokens or secrets), `createdAt`.

Indexes: `{createdAt: -1}` · `{actorId: 1, createdAt: -1}` · `{action: 1, createdAt: -1}` · `{targetType: 1, targetId: 1, createdAt: -1}`.

## risk_flags

`userId`, `walletId`, `transactionId?`, `rule`, `severity` (`LOW`/`MEDIUM`/`HIGH`),
`status` (`OPEN`/`UNDER_REVIEW`/`RESOLVED`/`DISMISSED`), `description`, `evidence`,
`sourceEventId`, `reviewedBy`, `reviewedAt`, `resolutionNote`.

Indexes: `{status: 1, severity: 1, createdAt: -1}` · `{userId: 1, rule: 1, createdAt: -1}` · `{sourceEventId: 1, rule: 1}` unique.

## daily_usage

`{walletId, day ('YYYY-MM-DD' UTC), outgoingAmount, outgoingCount, expiresAt}`. Unique
`{walletId, day}`, with a 45-day TTL. It is updated by a conditional upsert inside the
transfer transaction (see CONCURRENCY.md).

## system_settings

`_id: 'transfer_limits'`, `value: {minAmount, maxAmount, dailyAmountLimit, dailyCountLimit,
newAccountAgeDays, newAccountMaxAmount, newAccountDailyAmountLimit, largeTransferThreshold}`,
`version`, `updatedBy`. Updates are compare-and-set on `version`.

## reconciliation_reports

`scope` (`FULL`/`WALLET`), `walletId?`, `trigger` (`SCHEDULED`/`MANUAL`), `triggeredBy?`,
`status` (`RUNNING`/`COMPLETED`/`FAILED`), `startedAt`, `completedAt`, `durationMs`,
`summary {walletsChecked, transactionsChecked, ledgerEntriesChecked, totalDebits,
totalCredits, systemNetBalance, discrepancyCount}`, `discrepancies[]` (**capped at 500**),
`discrepanciesTruncated`, `error`.

## daily_summaries

`day` (unique), `transfersCompleted`, `transfersFailed`, `refunds`, `deposits`,
`withdrawals`, `volumeByCurrency {INR, USD}`, `newUsers`, `riskFlagsRaised`, `generatedAt`.

## job_locks

`_id` = job name, `owner`, `lockedUntil`, `lastStartedAt`, `lastFinishedAt`, `lastStatus`,
`lastError`, `lastDurationMs`. The lease is acquired with
`findOneAndUpdate({_id, $or: [{lockedUntil < now}, {owner: me}]}, …, {upsert: true})`.

---

## Query patterns and indexes

| Query | Index used |
|---|---|
| My transactions, newest first, filtered by type/status | `{participantWalletIds, createdAt}` and an in-memory filter on a bounded page |
| My ledger, newest first | `{walletId, sequence}` |
| Unread count | `{userId, isRead}` (count) |
| Outbox claim | `{status, availableAt}` / `{status, lockedUntil}` |
| Stale PROCESSING transactions | `{status, createdAt}` |
| Admin audit search by actor/action | `{actorId, createdAt}` / `{action, createdAt}` |
| Login | `{email}` unique |

## Backup and recovery

* Use `mongodump --oplog` against a secondary, or filesystem snapshots of a replica-set member.
  For production, use continuous backup with point-in-time recovery.
* After a restore, run a full reconciliation before re-enabling transfers. The ledger is
  authoritative, and wallet snapshots can be re-derived with the audited resync procedure.
* `job_locks`, `processed_events` and `idempotency_records` are safe to lose. Losing them can
  cause duplicate notifications but never duplicate money movement, because transaction-level
  unique indexes remain.
