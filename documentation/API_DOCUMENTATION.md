# FinFlow — API Documentation

The interactive OpenAPI 3.1 reference is served by the running API:

* Swagger UI: `http://localhost:4000/api/docs`
* Raw document: `http://localhost:4000/api/docs/openapi.json`

The OpenAPI document is generated from the **same Zod schemas** the routes use for
validation, so it cannot drift from behaviour. The tables below are generated from the same
route registry.

> All money is simulated.

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` (versioned) |
| Format | JSON in, JSON out. Bodies over 100 KB are rejected with `413 PAYLOAD_TOO_LARGE`. |
| Money | `{"amount": 25050, "currency": "INR"}`. `amount` is an **integer in minor units** (25050 = ₹250.50). Decimals, strings, zero and negatives are rejected with `INVALID_AMOUNT`. |
| Currencies | `INR`, `USD`. Anything else is rejected with `INVALID_CURRENCY`; cross-currency transfers fail with `CURRENCY_MISMATCH`. |
| Pagination | `?page=1&limit=20` (max 100). The response includes `meta.pagination = {page, limit, total, totalPages}`. |
| Sorting | `?sortBy=createdAt\|amount&sortOrder=asc\|desc`, from a whitelist of fields. |
| Tracing | Every response has `X-Request-Id` and `X-Correlation-Id`. Send your own `X-Correlation-Id` to trace a flow end to end; it is propagated into Kafka events. |
| Rate limits | `RateLimit` / `RateLimit-Policy` headers (IETF draft-8). Exceeding a limit returns `429 RATE_LIMITED`. |

### Response envelope

```json
{ "success": true, "data": { }, "meta": { "pagination": { "page": 1, "limit": 20, "total": 42, "totalPages": 3 } }, "requestId": "…" }
```

```json
{ "success": false, "error": { "code": "INSUFFICIENT_BALANCE", "message": "Insufficient balance for this transaction", "details": { "available": 1000, "requested": 5000 } }, "requestId": "…" }
```

Clients branch on `error.code`, never on `message`. Internal errors return
`INTERNAL_SERVER_ERROR` with no stack trace. Quote the `requestId` when reporting a problem.

## Authentication

1. `POST /auth/register` or `POST /auth/login` returns `accessToken` in the body (JWT,
   15 minutes). It also sets two cookies:
   * `ff_rt`: refresh token, `HttpOnly; SameSite=Strict; Path=/api/v1/auth` (and `Secure` in production)
   * `ff_csrf`: CSRF token, readable by JavaScript
2. Send `Authorization: Bearer <accessToken>` on API calls. Keep the token in memory, never in `localStorage`.
3. When you get `401 TOKEN_EXPIRED`, call `POST /auth/refresh` with the cookie and the header
   `X-CSRF-Token: <value of ff_csrf>`. Every refresh **rotates** the refresh token.
   * `409 REFRESH_TOKEN_RACE` means another tab rotated it a moment ago. Retry once; the
     browser already holds the new cookie.
   * `401 REFRESH_TOKEN_REUSED` means an old token was replayed. The whole session is revoked
     as possible theft, and the user must sign in again.
4. `POST /auth/logout-all` revokes every session and invalidates every outstanding access
   token immediately.

## Idempotency (money-moving endpoints)

Every endpoint marked **Idempotency-Key** below requires the header
`Idempotency-Key: <8–128 chars of [A-Za-z0-9_-]>`. Generate one key per logical operation
(a UUID is ideal) and **reuse it for retries of that operation**.

| Situation | Response |
|---|---|
| First request | Executed normally (`201`) |
| Same key and same body, already finished | The **original** response replayed, with header `Idempotent-Replayed: true` (this includes stored failures) |
| Same key, different body | `422 IDEMPOTENCY_KEY_CONFLICT` |
| Same key while the first request is still running | `409 DUPLICATE_REQUEST`: retry shortly |
| Original request crashed mid-way | The retry takes over and completes the **same** transaction exactly once |

Keys are scoped per user and kept for 24 hours.

## Examples

```bash
API=http://localhost:4000/api/v1

# Register (the wallet is created automatically)
curl -s -c jar -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"fullName":"Asha Rao","email":"asha@example.com","password":"Str0ng#Passw0rd","confirmPassword":"Str0ng#Passw0rd"}'

TOKEN=$(curl -s -c jar -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"aarav@finflow.local","password":"Demo#Passw0rd"}' | jq -r .data.accessToken)

# Transfer ₹250.50 — retry with the same key as often as you like
curl -s -X POST $API/transfers -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 5d2c1f0e-7a1b-4c39-9f0e-2d3c4b5a6978' \
  -d '{"recipientEmail":"diya@finflow.local","amount":25050,"currency":"INR","description":"Dinner"}'

# Refresh (cookie + CSRF double submit)
curl -s -b jar -c jar -X POST $API/auth/refresh -H "X-CSRF-Token: $(awk '/ff_csrf/{print $7}' jar)"
```

Example transfer response (`201`):

```json
{
  "success": true,
  "data": {
    "id": "6b0ed6c06c9aecff8b83429d", "reference": "FF-20261201-X37VR3WD", "type": "TRANSFER", "status": "COMPLETED",
    "simulated": false, "amount": 25050, "amountFormatted": "₹250.50", "currency": "INR", "direction": "DEBIT",
    "counterparty": { "walletId": "6b0e…", "name": "Diya Patel" },
    "from": { "walletId": "6b0e…", "name": "Aarav Sharma" }, "to": { "walletId": "6b0e…", "name": "Diya Patel" },
    "description": "Dinner", "failureCode": null, "failureReason": null, "relatedTransactionId": null,
    "refundTransactionId": null, "refundedAt": null,
    "createdAt": "2026-12-01T14:05:11.201Z", "completedAt": "2026-12-01T14:05:11.233Z", "failedAt": null
  },
  "requestId": "…"
}
```

## Real-time (Socket.IO)

Connect to path `/socket.io` with `auth: { token: <accessToken> }`. Each socket joins only
its own user room; admins also join `admins`.

| Event | Payload | Meaning |
|---|---|---|
| `connected` | `{userId, recovered}` | Handshake accepted |
| `notification:new` | Notification | A new persisted notification (it is also in `GET /notifications`) |
| `wallet:updated` | `{transactionId, eventType}` | A balance changed; refetch it from the API |
| `risk:flag` | RiskFlag | (admins) a new risk flag was raised |
| `risk:escalation` | `{users}` | (admins) users with three or more open HIGH flags |

Socket events are hints. The REST API is always the source of truth.

## Endpoints

### Auth

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/v1/auth/register` | Public | Register a user (wallet is created automatically) |
| `POST` | `/api/v1/auth/login` | Public | Log in with email and password |
| `POST` | `/api/v1/auth/refresh` | Cookie + CSRF | Rotate the refresh token and obtain a new access token |
| `POST` | `/api/v1/auth/logout` | Cookie + CSRF | Log out this device (idempotent) |
| `POST` | `/api/v1/auth/logout-all` | Bearer | Log out from all devices (revokes every session and invalidates all access tokens) |
| `GET` | `/api/v1/auth/me` | Bearer | Current user and wallet |
| `GET` | `/api/v1/auth/sessions` | Bearer | List active sessions (devices) |
| `DELETE` | `/api/v1/auth/sessions/:sessionId` | Bearer | Revoke one of my sessions |

### Users

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/users/profile` | Bearer | Get my profile (cached) |
| `PATCH` | `/api/v1/users/profile` | Bearer | Update my profile |
| `PATCH` | `/api/v1/users/change-password` | Bearer | Change password (revokes other sessions, returns a new access token) |
| `GET` | `/api/v1/users/recipients/lookup` | Bearer | Find an active recipient by email (masked response) |

### Wallet

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/wallet/` | Bearer | My wallet |
| `GET` | `/api/v1/wallet/balance` | Bearer | My balance (always read from the database, never cached) |
| `GET` | `/api/v1/wallet/summary` | Bearer | Wallet summary with ledger proof, daily usage and limits |
| `GET` | `/api/v1/wallet/ledger` | Bearer | My immutable ledger entries |
| `GET` | `/api/v1/wallet/transactions` | Bearer | All my wallet transactions (paginated, filterable, searchable) |
| `POST` | `/api/v1/wallet/deposit-simulation` | Bearer · Idempotency-Key | SIMULATED deposit into my wallet (demo environments only) |
| `POST` | `/api/v1/wallet/withdrawal-simulation` | Bearer · Idempotency-Key | SIMULATED withdrawal from my wallet |

### Transfers

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/v1/transfers/` | Bearer · Idempotency-Key | Send money to another user (atomic, idempotent) |
| `GET` | `/api/v1/transfers/` | Bearer | My transfers and refunds (paginated, filterable) |
| `GET` | `/api/v1/transfers/recipients/recent` | Bearer | Recent recipients for quick transfer |
| `GET` | `/api/v1/transfers/:transactionId` | Bearer | Transaction detail (participants only) |
| `GET` | `/api/v1/transfers/:transactionId/status` | Bearer | Transaction status |
| `POST` | `/api/v1/transfers/:transactionId/refund-simulation` | Bearer · Idempotency-Key | SIMULATED refund of a completed transfer (recipient or admin) |

### Notifications

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/notifications/` | Bearer | My notifications (paginated, filter by read status) |
| `GET` | `/api/v1/notifications/unread-count` | Bearer | Unread notification count |
| `PATCH` | `/api/v1/notifications/read-all` | Bearer | Mark all my notifications as read |
| `PATCH` | `/api/v1/notifications/:notificationId/read` | Bearer | Mark one notification as read |

### Analytics

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/analytics/dashboard` | Bearer | My dashboard: live balance + cached incoming/outgoing totals, 30-day activity, recent transactions |

### Admin

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/dashboard` | Bearer · ADMIN or SUPER_ADMIN | Platform overview (cached 30 s) |
| `GET` | `/api/v1/admin/analytics` | Bearer · ADMIN or SUPER_ADMIN | Daily series: volume, success vs failed, user growth, risk flags |

### Admin · Users

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/users` | Bearer · ADMIN or SUPER_ADMIN | Search and filter users |
| `GET` | `/api/v1/admin/users/:userId` | Bearer · ADMIN or SUPER_ADMIN | User detail: wallet, limits, sessions, risk flags, recent activity |
| `PATCH` | `/api/v1/admin/users/:userId/status` | Bearer · ADMIN or SUPER_ADMIN | Suspend / reactivate / close a user (revokes sessions) |
| `PATCH` | `/api/v1/admin/users/:userId/role` | Bearer · SUPER_ADMIN only | SUPER ADMIN: promote a user to ADMIN or demote an admin to USER |
| `PATCH` | `/api/v1/admin/users/:userId/limits` | Bearer · ADMIN or SUPER_ADMIN | Set or clear per-user transfer limits |

### Admin · Wallets

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/wallets` | Bearer · ADMIN or SUPER_ADMIN | List user wallets with owners |
| `PATCH` | `/api/v1/admin/wallets/:walletId/freeze` | Bearer · ADMIN or SUPER_ADMIN | Freeze a wallet (blocks sending and receiving) |
| `PATCH` | `/api/v1/admin/wallets/:walletId/unfreeze` | Bearer · ADMIN or SUPER_ADMIN | Unfreeze a wallet |
| `POST` | `/api/v1/admin/wallets/:walletId/deposit-simulation` | Bearer · ADMIN or SUPER_ADMIN · Idempotency-Key | SIMULATED deposit into any user wallet (authorised administrative workflow) |

### Admin · Transactions

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/transactions` | Bearer · ADMIN or SUPER_ADMIN | System-wide transactions (filter, search, sort, paginate) |
| `GET` | `/api/v1/admin/transactions/:transactionId` | Bearer · ADMIN or SUPER_ADMIN | Transaction investigation view (ledger, related, risk, audit) |
| `POST` | `/api/v1/admin/transactions/:transactionId/refund-simulation` | Bearer · ADMIN or SUPER_ADMIN · Idempotency-Key | SIMULATED refund of a transfer, initiated by an administrator |

### Admin · Ledger

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/ledger` | Bearer · ADMIN or SUPER_ADMIN | Ledger viewer (immutable postings) |

### Admin · Audit

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/audit-logs` | Bearer · ADMIN or SUPER_ADMIN | Immutable audit trail |

### Admin · Risk

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/suspicious-activity` | Bearer · ADMIN or SUPER_ADMIN | Risk flags (simulated heuristics) |
| `PATCH` | `/api/v1/admin/suspicious-activity/:flagId` | Bearer · ADMIN or SUPER_ADMIN | Review / resolve / dismiss a risk flag |

### Admin · Settings

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/settings/transfer-limits` | Bearer · ADMIN or SUPER_ADMIN | Current global transfer limits (minor units) |
| `PUT` | `/api/v1/admin/settings/transfer-limits` | Bearer · SUPER_ADMIN only | SUPER ADMIN: update global transfer limits (optimistic concurrency via expectedVersion) |

### Admin · Reconciliation

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/reconciliation` | Bearer · ADMIN or SUPER_ADMIN | Reconciliation reports |
| `POST` | `/api/v1/admin/reconciliation/run` | Bearer · ADMIN or SUPER_ADMIN | Run a full reconciliation now (snapshot-consistent; never modifies financial data) |
| `GET` | `/api/v1/admin/reconciliation/reports/:reportId` | Bearer · ADMIN or SUPER_ADMIN | One report with discrepancies |
| `GET` | `/api/v1/admin/reconciliation/:walletId` | Bearer · ADMIN or SUPER_ADMIN | Reconcile a single wallet now |
| `POST` | `/api/v1/admin/reconciliation/:walletId/resync-snapshot` | Bearer · SUPER_ADMIN only | SUPER ADMIN: controlled correction — re-derive a wallet snapshot from its (authoritative) ledger. Audited. |

### Admin · Operations

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/admin/outbox` | Bearer · ADMIN or SUPER_ADMIN | Outbox events (backlog, failures) |
| `POST` | `/api/v1/admin/outbox/:eventId/requeue` | Bearer · ADMIN or SUPER_ADMIN | Requeue a dead (FAILED) outbox event |
| `GET` | `/api/v1/admin/system/health` | Bearer · ADMIN or SUPER_ADMIN | Dependencies, outbox backlog, consumer lag, jobs, process stats |

### Health & metrics (outside /api/v1)

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Component health: `up`, `degraded` (Redis or Kafka down) or `down` (MongoDB down) |
| `GET` | `/health/live` | Liveness: the process is running |
| `GET` | `/health/ready` | Readiness: 503 while shutting down or when MongoDB is unreachable |
| `GET` | `/metrics` | Prometheus exposition (bearer `METRICS_TOKEN` when configured) |

## Error codes

| Code | HTTP |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `INVALID_JSON` | 400 |
| `NOT_FOUND` | 404 |
| `ROUTE_NOT_FOUND` | 404 |
| `PAYLOAD_TOO_LARGE` | 413 |
| `RATE_LIMITED` | 429 |
| `REQUEST_TIMEOUT` | 503 |
| `SERVICE_UNAVAILABLE` | 503 |
| `INTERNAL_SERVER_ERROR` | 500 |
| `CONCURRENT_MODIFICATION` | 409 |
| `INVALID_CREDENTIALS` | 401 |
| `UNAUTHORIZED` | 401 |
| `TOKEN_EXPIRED` | 401 |
| `TOKEN_INVALID` | 401 |
| `SESSION_REVOKED` | 401 |
| `REFRESH_TOKEN_INVALID` | 401 |
| `REFRESH_TOKEN_REUSED` | 401 |
| `REFRESH_TOKEN_RACE` | 409 |
| `CSRF_TOKEN_INVALID` | 403 |
| `FORBIDDEN` | 403 |
| `ACCOUNT_LOCKED` | 423 |
| `USER_SUSPENDED` | 403 |
| `USER_CLOSED` | 403 |
| `EMAIL_ALREADY_REGISTERED` | 409 |
| `PASSWORD_REUSE` | 400 |
| `WALLET_NOT_FOUND` | 404 |
| `WALLET_FROZEN` | 422 |
| `WALLET_CLOSED` | 422 |
| `WALLET_ALREADY_FROZEN` | 409 |
| `WALLET_NOT_FROZEN` | 409 |
| `INSUFFICIENT_BALANCE` | 422 |
| `INVALID_AMOUNT` | 400 |
| `INVALID_CURRENCY` | 400 |
| `CURRENCY_MISMATCH` | 422 |
| `RECIPIENT_NOT_FOUND` | 404 |
| `RECIPIENT_UNAVAILABLE` | 422 |
| `SELF_TRANSFER_NOT_ALLOWED` | 422 |
| `TRANSFER_LIMIT_EXCEEDED` | 422 |
| `SIMULATION_NOT_ALLOWED` | 403 |
| `TRANSACTION_NOT_FOUND` | 404 |
| `TRANSACTION_FAILED` | 500 |
| `INVALID_STATE_TRANSITION` | 409 |
| `REFUND_NOT_ALLOWED` | 422 |
| `ALREADY_REFUNDED` | 409 |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 |
| `IDEMPOTENCY_KEY_INVALID` | 400 |
| `IDEMPOTENCY_KEY_CONFLICT` | 422 |
| `DUPLICATE_REQUEST` | 409 |
| `RISK_FLAG_NOT_FOUND` | 404 |
| `REPORT_NOT_FOUND` | 404 |
| `USER_NOT_FOUND` | 404 |
| `NOTIFICATION_NOT_FOUND` | 404 |
| `OUTBOX_EVENT_NOT_FOUND` | 404 |
| `OPERATION_NOT_ALLOWED` | 422 |
| `RECONCILIATION_REQUIRED` | 409 |
