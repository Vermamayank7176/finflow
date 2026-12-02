# Deployment & Operations

> FinFlow is a demonstration. These instructions describe how it **would** be operated; they
> do not make it fit to run a real financial service.

## Development / demo stack

```bash
docker compose up --build          # http://localhost:8080
./scripts/smoke-test.sh            # end-to-end check through Nginx, MongoDB, Kafka and Socket.IO
```

| Service | Image | Notes |
|---|---|---|
| `mongo` | `mongo:8.0` | single-node **replica set** `rs0`; the health check initiates it and reports healthy only when PRIMARY is writable; host port 27018 (connect with `directConnection=true`) |
| `redis` | `redis:7.4-alpine` | AOF persistence, LRU eviction, 128 MB |
| `kafka` | `apache/kafka:3.9.1` | KRaft mode (no ZooKeeper), auto-create disabled; the API creates topics at startup; host port 29092 |
| `backend` | built from `backend/Dockerfile` | runs the idempotent seed, then the API; non-root `node` user; tini as PID 1; `HEALTHCHECK` on `/health/ready` |
| `frontend` | built from `frontend/Dockerfile` | non-root `nginx-unprivileged`; serves the SPA and proxies `/api` and `/socket.io` (same origin, so cookies just work) |
| `prometheus` | `prom/prometheus` | optional profile `monitoring` |

Start order is enforced with `depends_on: condition: service_healthy`:
mongo, redis and kafka, then backend, then frontend.

### Useful commands

```bash
docker compose logs -f backend                 # structured JSON logs (requestId / correlationId on every line)
docker compose exec backend node dist/scripts/run-reconciliation.js
docker compose --profile monitoring up -d prometheus
docker compose down            # stop, keeping data
docker compose down -v         # stop and DELETE all data volumes
```

## Production

```bash
./scripts/generate-secrets.sh > .env.production     # then edit PUBLIC_ORIGIN / SEED_ADMIN_EMAIL
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production up -d --build
```

`docker-compose.prod.yml` changes:

* `NODE_ENV=production`. The API **refuses to start** with a weak or development JWT secret
  or with `COOKIE_SECURE=false`.
* Required secrets via `${VAR:?}`: JWT secret, Redis password, metrics token, admin
  credentials and public origin. Rendering fails without them, and CI asserts this.
* No published ports for MongoDB, Redis, Kafka or the API; only the frontend proxy is exposed.
* Redis requires a password; self-service simulated deposits and demo data are disabled;
  Swagger UI is disabled.
* Read-only root filesystems, `no-new-privileges`, memory and CPU limits, `restart: always`.
* **TLS is required** in front of the frontend (load balancer, ingress or a TLS-terminating
  Nginx), because cookies are `Secure`.

### Recommended production topology

```
            ┌──────────── TLS load balancer ────────────┐
            │                                            │
     frontend (Nginx) × 2                        backend (API) × N  ── PROCESS_ROLES=api
            │                                            │
            └──────────── /api, /socket.io ──────────────┘
                                                         │
                       workers × 2  PROCESS_ROLES=outbox,consumers,jobs
                                                         │
     MongoDB replica set (3 nodes, majority writes) · Redis (managed / Sentinel) · Kafka (3 brokers, RF=3, min.insync=2)
```

* `PROCESS_ROLES` (`api`, `outbox`, `consumers`, `jobs`) lets the same image run as a pure API
  node or a pure worker. All four are on by default.
* Every role is safe with multiple replicas:
  * API instances are stateless: sessions are in MongoDB, rate limits in Redis, and sockets fan
    out through the Redis adapter.
  * Outbox workers claim events with leases and tokens.
  * Kafka consumer groups split partitions between members.
  * Jobs are lease-locked in MongoDB.
* Kafka: set `KAFKA_REPLICATION_FACTOR=3` and provision topics through infrastructure tooling
  (`KAFKA_ENSURE_TOPICS=false`).
* MongoDB: enable authentication and TLS. Give the application user insert/find-only privileges
  on `ledger_entries` and `audit_logs`.

## Configuration reference (backend)

| Variable | Default | Purpose |
|---|---|---|
| `MONGO_URI` | — (required) | must point to a **replica set** (startup verifies `hello.setName`) |
| `REDIS_URL`, `REDIS_ENABLED` | `redis://localhost:6379`, `true` | cache, rate limits, socket adapter (optional dependency) |
| `EVENT_BUS_TRANSPORT` | `kafka` | `kafka` or `memory` |
| `KAFKA_BROKERS`, `KAFKA_ENSURE_TOPICS`, `KAFKA_TOPIC_PARTITIONS`, `KAFKA_REPLICATION_FACTOR` | `localhost:9092`, `true`, `3`, `1` | event transport |
| `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL_SECONDS` | — , `900` | access tokens |
| `REFRESH_TOKEN_TTL_DAYS`, `REFRESH_REUSE_GRACE_SECONDS` | `7`, `15` | sessions |
| `COOKIE_SECURE`, `COOKIE_DOMAIN`, `CORS_ORIGINS` | `false`, —, `http://localhost:5173` | browser security |
| `RATE_LIMIT_*`, `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCKOUT_MINUTES` | see SECURITY.md | abuse controls |
| `SUPPORTED_CURRENCIES`, `DEFAULT_CURRENCY` | `INR,USD`, `INR` | wallets |
| `SIMULATION_SELF_DEPOSIT_ENABLED`, `SIMULATION_MAX_SELF_DEPOSIT_MINOR` | `false`, `1000000` | demo funding |
| `IDEMPOTENCY_TTL_HOURS`, `IDEMPOTENCY_LOCK_SECONDS` | `24`, `30` | idempotency |
| `OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_MAX_ATTEMPTS`, `OUTBOX_LEASE_SECONDS` | `1000`, `100`, `10`, `30` | outbox |
| `JOBS_ENABLED`, `RECONCILIATION_INTERVAL_MINUTES`, `STALE_TRANSACTION_MINUTES` | `true`, `60`, `15` | background jobs |
| `PROCESS_ROLES` | `api,outbox,consumers,jobs` | role splitting |
| `METRICS_TOKEN`, `SWAGGER_ENABLED`, `LOG_LEVEL`, `LOG_PRETTY` | —, `true`, `info`, `false` | operations |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_DEMO_DATA` | — | idempotent bootstrap |

## Observability

* **Logs:** pino JSON with `requestId`, `correlationId` and `userId` on every line (through
  AsyncLocalStorage) and sensitive fields redacted. Kafka consumers and jobs run under their
  own correlation context.
* **Metrics** (`/metrics`, Prometheus): HTTP count, latency histogram, errors by code, money
  movements by type and status, failures by code, volume, DB transaction retries,
  idempotency outcomes, outbox backlog, oldest pending, publish failures, consumer events and
  lag, cache hit/miss/error, dependency up/down, risk flags, reconciliation discrepancies, job
  runs, socket connections, auth events, and default Node.js process metrics.
* **Health:** `/health/live` (process only), `/health/ready` (503 during shutdown or when
  MongoDB is down; Redis and Kafka down means *degraded* but still ready), `/health`
  (per-component detail). Admin → System adds outbox state, consumer lag, job status and
  process statistics.

Suggested alerts: `finflow_reconciliation_discrepancies > 0`;
`finflow_outbox_oldest_pending_seconds > 300`; `finflow_outbox_backlog{status="FAILED"} > 0`;
`rate(finflow_db_transaction_retries_total[5m])` spikes; `finflow_dependency_up == 0`;
p95 `finflow_http_request_duration_seconds` above SLO; `finflow_kafka_consumer_lag` growing.

## Graceful shutdown

On SIGTERM (tini forwards it):

1. Readiness flips to 503, so the load balancer drains.
2. The HTTP server stops accepting connections.
3. Socket.IO closes.
4. Jobs stop (in-flight runs finish).
5. The outbox worker finishes its batch.
6. Kafka consumers and the producer disconnect.
7. Redis, then MongoDB, close.

A 25-second hard timeout forces exit. Verified in Docker (`docker compose stop backend`).

## Backup & recovery

* **MongoDB** is the only system of record. Use continuous backup with point-in-time recovery
  (managed service), or `mongodump --oplog` from a secondary plus filesystem snapshots.
* After any restore: freeze transfers (scale the API to 0 or freeze wallets), run a **full
  reconciliation**, investigate discrepancies, resync snapshots if needed (audited), then
  re-enable.
* **Kafka** and **Redis** need no backup for correctness. Unpublished events live in the
  MongoDB outbox; caches rebuild themselves. A lost consumer offset only causes redelivery,
  which idempotent consumers absorb.
* Losing `idempotency_records` would allow a very old retry to execute again. The
  `{initiatedByUserId, idempotencyKey}` unique index on transactions still blocks it.

## Scaling and bottlenecks

| Bottleneck | Why | Mitigation |
|---|---|---|
| Hot wallets (a merchant receiving many payments) | concurrent transactions on one document conflict and retry | sub-wallets/sharded balances per merchant; queue-and-batch credits; the retry budget handles moderate contention (tested with 40 crossing and 15 fan-in transfers) |
| `EXTERNAL_SETTLEMENT` wallet | every simulated deposit and withdrawal touches it | several settlement sub-accounts, or no snapshot for system accounts (ledger-only) |
| Offset pagination | `skip` grows with page number | cursor pagination on `(createdAt, _id)` or per-wallet `sequence` |
| Full reconciliation | O(postings) | incremental checkpoints, run on secondaries, partition by wallet range |
| Single replica-set primary | all writes go to one node | vertical scaling first; shard by `walletId` (the ledger and wallets shard naturally) |
| Outbox polling | DB load at very high event rates | change streams to trigger the relay; larger batches; several workers |
