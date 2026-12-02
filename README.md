# FinFlow — Distributed Payment & Wallet Platform

> **Every amount in FinFlow is simulated.** It is an engineering demonstration. It never
> connects to a bank, card network or payment gateway, and it makes no claim of regulatory
> compliance or fitness to run a real financial service.

## Live demo

| What | Link |
|---|---|
| Web app | https://finflow-rps3.onrender.com |
| API docs (Swagger) | https://finflow-rps3.onrender.com/api/docs |
| Health check | https://finflow-rps3.onrender.com/health |

Demo login: `aarav@finflow.local` / `Demo#Passw0rd` (simulated money only).

The demo runs on free hosting (Render + MongoDB Atlas). It sleeps after 15 minutes without
visitors, so the first visit can take about a minute to load. To stay within the free tier it
runs without Kafka and Redis, using an in-process event bus instead. The full stack runs
locally with Docker (see below).

FinFlow is a MERN-stack wallet platform built to show **financial correctness under real-world
conditions**: atomic transfers, double-entry accounting, idempotent APIs, concurrency control,
a transactional outbox to Kafka, real-time notifications, risk flags, reconciliation and a full
admin console.

```
React SPA ──► Nginx ──► Express API (modular monolith) ──► MongoDB replica set  (source of truth)
                │              │   ├─ Redis   (cache · rate limits · Socket.IO adapter)
                │              │   └─ outbox ─► Kafka ─► consumers (notifications · risk · analytics)
                └── Socket.IO ◄┘
```

## Quick start (Docker)

```bash
docker compose up --build
```

| What | URL |
|---|---|
| Web app | http://localhost:8080 |
| API | http://localhost:4000/api/v1 |
| Swagger / OpenAPI | http://localhost:4000/api/docs |
| Health / metrics | http://localhost:4000/health · http://localhost:4000/metrics |

The development stack seeds itself with demo data on first start. These credentials are
**development only**; production refuses them.

| Role | Email | Password |
|---|---|---|
| Super Admin | `superadmin@finflow.local` | `DevOnly#Super2026` |
| Admin | `admin@finflow.local` | `DevOnly#Admin2026` |
| User | `aarav@finflow.local`, `diya@finflow.local`, `kabir@finflow.local` | `Demo#Passw0rd` |

Then run the end-to-end smoke test. It covers Nginx → API → MongoDB transaction → outbox →
Kafka → consumer → notification:

```bash
./scripts/smoke-test.sh
```

Optional Prometheus: `docker compose --profile monitoring up -d prometheus` (port 9090).

## Local development (without Docker images)

Prerequisites: Node ≥ 22.12 and Docker (for MongoDB, Redis and Kafka).

```bash
docker compose up -d mongo redis kafka              # infrastructure only
cd backend  && cp .env.example .env && npm ci && npm run seed && npm run dev   # API on :4000
cd frontend && npm ci && npm run dev                                           # SPA on :5173 (proxies /api)
```

## Tests

```bash
cd backend  && npm test        # 174 tests: unit, integration, security, concurrency (needs Redis: docker compose up -d redis)
cd frontend && npm test        # 37 tests: Vitest + RTL, incl. every page rendered against REAL captured API payloads
```

Integration tests run against a **real MongoDB replica set** (mongodb-memory-server) and real
Redis. Multi-document transactions are never mocked. See [TESTING.md](documentation/TESTING.md).

## What to look at

| Topic | Where |
|---|---|
| Transfer engine (atomicity, lock ordering, retries) | `backend/src/modules/transfers/money-movement.engine.ts` |
| Conditional atomic debit / credit | `backend/src/modules/wallets/wallet.repository.ts` |
| Double-entry posting with invariant checks | `backend/src/modules/ledger/ledger.service.ts` |
| Idempotency (claim / replay / lease takeover / fencing) | `backend/src/modules/idempotency/idempotency.service.ts` |
| Transactional outbox and worker | `backend/src/modules/outbox/` |
| Idempotent Kafka consumers, retries, DLQ | `backend/src/modules/events/` |
| Reconciliation (snapshot-consistent) | `backend/src/modules/reconciliation/` |
| Concurrency tests | `backend/tests/concurrency/transfers.concurrency.test.ts` |
| Send-money UX (safe retries with the same key) | `frontend/src/pages/app/send-money.tsx` |

## Documentation

| Document | Contents |
|---|---|
| [ARCHITECTURE.md](documentation/ARCHITECTURE.md) | System design, modules, decisions and trade-offs |
| [DATABASE_DESIGN.md](documentation/DATABASE_DESIGN.md) | Collections, indexes, validators, backup |
| [API_DOCUMENTATION.md](documentation/API_DOCUMENTATION.md) | Endpoints, envelopes, error codes, examples |
| [TRANSACTION_FLOW.md](documentation/TRANSACTION_FLOW.md) | Step-by-step money movement, failure paths |
| [CONCURRENCY.md](documentation/CONCURRENCY.md) | Race conditions and how each is prevented |
| [KAFKA_AND_OUTBOX.md](documentation/KAFKA_AND_OUTBOX.md) | Dual-write problem, outbox, consumers |
| [RECONCILIATION.md](documentation/RECONCILIATION.md) | Checks, reports, controlled corrections |
| [SECURITY.md](documentation/SECURITY.md) | Threat model and controls |
| [DEPLOYMENT.md](documentation/DEPLOYMENT.md) | Docker, production, scaling, operations |
| [TESTING.md](documentation/TESTING.md) | Strategy, suites, how to run |
| [INTERVIEW_GUIDE.md](documentation/INTERVIEW_GUIDE.md) | How to present the project, plus 50 Q&As |
| [PROJECT_PROGRESS.md](PROJECT_PROGRESS.md) | Build log and acceptance checklist |

## Tech stack

**Backend:** Node.js, Express 5, TypeScript 6, MongoDB 8 (replica set) with Mongoose 9, Redis
(ioredis), Apache Kafka 3.9 (KafkaJS), Socket.IO, JWT, bcrypt, Zod, pino, prom-client,
Swagger UI.

**Frontend:** React 19, Vite 8, TypeScript, Tailwind CSS 4, React Router 8, TanStack Query,
React Hook Form, Zod, Recharts, Lucide and the Socket.IO client.

**Quality and operations:** Jest and Supertest, Vitest and Testing Library, ESLint, Docker
(multi-stage, non-root), Nginx and GitHub Actions.
