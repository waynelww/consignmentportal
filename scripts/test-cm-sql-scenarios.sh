#!/usr/bin/env bash
# Kiosk SQL scenarios on a SCRATCH database: LOCAL stack only (127.0.0.1:54322), never the live project.
# Builds schema + every migration (kiosks included), then runs each scenario on BOTH kiosks
# (cm, sunway) plus the two-kiosk isolation scenario. Each scenario runs in one transaction and
# rolls back. Prints "CM SQL SCENARIOS PASSED" on success.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"; cd "$root"
export PGPASSWORD=postgres
DB=xcms_cm_scenarios
Q() { psql -h 127.0.0.1 -p 54322 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -qAt "$@"; }

scripts/db/scratch-base.sh "$DB"
Q -f supabase/tests/scenario_prelude.sql >/dev/null
Q -f supabase/tests/cm_kiosks_snapshot.sql >/dev/null

run() { # file kiosk marker
  local out
  if ! out=$(Q -v kiosk="$2" -f "supabase/tests/$1.sql" 2>&1); then echo "$out" | tail -5; echo "FAIL: $1 ($2)"; exit 1; fi
  echo "$out" | grep -q "$3" || { echo "$out" | tail -5; echo "FAIL: $1 ($2): no '$3'"; exit 1; }
  echo "ok: $1 ($2)"
}
for k in cm sunway; do
  run cm_handover_qr_scenario "$k" "CM HANDOVER QR SCENARIO PASSED"
  run cm_incoming_scenario "$k" "CM INCOMING SCENARIO PASSED"
  run cm_test_mode_scenario "$k" "ALL CM TEST-MODE CHECKS PASSED"
done
run cm_kiosks_scenario cm "CM KIOSKS SCENARIO PASSED"

psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null
echo "CM SQL SCENARIOS PASSED"
