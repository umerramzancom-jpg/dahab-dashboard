#!/bin/sh
# One-shot local API test: scratch Postgres + real migrations + PostgREST + the real supabase-js client.
# Needs: postgresql (apt), the PostgREST binary (set POSTGREST_BIN), Node 20+. Run as root. Never touches a real Supabase project.
set -e
cd "$(dirname "$0")/../.."
BIN="${POSTGREST_BIN:-/tmp/postgrest}"
[ -x "$BIN" ] || { echo "PostgREST binary not found at $BIN (download from github.com/PostgREST/postgrest/releases, set POSTGREST_BIN)"; exit 2; }
./tests/api/setup-db.sh >/dev/null
cat > /tmp/pgrst.conf <<'CONF'
db-uri = "postgres://authenticator:authpw@127.0.0.1:5432/dahab_api"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "local-test-secret-local-test-secret-1234"
server-port = 3333
db-max-rows = 1000
CONF
"$BIN" /tmp/pgrst.conf >/tmp/pgrst.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 3
node --experimental-strip-types --no-warnings tests/api/${1:-run-local.mjs}
