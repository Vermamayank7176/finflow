# FinFlow — Project Progress

> Resume point for any new session. Update this file at the end of every phase.

## Current phase
**ALL PHASES COMPLETE** — see verification summary below

## Environment facts (this machine)
- Node v26.12.1, npm 11.20; Homebrew; local `mongod` 9.0.4 (not used by tests; tests download a pinned MongoDB via mongodb-memory-server)
- Docker Desktop 29.9 — CLI lives at `/Applications/Docker.app/Contents/Resources/bin` (not on PATH by default; prefix PATH)
- Docker VM: 4 GB RAM, 6 CPUs
- TypeScript pinned to 6.0.x because typescript-eslint supports < 6.1

## Key decisions
1. Modular monolith, 16 modules, index-only cross-module imports.
2. Money = JS integer minor units, validated `Number.isSafeInteger`; DB `$jsonSchema` validators as backstop.
3. Transfers: Transaction doc created `PROCESSING`, then one Mongo transaction does conditional debit/credit, daily-usage conditional upsert, status→COMPLETED, 2 ledger entries, outbox event, audit, idempotency→COMPLETED (fenced by lockToken).
4. System wallet `EXTERNAL_SETTLEMENT/<CUR>` is counterparty for simulated deposits/withdrawals → Σ all balances = 0.
5. Ledger: per-wallet `sequence` (unique `{walletId, sequence}`) + `balanceAfter`.
6. EventBus port with Kafka adapter (prod/docker) + in-memory adapter (tests/local).
7. Refresh token = `sid.secret`, HttpOnly cookie, rotation + reuse detection (15 s grace), CSRF double-submit for cookie endpoints.
8. Backend Jest (+@swc/jest), frontend Vitest + RTL.

## Phase checklist
- [x] Phase 1 — Architecture, folder structure, DB design (`documentation/ARCHITECTURE.md`, `documentation/DATABASE_DESIGN.md`)
- [x] Phase 2 — Project setup, TS, Docker, Mongo RS, Redis, Kafka (8 unit + 7 integration tests passing; compose infra healthy)
- [x] Phase 3 — Auth, authorization, users (14 unit + 34 integration tests passing)
- [x] Phase 4 — Wallets + ledger
- [x] Phase 5 — Transfer engine, transactions, concurrency (91 tests total incl. 8 concurrency)
- [x] Phase 6 — Idempotency, limits (risk flag consumer moved to Phase 7)
- [x] Phase 7 — Redis, Kafka, outbox (+ risk consumer, analytics consumer, job scheduler)
- [x] Phase 8 — Notifications (REST + Socket.IO), audit trail (118 tests passing)
- [x] Phase 9 — Admin, reconciliation, jobs, seed
- [x] Phase 10 — React frontend (public, user app, admin console; 37 Vitest tests incl. 22-route render against real API payloads)
- [x] Phase 11 — Test suites: backend 166 (unit/integration/security/concurrency, 84% stmts / 89% lines), frontend 15
- [x] Phase 12 — Docker ✔ (compose up --build, smoke test, WS via nginx, graceful shutdown, non-root), CI ✔ (defined + validated locally), docs ✔ (12 documents)

## Feature completion checklist (acceptance criteria)
- [x] Register / login
- [x] Auto wallet creation
- [x] Transfers
- [x] Atomic transfers
- [x] Concurrency-safe transfers
- [x] Idempotency
- [x] Balanced, immutable ledger
- [x] Reconcilable snapshots
- [x] Redis caching
- [x] Kafka event processing (verified live against docker Kafka: topics, consumer groups lag 0, notifications delivered)
- [x] Transactional outbox
- [x] Notifications
- [x] Admin operations
- [x] Audit logging
- [x] Reconciliation
- [x] Frontend integrated
- [x] AuthN / AuthZ
- [x] API docs
- [x] Unit tests pass
- [x] Integration tests pass
- [x] Concurrency tests pass
- [x] Docker environment starts
- [x] CI pipeline defined & validated locally (not executed on GitHub — no remote configured)
- [x] Documentation complete

## Gotchas discovered
- mongodb driver 7.9 loads `os` via dynamic `import()` → breaks under Jest CJS. Fixed by passing `runtimeAdapters: { os }` in `connectDatabase`.
- rate-limit-redis v6 creates script promises in `init()`; attach `.catch` after `init`.
- npm 11 blocks install scripts; all needed packages work from prebuilds (`allowScripts` deny-list in backend/package.json).
- Jest per-project `testTimeout` ignored → `tests/helpers/integration.setup.ts` calls `jest.setTimeout(60000)`.
- Integration tests need Redis: `docker compose up -d redis`.

## Verification summary (2026-12-01)
- Backend: lint ✔, typecheck ✔, build ✔, **174/174 tests** (27 unit + 147 integration/security/concurrency on a real replica set + Redis); coverage 84% statements / 89% lines.
- Frontend: lint ✔, typecheck ✔, build ✔ (vendor-split), **37/37 tests**.
- Docker: `docker compose up --build` → all 5 services healthy; `scripts/smoke-test.sh` passes (Nginx → API → Mongo txn → outbox → Kafka → consumer → notification); WebSocket push via Nginx ✔; graceful shutdown in container ✔; non-root containers ✔; prod overlay refuses to render without secrets ✔.
- CI: `.github/workflows/ci.yml` (backend / frontend / docker jobs) — YAML + every command validated locally; **not yet run on GitHub** (no remote).

## Change log
- 2026-12-02: GET /api/v1 index route. Free single-service hosting: root `Dockerfile` builds one image where the API also serves the SPA (`STATIC_DIR`), so SameSite=Strict cookies work; run with `EVENT_BUS_TRANSPORT=memory`, `REDIS_ENABLED=false`, MongoDB Atlas M0 (DB user needs Atlas admin for collMod validators). Verified locally in production mode (pages, assets, login, wallet, socket.io); 176/176 backend tests.
- 2026-12-01 (session 2): added SUPER_ADMIN role (role management, global limits, financial corrections, admin suspension are super-admin-only); 8 new tests; seed + compose + CI updated; verified live in Docker.

## Known limitations / possible next steps
- Not interactively clicked through in a real browser in this session (covered by page-render tests against live payloads + E2E API smoke). A Playwright E2E suite would be the next addition.
- MongoDB auth/TLS and least-privilege DB roles are documented for production but not enabled in the demo compose.
- Offset pagination; incremental reconciliation and cursor pagination documented as scaling steps.
- KafkaJS is in maintenance mode upstream (isolated behind the EventBus port).
