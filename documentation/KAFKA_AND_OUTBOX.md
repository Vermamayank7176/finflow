# Kafka & the Transactional Outbox

## The dual-write problem

After a transfer commits, other parts of the system must hear about it: notifications, risk
scoring and analytics. The naive code does two writes:

```js
await mongoTransaction.commit();     // write #1
await kafka.send(TRANSFER_COMPLETED); // write #2
```

| Failure | Outcome |
|---|---|
| Crash between #1 and #2 | Money moved, but nobody is ever told (lost event) |
| #2 first, then #1 fails | The world is told about a transfer that never happened (phantom event) |
| Wrap both in "a transaction" | Impossible: MongoDB and Kafka do not share a transaction coordinator |

## The fix: one write, then relay

The event is written as a **row in MongoDB in the same transaction** as the business change
(`outbox_events`). A worker relays committed rows to Kafka afterwards.

```mermaid
sequenceDiagram
  participant S as Transfer service
  participant DB as MongoDB
  participant W as Outbox worker
  participant K as Kafka
  participant C as Consumer
  S->>DB: BEGIN; debit; credit; ledger; INSERT outbox_events(PENDING); COMMIT
  W->>DB: claim due events (status → PROCESSING, lockToken, lease)
  W->>K: sendBatch (idempotent producer, acks=all)
  W->>DB: status → PUBLISHED (+ TTL 7 days)
  K->>C: deliver (at least once)
  C->>DB: BEGIN; INSERT processed_events(group,eventId); side effects; COMMIT
```

The event exists **if and only if** the business change committed. Kafka can be down for hours
without affecting money movement: events simply wait.

Code: `backend/src/modules/outbox/outbox.writer.ts` (enqueue inside the caller's session) and
`backend/src/modules/outbox/outbox.worker.ts`.

## Outbox worker

| Concern | Implementation |
|---|---|
| Polling | Every 1 s, plus an in-process **nudge** after each commit, so events usually leave within milliseconds |
| Safe claiming across instances | Select up to N due IDs, then `updateMany({_id ∈ ids, <still claimable>}, {PROCESSING, lockToken: uuid, lockedUntil})`, then read back `{lockToken}`. Each document is taken by at most one worker. Tested with two workers draining in parallel (no duplicate publishes). |
| Crashed worker | Events stuck in `PROCESSING` become claimable again when `lockedUntil` passes |
| Publish | Grouped `sendBatch` per topic; key = wallet/user ID (per-entity ordering within a partition) |
| Mark | `updateMany({_id ∈ published, lockToken}, {PUBLISHED, publishedAt, expireAt: +7d})` |
| Message errors | `attempts++`, `lastError`, exponential backoff (2 s, 4 s, 8 s … ≤ 5 min). After `OUTBOX_MAX_ATTEMPTS` the event becomes `FAILED`: alerted, visible in the admin console, and **requeueable** (audited) |
| Broker outages | Not the event's fault. When the producer is disconnected the worker does not claim at all. Connectivity errors (`KafkaJSConnectionError`, timeouts and similar) retry every 5 s **without consuming attempts**, so an outage can never turn events into `FAILED`. |
| Observability | `finflow_outbox_backlog{status}`, `finflow_outbox_oldest_pending_seconds`, published and failure counters; `/health` reports `degraded` if any event is FAILED or the oldest pending event is older than 5 minutes |
| Cleanup | TTL index on `expireAt` (published events kept 7 days) |

**Delivery guarantee: at least once.** A crash after publishing but before marking re-publishes
the batch. That is acceptable because consumers are idempotent.

**Ordering:** events for one wallet share a partition key, so they are ordered within Kafka.
Retries after a publish failure can reorder events relative to newer ones. Consumers in
FinFlow are written to be order-independent: notifications are per event, risk rules query the
database, and analytics only invalidates caches.

## Topics

| Event | Topic | Producer |
|---|---|---|
| USER_REGISTERED | `finflow.user.registered` | auth (registration transaction) |
| WALLET_CREATED | `finflow.wallet.created` | auth (registration transaction) |
| TRANSFER_COMPLETED / TRANSFER_FAILED | `finflow.transfer.completed` / `.failed` | money-movement engine |
| REFUND_COMPLETED | `finflow.refund.completed` | engine |
| DEPOSIT_COMPLETED / WITHDRAWAL_COMPLETED | `finflow.deposit.completed` / `finflow.withdrawal.completed` | engine |
| WALLET_FROZEN / WALLET_UNFROZEN | `finflow.wallet.frozen` / `.unfrozen` | wallet admin |
| USER_STATUS_CHANGED | `finflow.user.status-changed` | user admin |
| SECURITY_ALERT | `finflow.security.alert` | auth (lockout, token reuse, password change, logout-all) |
| SUSPICIOUS_ACTIVITY_DETECTED | `finflow.risk.suspicious-activity` | risk consumer (itself via the outbox) |
| dead letters | `finflow.dlq.<group>` | consumers |

The API creates topics at startup when `KAFKA_ENSURE_TOPICS=true`, with 3 partitions,
replication factor from the environment and 7-day retention. In production, topics would
normally be provisioned by infrastructure tooling, so this flag would be set to `false`.

### Envelope

```json
{
  "eventId": "0f5c…", "eventType": "TRANSFER_COMPLETED", "eventVersion": 1,
  "occurredAt": "2026-12-01T14:05:11.233Z", "aggregateType": "transaction", "aggregateId": "6b0e…",
  "correlationId": "<from the originating HTTP request>", "causationId": null, "producer": "finflow-api",
  "payload": { "transactionId": "…", "reference": "FF-…", "amount": 25050, "currency": "INR", "fromUserId": "…", "toUserId": "…" }
}
```

Amounts travel as integer minor units. `correlationId` links the HTTP request, the logs, the
event and the consumer's logs.

## Consumers

| Group | Subscribes to | Does |
|---|---|---|
| `finflow-notifications` | money events, wallet/user status, security alerts, registration | persists notifications, then pushes `notification:new` and `wallet:updated` over Socket.IO |
| `finflow-risk` | TRANSFER_COMPLETED, TRANSFER_FAILED | evaluates the simulated risk rules; persists flags and `SUSPICIOUS_ACTIVITY_DETECTED` (via the outbox) atomically; pushes `risk:flag` to admins |
| `finflow-analytics` | money events, registration, risk, wallet status | invalidates cached dashboards of the affected users and of the admin overview |

### Idempotent consumers

```ts
runInTransaction(async (session) => {
  if (await ProcessedEvent.exists({ consumerGroup, eventId }).session(session)) return 'duplicate';
  await ProcessedEvent.create([{ consumerGroup, eventId }], { session });   // unique {consumerGroup, eventId}
  after = await handler(event, session);                                    // side effects in the SAME transaction
});
await after?.();   // non-transactional effects (socket push, cache delete) only after commit
```

The marker and the side effects commit together, so a redelivered event is skipped. This turns
at-least-once delivery into **effectively-once processing**. Notifications additionally have a
unique `{userId, sourceEventId, type}` backstop. Tested by redelivering the same message and by
re-publishing outbox rows: no duplicate notifications.

### Retries and dead-letter topics

* Each message is attempted up to **3 times** in-process, with exponential backoff.
* After that it is produced to `finflow.dlq.<group>` with headers `x-original-topic`,
  `x-consumer-group`, `x-error`, `x-attempts` and `x-failed-at`, and the offset is committed.
  One poison message therefore cannot block its partition.
* Unparseable messages (invalid JSON or envelope) go straight to the DLQ.
* If writing to the DLQ itself fails, the handler throws, the offset is **not** committed, and
  Kafka redelivers.

### Consumer lag

`consumerLag()` compares each group's committed offsets with the topic high watermarks every
30 s. It exports `finflow_kafka_consumer_lag{group,topic}` and shows the values in
**Admin → System**.

## Transport abstraction

`EventBus` is a port with two adapters:

| Adapter | Used by | Behaviour |
|---|---|---|
| `KafkaEventBus` (KafkaJS) | Docker / production | real brokers; background connect with retries |
| `MemoryEventBus` | tests, Kafka-less local runs | same consumer runner (idempotency, retries, DLQ list); `publish()` awaits consumers, so tests are deterministic |

Kafka itself is verified end to end by `scripts/smoke-test.sh` against `docker compose`, and was
checked manually: topics created, consumer-group lag 0, notifications delivered. KafkaJS is in
maintenance mode upstream. Keeping it behind this port means it can be swapped (for example for
`@confluentinc/kafka-javascript`) without touching domain code.

## Known warnings

* KafkaJS logs `Limiting retries for the idempotent producer may invalidate EoS guarantees`.
  This is intentional: delivery retries are owned by the outbox, and consumers are idempotent.
* On Node ≥ 23, KafkaJS can emit `TimeoutNegativeWarning` from an internal timer calculation.
  It is a warning, not an error, and is harmless.
