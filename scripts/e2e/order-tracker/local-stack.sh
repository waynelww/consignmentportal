#!/usr/bin/env bash
# LOCAL TEST STACK for the order tracker E2E (no Docker): Postgres 16 + PostgREST + gateway.mjs.
# Invented test data only. Nothing here can reach the live Supabase, Shopify, Flexship or Resend.
#
#   scripts/e2e/order-tracker/local-stack.sh start   # init (first time), load schema + migrations, start
#   scripts/e2e/order-tracker/local-stack.sh env     # print the env lines for the app (source it)
#   scripts/e2e/order-tracker/local-stack.sh stop
#
# STATE_DIR (default /tmp/xcms-local) holds the database, the PostgREST binary, the JWT secret
# and the local test users. Needs: postgresql-16 binaries, curl, node.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
STATE_DIR="${STATE_DIR:-/tmp/xcms-local}"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
PGPORT=54322
PGRST_PORT=54330
GW_PORT=54321
export PGPASSWORD=postgres
PSQL="psql -h 127.0.0.1 -p $PGPORT -U postgres -d postgres -q"

as_pg() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }

keys() {
  local secret; secret="$(cat "$STATE_DIR/jwt-secret")"
  node -e '
    const c=require("crypto"),s=process.argv[1];
    const j=(p)=>{const h=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");const b=Buffer.from(JSON.stringify(p)).toString("base64url");return h+"."+b+"."+c.createHmac("sha256",s).update(h+"."+b).digest("base64url")};
    console.log("LOCAL_ANON_KEY="+j({role:"anon",iss:"local",iat:1700000000,exp:2000000000}));
    console.log("LOCAL_SERVICE_KEY="+j({role:"service_role",iss:"local",iat:1700000000,exp:2000000000}));
  ' "$secret"
}

start() {
  mkdir -p "$STATE_DIR"
  chmod 755 "$STATE_DIR"
  if [ ! -x "$STATE_DIR/postgrest" ]; then
    curl -sSL -o "$STATE_DIR/pgrst.tar.xz" https://github.com/PostgREST/postgrest/releases/download/v12.2.3/postgrest-v12.2.3-linux-static-x64.tar.xz
    tar -C "$STATE_DIR" -xf "$STATE_DIR/pgrst.tar.xz"
  fi
  [ -f "$STATE_DIR/jwt-secret" ] || head -c 48 /dev/urandom | base64 | tr -d '\n/+=' > "$STATE_DIR/jwt-secret"
  local fresh=0
  if [ ! -d "$STATE_DIR/pgdata" ]; then
    mkdir -p "$STATE_DIR/pgdata"; chown postgres "$STATE_DIR/pgdata" 2>/dev/null || true
    as_pg "$PGBIN/initdb -D $STATE_DIR/pgdata -U postgres --auth=trust >/dev/null"
    fresh=1
  fi
  if ! $PSQL -c 'select 1' >/dev/null 2>&1; then
    touch "$STATE_DIR/pg.log"; chown postgres "$STATE_DIR/pg.log" 2>/dev/null || true
    as_pg "$PGBIN/pg_ctl -D $STATE_DIR/pgdata -o '-p $PGPORT -k /tmp' -l $STATE_DIR/pg.log start >/dev/null"
    sleep 2
  fi
  if [ "$fresh" = 1 ]; then
    cd "$root"
    $PSQL -f "$here/local-bootstrap.sql" >/dev/null 2>&1
    for f in supabase/schema.sql supabase/push_subscriptions.sql $(ls supabase/migrations/*.sql | sort); do
      # Live has the Central Market location before 20261208_central_market.sql seeds cm_settings
      # from it (and 20261231_cm_kiosks.sql needs that row), so the local copy gets it first too.
      if [ "$(basename "$f")" = "20261208_central_market.sql" ]; then
        $PSQL -c "INSERT INTO public.stock_locations (id, name, type) VALUES ('204fd1da-b517-4651-81ba-58785b373053', 'Central Market (test)', 'retail') ON CONFLICT (id) DO NOTHING" >/dev/null 2>&1 || true
      fi
      $PSQL -f "$f" >/dev/null 2>&1 || true
    done
    $PSQL -f supabase/migrations/20260721_gang_perk.sql >/dev/null 2>&1 || true
    $PSQL -f supabase/migrations/20261031_onboarding_close.sql >/dev/null 2>&1 || true
    $PSQL -f scripts/mobile/local-schema-drift.sql >/dev/null 2>&1 || true
    $PSQL -f scripts/mobile/seed-local.sql >/dev/null 2>&1 || true
    $PSQL -c "notify pgrst, 'reload schema'" >/dev/null
  fi
  # Local test users (invented; local database only).
  cat > "$STATE_DIR/users.json" <<JSON
[
  {"id":"00000000-0000-4000-8000-00000000a001","email":"tracker-admin@example.test","password":"local-test-only-123","role":"super_admin","name":"Test Admin (tracker)"},
  {"id":"00000000-0000-4000-8000-00000000a002","email":"tracker-ops@example.test","password":"local-test-only-123","role":"ops_manager","name":"Test Ops (tracker)"},
  {"id":"00000000-0000-4000-8000-00000000a003","email":"tracker-store@example.test","password":"local-test-only-123","role":"store_owner","name":"Test Store Owner (tracker)"}
]
JSON
  $PSQL >/dev/null <<SQL
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000a001','tracker-admin@example.test'),
  ('00000000-0000-4000-8000-00000000a002','tracker-ops@example.test'),
  ('00000000-0000-4000-8000-00000000a003','tracker-store@example.test')
on conflict (id) do nothing;
insert into public.profiles (id, full_name, role) values
  ('00000000-0000-4000-8000-00000000a001','Test Admin (tracker)','super_admin'),
  ('00000000-0000-4000-8000-00000000a002','Test Ops (tracker)','ops_manager'),
  ('00000000-0000-4000-8000-00000000a003','Test Store Owner (tracker)','store_owner')
on conflict (id) do nothing;
update public.profiles set tour_status = 'completed' where id::text like '00000000-0000-4000-8000-00000000a00%';
SQL
  cat > "$STATE_DIR/postgrest.conf" <<CONF
db-uri = "postgres://authenticator:authenticator@127.0.0.1:$PGPORT/postgres"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$(cat "$STATE_DIR/jwt-secret")"
server-port = $PGRST_PORT
server-host = "127.0.0.1"
CONF
  pkill -f "$STATE_DIR/postgrest" 2>/dev/null || true
  pkill -f "order-tracker/gateway.mjs" 2>/dev/null || true
  nohup "$STATE_DIR/postgrest" "$STATE_DIR/postgrest.conf" > "$STATE_DIR/postgrest.log" 2>&1 &
  LOCAL_JWT_SECRET="$(cat "$STATE_DIR/jwt-secret")" LOCAL_USERS_FILE="$STATE_DIR/users.json" GATEWAY_PORT=$GW_PORT PGRST_PORT=$PGRST_PORT \
    nohup node "$here/gateway.mjs" > "$STATE_DIR/gateway.log" 2>&1 &
  sleep 2
  echo "local stack up: gateway http://127.0.0.1:$GW_PORT (state in $STATE_DIR)"
}

stop() {
  pkill -f "$STATE_DIR/postgrest" 2>/dev/null || true
  pkill -f "order-tracker/gateway.mjs" 2>/dev/null || true
  as_pg "$PGBIN/pg_ctl -D $STATE_DIR/pgdata stop -m fast" >/dev/null 2>&1 || true
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  env) keys ;;
  sql) shift; $PSQL "$@" ;;
  *) echo "usage: $0 start|stop|env|sql" ; exit 1 ;;
esac
