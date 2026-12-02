# Transaction Flow

How money moves through FinFlow, step by step, including every failure path. All money is
simulated.

Code: `backend/src/modules/transfers/transfer.service.ts` (use cases) and
`backend/src/modules/transfers/money-movement.engine.ts` (the shared engine).

## One engine for every money movement

Transfers, simulated deposits, simulated withdrawals and simulated refunds all run through
`executeMovement(spec)`. Each use case only supplies:

| Use case | Debit (`from`) | Credit (`to`) | Limits | Extra in-transaction step | Event |
|---|---|---|---|---|---|
| Transfer | sender wallet | recipient wallet | ✔ | — | `TRANSFER_COMPLETED` / `TRANSFER_FAILED` |
| Deposit simulation | `EXTERNAL_SETTLEMENT/<cur>` | user wallet | — | — | `DEPOSIT_COMPLETED` |
| Withdrawal simulation | user wallet | `EXTERNAL_SETTLEMENT/<cur>` | ✔ | — | `WITHDRAWAL_COMPLETED` |
| Refund simulation | original recipient | original sender | — | mark original transfer refunded (once) | `REFUND_COMPLETED` |

Because every path shares the engine, every path inherits atomicity, idempotency, concurrency
control, double-entry posting, auditing and the outbox.

## Transfer, step by step

```
POST /api/v1/transfers
Authorization: Bearer <jwt>
Idempotency-Key: 5d2c…
{ "recipientEmail": "diya@finflow.local", "amount": 25050, "currency": "INR", "description": "Dinner" }
```

| # | Step | Where | Failure → response |
|---|---|---|---|
| 1 | Authenticate: JWT signature, alg, exp, iss and aud; account ACTIVE; token version current; session live. The role comes from the DB. | `auth.middleware.ts` | 401 `TOKEN_*` / `SESSION_REVOKED`, 403 `USER_SUSPENDED` |
| 2 | Per-user rate limit (Redis, shared by all instances) | `rate-limit.ts` | 429 `RATE_LIMITED` |
| 3 | `Idempotency-Key` header present and well formed | `idempotency.middleware.ts` | 400 `IDEMPOTENCY_KEY_*` |
| 4 | Validate the body with Zod: integer minor units, supported currency, exactly one recipient, description ≤ 140 | `transfer.validators.ts` | 400 `INVALID_AMOUNT` / `INVALID_CURRENCY` / `VALIDATION_ERROR` |
| 5 | **Claim the idempotency key**: insert `{userId, key, fingerprint, IN_PROGRESS, lockToken}` (unique index) | `idempotency.service.ts` | replay / 422 `IDEMPOTENCY_KEY_CONFLICT` / 409 `DUPLICATE_REQUEST` |
| 6 | Resolve the sender's wallet (from the token, never the body) and the recipient's; reject self-transfer | `transfer.service.ts` | 404 `RECIPIENT_NOT_FOUND`, 422 `SELF_TRANSFER_NOT_ALLOWED` (stored as the idempotent response) |
| 7 | Compute **effective limits**: global ∩ per-user override ∩ new-account restrictions | `limits.service.ts` | — |
| 8 | Insert the Transaction as `PROCESSING` and link it to the idempotency record | engine | — |
| 9 | **Pre-checks** (fast fail): amount within min/max, recipient ACTIVE, currencies match, both wallets ACTIVE, sufficient balance | engine | 422, recorded as a **FAILED** transaction (step 12) |
| 10 | **Atomic phase**: one MongoDB transaction (below) | engine | business failure → step 12; transient conflict → retried |
| 11 | After commit: wake the outbox worker and return `201` with the stored response | engine | — |
| 12 | *(failure path)* In one small transaction: mark the transaction `FAILED` with `failureCode`, enqueue `TRANSFER_FAILED`, write an audit record, and store the error as the idempotent response | `failMovement()` | the error is returned |

### The atomic phase (step 10)

Everything below commits together or not at all (`readConcern: snapshot`, `writeConcern: majority`):

1. **Debit and credit in ascending wallet-ID order** (consistent ordering reduces conflict churn):
   * debit: `findOneAndUpdate({_id, status: ACTIVE, currency, balance: {$gte: amount}}, {$inc: {balance: -amount, version: 1, entrySequence: 1}})`
   * credit: `findOneAndUpdate({_id, status: ACTIVE, currency}, {$inc: {balance: +amount, version: 1, entrySequence: 1}})`
   * If either matches nothing, the wallet is re-read **in the same snapshot** to diagnose
     the cause (`INSUFFICIENT_BALANCE`, `WALLET_FROZEN`, `RECIPIENT_UNAVAILABLE`,
     `CURRENCY_MISMATCH`), and a business error aborts the transaction.
2. **Daily usage reservation**: a conditional upsert on `daily_usage` (see CONCURRENCY.md) → `TRANSFER_LIMIT_EXCEEDED`.
3. **Use-case step** (refunds only): `markRefunded(original)`, conditional on `refundTransactionId: null` → `ALREADY_REFUNDED`.
4. **State transition**: `PROCESSING → COMPLETED`, conditional on the current status.
5. **Ledger**: `postDoubleEntry` checks that Σ debits = Σ credits = amount and that currencies
   match, then appends two entries. Each entry carries the wallet's new `sequence` and
   `balanceAfter`, both taken from the updated wallet documents.
6. **Outbox**: insert `TRANSFER_COMPLETED`.
7. **Audit**: insert `TRANSFER_COMPLETED`.
8. **Idempotency completion**: `updateOne({_id, lockToken, status: IN_PROGRESS}, {COMPLETED, response})`.
   If this request lost its lease, the update matches nothing and the whole transaction aborts.

### Transient errors and retries

Two transactions that write the same wallet collide. MongoDB aborts one with `WriteConflict`
and labels it `TransientTransactionError`. `runInTransaction` re-runs the **whole callback**
with full-jitter backoff, up to 25 attempts for money movements. The callback has no side
effects outside the session, so re-running it is safe. On retry the conditional debit sees the
newly committed balance.

`UnknownTransactionCommitResult` (for example, a network blip during commit) retries **only
the commit**, which the driver guarantees is applied at most once.

If retries are exhausted, the response is `500 TRANSACTION_FAILED` and nothing was written.
The idempotency lease is released, so the client can retry with the same key.

## Transaction state machine

```
PENDING ──► PROCESSING ──► COMPLETED
   │             ├───────► FAILED      business rule rejected (no postings)
   └────────────►└───────► CANCELLED   stale PROCESSING cancelled by recovery job (no postings)
```

* Terminal states never change. Every transition is a conditional update on the current status.
* `PENDING` is reserved for asynchronous rails such as scheduled transfers. No current flow produces it.
* Invariant (checked by reconciliation): **COMPLETED ⇔ exactly one balanced DEBIT/CREDIT pair**;
  every other status has zero postings.

## Crash recovery

| Crash point | State left behind | Recovery |
|---|---|---|
| Before step 8 | Idempotency record `IN_PROGRESS`, no transaction | Client retries with the same key; after the lease expires (30 s) the retry takes over |
| After step 8, before commit | Transaction `PROCESSING`, **no postings**, balances untouched | Same-key retry takes over the lease and **resumes the same transaction document** (exactly-once thanks to the conditional `PROCESSING → COMPLETED`). If nobody retries, the `stale-transaction-recovery` job cancels it after 15 min, after verifying there are no postings, and finalises the idempotency record |
| After commit, before the response | Everything committed | Same-key retry replays the stored `201` |
| After commit, before the outbox publish | Event `PENDING` in the outbox | Outbox worker publishes it (at-least-once) |

## Refund specifics

* Only the **original recipient** (or an admin) may refund. The sender gets `REFUND_NOT_ALLOWED`; a third party gets `404`.
* Allowed only for `TRANSFER` + `COMPLETED`, within 30 days, and only once.
* The refund is a **new** `REFUND_SIMULATION` transaction (recipient → sender) with its own two
  postings. The original transaction and its ledger entries are never modified. The original
  only gains `refundTransactionId` / `refundedAt`.
* "Only once" is enforced twice:
  1. a conditional update on the original (`refundTransactionId: null`) inside the refund's transaction;
  2. a unique partial index (`relatedTransactionId` where `type = REFUND_SIMULATION, status = COMPLETED`).
* If the recipient has already spent the money, the refund fails (`INSUFFICIENT_BALANCE`,
  recorded as FAILED), and a later refund attempt is still possible.

## Example: balances and ledger for a ₹250.50 transfer

| Wallet | Before | Posting | After |
|---|---|---|---|
| Alice | 100000 | DEBIT 25050, seq 2, balanceAfter 74950 | 74950 |
| Bob | 0 | CREDIT 25050, seq 1, balanceAfter 25050 | 25050 |

Σ debits = Σ credits = 25050. Σ of all wallet balances (including the settlement wallet) is still 0.
