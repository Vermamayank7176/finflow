# Reconciliation

Reconciliation answers one question: **does every number we store agree with the immutable
ledger?** FinFlow keeps a balance *snapshot* on each wallet for fast reads, but the ledger is
the authoritative record. Reconciliation proves the two agree, and that every transaction is
internally consistent.

Code: `backend/src/modules/reconciliation/`.

## When it runs

| Trigger | How |
|---|---|
| Scheduled | Job `reconciliation`, every `RECONCILIATION_INTERVAL_MINUTES` (default 60, Docker 30). Lease-locked, so it runs once per interval across all instances. |
| Manual, full | Admin → Reconciliation → *Run full reconciliation* (`POST /admin/reconciliation/run`) |
| Manual, one wallet | `GET /admin/reconciliation/:walletId` |
| CLI | `npm run reconcile` (exit code 2 if discrepancies are found, which is useful in runbooks) |

## Consistent reads while traffic continues

All checks run in a MongoDB **snapshot session** (`startSession({ snapshot: true })`). Every
read observes the same cluster time. Without this, reading a wallet before a concurrent
transfer commits and its ledger afterwards would report false mismatches. This is tested:
running a full reconciliation **while** ten transfers commit still yields zero discrepancies.

## Checks

| # | Check | Discrepancy type | Severity |
|---|---|---|---|
| 1 | Snapshot balance = Σ credits − Σ debits of the wallet's postings | `BALANCE_MISMATCH` | CRITICAL |
| 2 | No user wallet is negative | `NEGATIVE_BALANCE` | CRITICAL |
| 3 | Postings have sequences exactly `1..entrySequence` | `SEQUENCE_MISMATCH` / `MISSING_LEDGER_ENTRIES` | CRITICAL |
| 4 | The latest posting's `balanceAfter` = snapshot | `LAST_BALANCE_AFTER_MISMATCH` | HIGH |
| 5 | Every COMPLETED transaction has exactly one DEBIT (from-wallet) and one CREDIT (to-wallet) of its amount | `MISSING_LEDGER_ENTRIES` / `UNBALANCED_TRANSACTION` / `DUPLICATE_LEDGER_ENTRY` / `LEDGER_WALLET_MISMATCH` | CRITICAL |
| 6 | Non-COMPLETED transactions have **no** postings | `INCONSISTENT_TRANSACTION_STATE` | CRITICAL |
| 7 | Every posting references an existing transaction and wallet | `ORPHAN_LEDGER_ENTRY` | CRITICAL |
| 8 | A refunded transfer points to a COMPLETED refund that points back | `REFUND_LINK_MISMATCH` | HIGH |
| 9 | No transaction is stuck in PROCESSING beyond the stale threshold | `STALE_TRANSACTION` | MEDIUM |
| 10 | *(full runs)* Global Σ debits = Σ credits, and wallet snapshots net to **0 per currency** | `GLOBAL_IMBALANCE` | CRITICAL |

Check 10 works because simulated deposits and withdrawals post against an
`EXTERNAL_SETTLEMENT` system wallet. Money never appears or vanishes; it only moves between
wallets, so the sum of all balances in a currency is always zero.

The heavy work runs inside the database: aggregation pipelines with `$group` per wallet, and a
`$lookup` from transactions to their postings with an `$expr` filter that returns **only**
inconsistent transactions.

## Reports

Each run persists a `reconciliation_reports` document (illustrative values):

```json
{
  "scope": "FULL", "trigger": "SCHEDULED", "status": "COMPLETED", "durationMs": 41,
  "summary": { "walletsChecked": 8, "transactionsChecked": 9, "ledgerEntriesChecked": 18,
               "totalDebits": 1534456, "totalCredits": 1534456, "netByCurrency": { "INR": 0, "USD": 0 },
               "discrepancyCount": 0, "byType": {} },
  "discrepancies": [], "discrepanciesTruncated": false
}
```

The discrepancy list is **bounded** (at most 500 are stored, with `discrepanciesTruncated`);
the count is always exact. Each run is audited (`RECONCILIATION_RUN`) and sets the
`finflow_reconciliation_discrepancies` gauge. The admin overview shows an alert when the latest
run is unhealthy.

## Controlled corrections

Reconciliation **never modifies financial data on its own**. Discrepancies are reported for
humans. The only automated correction is deliberately narrow.

### Snapshot resync (`POST /admin/reconciliation/:walletId/resync-snapshot`)

It re-derives a wallet's balance snapshot from its ledger, because the ledger is authoritative.

* Admin only; a **reason is required** and audited (`WALLET_SNAPSHOT_RESYNCED`, with before,
  after, difference and posting count).
* **Refused** with `RECONCILIATION_REQUIRED` if the postings are themselves inconsistent
  (non-contiguous sequences, a running balance that disagrees, or a negative derived balance
  for a user wallet). In that case the ledger needs human investigation.
* Refused if the snapshot already matches (`OPERATION_NOT_ALLOWED`).
* Executed in a transaction with compare-and-set on the wallet `version`; a concurrent change
  gives `CONCURRENT_MODIFICATION`.
* Ledger entries and transactions are **never** changed.

### Everything else (manual procedure)

| Discrepancy | Procedure |
|---|---|
| Missing, unbalanced or orphan postings | Freeze the affected wallets → investigate with the transaction investigation view and the audit trail → correct with **new compensating transactions** posted through the normal engine (never by editing or deleting entries) → re-run reconciliation |
| Inconsistent transaction state | Compare the audit trail and postings; record the outcome in an incident; correct the status via a reviewed database change with a written record |
| Stale PROCESSING | No action: the `stale-transaction-recovery` job cancels it after verifying no money moved |

## Demonstrated in tests

`tests/integration/reconciliation-jobs.test.ts` tampers with data **through the raw driver**,
bypassing every application guard, and asserts detection:

* `$inc` on a wallet balance → `BALANCE_MISMATCH` + `LAST_BALANCE_AFTER_MISMATCH` + `GLOBAL_IMBALANCE`. Resync fixes it; the next run is clean.
* A COMPLETED transaction flipped to FAILED → `INCONSISTENT_TRANSACTION_STATE`.
* An injected orphan posting → `ORPHAN_LEDGER_ENTRY` + `SEQUENCE_MISMATCH` + `BALANCE_MISMATCH`. Resync is **refused**.
* A stale PROCESSING transaction → `STALE_TRANSACTION`. The recovery job cancels it; the next run is clean.

## Scaling notes

A full scan is O(postings). For large ledgers:

* **Incremental reconciliation:** checkpoint per wallet (last verified `sequence` and running
  totals) and verify only new postings.
* Run the reconciliation against a **secondary or analytics node** (snapshot reads work there too).
* Partition the work by wallet-ID range across workers.
* Keep the global "net to zero" check cheap with per-currency running totals updated
  transactionally.
