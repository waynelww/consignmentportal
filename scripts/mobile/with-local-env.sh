#!/usr/bin/env bash
# Runs a command (next build / next start) against a LOCAL Supabase with test data only.
# Every live secret in the shell (Supabase, Shopify, Resend, WhatsApp, Meta, Google, Anthropic) is dropped:
# the command gets a clean environment with local values, so nothing can reach the live services.
# Usage: scripts/mobile/with-local-env.sh npx next build
set -euo pipefail
: "${LOCAL_ANON_KEY:?set LOCAL_ANON_KEY (supabase status)}"
: "${LOCAL_SERVICE_KEY:?set LOCAL_SERVICE_KEY (supabase status)}"
exec env -i \
  PATH="$PATH" HOME="$HOME" TERM="${TERM:-dumb}" \
  NODE_OPTIONS="${NODE_OPTIONS:-}" NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-}" \
  HTTPS_PROXY="${HTTPS_PROXY:-}" https_proxy="${https_proxy:-}" NO_PROXY="${NO_PROXY:-}" no_proxy="${no_proxy:-}" \
  NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321" \
  NEXT_PUBLIC_SUPABASE_ANON_KEY="$LOCAL_ANON_KEY" \
  SUPABASE_SERVICE_ROLE_KEY="$LOCAL_SERVICE_KEY" \
  NEXT_PUBLIC_APP_URL="http://localhost:3000" \
  POS_SESSION_SECRET="local-test-pos-secret-0123456789abcdef" \
  CM_SESSION_SECRET="local-test-cm-secret-0123456789abcdef" \
  HR_PORTAL_SECRET="local-test-hr-secret-0123456789abcdef" \
  CRON_SECRET="local-test-cron" \
  "$@"
