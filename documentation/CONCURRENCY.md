# Concurrency Control

**Atomicity** means a unit of work happens completely or not at all.
**Concurrency control** means that units of work running at the same time cannot interfere
and produce an outcome that no serial order would produce.

A transfer can be perfectly atomic and still overspend: two atomic transfers can both read
₹1,000, both decide "enough", and both commit. FinFlow needs and implements both properties.

## Mechanisms

| Mechanism | Where | Protects against |
|---|---|---|
| Multi-document ACID transaction (snapshot read, majority write) | every money movement | partial transfers, a ledger without a balance change, a balance change without an event |
| **Conditional atomic update** (`balance: {$gte: amount}` in the filter, `$inc` in the update) | `walletRepository.applyDebit` | overspending, lost updates, negative balances |
| MongoDB first-writer-wins + `TransientTransactionError` retry | `runInTransaction` | interleaved writes to the same wallet |
| Consistent lock ordering (ascending wallet ID) | engine | conflict-abort churn on crossing transfers (A→B with B→A) |
| Conditional upsert on `daily_usage` | `limitsService.reserveDailyUsage` | parallel transfers jointly exceeding daily limits |
| Conditional status transitions (`status: PROCESSING` in the filter) | transaction repository | two actors finalising one transaction differently |
| Idempotency claim via unique index + lease + fencing token | idempotency service | duplicate execution of one logical request |
| **Optimistic concurrency** (`version` compare-and-set) | wallet freeze/unfreeze, snapshot resync, limit settings | lost updates in read-validate-write admin flows |
| Unique indexes | ledger `{walletId, sequence}`, `{transactionId, walletId, direction}`; refunds; idempotency | duplicate postings, double refunds, duplicate claims |
| `$jsonSchema` collection validator | `wallets` | a negative user balance committing even if application code had a bug |

## Why the conditional update prevents overspending

```js
// NOT this (read-modify-write, a race window between read and write):
const w = await Wallet.findById(id); if (w.balance >= amount) { w.balance -= amount; await w.save(); }

// FinFlow (condition and mutation are one atomic operation on the document):
Wallet.findOneAndUpdate(
  { _id: id, status: 'ACTIVE', currency, balance: { $gte: amount } },
  { $inc: { balance: -amount, version: 1, entrySequence: 1 } },
  { session, returnDocument: 'after' },
);
```

Inside a multi-document transaction, MongoDB holds a write intent on the document from the
first write until commit. A second transaction writing the same document fails immediately
with `WriteConflict`; it does not wait. FinFlow aborts and re-runs that transaction. On the
retry it reads the **committed** balance, so the `$gte` condition is evaluated against the
truth.

### The classic race: ₹1,000 balance, two ₹800 transfers

```
T1: debit filter matches (1000 ≥ 800) → balance 200 (uncommitted)
T2: debit on the same wallet → WriteConflict → abort → backoff
T1: credit, ledger, outbox, idempotency → COMMIT
T2 (retry): debit filter (200 ≥ 800) is false → diagnose → INSUFFICIENT_BALANCE → FAILED transaction
```

Exactly one succeeds. This is tested: `tests/concurrency/transfers.concurrency.test.ts` →
*"₹1,000 balance, two simultaneous ₹800 transfers → exactly one succeeds"*.

## Lock ordering

MongoDB has no deadlocks: conflicts abort instead of blocking. Even so, crossing transfers
(A→B and B→A at the same moment) would keep aborting each other if each touched "its own"
wallet first. Applying the debit and credit in **ascending wallet-ID order** means both
transactions contend on the same first document. One wins and the other retries once.

## Daily limits without a race

The naive approach (sum today's transfers, compare, then transfer) lets ten parallel requests
each see "under the limit". FinFlow reserves the usage **inside the transfer transaction**
with one conditional upsert:

```js
DailyUsage.findOneAndUpdate(
  { walletId, day, outgoingAmount: { $lte: limit - amount }, outgoingCount: { $lte: maxCount - 1 } },
  { $inc: { outgoingAmount: amount, outgoingCount: 1 }, $setOnInsert: { expiresAt } },
  { upsert: true, session },
);
```

* No document for today yet: it is inserted with this transfer's amount. The pre-check already
  guaranteed `amount ≤ limit`.
* Today's document exists and the condition holds: it is incremented atomically.
* Today's document exists and the condition fails: the upsert tries to insert a duplicate
  `{walletId, day}`, which raises E11000 and becomes `TRANSFER_LIMIT_EXCEEDED`. The diagnosis
  read happens **outside** the session, because the server has already aborted the transaction.

Concurrent first-of-the-day inserts collide as write conflicts and retry. Tested with 12
parallel transfers against a count limit of 5 (exactly 5 succeed), and with 10 against an
amount limit (exactly 2 succeed).

## Idempotency under concurrency

Twenty parallel requests with the same `Idempotency-Key`:

1. All try to insert `{userId, key}`. The unique index lets exactly **one** insert win.
2. The losers read the record: `IN_PROGRESS` with a live lease → `409 DUPLICATE_REQUEST`;
   `COMPLETED` → replay of the stored response.
3. The winner's final write inside the money transaction is **fenced**:
   `updateOne({_id, lockToken: mine, status: IN_PROGRESS}, …)`. If its lease had expired and
   another request had taken over, the update matches nothing and the money transaction
   aborts. Two owners can never both commit.
4. A backstop unique index `{initiatedByUserId, idempotencyKey}` on `transactions` prevents
   two transaction documents for one key.

Tested: 20 parallel same-key requests produce one transaction and one debit; every other
request gets a replay or a 409.

## Optimistic concurrency (`version`)

Every wallet write increments `version`. Admin flows that read, show and then modify a wallet
send `expectedVersion`:

```js
Wallet.findOneAndUpdate({ _id, version: expectedVersion, status: 'ACTIVE' }, { $set: { status: 'FROZEN' }, $inc: { version: 1 } })
```

If anything changed in between, including a transfer, the update matches nothing and the
admin gets `409 CONCURRENT_MODIFICATION` instead of silently overwriting. Without
`expectedVersion`, freeze compares-and-sets on `status` alone, which is the only field it cares
about. Transfer-limit settings use the same pattern on `system_settings.version`.

## Test evidence (real replica set, parallel HTTP requests)

| Scenario | Result asserted |
|---|---|
| 2 × ₹800 from ₹1,000 | one 201, one 422 `INSUFFICIENT_BALANCE`; final balance ₹200 |
| 30 × ₹100 from ₹1,000 (3 recipients) | exactly 10 × 201, 20 × 422; sender 0; recipients sum ₹1,000 |
| 40 crossing transfers A↔B | all 201; balances equal the exact expected totals |
| 15 payers → 1 recipient | all 201; recipient = 15 × amount (no lost credit) |
| 20 × same Idempotency-Key | one transaction; only 201 or 409 responses |
| 8 parallel refunds of one transfer | exactly one refund; the others `ALREADY_REFUNDED` |
| 12 transfers vs. daily count 5 | exactly 5 succeed |
| 10 transfers vs. daily amount ₹250 | exactly 2 succeed |

After every concurrency file, an **independent invariant checker** (raw aggregations, not the
reconciliation service) asserts:

* Σ debits = Σ credits, and Σ of all wallet balances = 0
* every snapshot equals its ledger
* sequences run 1..N with no gaps
* every COMPLETED transaction has exactly one balanced pair
* no user balance is negative
