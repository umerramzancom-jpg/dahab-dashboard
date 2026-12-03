#!/bin/sh
# Builds a scratch Postgres database "dahab_api" with the real migrations. Run as root; uses the local postgres cluster.
set -e
cd "$(dirname "$0")/../.."
pg_ctlcluster 16 main start 2>/dev/null || true
sleep 2
su postgres -c "psql -q -c 'drop database if exists dahab_api' -c 'create database dahab_api'"
su postgres -c "psql -q -d dahab_api -f tests/api/stub-auth.sql"
for f in supabase/migrations/*.sql; do su postgres -c "psql -q -v ON_ERROR_STOP=1 -d dahab_api -f $f"; done
su postgres -c "psql -q -d dahab_api -f tests/api/after-migrations.sql"
echo "db ready"
