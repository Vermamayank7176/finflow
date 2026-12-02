#!/usr/bin/env bash
# End-to-end smoke test against a running stack (default: docker compose on http://localhost:8080).
# Exercises the REAL path: Nginx → API → MongoDB transaction → outbox → Kafka → consumer → notification.
set -euo pipefail
BASE="${BASE_URL:-http://localhost:8080}"
API="$BASE/api/v1"
PASS='Smoke#Test2026'
TS=$(date +%s)
json() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);console.log($1)})"; }
step() { printf '\n▶ %s\n' "$1"; }
fail() { echo "✗ $1"; exit 1; }

step "Health"
curl -fsS "$BASE/health/ready" | json 'o.status' | grep -q ready || fail "API not ready"
echo "✓ API ready behind Nginx"

step "Register two users (wallets are created automatically)"
reg() { curl -fsS -X POST "$API/auth/register" -H 'Content-Type: application/json' -d "{\"fullName\":\"$1\",\"email\":\"$2\",\"password\":\"$PASS\",\"confirmPassword\":\"$PASS\"}"; }
A=$(reg "Smoke Sender" "smoke.a.$TS@example.com"); B=$(reg "Smoke Receiver" "smoke.b.$TS@example.com")
TA=$(echo "$A" | json 'o.data.accessToken'); TB=$(echo "$B" | json 'o.data.accessToken')
echo "✓ registered; wallet $(echo "$A" | json 'o.data.wallet.id')"

step "Simulated deposit (idempotent)"
curl -fsS -X POST "$API/wallet/deposit-simulation" -H "Authorization: Bearer $TA" -H "Idempotency-Key: smoke-dep-$TS" -H 'Content-Type: application/json' -d '{"amount":500000,"currency":"INR"}' >/dev/null
echo "✓ deposited ₹5,000.00 (simulated)"

step "Transfer + idempotent replay"
KEY="smoke-tx-$TS"
BODY="{\"recipientEmail\":\"smoke.b.$TS@example.com\",\"amount\":123456,\"currency\":\"INR\",\"description\":\"smoke\"}"
T1=$(curl -fsS -X POST "$API/transfers" -H "Authorization: Bearer $TA" -H "Idempotency-Key: $KEY" -H 'Content-Type: application/json' -d "$BODY")
REPLAY_HDR=$(curl -fsS -D - -o /dev/null -X POST "$API/transfers" -H "Authorization: Bearer $TA" -H "Idempotency-Key: $KEY" -H 'Content-Type: application/json' -d "$BODY" | tr -d '\r' | grep -i '^idempotent-replayed:' || true)
[ -n "$REPLAY_HDR" ] || fail "replay header missing"
echo "✓ $(echo "$T1" | json 'o.data.status+" "+o.data.reference+" "+o.data.amountFormatted'); retry replayed"

step "Balances"
BA=$(curl -fsS "$API/wallet/balance" -H "Authorization: Bearer $TA" | json 'o.data.balance')
BB=$(curl -fsS "$API/wallet/balance" -H "Authorization: Bearer $TB" | json 'o.data.balance')
[ "$BA" = "376544" ] && [ "$BB" = "123456" ] || fail "unexpected balances A=$BA B=$BB"
echo "✓ sender 376544, receiver 123456 (minor units) — debited exactly once"

step "Notification delivered via outbox → Kafka → consumer"
for i in $(seq 1 30); do
  N=$(curl -fsS "$API/notifications?status=unread" -H "Authorization: Bearer $TB" | json 'o.data.filter(n=>n.type==="MONEY_RECEIVED").length')
  [ "$N" -ge 1 ] && break; sleep 1
done
[ "${N:-0}" -ge 1 ] || fail "MONEY_RECEIVED notification not delivered"
echo "✓ receiver notified (async, through Kafka)"

step "Ledger proof"
curl -fsS "$API/wallet/summary" -H "Authorization: Bearer $TB" | json 'o.data.ledger.snapshotMatchesLedger' | grep -q true || fail "snapshot != ledger"
echo "✓ wallet snapshot equals ledger-derived balance"
printf '\nAll smoke checks passed.\n'
