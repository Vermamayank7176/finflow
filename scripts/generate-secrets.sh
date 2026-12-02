#!/usr/bin/env sh
# Prints strong random secrets for .env.production (does not write any file).
set -eu
rand() { node -e "console.log(require('crypto').randomBytes($1).toString('base64url'))"; }
echo "JWT_ACCESS_SECRET=$(rand 48)"
echo "REDIS_PASSWORD=$(rand 24)"
echo "METRICS_TOKEN=$(rand 24)"
echo "SEED_SUPER_ADMIN_PASSWORD=Sup3r!-$(rand 12)"
